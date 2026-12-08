"""NVM endurance and retention (spec: Reliability analyses › NVM; JESD22-A117, JESD47 — both
under review before this part ships, so every check is provisional).

Endurance (curves with a cycles axis and one dataset per state, e.g. Vt_prog and Vt_erase):
each state vs cycles, the window (high − low state, or a ratio on a log scale for current or
resistance reads) vs cycles with its closure per decade, odd vs even cells with a Welch test,
distributions per checkpoint, fail bits against a window limit, and an array map. An endurance
limit extrapolated beyond the tested cycle count is labelled "not per JEDEC".

Retention (bake curves: Vt vs bake time at several temperatures):
    Vt = V0_cell − a·log10(1 + k(T)·t),   k(T) = k_ref·exp(−Ea/k·(1/T − 1/T_ref))
fitted globally (one V0 per cell), the time to a shift criterion and an Arrhenius plot of k(T),
the lifetime at use temperature against a target, and cycled vs fresh cells when both exist."""

from __future__ import annotations

import math

import numpy as np
from scipy import optimize, stats as sps

from . import stats

K_B = 8.617333262e-5


def _state_names(arrays: dict, xname: str) -> list[str]:
    return [k for k in arrays if k != xname]


def endurance(curves: list[dict], o: dict) -> dict | None:
    cells = []
    for c in curves:
        arr, xn = c["arrays"], c["xname"]
        states = _state_names(arr, xn)
        if len(states) < 1:
            continue
        cells.append({"id": c["id"], "cell": c["attrs"].get("cell", c["attrs"].get("device")), "parity": c["attrs"].get("parity"),
                      "cycles": np.asarray(arr[xn], float), "states": {s: np.asarray(arr[s], float) for s in states},
                      "lot": c["attrs"].get("lot")})
    if not cells:
        return None
    states = sorted({s for c in cells for s in c["states"]})
    ratio = o["read_mode"] == "current"

    def level(s, v):
        return np.log10(np.abs(v)) if ratio else v

    # the high and low states: by mean level at the first checkpoint
    first = {s: float(np.mean([level(s, c["states"][s][0]) for c in cells if s in c["states"]])) for s in states}
    hi, lo = (max(first, key=first.get), min(first, key=first.get)) if len(states) > 1 else (states[0], None)
    cyc = sorted({float(x) for c in cells for x in c["cycles"]})
    per_state = {s: [] for s in states}
    win_rows = []
    # a cell without both states has no window: it is left out (its states still count per state)
    cells_all = cells
    cells = [c for c in cells if hi in c["states"] and (lo is None or lo in c["states"])]
    if not cells:
        return None
    for c in cells:
        w = level(hi, c["states"][hi]) - level(lo, c["states"][lo]) if lo else level(hi, c["states"][hi])
        c["window"] = w
        win_rows.append(w)
    for c in cells_all:  # cells are measured at their own checkpoints: values are looked up by cycle count
        c["at"] = {float(x): i for i, x in enumerate(c["cycles"])}

    def at(c, arr, n):
        i = c["at"].get(n)
        return None if i is None or i >= len(arr) or not math.isfinite(float(arr[i])) else float(arr[i])

    checkpoints = []
    for k, n in enumerate(cyc):
        row = {"cycles": n}
        for s in states:
            vals = [v for c in cells_all if s in c["states"] for v in [at(c, c["states"][s], n)] if v is not None]
            row[s] = stats.describe(vals)
            per_state[s].append(row[s].get("mean"))
        ws = [v for c in cells for v in [at(c, c["window"], n)] if v is not None]
        row["window"] = stats.describe(ws)
        row["fail_bits"] = int(sum(1 for v in ws if v < o["window_min"]))
        checkpoints.append(row)
    # closure per decade: window = w0 − c·log10(cycles), per state too
    lc = np.log10(np.maximum(np.concatenate([c["cycles"] for c in cells]), 1))
    wall = np.concatenate([c["window"] for c in cells])
    fin = np.isfinite(lc) & np.isfinite(wall)
    lc, wall = lc[fin], wall[fin]
    slope, w0 = np.polyfit(lc, wall, 1)
    resid = wall - (w0 + slope * lc)
    se = math.sqrt(float(resid @ resid) / max(wall.size - 2, 1) / float(np.sum((lc - lc.mean()) ** 2)))
    z = sps.norm.ppf(0.5 + o["level"] / 2)
    per_state_slope = {}
    for s in states:
        ys = np.concatenate([level(s, c["states"][s]) for c in cells_all if s in c["states"]])
        xs = np.concatenate([np.log10(np.maximum(c["cycles"], 1)) for c in cells_all if s in c["states"]])
        f = np.isfinite(xs) & np.isfinite(ys)
        per_state_slope[s] = float(np.polyfit(xs[f], ys[f], 1)[0]) if np.unique(xs[f]).size > 1 else None
    # odd vs even
    parity = None
    odd = [c for c in cells if c["parity"] == "odd"]
    even = [c for c in cells if c["parity"] == "even"]
    if odd and even:
        def cslope(c):
            return float(np.polyfit(np.log10(np.maximum(c["cycles"], 1)), c["window"], 1)[0])
        fin = stats.welch([c["window"][-1] for c in odd], [c["window"][-1] for c in even])
        slo = stats.welch([cslope(c) for c in odd], [cslope(c) for c in even])
        parity = {"final_window": fin, "closure": slo, "n_odd": len(odd), "n_even": len(even),
                  "significant": bool(fin["p"] is not None and fin["p"] < 0.05)}
    # endurance limit: where the fitted mean window reaches the limit
    limit = None
    if slope < 0:
        n_lim = 10 ** ((o["window_min"] - w0) / slope)
        limit = {"cycles": float(n_lim), "extrapolated": bool(n_lim > max(cyc)),
                 "label": "not per JEDEC (extrapolated beyond the tested cycles)" if n_lim > max(cyc) else "within the tested range"}
    # distributions at a few checkpoints: first, each decade, last
    picks = sorted({0, len(cyc) - 1} | {int(np.argmin(np.abs(np.log10(np.maximum(cyc, 1)) - d))) for d in range(0, int(math.log10(max(cyc))) + 1)})
    dists = [{"cycles": cyc[k], "values": {s: sorted(v for c in cells_all if s in c["states"] for v in [at(c, c["states"][s], cyc[k])] if v is not None)
                                           for s in states}} for k in picks]
    ncol = int(math.ceil(math.sqrt(len(cells))))
    amap = [{"id": c["id"], "cell": c["cell"], "row": i // ncol, "col": i % ncol, "window": float(c["window"][-1]),
             "fail": bool(c["window"][-1] < o["window_min"])} for i, c in enumerate(sorted(cells, key=lambda c: str(c["cell"])))]
    return {"states": states, "high": hi, "low": lo, "metric": "log10 ratio" if ratio else "difference (V)", "cycles": cyc,
            "checkpoints": checkpoints, "closure_per_decade": float(-slope), "closure_ci": [float(-slope - z * se), float(-slope + z * se)],
            "state_slope_per_decade": per_state_slope, "window_at_1": float(w0), "parity": parity, "limit": limit,
            "distributions": dists, "map": amap, "window_min": o["window_min"], "n_cells": len(cells),
            "curves": [{"id": c["id"], "cell": c["cell"], "parity": c["parity"], "cycles": c["cycles"].tolist(),
                        "window": c["window"].tolist(), **{s: c["states"][s].tolist() for s in c["states"]}} for c in cells]}


