"""Interpolation and extrapolation rules (REQ-EXT-010..016).

- Use the two measured points that bracket the target; never fit a curve for this.
- log10 on y by default when every value involved is positive and the curve spans more than
  2 decades, linear otherwise; the same on x for log-spaced sweeps. The user can force a mode.
- Several crossings: first (default), last, or nearest a given x.
- An exact hit returns the measured point.
- Never extrapolate silently: out of range gives "missing (out of range)". Extrapolation is an
  explicit option (a straight line through the N end points, in the same lin/log scales), and the
  value is then labelled "extrapolated" with how far outside the measured range it lies.
"""

from __future__ import annotations

import math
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
    """The curve-level test: its positive values span more than 2 decades."""
    y = y[np.isfinite(y) & (y > 0)]
    return y.size > 1 and y.max() / y.min() > 100


def _is_log_x(x: np.ndarray) -> bool:
    """The curve-level test for x: its positive values are log-spaced over more than 2 decades
    (a stress time starting at t = 0 still counts: only the pairs at t = 0 are then linear)."""
    x = x[np.isfinite(x) & (x > 0)]
    if x.size < 3 or x.max() / x.min() <= 100:
        return False
    r = np.diff(np.log10(np.sort(x)))
    r = r[r > 0]
    return r.size > 1 and np.std(r) < 0.25 * np.mean(r) + 1e-12


def scale_modes(x: np.ndarray, y: np.ndarray, xmode: str = "auto", ymode: str = "auto") -> tuple[str, str]:
    """Curve-level candidates. "log" means log wherever the two points involved are positive
    (see pair_mode): one zero or negative point elsewhere on the curve does not change the rule."""
    xm = xmode if xmode != "auto" else ("log" if _is_log_x(x) else "lin")
    ym = ymode if ymode != "auto" else ("log" if _is_log_y(y) else "lin")
    return xm, ym


def pair_mode(mode: str, a: float, b: float) -> str:
    """The mode used between two points: log only when both are positive."""
    return "log" if mode == "log" and a > 0 and b > 0 else "lin"


def _t(v, mode):
    return np.log10(v) if mode == "log" else v


def _it(v, mode):
    return 10.0**v if mode == "log" else v


def between(x0, xa, xb, ya, yb, xm="lin", ym="lin") -> tuple[float, str, str]:
    """y at x0 between (xa, ya) and (xb, yb); returns (value, x mode used, y mode used)."""
    pxm, pym = pair_mode(xm, xa, xb), pair_mode(ym, ya, yb)
    if xb == xa:
        return float(ya), pxm, pym
    t = (_t(x0, pxm) - _t(xa, pxm)) / (_t(xb, pxm) - _t(xa, pxm))
    return float(_it(_t(ya, pym) + t * (_t(yb, pym) - _t(ya, pym)), pym)), pxm, pym


def crossing(y0, xa, xb, ya, yb, xm="lin", ym="lin") -> tuple[float, str, str]:
    """x where the segment (xa, ya)-(xb, yb) crosses y0; returns (x, x mode used, y mode used)."""
    pxm, pym = pair_mode(xm, xa, xb), pair_mode(ym, ya, yb)
    if pym == "log" and y0 <= 0:
        pym = "lin"
    if yb == ya:
        return float(xa), pxm, pym
    t = (_t(y0, pym) - _t(ya, pym)) / (_t(yb, pym) - _t(ya, pym))
    return float(_it(_t(xa, pxm) + t * (_t(xb, pxm) - _t(xa, pxm)), pxm)), pxm, pym


def clean(x, y):
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    ok = np.isfinite(x) & np.isfinite(y)
    return x[ok], y[ok]


def end_line(x, y, end: str, npts: int, xm: str, ym: str):
    """The straight line through the `npts` points at one end of a curve sorted by x ("low" or
    "high"), in log where the curve's mode is log and every one of those points is positive.
    Returns (slope, intercept, x log?, y log?, the points used) or None."""
    npts = max(2, int(npts))
    if x.size < npts:
        return None
    sl = slice(0, npts) if end == "low" else slice(x.size - npts, None)
    xs, ys = x[sl], y[sl]
    lx = xm == "log" and bool((xs > 0).all())
    ly = ym == "log" and bool((ys > 0).all())
    X, Y = (np.log10(xs) if lx else xs), (np.log10(ys) if ly else ys)
    if np.ptp(X) == 0:
        return None
    a, b = np.polyfit(X, Y, 1)
    return float(a), float(b), lx, ly, (xs, ys)


