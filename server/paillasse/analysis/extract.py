"""Extraction recipes built on generic curve operations (REQ-EXT-001..009).

Recipes are data (see RECIPES): a recipe names a generic operation, the sub-curve it needs
(e.g. Vd = 0.1 V) and its parameters. The functions below are the generic operations.
"""

from __future__ import annotations

import math

import numpy as np

from .interp import Value, clean, crossing, derivative, local_poly, missing, pair_mode, scale_modes, value_at, x_at


def vt_max_gm(vg, i, vd: float, refine: bool = True, smooth: int = 0) -> Value:
    """Vt by linear extrapolation at max gm: Vt = Vg* - Id*/gm* - Vd/2. With smooth = n (odd,
    >= 5), gm and Id come from a local quadratic fit over n points (Savitzky-Golay), so noise on
    Id does not move the maximum."""
    vg, i = clean(vg, i)
    if vg.size < 5:
        return missing("too few points", op="vt_max_gm")
    if np.any(np.diff(vg) <= 0):
        o = np.argsort(vg)
        vg, i = vg[o], i[o]
    i = np.abs(i)
    smooth = int(smooth or 0)
    if smooth >= 5:
        i, gm = local_poly(vg, i, smooth, 2)
    else:
        gm = derivative(vg, i)
    k = int(np.nanargmax(gm))
    if gm[k] <= 0:
        return missing("no positive gm", op="vt_max_gm")
    if k == vg.size - 1:
        return missing("max gm at the end of the sweep", op="vt_max_gm")
    xg, gmax = vg[k], gm[k]
    if refine and 0 < k < vg.size - 1:
        # vertex of the parabola through the 3 points around the maximum
        x3, g3 = vg[k - 1 : k + 2], gm[k - 1 : k + 2]
        a, b, c = np.polyfit(x3 - x3[1], g3, 2)
        if a < 0:
            dx = float(np.clip(-b / (2 * a), x3[0] - x3[1], x3[2] - x3[1]))
            xg, gmax = x3[1] + dx, a * dx * dx + b * dx + c
    idv = float(np.interp(xg, vg, i))
    vt = xg - idv / gmax - vd / 2
    return Value(float(vt), kind="extrapolated" if vt < vg[0] else "interpolated",
                 method={"op": "vt_max_gm", "Vd": vd, "Vg_gm_max": float(xg), "gm_max": float(gmax),
                         "smooth": f"local quadratic over {smooth} points" if smooth >= 5 else "none"},
                 construction=[{"type": "tangent", "x": [float(vt + vd / 2), float(xg)], "y": [0.0, idv]},
                               {"type": "point", "x": float(xg), "y": idv, "label": "max gm"}])


def vt_constant_current(vg, i, w_um: float, l_um: float, i_ref: float = 1e-7, which="first") -> Value:
    """Vt at Id = i_ref * W/L (default 100 nA * W/L)."""
    icc = i_ref * w_um / l_um
    v = x_at(vg, np.abs(np.asarray(i, float)), icc, which=which)
    v.method.update(op="vt_cc", I_cc=icc)
    if v.ok:
        v.construction = [{"type": "hline", "y": icc}, {"type": "point", "x": v.value, "y": icc, "label": "Icc"}]
    return v


def first_reach(a: np.ndarray, t: np.ndarray) -> np.ndarray:
    """For every k, the first j >= k with a[j] >= t[k] (a.size when there is none): a binary
    search over a sparse table of range maxima, for all k at once (O(n log n))."""
    n = a.size
    table = [a]
    while (1 << len(table)) <= n:
        prev, h = table[-1], 1 << (len(table) - 1)
        table.append(np.maximum(prev[:-h], prev[h:]))
    def range_max(lo, hi):  # max of a[lo..hi], hi >= lo
        p = np.floor(np.log2(hi - lo + 1)).astype(int)
        out = np.empty(lo.size)
        for q in np.unique(p):
            m = p == q
            out[m] = np.maximum(table[q][lo[m]], table[q][hi[m] - (1 << q) + 1])
        return out
    k = np.arange(n)
    lo, hi = k.copy(), np.full(n, n)
    while True:
        act = lo < hi
        if not act.any():
            return lo
        kk, l, h = k[act], lo[act], hi[act]
        mid = (l + h) // 2
        hit = range_max(kk, np.minimum(mid, n - 1)) >= t[act]
        hi[act] = np.where(hit, mid, h)
        lo[act] = np.where(hit, l, mid + 1)


