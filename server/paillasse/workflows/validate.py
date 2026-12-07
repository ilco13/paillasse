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
        if p["type"] == "choice" and not p.get("choices"):
            errs.append(f"params: '{p['name']}' is a choice without choices")
    used = set(re.findall(r"\$\{(\w+)\}", json.dumps(wf["steps"])))
    for u in sorted(used - set(names)):
        errs.append(f"steps use the parameter ${{{u}}}, which is not declared in params")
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
