"""EM failure-time analysis (spec: Reliability analyses › EM; JESD63, JESD61A.01, JESD202, JESD37A, JEP122H).

Failure: the resistance rises by the criterion (ΔR/R0, default 10 %) or the line opens (R/R0 above
the open ratio). Survivors are right-censored at the end of the test. Every detection can be
overridden by hand.

Model: lognormal with a common σ and Black's law,
    ln t50 = a_lot − n·ln(j − jcrit) + Ea/(k·T)
with n and Ea each fitted or fixed, per-lot offsets on ln t, and a lifetime at use j and T for a
number of lines and a ppm target. JEP122H material ranges are used as guidance for n and Ea."""

from __future__ import annotations

import math

import numpy as np
from scipy import stats as sps

from . import stats
from .interp import crossing, scale_modes

K_B = 8.617333262e-5


def detect(t: np.ndarray, r: np.ndarray, crit_pct: float, open_ratio: float, r0: float | None = None) -> dict:
    """First time ΔR/R0 reaches the criterion, or an open. Between two readouts the time is
    interpolated with the common rule (log t for log-spaced readouts, see interp.crossing).
    R0 is the pre-stress resistance when given (attribute R0), else the median of the first readouts.
    A line already failed at its first readout is a failure there, never a survivor."""
    t, r = np.asarray(t, float), np.asarray(r, float)
    ok = np.isfinite(t) & np.isfinite(r)  # a missing readout is skipped: it is neither a failure nor R0
    t, r = t[ok], r[ok]
    if r.size == 0:
        return {"t": 0.0, "failed": False, "R0": float(r0) if r0 else math.nan, "mode": "no readout", "dR_end_pct": math.nan}
    n0 = max(1, min(3, r.size))
    if r0 is None or not r0 > 0:
        r0 = float(np.median(r[:n0]))
    rel = (r - r0) / r0 * 100
    bad = (rel >= crit_pct) | (r >= open_ratio * r0)
    over = np.nonzero(bad)[0]
    if over.size and over[0] == 0 and r.size > 1 and not bad[1]:
        over = over[1:]  # a single high first readout that the next one does not confirm: a glitch
    if over.size == 0:
        return {"t": float(t[-1]), "failed": False, "R0": r0, "mode": "survivor", "dR_end_pct": float(rel[-1])}
    i = int(over[0])
    if i == 0:
        return {"t": float(t[0]), "failed": True, "R0": r0, "mode": "failed before first readout",
                "dR_end_pct": float(rel[-1])}
    xm, _ = scale_modes(t, r)
    jump = rel[i] > 3 * crit_pct or r[i] >= open_ratio * r0
    if not jump:
        tf, _, _ = crossing(crit_pct, t[i - 1], t[i], rel[i - 1], rel[i], xm, "lin")
        tf = min(max(tf, float(t[i - 1])), float(t[i]))
        return {"t": tf, "failed": True, "R0": r0, "mode": "criterion", "dR_end_pct": float(rel[-1])}
    # the line jumped (void or open) between two samples: extrapolate the drift trend before the jump
    # to the criterion (power law in t), kept inside the interval where the failure happened
    mode = "open" if r[i] >= open_ratio * r0 else "criterion"
    pre = np.nonzero((rel[:i] > crit_pct / 10) & (t[:i] > 0))[0]
    tf = float(t[i])
    if pre.size >= 2:
        k, c0 = np.polyfit(np.log(t[pre]), np.log(rel[pre]), 1)
        if k > 0:
            tf = float(np.exp((math.log(crit_pct) - c0) / k))
    elif pre.size == 1 and t[pre[0]] > 0:
        tf = float(t[pre[0]] * (crit_pct / rel[pre[0]]) ** 0.5)
    tf = min(max(tf, float(t[i - 1])), float(t[i]))
    return {"t": tf, "failed": True, "R0": r0, "mode": mode, "dR_end_pct": float(rel[-1])}


