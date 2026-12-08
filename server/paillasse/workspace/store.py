"""Workspaces: one SQLite file per session (REQ-WS-001..012).

The workspace keeps the data it uses (arrays, with each source file's path and hash), every
command, the document state with its undo and redo history, and the window layout.

Storage rules (the same in the mockup and on the portal):
- the reference copy is in the owner's directory; it is never written in place;
- the server works on a copy in its cache folder (WAL never used on the reference copy);
- after each sync and on close, the cache copy is written back atomically (temporary file,
  then rename), so a crash during write-back never leaves a corrupted workspace;
- a lease in the results store lets only one server session hold a workspace for writing.

Arrays are stored in an xarray-compatible layout: one row per variable with its dims, dtype,
shape and attrs (see `to_dataset_dict`, which builds a CF contiguous-ragged dataset that
`xarray.Dataset(**d)` accepts).
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

FORMAT_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS curves (id TEXT PRIMARY KEY, load_id TEXT, attrs TEXT, units TEXT, x TEXT, y TEXT,
    names TEXT, n INTEGER, source TEXT);
CREATE TABLE IF NOT EXISTS variables (curve_id TEXT, name TEXT, dims TEXT, dtype TEXT, shape TEXT, attrs TEXT,
    data BLOB, PRIMARY KEY (curve_id, name));
CREATE TABLE IF NOT EXISTS sources (path TEXT PRIMARY KEY, hash TEXT, first_loaded TEXT);
CREATE TABLE IF NOT EXISTS commands (seq INTEGER PRIMARY KEY, at TEXT, user TEXT, cmd TEXT);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS history (idx INTEGER PRIMARY KEY, step TEXT);
"""


def _connect(path: Path) -> sqlite3.Connection:
    c = sqlite3.connect(path, timeout=10, check_same_thread=False)
    c.execute("PRAGMA journal_mode = DELETE")  # never WAL (reference copies may sit on NFS)
    return c


def create(path: Path, owner: str, name: str) -> None:
    c = _connect(path)
    with c:
        c.executescript(SCHEMA)
        for k, v in {"name": name, "owner": owner, "created": time.strftime("%Y-%m-%d %H:%M:%S"),
                     "format_version": str(FORMAT_VERSION), "private": "0"}.items():
            c.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (k, v))
    c.close()


def is_valid(path: Path) -> bool:
    try:
        c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        ok = c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        c.execute("SELECT COUNT(*) FROM meta").fetchone()
        c.close()
        return ok
    except sqlite3.Error:
        return False


def migrate(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)
    row = c.execute("SELECT value FROM meta WHERE key = 'format_version'").fetchone()
    v = int(row[0]) if row else 0
    # future format migrations go here, in order
    if v < FORMAT_VERSION:
        c.execute("INSERT OR REPLACE INTO meta VALUES ('format_version', ?)", (str(FORMAT_VERSION),))
        c.commit()


def apply_patch(doc, ops: list[dict]):
    """Apply a patch from the browser (web/src/history.ts): {p: path, v: value} sets (creating
    missing parents), {p: path, d: 1} deletes an object key, {p: path, t: n} truncates an array.
    The document is changed in place and returned."""
    holder = {"r": doc}
    for op in ops:
        path = ["r", *op["p"]]
        node = holder
        for i, k in enumerate(path[:-1]):
            nxt = node[k] if (isinstance(node, dict) and k in node) or (isinstance(node, list) and isinstance(k, int) and k < len(node)) else None
            if not isinstance(nxt, (dict, list)):
                nxt = [] if isinstance(path[i + 1], int) else {}
                _put(node, k, nxt)
            node = nxt
        last = path[-1]
        if "v" in op:
            _put(node, last, op["v"])
        elif op.get("d") == 1:
            if not isinstance(node, dict):
                raise ValueError("bad patch: delete in an array")
            node.pop(last, None)
        elif "t" in op:
            arr = node[last]
            if not isinstance(arr, list):
                raise ValueError("bad patch: truncate on something that is not an array")
            del arr[int(op["t"]):]
        else:
            raise ValueError("bad patch operation")
    return holder["r"]


def _put(node, k, v):
    if isinstance(node, list):
        k = int(k)
        if k < len(node):
            node[k] = v
        elif k == len(node):
            node.append(v)
        else:
            node.extend([None] * (k - len(node)))
            node.append(v)
    else:
        node[k] = v


