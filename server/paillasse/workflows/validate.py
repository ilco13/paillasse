"""Validation of workflow files against schema.json (the subset of JSON Schema it uses), then
the checks a schema cannot express: unique step ids, references between parts."""

from __future__ import annotations

import json
import re
from pathlib import Path

SCHEMA = json.loads((Path(__file__).parent / "schema.json").read_text())

_TYPES = {"object": dict, "array": list, "string": str, "boolean": bool, "null": type(None)}


def _is(v, t: str) -> bool:
    if t == "integer":
        return isinstance(v, int) and not isinstance(v, bool)
    if t == "number":
        return isinstance(v, (int, float)) and not isinstance(v, bool)
    return isinstance(v, _TYPES[t])


def check_schema(v, s: dict, path: str = "") -> list[str]:
    errs: list[str] = []
    where = path or "workflow"
    if "enum" in s and v not in s["enum"]:
        return [f"{where}: must be one of {', '.join(map(str, s['enum']))}"]
    if "type" in s:
        ts = s["type"] if isinstance(s["type"], list) else [s["type"]]
        if not any(_is(v, t) for t in ts):
            return [f"{where}: must be {' or '.join(ts)}"]
    if isinstance(v, str):
        if "minLength" in s and len(v) < s["minLength"]:
            errs.append(f"{where}: must not be empty")
        if "maxLength" in s and len(v) > s["maxLength"]:
            errs.append(f"{where}: longer than {s['maxLength']} characters")
        if "pattern" in s and not re.search(s["pattern"], v):
            errs.append(f"{where}: '{v}' does not match {s['pattern']}")
    if _is(v, "number") and "minimum" in s and v < s["minimum"]:
        errs.append(f"{where}: must be ≥ {s['minimum']}")
    if isinstance(v, dict):
        for k in s.get("required", []):
            if k not in v:
                errs.append(f"{where}: '{k}' is required")
        props = s.get("properties", {})
        for k, x in v.items():
            if k in props:
                errs += check_schema(x, props[k], f"{path}.{k}" if path else k)
            elif s.get("additionalProperties") is False:
                errs.append(f"{where}: unknown key '{k}'")
    if isinstance(v, list):
        if "minItems" in s and len(v) < s["minItems"]:
            errs.append(f"{where}: needs at least {s['minItems']} item(s)")
        if "items" in s:
            for i, x in enumerate(v):
                errs += check_schema(x, s["items"], f"{where}[{i}]")
    return errs


def _value_errors(where: str, spec: dict, v) -> list[str]:
    """A parameter's (or a table cell's) value against its type."""
    t = spec["type"]
    if v is None:
        return []
    if t == "number" and not _is(v, "number"):
        return [f"{where}: must be a number"]
    if t == "boolean" and not isinstance(v, bool):
        return [f"{where}: must be true or false"]
    if t == "text" and not isinstance(v, str):
        return [f"{where}: must be text"]
    if t == "choice" and spec.get("choices") and v not in spec["choices"]:
        return [f"{where}: '{v}' is not one of the choices"]
    if t == "files" and not (isinstance(v, list) and all(isinstance(x, str) for x in v)):
        return [f"{where}: must be a list of file paths"]
    if t == "comparison":
        return _comparison_errors(where, v)
    return []


OPERATIONS = ("% variation", "decades")
POINT_MODES = ("index", "value_at", "x_at")


def _comparison_errors(where: str, v) -> list[str]:
    """A comparison: before and after files, associations (after name -> before name) of wafers
    and device names, wafers and device names left out, and the parameters to compare."""
    if not isinstance(v, dict):
        return [f"{where}: must be an object (before, after, wafers, devices, skip_wafers, skip_devices, checks)"]
    errs = []
    unknown = set(v) - {"before", "after", "wafers", "devices", "skip_wafers", "skip_devices", "checks"}
    if unknown:
        errs.append(f"{where}: unknown key {', '.join(sorted(unknown))}")
    for k in ("before", "after", "skip_wafers", "skip_devices"):
        if not (isinstance(v.get(k, []), list) and all(isinstance(x, str) for x in v.get(k, []))):
            errs.append(f"{where}: '{k}' must be a list of texts")
    for k in ("wafers", "devices"):
        m = v.get(k, {})
        if not (isinstance(m, dict) and all(isinstance(x, str) and x for x in m.values())):
            errs.append(f"{where}: '{k}' must map an after name to a before name")
        elif len(set(m.values())) < len(m):
            errs.append(f"{where}: '{k}': two after names are associated with the same before name")
    checks = v.get("checks", [])
    if not isinstance(checks, list) or not all(isinstance(c, dict) for c in checks):
        return errs + [f"{where}: 'checks' must be a list of parameters"]
    names = []
    for i, c in enumerate(checks, 1):
        w = f"{where} parameter {i}"
        name = c.get("parameter")
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,39}", name):
            errs.append(f"{w}: 'parameter' must be a name (a letter, then letters, digits or _)")
        names.append(name)
        if c.get("operation", OPERATIONS[0]) not in OPERATIONS:
            errs.append(f"{w}: 'operation' is one of {', '.join(OPERATIONS)}")
        if c.get("criterion") is not None and not _is(c["criterion"], "number"):
            errs.append(f"{w}: 'criterion' must be a number")
        if not isinstance(c.get("use", True), bool):
            errs.append(f"{w}: 'use' must be true or false")
        pt = c.get("point")
        if pt is not None:
            if not isinstance(pt, dict) or not isinstance(pt.get("meas"), str) or pt.get("mode") not in POINT_MODES:
                errs.append(f"{w}: 'point' needs meas and mode ({', '.join(POINT_MODES)})")
            elif not _is(pt.get("at"), "number") or (pt["mode"] == "index" and not float(pt["at"]).is_integer()):
                errs.append(f"{w}: 'point.at' must be a number (an integer index for mode index)")
            elif pt.get("secondary") not in (None, "lin", "sat"):
                errs.append(f"{w}: 'point.secondary' is lin, sat or null")
    for d in sorted({n for n in names if isinstance(n, str) and names.count(n) > 1}):
        errs.append(f"{where}: the parameter '{d}' is there twice")
    return errs