def subthreshold_slope(vg, i, decades: float = 1.0, min_points: int = 4, i_max: float | None = None) -> Value:
    """SS in mV/dec: the steepest straight-line fit of log10|Id| against Vg over a window that
    spans at least `decades` of current and at least `min_points` points, between the noise floor
    and i_max (below Vt). The window follows the current, not the sweep step: with fine steps it
    holds more points (less noise), with coarse steps it still covers a decade (no flattening)."""
    vg, i = clean(vg, i)
    i = np.abs(i)
    min_points = max(int(min_points), 3)
    if vg.size < min_points + 2:
        return missing("too few points", op="ss")
    if np.any(np.diff(vg) <= 0):
        o = np.argsort(vg, kind="stable")
        vg, i = vg[o], i[o]
    floor = float(np.median(np.sort(i)[:3]))
    lo = max(floor * 30, 1e-13)
    hi = i_max if i_max is not None else float(i.max()) / 30
    li = np.log10(np.maximum(i, 1e-30))
    n = vg.size
    # each window [k, j]: j is the first point at or after k where the current has risen
    # `decades` above i[k], and the window is at least min_points long
    k = np.arange(n)
    j = np.maximum(first_reach(li, li + decades - 1e-12), k + min_points - 1)
    keep = j < n
    k, j = k[keep], j[keep]
    if not k.size:
        return missing(f"the current never rises {decades:g} decade(s) within the sweep", op="ss")
    # least-squares slope over [k, j] for every window at once, from prefix sums
    c = lambda a: np.concatenate([[0.0], np.cumsum(a)])
    S1, Sx, Sy, Sxx, Sxy = c(np.ones(n)), c(vg), c(li), c(vg * vg), c(vg * li)
    m = S1[j + 1] - S1[k]
    sx, sy = Sx[j + 1] - Sx[k], Sy[j + 1] - Sy[k]
    sxx, sxy = Sxx[j + 1] - Sxx[k], Sxy[j + 1] - Sxy[k]
    with np.errstate(divide="ignore", invalid="ignore"):
        slope = (m * sxy - sx * sy) / (m * sxx - sx * sx)
    # every point of the window between the noise floor and i_max
    below, above = c(i <= lo), c(i >= hi)
    ok = (below[j + 1] - below[k] == 0) & (above[j + 1] - above[k] == 0) & np.isfinite(slope) & (slope > 0)
    if not ok.any():
        return missing("no subthreshold region above the noise floor", op="ss")
    b = int(np.argmax(np.where(ok, slope, -np.inf)))
    best, k0, j0 = float(slope[b]), int(k[b]), int(j[b])
    return Value(1000.0 / best, method={"op": "ss", "decades": decades, "points": j0 - k0 + 1,
                                         "Vg_from": float(vg[k0]), "Vg_to": float(vg[j0]), "floor": floor},
                 construction=[{"type": "segment", "x": [float(vg[k0]), float(vg[j0])],
                                "y": [float(i[k0]), float(i[j0])], "label": "SS window"}])


def ion(vg, i, vdd: float) -> Value:
    v = value_at(vg, np.abs(np.asarray(i, float)), vdd)
    v.method.update(op="ion", Vdd=vdd)
    if v.ok:
        v.construction = [{"type": "point", "x": vdd, "y": v.value, "label": "Ion"}]
    return v


def ioff(vg, i, vg_off: float = 0.0) -> Value:
    """Off-state current: |Id| at Vg = vg_off (0 V) on the saturation curve."""
    v = value_at(vg, np.abs(np.asarray(i, float)), vg_off)
    v.method.update(op="ioff", Vg=vg_off)
    if v.ok:
        v.construction = [{"type": "point", "x": vg_off, "y": v.value, "label": "Ioff"}]
    return v


def cmax(v, c) -> Value:
    """The largest |C| of a C(V) curve (the oxide capacitance on the accumulation plateau)."""
    v, c = np.asarray(v, float), np.abs(np.asarray(c, float))
    ok = np.isfinite(v) & np.isfinite(c)
    if ok.sum() < 3:
        return missing("fewer than 3 points", op="cmax")
    i = int(np.argmax(np.where(ok, c, -np.inf)))
    return Value(float(c[i]), kind="measured", method={"op": "cmax", "V": float(v[i])},
                 construction=[{"type": "point", "x": float(v[i]), "y": float(c[i]), "label": "Cmax"}])