def retention(curves: list[dict], o: dict) -> dict | None:
    rows = []
    for c in curves:
        a = c["attrs"]
        T = a.get("bake_T", a.get("T"))
        if T is None:
            continue
        t, v = np.asarray(c["arrays"][c["xname"]], float), np.asarray(c["arrays"][c["yname"]], float)
        ok = np.isfinite(t) & np.isfinite(v)  # a missing read-out is dropped, not the cell
        if not ok.any():
            continue
        # one physical cell (its own V0): the same cell number on another die, wafer or lot is another cell
        key = "/".join(str(a.get(k, "")) for k in ("lot", "wafer", "die", "die_x", "die_y")) + f"/{a.get('cell', a.get('device'))}/{a.get('state', '')}"
        rows.append({"id": c["id"], "cell": a.get("cell", a.get("device")), "key": key, "T": float(T), "history": a.get("history", "fresh"),
                     "state": a.get("state"), "t": t[ok], "v": v[ok]})
    if not rows:
        return None
    out = {"groups": {}}
    z = sps.norm.ppf(0.5 + o["level"] / 2)
    for hist in sorted({r["history"] for r in rows}):
        rs = [r for r in rows if r["history"] == hist]
        g = _fit_retention(rs, o, z)
        if g:
            out["groups"][hist] = g
    if not out["groups"]:
        return None
    main = out["groups"].get("fresh") or next(iter(out["groups"].values()))
    out.update({k: main[k] for k in main})
    if len(out["groups"]) > 1:
        out["cycled_vs_fresh"] = {h: {"t_use_h": g["t_use_h"], "Ea": g["Ea"]} for h, g in out["groups"].items()}
    return out


