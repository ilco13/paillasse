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

import types as _types

_IN, _OUT = sys.stdin, sys.stdout

# submodules a script may reach through an allowed module (np.linalg, np.random.default_rng…)
_SUBMODULES = {"numpy.linalg", "numpy.fft", "numpy.random", "numpy.polynomial", "numpy.ma", "numpy.char", "numpy.emath"}
_SUB_PREFIXES = ("numpy.polynomial.", "numpy.random.", "numpy.linalg.")


class _ModuleView:
    """What a script sees of a module: its public attributes, except other modules. Modules
    re-export the modules they import (re.enum.bltns is `builtins`, json.codecs opens files), so
    a module is returned only when it is one of the allowed submodules, as a view itself."""

    __slots__ = ("_m",)

    def __init__(self, m):
        object.__setattr__(self, "_m", m)

    def __getattr__(self, name):
        m = object.__getattribute__(self, "_m")
        if name.startswith("_"):
            raise AttributeError(f"{m.__name__}.{name} is not available in scripts")
        v = getattr(m, name)
        if isinstance(v, _types.ModuleType):
            if v.__name__ in _SUBMODULES or v.__name__.startswith(_SUB_PREFIXES):
                return _ModuleView(v)
            raise AttributeError(f"{m.__name__}.{name} (the module {v.__name__}) is not available in scripts")
        return v

    def __setattr__(self, name, v):
        raise AttributeError("modules cannot be changed in scripts")

    def __dir__(self):
        m = object.__getattribute__(self, "_m")
        return [k for k in dir(m) if not k.startswith("_") and not isinstance(getattr(m, k, None), _types.ModuleType)]

    def __repr__(self):
        return f"<module {object.__getattribute__(self, '_m').__name__} (script view)>"


_ALLOWED = {k: _ModuleView(v) for k, v in {"math": math, "statistics": statistics, "numpy": np, "json": json, "re": re,
            "itertools": itertools, "collections": collections, "functools": functools, "random": random}.items()}

# runtime events refused once the script runs (sys.addaudithook: cannot be removed). This is the
# boundary that holds whatever the syntax check misses: no file, process, network, new import,
# code compilation or frame access.
_REFUSED = ("open", "os.", "subprocess.", "socket.", "ctypes.", "shutil.", "glob.", "pty.", "fcntl.", "msvcrt.",
            "winreg.", "webbrowser.", "urllib.", "http.", "ftplib.", "smtplib.", "telnetlib.", "sqlite3.",
            "sys._getframe", "sys._current_frames", "sys.settrace", "sys.setprofile", "sys.addaudithook",
            "sys.remote_exec", "marshal.", "pickle.", "code.__new__", "function.__new__", "object.__setattr__",
            "compile", "exec", "import", "builtins.input", "cpython.run_", "gc.get_", "signal.", "resource.", "mmap.")
_armed = False
_started = False


def _audit(event, args):
    global _started
    if not _armed:
        return
    if event == "exec" and not _started:
        _started = True  # the runner's own exec of the script
        return
    if event == "object.__setattr__":
        if len(args) > 1 and isinstance(args[1], str) and args[1].startswith("_"):
            raise RuntimeError("not allowed in scripts (private attribute write)")
        return
    if event.startswith(_REFUSED) and not event.startswith(("os.urandom",)):
        raise RuntimeError(f"not allowed in scripts ({event})")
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
        extraction window picks them: one per device and file); returns {curve id: value or None}.
        The recipe is a name (built-in or of the library) or a recipe written as a dict, e.g.
        {"name": "Id_0", "label": "first point", "needs": {"meas": "Id(Vg)", "secondary": "sat"},
        "result": "y[0]"}."""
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
    g = {"__builtins__": safe, "__name__": "__script__", "paillasse": paillasse, "np": _ALLOWED["numpy"],
         "math": _ALLOWED["math"], "params": paillasse.params}
    error = None
    global _armed
    try:
        code = compile(req["code"], "<script>", "exec")
        # load now what the allowed modules load lazily, then refuse every new import
        import numpy.linalg, numpy.fft, numpy.random, numpy.polynomial, numpy.ma  # noqa: E401,F401
        np.array([1.0]).sum(); np.linalg.norm(np.ones(2)); np.random.default_rng(0).random(); repr(np.ones(2))
        sys.addaudithook(_audit)
        _armed = True
        exec(code, g)
    except SystemExit:
        pass
    except BaseException as e:  # report the line of the script, not the runner's
        _armed = False
        tb = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == "<script>"]
        error = f"line {tb[-1].lineno}: {type(e).__name__}: {e}" if tb else f"{type(e).__name__}: {e}"
    _armed = False
    _OUT.write(json.dumps({"done": True, "stdout": out.getvalue(), "result": paillasse.value, "tables": paillasse.tables,
                           "commands": paillasse.commands, "error": error}, default=_plain) + "\n")
    _OUT.flush()


if __name__ == "__main__":
    main()