def resistance(i, v) -> Value:
    """R = dV/dI by a straight-line fit of V against I."""
    i, v = np.asarray(i, float), np.asarray(v, float)
    ok = np.isfinite(i) & np.isfinite(v)
    if ok.sum() < 2 or np.ptp(i[ok]) == 0:
        return missing("needs two currents", op="resistance")
    slope, icpt = np.polyfit(i[ok], v[ok], 1)
    return Value(float(slope), kind="fitted", method={"op": "resistance", "offset_V": float(icpt)},
                 construction=[{"type": "segment", "x": [float(i[ok].min()), float(i[ok].max())],
                                "y": [float(slope * i[ok].min() + icpt), float(slope * i[ok].max() + icpt)], "label": "fit"}])


# ---------------------------------------------------------------- events / breakdown

def _jumps(a: np.ndarray, r: float, pers: int, up: bool) -> tuple[np.ndarray, np.ndarray]:
    """Indices k where |y| jumps by `r` (up) or falls by `r` (down) from point k-1 and holds for
    `pers` points (fewer at the end of the record), with the ratio a[k]/a[k-1] there."""
    n = a.size
    if n < 2:
        return np.zeros(0, int), np.zeros(0)
    with np.errstate(divide="ignore", invalid="ignore"):
        ratio = a[1:] / np.maximum(a[:-1], 1e-300)
    pad = np.concatenate([a, np.full(max(pers - 1, 0), np.inf if up else -np.inf)])
    win = np.lib.stride_tricks.sliding_window_view(pad, max(pers, 1))[1:n]
    held = win.min(axis=1) >= a[:-1] * r if up else win.max(axis=1) <= a[:-1] / r
    cand = np.nonzero((ratio >= r if up else ratio <= 1 / r) & held)[0] + 1
    return cand, ratio[cand - 1]


RISE = ("max", "compliance", "hbd_level", "jump_up", "noise", "slope")


def event_status(x, a, k: int | None, criterion: str | None, criteria: list[dict], direction: str = "up") -> dict:
    """What happened to the device: "initial" (already broken at the first point), "censored"
    (no event before the end of the record: censored at its last x), "jump" (current rise),
    "drop" (current fall, e.g. the device fused open), or "jump then drop" (broke, then fused).
    Also the x of the fuse after a breakdown."""
    if k is None:
        return {"status": "censored", "censored_at": float(x[-1]) if x.size else None}
    if k == 0:
        return {"status": "initial"}
    if direction == "down":
        return {"status": "drop"}
    if criterion in ("jump_down", "min"):
        return {"status": "drop"}
    # a fuse after the breakdown: |I| falls by the jump_down criterion's ratio (10 by default)
    jd = next((c for c in criteria if c["kind"] == "jump_down"), {"ratio": 10.0, "persistence": 2})
    cand, _ = _jumps(a, jd.get("ratio", 10.0), int(jd.get("persistence", 2)), False)
    cand = cand[cand > k]
    if cand.size:
        return {"status": "jump then drop", "fuse_x": float(x[cand[0]]), "fuse_index": int(cand[0])}
    return {"status": "jump"}


