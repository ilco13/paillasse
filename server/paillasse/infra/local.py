"""Mockup implementations of the IT interfaces: everything on one PC, no network."""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import threading
import time
from pathlib import Path
from typing import Mapping

from ..config import Config
from ..data.hdf5_reader import Hdf5Reader


# ---------------------------------------------------------------- identity

class LocalProxyIdentity:
    """Identity from the header the local proxy adds. The header is trusted only when it comes
    with the proxy's per-launch secret, so the app accepts the identity only from the proxy."""

    def __init__(self, cfg: Config, proxy_secret: str | None):
        self.header = cfg.identity_header.lower()
        self.admins = set(cfg.admins)
        self.users = set(cfg.users)
        self.secret = proxy_secret

    def user_from_headers(self, headers: Mapping[str, str]) -> str | None:
        if self.secret and headers.get("x-paillasse-proxy") != self.secret:
            return None
        u = headers.get(self.header)
        return u if u in self.users else None

    def is_admin(self, user: str) -> bool:
        return user in self.admins


# ---------------------------------------------------------------- data provider

class MockDataProvider:
    """Mock catalogue from the HDF5 files in the local folder (mock files and the user's own)."""

    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.reader = Hdf5Reader(cfg.hdf5_dir, cfg.config_json("hdf5_mapping.json"), _aliases(cfg))
        self._files: list[dict] = []
        self._lock = threading.Lock()
        self.rescan()

    def rescan(self) -> None:
        with self._lock:
            scanned = self.reader.scan()
            self._files = [f for f in scanned if "error" not in f]
            self.errors = [f for f in scanned if "error" in f]

    def _sel(self, **kw):
        return [f for f in self._files if all(f.get(k) == v for k, v in kw.items())]

    def technologies(self) -> list[dict]:
        out = {}
        for f in self._files:
            t = out.setdefault(f["technology"], {"name": f["technology"], "masksets": set(), "lots": set()})
            t["masksets"].add(f["maskset"])
            t["lots"].add(f["lot"])
        return [{"name": t["name"], "n_masksets": len(t["masksets"]), "n_lots": len(t["lots"])} for t in out.values()]

    def masksets(self, technology: str) -> list[dict]:
        out = {}
        for f in self._sel(technology=technology):
            m = out.setdefault(f["maskset"], {"name": f["maskset"], "lots": set(), "wafers": set()})
            m["lots"].add(f["lot"])
            for w in f["wafers"]:
                m["wafers"].add((f["lot"], w))
        return [{"name": m["name"], "n_lots": len(m["lots"]), "n_wafers": len(m["wafers"])} for m in out.values()]

    def wafers(self, technology: str, maskset: str) -> list[dict]:
        lots: dict = {}
        for f in self._sel(technology=technology, maskset=maskset):
            lot = lots.setdefault(f["lot"], {})
            for w, info in f["wafers"].items():
                e = lot.setdefault(w, {"wafer": w, "comment": info["comment"], "test_plans": set(), "n_devices": 0})
                e["test_plans"].add(f["test_plan"])
                e["n_devices"] += sum(info["meas"].values())
        out = []
        for lot in sorted(lots):
            ws = [dict(v, test_plans=sorted(v["test_plans"])) for _, v in sorted(lots[lot].items(), key=lambda kv: _num(kv[0]))]
            out.append({"lot": lot, "wafers": ws})
        return out

    def test_plans(self, technology: str, maskset: str, wafers: list[dict]) -> list[dict]:
        chosen = {(w["lot"], str(w["wafer"])) for w in wafers}
        plans: dict = {}
        for f in self._sel(technology=technology, maskset=maskset):
            hits = [w for w in f["wafers"] if (f["lot"], w) in chosen]
            if not hits:
                continue
            p = plans.setdefault(f["test_plan"], {})
            r = p.setdefault(f["release"], {"release": f["release"], "wafers": [], "n_devices": 0, "meas": {}})
            for w in hits:
                r["wafers"].append({"lot": f["lot"], "wafer": w})
                for m, n in f["wafers"][w]["meas"].items():
                    r["meas"][m] = r["meas"].get(m, 0) + n
                    r["n_devices"] += n
        return [{"name": name, "releases": [rels[k] for k in sorted(rels)]} for name, rels in sorted(plans.items())]

    def load(self, technology: str, maskset: str, wafers: list[dict], test_plans: list[dict]) -> list:
        chosen = {(w["lot"], str(w["wafer"])) for w in wafers}
        curves = []
        for tp in test_plans:
            files = self._sel(technology=technology, maskset=maskset, test_plan=tp["name"])
            rels = tp.get("releases", "latest")
            if rels == "latest":
                # latest release per wafer
                best: dict = {}
                for f in files:
                    for w in f["wafers"]:
                        k = (f["lot"], w)
                        if k in chosen and (k not in best or f["release"] > best[k]["release"]):
                            best[k] = f
                plan: dict = {}
                for (lot, w), f in best.items():
                    plan.setdefault(f["path"], (f, []))[1].append(w)
            else:
                plan = {}
                for f in files:
                    if f["release"] in rels:
                        ws = [w for w in f["wafers"] if (f["lot"], w) in chosen]
                        if ws:
                            plan[f["path"]] = (f, ws)
            for path, (f, ws) in sorted(plan.items()):
                base = {k: f[k] for k in ("technology", "maskset", "lot", "test_plan", "release") if k in f}
                curves.extend(self.reader.read(path, ws, base))
        return curves