@dataclass
class Handle:
    owner: str
    name: str
    user: str
    session: str
    readonly: bool
    ref_path: Path  # reference copy in the owner's directory
    work_path: Path  # working copy in the cache
    conn: sqlite3.Connection
    lock: threading.RLock = field(default_factory=threading.RLock)
    curves_cache: dict = field(default_factory=dict)  # id -> {meta, arrays}
    dirty: bool = False
    last_seq: int = 0
    _metas: list | None = None  # curve_metas, parsed once (invalidated when curves are added)
    _metas_by_id: dict | None = None
    write_s: float = 0.0  # how long the last write-back took
    # state parts as last received whole or patched, with their version: a patch applies to them
    _state_cache: dict = field(default_factory=dict)

    @property
    def key(self) -> str:
        return f"{self.owner}/{self.name}"

    # -- metadata ------------------------------------------------------------
    def meta(self) -> dict:
        with self.lock:
            return dict(self.conn.execute("SELECT key, value FROM meta").fetchall())

    def set_meta(self, key: str, value: str) -> None:
        self._check_write()
        with self.lock, self.conn:
            self.conn.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (key, value))
        self.dirty = True

    def _check_write(self):
        if self.readonly:
            raise PermissionError("workspace opened read-only")

    # -- data ----------------------------------------------------------------
    def add_curves(self, load_id: str, curves: list) -> None:
        """Store curves (paillasse.data.hdf5_reader.Curve) and their arrays."""
        self._check_write()
        now = time.strftime("%Y-%m-%d %H:%M:%S")
        with self.lock, self.conn:
            for cv in curves:
                m = cv.meta()
                self.conn.execute("INSERT OR REPLACE INTO curves VALUES (?,?,?,?,?,?,?,?,?)",
                                  (cv.id, load_id, json.dumps(m["attrs"]), json.dumps(m["units"]), cv.x, cv.y,
                                   json.dumps(m["names"]), m["n"], json.dumps(cv.source)))
                for name, arr in cv.arrays.items():
                    a = np.ascontiguousarray(arr, dtype="<f8")
                    self.conn.execute("INSERT OR REPLACE INTO variables VALUES (?,?,?,?,?,?,?)",
                                      (cv.id, name, json.dumps(["obs"]), "float64", json.dumps(list(a.shape)),
                                       json.dumps({"units": cv.units.get(name, "")}), a.tobytes()))
                if cv.source.get("file"):
                    self.conn.execute("INSERT OR IGNORE INTO sources VALUES (?,?,?)", (cv.source["file"], cv.source["hash"], now))
                self.curves_cache[cv.id] = {"meta": m, "arrays": {k: np.asarray(v, float) for k, v in cv.arrays.items()}}
            self._metas = self._metas_by_id = None
        self.dirty = True

    def curve_metas(self) -> list[dict]:
        """Every curve's metadata. Parsed from the database once, then served from memory until
        curves are added (callers must not modify the dictionaries)."""
        with self.lock:  # one connection serves the request threads: reads take the lock too
            if self._metas is None:
                rows = self.conn.execute("SELECT id, load_id, attrs, units, x, y, names, n FROM curves").fetchall()
                self._metas = [{"id": r[0], "load_id": r[1], "attrs": json.loads(r[2]), "units": json.loads(r[3]), "x": r[4],
                                "y": r[5], "names": json.loads(r[6]), "n": r[7]} for r in rows]
                self._metas_by_id = {m["id"]: m for m in self._metas}
            return self._metas

    def metas_by_id(self) -> dict[str, dict]:
        self.curve_metas()
        return self._metas_by_id  # type: ignore[return-value]

    def arrays_many(self, ids: list[str]) -> dict[str, dict[str, np.ndarray]]:
        """Arrays of many curves: those not in memory are read in batches of 500, not one query each."""
        out = {cid: self.curves_cache[cid]["arrays"] for cid in ids if cid in self.curves_cache}
        todo = [cid for cid in dict.fromkeys(ids) if cid not in out]
        for i in range(0, len(todo), 500):
            chunk = todo[i:i + 500]
            with self.lock:
                rows = self.conn.execute(f"SELECT curve_id, name, data FROM variables WHERE curve_id IN ({','.join('?' * len(chunk))})",
                                         chunk).fetchall()
            got: dict[str, dict] = {}
            for cid, name, d in rows:
                got.setdefault(cid, {})[name] = np.frombuffer(d, dtype="<f8").copy()
            for cid, arrs in got.items():
                self.curves_cache[cid] = {"arrays": arrs}
                out[cid] = arrs
        return out

    def arrays(self, curve_id: str) -> dict[str, np.ndarray]:
        c = self.curves_cache.get(curve_id)
        if c:
            return c["arrays"]
        with self.lock:
            rows = self.conn.execute("SELECT name, data FROM variables WHERE curve_id = ?", (curve_id,)).fetchall()
        if not rows:
            raise KeyError(f"curve {curve_id} not in workspace")
        arrs = {n: np.frombuffer(d, dtype="<f8").copy() for n, d in rows}
        self.curves_cache[curve_id] = {"arrays": arrs}
        return arrs

    def sources(self) -> list[dict]:
        with self.lock:
            return [{"path": p, "hash": h, "first_loaded": t} for p, h, t in self.conn.execute("SELECT * FROM sources").fetchall()]

    # -- commands and state -----------------------------------------------------

    def sync(self, seq: int, commands: list[dict], state: dict | None, history: dict | None = None,
             patch: dict | None = None, versions: dict | None = None) -> tuple[int, bool, bool]:
        """Append commands (idempotent by seq), store the document state and the changed part of
        the undo history. Returns the last seq, whether the history was stored (it is refused,
        and nothing of it written, when it would leave a gap: the browser then sends all of it),
        and whether the state patches applied.

        State parts come whole (`state`, with their version in `versions`) or as a patch on the
        version the server holds (`patch` = {key: {from, ops}}, ops as in web/src/history.ts). A
        patch on another version is refused, nothing of it applied: the browser then sends the
        part whole."""
        self._check_write()
        now = time.strftime("%Y-%m-%d %H:%M:%S")
        stored = True
        state_ok = True
        with self.lock, self.conn:
            for i, cmd in enumerate(commands):
                s = int(cmd.get("seq", seq - len(commands) + 1 + i))
                self.conn.execute("INSERT OR IGNORE INTO commands VALUES (?,?,?,?)", (s, now, self.user, json.dumps(cmd)))
            if state is not None:
                for k, v in state.items():
                    self.conn.execute("INSERT OR REPLACE INTO state VALUES (?, ?)", (k, json.dumps(v)))
                    ver = (versions or {}).get(k)
                    self._state_cache[k] = (int(ver), v) if isinstance(ver, int) else None
            for k, p in (patch or {}).items():
                cached = self._state_cache.get(k)
                if not cached or cached[0] != int(p["from"]):
                    state_ok = False
                    continue
                try:
                    v = apply_patch(cached[1], p["ops"])
                except (ValueError, KeyError, TypeError, IndexError):
                    # the copy may be half changed: forget it, the browser sends the part whole
                    self._state_cache.pop(k, None)
                    state_ok = False
                    continue
                self.conn.execute("INSERT OR REPLACE INTO state VALUES (?, ?)", (k, json.dumps(v)))
                self._state_cache[k] = (int(p["from"]) + 1, v)
            if history is not None:
                stored = self._store_history(history)
            row = self.conn.execute("SELECT MAX(seq) FROM commands").fetchone()
            self.last_seq = int(row[0] or 0)
        self.dirty = True
        return self.last_seq, stored, state_ok

    def _store_history(self, history: dict) -> bool:
        """history = {from, steps, n, pos}: steps replace entries from `from` on; the history has n
        steps, the first `pos` of which are done (undoable), the rest undone (redoable)."""
        start, steps, n, pos = int(history["from"]), history["steps"], int(history["n"]), int(history["pos"])
        if not (0 <= start and start + len(steps) == n and 0 <= pos <= n):
            raise ValueError("malformed undo history")
        have = self.conn.execute("SELECT COUNT(*), COALESCE(MAX(idx) + 1, 0) FROM history").fetchone()
        if have[0] != have[1] or start > have[0]:
            return False
        self.conn.execute("DELETE FROM history WHERE idx >= ?", (start,))
        self.conn.executemany("INSERT INTO history VALUES (?, ?)", ((start + i, json.dumps(st)) for i, st in enumerate(steps)))
        self.conn.execute("INSERT OR REPLACE INTO state VALUES ('history_pos', ?)", (json.dumps(pos),))
        self.conn.execute("DELETE FROM state WHERE key IN ('undo', 'redo')")  # the old format: whole documents
        return True

    def state(self) -> dict:
        with self.lock:
            st = {k: json.loads(v) for k, v in self.conn.execute("SELECT key, value FROM state").fetchall()}
            try:
                st["history"] = [json.loads(v) for (v,) in self.conn.execute("SELECT step FROM history ORDER BY idx")]
            except sqlite3.OperationalError:  # opened read-only before the table existed
                st["history"] = []
            return st

    def commands(self) -> list[dict]:
        with self.lock:
            return [json.loads(c) for (c,) in self.conn.execute("SELECT cmd FROM commands ORDER BY seq").fetchall()]

    def max_seq(self) -> int:
        with self.lock:
            row = self.conn.execute("SELECT MAX(seq) FROM commands").fetchone()
        return int(row[0] or 0)

    def changed_sources(self, resolve) -> list[dict]:
        """Source files gone or changed since they were loaded. resolve(path) -> Path | None."""
        from ..data.hdf5_reader import file_hash

        out = []
        for s in self.sources():
            p = resolve(s["path"])
            if p is None or not p.exists():
                out.append({"path": s["path"], "problem": "missing"})
            elif file_hash(p) != s["hash"]:
                out.append({"path": s["path"], "problem": "changed since loaded"})
        return out