def detect_event(x, y, criteria: list[dict], which: str = "first", direction: str = "up",
                 timing: str = "event") -> dict:
    """Generic multi-criteria event detection on any signal (REQ-EXT-020..026).

    criteria items: {"kind": "max"|"min"|"jump_up"|"jump_down"|"noise"|"compliance"|"slope", ...}
    direction: "up" (current rising: CVS, ramps; resistance rising: EM) or "down" (voltage falling: CCS)
    timing: "event" (default), "onset" (previous point) or "interp" (between the bracketing points)
    Returns {event: bool, index, x, criterion, value, censored, x_end}.
    """
    x, y = clean(x, y)
    n = x.size
    if n < 3:
        return {"event": False, "censored": True, "x": float(x[-1]) if n else None, "reason": "too few points",
                "status": "censored", "per_criterion": []}
    a = np.abs(y)
    # every candidate index of every criterion; `which` is applied once, at the end
    found: list[tuple[np.ndarray, np.ndarray, str]] = []  # (indices, values, kind)
    for c in criteria:
        kind = c["kind"]
        if kind in ("max", "compliance", "hbd_level"):
            lvl = c["level"] * (0.99 if kind == "compliance" else 1.0)
            idx = np.nonzero(a >= lvl)[0]
            found.append((idx, a[idx], kind))
        elif kind == "min":
            idx = np.nonzero(a <= c["level"])[0]
            found.append((idx, a[idx], kind))
        elif kind in ("jump_up", "jump_down"):
            cand, rat = _jumps(a, c.get("ratio", 5.0), int(c.get("persistence", 2)), kind == "jump_up")
            found.append((cand, rat, kind))
        elif kind == "noise":
            # JESD263-style sliding variance: the spread of the last w steps of log|I| ending at
            # point k, against a robust spread (1.4826 x MAD) of the up to 2w steps just before
            # them. A trailing baseline follows the record: a noisy start does not hide later
            # noise, and one spike in the baseline does not inflate it.
            w = int(c.get("window", 5))
            q = float(c.get("ratio", 4.0))
            la = np.log10(np.maximum(a, 1e-300))
            dl = np.diff(la)
            if dl.size >= 2 * w:
                # sd[j]: the w steps j .. j+w-1, which end at point k = j + w
                sd = np.lib.stride_tricks.sliding_window_view(dl, w).std(axis=1)
                # base_win[j]: the 2w steps j-2w .. j-1 before them (NaN before the record starts)
                pad = np.concatenate([np.full(2 * w, np.nan), dl])
                base_win = np.lib.stride_tricks.sliding_window_view(pad, 2 * w)[: sd.size]
                # only windows with at least w measured steps before them (no all-NaN rows,
                # so no warning: catch_warnings is not thread-safe under the server's pool)
                enough = np.isfinite(base_win).sum(axis=1) >= w
                mad = np.full(sd.size, np.inf)
                bw = base_win[enough]
                if bw.size:
                    med = np.nanmedian(bw, axis=1)
                    mad[enough] = 1.4826 * np.nanmedian(np.abs(bw - med[:, None]), axis=1)
                base = mad + 1e-6
                ks = np.nonzero(enough & (sd > q * base) & (sd > 0.05))[0]
                found.append((ks + w, sd[ks] / base[ks], kind))
        elif kind == "slope":
            with np.errstate(divide="ignore", invalid="ignore"):
                d = np.diff(np.log10(np.maximum(a, 1e-300))) / np.maximum(np.diff(np.log10(np.maximum(np.abs(x), 1e-300))), 1e-12)
            idx = np.nonzero(np.abs(d) > c.get("min_slope", 10.0))[0]
            found.append((idx + 1, d[idx], kind))
        else:
            raise ValueError(f"unknown criterion {kind!r}")
    if direction == "down":
        found = [f for f in found if f[2] not in ("max", "compliance", "hbd_level", "jump_up")]
    # each criterion's own event (first or last), for the detector trace
    per = []
    for idx, vals, kind in found:
        if idx.size:
            j = -1 if which == "last" else 0
            per.append({"criterion": kind, "index": int(idx[j]), "x": float(x[idx[j]]), "y": float(a[idx[j]]),
                        "value": float(vals[j])})
    hits = [(p["index"], p["criterion"], p["value"]) for p in per]
    if not hits:
        return {"event": False, "censored": True, "x": float(x[-1]), "index": None, "criterion": None, "per_criterion": [],
                **event_status(x, a, None, None, criteria, direction)}
    prio = {c["kind"]: i for i, c in enumerate(criteria)}
    hits.sort(key=lambda h: (h[0], prio.get(h[1], 99)))
    k, crit, val = hits[-1] if which == "last" else hits[0]
    fired = sorted({h[1] for h in hits if h[0] == k})
    xe = float(x[k])
    timing_method = "event point"
    if timing == "onset" and k > 0:
        xe = float(x[k - 1])
        timing_method = "onset (previous point)"
    elif timing == "interp" and k > 0:
        xm, ym = scale_modes(x, a)
        level = next((c.get("level") for c in criteria if c["kind"] == crit), None)
        if crit in ("max", "compliance", "hbd_level", "min") and level is not None:
            # a level criterion: where the signal crosses the level between the bracketing points
            lvl = level * (0.99 if crit == "compliance" else 1.0)
            xe, pxm, pym = crossing(lvl, x[k - 1], x[k], a[k - 1], a[k], xm, ym)
            timing_method = f"crossing of the level ({pxm} x, {pym} y)"
        else:
            # a jump, noise or slope event has no level: the middle of the interval, in the sweep's scale
            pxm = pair_mode(xm, x[k - 1], x[k])
            xe = float(math.sqrt(x[k - 1] * x[k])) if pxm == "log" else float((x[k - 1] + x[k]) / 2)
            timing_method = f"middle of the interval ({pxm} x)"
    return {"event": True, "censored": False, "x": xe, "index": k, "criterion": crit, "criteria_fired": fired,
            "value": val, "timing": timing, "timing_method": timing_method,
            "x_bracket": [float(x[k - 1]) if k else None, float(x[k])], "per_criterion": per,
            **event_status(x, a, k, crit, criteria, direction)}


