"""User-defined extraction recipes: a new method from the literature, written as data.

A recipe is JSON: named steps, each a small expression over the curve's arrays, then a result and
optional construction hints for the curve window. Example (the Y-function method):

    {"name": "Vt_Y", "label": "Vt by the Y-function (Ghibaudo 1988)", "unit": "V",
     "needs": {"meas": "Id(Vg)", "secondary": "lin"}, "params": {"from_gm_max": 0.0},
     "steps": [{"name": "i",  "expr": "abs(y)"},
               {"name": "gm", "expr": "d(i, x)"},
               {"name": "Y",  "expr": "i / sqrt(gm)"},
               {"name": "k",  "expr": "argmax(gm)"},
               {"name": "v0", "expr": "root(x, Y, x[k], max(x))"}],
     "result": "v0 - attr('Vd', 0) / 2",
     "construction": [{"type": "point", "x": "x[k]", "y": "i[k]", "label": "max gm"}]}

Expressions are parsed with Python's `ast` and evaluated by walking the tree: only numbers,
names, arithmetic, comparisons, `&`, `|`, `~`, `a if c else b`, indexing and slicing with numbers,
and calls to the functions in FUNCTIONS. There is no attribute access, no import, no lambda, and
no other way to reach Python. Everything is vectorised with numpy over the whole curve. Size
limits keep a recipe small: it describes a method; it does not carry data.

Recipes live in the user's folder (users/<name>/libraries/recipes/<name>.json) and in the shared
folder (<shared>/recipes/, written only by administrators). Reference examples ship with
Paillasse (analysis/recipes_reference/). Names never shadow a built-in recipe.
"""

from __future__ import annotations

import ast
import json
import math
import re
import tempfile
from pathlib import Path

import numpy as np

from .interp import Value, missing, value_at as _interp_value_at, x_at as _interp_x_at

REFERENCE = Path(__file__).parent / "recipes_reference"
# the built-in recipes (Python code in extract.py) written in the recipe language, as examples:
# shown in the recipe editor, and checked against the built-ins (tests/test_recipes.py)
BUILTIN_CODE = Path(__file__).parent / "recipes_builtin"


def builtin_code() -> dict[str, dict]:
    """{built-in name: the same method written as a recipe}."""
    out = {}
    for f in sorted(BUILTIN_CODE.glob("*.json")):
        r = json.loads(f.read_text())
        out[r["builtin"]] = r
    return out
NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,39}\Z")
MAX_EXPR = 400  # characters per expression
MAX_NODES = 200  # syntax nodes per expression
MAX_STEPS = 40
MAX_JSON = 32_000  # bytes per recipe
RESERVED = {"x", "y", "n", "pi", "e", "inf", "nan", "True", "False"}


class RecipeError(ValueError):
    pass


# ---------------------------------------------------------------- functions

def _arr(a) -> np.ndarray:
    return np.asarray(a, float)


def _idx(i, n: int) -> int:
    """An index given as a number (from argmax, first, ...); NaN means 'not found'."""
    f = float(i)
    if not math.isfinite(f):
        raise _NotFound("index not found")
    k = int(round(f))
    if k < -n or k >= n:
        raise _NotFound(f"index {k} outside the curve (0..{n - 1})")
    return k


class _NotFound(Exception):
    """A step found nothing (no crossing, empty window): the value is missing for this curve."""


def _window(x, lo, hi):
    x = _arr(x)
    lo, hi = float(lo), float(hi)
    if lo > hi:
        lo, hi = hi, lo
    return (x >= lo) & (x <= hi)


def _linfit(x, y, lo, hi):
    x, y = _arr(x), _arr(y)
    m = _window(x, lo, hi) & np.isfinite(x) & np.isfinite(y)
    if m.sum() < 2:
        raise _NotFound(f"fewer than 2 points between {lo:g} and {hi:g}")
    return np.polyfit(x[m], y[m], 1)


def _d(y, x):
    x, y = _arr(x), _arr(y)
    if x.size < 2:
        return np.full_like(y, np.nan)
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.gradient(y, x)


