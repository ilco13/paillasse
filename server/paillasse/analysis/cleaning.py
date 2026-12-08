"""Cleaning rules (REQ-CLEAN-001..004): flag suspect curves as soon as data loads.
The engineer confirms (exclude) or restores each flag; a workflow replays the rules."""

from __future__ import annotations

from collections import defaultdict

import numpy as np

RULES = {
    "open": {"label": "Open contact", "params": {"max_abs": 1e-11}},
    "short": {"label": "Short", "params": {"min_at_first": 1e-6}},
    "compliance": {"label": "Compliance reached", "params": {"level": None}},
    "noise": {"label": "Noise", "params": {"rms_dec": 0.02}},
    "non_monotonic": {"label": "Non-monotonic sweep", "params": {}},
    "outlier": {"label": "Statistical outlier in its group", "params": {"z": 5.0}},
}

# smallest spread of log10|y| in a group (decades): identical or quantised values do not make
# every tiny difference a 5-sigma outlier
MIN_SPREAD_DEC = 0.01

# measurements where a jump to compliance is the expected result, not a defect
STRESS_MEAS = {"I(t)", "V(t)", "I(V) ramp", "R(t)"}


def flags_for(curve: dict) -> list[dict]:
    a = curve["attrs"]
    x = np.asarray(curve["arrays"][curve["x"]], float)
    y = np.abs(np.asarray(curve["arrays"][curve["y"]], float))
    ok = np.isfinite(x) & np.isfinite(y)  # missing points (NaN) are not defects of the sweep
    x, y = x[ok], y[ok]
    out = []
    if y.size < 3 or a.get("meas") in STRESS_MEAS:
        return out
    yname = curve["y"]
    current = yname.startswith("I") or yname in ("Id", "Ig")
    if current and np.nanmax(y) < RULES["open"]["params"]["max_abs"]:
        out.append({"rule": "open", "value": float(np.nanmax(y))})
    if current and y[0] > RULES["short"]["params"]["min_at_first"] and a.get("meas") == "Id(Vg)":
        out.append({"rule": "short", "value": float(y[0])})
    comp = a.get("compliance_A")
    if comp and np.any(y >= 0.99 * comp):
        out.append({"rule": "compliance", "value": float(comp)})
    d = np.diff(x)
    if d.size and not (np.all(d >= 0) or np.all(d <= 0)):
        out.append({"rule": "non_monotonic", "value": int(np.sum(np.sign(d[1:]) != np.sign(d[:-1])))})
    if current and np.all(y > 0) and not any(f["rule"] in ("open", "short") for f in out):
        ly = np.log10(y)
        floor = np.median(np.sort(y)[:3])
        m = y > floor * 100
        if m.sum() >= 5:
            sm = np.convolve(ly, np.ones(3) / 3, mode="same")
            r = (ly - sm)[1:-1][m[1:-1]]
            rms = float(np.sqrt(np.mean(r * r))) if r.size else 0.0
            if rms > RULES["noise"]["params"]["rms_dec"]:
                out.append({"rule": "noise", "value": rms})
    return out


def clean(curves: list[dict]) -> dict[str, list[dict]]:
    flags = {c["id"]: flags_for(c) for c in curves}
    # statistical outlier: robust z of log10|y| at the last point, per (meas, device type, W, L, secondary value)
    groups = defaultdict(list)
    for c in curves:
        if flags[c["id"]] or c["attrs"].get("meas") in STRESS_MEAS:
            continue
        a = c["attrs"]
        sec = a.get("secondary")
        key = (a.get("meas"), a.get("type"), a.get("W"), a.get("L"), sec, a.get(sec) if sec else None)
        y = np.abs(np.asarray(c["arrays"][c["y"]], float))
        y = y[np.isfinite(y)]
        if y.size and y[-1] > 0:
            groups[key].append((c["id"], float(np.log10(y[-1]))))
    zmax = RULES["outlier"]["params"]["z"]
    for items in groups.values():
        if len(items) < 8:
            continue
        v = np.array([i[1] for i in items])
        med = np.median(v)
        mad = max(np.median(np.abs(v - med)) * 1.4826, MIN_SPREAD_DEC)
        for cid, val in items:
            z = (val - med) / mad
            if abs(z) > zmax:
                flags[cid].append({"rule": "outlier", "value": float(z)})
    return {k: v for k, v in flags.items() if v}
