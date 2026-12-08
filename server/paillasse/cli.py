"""Command line: start (default), generate, reset, check.

    python start-paillasse.py                    pick a user, start server + proxy, open Chrome
    python start-paillasse.py --user alice --user bob   two users, two proxies (8443, 8444)
    python -m paillasse.cli generate [--seed N]  regenerate the mock data and its true values
    python -m paillasse.cli reset                restore mock data and empty the users' folders
"""

from __future__ import annotations

import argparse
import asyncio
import os
import secrets
import shutil
import signal
import subprocess
import sys
import webbrowser
from pathlib import Path

from .config import Config, load_config


def _print(msg: str) -> None:
    print(f"[paillasse] {msg}", flush=True)


def pick_user(cfg: Config, given: list[str] | None) -> list[str]:
    if given:
        bad = [u for u in given if u not in cfg.users]
        if bad:
            raise SystemExit(f"unknown user(s) {bad}; users in {cfg.config_dir / 'paillasse.toml'}: {cfg.users}")
        return given
    if sys.stdin and sys.stdin.isatty():
        print("Pick a user:")
        for i, u in enumerate(cfg.users, 1):
            print(f"  {i}. {u}{'  (admin)' if u in cfg.admins else ''}")
        while True:
            a = input(f"User [1-{len(cfg.users)}, default 1]: ").strip() or "1"
            if a.isdigit() and 1 <= int(a) <= len(cfg.users):
                return [cfg.users[int(a) - 1]]
            if a in cfg.users:
                return [a]
    return [cfg.users[0]]


def ensure_mock_data(cfg: Config) -> None:
    if not any(cfg.hdf5_dir.rglob("*.h5")):
        from .mock.generator import generate

        _print("first start: generating mock data (about 30 s)…")
        generate(cfg.hdf5_dir)


def find_chrome() -> str | None:
    cands = []
    if os.name == "nt":
        for base in (os.environ.get("PROGRAMFILES"), os.environ.get("PROGRAMFILES(X86)"), os.environ.get("LOCALAPPDATA")):
            if base:
                cands.append(Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe")
    else:
        for n in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
            p = shutil.which(n)
            if p:
                cands.append(Path(p))
        cands.append(Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
    for c in cands:
        if c.exists():
            return str(c)
    return None


def open_browser(cfg: Config, url: str, spki: str | None, user: str) -> None:
    chrome = find_chrome()
    if not chrome:
        _print(f"Chrome not found; opening the default browser on {url}")
        webbrowser.open(url)
        return
    profile = cfg.cache_dir / f"chrome-profile-{user}"
    args = [chrome, f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check", "--new-window"]
    if spki:
        # trust only this mockup's own certificate, only in this dedicated profile
        args.append(f"--ignore-certificate-errors-spki-list={spki}")
    args.append(url)
    subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


async def _serve(cfg: Config, users: list[str], use_https: bool, open_chrome: bool) -> None:
    import uvicorn
    from aiohttp import web

    from .app import create_app
    from .proxy import make_proxy, ssl_context

    secret = secrets.token_urlsafe(24)
    backend_port = int(cfg.server.get("backend_port", 8765))
    proxy_port = int(cfg.server.get("proxy_port", 8443))
    app = create_app(cfg, secret)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=backend_port, log_level="warning", ws="websockets-sansio",
                                           timeout_keep_alive=30))
    app.state.request_quit = lambda: setattr(server, "should_exit", True)

    ctx, spki = None, None
    if use_https:
        from .certs import ensure_cert, spki_hash

        crt, key = ensure_cert(cfg.config_dir / "certs")
        ctx, spki = ssl_context(crt, key), spki_hash(crt)
    runners = []
    urls = []
    for i, u in enumerate(users):
        papp = make_proxy(f"http://127.0.0.1:{backend_port}", u, secret, cfg.identity_header,
                          int(cfg.server.get("upload_limit_mb", 200)))
        runner = web.AppRunner(papp, access_log=None)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", proxy_port + i, ssl_context=ctx)
        await site.start()
        runners.append(runner)
        url = f"{'https' if use_https else 'http'}://localhost:{proxy_port + i}/"
        urls.append((u, url))
    if hasattr(signal, "SIGBREAK"):  # Windows: closing the console window
        signal.signal(signal.SIGBREAK, lambda *_: setattr(server, "should_exit", True))
    for u, url in urls:
        _print(f"{u}: {url}")
    _print(f"data root: {cfg.root}")
    _print("close this window or use File › Quit to stop (open workspaces are written back first)")

    async def opener():
        while not server.started:
            await asyncio.sleep(0.1)
        if open_chrome:
            for u, url in urls:
                open_browser(cfg, url, spki, u)

    asyncio.get_running_loop().create_task(opener())
    try:
        await server.serve()
    finally:
        for r in runners:
            await r.cleanup()
        _print("stopped")


def cmd_start(a) -> None:
    cfg = load_config(a.data_root)
    ensure_mock_data(cfg)
    users = pick_user(cfg, a.user)
    if a.port:
        cfg.server["proxy_port"] = a.port
    if a.backend_port:
        cfg.server["backend_port"] = a.backend_port
    https = cfg.server.get("https", True) and not a.http
    asyncio.run(_serve(cfg, users, https, not a.no_browser))


def cmd_generate(a) -> None:
    from .mock.generator import SEED, generate

    cfg = load_config(a.data_root)
    p = generate(cfg.hdf5_dir, a.seed or SEED)
    _print(f"mock data written to {cfg.hdf5_dir}; true values in {p}")


def cmd_reset(a) -> None:
    cfg = load_config(a.data_root)
    if not a.yes:
        ans = input(f"Restore the mock data and EMPTY every user folder under {cfg.users_dir}? [y/N] ")
        if ans.strip().lower() != "y":
            return
    for p in cfg.users_dir.iterdir():
        if p.is_dir():
            shutil.rmtree(p)
    for p in (cfg.shared_dir / "results.sqlite", ):
        p.unlink(missing_ok=True)
    shutil.rmtree(cfg.cache_dir, ignore_errors=True)
    cfg.cache_dir.mkdir()
    cmd_generate(a)
    load_config(a.data_root)
    _print("reset done")


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="paillasse", description="Paillasse standalone mockup")
    p.add_argument("--data-root", type=Path, default=None, help="data root (default: paillasse-data next to the program)")
    sub = p.add_subparsers(dest="cmd")
    s = sub.add_parser("start", help="start server, proxy and Chrome (default)")
    for sp in (p, s):
        sp.add_argument("--user", action="append", help="user name (repeat for several users, one proxy port each)")
        sp.add_argument("--http", action="store_true", help="plain http on localhost (fallback)")
        sp.add_argument("--no-browser", action="store_true")
        sp.add_argument("--port", type=int, help="proxy port (default 8443)")
        sp.add_argument("--backend-port", type=int)
    g = sub.add_parser("generate", help="regenerate the mock data from a seed")
    g.add_argument("--seed", type=int)
    r = sub.add_parser("reset", help="restore the mock data and empty the users' folders")
    r.add_argument("--yes", action="store_true")
    r.add_argument("--seed", type=int)
    for sp in (s, g, r):  # also accepted after the command: `paillasse reset --data-root D`
        sp.add_argument("--data-root", type=Path, default=argparse.SUPPRESS)
    a = p.parse_args(argv)
    {"generate": cmd_generate, "reset": cmd_reset}.get(a.cmd, cmd_start)(a)


if __name__ == "__main__":
    main()