def _smooth(y, n=3):
    """Centred moving average over n points (n odd), shorter at the ends."""
    y = _arr(y)
    n = max(1, int(n)) | 1
    if n == 1 or y.size == 0:
        return y.copy()
    h = n // 2
    c = np.concatenate([[0.0], np.cumsum(np.nan_to_num(y))])
    i = np.arange(y.size)
    lo, hi = np.maximum(i - h, 0), np.minimum(i + h + 1, y.size)
    return (c[hi] - c[lo]) / (hi - lo)


def _reduce(f):
    def g(a, *rest):
        if rest:  # max(a, b): element-wise
            return {np.nanmax: np.fmax, np.nanmin: np.fmin}[f](_arr(a), _arr(rest[0]))
        a = _arr(a)
        if a.size == 0 or not np.isfinite(a).any():
            raise _NotFound("no finite value")
        return float(f(a))
    return g


def _argf(f):
    def g(a):
        a = _arr(a)
        if a.size == 0 or not np.isfinite(a).any():
            raise _NotFound("no finite value")
        return float(f(np.where(np.isfinite(a), a, np.nan)))
    return g


def _first(c):
    k = np.nonzero(np.asarray(c, bool))[0]
    if not k.size:
        raise _NotFound("condition never true")
    return float(k[0])


def _last(c):
    k = np.nonzero(np.asarray(c, bool))[0]
    if not k.size:
        raise _NotFound("condition never true")
    return float(k[-1])


def _at(a, i):
    a = _arr(a)
    return float(a[_idx(i, a.size)])


def _choice(v, allowed, what):
    if v not in allowed:
        raise RecipeError(f"{what}: one of {', '.join(repr(a) for a in allowed)}, not {v!r}")
    return v


_SCALES = ("auto", "lin", "log")


def _value_at(x, y, x0, ymode="auto", xmode="auto", extrapolate=0):
    """y at x = x0; ymode/xmode force lin or log; extrapolate = N end points (0: never)."""
    v = _interp_value_at(_arr(x), _arr(y), float(x0), _choice(xmode, _SCALES, "value_at xmode"),
                         _choice(ymode, _SCALES, "value_at ymode"), int(extrapolate))
    if not v.ok:
        raise _NotFound(v.reason or "no value")
    return v.value


def _x_at(x, y, y0, which="first", near=float("nan"), ymode="auto", xmode="auto", extrapolate=0):
    """x where y crosses y0: 'first', 'last' or 'nearest' x = near."""
    which = _choice(which, ("first", "last", "nearest"), "x_at which")
    v = _interp_x_at(_arr(x), _arr(y), float(y0), which, float(near), _choice(xmode, _SCALES, "x_at xmode"),
                     _choice(ymode, _SCALES, "x_at ymode"), int(extrapolate))
    if not v.ok:
        raise _NotFound(v.reason or f"no crossing of {float(y0):g}")
    return v.value


_EVENT_PARAM = {"max": "level", "min": "level", "compliance": "level", "hbd_level": "level",
                "jump_up": "ratio", "jump_down": "ratio", "slope": "min_slope", "noise": "ratio"}


def _event(x, y, kind, value, which="first", timing="event", otherwise=None):
    """x of the first (last) event of one criterion on |y| (the Event extraction's detector);
    with no event, `otherwise` if given (nan, to combine criteria with min), else not found."""
    from .extract import detect_event
    kind = _choice(kind, tuple(_EVENT_PARAM), "event kind")
    ev = detect_event(_arr(x), _arr(y), [{"kind": kind, _EVENT_PARAM[kind]: float(value)}],
                      _choice(which, ("first", "last"), "event which"), "up",
                      _choice(timing, ("event", "onset", "interp"), "event timing"))
    if not ev["event"]:
        if otherwise is not None:
            return float(otherwise)
        raise _NotFound(f"no {kind} event")
    return float(ev["x"])


def _slope(x, y, lo, hi):
    return float(_linfit(x, y, lo, hi)[0])


def _intercept(x, y, lo, hi):
    return float(_linfit(x, y, lo, hi)[1])


def _root(x, y, lo, hi):
    """x where the straight line fitted between x = lo and x = hi crosses y = 0."""
    a, b = _linfit(x, y, lo, hi)
    if a == 0:
        raise _NotFound("flat fit: no root")
    return float(-b / a)


