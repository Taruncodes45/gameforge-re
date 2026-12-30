"""Zero-dependency HTTP API and Web UI server for SaveForge RE."""

from __future__ import annotations

import base64
import json
import socket
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Tuple
from urllib.parse import unquote

from saveforge.checksum_solver import (
    diff_saves,
    probe_checksum_hypotheses,
    repair_save_checksums,
)
from saveforge.format_spec import SAVE_SIZE
from saveforge.parser import (
    apply_dict_edits,
    decrypt_full_buffer,
    describe_schema,
    parse_save,
    save_to_dict,
    serialize_save,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"
REPO_ROOT = Path(__file__).resolve().parent.parent
SAMPLES_DIR = REPO_ROOT / "samples"


def build_inspection_bundle(raw: bytes) -> Dict[str, Any]:
    """Build complete UI payload for a 128-byte save buffer."""
    save, report = parse_save(raw)
    dec = decrypt_full_buffer(raw)
    hypotheses = [h.to_dict() for h in probe_checksum_hypotheses(raw)]
    return {
        "parsed": save_to_dict(save, report),
        "raw_b64": base64.b64encode(raw).decode("ascii"),
        "raw_bytes": list(raw),
        "decrypted_bytes": list(dec),
        "hypotheses": hypotheses,
        "schema": describe_schema(),
    }


def _decode_b64_save(b64_str: str) -> bytes:
    raw = base64.b64decode(b64_str.encode("ascii"))
    if len(raw) != SAVE_SIZE:
        raise ValueError(f"Save must be {SAVE_SIZE} bytes, got {len(raw)}")
    return raw


class SaveForgeHandler(BaseHTTPRequestHandler):
    """HTTP request handler serving static UI and JSON RE endpoints."""

    server_version = "SaveForgeRE/1.0"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return  # Keep console clean during tests and CLI usage

    def _send_json(self, status: int, data: Dict[str, Any]) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_static(self, path: Path, content_type: str) -> None:
        body = path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 262_144:
            raise ValueError("Invalid request payload size")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:  # noqa: N802
        try:
            if self.path in ("/", "/index.html"):
                self._send_static(STATIC_DIR / "index.html", "text/html; charset=utf-8")
                return

            if self.path.startswith("/static/"):
                rel = unquote(self.path[len("/static/") :])
                target = (STATIC_DIR / rel).resolve()
                if not target.is_file() or target.parent != STATIC_DIR.resolve():
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Static asset not found"})
                    return
                mime_map = {
                    ".css": "text/css; charset=utf-8",
                    ".js": "application/javascript; charset=utf-8",
                    ".html": "text/html; charset=utf-8",
                }
                ctype = mime_map.get(target.suffix.lower(), "application/octet-stream")
                self._send_static(target, ctype)
                return

            if self.path == "/api/samples":
                priority = {"starter_hero.sav": 0, "midgame_rogue.sav": 1, "corrupted_save.sav": 2}
                files = (
                    sorted(
                        (p.name for p in SAMPLES_DIR.glob("*.sav")),
                        key=lambda n: (priority.get(n, 99), n),
                    )
                    if SAMPLES_DIR.exists()
                    else []
                )
                self._send_json(HTTPStatus.OK, {"samples": files, "schema": describe_schema()})
                return

            if self.path.startswith("/api/sample/"):
                name = Path(unquote(self.path[len("/api/sample/") :])).name
                target = SAMPLES_DIR / name
                if not target.is_file():
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Sample not found: {name}"})
                    return
                self._send_json(HTTPStatus.OK, build_inspection_bundle(target.read_bytes()))
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})

    def do_POST(self) -> None:  # noqa: N802
        try:
            payload = self._read_json_body()

            if self.path == "/api/inspect":
                raw = _decode_b64_save(payload["raw_b64"])
                self._send_json(HTTPStatus.OK, build_inspection_bundle(raw))
                return

            if self.path == "/api/edit":
                raw = _decode_b64_save(payload["raw_b64"])
                save, _report = parse_save(raw)
                apply_dict_edits(save, payload.get("edits", {}))
                patched = serialize_save(save)
                self._send_json(HTTPStatus.OK, build_inspection_bundle(patched))
                return

            if self.path == "/api/repair":
                raw = _decode_b64_save(payload["raw_b64"])
                fixed, summary = repair_save_checksums(raw)
                bundle = build_inspection_bundle(fixed)
                bundle["repair_summary"] = summary
                self._send_json(HTTPStatus.OK, bundle)
                return

            if self.path == "/api/diff":
                raw_a = _decode_b64_save(payload["raw_a_b64"])
                raw_b = _decode_b64_save(payload["raw_b_b64"])
                decrypt = bool(payload.get("decrypt", True))
                hunks = [h.to_dict() for h in diff_saves(raw_a, raw_b, decrypt=decrypt)]
                self._send_json(HTTPStatus.OK, {"decrypt": decrypt, "hunks": hunks})
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})


class SaveForgeHTTPServer(ThreadingHTTPServer):
    """HTTP server that binds exclusively so stale instances never share a port."""

    allow_reuse_address = False

    def server_bind(self) -> None:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def create_server(host: str = "127.0.0.1", port: int = 8080) -> Tuple[ThreadingHTTPServer, int]:
    """Instantiate a SaveForge server on an exclusive port (auto-stepping if busy)."""
    if port == 0:
        server = SaveForgeHTTPServer((host, 0), SaveForgeHandler)
        return server, server.server_address[1]

    last_err: OSError | None = None
    for candidate in range(port, port + 20):
        try:
            server = SaveForgeHTTPServer((host, candidate), SaveForgeHandler)
            return server, server.server_address[1]
        except OSError as exc:
            last_err = exc
    raise last_err if last_err else OSError(f"Unable to bind near port {port}")


def run_server(host: str = "127.0.0.1", port: int = 8080, open_browser: bool = True) -> None:
    """Start the SaveForge Web UI server and block until interrupted."""
    server, actual_port = create_server(host, port)
    url = f"http://{host}:{actual_port}"
    if actual_port != port:
        print(f"Port {port} is already in use by another process; using {actual_port} instead.")
    print(f"SaveForge RE Web Editor running at {url} (Ctrl+C to stop)")
    if open_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down SaveForge RE server.")
    finally:
        server.server_close()
