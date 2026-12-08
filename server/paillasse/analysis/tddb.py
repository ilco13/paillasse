"""TDDB analysis (REQ-TDDB-001..010): detection, Weibull fit with common beta, voltage
acceleration models compared side by side, per-lot offsets, lifetime at use, JEDEC checks."""

from __future__ import annotations

import math

import numpy as np
from scipy import stats as sps

from . import stats
from .extract import detect_event


def default_criteria(jedec: dict, stress: str, compliance: float | None) -> list[dict]:
    if stress == "CCS":
        return [{"kind": "jump_down", "ratio": 2.0, "persistence": 2}]
    c = [{"kind": "jump_up", "ratio": jedec["jump_ratio"]["value"], "persistence": 2},
         {"kind": "noise", "window": jedec["noise_window"]["value"], "ratio": jedec["noise_ratio"]["value"]},
         {"kind": "hbd_level", "level": jedec["hbd_level_A"]["value"]}]
    if compliance:
        c.append({"kind": "compliance", "level": compliance})
    return c


def detect_all(curves: list[dict], jedec: dict, options: dict) -> list[dict]:
    """curves: {id, attrs, x: ndarray, y: ndarray}. Returns one event row per device."""
    rows = []
    for c in curves:
        a = c["attrs"]
        ramp = "ramp" in str(a.get("meas", "")).lower()
        stress = "RAMP" if ramp else a.get("stress", "CVS")
        crit = options.get("criteria") or default_criteria(jedec, stress, a.get("compliance_A"))
        ev = detect_event(c["x"], c["y"], crit, which=options.get("which", "first"),
                          direction="down" if stress == "CCS" else "up", timing=options.get("timing", "event"))
        override = options.get("overrides", {}).get(c["id"])
        row = {"id": c["id"], "lot": a.get("lot"), "wafer": a.get("wafer"), "device": a.get("device"),
               "V": float(a.get("V_stress", a.get("J_stress", 0.0))), "T": a.get("T"), "area": a.get("area_cm2"),
               "t": ev["x"], "failed": bool(ev["event"]), "criterion": ev.get("criterion"),
               "criteria_fired": ev.get("criteria_fired"), "status": ev.get("status"), "fuse_t": ev.get("fuse_x"),
               "auto": {"t": ev["x"], "failed": bool(ev["event"]), "status": ev.get("status")}}
        if override:
            row.update(t=override["t"], failed=override["failed"], manual=True,
                       status=("jump" if override["failed"] else "censored"))
        row["mode"] = stress
        if stress == "CCS" and row["t"] is not None:
            row["Qbd"] = float(a.get("J_stress", 0.0)) * row["t"]  # C/cm²: charge to breakdown
        if ramp:
            row["V"] = float(a.get("ramp_rate_V_s", 0.0))
        rows.append(row)
    return rows