# ---------------------------------------------------------------- recipes as data

RECIPES = {
    "Vt_maxgm": {"label": "Vt at max gm (linear extrapolation)", "unit": "V", "op": "vt_max_gm",
                 "needs": {"meas": "Id(Vg)", "secondary": "lin"}, "params": {"smooth": 0}},
    "Vt_cc": {"label": "Vt at constant current (100 nA·W/L)", "unit": "V", "op": "vt_cc",
              "needs": {"meas": "Id(Vg)", "secondary": "lin"}, "params": {"i_ref": 1e-7}},
    "SS": {"label": "Subthreshold slope (steepest fit over one decade of current)", "unit": "mV/dec", "op": "ss",
           "needs": {"meas": "Id(Vg)", "secondary": "lin"}, "params": {"decades": 1.0, "min_points": 4}},
    "Ion": {"label": "Ion at Vg = Vdd", "unit": "A", "op": "ion", "needs": {"meas": "Id(Vg)", "secondary": "sat"}},
    "Ioff": {"label": "Ioff at Vg = 0, Vd = Vdd", "unit": "A", "op": "ioff", "needs": {"meas": "Id(Vg)", "secondary": "sat"},
             "params": {"vg_off": 0.0}},
    "Cmax": {"label": "Maximum capacitance (accumulation or inversion plateau), lowest frequency", "unit": "F", "op": "cmax",
             "needs": {"meas": "C(V)", "secondary": "lin"}},
    "R": {"label": "Resistance (slope of V against I)", "unit": "Ω", "op": "resistance", "needs": {"meas": "R"}},
    "VBD": {"label": "Ramp breakdown voltage", "unit": "V", "op": "breakdown", "needs": {"meas": "I(V) ramp"},
            "params": {"criteria": [{"kind": "jump_up", "ratio": 10, "persistence": 2},
                                    {"kind": "compliance", "level": 1e-3}]}},
    # configurable extractions: the measurement and sub-curve are parameters too
    "Interp": {"label": "Value at / x at (interpolation, optional extrapolation)", "unit": "", "op": "interp",
               "needs": {"meas": "Id(Vg)", "secondary": "lin"},
               "params": {"meas": "Id(Vg)", "secondary": "lin", "mode": "value_at", "target": 1.0, "abs": 1,
                          "xmode": "auto", "ymode": "auto", "which": "first", "near": 0.0,
                          "extrapolate": 0, "limit": 0.25, "name": ""},
               "choices": {"secondary": ["lin", "sat", "all"], "mode": ["value_at", "x_at"],
                           "xmode": ["auto", "lin", "log"], "ymode": ["auto", "lin", "log"],
                           "which": ["first", "last", "nearest"]}},
    "Event": {"label": "Event / breakdown (combinable criteria)", "unit": "", "op": "event",
              "needs": {"meas": "I(V) ramp"},
              "params": {"meas": "I(V) ramp", "secondary": "all",
                         "criteria": [{"kind": "jump_up", "ratio": 10, "persistence": 2},
                                      {"kind": "compliance", "level": 1e-3}],
                         "which": "first", "direction": "up", "timing": "event", "output": "x", "censored": "end",
                         "name": ""},
              "choices": {"secondary": ["lin", "sat", "all"], "which": ["first", "last"], "direction": ["up", "down"],
                          "censored": ["end", "missing"],
                          "timing": ["event", "onset", "interp"], "output": ["x", "y"]}},
}