def _extrap_info(dist: float, span: float, end: str, npts: int, lx: bool, ly: bool) -> dict:
    return {"extrapolated": True, "from": f"{'first' if end == 'low' else 'last'} {npts} points",
            "distance": float(dist), "distance_rel": float(dist / span) if span > 0 else None,
            "xmode": "log" if lx else "lin", "ymode": "log" if ly else "lin"}


def value_at(x, y, x0: float, xmode="auto", ymode="auto", extrapolate: int = 0, limit: float = 0.25) -> Value:
    """y at x = x0, interpolated between the two bracketing points. With extrapolate = N >= 2, a
    target outside the measured range up to `limit` x the range's width away is taken on the
    straight line through the N end points (labelled "extrapolated", with the distance)."""
    x, y = clean(x, y)
    if x.size == 0:
        return missing("no points")
    order = np.argsort(x, kind="stable")
    x, y = x[order], y[order]
    xm, ym = scale_modes(x, y, xmode, ymode)
    method = {"op": "value_at", "x": x0, "xmode": xm, "ymode": ym}
    if x0 < x[0] or x0 > x[-1]:
        if extrapolate < 2:
            return missing("out of range", **method)
        end = "low" if x0 < x[0] else "high"
        dist = x[0] - x0 if end == "low" else x0 - x[-1]
        span = x[-1] - x[0]
        if span <= 0 or dist > limit * span:
            return missing(f"out of range: {dist:.3g} beyond the data, more than {limit:g} x the measured range to extrapolate", **method)
        line = end_line(x, y, end, extrapolate, xm, ym)
        if line is None or (line[2] and x0 <= 0):
            return missing("out of range: cannot extrapolate (too few points, or x <= 0 in log)", **method)
        a, b, lx, ly, (xs, ys) = line
        v = a * (math.log10(x0) if lx else x0) + b
        method.update(_extrap_info(dist, span, end, len(xs), lx, ly))
        return Value(float(10.0**v if ly else v), kind="extrapolated", method=method,
                     construction=[{"type": "segment", "x": [float(xs[-1] if end == "high" else xs[0]), float(x0)],
                                    "y": [float(ys[-1] if end == "high" else ys[0]), float(10.0**v if ly else v)],
                                    "label": f"extrapolated from {method['from']}"}])
    hit = np.nonzero(x == x0)[0]
    if hit.size:
        return Value(float(y[hit[0]]), kind="measured", method=method)
    k = int(np.searchsorted(x, x0))
    v, method["xmode"], method["ymode"] = between(x0, x[k - 1], x[k], y[k - 1], y[k], xm, ym)
    return Value(v, kind="interpolated", method=method)