def analyse(curves: list[dict], jedec: dict, options: dict) -> dict:
    o = {"criterion_pct": jedec["criterion_dR_pct"]["value"], "open_ratio": jedec["open_ratio"]["value"],
         "per_lot": True, "fit_n": True, "n": 2.0, "fit_Ea": True, "Ea": 0.85, "jcrit": 0.0,
         "use_j": 1.0, "use_T": 105.0, "lines": 1000, "ppm": 100.0, "early": "keep", "material": None,
         "level": jedec["confidence_level"]["value"], "overrides": {}}
    o.update({k: v for k, v in options.items() if v is not None})
    level = float(o["level"])
    rows = []
    for c in curves:
        a = c["attrs"]
        ev = detect(np.asarray(c["x"], float), np.asarray(c["y"], float), float(o["criterion_pct"]), float(o["open_ratio"]),
                    float(a["R0"]) if a.get("R0") else None)
        row = {"id": c["id"], "lot": a.get("lot"), "device": a.get("device"), "j": float(a.get("j_MA_cm2", a.get("j", 0)) or 0),
               "T": float(a.get("T", 0) or 0), "material": a.get("material"), **ev, "auto": {"t": ev["t"], "failed": ev["failed"]}}
        ov = (o.get("overrides") or {}).get(c["id"])
        if ov:
            row.update(t=ov["t"], failed=ov["failed"], manual=True)
        rows.append(row)
    rows_ok = [r for r in rows if r["t"] > 0 and r["j"] > float(o["jcrit"])]
    if not rows_ok:
        return {"error": "no R(t) curves with a stress current density (attribute j_MA_cm2) and a usable time", "rows": rows}
    material = o["material"] or next((r["material"] for r in rows_ok if r["material"]), "Cu")

    js = sorted({r["j"] for r in rows_ok})
    Ts = sorted({r["T"] for r in rows_ok})
    warnings = []
    early_fail = [r for r in rows if r["failed"] and r["t"] <= 0]
    if early_fail:
        warnings.append(f"{len(early_fail)} line(s) had already failed at the first readout (t = 0): they are failures, "
                        "but with no failure time they are left out of the fit. Check them in the table.")
    fit_n = bool(o["fit_n"]) and len(js) > 1
    fit_ea = bool(o["fit_Ea"]) and len(Ts) > 1
    if o["fit_n"] and not fit_n:
        warnings.append(f"Only one current density: n is fixed at {o['n']}.")
    if o["fit_Ea"] and not fit_ea:
        warnings.append(f"Only one temperature: Ea is fixed at {o['Ea']} eV.")
    j_ref, T_ref = float(np.median(js)), float(np.median(Ts))

    def design(sel):
        lots = sorted({r["lot"] for r in sel}) if o["per_lot"] else ["all"]
        X, names, off = [], [f"a[{l}]" for l in lots] + (["-n"] if fit_n else []) + (["Ea"] if fit_ea else []), []
        for r in sel:
            row = [1.0 if (r["lot"] == l or not o["per_lot"]) else 0.0 for l in lots]
            lj = math.log((r["j"] - o["jcrit"]) / (j_ref - o["jcrit"]))
            ix = 1 / (K_B * (r["T"] + 273.15)) - 1 / (K_B * (T_ref + 273.15))
            if fit_n:
                row.append(lj)
            if fit_ea:
                row.append(ix)
            X.append(row)
            off.append((0 if fit_n else -float(o["n"]) * lj) + (0 if fit_ea else float(o["Ea"]) * ix))
        return lots, np.array(X), names, np.array(off)

    sel = rows_ok
    lots, X, names, off = design(sel)
    ft = stats.fit_linear([r["t"] for r in sel], [r["failed"] for r in sel], X, names, "lognormal", off)
    # early failures: standardised residual below -3 on the fitted model
    s = math.exp(ft.log_s)
    z = (np.log([r["t"] for r in sel]) - X @ ft.b - off) / s
    early = [sel[i]["id"] for i in np.nonzero((z < -3) & np.array([r["failed"] for r in sel]))[0]]
    for r in rows:
        r["early"] = r["id"] in early
    if early and o["early"] == "exclude":
        sel = [r for r in rows_ok if r["id"] not in early]
        lots, X, names, off = design(sel)
        ft = stats.fit_linear([r["t"] for r in sel], [r["failed"] for r in sel], X, names, "lognormal", off)
        warnings.append(f"{len(early)} early failure(s) excluded from the fit.")
    elif early:
        warnings.append(f"{len(early)} early failure(s) (residual below −3σ) kept in the fit.")

    sigma = ft.shape
    sig_ci = ft.shape_ci(level)
    params = {"sigma": {"value": sigma, "ci": list(sig_ci), "fitted": True}}
    if fit_n:
        v, ci, _ = ft.coef("-n", level)
        params["n"] = {"value": -v, "ci": [-ci[1], -ci[0]], "fitted": True}
    else:
        params["n"] = {"value": float(o["n"]), "ci": None, "fitted": False}
    if fit_ea:
        v, ci, _ = ft.coef("Ea", level)
        params["Ea"] = {"value": v, "ci": list(ci), "fitted": True}
    else:
        params["Ea"] = {"value": float(o["Ea"]), "ci": None, "fitted": False}

    # use conditions: a line fails with probability p_line so that N lines reach the ppm target
    N = max(int(o["lines"]), 1)
    p_sys = float(o["ppm"]) * 1e-6
    p_line = 1 - (1 - p_sys) ** (1 / N)
    lj_use = math.log((float(o["use_j"]) - o["jcrit"]) / (j_ref - o["jcrit"])) if float(o["use_j"]) > o["jcrit"] else float("nan")
    ix_use = 1 / (K_B * (float(o["use_T"]) + 273.15)) - 1 / (K_B * (T_ref + 273.15))
    off_use = (0 if fit_n else -float(o["n"]) * lj_use) + (0 if fit_ea else float(o["Ea"]) * ix_use)
    lot_rows, disagree = [], []
    for gi, lot in enumerate(lots):
        x = np.zeros(len(names))
        x[gi] = 1.0
        x_ref = x.copy()
        if fit_n:
            x[names.index("-n")] = lj_use
        if fit_ea:
            x[names.index("Ea")] = ix_use
        t50, lo50, hi50 = ft.log_quantile(x_ref, 0.0, 0.5, level)
        tu, lou, hiu = ft.log_quantile(x, off_use, p_line, level)
        lr_q = ft.lr_log_quantile(x, off_use, p_line, level, (lou, hiu)) if math.isfinite(tu) else None
        if stats.intervals_disagree((lou, hiu), lr_q):
            disagree.append(lot)
        m = [r for r in sel if (r["lot"] == lot or not o["per_lot"])]
        lot_rows.append({"lot": lot, "n": len(m), "n_fail": sum(r["failed"] for r in m),
                         "t50_ref_h": math.exp(t50), "t50_ci": [math.exp(lo50), math.exp(hi50)],
                         "factor": math.exp(ft.b[gi] - ft.b[0]),
                         "t_use_h": math.exp(tu), "t_use_ci": [math.exp(lou), math.exp(hiu)],
                         "t_use_ci_lr": [math.exp(lr_q[0]), math.exp(lr_q[1])] if lr_q else None})
    worst = min(lot_rows, key=lambda r: min(r["t_use_ci"][0], (r["t_use_ci_lr"] or r["t_use_ci"])[0]))["lot"] if len(lot_rows) > 1 else None
    if disagree:
        warnings.append(f"Wald and likelihood-ratio intervals on the lifetime at use disagree ({', '.join(map(str, disagree))}; "
                        f"{sum(r['failed'] for r in sel)} failures): use the likelihood-ratio interval.")
    if ft.warning:
        warnings.append(f"Fit: {ft.warning}.")

    # lognormal plot per (lot, condition)
    plot = []
    conds = sorted({(r["j"], r["T"]) for r in sel})
    for gi, lot in enumerate(lots):
        for (j, T) in conds:
            m = [r for r in sel if (r["lot"] == lot or not o["per_lot"]) and r["j"] == j and r["T"] == T]
            if not m:
                continue
            tt = np.array([r["t"] for r in m])
            ff = np.array([r["failed"] for r in m])
            xs, fs = stats.plotting_positions(tt, ff)
            order = np.argsort(tt, kind="stable")
            ids = [m[i]["id"] for i in order if ff[i]]
            x = np.zeros(len(names))
            x[gi] = 1.0
            lj = math.log((j - o["jcrit"]) / (j_ref - o["jcrit"]))
            ix = 1 / (K_B * (T + 273.15)) - 1 / (K_B * (T_ref + 273.15))
            if fit_n:
                x[names.index("-n")] = lj
            if fit_ea:
                x[names.index("Ea")] = ix
            mu = float(x @ ft.b) + (0 if fit_n else -float(o["n"]) * lj) + (0 if fit_ea else float(o["Ea"]) * ix)
            line_t = np.exp(mu + s * np.linspace(-3.2, 3.2, 30))
            plot.append({"lot": lot, "j": j, "T": T, "t": xs.tolist(), "P": stats.probit(fs).tolist() if fs.size else [],
                         "ids": ids, "n": len(m), "n_censored": int((~ff).sum()),
                         "fit_t": line_t.tolist(), "fit_P": np.linspace(-3.2, 3.2, 30).tolist()})

    res = {"rows": rows, "lots": lot_rows, "worst_lot": worst, "params": params, "material": material,
           "j_ref": j_ref, "T_ref": T_ref, "currents": js, "temperatures": Ts, "conditions": [list(c) for c in conds],
           "n": len(sel), "n_fail": int(sum(r["failed"] for r in sel)), "level": level, "early": early,
           "use": {"j": float(o["use_j"]), "T": float(o["use_T"]), "lines": N, "ppm": float(o["ppm"]), "p_line": p_line},
           "criterion_pct": float(o["criterion_pct"]), "plot": plot, "warnings": warnings, "aic": ft.aic}
    res["checks"] = checks(res, jedec, o)
    return res


