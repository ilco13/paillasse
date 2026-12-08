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
from .analysis import cleaning, degradation, em, extract, nvm, stats, tddb
from .analysis import recipes as recipes_mod
from .config import Config
from .infra.factory import Infra, build
from .report import pptx_report
from .workflows import sandbox
from .workflows.library import WorkflowError
from .workflows.validate import SCHEMA as WORKFLOW_SCHEMA, validate as validate_workflow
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
            if cl and not cl.isdigit():
                return JSONResponse({"error": "invalid Content-Length"}, 400)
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

    # ------------------------------------------------------------ user preferences (View › Preferences)
    PREFS_MAX = 64_000

    def prefs_path(user: str) -> Path:
        return infra.files.user_dir(user) / "preferences.json"

    @app.get("/api/preferences")
    def get_prefs(request: Request):
        """The user's preferences.json, or {} (the browser fills in the defaults)."""
        p = prefs_path(user_of(request))
        try:
            v = json.loads(p.read_text("utf-8")) if p.exists() else {}
        except (OSError, ValueError) as e:  # a damaged file: defaults, and say so in the log
            log.warning("preferences of %s unreadable (%s): defaults used", user_of(request), e)
            return {}
        return v if isinstance(v, dict) else {}

    @app.post("/api/preferences")
    async def set_prefs(request: Request):
        raw = await request.body()
        if len(raw) > PREFS_MAX:
            raise HTTPException(413, "preferences larger than 64 kB")
        try:
            v = json.loads(raw)
        except ValueError:
            raise HTTPException(400, "preferences must be JSON")
        if not isinstance(v, dict):
            raise HTTPException(400, "preferences must be a JSON object")
        dst = prefs_path(user_of(request))
        tmp = dst.with_name(dst.name + ".new")
        tmp.write_text(json.dumps(v, indent=2, ensure_ascii=False), "utf-8")
        infra.files.atomic_write(tmp, dst)  # never half-written
        tmp.unlink(missing_ok=True)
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

    # ------------------------------------------------------------ HDF5 files
    @app.get("/api/data/files")
    def data_files():
        """Every HDF5 file (examples and data folder) with what it holds."""
        return {"files": infra.data.files(), "upload_limit_mb": int(cfg.server.get("upload_limit_mb", 200))}

    @app.post("/api/data/devices")
    async def data_devices(request: Request):
        """The devices of the chosen files (attributes only, no curve read): to compare files."""
        b = await request.json()
        paths = b.get("files") if isinstance(b, dict) else None
        if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
            raise HTTPException(400, "files: a list of file paths")
        if len(paths) > 200:
            raise HTTPException(400, "at most 200 files at once")
        try:
            files = await run_in_threadpool(infra.data.devices, paths)
        except KeyError as e:
            raise HTTPException(404, str(e).strip("'"))
        # each measurement's x and y arrays, and the name of its sub-curves (Vd steps): to name a point of a curve
        types = cfg.config_json("hdf5_mapping.json").get("measurement_types", {})
        used = {d["meas"] for f in files.values() for d in f["devices"]}
        meas = {m: {"x": t["x"], "y": t["y"][0], "secondary": (t.get("secondary") or {}).get("name")} for m, t in types.items() if m in used}
        return {"files": files, "measurements": meas}

    @app.post("/api/data/upload")
    async def data_upload(request: Request, files: list[UploadFile] = File(...)):
        """Add HDF5 files to the data folder (uploads/<user>/). Each file is checked first."""
        u = user_of(request)
        limit = int(cfg.server.get("upload_limit_mb", 200)) * 1024 * 1024
        added, errors = [], []
        for f in files:
            if f.size is not None and f.size > limit:
                errors.append({"file": f.filename, "error": f"larger than the {limit >> 20} MB limit"})
                continue
            content = await f.read(limit + 1)
            if len(content) > limit:
                errors.append({"file": f.filename, "error": f"larger than the {limit >> 20} MB limit"})
                continue
            try:
                added.append(await run_in_threadpool(infra.data.upload, u, f.filename or "file.h5", content))
            except ValueError as e:
                errors.append({"file": f.filename, "error": str(e)})
        return {"added": added, "errors": errors}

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
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"session": h.session, "owner": h.owner, "name": h.name, "readonly": h.readonly, "meta": h.meta(),
                "state": h.state(), "last_seq": h.last_seq, "curves": h.curve_metas(),
                "changed_sources": h.changed_sources(infra.data.resolve)}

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
        try:
            wm._known_owner(owner, u)
            p = wm.ref_path(owner, name)
        except (ValueError, FileNotFoundError):
            raise HTTPException(404, "not found")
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
        try:
            dst = wm.ref_path(u, name)
        except ValueError as e:
            raise HTTPException(400, str(e))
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
            try:
                if b.get("files"):  # chosen files (optionally some of their wafers)
                    curves = infra.data.load_files(b["files"], b.get("wafers") or None)
                else:  # technology, maskset, wafers, test plans
                    curves = infra.data.load(b["technology"], b["maskset"], b["wafers"], b["test_plans"])
            except KeyError as e:
                raise HTTPException(404, str(e).strip("'"))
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
        many = await run_in_threadpool(h.arrays_many, ids)
        for cid in ids:
            arrs = many.get(cid)
            if arrs is None:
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

    def get_curves(h, ids: list[str], excluded_points: dict, xname=None, yname=None, filt=None, attrs: dict | None = None):
        """Curves of the workspace with their excluded points removed; `attrs` are the Edit database
        values (manual attributes and overrides) sent by the client, which take precedence."""
        metas = h.metas_by_id()
        many = h.arrays_many([cid for cid in ids if cid in metas])
        out = []
        for cid in ids:
            m = metas.get(cid)
            if not m or cid not in many:
                continue
            arrs = many[cid]
            x = xname or m["x"]
            y = yname or m["y"]
            if x not in arrs or y not in arrs:
                continue
            keep = np.ones(arrs[x].size, bool)
            for i in excluded_points.get(cid, []):
                if 0 <= i < keep.size:
                    keep[i] = False
            a = {**m["attrs"], **((attrs or {}).get(cid) or {})}
            out.append({"id": cid, "attrs": a, "arrays": {k: v[keep] for k, v in arrs.items()},
                        "x": x, "y": y, "xname": x, "yname": y, "units": m.get("units") or {}})
        return out

    @app.post("/api/ws/{session}/clean")
    async def clean_ep(request: Request, session: str):
        h = handle(request, session)
        b = await request.json()
        curves = get_curves(h, b["ids"], b.get("excluded_points", {}))
        return {"flags": await run_in_threadpool(cleaning.clean, curves), "rules": cleaning.RULES}

    # ------------------------------------------------------------ recipes: built-in and user-defined
    def recipe_list(user: str) -> dict:
        return {k: {kk: vv for kk, vv in v.items() if not kk.startswith("_")} for k, v in infra.recipes.all(user).items()}

    def resolve(user: str, name: str):
        """A built-in recipe's name, or the user's compiled recipe of that name."""
        if name in extract.RECIPES:
            return name
        r = infra.recipes.user_recipes(user).get(name)
        if r is None:
            raise HTTPException(400, f"unknown recipe {name}: it may be private to another user, or deleted")
        try:
            return recipes_mod.compile_recipe(r, extract.RECIPES)
        except recipes_mod.RecipeError as e:
            raise HTTPException(400, f"recipe {name}: {e}")

    def recipe_call(fn, *a):
        try:
            return fn(*a)
        except recipes_mod.RecipeError as e:
            raise HTTPException(400, str(e))

    @app.get("/api/recipes")
    def recipes(request: Request):
        return recipe_list(user_of(request))

    @app.get("/api/recipes/functions")
    def recipe_functions():
        """The functions a recipe expression may call, for the editor and the manual."""
        return {"functions": {**recipes_mod.SIGNATURES, "attr": "attr('name', default): a numeric attribute of the curve (W, L, Vd, T...)"},
                "names": {"x": "the sweep (x array)", "y": "the measured values (y array)", "n": "number of points",
                          "pi": "π", "e": "e", "inf": "infinity", "nan": "not a number"},
                "limits": {"expression": recipes_mod.MAX_EXPR, "steps": recipes_mod.MAX_STEPS}}

    @app.post("/api/recipes/validate")
    async def recipe_validate(request: Request):
        return {"errors": recipes_mod.validate((await request.json()).get("recipe"), extract.RECIPES)}

    @app.post("/api/recipes/save")
    async def recipe_save(request: Request):
        b = await request.json()
        if len(json.dumps(b)) > recipes_mod.MAX_JSON + 1000:
            raise HTTPException(413, "recipe too large")
        return recipe_call(infra.recipes.save, b.get("folder", "user"), b.get("recipe") or {}, user_of(request))

    @app.post("/api/recipes/delete")
    async def recipe_delete(request: Request):
        b = await request.json()
        recipe_call(infra.recipes.delete, b.get("folder", "user"), str(b.get("name", "")), user_of(request))
        return {"ok": True}

    @app.post("/api/ws/{session}/recipes/try")
    async def recipe_try(request: Request, session: str):
        """Run an unsaved recipe on curves, with each step's value, for the recipe editor."""
        h = handle(request, session)
        b = await request.json()
        r = recipe_call(recipes_mod.compile_recipe, b.get("recipe") or {})

        def work():
            sel = extract.recipe_curves(r, [m for i in b["ids"] if (m := h.metas_by_id().get(i))])[:200]
            rows = [{"id": c["id"], **recipes_mod.run(r, c, None, trace=True).to_dict()}
                    for c in get_curves(h, sel, b.get("excluded_points", {}), attrs=b.get("attrs"))]
            vals = [x["value"] for x in rows if x["value"] is not None]
            return {"rows": rows, "stats": stats.describe(vals)}

        return await run_in_threadpool(work)

    @app.post("/api/ws/{session}/extract")
    async def extract_ep(request: Request, session: str):
        h = handle(request, session)
        b = await request.json()
        recipe = resolve(user_of(request), b["recipe"])

        def work():
            curves = get_curves(h, b["ids"], b.get("excluded_points", {}), attrs=b.get("attrs"))
            rows = []
            for c in curves:
                v = extract.run_any(recipe, c, b.get("params"))
                rows.append({"id": c["id"], **v.to_dict()})
            vals = [r["value"] for r in rows if r["value"] is not None]
            unit = extract.RECIPES[recipe]["unit"] if isinstance(recipe, str) else recipe.get("unit", "")
            # Interp and Event: the unit of the axis they return, from the curves
            unit = unit or next((r["method"].get("unit") for r in rows if r["method"].get("unit")), "")
            return {"recipe": b["recipe"], "unit": unit, "rows": rows, "stats": stats.describe(vals)}

        return await run_in_threadpool(work)

    @app.post("/api/ws/{session}/tddb")
    async def tddb_ep(request: Request, session: str):
        h = handle(request, session)
        b = await request.json()
        jedec = cfg.config_json("jedec_defaults.json")["tddb"]

        def work():
            curves = get_curves(h, b["ids"], b.get("excluded_points", {}), attrs=b.get("attrs"))
            cv = [{"id": c["id"], "attrs": c["attrs"], "x": c["arrays"][c["x"]], "y": c["arrays"][c["y"]]} for c in curves]
            if not cv:
                return {"error": "no TDDB curves in the selection"}
            return tddb.analyse(cv, jedec, b.get("options", {}))

        return _jsonable(await run_in_threadpool(work))

    def life_endpoint(name: str, run):
        async def ep(request: Request, session: str):
            h = handle(request, session)
            b = await request.json()
            jed = cfg.config_json("jedec_defaults.json")

            def work():
                curves = get_curves(h, b["ids"], b.get("excluded_points", {}), attrs=b.get("attrs"))
                if not curves:
                    return {"error": f"no curves for the {name} analysis in the selection"}
                return run(curves, jed, b.get("options", {}))

            return _jsonable(await run_in_threadpool(work))

        app.post(f"/api/ws/{{session}}/{name}")(ep)

    def _em(curves, jed, o):
        cv = [{"id": c["id"], "attrs": c["attrs"], "x": c["arrays"][c["x"]], "y": c["arrays"][c["y"]]} for c in curves]
        return em.analyse(cv, jed["em"], o)

    life_endpoint("em", _em)
    life_endpoint("degradation", lambda curves, jed, o: degradation.analyse(curves, cfg.config_json("degradation_profiles.json"), jed["degradation"], o))
    life_endpoint("nvm", lambda curves, jed, o: nvm.analyse(curves, jed["nvm"], o))

    def _tddb(curves, jed, o):
        cv = [{"id": c["id"], "attrs": c["attrs"], "x": c["arrays"][c["x"]], "y": c["arrays"][c["y"]]} for c in curves]
        return tddb.analyse(cv, jed["tddb"], o)

    ANALYSES = {"tddb": _tddb, "em": _em,
                "degradation": lambda curves, jed, o: degradation.analyse(curves, cfg.config_json("degradation_profiles.json"), jed["degradation"], o),
                "nvm": lambda curves, jed, o: nvm.analyse(curves, jed["nvm"], o)}

    # ------------------------------------------------------------ workflows
    def wf_call(fn, *a, **k):
        try:
            return fn(*a, **k)
        except WorkflowError as e:
            raise HTTPException(400, str(e))

    @app.get("/api/workflows")
    def wf_list(request: Request):
        return {"workflows": infra.workflows.list(user_of(request)), "admin": infra.identity.is_admin(user_of(request))}

    @app.get("/api/workflows/schema")
    def wf_schema():
        return WORKFLOW_SCHEMA

    @app.get("/api/workflows/get")
    def wf_get(request: Request, folder: str, name: str, owner: str = "", version: int | None = None):
        return wf_call(infra.workflows.get, folder, name, user_of(request), owner, version)

    # ------------------------------------------------------------ script editor: sandbox check and API
    @app.post("/api/scripts/check")
    async def script_check(request: Request):
        """The sandbox's refusals for a script, by line, for the editor to underline (runs nothing)."""
        import re as _re
        from .workflows.sandbox import check
        out = []
        for e in check(str((await request.json()).get("code", ""))):
            m = _re.match(r"line (\d+): (.*)", e)
            out.append({"line": int(m.group(1)), "message": m.group(2)} if m else {"line": 1, "message": e})
        return {"errors": out}

    @app.get("/api/scripts/api")
    def script_api():
        """The paillasse API and the modules a script may import, for completion in the editor."""
        import inspect
        from .workflows import runner, sandbox
        methods = []
        for name, f in inspect.getmembers(runner.Paillasse, inspect.isfunction):
            if name.startswith("_"):
                continue
            sig = str(inspect.signature(f)).replace("(self, ", "(").replace("(self)", "()")
            methods.append({"name": name, "signature": f"{name}{sig}", "doc": inspect.getdoc(f) or ""})
        return {"methods": methods, "modules": sorted(sandbox.ALLOWED_MODULES),
                "curve": [{"name": "id", "signature": "id", "doc": "The curve's id."},
                          {"name": "arrays", "signature": "arrays()", "doc": inspect.getdoc(runner.Curve.arrays) or ""},
                          {"name": "get", "signature": "get(attribute, default=None)", "doc": "An attribute of the curve (lot, wafer, device, meas, source_file…)."}]}

    @app.post("/api/workflows/validate")
    async def wf_validate(request: Request):
        return {"errors": validate_workflow((await request.json()).get("workflow"))}

    @app.post("/api/workflows/save")
    async def wf_save(request: Request):
        b = await request.json()
        return wf_call(infra.workflows.save, b.get("folder", "user"), b["workflow"], user_of(request))

    @app.post("/api/workflows/fork")
    async def wf_fork(request: Request):
        b = await request.json()
        return wf_call(infra.workflows.fork, b["folder"], b["name"], user_of(request), b.get("owner", ""), b.get("version"), b.get("new_name"))

    @app.post("/api/ws/{session}/script")
    async def script(request: Request, session: str):
        """Runs a script in the sandbox. Its reads are answered here, on the curves the client
        sends (the visible ones, with their manual attributes); its changes come back as commands."""
        h = handle(request, session)
        b = await request.json()
        ids = list(b.get("ids") or [])
        attrs = b.get("attrs") or {}
        excl = b.get("excluded_points") or {}
        jed = cfg.config_json("jedec_defaults.json")
        metas = h.metas_by_id()
        mine = infra.recipes.user_recipes(user_of(request))

        def rpc(method: str, a: dict):
            if method == "curves":
                match = a.get("match") or {}
                out = []
                for cid in ids:
                    m = metas.get(cid)
                    if not m:
                        continue
                    at = {**m["attrs"], **(attrs.get(cid) or {})}
                    if all(str(at.get(k)) == str(v) for k, v in match.items()):
                        out.append({"id": cid, "attrs": at})
                return out
            if method == "arrays":
                c = get_curves(h, [a["id"]], excl)
                if not c:
                    raise ValueError(f"no curve {a['id']}")
                return {k: v.tolist() for k, v in c[0]["arrays"].items()}
            if method == "extract":
                if isinstance(a["recipe"], dict):  # a recipe written in the script (checked like a library recipe)
                    recipe = recipes_mod.compile_recipe(a["recipe"], extract.RECIPES)
                elif a["recipe"] not in extract.RECIPES and a["recipe"] not in mine:
                    raise ValueError(f"unknown recipe {a['recipe']} (recipes: {', '.join([*extract.RECIPES, *mine])})")
                else:
                    recipe = a["recipe"] if a["recipe"] in extract.RECIPES else recipes_mod.compile_recipe(mine[a["recipe"]], extract.RECIPES)
                # among the given curves (or all), those the recipe runs on, as in an extraction window
                sel = extract.recipe_curves(recipe, [metas[i] for i in (a.get("ids") or ids) if i in metas], a.get("params"))
                return {c["id"]: extract.run_any(recipe, c, a.get("params") or None).to_dict()["value"]
                        for c in get_curves(h, sel, excl, attrs=attrs)}
            if method == "analyse":
                kind = a["kind"]
                if kind not in ANALYSES:
                    raise ValueError(f"unknown analysis {kind} (analyses: {', '.join(ANALYSES)})")
                curves = get_curves(h, a.get("ids") or ids, excl, attrs=attrs)
                return _jsonable(ANALYSES[kind](curves, jed, a.get("options") or {}))
            raise ValueError(f"unknown call {method}")

        limit = float(cfg.server.get("script_timeout_s", 60))
        return _jsonable(await run_in_threadpool(sandbox.run, b.get("code", ""), b.get("params") or {}, rpc, min(float(b.get("timeout_s", limit)), limit)))

    @app.get("/api/degradation/profiles")
    def degradation_profiles():
        return {k: v for k, v in cfg.config_json("degradation_profiles.json").items() if not k.startswith("_")}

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
        graphs_only = sp.get("kind") == "graphs"  # File › Export graphs to PowerPoint: one slide per graph
        data = await run_in_threadpool(pptx_report.build_graphs if graphs_only else pptx_report.build, sp, imgs, template)
        name = f"{h.name}-{'graphs-' if graphs_only else ''}{time.strftime('%Y%m%d-%H%M%S')}.pptx"
        out = infra.files.user_dir(h.user) / "reports" / name
        out.write_bytes(data)
        return Response(data, media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
                        headers={"Content-Disposition": f'attachment; filename="{name}"', "X-Report-Path": str(out)})

    # ------------------------------------------------------------ WebSocket: command sync
    pending_wb: set = set()

    def schedule_write_back(h, delay: float = 1.0):
        """Write back at most once per `delay` seconds per workspace, and always on close. A large
        workspace waits longer (ten times its last write-back), so copying it never takes more than
        a tenth of the time; the commands are safe meanwhile in the working copy and the browser."""
        if h.session in pending_wb:
            return
        pending_wb.add(h.session)
        delay = max(delay, min(60.0, 10 * getattr(h, "write_s", 0.0)))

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
                    try:
                        last, stored, state_ok = await run_in_threadpool(
                            h.sync, msg["seq"], msg.get("commands", []), msg.get("state"), msg.get("history"),
                            msg.get("patch"), msg.get("versions"))
                    except (ValueError, KeyError, TypeError) as e:
                        await socket.send_json({"type": "error", "code": "bad-sync", "message": str(e), "seq": msg.get("seq")})
                        continue
                    schedule_write_back(h)
                    await socket.send_json({"type": "ack", "seq": last, "history": stored, "state": state_ok})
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