def _num(s):
    try:
        return (0, float(s))
    except ValueError:
        return (1, s)


def _aliases(cfg: Config) -> dict:
    a = cfg.config_json("aliases.json")
    return {k: v for k, v in a.items() if not k.startswith("_")}


# ---------------------------------------------------------------- storage

class LocalFileStorage:
    def __init__(self, cfg: Config):
        self.cfg = cfg

    def user_dir(self, user: str) -> Path:
        p = self.cfg.users_dir / user
        for sub in ("workspaces", "workflows", "libraries", "reports"):
            (p / sub).mkdir(parents=True, exist_ok=True)
        return p

    def shared_dir(self) -> Path:
        self.cfg.shared_dir.mkdir(parents=True, exist_ok=True)
        return self.cfg.shared_dir

    def atomic_write(self, src: Path, dst: Path) -> None:
        """Copy src to dst through a temporary file then a rename: dst is never half-written."""
        tmp = dst.with_name(dst.name + f".tmp{os.getpid()}")
        shutil.copyfile(src, tmp)
        with open(tmp, "rb+") as f:
            os.fsync(f.fileno())
        os.replace(tmp, dst)

    def list_users(self):
        return sorted(p.name for p in self.cfg.users_dir.iterdir() if p.is_dir())


class LocalWorkspaceCache:
    def __init__(self, cfg: Config):
        self.dir = cfg.cache_dir

    def path_for(self, owner: str, name: str) -> Path:
        d = self.dir / owner
        d.mkdir(parents=True, exist_ok=True)
        return d / f"{name}.paillasse"


class FileWaferGeometry:
    def __init__(self, cfg: Config):
        self.data = {k: v for k, v in cfg.config_json("wafer_geometry.json").items() if not k.startswith("_")}

    def get(self, maskset: str) -> dict | None:
        return self.data.get(maskset)


# ---------------------------------------------------------------- results store (SQLite)

MIGRATIONS = [
    # v1: leases, team index, published results
    """
    CREATE TABLE leases (key TEXT PRIMARY KEY, user TEXT NOT NULL, session TEXT NOT NULL, expires REAL NOT NULL);
    CREATE TABLE index_entries (key TEXT NOT NULL, owner TEXT NOT NULL, private INTEGER NOT NULL DEFAULT 0,
        technology TEXT, maskset TEXT, lot TEXT, wafer TEXT, test_plan TEXT, release TEXT,
        analysis TEXT, parameter TEXT, updated TEXT);
    CREATE INDEX ix_index_key ON index_entries(key);
    CREATE INDEX ix_index_lot ON index_entries(maskset, lot);
    CREATE TABLE results (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, author TEXT NOT NULL,
        date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'published', supersedes INTEGER, record TEXT NOT NULL);
    """,
]


