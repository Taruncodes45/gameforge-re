"""Command-line interface for SaveForge RE."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import List, Optional

from saveforge.checksum_solver import (
    diff_saves,
    probe_checksum_hypotheses,
    repair_save_checksums,
)
from saveforge.format_spec import DIFFICULTY_NAMES
from saveforge.parser import (
    format_hex_dump,
    inspect_integrity,
    parse_save,
    save_to_dict,
    serialize_save,
)


def _read_bytes(path: str) -> bytes:
    return Path(path).read_bytes()


def _cmd_inspect(args: argparse.Namespace) -> int:
    raw = _read_bytes(args.file)
    save, report = parse_save(raw)
    if args.json:
        print(json.dumps(save_to_dict(save, report), indent=2))
        return 0

    status = "VALID" if report.is_valid else "INVALID"
    print(f"=== SaveForge Inspect: {args.file} [{status}] ===")
    print(f"Hero       : {save.hero_name} (Lv.{save.level}, Floor {save.floor})")
    print(f"Difficulty : {DIFFICULTY_NAMES.get(save.difficulty, save.difficulty)} | Playtime: {save.playtime_sec}s")
    print(f"Vitals     : HP {save.hp}/{save.max_hp} | ATK {save.attack} | DEF {save.defense}")
    print(f"Progress   : XP {save.xp} | Gold {save.gold} | Slain {save.monsters_slain} | Steps {save.steps_taken}")
    print(f"XOR Seed   : 0x{save.xor_seed:08X}")
    print(f"Relics     : {', '.join(save.unlocked_relics) or 'None'} (0x{save.relic_mask:08X})")
    print(f"Bag Counts : {save.bag_counts}")
    print(
        f"Checksums  : CRC32=0x{report.stored_crc32:08X} ({'OK' if report.crc32_match else 'MISMATCH'}) | "
        f"Roll16=0x{report.stored_rolling16:04X} ({'OK' if report.rolling16_match else 'MISMATCH'})"
    )
    if args.hex:
        mode = "DECRYPTED" if args.decrypt else "RAW"
        print(f"\n--- Hex Dump ({mode}) ---")
        print(format_hex_dump(raw, decrypt=args.decrypt))
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    raw = _read_bytes(args.file)
    report = inspect_integrity(raw)
    print(json.dumps(report.to_dict(), indent=2))
    return 0 if report.is_valid else 2


def _cmd_probe(args: argparse.Namespace) -> int:
    raw = _read_bytes(args.file)
    results = probe_checksum_hypotheses(raw)
    print(f"=== Checksum Hypothesis Probe: {args.file} ===")
    for item in results:
        tag = "[MATCH]" if item.matched else "[nope ]"
        print(f"{tag} {item.name:<44} stored=0x{item.stored_value:08X} calc=0x{item.computed_value:08X}")
    return 0


def _cmd_diff(args: argparse.Namespace) -> int:
    raw_a = _read_bytes(args.file_a)
    raw_b = _read_bytes(args.file_b)
    hunks = diff_saves(raw_a, raw_b, decrypt=not args.raw)
    mode = "RAW" if args.raw else "DECRYPTED"
    print(f"=== Differential Analysis ({mode}): {args.file_a} vs {args.file_b} ===")
    if not hunks:
        print("No differences detected.")
        return 0
    for h in hunks:
        fields = ", ".join(h.fields) or "unknown"
        print(
            f"0x{h.offset:02X} (+{h.length:02d}B) [{fields}]: "
            f"{h.bytes_a.hex(' ').upper()}  -->  {h.bytes_b.hex(' ').upper()}"
        )
    return 0


def _cmd_edit(args: argparse.Namespace) -> int:
    raw = _read_bytes(args.file)
    save, _report = parse_save(raw)

    if args.name is not None:
        save.hero_name = args.name
    if args.level is not None:
        save.level = args.level
    if args.hp is not None:
        save.hp = args.hp
    if args.max_hp is not None:
        save.max_hp = args.max_hp
    if args.attack is not None:
        save.attack = args.attack
    if args.defense is not None:
        save.defense = args.defense
    if args.floor is not None:
        save.floor = args.floor
    if args.xp is not None:
        save.xp = args.xp
    if args.gold is not None:
        save.gold = args.gold
    if args.relic_mask is not None:
        save.relic_mask = int(args.relic_mask, 0)
    if args.seed is not None:
        save.xor_seed = int(args.seed, 0)

    out_path = Path(args.output or args.file)
    patched = serialize_save(save)
    out_path.write_bytes(patched)
    print(
        f"Patched save written to {out_path} "
        f"(CRC32=0x{save.stored_crc32:08X}, Roll16=0x{save.stored_rolling16:04X})"
    )
    return 0


def _cmd_repair(args: argparse.Namespace) -> int:
    raw = _read_bytes(args.file)
    fixed, summary = repair_save_checksums(raw)
    out_path = Path(args.output or args.file)
    out_path.write_bytes(fixed)
    print(f"Repaired save written to {out_path}")
    print(json.dumps(summary, indent=2))
    return 0


def _cmd_web(args: argparse.Namespace) -> int:
    from saveforge.web_server import run_server

    run_server(host=args.host, port=args.port, open_browser=not args.no_browser)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="saveforge",
        description="SaveForge RE: Binary game save reverse-engineering suite.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_inspect = sub.add_parser("inspect", help="Inspect parsed fields and optional hex dump.")
    p_inspect.add_argument("file", help="Path to .sav file")
    p_inspect.add_argument("--hex", action="store_true", help="Print annotated 16-byte hex dump")
    p_inspect.add_argument("--decrypt", action="store_true", help="Decrypt payload in hex dump")
    p_inspect.add_argument("--json", action="store_true", help="Emit JSON output")
    p_inspect.set_defaults(func=_cmd_inspect)

    p_verify = sub.add_parser("verify", help="Verify magic markers, CRC-32, and rolling checksum.")
    p_verify.add_argument("file", help="Path to .sav file")
    p_verify.set_defaults(func=_cmd_verify)

    p_probe = sub.add_parser("probe", help="Test candidate checksum algorithms against footer.")
    p_probe.add_argument("file", help="Path to .sav file")
    p_probe.set_defaults(func=_cmd_probe)

    p_diff = sub.add_parser("diff", help="Compare two .sav files to locate changed fields.")
    p_diff.add_argument("file_a", help="Baseline .sav file")
    p_diff.add_argument("file_b", help="Modified .sav file")
    p_diff.add_argument("--raw", action="store_true", help="Compare raw encrypted bytes instead of decrypted payload")
    p_diff.set_defaults(func=_cmd_diff)

    p_edit = sub.add_parser("edit", help="Edit fields, re-obfuscate payload, and update checksums.")
    p_edit.add_argument("file", help="Input .sav file")
    p_edit.add_argument("-o", "--output", help="Output .sav path (defaults to overwriting input)")
    p_edit.add_argument("--name", help="Hero name (max 15 chars)")
    p_edit.add_argument("--level", type=int)
    p_edit.add_argument("--hp", type=int)
    p_edit.add_argument("--max-hp", type=int)
    p_edit.add_argument("--attack", type=int)
    p_edit.add_argument("--defense", type=int)
    p_edit.add_argument("--floor", type=int)
    p_edit.add_argument("--xp", type=int)
    p_edit.add_argument("--gold", type=int)
    p_edit.add_argument("--relic-mask", help="Hex or decimal bitmask (e.g. 0xFF)")
    p_edit.add_argument("--seed", help="New XOR seed (hex or decimal)")
    p_edit.set_defaults(func=_cmd_edit)

    p_repair = sub.add_parser("repair", help="Recompute checksums after manual hex editing.")
    p_repair.add_argument("file", help="Corrupted/hex-edited .sav file")
    p_repair.add_argument("-o", "--output", help="Output .sav path (defaults to overwriting input)")
    p_repair.set_defaults(func=_cmd_repair)

    p_web = sub.add_parser("web", help="Launch the interactive Web Hex & Save Editor.")
    p_web.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    p_web.add_argument("--port", type=int, default=8080, help="Bind port (default: 8080)")
    p_web.add_argument("--no-browser", action="store_true", help="Do not auto-open browser")
    p_web.set_defaults(func=_cmd_web)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