_BAD_NAME = set('/\\:*?"<>|')


def check_name(name: str, what: str) -> None:
    if (not isinstance(name, str) or not name or len(name) > 120 or name.startswith(".") or name != name.strip()
            or any(ch in _BAD_NAME or ord(ch) < 32 for ch in name)):
        raise ValueError(f"invalid {what} name: {name!r}" if isinstance(name, str) else f"invalid {what} name")


def _meta_of(p: Path) -> dict:
    try:
        c = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
        try:
            return dict(c.execute("SELECT key, value FROM meta").fetchall())
        finally:
            c.close()
    except sqlite3.Error:
        return {"error": "unreadable"}


class WorkspaceManager:
    def __init__(self, infra):
        self.infra = infra
        self.open: dict[str, Handle] = {}  # session -> handle
        self._lock = threading.Lock()

    def ref_path(self, owner: str, name: str) -> Path:
        """The file of a workspace. Names and owners come from the browser: they are checked so a
        name never leaves the owner's workspaces folder ('../x', 'a/b', '.hidden')."""
        check_name(owner, "user")
        check_name(name, "workspace")
        return self.infra.files.user_dir(owner) / "workspaces" / f"{name}.paillasse"

    def _known_owner(self, owner: str, user: str) -> None:
        # another user's folder is never created by a request that names them
        if owner != user and owner not in self.infra.files.list_users():
            raise FileNotFoundError(f"workspace {owner} not found")

    def list(self, user: str) -> list[dict]:
        out = []
        for owner in self.infra.files.list_users():
            d = self.infra.files.user_dir(owner) / "workspaces"
            for p in sorted(d.glob("*.paillasse")):
                meta = _meta_of(p)
                private = meta.get("private") == "1"
                if owner != user and private:
                    continue
                key = f"{owner}/{p.stem}"
                out.append({"owner": owner, "name": p.stem, "private": private, "modified": time.strftime(
                    "%Y-%m-%d %H:%M", time.localtime(p.stat().st_mtime)), "lease": self.infra.results.lease_holder(key),
                    "size": p.stat().st_size})
        return out

    def create(self, owner: str, name: str) -> None:
        ref = self.ref_path(owner, name)
        if ref.exists():
            raise FileExistsError(f"workspace '{name}' exists")
        tmp = ref.with_name(ref.name + ".new")
        create(tmp, owner, name)
        os.replace(tmp, ref)

    def open_ws(self, owner: str, name: str, user: str, readonly: bool, session: str | None = None,
                takeover: bool = False) -> Handle:
        self._known_owner(owner, user)
        ref = self.ref_path(owner, name)
        if not ref.exists() or (owner != user and _meta_of(ref).get("private") == "1"):
            raise FileNotFoundError(f"workspace {owner}/{name} not found")  # private: as if it did not exist
        old = self.open.get(session or "")
        if old is not None and (old.user != user or old.key != f"{owner}/{name}"):
            session = None  # a session id is the client's to reuse (reopen after a restart), not another's
        if old is not None and session:
            self.close(session)  # the same workspace reopened under its own session id: no leaked handle
        session = session or uuid.uuid4().hex
        key = f"{owner}/{name}"
        if owner != user:
            readonly = True
        if not readonly:
            lease = self.infra.results.acquire_lease(key, user, session)
            if not lease["ok"] and takeover and lease["holder"] == user:
                # the same user left it open in another tab (or the tab died): close that one first
                for old in [hh for hh in self.open.values() if hh.key == key and not hh.readonly]:
                    self.close(old.session)
                self.infra.results.release_lease(key, self.infra.results.lease_session(key) or "")
                lease = self.infra.results.acquire_lease(key, user, session)
            if not lease["ok"]:
                raise PermissionError(f"workspace is open for writing by {lease['holder']}; open it read-only")
        if readonly:
            work = self.infra.cache.path_for(user, f"ro-{owner}-{name}-{session[:8]}")
            shutil.copyfile(ref, work)
        else:
            work = self.infra.cache.path_for(owner, name)
            # a newer, valid cache copy (e.g. after a crash before write-back) is kept
            if not (work.exists() and work.stat().st_mtime >= ref.stat().st_mtime and is_valid(work)):
                shutil.copyfile(ref, work)
        conn = _connect(work)
        if not readonly:
            migrate(conn)
        h = Handle(owner, name, user, session, readonly, ref, work, conn)
        h.last_seq = h.max_seq()
        with self._lock:
            self.open[session] = h
        return h

    def get(self, session: str) -> Handle:
        h = self.open.get(session)
        if not h:
            raise KeyError("workspace session not open (server restarted?)")
        return h

    def write_back(self, h: Handle) -> None:
        if h.readonly or not h.dirty:
            return
        t0 = time.perf_counter()
        with h.lock:
            h.conn.commit()
            tmp = h.work_path.with_name(h.work_path.name + ".snap")
            dst = sqlite3.connect(tmp)
            h.conn.backup(dst)
            dst.close()
            self.infra.files.atomic_write(tmp, h.ref_path)
            tmp.unlink(missing_ok=True)
            h.dirty = False
        self.index(h)
        h.write_s = time.perf_counter() - t0

    def index(self, h: Handle) -> None:
        state = h.state()
        doc = state.get("doc") or {}
        entries: dict = {}
        for m in h.curve_metas():
            a = m["attrs"]
            k = (a.get("technology"), a.get("maskset"), a.get("lot"), a.get("wafer"), a.get("test_plan"), a.get("release"))
            entries[k] = {"technology": k[0], "maskset": k[1], "lot": k[2], "wafer": k[3], "test_plan": k[4], "release": k[5]}
        rows = list(entries.values())
        for w in (doc.get("windows") or {}).values():
            kind = w.get("kind")
            if kind in ("extraction", "tddb"):
                rows.append({"analysis": kind, "parameter": w.get("recipe") or w.get("title")})
        if rows and rows[0].get("maskset"):
            for r in rows:
                r.setdefault("technology", rows[0]["technology"])
                r.setdefault("maskset", rows[0]["maskset"])
        self.infra.results.index_workspace(h.key, h.owner, rows, h.meta().get("private") == "1")

    def close(self, session: str) -> None:
        h = self.open.pop(session, None)
        if not h:
            return
        try:
            self.write_back(h)
        finally:
            h.conn.close()
            if h.readonly:
                h.work_path.unlink(missing_ok=True)
            else:
                self.infra.results.release_lease(h.key, h.session)

    def close_all(self) -> None:
        for s in list(self.open):
            self.close(s)


def to_dataset_dict(h: Handle) -> dict:
    """CF contiguous ragged array representation of every curve, for xarray.Dataset(**d)."""
    metas = h.curve_metas()
    names = sorted({n for m in metas for n in m["names"]})
    sizes = np.array([m["n"] for m in metas], dtype=np.int64)
    data_vars: dict = {"row_size": (("curve",), sizes, {"sample_dimension": "obs"})}
    for n in names:
        parts = [h.arrays(m["id"]).get(n, np.full(m["n"], np.nan)) for m in metas]
        data_vars[n] = (("obs",), np.concatenate(parts) if parts else np.zeros(0), {})
    attr_names = sorted({k for m in metas for k in m["attrs"]})
    for a in attr_names:
        vals = [m["attrs"].get(a) for m in metas]
        if all(isinstance(v, (int, float)) or v is None for v in vals):
            data_vars[f"attr_{a}"] = (("curve",), np.array([np.nan if v is None else v for v in vals], float), {})
        else:
            data_vars[f"attr_{a}"] = (("curve",), np.array(["" if v is None else str(v) for v in vals]), {})
    return {"data_vars": data_vars, "coords": {"curve": [m["id"] for m in metas]}, "attrs": h.meta()}