def _fit_retention(rs, o, z):
    Ts = sorted({r["T"] for r in rs})
    cells = sorted({r["key"] for r in rs})
    ci = {c: i for i, c in enumerate(cells)}
    T_ref = float(np.median(Ts)) if Ts else 25.0
    t = np.concatenate([r["t"] for r in rs])
    v = np.concatenate([r["v"] for r in rs])
    T = np.concatenate([np.full(r["t"].size, r["T"]) for r in rs])
    cidx = np.concatenate([np.full(r["t"].size, ci[r["key"]]) for r in rs])
    ix = 1 / (K_B * (T + 273.15)) - 1 / (K_B * (T_ref + 273.15))
    sign = 1.0 if np.mean(v[t == t.min()]) >= np.mean(v[t == t.max()]) else -1.0  # charge loss lowers Vt; gain raises it
    fit_ea = len(Ts) > 1

    def model(th):
        a, lk, ea = th[0], th[1], (th[2] if fit_ea else 0.0)
        v0 = th[(3 if fit_ea else 2):]
        k = np.exp(lk - ea * ix)
        return v0[cidx] - sign * a * np.log10(1 + k * t)

    v0a = np.full(len(cells), -np.inf if sign > 0 else np.inf)
    (np.maximum if sign > 0 else np.minimum).at(v0a, cidx, v)  # per cell, in one pass
    v0 = v0a.tolist()
    best = None
    for lk0 in (-8, -4, 0, 2):
        x0 = np.array([0.3, lk0] + ([1.0] if fit_ea else []) + v0)
        try:
            r = optimize.least_squares(lambda th: model(th) - v, x0, method="trf")
        except Exception:  # noqa: BLE001
            continue
        if best is None or r.cost < best.cost:
            best = r
    if best is None:
        return None
    th = best.x
    n = v.size
    s2 = 2 * best.cost / max(n - th.size, 1)
    cov = np.linalg.pinv(best.jac.T @ best.jac) * s2
    se = np.sqrt(np.maximum(np.diag(cov), 0))
    a, lk = float(th[0]), float(th[1])
    ea = float(th[2]) if fit_ea else float(o.get("Ea") or 0.0)
    dvc = float(o["shift_max"])

    def ln_tc(T_c, th_=th):
        a_, lk_ = th_[0], th_[1]
        e_ = th_[2] if fit_ea else ea
        x = 1 / (K_B * (T_c + 273.15)) - 1 / (K_B * (T_ref + 273.15))
        if a_ <= 0 or dvc / a_ > 300:
            return math.inf  # no shift, or the criterion is hundreds of decades away
        return math.log(10 ** (dvc / a_) - 1) - (lk_ - e_ * x)

    def ci_tc(T_c):
        val = ln_tc(T_c)
        g = np.zeros(th.size)
        for i in range(3 if fit_ea else 2):
            e = np.zeros(th.size)
            e[i] = 1e-6
            g[i] = (ln_tc(T_c, th + e) - ln_tc(T_c, th - e)) / 2e-6
        if not math.isfinite(val):
            return math.inf, [math.inf, math.inf]
        g = np.where(np.isfinite(g), g, 0.0)
        sd = math.sqrt(max(float(g @ cov @ g), 0))
        return min(math.exp(min(val, 700)), math.inf), [math.exp(min(val - z * sd, 700)), math.exp(min(val + z * sd, 700))]

    # per-temperature k for the Arrhenius plot (a and V0 fixed at the global fit)
    arr = []
    for Tt in Ts:
        m = T == Tt

        def r1(lkT, m=m):
            return th[(3 if fit_ea else 2):][cidx[m]] - sign * a * np.log10(1 + np.exp(lkT[0]) * t[m]) - v[m]
        rr = optimize.least_squares(r1, [lk - (ea * (1 / (K_B * (Tt + 273.15)) - 1 / (K_B * (T_ref + 273.15))) if fit_ea else 0)])
        tc, _ = ci_tc(Tt)
        arr.append({"T": Tt, "inv_kT": 1 / (K_B * (Tt + 273.15)), "ln_k": float(rr.x[0]),
                    "t_crit_h": float((10 ** (dvc / a) - 1) / math.exp(rr.x[0])) if 0 < a and dvc / a < 300 else math.inf, "t_crit_model_h": tc})
    tu, tu_ci = ci_tc(float(o["use_T"]))
    target_h = float(o["target_years"]) * 8766
    res = {"a_V_per_decade": a, "a_ci": [a - z * se[0], a + z * se[0]], "ln_k_ref": lk, "T_ref": T_ref, "temperatures": Ts,
           "Ea": {"value": ea, "ci": [ea - z * se[2], ea + z * se[2]] if fit_ea else None, "fitted": fit_ea},
           "shift_max": dvc, "use_T": float(o["use_T"]), "t_use_h": tu, "t_use_ci_h": tu_ci,
           "target_h": target_h, "meets_target": bool(tu_ci[0] >= target_h), "arrhenius": arr, "n_cells": len(cells),
           "sigma_V": math.sqrt(s2), "direction": "charge loss" if sign > 0 else "charge gain",
           "curves": [{"id": r["id"], "cell": r["cell"], "T": r["T"], "t": r["t"].tolist(),
                       "shift": (sign * (th[(3 if fit_ea else 2):][ci[r["key"]]] - r["v"])).tolist()} for r in rs]}
    tt = np.logspace(math.log10(max(t[t > 0].min() / 3, 1e-3)), math.log10(max(target_h, t.max()) * 3), 50)
    res["fit_lines"] = [{"T": Tt, "t": tt.tolist(),
                         "shift": (a * np.log10(1 + math.exp(lk - (ea if fit_ea else ea) * (1 / (K_B * (Tt + 273.15)) - 1 / (K_B * (T_ref + 273.15)))) * tt)).tolist()}
                        for Tt in Ts + [float(o["use_T"])]]
    return res


