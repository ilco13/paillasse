"""HDF5 files read in place as generic curve sets (REQ-DATA-010..016).

A per-type mapping (config/hdf5_mapping.json) says which datasets and attributes to use and
how a secondary sweep is split. Errors name the file, the group and the missing key.
"""

from __future__ import annotations

import fnmatch
import hashlib
import re
from dataclasses import dataclass, field
from pathlib import Path

import h5py
import numpy as np

UNIT_SCALE = {
    ("mA", "A"): 1e-3, ("uA", "A"): 1e-6, ("µA", "A"): 1e-6, ("nA", "A"): 1e-9, ("pA", "A"): 1e-12,
    ("mV", "V"): 1e-3, ("ms", "s"): 1e-3, ("h", "s"): 3600.0,
}

DEFAULT_ALIASES = {
    "Vd": ["VD", "vdrain", "VDRAIN", "Vds"],
    "Vg": ["VG", "VGATE", "vgate", "Vgs"],
    "Id": ["ID", "IDRAIN", "idrain"],
    "T": ["TEMP", "temp", "Temperature"],
}
CANONICAL_UNITS = {"Id": "A", "Ig": "A", "Vg": "V", "Vd": "V"}


class MappingError(Exception):
    pass


def parse_comment(text: str) -> dict:
    """'split=HVT dose=2e13 note: edge scratch' -> {split: HVT, dose: 2e13, comment: 'note: edge scratch'}."""
    out: dict = {}
    rest = []
    for tok in (text or "").split():
        m = re.fullmatch(r"([A-Za-z_][\w]*)=(\S+)", tok)
        if m:
            k, v = m.groups()
            try:
                out[k] = float(v) if re.fullmatch(r"[-+]?\d*\.?\d+(e[-+]?\d+)?", v, re.I) else v
            except ValueError:
                out[k] = v
        else:
            rest.append(tok)
    if rest:
        out["comment"] = " ".join(rest)
    return out


def _py(v):
    if isinstance(v, bytes):
        return v.decode()
    if isinstance(v, np.generic):
        return v.item()
    return v


def float32_as_written(raw: np.ndarray) -> np.ndarray:
    """float32 values as the decimals they were written from (0.1, not 0.100000001), as float64.

    The same result as float(str(v)) (numpy's shortest round-trip decimal), vectorised: for each
    value the fewest significant digits (1 to 9) whose decimal comes back to the same float32.
    round(v·10^p)/10^p is exact only while 10^p is (|p| <= 22); a value that needs a larger power
    before it is decided (beyond about 1e22 or below 1e-14 with many digits) takes the exact,
    slow path."""
    raw = np.asarray(raw, dtype=np.float32)
    v = raw.astype("f8")
    out = v.copy()
    todo = np.nonzero(np.isfinite(v) & (v != 0))[0]
    slow: list[np.ndarray] = []
    if todo.size:
        e = np.floor(np.log10(np.abs(v[todo]))).astype(int)
        for k in range(1, 10):
            if not todo.size:
                break
            p = k - 1 - e
            far = np.abs(p) > 22
            if far.any():
                slow.append(todo[far])
                todo, e, p = todo[~far], e[~far], p[~far]
            x = v[todo]
            sc = 10.0 ** np.abs(p)
            r = np.where(p >= 0, np.round(x * sc) / sc, np.round(x / sc) * sc)
            hit = r.astype(np.float32) == raw[todo]
            out[todo[hit]] = r[hit]
            todo, e = todo[~hit], e[~hit]
        slow.append(todo)
    rest = np.concatenate(slow) if slow else np.zeros(0, int)
    if rest.size:
        out[rest] = raw[rest].astype(str).astype("f8")
    return out


def file_hash(path: Path, _cache: dict = {}) -> str:
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key not in _cache:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        _cache[key] = h.hexdigest()
    return _cache[key]


@dataclass
class Curve:
    id: str
    attrs: dict
    arrays: dict  # name -> np.ndarray (float64)
    units: dict
    x: str
    y: str
    source: dict = field(default_factory=dict)

    def meta(self) -> dict:
        return {"id": self.id, "attrs": self.attrs, "units": self.units, "x": self.x, "y": self.y,
                "names": list(self.arrays), "n": int(next(iter(self.arrays.values())).size) if self.arrays else 0}


