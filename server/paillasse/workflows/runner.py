"""Child process of the script sandbox (see sandbox.py). Reads {"code", "params"} on stdin, runs
the code with restricted builtins and the `paillasse` API, answers on stdout as JSON lines."""

import builtins as _b
import collections
import functools
import io
import itertools
import json
import math
import random
import re
import statistics
import sys
import traceback

import numpy as np

_IN, _OUT = sys.stdin, sys.stdout
_ALLOWED = {"math": math, "statistics": statistics, "numpy": np, "json": json, "re": re, "itertools": itertools,
            "collections": collections, "functools": functools, "random": random}
_SAFE = ["abs", "all", "any", "ascii", "bin", "bool", "bytes", "callable", "chr", "complex", "dict", "divmod", "enumerate",
         "filter", "float", "frozenset", "hash", "hex", "int", "isinstance", "issubclass", "iter", "len", "list", "map",
         "max", "min", "next", "oct", "ord", "pow", "print", "range", "repr", "reversed", "round", "set", "slice", "sorted",
         "str", "sum", "tuple", "zip", "type", "id", "Exception", "ValueError", "TypeError", "KeyError", "IndexError",
         "ZeroDivisionError", "RuntimeError", "ArithmeticError", "StopIteration", "AssertionError", "NotImplementedError",
         "True", "False", "None"]


def _plain(o):
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, np.generic):
        return o.item()
    return str(o)


def _call(method, **args):
    _OUT.write(json.dumps({"rpc": method, "args": args}, default=_plain) + "\n")
    _OUT.flush()
    line = _IN.readline()
    if not line:
        raise SystemExit(1)
    r = json.loads(line)
    if "error" in r:
        raise RuntimeError(r["error"])
    return r["result"]


class Curve(dict):
    """A curve: its id and attributes (manual values from Edit database included)."""

    @property
    def id(self):
        return self["id"]

    def arrays(self):
        return paillasse.arrays(self["id"])


class Paillasse:
    """The scripting API. Reads go to the server; changes are returned as named commands that
    the client applies as one undo step each."""

    def __init__(self, params):
        self.params = dict(params or {})
        self.commands = []
        self.tables = []
        self.value = None

    def curves(self, **match):
        """The workspace's visible curves, optionally those whose attributes equal the given values."""
        return [Curve({"id": c["id"], **c["attrs"]}) for c in _call("curves", match=match)]

    def arrays(self, curve_id):
        """The measured arrays of a curve, as numpy arrays (excluded points removed)."""
        return {k: np.asarray(v, dtype=float) for k, v in _call("arrays", id=str(curve_id)).items()}

    def extract(self, recipe, ids=None, **params):
        """Runs an extraction recipe on the curves it applies to (among `ids` if given, as an
        extraction window picks them: one per device and file); returns {curve id: value or None}."""
        return _call("extract", recipe=recipe, ids=ids, params=params)

    def analyse(self, kind, ids=None, **options):
        """Runs an analysis (tddb, em, degradation, nvm) and returns its result."""
        return _call("analyse", kind=kind, ids=ids, options=options)

    def set_attr(self, level, key, column, value):
        """Sets a manual value in Edit database (level: maskset, lot, wafer, die, device, testplan)."""
        self.commands.append({"cmd": "db.set", "args": {"level": level, "values": {str(key): {str(column): value}}}})

    def set_attrs(self, level, values):
        """Sets many manual values at once: {item key: {column: value}}."""
        self.commands.append({"cmd": "db.set", "args": {"level": level, "values": values}})

    def exclude(self, ids, reason=""):
        """Excludes curves (undoable, with the reason)."""
        self.commands.append({"cmd": "curves.exclude", "args": {"ids": list(ids), "reason": str(reason), "mode": "curve"}})

    def tag(self, ids, tag):
        """Tags curves (undoable); a selection like tag=<tag> then picks them."""
        self.commands.append({"cmd": "curves.tag", "args": {"ids": [str(i) for i in ids], "tag": str(tag)}})

    def untag(self, ids, tag):
        """Removes a tag from curves (undoable)."""
        self.commands.append({"cmd": "curves.untag", "args": {"ids": [str(i) for i in ids], "tag": str(tag)}})

    def open_window(self, kind, selection="", **options):
        """Opens a window: graph, extraction, tddb, em, degradation, nvm, database."""
        self.commands.append({"cmd": "window.new", "args": {"kind": kind, "selection": selection, **options}})

    def table(self, title, rows):
        """Shows a table (a list of dicts) in the console and the run report."""
        self.tables.append({"title": str(title), "rows": [dict(r) for r in rows][:5000]})

    def result(self, value):
        """The script's result, shown in the console and kept in the run report."""
        self.value = value


paillasse = None


def _import(name, globals=None, locals=None, fromlist=(), level=0):
    root = name.split(".")[0]
    if level or root not in _ALLOWED or "." in name:
        raise ImportError(f"import {name} is not allowed")
    return _ALLOWED[root]


def main():
    global paillasse
    req = json.loads(_IN.readline())
    paillasse = Paillasse(req.get("params"))
    out = io.StringIO()
    safe = {k: getattr(_b, k) for k in _SAFE if hasattr(_b, k)}
    safe["__import__"] = _import
    safe["print"] = lambda *a, **k: print(*a, **{**{x: y for x, y in k.items() if x in ("sep", "end")}, "file": out})
    g = {"__builtins__": safe, "__name__": "__script__", "paillasse": paillasse, "np": np, "math": math, "params": paillasse.params}
    error = None
    try:
        exec(compile(req["code"], "<script>", "exec"), g)
    except SystemExit:
        pass
    except BaseException as e:  # report the line of the script, not the runner's
        tb = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == "<script>"]
        error = f"line {tb[-1].lineno}: {type(e).__name__}: {e}" if tb else f"{type(e).__name__}: {e}"
    _OUT.write(json.dumps({"done": True, "stdout": out.getvalue(), "result": paillasse.value, "tables": paillasse.tables,
                           "commands": paillasse.commands, "error": error}, default=_plain) + "\n")
    _OUT.flush()


if __name__ == "__main__":
    main()