def analyse(curves: list[dict], jedec: dict, options: dict) -> dict:
    o = {"read_mode": "voltage", "window_min": 3.0, "shift_max": 0.5, "use_T": 85.0,
         "target_years": jedec["retention_target_years"]["value"], "level": jedec["confidence_level"]["value"], "Ea": None}
    o.update({k: v for k, v in options.items() if v is not None})
    end_c = [c for c in curves if c["xname"].lower().startswith("cycle")]
    ret_c = [c for c in curves if "bake" in c["xname"].lower() or c["attrs"].get("bake_T") is not None]
    end = endurance(end_c, o) if end_c else None
    ret = retention(ret_c, o) if ret_c else None
    if not end and not ret:
        return {"error": "no NVM curves (cycles or bake time axis) in the selection"}
    res = {"endurance": end, "retention": ret, "options": o, "level": o["level"], "warnings": []}
    if ret and "cycled_vs_fresh" not in ret:
        res["warnings"].append("Only one history (" + ", ".join(ret["groups"]) + "): cycled vs fresh cannot be compared.")
    res["checks"] = checks(res, jedec)
    return res


def _chk(status, text, item, key):
    return {"status": status, "text": text, "clause": item.get("clause", ""), "key": key, "provisional": True}


def checks(res: dict, j: dict) -> list[dict]:
    out = [_chk("info", "JESD22-A117 and JESD47 are reviewed before this part ships: every check below is provisional", j["review"], "review")]
    e, r = res["endurance"], res["retention"]
    if e:
        need = j["min_cells"]["value"]
        out.append(_chk("ok" if e["n_cells"] >= need else "warning", f"Endurance cells: {e['n_cells']} (minimum {need})", j["min_cells"], "min_cells"))
        if e["limit"]:
            out.append(_chk("warning" if e["limit"]["extrapolated"] else "ok",
                            f"Endurance limit (window {e['window_min']:g}): {e['limit']['cycles']:.3g} cycles — {e['limit']['label']}",
                            j["endurance_extrapolation"], "endurance_extrapolation"))
        fb = e["checkpoints"][-1]["fail_bits"]
        out.append(_chk("ok" if fb == 0 else "warning", f"Fail bits at {e['cycles'][-1]:.3g} cycles: {fb}", j["min_cells"], "fail_bits"))
        if e["parity"]:
            p = e["parity"]["final_window"]["p"]
            out.append(_chk("warning" if e["parity"]["significant"] else "ok",
                            f"Odd vs even cells: final window differs by {e['parity']['final_window']['diff']:.3g} (Welch p = {p:.3g})",
                            j["min_cells"], "parity"))
    if r:
        need = j["min_bake_temperatures"]["value"]
        nt = len(r["temperatures"])
        out.append(_chk("ok" if nt >= need else "warning", f"Bake temperatures: {nt} (minimum {need})", j["min_bake_temperatures"], "min_bake_temperatures"))
        yrs = r["t_use_h"] / 8766
        out.append(_chk("ok" if r["meets_target"] else "warning",
                        f"Retention at {r['use_T']:g} °C: {yrs:.3g} years to a {r['shift_max']:g} V shift (lower bound {r['t_use_ci_h'][0] / 8766:.3g} y; target {r['target_h'] / 8766:g} y)",
                        j["retention_target_years"], "retention_target_years"))
    out.append(_chk("info", f"Confidence level {res['level']:.0%} two-sided", j["confidence_level"], "confidence_level"))
    return out
