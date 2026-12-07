"""ASGI application: REST for catalogue, data and analyses, WebSocket for command sync."""

from __future__ import annotations

import asyncio
import io
import json
import logging
import struct
import time
import uuid
from contextlib import asynccontextmanager
from logging.handlers import RotatingFileHandler
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import __version__
from .analysis import cleaning, extract, stats, tddb
from .config import Config
from .infra.factory import Infra, build
from .report import pptx_report
from .workspace.store import WorkspaceManager

log = logging.getLogger("paillasse")

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"


def create_app(cfg: Config, proxy_secret: str | None, web_dist: Path | None = None) -> FastAPI:
    infra: Infra = build(cfg, proxy_secret)
    wm = WorkspaceManager(infra)
    @asynccontextmanager
    async def lifespan(_app):
        yield
        await run_in_threadpool(wm.close_all)  # write back every open workspace

    app = FastAPI(title="Paillasse", version=__version__, docs_url=None, redoc_url=None, lifespan=lifespan)
    app.state.infra = infra
    app.state.wm = wm
    _setup_logging(cfg)
    limit = int(cfg.server.get("upload_limit_mb", 200)) * 1024 * 1024

    # ------------------------------------------------------------ identity
    @app.middleware("http")
    async def identity(request: Request, call_next):
        if request.url.path.startswith("/api/"):
            user = infra.identity.user_from_headers(request.headers)
            if not user:
                return JSONResponse({"error": "no identity: the app is reachable only through the portal (local proxy)"}, 403)
            request.state.user = user
            cl = request.headers.get("content-length")
            if cl and int(cl) > limit:
                return JSONResponse({"error": f"upload larger than the {limit // 2**20} MB limit"}, 413)
        try:
            return await call_next(request)
        except Exception as e:  # a user-visible error says what failed and what to do
            log.exception("request failed: %s", request.url.path)
            return JSONResponse({"error": str(e)}, 500)

    def user_of(request: Request) -> str:
        return request.state.user

    def handle(request: Request, session: str, write: bool = False):
        try:
            h = wm.get(session)
        except KeyError:
            raise HTTPException(409, "workspace session not open (server restarted?): reopen it")
        if h.user != user_of(request):
            raise HTTPException(403, "not your session")
        if write and h.readonly:
            raise HTTPException(403, "workspace opened read-only")
        return h

    # ------------------------------------------------------------ session
    @app.get("/api/session")
    def session(request: Request):
        u = user_of(request)
        return {"user": u, "admin": infra.identity.is_admin(u), "version": __version__,
                "implementations": cfg.implementations}

    @app.post("/api/quit")
    async def quit_app(request: Request):
        """File › Quit: write back every open workspace, then stop the server."""
        await run_in_threadpool(wm.close_all)
        cb = getattr(app.state, "request_quit", None)
        if cb:
            asyncio.get_running_loop().call_later(0.3, cb)
        return {"ok": True}

    @app.post("/api/client-error")
    async def client_error(request: Request):
        body = await request.json()
        log.error("browser error user=%s: %s", user_of(request), json.dumps(body)[:2000])
        return {"ok": True}

    # ------------------------------------------------------------ catalogue
    @app.get("/api/catalog/technologies")
    def technologies():
        return infra.data.technologies()

    @app.get("/api/catalog/masksets")
    def masksets(technology: str):
        return infra.data.masksets(technology)

    @app.get("/api/catalog/wafers")
    def wafers(technology: str, maskset: str):
        return {"lots": infra.data.wafers(technology, maskset), "geometry": infra.geometry.get(maskset)}

    @app.post("/api/catalog/testplans")
    async def testplans(request: Request):
        b = await request.json()
        plans = infra.data.test_plans(b["technology"], b["maskset"], b["wafers"])
        lots = sorted({w["lot"] for w in b["wafers"]})
        return {"test_plans": plans, "existing": infra.results.counts_for(b["maskset"], lots)}

    @app.post("/api/catalog/rescan")
    def rescan():
        infra.data.rescan()
        return {"ok": True, "errors": getattr(infra.data, "errors", [])}

    @app.get("/api/geometry/{maskset}")
    def geometry(maskset: str):
        g = infra.geometry.get(maskset)
        return {"geometry": g, "fallback": g is None}

    # ------------------------------------------------------------ workspaces
    @app.get("/api/workspaces")
    def list_ws(request: Request):
        return wm.list(user_of(request))

    @app.post("/api/workspaces")
    async def create_ws(request: Request):
        b = await request.json()
        try:
            wm.create(user_of(request), b["name"])
        except (ValueError, FileExistsError) as e:
            raise HTTPException(400, str(e))
        return {"ok": True}

    @app.post("/api/workspaces/open")
    async def open_ws(request: Request):
        b = await request.json()
        u = user_of(request)
        try:
            h = await run_in_threadpool(wm.open_ws, b.get("owner", u), b["name"], u, bool(b.get("readonly")), b.get("session"),
                                    bool(b.get("takeover")))
        except PermissionError as e:
            raise HTTPException(423, str(e))
        except FileNotFoundError as e:
            raise HTTPException(404, str(e))
        return {"session": h.session, "owner": h.owner, "name": h.name, "readonly": h.readonly, "meta": h.meta(),
                "state": h.state(), "last_seq": h.last_seq, "curves": h.curve_metas(),
                "changed_sources": h.changed_sources(cfg.hdf5_dir)}

    @app.post("/api/ws/{session}/close")
    async def close_ws(request: Request, session: str):
        handle(request, session)
        await run_in_threadpool(wm.close, session)
        return {"ok": True}

    @app.post("/api/ws/{session}/meta")
    async def set_meta(request: Request, session: str):
        h = handle(request, session, write=True)
        b = await request.json()
        for k, v in b.items():
            if k in ("private", "title", "comment"):
                h.set_meta(k, str(v))
        await run_in_threadpool(wm.write_back, h)
        return h.meta()

    @app.get("/api/workspaces/download")
    def download(request: Request, owner: str, name: str):
        u = user_of(request)
        p = wm.ref_path(owner, name)
        if not p.exists():
            raise HTTPException(404, "not found")
        lst = {(w["owner"], w["name"]) for w in wm.list(u)}
        if (owner, name) not in lst:
            raise HTTPException(403, "private workspace")
        return FileResponse(p, filename=f"{name}.paillasse", media_type="application/vnd.sqlite3")

    @app.post("/api/workspaces/upload")
    async def upload(request: Request, file: UploadFile = File(...), name: str = Form(...)):
        from .workspace.store import is_valid

        u = user_of(request)
        dst = wm.ref_path(u, name)
        if dst.exists():
            raise HTTPException(400, f"workspace '{name}' exists")
        tmp = dst.with_name(dst.name + ".upload")
        tmp.write_bytes(await file.read())
        if not is_valid(tmp):
            tmp.unlink()
            raise HTTPException(400, "not a valid Paillasse workspace")
        tmp.replace(dst)
        return {"ok": True}

    # ------------------------------------------------------------ data
    @app.post("/api/ws/{session}/load")
    async def load(request: Request, session: str):
        h = handle(request, session, write=True)
        b = await request.json()

        def work():
            curves = infra.data.load(b["technology"], b["maskset"], b["wafers"], b["test_plans"])
            load_id = b.get("load_id") or uuid.uuid4().hex[:12]
            h.add_curves(load_id, curves)
            flags = cleaning.clean([{"id": c.id, "attrs": c.attrs, "arrays": c.arrays, "x": c.x, "y": c.y} for c in curves])
            wm.write_back(h)
            return {"load_id": load_id, "curves": [dict(c.meta(), load_id=load_id) for c in curves], "flags": flags}

        return await run_in_threadpool(work)

    @app.post("/api/ws/{session}/arrays")
    async def arrays(request: Request, session: str):
        """Binary: uint32 header length, JSON index, padding to 8, then float64 arrays."""
        h = handle(request, session)
        ids = (await request.json())["ids"]
        index, chunks, off = [], [], 0
        for cid in ids:
            try:
                arrs = h.arrays(cid)
            except KeyError:
                continue
            for name, a in arrs.items():
                a = np.ascontiguousarray(a, dtype="<f8")
                index.append([cid, name, off, a.size])
                chunks.append(a.tobytes())
                off += a.size
        head = json.dumps(index).encode()
        pad = (8 - (4 + len(head)) % 8) % 8
        body = struct.pack("<I", len(head) + pad) + head + b" " * pad + b"".join(chunks)
        return Response(body, media_type="application/octet-stream")

    def get_curves(h, ids: list[str], excluded_points: dict, xname=None, yname=None, filt=None):
        metas = {m["id"]: m for m in h.curve_metas()} if not hasattr(h, "_metas") else h._metas
        out = []
        for cid in ids:
            m = metas.get(cid)
            if not m:
                continue
            arrs = h.arrays(cid)
            x = xname or m["x"]
            y = yname or m["y"]
            if x not in arrs or y not in arrs:
                continue
            keep = np.ones(arrs[x].size, bool)
            for i in excluded_points.get(cid, []):
                if 0 <= i < keep.size:
                    keep[i] = False
            out.append({"id": cid, "attrs": m["attrs"], "arrays": {k: v[keep] for k, v in arrs.items()},
                        "x": x, "y": y})
        return out

    @app.post("/api/ws/{session}/clean")
    async def clean_ep(request: Request, session: str):
        h = handle(request, session)
        b = await request.json()
        curves = get_curves(h, b["ids"], b.get("excluded_points", {}))
        return {"flags": await run_in_threadpool(cleaning.clean, curves), "rules": cleaning.RULES}

    @app.get("/api/recipes")
    def recipes():
        return extract.RECIPES

    @app.post("/api/ws/{session}/extract")
    async def extract_ep(request: Request, session: str):
        h = handle(request, session)
        b = await request.json()

        def work():
            curves = get_curves(h, b["ids"], b.get("excluded_points", {}))
            rows = []
            for c in curves:
                v = extract.run_recipe(b["recipe"], c, b.get("params"))
                rows.append({"id": c["id"], **v.to_dict()})
            vals = [r["value"] for r in rows if r["value"] is not None]
            return {"recipe": b["recipe"], "unit": extract.RECIPES[b["recipe"]]["unit"], "rows": rows,
                    "stats": stats.describe(vals)}

        return await run_in_threadpool(work)

    @app.post("/api/ws/{session}/tddb")
    async def tddb_ep(request: Request, session: str):
        h = handle(request, session)
        b = await request.json()
        jedec = cfg.config_json("jedec_defaults.json")["tddb"]

        def work():
            curves = get_curves(h, b["ids"], b.get("excluded_points", {}))
            cv = [{"id": c["id"], "attrs": c["attrs"], "x": c["arrays"][c["x"]], "y": c["arrays"][c["y"]]} for c in curves]
            if not cv:
                return {"error": "no TDDB curves in the selection"}
            return tddb.analyse(cv, jedec, b.get("options", {}))

        return _jsonable(await run_in_threadpool(work))

    @app.get("/api/jedec")
    def jedec_defaults():
        return cfg.config_json("jedec_defaults.json")

    # ------------------------------------------------------------ team index
    @app.get("/api/index/search")
    def search(request: Request, q: str = "", lot: str = "", maskset: str = "", owner: str = "", analysis: str = ""):
        return infra.results.search({"text": q, "lot": lot, "maskset": maskset, "owner": owner, "analysis": analysis},
                                    user_of(request))

    @app.post("/api/results/publish")
    async def publish(request: Request):
        b = await request.json()
        b["author"] = user_of(request)
        return {"id": infra.results.publish(b)}

    # ------------------------------------------------------------ reports
    @app.post("/api/ws/{session}/report")
    async def report(request: Request, session: str, spec: str = Form(...), images: list[UploadFile] = File(default=[])):
        h = handle(request, session)
        sp = json.loads(spec)
        sp.setdefault("author", h.user)
        sp.setdefault("date", time.strftime("%Y-%m-%d %H:%M"))
        sp["sources"] = h.sources()
        sp.setdefault("provenance", {}).update({"app": f"Paillasse {__version__}", "workspace": h.key,
                                                 "commands": h.max_seq(), "user": h.user})
        imgs = {im.filename: await im.read() for im in images}
        template = cfg.config_dir / "template.pptx"
        data = await run_in_threadpool(pptx_report.build, sp, imgs, template)
        name = f"{h.name}-{time.strftime('%Y%m%d-%H%M%S')}.pptx"
        out = infra.files.user_dir(h.user) / "reports" / name
        out.write_bytes(data)
        return Response(data, media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
                        headers={"Content-Disposition": f'attachment; filename="{name}"', "X-Report-Path": str(out)})

    # ------------------------------------------------------------ WebSocket: command sync
    pending_wb: set = set()

    def schedule_write_back(h, delay: float = 1.0):
        """Write back at most once per `delay` seconds per workspace, and always on close."""
        if h.session in pending_wb:
            return
        pending_wb.add(h.session)

        async def later():
            await asyncio.sleep(delay)
            pending_wb.discard(h.session)
            if h.session in wm.open:
                await run_in_threadpool(wm.write_back, h)

        asyncio.get_running_loop().create_task(later())

    @app.websocket("/ws")
    async def ws(socket: WebSocket):
        user = infra.identity.user_from_headers(socket.headers)
        if not user:
            await socket.close(code=4403)
            return
        await socket.accept()
        try:
            while True:
                msg = await socket.receive_json()
                t = msg.get("type")
                if t == "ping":
                    session_id = msg.get("session")
                    h = wm.open.get(session_id) if session_id else None
                    if h and not h.readonly:
                        infra.results.renew_lease(h.key, h.session)
                    await socket.send_json({"type": "pong", "known": bool(h) or not session_id})
                elif t == "sync":
                    h = wm.open.get(msg["session"])
                    if not h or h.user != user:
                        await socket.send_json({"type": "error", "code": "no-session", "seq": msg.get("seq")})
                        continue
                    if h.readonly:
                        await socket.send_json({"type": "error", "code": "readonly", "seq": msg.get("seq")})
                        continue
                    last = await run_in_threadpool(h.sync, msg["seq"], msg.get("commands", []), msg.get("state"))
                    schedule_write_back(h)
                    await socket.send_json({"type": "ack", "seq": last})
        except WebSocketDisconnect:
            pass

    # ------------------------------------------------------------ static web app
    dist = web_dist or WEB_DIST
    if dist.exists():
        app.mount("/", StaticFiles(directory=dist, html=True), name="web")
    else:
        @app.get("/")
        def no_web():
            return JSONResponse({"error": "web app not built: run scripts/setup_dev.py"}, 500)

    return app


def _jsonable(o):
    if isinstance(o, dict):
        return {str(k): _jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_jsonable(v) for v in o]
    if isinstance(o, (np.floating, float)):
        f = float(o)
        return f if np.isfinite(f) else None
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.bool_):
        return bool(o)
    return o


def _setup_logging(cfg: Config):
    logdir = cfg.root / "shared" / "logs"
    logdir.mkdir(parents=True, exist_ok=True)
    if not any(isinstance(h, RotatingFileHandler) for h in log.handlers):
        fh = RotatingFileHandler(logdir / "paillasse.log", maxBytes=5_000_000, backupCount=5, encoding="utf-8")
        fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        log.addHandler(fh)
        log.setLevel(logging.INFO)
