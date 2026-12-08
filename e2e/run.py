#!/usr/bin/env python3
"""Run the GUI end-to-end scenario against a fresh mockup: temporary data root, server with users
alice and bob on free ports, then e2e/scenario.js in Chromium (Playwright for Node).

    python e2e/run.py [--data-root DIR] [--out test-results]
"""

import argparse
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import ssl
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-root")
    ap.add_argument("--out", default=str(ROOT / "test-results"))
    a = ap.parse_args()
    root = Path(a.data_root or tempfile.mkdtemp(prefix="paillasse-e2e-"))
    port = free_port()
    while True:  # alice on port, bob on port + 1
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port + 1)); break
            except OSError:
                port = free_port()
    backend = free_port()
    while backend in (port, port + 1):  # the backend must not take bob's proxy port
        backend = free_port()
    cmd = [sys.executable, str(ROOT / "start-paillasse.py"), "start", "--data-root", str(root), "--user", "alice", "--user", "bob",
           "--no-browser", "--port", str(port), "--backend-port", str(backend)]
    srv = subprocess.Popen(cmd, cwd=ROOT)
    url = f"https://localhost:{port}/"
    try:
        ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
        for _ in range(300):
            try:
                urllib.request.urlopen(url, context=ctx, timeout=2); break
            except Exception:
                if srv.poll() is not None:
                    raise SystemExit("server exited")
                time.sleep(1)
        node = shutil.which("node") or "node"
        # the scenario reads the exported PowerPoint files with this Python (python-pptx)
        env = {**os.environ, "PAILLASSE_PYTHON": sys.executable}
        return subprocess.call([node, str(ROOT / "e2e" / "scenario.js"), url, a.out], cwd=ROOT, env=env)
    finally:
        srv.terminate()
        try:
            srv.wait(30)
        except subprocess.TimeoutExpired:
            srv.kill()
        if not a.data_root:
            shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