class Hdf5Reader:
    def __init__(self, root: Path, mapping: dict, aliases: dict | None = None, prefix: str = ""):
        """prefix names the source in file paths ("examples/T28LP/...") when there are several."""
        self.root = Path(root)
        self.prefix = prefix
        self.mapping = mapping
        al = aliases or DEFAULT_ALIASES
        self.alias = {a: canon for canon, lst in al.items() for a in lst}

    def canon(self, name: str) -> str:
        return self.alias.get(name, name)

    # ------------------------------------------------------------ catalogue scan
    def rel(self, path: Path) -> str:
        r = path.relative_to(self.root).as_posix()
        return f"{self.prefix}/{r}" if self.prefix else r

    def path(self, rel: str) -> Path:
        if self.prefix:
            if not rel.startswith(self.prefix + "/"):
                raise KeyError(rel)
            rel = rel[len(self.prefix) + 1:]
        p = (self.root / rel).resolve()
        if self.root.resolve() not in p.parents:
            raise KeyError(rel)
        return p

    def file_info(self, path: Path) -> dict | None:
        rel = self.rel(path)
        local = path.relative_to(self.root).as_posix()
        with h5py.File(path, "r") as f:
            info = {k: _py(f.attrs[k]) for k in self.mapping["root_attrs"] if k in f.attrs}
            part = str(_py(f.attrs["part"])) if "part" in f.attrs else ""
            for pat, attrs in self.mapping.get("files", {}).items():
                if pat.startswith("_"):
                    continue
                if fnmatch.fnmatch(local, pat):
                    for k, v in attrs.items():
                        info.setdefault(k, v)
            info.setdefault("technology", "Own files")
            info.setdefault("maskset", "Unassigned")
            info.setdefault("lot", path.stem)
            info.setdefault("test_plan", path.stem)
            info.setdefault("release", "r1")
            wafers = {}
            dev_attr = self.mapping.get("device_attr", "meas")
            for wname, wg in f.items():
                if not isinstance(wg, h5py.Group):
                    continue
                wnum = _py(wg.attrs.get("wafer", wname))
                counts: dict = {}

                def visit(_name, obj):
                    if isinstance(obj, h5py.Group) and dev_attr in obj.attrs:
                        m = self.meas_name(_py(obj.attrs[dev_attr]))
                        counts[m] = counts.get(m, 0) + 1

                wg.visititems(visit)
                wafers[str(wnum)] = {"group": wname, "comment": _py(wg.attrs.get("comment", "")), "meas": counts}
        info.update(path=rel, wafers=wafers, part=part,
                    size=path.stat().st_size)
        return info

    def meas_name(self, m: str) -> str:
        return self.mapping.get("meas_aliases", {}).get(m, m)

    def scan(self) -> list[dict]:
        out = []
        for p in sorted(self.root.rglob("*.h5")):
            try:
                out.append(self.file_info(p))
            except Exception as e:  # unreadable file: reported, not fatal
                out.append({"path": self.rel(p), "error": str(e)})
        return out

    def devices(self, rel: str) -> list[dict]:
        """The devices of a file, from the attributes only (no dataset is read): wafer, die,
        device (its 'device' attribute, else the group name), measurement and date. The same
        names as the curves read from the file."""
        path = self.path(rel)
        dev_attr = self.mapping.get("device_attr", "meas")
        out = []
        with h5py.File(path, "r") as f:
            for wname, wg in f.items():
                if not isinstance(wg, h5py.Group):
                    continue
                wnum = _py(wg.attrs.get("wafer", wname))
                for dname, dg in wg.items():
                    if not isinstance(dg, h5py.Group):
                        continue
                    groups = [(dname, dg)] if dev_attr in dg.attrs else \
                        [(g, x) for g, x in dg.items() if isinstance(x, h5py.Group) and dev_attr in x.attrs]
                    for gname, g in groups:
                        out.append({"wafer": wnum, "die": dname, "device": str(_py(g.attrs.get("device", gname))),
                                    "meas": self.meas_name(_py(g.attrs[dev_attr])), "date": str(_py(g.attrs.get("date", "")))})
        return out

    # ------------------------------------------------------------ reading curves
    def read(self, rel: str, wafers: list[str] | None, base_attrs: dict) -> list[Curve]:
        path = self.path(rel)
        curves: list[Curve] = []
        dev_attr = self.mapping.get("device_attr", "meas")
        fhash = file_hash(path)
        with h5py.File(path, "r") as f:
            for wname, wg in f.items():
                if not isinstance(wg, h5py.Group):
                    continue
                wnum = str(_py(wg.attrs.get("wafer", wname)))
                if wafers is not None and wnum not in wafers:
                    continue
                wattrs = {"wafer": int(wnum) if wnum.isdigit() else wnum}
                wattrs.update(parse_comment(_py(wg.attrs.get("comment", ""))))
                for dname, dg in wg.items():
                    if not isinstance(dg, h5py.Group):
                        continue
                    die_attrs = {"die": dname}
                    for k, v in dg.attrs.items():
                        die_attrs[k] = _py(v)
                    groups = [(gname, g) for gname, g in dg.items() if isinstance(g, h5py.Group) and dev_attr in g.attrs]
                    if dev_attr in dg.attrs:
                        groups = [(dname, dg)]
                    for gname, g in groups:
                        gpath = f"{wname}/{dname}/{gname}"
                        attrs = dict(base_attrs)
                        attrs.update(wattrs)
                        attrs.update(die_attrs)
                        for k, v in g.attrs.items():
                            v = _py(v)
                            if isinstance(v, np.ndarray):
                                continue
                            attrs[self.canon(k)] = v
                        attrs["meas"] = self.meas_name(attrs.get(dev_attr, "?"))
                        attrs.setdefault("device", gname)  # its key in Edit database, as devices() names it
                        attrs["source_file"] = rel
                        curves.extend(self._split(path, rel, gpath, g, attrs, fhash))
        return curves

    def _split(self, path, rel, gpath, g, attrs, fhash) -> list[Curve]:
        meas = attrs["meas"]
        mt = self.mapping["measurement_types"].get(meas)
        arrays, units = {}, {}
        for k, ds in g.items():
            if isinstance(ds, h5py.Dataset) and ds.ndim == 1:
                name = self.canon(k)
                unit = _py(ds.attrs.get("unit", ""))
                raw = np.asarray(ds[()])
                # float32 values are read as the decimal they were written from (0.1, not 0.100000001)
                data = float32_as_written(raw) if raw.dtype == np.float32 else raw.astype("f8")
                cu = CANONICAL_UNITS.get(name)
                if cu and unit != cu and (unit, cu) in UNIT_SCALE:
                    attrs.setdefault("converted_units", "")
                    attrs["converted_units"] = (attrs["converted_units"] + f" {name}:{unit}->{cu}").strip()
                    data = data * UNIT_SCALE[(unit, cu)]
                    unit = cu
                arrays[name] = data
                units[name] = unit
        if mt is None:
            names = list(arrays)
            if len(names) < 2:
                raise MappingError(f"{rel} {gpath}: no mapping for measurement '{meas}' and fewer than 2 datasets")
            mt = {"x": names[0], "y": names[1:]}
        for key in [mt["x"], mt["y"][0]]:  # the other Y datasets (Ig next to Id) are optional
            if key not in arrays:
                raise MappingError(f"{rel} {gpath}: missing dataset '{key}' for measurement '{meas}'")
        sec = mt.get("secondary")
        segments: list[tuple[np.ndarray, dict]] = []
        n = arrays[mt["x"]].size
        if sec and sec["method"] == "dataset" and sec["name"] in arrays:
            vals = arrays[sec["name"]]
            seen = list(dict.fromkeys(np.round(vals, 12).tolist()))
            for v in seen:
                segments.append((np.nonzero(np.round(vals, 12) == v)[0], {sec["name"]: v}))
        elif sec and sec["method"] == "attributes" and sec.get("values_attr") in g.attrs:
            vals = np.asarray(g.attrs[sec["values_attr"]], float)
            pps = int(g.attrs[sec["points_attr"]])
            for i, v in enumerate(vals):
                segments.append((np.arange(i * pps, min((i + 1) * pps, n)), {sec["name"]: float(v)}))
        elif sec and sec["method"] == "restart":
            x = arrays[mt["x"]]
            cuts = [0] + (np.nonzero(np.diff(x) < 0)[0] + 1).tolist() + [n]
            for i in range(len(cuts) - 1):
                idx = np.arange(cuts[i], cuts[i + 1])
                v = float(arrays[sec["name"]][idx[0]]) if sec.get("name") in arrays else i
                segments.append((idx, {sec.get("name", "step"): v}))
        else:
            segments.append((np.arange(n), {}))
        out = []
        sec_name = sec["name"] if sec else None
        for idx, sattrs in segments:
            a = dict(attrs)
            a.update(sattrs)
            if sec_name and sec_name in sattrs:
                a["secondary"] = sec_name
            arr = {k: v[idx] for k, v in arrays.items() if k != sec_name or not sattrs}
            key = f"{rel}|{gpath}|{sorted(sattrs.items())}"
            cid = hashlib.sha1(key.encode()).hexdigest()[:16]
            out.append(Curve(cid, a, arr, {k: units[k] for k in arr}, mt["x"], mt["y"][0],
                             source={"file": rel, "group": gpath, "hash": fhash}))
        return out
