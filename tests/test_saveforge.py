"""Unit and integration tests for SaveForge RE."""

from __future__ import annotations

import base64
import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.request import Request, urlopen

from saveforge.checksum_solver import (
    diff_saves,
    probe_checksum_hypotheses,
    repair_save_checksums,
)
from saveforge.cli import main as cli_main
from saveforge.format_spec import SAVE_SIZE, SaveData
from saveforge.parser import inspect_integrity, parse_save, serialize_save
from saveforge.web_server import create_server


class TestSaveForgeCore(unittest.TestCase):
    def _sample_save(self, **overrides) -> SaveData:
        base = SaveData(
            hero_name="Kael",
            level=7,
            hp=180,
            max_hp=220,
            attack=34,
            defense=20,
            floor=5,
            xp=420,
            gold=1337,
            relic_mask=0b00110011,
            bag_counts=[4, 2, 1, 1, 0, 2, 0, 1],
            monsters_slain=42,
            steps_taken=210,
            xor_seed=0xCAFEBABE,
        )
        for k, v in overrides.items():
            setattr(base, k, v)
        return base

    def test_round_trip_serialization_and_integrity(self) -> None:
        save = self._sample_save()
        raw = serialize_save(save)
        self.assertEqual(len(raw), SAVE_SIZE)

        parsed, report = parse_save(raw, strict=True)
        self.assertTrue(report.is_valid)
        self.assertEqual(parsed.hero_name, "Kael")
        self.assertEqual(parsed.gold, 1337)
        self.assertEqual(parsed.relic_mask, 0b00110011)
        self.assertEqual(parsed.bag_counts, [4, 2, 1, 1, 0, 2, 0, 1])

    def test_tamper_detection_and_checksum_repair(self) -> None:
        raw = bytearray(serialize_save(self._sample_save()))
        # Flip encrypted payload byte inside gold region without updating footer
        raw[0x30] ^= 0xAA
        bad_report = inspect_integrity(bytes(raw))
        self.assertFalse(bad_report.is_valid)
        self.assertFalse(bad_report.crc32_match)
        self.assertFalse(bad_report.rolling16_match)

        repaired, summary = repair_save_checksums(bytes(raw))
        self.assertFalse(summary["before"]["is_valid"])
        self.assertTrue(summary["after"]["is_valid"])
        self.assertTrue(inspect_integrity(repaired).is_valid)

    def test_probe_hypotheses_identifies_both_checksums(self) -> None:
        raw = serialize_save(self._sample_save())
        hypos = probe_checksum_hypotheses(raw)
        matched_names = [h.name for h in hypos if h.matched]
        self.assertIn("CRC-32 IEEE (raw 0x00..0x77)", matched_names)
        self.assertIn("Rolling Sum16 ^ 0xA55A (decrypted payload)", matched_names)

    def test_differential_analyzer_finds_changed_gold_despite_different_seed(self) -> None:
        a = serialize_save(self._sample_save(gold=100, xor_seed=0x11112222))
        b = serialize_save(self._sample_save(gold=9999, xor_seed=0x99998888))
        hunks = diff_saves(a, b, decrypt=True)
        changed_fields = {field for h in hunks for field in h.fields}
        self.assertIn("gold", changed_fields)
        self.assertNotIn("hero_name", changed_fields)

    def test_cli_edit_and_verify(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "test.sav"
            p.write_bytes(serialize_save(self._sample_save()))
            rc_edit = cli_main(["edit", str(p), "--gold", "77777", "--level", "45"])
            self.assertEqual(rc_edit, 0)
            rc_verify = cli_main(["verify", str(p)])
            self.assertEqual(rc_verify, 0)
            parsed, _ = parse_save(p.read_bytes(), strict=True)
            self.assertEqual(parsed.gold, 77777)
            self.assertEqual(parsed.level, 45)


class TestSaveForgeWebAPI(unittest.TestCase):
    def setUp(self) -> None:
        self.server, self.port = create_server("127.0.0.1", 0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def _post_json(self, path: str, body: dict) -> dict:
        req = Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def test_web_inspect_edit_and_repair(self) -> None:
        raw = serialize_save(SaveData(hero_name="Vex", gold=250))
        b64 = base64.b64encode(raw).decode("ascii")

        inspected = self._post_json("/api/inspect", {"raw_b64": b64})
        self.assertEqual(inspected["parsed"]["hero"]["hero_name"], "Vex")
        self.assertTrue(inspected["parsed"]["integrity"]["is_valid"])

        edited = self._post_json(
            "/api/edit",
            {
                "raw_b64": b64,
                "edits": {
                    "hero": {"gold": 50000, "level": 30},
                    "inventory": {"bag_counts": [9, 8, 7, 6, 5, 4, 3, 2]},
                },
            },
        )
        self.assertEqual(edited["parsed"]["hero"]["gold"], 50000)
        self.assertEqual(edited["parsed"]["hero"]["level"], 30)
        self.assertEqual(edited["parsed"]["inventory"]["bag"][0]["count"], 9)
        self.assertTrue(edited["parsed"]["integrity"]["is_valid"])

        diff_res = self._post_json(
            "/api/diff",
            {"raw_a_b64": b64, "raw_b_b64": edited["raw_b64"], "decrypt": True},
        )
        changed = {f for h in diff_res["hunks"] for f in h["fields"]}
        self.assertIn("gold", changed)

        with urlopen(f"http://127.0.0.1:{self.port}/api/samples", timeout=5) as samp_resp:
            samp_data = json.loads(samp_resp.read().decode("utf-8"))
            if samp_data["samples"]:
                self.assertEqual(samp_data["samples"][0], "starter_hero.sav")

        with urlopen(f"http://127.0.0.1:{self.port}/", timeout=5) as home:
            html = home.read().decode("utf-8")
            self.assertIn("User Guide Book", html)
            self.assertIn("Byte Dragon", html)
            self.assertIn("bg3d", html)
            self.assertIn("canvas3d", html)
            self.assertIn("static/engine3d.js", html)
            self.assertIn("static/client_engine.js", html)

        with urlopen(f"http://127.0.0.1:{self.port}/static/client_engine.js", timeout=5) as ce_resp:
            self.assertIn("GameForgeClient", ce_resp.read().decode("utf-8"))

        with urlopen(f"http://127.0.0.1:{self.port}/static/styles.css", timeout=5) as css_resp:
            css_src = css_resp.read().decode("utf-8")
            self.assertIn("--accent", css_src)
            self.assertIn("--font-display", css_src)
            self.assertIn("prefers-reduced-motion", css_src)

        with urlopen(f"http://127.0.0.1:{self.port}/static/engine3d.js", timeout=5) as js_resp:
            js_src = js_resp.read().decode("utf-8")
            self.assertIn("GameForge3D", js_src)
            self.assertIn("SaveForge3D", js_src)
            self.assertIn("REDUCED_MOTION", js_src)

        # Corrupt and repair via API
        tampered = bytearray(raw)
        tampered[0x2C] ^= 0xFF
        tampered_b64 = base64.b64encode(bytes(tampered)).decode("ascii")
        repaired = self._post_json("/api/repair", {"raw_b64": tampered_b64})
        self.assertTrue(repaired["parsed"]["integrity"]["is_valid"])


if __name__ == "__main__":
    unittest.main()