class SqliteResultsStore:
    """The local stand-in for IT's MariaDB: same data-access layer, same versioned migrations."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        with self._conn() as c:
            c.execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)")
            row = c.execute("SELECT version FROM schema_version").fetchone()
            v = row[0] if row else 0
            if not row:
                c.execute("INSERT INTO schema_version VALUES (0)")
            for i, sql in enumerate(MIGRATIONS[v:], start=v + 1):
                for stmt in sql.split(";"):
                    if stmt.strip():
                        c.execute(stmt)
                c.execute("UPDATE schema_version SET version = ?", (i,))

    def _conn(self):
        c = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        c.execute("PRAGMA busy_timeout = 10000")
        return _Tx(c)

    @property
    def schema_version(self) -> int:
        with self._conn() as c:
            return c.execute("SELECT version FROM schema_version").fetchone()[0]

    # leases
    def acquire_lease(self, key, user, session, ttl_s=60.0) -> dict:
        now = time.time()
        with self._lock, self._conn() as c:
            row = c.execute("SELECT user, session, expires FROM leases WHERE key = ?", (key,)).fetchone()
            if row and row[2] > now and row[1] != session:
                return {"ok": False, "holder": row[0], "expires": row[2]}
            c.execute("INSERT OR REPLACE INTO leases VALUES (?, ?, ?, ?)", (key, user, session, now + ttl_s))
            return {"ok": True}

    def renew_lease(self, key, session, ttl_s=60.0) -> bool:
        with self._lock, self._conn() as c:
            cur = c.execute("UPDATE leases SET expires = ? WHERE key = ? AND session = ?", (time.time() + ttl_s, key, session))
            return cur.rowcount == 1

    def release_lease(self, key, session) -> None:
        with self._lock, self._conn() as c:
            c.execute("DELETE FROM leases WHERE key = ? AND session = ?", (key, session))

    def lease_session(self, key) -> str | None:
        with self._conn() as c:
            row = c.execute("SELECT session FROM leases WHERE key = ?", (key,)).fetchone()
        return row[0] if row else None

    def lease_holder(self, key) -> dict | None:
        with self._conn() as c:
            row = c.execute("SELECT user, session, expires FROM leases WHERE key = ?", (key,)).fetchone()
        if row and row[2] > time.time():
            return {"user": row[0], "expires": row[2]}
        return None

    # team index
    def index_workspace(self, key, owner, entries, private) -> None:
        now = time.strftime("%Y-%m-%d %H:%M")
        with self._lock, self._conn() as c:
            c.execute("DELETE FROM index_entries WHERE key = ?", (key,))
            for e in entries or [{}]:
                c.execute("INSERT INTO index_entries VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                          (key, owner, int(private), e.get("technology"), e.get("maskset"), e.get("lot"),
                           str(e.get("wafer", "")) or None, e.get("test_plan"), e.get("release"),
                           e.get("analysis"), e.get("parameter"), now))

    def search(self, query: dict, user: str) -> list[dict]:
        cols = ["technology", "maskset", "lot", "wafer", "test_plan", "release", "analysis", "parameter", "owner"]
        where, args = ["(private = 0 OR owner = ?)"], [user]
        for k in cols:
            if query.get(k):
                where.append(f"{k} LIKE ?")
                args.append(f"%{query[k]}%")
        if query.get("text"):
            where.append("(" + " OR ".join(f"{k} LIKE ?" for k in cols + ["key"]) + ")")
            args += [f"%{query['text']}%"] * (len(cols) + 1)
        sql = f"SELECT key, owner, private, technology, maskset, lot, wafer, test_plan, release, analysis, parameter, updated FROM index_entries WHERE {' AND '.join(where)}"
        with self._conn() as c:
            rows = c.execute(sql, args).fetchall()
        hits: dict = {}
        for r in rows:
            h = hits.setdefault(r[0], {"key": r[0], "owner": r[1], "private": bool(r[2]), "updated": r[11], "lots": set(),
                                       "wafers": set(), "test_plans": set(), "analyses": set(), "parameters": set(),
                                       "technology": r[3], "maskset": r[4]})
            if r[5]:
                h["lots"].add(r[5])
            if r[6]:
                h["wafers"].add(f"{r[5]}/{r[6]}")
            if r[7]:
                h["test_plans"].add(f"{r[7]} {r[8] or ''}".strip())
            if r[9]:
                h["analyses"].add(r[9])
            if r[10]:
                h["parameters"].add(r[10])
        return [{k: sorted(v) if isinstance(v, set) else v for k, v in h.items()} for h in hits.values()]

    def counts_for(self, maskset: str, lots: list[str]) -> dict:
        if not lots:
            return {"workspaces": 0, "results": 0}
        q = ",".join("?" * len(lots))
        with self._conn() as c:
            n_ws = c.execute(f"SELECT COUNT(DISTINCT key) FROM index_entries WHERE maskset = ? AND lot IN ({q}) AND private = 0",
                             [maskset, *lots]).fetchone()[0]
            n_res = 0
            for (rec,) in c.execute("SELECT record FROM results WHERE status = 'published'"):
                r = json.loads(rec)
                if r.get("maskset") == maskset and set(r.get("lots", [])) & set(lots):
                    n_res += 1
        return {"workspaces": n_ws, "results": n_res}

    def publish(self, record: dict) -> int:
        with self._lock, self._conn() as c:
            prev = record.get("supersedes")
            if prev:
                c.execute("UPDATE results SET status = 'superseded' WHERE id = ?", (prev,))
            cur = c.execute("INSERT INTO results (kind, author, date, status, supersedes, record) VALUES (?,?,?,?,?,?)",
                            (record["kind"], record["author"], time.strftime("%Y-%m-%d %H:%M:%S"), "published", prev,
                             json.dumps(record)))
            return int(cur.lastrowid)


class _Tx:
    def __init__(self, c):
        self.c = c

    def __enter__(self):
        self.c.execute("BEGIN IMMEDIATE")
        return self.c

    def __exit__(self, et, ev, tb):
        if et:
            self.c.execute("ROLLBACK")
        else:
            self.c.execute("COMMIT")
        self.c.close()