def _chk(status, text, item, key):
    return {"status": status, "text": text, "clause": item.get("clause", ""), "key": key, "provisional": item.get("status") != "accepted"}


def checks(res: dict, j: dict, o: dict) -> list[dict]:
    out = []
    nc = len(res["conditions"])
    need = j["min_stress_conditions"]["value"]
    out.append(_chk("ok" if nc >= need else "warning", f"Stress conditions (j, T): {nc} (minimum {need})", j["min_stress_conditions"], "min_stress_conditions"))
    per = {}
    for r in res["rows"]:
        per[(r["lot"], r["j"], r["T"])] = per.get((r["lot"], r["j"], r["T"]), 0) + 1
    mn = min(per.values()) if per else 0
    need_n = j["min_devices_per_condition"]["value"]
    out.append(_chk("ok" if mn >= need_n else "warning", f"Sampling plan achieved: {len(per)} conditions × lots, at least {mn} lines each (minimum {need_n})",
                    j["min_devices_per_condition"], "min_devices_per_condition"))
    default_crit = float(o["criterion_pct"]) == float(j["criterion_dR_pct"]["value"])
    out.append(_chk("ok" if default_crit else "warning",
                    f"Failure criterion ΔR/R0 = {o['criterion_pct']:g} % or open (R/R0 ≥ {o['open_ratio']:g})" + ("" if default_crit else " — not per JEDEC"),
                    j["criterion_dR_pct"], "criterion_dR_pct"))
    out.append(_chk("info", "Lognormal with a common σ; survivors right-censored", j["distribution"], "distribution"))
    rng = j["material_ranges"]["value"].get(res["material"])
    if rng:
        for key, label in (("n", "n"), ("Ea", "Ea_eV")):
            p = res["params"][key]
            lo, hi = rng[label]
            inside = lo <= p["value"] <= hi
            ci = p.get("ci") or [p["value"], p["value"]]
            # a fitted value just outside the range, whose interval overlaps it, is consistent with it
            overlap = not inside and p["fitted"] and ci[0] is not None and ci[1] is not None and ci[0] <= hi and ci[1] >= lo
            word = "within" if inside else "consistent with (interval overlaps)" if overlap else "outside"
            out.append(_chk("ok" if inside or overlap else "warning",
                            f"{key} = {p['value']:.3g} ({'fitted' if p['fitted'] else 'fixed'}) {word} the {res['material']} range {lo}–{hi}",
                            j["material_ranges"], "material_ranges"))
    hot = max(res["temperatures"])
    lim = j["max_test_T_C"]["value"]
    out.append(_chk("ok" if hot <= lim else "warning", f"Highest test temperature {hot:g} °C (maximum {lim:g} °C)", j["max_test_T_C"], "max_test_T_C"))
    cens = sum(1 for r in res["rows"] if not r["failed"])
    out.append({"status": "info", "text": f"Survivors (censored at end of test): {cens}", "clause": j["censoring"]["clause"], "key": "censoring", "provisional": True})
    out.append(_chk("info", f"Confidence level {res['level']:.0%} two-sided", j["confidence_level"], "confidence_level"))
    _ = sps
    return out