def _steepest(x, y, n):
    """Index of the start of the n-point window with the largest slope (least squares)."""
    from numpy.lib.stride_tricks import sliding_window_view
    x, y = _arr(x), _arr(y)
    n = int(n)
    if n < 2 or x.size < n:
        raise _NotFound(f"fewer than {n} points")
    if n > 1000 or x.size * n > 20_000_000:
        raise RecipeError("steepest: window too large for this curve")
    X, Y = sliding_window_view(x, n), sliding_window_view(y, n)
    xm, ym = X.mean(1, keepdims=True), Y.mean(1, keepdims=True)
    with np.errstate(divide="ignore", invalid="ignore"):
        s = ((X - xm) * (Y - ym)).sum(1) / ((X - xm) ** 2).sum(1)
    return _argf(np.nanargmax)(s)


def _where(c, a, b):
    return np.where(np.asarray(c, bool), a, b)


def _count(c):
    return float(np.count_nonzero(np.asarray(c, bool)))


def _len(a):
    return float(np.asarray(a).size)


def _log(f):
    def g(a):
        with np.errstate(divide="ignore", invalid="ignore"):
            return f(_arr(a))
    return g


FUNCTIONS = {
    # element-wise
    "abs": np.abs, "sqrt": _log(np.sqrt), "log10": _log(np.log10), "ln": _log(np.log), "exp": _log(np.exp),
    "sign": np.sign, "clip": lambda a, lo, hi: np.clip(_arr(a), float(lo), float(hi)), "where": _where,
    "isfinite": lambda a: np.isfinite(_arr(a)),
    # curves
    "d": _d, "smooth": _smooth, "cumsum": lambda a: np.cumsum(_arr(a)),
    "window": _window,
    # reductions and positions
    "max": _reduce(np.nanmax), "min": _reduce(np.nanmin), "mean": _reduce(np.nanmean),
    "median": _reduce(np.nanmedian), "std": _reduce(np.nanstd), "sum": _reduce(np.nansum),
    "argmax": _argf(np.nanargmax), "argmin": _argf(np.nanargmin), "first": _first, "last": _last,
    "count": _count, "len": _len, "at": _at,
    # interpolation (same per-pair lin/log rule as the built-in recipes)
    "value_at": _value_at, "x_at": _x_at, "event": _event,
    # straight-line fits over an x window
    "slope": _slope, "intercept": _intercept, "root": _root, "steepest": _steepest,
}

# one line per function for the editor and the manual
SIGNATURES = {
    "abs": "abs(a): absolute value", "sqrt": "sqrt(a)", "log10": "log10(a)", "ln": "ln(a): natural log",
    "exp": "exp(a)", "sign": "sign(a)", "clip": "clip(a, lo, hi)", "where": "where(cond, a, b): a where cond is true, else b",
    "isfinite": "isfinite(a)",
    "d": "d(y, x): derivative dy/dx (central differences)", "smooth": "smooth(y, n): centred moving average over n points",
    "cumsum": "cumsum(a)", "window": "window(x, lo, hi): true where lo <= x <= hi",
    "max": "max(a) or max(a, b) element-wise", "min": "min(a) or min(a, b) element-wise", "mean": "mean(a)",
    "median": "median(a)", "std": "std(a)", "sum": "sum(a)",
    "argmax": "argmax(a): index of the largest value", "argmin": "argmin(a): index of the smallest value",
    "first": "first(cond): index of the first true value", "last": "last(cond): index of the last true value",
    "count": "count(cond): number of true values", "len": "len(a): number of points", "at": "at(a, i): a[i]",
    "value_at": "value_at(x, y, x0, ymode, xmode, N): y at x = x0, interpolated; modes 'auto'|'lin'|'log'; N >= 2 allows extrapolation through N end points",
    "x_at": "x_at(x, y, y0, 'first'|'last'|'nearest', near, ymode, xmode, N): x where y crosses y0 (the crossing nearest x = near)",
    "event": "event(x, y, kind, value, 'first'|'last', 'event'|'onset'|'interp', otherwise): x of an event on |y| (otherwise: the value when there is none, e.g. nan); kind 'jump_up'|'jump_down' (ratio), 'compliance'|'max'|'min'|'hbd_level' (level), 'slope' (min slope), 'noise' (ratio)",
    "slope": "slope(x, y, lo, hi): slope of the line fitted for lo <= x <= hi",
    "intercept": "intercept(x, y, lo, hi): y at x = 0 of that line", "root": "root(x, y, lo, hi): x where that line crosses y = 0",
    "steepest": "steepest(x, y, n): start index of the n-point window with the largest slope",
}