def _param_errors(p: dict) -> list[str]:
    name, t = p["name"], p["type"]
    errs = []
    if t == "choice" and not p.get("choices"):
        errs.append(f"params: '{name}' is a choice without choices")
    if t != "table":
        if p.get("columns"):
            errs.append(f"params: '{name}' has columns but is not a table")
        if "default" in p:
            errs += _value_errors(f"params: '{name}' default", p, p["default"])
        return errs
    cols = p.get("columns") or []
    if not cols:
        return [f"params: '{name}' is a table without columns"]
    names = [c["name"] for c in cols]
    for d in sorted({n for n in names if names.count(n) > 1}):
        errs.append(f"params: '{name}' has the column '{d}' twice")
    for c in cols:
        if c["type"] == "choice" and not c.get("choices"):
            errs.append(f"params: '{name}' column '{c['name']}' is a choice without choices")
        if "default" in c:
            errs += _value_errors(f"params: '{name}' column '{c['name']}' default", c, c["default"])
    rows = p.get("default", [])
    if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
        return errs + [f"params: '{name}' default must be a list of rows ({{column: value}})"]
    spec = {c["name"]: c for c in cols}
    for i, r in enumerate(rows):
        for k, v in r.items():
            if k not in spec:
                errs.append(f"params: '{name}' row {i + 1}: unknown column '{k}'")
            else:
                errs += _value_errors(f"params: '{name}' row {i + 1} '{k}'", spec[k], v)
    return errs


def validate(wf) -> list[str]:
    """All errors, as sentences; empty when the workflow is valid."""
    errs = check_schema(wf, SCHEMA)
    if errs or not isinstance(wf, dict):
        return errs
    ids = [s["id"] for s in wf["steps"]]
    dup = {i for i in ids if ids.count(i) > 1}
    if dup:
        errs.append(f"steps: duplicate id {', '.join(sorted(dup))}")
    for i, s in enumerate(wf["steps"]):
        if ("cmd" in s) == ("script" in s):
            errs.append(f"steps[{i}] ({s['id']}): give either a command (cmd) or a script, not both")
        if "script" in s:
            from .sandbox import check
            for e in check(s["script"]):
                errs.append(f"steps[{i}] ({s['id']}): script: {e}")
    names = [p["name"] for p in wf["params"]]
    for p in wf["params"]:
        errs += _param_errors(p)
    used = set(re.findall(r"\$\{(\w+)\}", json.dumps(wf["steps"])))
    for u in sorted(used - set(names)):
        errs.append(f"steps use the parameter ${{{u}}}, which is not declared in params")
    by_name = {p["name"]: p for p in wf["params"]}
    for i in wf["inputs"]:
        src = i.get("from_param")
        if src is not None:
            p = by_name.get(src)
            if not p:
                errs.append(f"inputs: '{i['name']}' takes its files from '{src}', which is not declared in params")
            elif p["type"] not in ("files", "comparison") and not (p["type"] == "table" and any(c["type"] == "files" for c in p.get("columns", []))):
                errs.append(f"inputs: '{i['name']}' takes its files from '{src}', which holds no files (a files or comparison parameter, or a table with files columns)")
    for i, a in enumerate(wf.get("adapt", [])):
        if a.get("step") and a["step"] not in ids:
            errs.append(f"adapt[{i}]: unknown step '{a['step']}'")
        if a["kind"] == "field_alias" and not (a.get("field") and a.get("alternatives")):
            errs.append(f"adapt[{i}]: a field alias needs field and alternatives")
        if a["kind"] == "skip_if_empty" and not a.get("step"):
            errs.append(f"adapt[{i}]: skip_if_empty needs a step")
        if a["kind"] == "param_from_data" and (a.get("param") not in names or not a.get("expr")):
            errs.append(f"adapt[{i}]: param_from_data needs a declared param and an expression")
    for i, o in enumerate(wf.get("outputs", [])):
        if o.get("step") and o["step"] not in ids:
            errs.append(f"outputs[{i}]: unknown step '{o['step']}'")
    return errs