def analyse(curves: list[dict], jedec: dict, options: dict) -> dict:
    opts = {"accel": "exponential", "per_lot": True, "use_V": 3.0, "use_T": None, "use_area": 1e-1,
            "ppm": 100.0, "level": jedec["confidence_level"]["value"]}
    opts.update({k: v for k, v in options.items() if v is not None})
    rows = detect_all(curves, jedec, opts)
    modes = {r["mode"] for r in rows}
    if len(modes) > 1:
        return {"error": f"the selection mixes stress modes ({', '.join(sorted(modes))}): analyse CVS, CCS and ramps separately", "rows": rows}
    mode = modes.pop() if modes else "CVS"
    if mode == "RAMP":
        opts["use_area"] = None  # VBD at a failure fraction, on the tested area
    # initial failures (already broken at the first point) are not wear-out: JESD35/JESD92 report
    # them separately and leave them out of the fit, unless the user asks to keep them
    n_initial = sum(r.get("status") == "initial" for r in rows)
    keep_initial = opts.get("initial") == "include"
    for r in rows:
        r["in_fit"] = bool(r["t"] and r["t"] > 0 and (keep_initial or r.get("status") != "initial"))
    rows_ok = [r for r in rows if r["in_fit"]]
    if not rows_ok:
        return {"error": "no devices with a usable time", "rows": rows}
    lots = sorted({r["lot"] for r in rows_ok}) if opts["per_lot"] else ["all"]
    gidx = {g: i for i, g in enumerate(lots)}
    warnings = []
    # temperature and area: when they vary, they are part of the model (Arrhenius Ea, Poisson area
    # scaling with each device's own area); a selection where only some devices say is refused
    def known(k):
        return [r for r in rows_ok if r.get(k) not in (None, "")]
    temps = sorted({float(r["T"]) for r in known("T")})
    areas_set = sorted({float(r["area"]) for r in known("area")})
    for k, vals, what in (("T", temps, "stress temperature (attribute T)"), ("area", areas_set, "area (attribute area_cm2)")):
        if len(vals) > 1 and len(known(k)) < len(rows_ok):
            return {"error": f"{len(rows_ok) - len(known(k))} device(s) have no {what} while the others vary: "
                             "set it (Edit database) or leave them out of the selection", "rows": rows}
    fit_ea = len(temps) > 1 and mode == "CVS"
    multi_area = len(areas_set) > 1 and mode != "RAMP"
    areas = [float(r["area"]) for r in known("area")]
    a_test = float(np.median(areas)) if areas else 1.0
    t_ref = float(np.median(temps)) if temps else None
    d = stats.LifeData(
        t=np.array([r["t"] for r in rows_ok]), failed=np.array([r["failed"] for r in rows_ok]),
        group=np.array([gidx[r["lot"]] if opts["per_lot"] else 0 for r in rows_ok]),
        v=np.array([r["V"] for r in rows_ok]), groups=lots,
        temp=np.array([float(r["T"]) for r in rows_ok]) if fit_ea else None, tref=t_ref or 0.0,
        zo=np.log(np.array([float(r["area"]) for r in rows_ok]) / a_test) if multi_area else 0.0)
    if len(temps) > 1 and not fit_ea:
        return {"error": f"{mode} at several temperatures ({', '.join(f'{t:g}' for t in temps)} °C): analyse one temperature at a time",
                "rows": rows}
    voltages = sorted(set(d.v.tolist()))
    vref = float(np.median(voltages))
    level = float(opts["level"])
    multi_v = len(voltages) > 1

    fits = {}
    for acc in (stats.ACCEL if multi_v else {None: None}):
        fits[acc or "none"] = stats.fit(d, "weibull", acc, vref)
    ranked = sorted(fits.items(), key=lambda kv: kv[1].aic)
    chosen_name = opts["accel"] if (opts["accel"] in fits) else ranked[0][0]
    ft = fits[chosen_name]

    beta = ft.shape
    b_lo, b_hi = ft.shape_ci(level)
    lr_lo, lr_hi = stats.lr_shape_ci(ft, level)
    n_fail = int(d.failed.sum())
    if abs(math.log(lr_lo / b_lo)) > 0.1 or abs(math.log(lr_hi / b_hi)) > 0.1:
        warnings.append("Wald and likelihood-ratio intervals on β disagree (few failures): use the LR interval.")

    # Common beta check across voltages (JESD263 A.9): LR test against one beta per voltage
    beta_check = None
    if multi_v:
        nll_sep, betas_v = 0.0, {}
        k_sep = 0
        for v in voltages:
            m = d.v == v
            sub = d.sub(m)
            if sub.temp is not None and np.unique(sub.temp).size < 2:
                sub.temp = None  # one temperature at this voltage: no Ea to fit there
            f_v = stats.fit(sub, "weibull", None, vref)
            nll_sep += f_v.nll
            betas_v[v] = f_v.shape
            k_sep += f_v.k  # its own beta, group offsets (and Ea) per voltage
        lr = 2 * (ft.nll - nll_sep)
        df = max(k_sep - ft.k, 1)
        p = float(sps.chi2.sf(max(lr, 0), df))
        beta_check = {"betas_per_V": {str(k): v for k, v in betas_v.items()}, "LR": lr, "df": df, "p": p,
                      "ok": p >= 0.05}

    # per-lot offsets: factor relative to the first lot, with CI
    ng = len(lots)
    lot_rows, disagree = [], []
    use_v = float(opts["use_V"])
    area_ratio = a_test / float(opts["use_area"]) if opts.get("use_area") else 1.0
    use_t = None
    if fit_ea:
        use_t = float(opts["use_T"]) if opts.get("use_T") not in (None, "") else t_ref
        if opts.get("use_T") in (None, ""):
            warnings.append(f"No use temperature given: lifetimes at use are at the reference temperature {t_ref:g} °C.")
    elif temps and opts.get("use_T") not in (None, "") and float(opts["use_T"]) != temps[0]:
        warnings.append(f"One stress temperature ({temps[0]:g} °C): no temperature acceleration can be fitted; "
                        f"lifetimes at use are at {temps[0]:g} °C, not at {float(opts['use_T']):g} °C.")
    p_target = float(opts["ppm"]) * 1e-6
    for gi, g in enumerate(lots):
        th = ft.theta
        rel = th[1 + gi] - th[1]
        grad = np.zeros(th.size)
        grad[1 + gi] += 1
        grad[1] -= 1
        lo, hi, _ = ft.ci_log(rel, grad, level)
        lq, gq = ft.log_quantile(p_target, gi, use_v, area_ratio, use_t)
        qlo, qhi, _ = ft.ci_log(lq, gq, level)
        lr_q = ft.lr_log_quantile(p_target, gi, use_v, area_ratio, level, (qlo, qhi), use_t)
        if stats.intervals_disagree((qlo, qhi), lr_q):
            disagree.append(g)
        eta_ref, geta = ft.log_quantile(1 - math.exp(-1), gi, vref)
        elo, ehi, _ = ft.ci_log(eta_ref, geta, level)
        m = d.group == gi
        lot_rows.append({"lot": g, "factor": math.exp(rel), "factor_ci": [math.exp(lo), math.exp(hi)],
                         "eta_at_Vref_s": math.exp(eta_ref), "eta_ci": [math.exp(elo), math.exp(ehi)],
                         "t_use_s": math.exp(lq), "t_use_ci": [math.exp(qlo), math.exp(qhi)],
                         "t_use_ci_lr": [math.exp(lr_q[0]), math.exp(lr_q[1])] if lr_q else None,
                         "n": int(m.sum()), "n_fail": int(d.failed[m].sum())})
    # the worst lot by the lower bound, the more cautious of the two intervals
    worst = min(lot_rows, key=lambda r: min(r["t_use_ci"][0], (r["t_use_ci_lr"] or r["t_use_ci"])[0]))["lot"] if lot_rows else None
    if disagree:
        warnings.append(f"Wald and likelihood-ratio intervals on the lifetime at use disagree ({', '.join(map(str, disagree))}; "
                        f"{n_fail} failures): use the likelihood-ratio interval.")
    if ft.warning:
        warnings.append(f"Fit: {ft.warning}.")

    acc_param = None
    if ft.accel:
        z = sps.norm.ppf(0.5 + level / 2)
        se = math.sqrt(max(ft.cov[-1, -1], 0))
        acc_param = {"name": stats.ACCEL_LABEL[ft.accel], "value": float(ft.theta[-1]),
                     "ci": [float(ft.theta[-1] - z * se), float(ft.theta[-1] + z * se)]}

    ea_param = None
    if fit_ea:
        z = sps.norm.ppf(0.5 + level / 2)
        i = ft.ea_index
        se = math.sqrt(max(ft.cov[i, i], 0))
        ea_param = {"value": float(ft.theta[i]), "ci": [float(ft.theta[i] - z * se), float(ft.theta[i] + z * se)]}

    # Weibull plot: per (lot, V, T, area) group, failures with plotting positions + fitted lines
    plot = []
    t_dev = np.array([float(r["T"]) if r.get("T") not in (None, "") else math.nan for r in rows_ok])
    a_dev = np.array([float(r["area"]) if r.get("area") not in (None, "") else math.nan for r in rows_ok])
    conds = sorted({(v, (float(tt) if fit_ea else None), (float(aa) if multi_area else None))
                    for v, tt, aa in zip(d.v.tolist(), t_dev.tolist(), a_dev.tolist())}, key=lambda c: (c[0], c[1] or 0, c[2] or 0))
    tt = np.logspace(math.log10(max(d.t.min() / 3, 1e-3)), math.log10(d.t.max() * 3), 40)
    for gi, g in enumerate(lots):
        for v, tc, ac in conds:
            m = (d.group == gi) & (d.v == v)
            if tc is not None:
                m &= t_dev == tc
            if ac is not None:
                m &= a_dev == ac
            if not m.any():
                continue
            xs, fs = stats.plotting_positions(d.t[m], d.failed[m])
            ids = [rows_ok[i]["id"] for i in np.nonzero(m)[0]]
            order = np.argsort(d.t[m], kind="stable")
            fail_ids = [ids[i] for i in order if d.failed[m][i]]
            eta, _ = ft.log_quantile(1 - math.exp(-1), gi, v, temp=tc)
            shift = math.log(ac / a_test) if ac is not None else 0.0  # W = beta (ln t - ln eta) + ln(A/A_ref)
            plot.append({"lot": g, "V": v, "T": tc, "area": ac, "t": xs.tolist(), "F": fs.tolist(), "ids": fail_ids,
                         "W": stats.weibit(fs).tolist() if fs.size else [], "n": int(m.sum()),
                         "n_censored": int((~d.failed[m]).sum()),
                         "fit_t": tt.tolist(), "fit_W": (beta * (np.log(tt) - eta) + shift).tolist()})

    models = [{"accel": k, "aic": f.aic, "beta": f.shape, "param": float(f.theta[-1]) if f.accel else None,
               "param_name": stats.ACCEL_LABEL.get(k), "delta_aic": f.aic - ranked[0][1].aic} for k, f in ranked]

    if mode == "CCS":
        j = float(np.median([r["V"] for r in rows_ok]))
        for l in lot_rows:
            l["Qbd63_C_cm2"] = l["eta_at_Vref_s"] * j
    result = {
        "mode": mode, "unit": {"CVS": "s", "CCS": "s", "RAMP": "V"}[mode],
        "rows": rows, "lots": lot_rows, "worst_lot": worst if ng > 1 else None,
        "beta": beta, "beta_ci": [b_lo, b_hi], "beta_ci_lr": [lr_lo, lr_hi], "beta_check": beta_check,
        "accel": ft.accel, "accel_param": acc_param, "models": models,
        "best_model": ranked[0][0], "runner_up": ranked[1][0] if len(ranked) > 1 else None,
        "V_ref": vref, "voltages": voltages, "level": level, "n": int(d.t.size), "n_fail": n_fail,
        "use": {"V": use_v, "T": use_t, "area_cm2": opts.get("use_area"), "ppm": opts["ppm"], "area_test_cm2": a_test},
        "temperatures": temps, "T_ref": t_ref if fit_ea else None, "Ea": ea_param,
        "areas": areas_set, "area_ref_cm2": a_test, "area_fitted": multi_area,
        "plot": plot, "warnings": warnings,
        "n_initial": n_initial, "initial": "included in the fit" if keep_initial else "left out of the fit",
        "status_counts": {k: sum(r.get("status") == k for r in rows) for k in ("initial", "jump", "drop", "jump then drop", "censored")},
    }
    if n_initial:
        warnings.append(f"{n_initial} initial failure(s) (already broken at the first point): "
                        + ("kept in the fit at their first time." if keep_initial else "left out of the fit and reported here."))
    from .jedec import tddb_checks
    result["checks"] = tddb_checks(result, jedec, opts)
    return result