_BIN = {ast.Add: np.add, ast.Sub: np.subtract, ast.Mult: np.multiply, ast.Div: np.true_divide,
        ast.Pow: np.power, ast.Mod: np.mod, ast.BitAnd: np.logical_and, ast.BitOr: np.logical_or}
_CMP = {ast.Lt: np.less, ast.LtE: np.less_equal, ast.Gt: np.greater, ast.GtE: np.greater_equal,
        ast.Eq: np.equal, ast.NotEq: np.not_equal}
_ALLOWED = (ast.Expression, ast.BinOp, ast.UnaryOp, ast.Compare, ast.Call, ast.Name, ast.Load, ast.Constant,
            ast.Subscript, ast.Slice, ast.IfExp, ast.USub, ast.UAdd, ast.Invert, *_BIN, *_CMP)


def parse(expr: str) -> ast.Expression:
    """Parse and check one expression; raise RecipeError with the reason."""
    if not isinstance(expr, str) or not expr.strip():
        raise RecipeError("empty expression")
    if len(expr) > MAX_EXPR:
        raise RecipeError(f"expression longer than {MAX_EXPR} characters")
    try:
        tree = ast.parse(expr.strip(), mode="eval")
    except SyntaxError as e:
        raise RecipeError(f"syntax error at column {e.offset}: {e.msg}") from None
    nodes = list(ast.walk(tree))
    if len(nodes) > MAX_NODES:
        raise RecipeError(f"expression too long ({len(nodes)} parts, at most {MAX_NODES})")
    for nd in nodes:
        if not isinstance(nd, _ALLOWED):
            raise RecipeError(f"'{type(nd).__name__}' is not allowed in a recipe expression")
        if isinstance(nd, ast.Constant) and not isinstance(nd.value, (int, float, str)) or (
                isinstance(nd, ast.Constant) and isinstance(nd.value, str) and len(nd.value) > 40):
            raise RecipeError("only numbers and short texts are allowed as constants")
        if isinstance(nd, ast.Call):
            if not isinstance(nd.func, ast.Name) or nd.keywords:
                raise RecipeError("calls are written name(arguments), without keywords")
            if nd.func.id not in FUNCTIONS and nd.func.id != "attr":
                raise RecipeError(f"unknown function '{nd.func.id}' (functions: {', '.join(sorted(FUNCTIONS))}, attr)")
    return tree


def names_used(tree: ast.Expression) -> set[str]:
    called = {nd.func.id for nd in ast.walk(tree) if isinstance(nd, ast.Call)}
    return {nd.id for nd in ast.walk(tree) if isinstance(nd, ast.Name)} - called


