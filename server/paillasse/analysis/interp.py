"""Interpolation and extrapolation rules (REQ-EXT-010..016).

- Use the two measured points that bracket the target; never fit a curve for this.
- log10 on y by default when every value involved is positive and the curve spans more than
  2 decades, linear otherwise; the same on x for log-spaced sweeps. The user can force a mode.
- Several crossings: first (default), last, or nearest a given x.
- An exact hit returns the measured point.
- Never extrapolate silently: out of range gives "missing (out of range)".
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np


@dataclass
class Value:
    value: float | None
    reason: str | None = None  # set when the value is missing
    kind: str = "interpolated"  # measured | interpolated | extrapolated
    method: dict = field(default_factory=dict)
    construction: list = field(default_factory=list)  # drawing hints for the curve window

    @property
    def ok(self) -> bool:
        return self.value is not None and np.isfinite(self.value)

    def to_dict(self) -> dict:
        return {"value": self.value if self.ok else None, "reason": self.reason, "kind": self.kind,
                "method": self.method, "construction": self.construction}


def missing(reason: str, **method) -> Value:
    return Value(None, reason=reason, kind="missing", method=method)


def _is_log_y(y: np.ndarray) -> bool:
    y = y[np.isfinite(y)]
    return y.size > 1 and bool(np.all(y > 0)) and y.max() / y.min() > 100


def _is_log_x(x: np.ndarray) -> bool:
    x = x[np.isfinite(x)]
    if x.size < 3 or not np.all(x > 0) or x.max() / x.min() <= 100:
        return False
    r = np.diff(np.log10(np.sort(x)))
    r = r[r > 0]
    return r.size > 1 and np.std(r) < 0.25 * np.mean(r) + 1e-12


def scale_modes(x: np.ndarray, y: np.ndarray, xmode: str = "auto", ymode: str = "auto") -> tuple[str, str]:
    xm = xmode if xmode != "auto" else ("log" if _is_log_x(x) else "lin")
    ym = ymode if ymode != "auto" else ("log" if _is_log_y(y) else "lin")
    if xm == "log" and np.any(x <= 0):
        xm = "lin"
    if ym == "log" and np.any(y <= 0):
        ym = "lin"
    return xm, ym


def _t(v, mode):
    return np.log10(v) if mode == "log" else v


def _it(v, mode):
    return 10.0**v if mode == "log" else v


def clean(x, y):
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    ok = np.isfinite(x) & np.isfinite(y)
    return x[ok], y[ok]


def value_at(x, y, x0: float, xmode="auto", ymode="auto") -> Value:
    """y at x = x0, interpolated between the two bracketing points."""
    x, y = clean(x, y)
    if x.size == 0:
        return missing("no points")
    order = np.argsort(x, kind="stable")
    x, y = x[order], y[order]
    xm, ym = scale_modes(x, y, xmode, ymode)
    method = {"op": "value_at", "x": x0, "xmode": xm, "ymode": ym}
    if x0 < x[0] or x0 > x[-1]:
        return missing("out of range", **method)
    hit = np.nonzero(x == x0)[0]
    if hit.size:
        return Value(float(y[hit[0]]), kind="measured", method=method)
    k = int(np.searchsorted(x, x0))
    xa, xb = _t(x[k - 1 : k + 1], xm)
    ya, yb = _t(y[k - 1 : k + 1], ym)
    t = (_t(x0, xm) - xa) / (xb - xa)
    return Value(float(_it(ya + t * (yb - ya), ym)), kind="interpolated", method=method)


def x_at(x, y, y0: float, which: str = "first", near: float | None = None, xmode="auto", ymode="auto") -> Value:
    """x where the curve crosses y = y0, in sweep order."""
    x, y = clean(x, y)
    if x.size < 2:
        return missing("too few points")
    xm, ym = scale_modes(x, y, xmode, ymode)
    if ym == "log" and y0 <= 0:
        ym = "lin"
    method = {"op": "x_at", "y": y0, "which": which, "xmode": xm, "ymode": ym}
    ty, ty0, tx = _t(y, ym), _t(y0, ym), _t(x, xm)
    d = ty - ty0
    hits = []
    for k in range(x.size):
        if d[k] == 0:
            hits.append((float(x[k]), "measured"))
        elif k > 0 and d[k - 1] != 0 and np.sign(d[k - 1]) != np.sign(d[k]):
            t = (ty0 - ty[k - 1]) / (ty[k] - ty[k - 1])
            hits.append((float(_it(tx[k - 1] + t * (tx[k] - tx[k - 1]), xm)), "interpolated"))
    if not hits:
        return missing("no crossing", **method)
    if which == "last":
        xv, kind = hits[-1]
    elif which == "nearest" and near is not None:
        xv, kind = min(hits, key=lambda h: abs(h[0] - near))
    else:
        xv, kind = hits[0]
    method["n_crossings"] = len(hits)
    return Value(xv, kind=kind, method=method)


def derivative(x, y) -> np.ndarray:
    """dy/dx with central differences (one-sided at the ends)."""
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    if x.size < 2:
        return np.full_like(y, np.nan)
    return np.gradient(y, x)