# the criteria an Event extraction combines, with their numeric settings and defaults
CRITERIA = {
    "jump_up": {"ratio": 10.0, "persistence": 2}, "jump_down": {"ratio": 10.0, "persistence": 2},
    "compliance": {"level": 1e-3}, "hbd_level": {"level": 1e-4}, "max": {"level": 1e-6}, "min": {"level": 1e-12},
    "slope": {"min_slope": 10.0}, "noise": {"window": 5, "ratio": 4.0},
}

RECIPES["Event"]["criteria_kinds"] = CRITERIA


def _f(p, k, d):
    try:
        v = float(p.get(k, d))
        return v if math.isfinite(v) else d
    except (TypeError, ValueError):
        return d


def run_recipe(name: str, curve: dict, params: dict | None = None) -> Value:
    """Run one recipe on one (sub-)curve. curve = {attrs, arrays: {name: ndarray}, x, y}."""
    r = RECIPES[name]
    p = dict(r.get("params", {}))
    p.update(params or {})
    attrs = curve["attrs"]
    x = curve["arrays"][curve["x"]]
    y = curve["arrays"][curve["y"]]
    op = r["op"]
    try:
        if op == "vt_max_gm":
            return vt_max_gm(x, y, float(attrs.get("Vd", 0.0)), smooth=int(p.get("smooth", 0)))
        if op == "vt_cc":
            return vt_constant_current(x, y, float(attrs.get("W", 1)), float(attrs.get("L", 1)), p["i_ref"])
        if op == "ss":
            icc = p.get("i_ref", 1e-7) * float(attrs.get("W", 1)) / float(attrs.get("L", 1))
            return subthreshold_slope(x, y, float(p.get("decades", 1.0)), int(p.get("min_points", 4)), i_max=icc)
        if op == "ion":
            return ion(x, y, float(p.get("vdd", attrs.get("Vd", 1.1))))
        if op == "ioff":
            return ioff(x, y, float(p.get("vg_off", 0.0)))
        if op == "cmax":
            return cmax(x, y)
        if op == "resistance":
            return resistance(x, y)
        if op == "interp":
            return run_interp(curve, x, y, p)
        if op == "event":
            return run_event(curve, x, y, p)
        if op == "breakdown":
            ev = detect_event(x, y, p["criteria"])
            if not ev["event"]:
                return missing("no event (censored at end of sweep)", op="breakdown")
            return Value(ev["x"], kind="measured", method={"op": "breakdown", "criterion": ev["criterion"]},
                         construction=[{"type": "point", "x": ev["x"], "y": float(abs(np.asarray(y)[ev["index"]])), "label": ev["criterion"]}])
    except Exception as e:  # a failure on one curve never fails the run
        return missing(f"error: {e}", op=op)
    return missing(f"unknown op {op}")


def _unit(curve, which):
    return (curve.get("units") or {}).get(curve["x"] if which == "x" else curve["y"], "")


def run_interp(curve, x, y, p) -> Value:
    """Interp: y at x = target (value_at) or x where y = target (x_at)."""
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    if int(_f(p, "abs", 1)):
        y = np.abs(y)
    xmode, ymode = str(p.get("xmode", "auto")), str(p.get("ymode", "auto"))
    ext, lim = int(_f(p, "extrapolate", 0)), _f(p, "limit", 0.25)
    t = _f(p, "target", float("nan"))
    if not math.isfinite(t):
        return missing("no target", op="interp")
    if p.get("mode", "value_at") == "x_at":
        which = str(p.get("which", "first"))
        v = x_at(x, y, t, which, _f(p, "near", 0.0) if which == "nearest" else None, xmode, ymode, ext, lim)
        v.method["unit"] = _unit(curve, "x")
        if v.ok:
            v.construction = [{"type": "hline", "y": t, "label": f"y = {t:g}"}, *v.construction,
                              {"type": "point", "x": v.value, "y": t, "label": v.kind}]
            v.construction.append({"type": "vline", "x": v.value})
    else:
        v = value_at(x, y, t, xmode, ymode, ext, lim)
        v.method["unit"] = _unit(curve, "y")
        if v.ok:
            v.construction = [*v.construction, {"type": "point", "x": t, "y": v.value, "label": v.kind},
                              {"type": "vline", "x": t}]
    return v