def evaluate(tree: ast.Expression, env: dict, attrs: dict):
    """Evaluate a checked expression over numpy values."""
    def ev(nd):
        if isinstance(nd, ast.Expression):
            return ev(nd.body)
        if isinstance(nd, ast.Constant):
            return float(nd.value) if isinstance(nd.value, (int, float)) else nd.value
        if isinstance(nd, ast.Name):
            if nd.id not in env:
                raise RecipeError(f"unknown name '{nd.id}'")
            return env[nd.id]
        if isinstance(nd, ast.BinOp):
            a, b = ev(nd.left), ev(nd.right)
            with np.errstate(all="ignore"):
                r = _BIN[type(nd.op)](np.asarray(a, float) if not isinstance(nd.op, (ast.BitAnd, ast.BitOr)) else a, b)
            return float(r) if np.ndim(r) == 0 and not isinstance(nd.op, (ast.BitAnd, ast.BitOr)) else r
        if isinstance(nd, ast.UnaryOp):
            v = ev(nd.operand)
            if isinstance(nd.op, ast.Invert):
                return np.logical_not(v)
            return -v if isinstance(nd.op, ast.USub) else v
        if isinstance(nd, ast.Compare):
            left = ev(nd.left)
            out = None
            for op, c in zip(nd.ops, nd.comparators):
                right = ev(c)
                r = _CMP[type(op)](left, right)
                out = r if out is None else np.logical_and(out, r)
                left = right
            return out
        if isinstance(nd, ast.IfExp):
            c = ev(nd.test)
            if np.ndim(c):
                raise RecipeError("'a if c else b' needs a single condition: use where(c, a, b) for arrays")
            return ev(nd.body) if bool(c) else ev(nd.orelse)
        if isinstance(nd, ast.Subscript):
            a = np.asarray(ev(nd.value))
            if isinstance(nd.slice, ast.Slice):
                lo = None if nd.slice.lower is None else _idx(ev(nd.slice.lower), a.size + 1)
                hi = None if nd.slice.upper is None else _idx(ev(nd.slice.upper), a.size + 1)
                if nd.slice.step is not None:
                    raise RecipeError("slices take no step")
                return a[lo:hi]
            i = ev(nd.slice)
            if np.ndim(i):
                return a[np.asarray(i, bool)] if np.asarray(i).dtype == bool else a[np.asarray(i, int)]
            return float(a[_idx(i, a.size)])
        if isinstance(nd, ast.Call):
            args = [ev(a) for a in nd.args]
            if nd.func.id == "attr":
                if not args or not isinstance(args[0], str):
                    raise RecipeError("attr('name', default) takes the attribute's name in quotes")
                v = attrs.get(args[0])
                try:
                    return float(v)
                except (TypeError, ValueError):
                    if len(args) > 1:
                        return args[1]
                    raise _NotFound(f"no numeric attribute '{args[0]}'") from None
            try:
                return FUNCTIONS[nd.func.id](*args)
            except (_NotFound, RecipeError):
                raise
            except TypeError as e:
                raise RecipeError(f"{SIGNATURES.get(nd.func.id, nd.func.id)}: {e}") from None
        raise RecipeError(f"'{type(nd).__name__}' is not allowed")
    return ev(tree)


# ---------------------------------------------------------------- recipes

def validate(r: dict, builtins: dict | None = None) -> list[str]:
    """Problems with a recipe, as sentences; [] when it is valid."""
    errs: list[str] = []
    if not isinstance(r, dict):
        return ["a recipe is a JSON object"]
    if len(json.dumps(r)) > MAX_JSON:
        errs.append(f"recipe larger than {MAX_JSON // 1000} kB")
    name = r.get("name")
    if not isinstance(name, str) or not NAME.match(name):
        errs.append("name: a letter, then letters, digits or _ (at most 40)")
    elif builtins and name in builtins:
        errs.append(f"name: '{name}' is a built-in recipe; choose another name")
    for k in ("label", "unit"):
        if not isinstance(r.get(k, ""), str):
            errs.append(f"{k}: text")
    if not str(r.get("label", "")).strip():
        errs.append("label: say what the recipe extracts")
    needs = r.get("needs")
    if not isinstance(needs, dict) or not isinstance(needs.get("meas"), str) or not needs["meas"]:
        errs.append("needs.meas: the measurement it runs on, e.g. \"Id(Vg)\"")
    elif needs.get("secondary") not in (None, "lin", "sat"):
        errs.append("needs.secondary: \"lin\" (lowest secondary value per device) or \"sat\" (highest)")
    params = r.get("params", {})
    if not isinstance(params, dict) or any(not NAME.match(str(k)) or isinstance(v, bool) or not isinstance(v, (int, float))
                                           for k, v in params.items()):
        errs.append("params: names and numbers, e.g. {\"i_ref\": 1e-7}")
        params = {}
    known = {"x", "y", "n", "pi", "e", "inf", "nan"} | set(params)
    for k in params:
        if k in RESERVED or k in FUNCTIONS:
            errs.append(f"params: '{k}' is a reserved name")
    steps = r.get("steps", [])
    if not isinstance(steps, list) or len(steps) > MAX_STEPS:
        errs.append(f"steps: a list of at most {MAX_STEPS} {{\"name\", \"expr\"}}")
        steps = []
    for i, s in enumerate(steps, 1):
        if not isinstance(s, dict) or not isinstance(s.get("name"), str) or not NAME.match(s["name"]):
            errs.append(f"step {i}: needs a name (a letter, then letters, digits or _)")
            continue
        if s["name"] in RESERVED or s["name"] in FUNCTIONS or s["name"] == "attr":
            errs.append(f"step {i}: '{s['name']}' is a reserved name")
        try:
            unknown = names_used(parse(s.get("expr", ""))) - known
            if unknown:
                errs.append(f"step {i} ({s['name']}): unknown name {', '.join(sorted(unknown))}")
        except RecipeError as e:
            errs.append(f"step {i} ({s['name']}): {e}")
        known.add(s["name"])
    try:
        unknown = names_used(parse(r.get("result", ""))) - known
        if unknown:
            errs.append(f"result: unknown name {', '.join(sorted(unknown))}")
    except RecipeError as e:
        errs.append(f"result: {e}")
    cons = r.get("construction", [])
    if not isinstance(cons, list) or len(cons) > 10:
        errs.append("construction: a list of at most 10 drawing hints")
        cons = []
    for i, c in enumerate(cons, 1):
        if not isinstance(c, dict) or c.get("type") not in ("point", "segment", "hline"):
            errs.append(f"construction {i}: type is point, segment or hline")
            continue
        keys = {"point": ("x", "y"), "segment": ("x", "y", "x2", "y2"), "hline": ("y",)}[c["type"]]
        for k in keys:
            try:
                unknown = names_used(parse(str(c.get(k, "")))) - known
                if unknown:
                    errs.append(f"construction {i}.{k}: unknown name {', '.join(sorted(unknown))}")
            except RecipeError as e:
                errs.append(f"construction {i}.{k}: {e}")
    return errs