def crossings(x, y, y0, xm="lin", ym="lin"):
    """Every crossing of y = y0, in sweep order, vectorised: (x of each crossing, measured flag,
    x mode and y mode used for each)."""
    s = np.sign(y - y0)  # a sign change in y is a sign change in log y too (both points positive)
    zero = s == 0
    cross = np.zeros(y.size, bool)
    cross[1:] = s[:-1] * s[1:] < 0
    k = np.nonzero(zero | cross)[0]
    measured = zero[k]
    kb = np.maximum(k, 1)
    xa, xb, ya, yb = x[kb - 1], x[kb], y[kb - 1], y[kb]
    lx = (xm == "log") & (xa > 0) & (xb > 0)
    ly = (ym == "log") & (ya > 0) & (yb > 0) & (y0 > 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        T = lambda v, lg: np.where(lg, np.log10(np.where(lg, v, 1.0)), v)
        t = (T(np.full(k.size, y0, float), ly) - T(ya, ly)) / (T(yb, ly) - T(ya, ly))
        t = np.where(yb == ya, 0.0, t)
        xv = T(xa, lx) + t * (T(xb, lx) - T(xa, lx))
        xv = np.where(lx, 10.0 ** xv, xv)
    xv = np.where(measured, x[k], xv)
    xmode = np.where(measured, xm, np.where(lx, "log", "lin"))
    ymode = np.where(measured, ym, np.where(ly, "log", "lin"))
    return xv, measured, xmode, ymode


def x_at(x, y, y0: float, which: str = "first", near: float | None = None, xmode="auto", ymode="auto",
         extrapolate: int = 0, limit: float = 0.25) -> Value:
    """x where the curve crosses y = y0, in sweep order: the first, the last, or the one nearest
    x = near. With extrapolate = N >= 2 and no crossing, the straight line through the N points at
    either end of the x range is followed outwards, at most `limit` x the range's width."""
    x, y = clean(x, y)
    if x.size < 2:
        return missing("too few points")
    xm, ym = scale_modes(x, y, xmode, ymode)
    method = {"op": "x_at", "y": y0, "which": which, "xmode": xm, "ymode": ym}
    if which == "nearest":
        if near is None or not np.isfinite(near):
            return missing("'nearest' needs an x to be near", **method)
        method["near"] = float(near)
    xv, measured, xmo, ymo = crossings(x, y, y0, xm, ym)
    if not xv.size and extrapolate >= 2:
        order = np.argsort(x, kind="stable")
        xs_, ys_ = x[order], y[order]
        span = xs_[-1] - xs_[0]
        best = None
        for end in ("low", "high"):
            line = end_line(xs_, ys_, end, extrapolate, xm, ym)
            if line is None or line[0] == 0 or (line[3] and y0 <= 0):
                continue
            a, b, lx, ly, (px, py) = line
            X = ((math.log10(y0) if ly else y0) - b) / a
            xe = 10.0**X if lx else X
            dist = xs_[0] - xe if end == "low" else xe - xs_[-1]
            if not (0 < dist <= limit * span):
                continue
            key = abs(xe - near) if which == "nearest" else dist
            if best is None or key < best[0]:
                best = (key, xe, dist, end, len(px), lx, ly, px, py)
        if best is None:
            return missing(f"no crossing, and none within {limit:g} x the measured range by extrapolation", **method)
        _, xe, dist, end, npts, lx, ly, px, py = best
        method.update(_extrap_info(dist, span, end, npts, lx, ly))
        x1, y1 = (px[0], py[0]) if end == "low" else (px[-1], py[-1])
        return Value(float(xe), kind="extrapolated", method=method,
                     construction=[{"type": "segment", "x": [float(x1), float(xe)], "y": [float(y1), float(y0)],
                                    "label": f"extrapolated from {method['from']}"}])
    if not xv.size:
        return missing("no crossing", **method)
    if which == "last":
        i = xv.size - 1
    elif which == "nearest" and near is not None:
        i = int(np.argmin(np.abs(xv - near)))
    else:
        i = 0
    method.update(n_crossings=int(xv.size), xmode=str(xmo[i]), ymode=str(ymo[i]))
    return Value(float(xv[i]), kind="measured" if measured[i] else "interpolated", method=method)


def derivative(x, y) -> np.ndarray:
    """dy/dx with central differences (one-sided at the ends)."""
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    if x.size < 2:
        return np.full_like(y, np.nan)
    return np.gradient(y, x)


def local_poly(x, y, n: int = 5, order: int = 2) -> tuple[np.ndarray, np.ndarray]:
    """Savitzky-Golay on any spacing: a least-squares polynomial of `order` fitted to the n points
    around each point (n odd; the windows at the ends are shifted inside the curve). Returns the
    smoothed values and the first derivative at each point."""
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    m = x.size
    n = int(n) | 1
    if m < n or n <= order:
        return y.copy(), derivative(x, y)
    h = n // 2
    start = np.clip(np.arange(m) - h, 0, m - n)
    idx = start[:, None] + np.arange(n)
    dx = x[idx] - x[:, None]  # centred on the point itself
    V = dx[:, :, None] ** np.arange(order + 1)  # Vandermonde per window: (m, n, order+1)
    A = np.einsum("mni,mnj->mij", V, V)
    b = np.einsum("mni,mn->mi", V, y[idx])
    with np.errstate(all="ignore"):
        coef = np.linalg.solve(A + 1e-300 * np.eye(order + 1), b[..., None])[..., 0]
    return coef[:, 0], coef[:, 1]