def run_event(curve, x, y, p) -> Value:
    """Event: the first (last) point where any of the criteria fires; its x, or |y| there."""
    crit = p.get("criteria") or []
    if not isinstance(crit, list) or not crit:
        return missing("no criterion", op="event")
    for c in crit:
        if not isinstance(c, dict) or c.get("kind") not in CRITERIA:
            return missing(f"unknown criterion {c.get('kind') if isinstance(c, dict) else c!r}", op="event")
    ev = detect_event(x, y, crit, str(p.get("which", "first")), str(p.get("direction", "up")), str(p.get("timing", "event")))
    trace = [{"type": "point", "x": h["x"], "y": h["y"], "label": f"{h['criterion']} ({h['value']:.3g})"}
             for h in ev.get("per_criterion", [])]
    trace += [{"type": "hline", "y": c["level"] * (0.99 if c["kind"] == "compliance" else 1.0), "label": c["kind"]}
              for c in crit if "level" in c]
    method = {"op": "event", "criteria": crit, "which": p.get("which", "first"), "direction": p.get("direction", "up")}
    method["status"] = ev.get("status")
    if not ev["event"]:
        # not broken before the end of the record: censored at its last x (a lower bound), unless
        # the window asks for censored devices to be left out
        if p.get("censored", "end") != "end" or ev.get("x") is None or p.get("output", "x") == "y":
            v = missing("no event (censored at the end of the record)", **method)
            v.construction = trace
            return v
        method["unit"] = _unit(curve, "x")
        trace.append({"type": "vline", "x": ev["x"]})
        return Value(ev["x"], kind="censored", method=method, construction=trace)
    method.update(criterion=ev["criterion"], criteria_fired=ev["criteria_fired"], timing=ev["timing_method"],
                  x_bracket=ev["x_bracket"])
    if ev.get("fuse_x") is not None:
        method["fuse_x"] = ev["fuse_x"]
    a = np.abs(clean(x, y)[1])
    yv = float(a[ev["index"]])
    out = p.get("output", "x")
    method["unit"] = _unit(curve, "y" if out == "y" else "x")
    trace.append({"type": "vline", "x": ev["x"]})
    trace.append({"type": "point", "x": ev["x"], "y": yv, "label": f"event: {', '.join(ev['criteria_fired'])}"})
    kind = "initial" if ev.get("status") == "initial" else "measured" if ev["timing"] == "event" else "interpolated"
    return Value(yv if out == "y" else ev["x"], kind=kind,
                 method=method, construction=trace)


def run_any(recipe, curve: dict, params: dict | None = None) -> Value:
    """A built-in recipe by name, or a user-defined recipe (a dict, see recipes.py)."""
    if isinstance(recipe, str):
        return run_recipe(recipe, curve, params)
    from . import recipes
    return recipes.run(recipe, curve, params)


def needs_of(recipe, params: dict | None = None) -> dict:
    """What a recipe runs on; Interp and Event take the measurement and sub-curve as parameters."""
    r = RECIPES[recipe] if isinstance(recipe, str) else recipe
    need = dict(r["needs"])
    defaults = r.get("params", {}) if isinstance(recipe, str) else {}
    if "meas" in defaults:
        p = {**defaults, **(params or {})}
        need["meas"] = str(p.get("meas") or need["meas"])
        sec = p.get("secondary")
        need["secondary"] = sec if sec in ("lin", "sat") else None
    return need


def recipe_curves(recipe, metas: list[dict], params: dict | None = None) -> list[str]:
    """The curves a recipe runs on, as the extraction window picks them: the recipe's
    measurement, and per device and file the lowest (lin) or highest (sat) secondary value (a
    device measured in two files, before and after a stress, keeps one curve in each)."""
    need = needs_of(recipe, params)
    ms = [m for m in metas if m["attrs"].get("meas") == need["meas"]]
    sec = need.get("secondary")
    if not sec:
        return [m["id"] for m in ms]
    by: dict[tuple, list] = {}
    for m in ms:
        a = m["attrs"]
        k = (a.get("lot"), a.get("wafer"), a.get("die"), a.get("device"), a.get("release"), a.get("source_file"))
        try:
            v = float(a.get(a.get("secondary") or "", 0) or 0)
        except (TypeError, ValueError):
            v = 0.0
        by.setdefault(k, []).append((v, m["id"]))
    return [(min if sec == "lin" else max)(l)[1] for l in by.values()]