def compile_recipe(r: dict, builtins: dict | None = None) -> dict:
    errs = validate(r, builtins)
    if errs:
        raise RecipeError("; ".join(errs[:8]))
    return {**r, "_steps": [(s["name"], parse(s["expr"])) for s in r.get("steps", [])], "_result": parse(r["result"]),
            "_cons": [{k: (parse(str(v)) if k in ("x", "y", "x2", "y2") else v) for k, v in c.items()}
                      for c in r.get("construction", [])]}


def run(r: dict, curve: dict, params: dict | None = None, trace: bool = False) -> Value:
    """Run a user recipe on one (sub-)curve. curve = {attrs, arrays, x, y}. With trace, the method
    records each step's value (a number, or an array's size and range) for the editor."""
    c = r if "_result" in r else compile_recipe(r)
    x = np.asarray(curve["arrays"][curve["x"]], float)
    y = np.asarray(curve["arrays"][curve["y"]], float)
    ok = np.isfinite(x) & np.isfinite(y)
    x, y = x[ok], y[ok]
    if x.size > 1 and np.any(np.diff(x) < 0) and not np.all(np.diff(x) <= 0):
        o = np.argsort(x, kind="stable")  # a sweep measured out of order: in x order
        x, y = x[o], y[o]
    p = dict(c.get("params", {}))
    for k, v in (params or {}).items():  # a window's value replaces the default only if it is a number
        if k in p and not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v):
            p[k] = v
    env = {"x": x, "y": y, "n": float(x.size), "pi": math.pi, "e": math.e, "inf": math.inf, "nan": math.nan,
           **{k: float(v) for k, v in p.items()}}
    attrs = curve.get("attrs", {})
    method = {"op": "recipe", "recipe": c["name"], "params": p}
    steps_seen = []
    step = "result"
    try:
        for name, tree in c["_steps"]:
            step = name
            env[name] = evaluate(tree, env, attrs)
            if trace:
                steps_seen.append({"name": name, **_describe(env[name])})
        step = "result"
        v = evaluate(c["_result"], env, attrs)
        if np.ndim(v):
            return missing(f"the result is {np.size(v)} values, not one: reduce it (max, at, value_at, ...)", **method)
        v = float(v)
        cons = []
        for h in c["_cons"]:
            try:
                d = {"type": h["type"], "label": str(h.get("label", ""))}
                for k in ("x", "y", "x2", "y2"):
                    if k in h:
                        d[k] = float(evaluate(h[k], env, attrs))
                if h["type"] == "segment":
                    d = {"type": "segment", "x": [d["x"], d["x2"]], "y": [d["y"], d["y2"]], "label": d["label"]}
                cons.append(d)
            except Exception:  # a drawing hint that cannot be computed is left out
                pass
        if trace:
            method["steps"] = steps_seen
        if not math.isfinite(v):
            return Value(None, reason="the result is not a finite number", kind="missing", method=method)
        return Value(v, kind="computed", method=method, construction=cons)
    except _NotFound as e:
        if trace:
            method["steps"] = steps_seen
        return missing(f"{step}: {e}", **method)
    except RecipeError as e:
        return missing(f"{step}: {e}", **method)
    except (ValueError, TypeError, IndexError, ZeroDivisionError, OverflowError, np.linalg.LinAlgError) as e:
        return missing(f"{step}: {e}", **method)
    except Exception as e:  # anything else fails this curve, never the whole extraction
        return missing(f"{step}: {type(e).__name__}: {e}", **method)


def _describe(v) -> dict:
    if np.ndim(v) == 0:
        return {"value": float(v) if isinstance(v, (int, float, np.number)) and math.isfinite(float(v)) else str(v)}
    a = np.asarray(v)
    if a.dtype == bool:
        return {"size": int(a.size), "true": int(a.sum())}
    f = a[np.isfinite(a)] if a.dtype.kind == "f" else a
    return {"size": int(a.size), "min": float(f.min()) if f.size else None, "max": float(f.max()) if f.size else None}


# ---------------------------------------------------------------- the library

class RecipeLibrary:
    """Recipes from the reference folder, the shared folder and the user's folder (the user's own
    win over shared ones of the same name, which win over the reference ones)."""

    def __init__(self, files, identity, builtins: dict):
        self.files, self.identity, self.builtins = files, identity, builtins

    def _dir(self, folder: str, user: str) -> Path:
        if folder == "user":
            return self.files.user_dir(user) / "libraries" / "recipes"
        if folder == "shared":
            return self.files.shared_dir() / "recipes"
        if folder == "reference":
            return REFERENCE
        raise RecipeError(f"unknown folder '{folder}'")

    def _read(self, folder: str, user: str) -> dict[str, dict]:
        d = self._dir(folder, user)
        out = {}
        if d.is_dir():
            for p in sorted(d.glob("*.json")):
                try:
                    r = json.loads(p.read_text())
                    if isinstance(r, dict) and r.get("name") == p.stem:
                        out[p.stem] = {**r, "folder": folder}
                except (OSError, ValueError):
                    continue
        return out

    def user_recipes(self, user: str) -> dict[str, dict]:
        out: dict[str, dict] = {}
        for folder in ("reference", "shared", "user"):
            out.update(self._read(folder, user))
        return {k: v for k, v in out.items() if k not in self.builtins}

    def all(self, user: str) -> dict[str, dict]:
        """Built-in recipes, then user-defined ones (each with its folder), for the recipe list."""
        code = builtin_code()
        return {**{k: {**v, "folder": "builtin", **({"as_recipe": code[k]} if k in code else {})} for k, v in self.builtins.items()},
                **self.user_recipes(user)}

    def save(self, folder: str, r: dict, user: str) -> dict:
        if folder not in ("user", "shared"):
            raise RecipeError("recipes are saved in your folder or, by an administrator, in the shared folder")
        if folder == "shared" and not self.identity.is_admin(user):
            raise RecipeError("only administrators write to the shared folder: save it in your folder, or ask an administrator to publish it")
        r = {k: v for k, v in r.items() if k != "folder" and not k.startswith("_")}
        r.setdefault("author", user)
        compile_recipe(r, self.builtins)
        d = self._dir(folder, user)
        d.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=d, suffix=".tmp", delete=False) as f:
            json.dump(r, f, indent=1)
        try:
            self.files.atomic_write(Path(f.name), d / f"{r['name']}.json")
        finally:
            Path(f.name).unlink(missing_ok=True)
        return {"folder": folder, "name": r["name"]}

    def delete(self, folder: str, name: str, user: str) -> None:
        if folder not in ("user", "shared"):
            raise RecipeError("only recipes in your folder or the shared folder can be deleted")
        if folder == "shared" and not self.identity.is_admin(user):
            raise RecipeError("only administrators delete shared recipes")
        if not NAME.match(name or ""):
            raise RecipeError("bad recipe name")
        p = self._dir(folder, user) / f"{name}.json"
        if not p.exists():
            raise RecipeError(f"no recipe '{name}' in the {folder} folder")
        p.unlink()
