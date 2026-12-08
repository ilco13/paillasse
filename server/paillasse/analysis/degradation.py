"""Degradation analysis: HCI, BTI and any drift (spec: Reliability analyses › Degradation;
JESD28-A, JESD60A, JESD241, JEP122H).

One analysis, configured by a profile (defaults/degradation_profiles.json): monitored parameter
(relative or absolute drift), stress variable, kinetics, acceleration model, criterion.

Kinetics D(t) = F(t/s) with a time scale s per device condition:
  power              F = Dc·x^n                     (s is then the time to criterion)
  saturating power   F = Dsat·x^n/(1 + x^n)
  stretched exp      F = Dsat·(1 − exp(−x^β))
  log                F = A·ln(1 + x)
Acceleration acts on the time scale (a master curve):
  ln s = a_lot + g(V) + (Ea/k)(1/T − 1/T_ref),  g: Takeda B/V, power −p·ln|V|, exponential −p·|V|.
Fitting: global master curve (default; uses every device, including those that never reach the
criterion), or classic per device (power law per device, then ln TTF regressed on stress).
Kinetics picked by AIC or fixed. BTI recovery: delay correction by default (fraction recovered
per decade fitted on the recovery phase), a recovery model as an option.
Dual verdict: time to criterion at use, and drift after a mission time."""

from __future__ import annotations

import math

import numpy as np
from scipy import optimize, stats as sps

K_B = 8.617333262e-5
T0_REC = 1e-3  # s, reference time of the recovery law

KINETICS = ["power", "saturating", "stretched", "log"]
ACCEL = {
    "takeda": (lambda v: 1.0 / np.abs(v), "B (V)", 1.0),        # ln s = a + B/V
    "power": (lambda v: -np.log(np.abs(v)), "p", 1.0),           # ln s = a − p ln|V|
    "exponential": (lambda v: -np.abs(v), "γ_s (1/V)", 1.0),     # ln s = a − γ_s |V|
}


def _F(kin: str, x, shape, dc):
    x = np.maximum(x, 1e-300)
    if kin == "power":
        return dc * x ** shape[0]
    if kin == "saturating":
        xn = x ** shape[0]
        return math.exp(shape[1]) * xn / (1 + xn)
    if kin == "stretched":
        return math.exp(shape[1]) * (1 - np.exp(-x ** shape[0]))
    return math.exp(shape[0]) * np.log1p(x)


def _n_shape(kin):
    return 1 if kin in ("power", "log") else 2


def _tau_over_s(kin, shape, dc) -> float:
    """Time to criterion / time scale (inf when the drift saturates below the criterion)."""
    if kin == "power":
        return 1.0
    if kin == "saturating":
        ds = math.exp(shape[1])
        return (dc / (ds - dc)) ** (1 / shape[0]) if ds > dc else math.inf
    if kin == "stretched":
        ds = math.exp(shape[1])
        return (-math.log(1 - dc / ds)) ** (1 / shape[0]) if ds > dc else math.inf
    return math.expm1(dc / math.exp(shape[0]))


def drift_of(c: dict, prof: dict, opts: dict) -> dict | None:
    """Drift curve of one device: stress phase (t, D), recovery phase (tr, D), in the profile's unit."""
    arr = c["arrays"]
    xname = c.get("xname") or c.get("x_name") or "t"
    p = opts.get("parameter") or prof.get("parameter") or c.get("yname")
    if p not in arr:
        p = c.get("yname")
    if p not in arr or xname not in arr:
        return None
    t = np.asarray(arr[xname], float)
    y = np.asarray(arr[p], float)
    phase = np.asarray(arr["phase"], float) if "phase" in arr else np.zeros(t.size)
    ok = np.isfinite(t) & np.isfinite(y)  # a missing point is dropped, not the device
    t, y, phase = t[ok], y[ok], phase[ok]
    st = phase == 0
    if not st.any():
        return None
    if prof.get("is_shift"):
        # a shift is analysed as a magnitude: PMOS NBTI shifts are negative (Vt moves away from 0);
        # the sign is the one the stress phase ends with, so recovery keeps its direction
        sgn = -1.0 if float(np.median(y[st][-3:])) < 0 else 1.0
        d = y * sgn
    elif opts.get("relative", prof.get("relative", True)):
        y0 = y[st][0]
        if y0 == 0:
            return None  # no reference value: a relative drift has no meaning
        d = np.abs(y - y0) / abs(y0) * 100.0
    else:
        d = np.abs(y - y[st][0])
    ts, ds = t[st], d[st]
    rec = None
    if (~st).any():
        tr = t[~st] - ts[-1]
        rec = {"tr": tr, "D": d[~st], "D_end": float(ds[-1])}
    return {"t": ts, "D": ds, "t_ref": float(ts[0]) if not prof.get("is_shift") else 0.0, "param": p, "rec": rec}


def recovery_fit(devs: list[dict]) -> dict | None:
    """Fraction of the drift recovered per decade of recovery time: D/D_end = 1 − r·log10(1 + tr/t0)."""
    xs, ys = [], []
    for d in devs:
        r = d.get("rec")
        if r and r["D_end"] > 0:
            xs.append(np.log10(1 + r["tr"] / T0_REC))
            ys.append(1 - r["D"] / r["D_end"])
    if not xs:
        return None
    x, y = np.concatenate(xs), np.concatenate(ys)
    r = float(np.sum(x * y) / np.sum(x * x))
    res = y - r * x
    se = math.sqrt(float(np.sum(res**2)) / max(x.size - 1, 1) / float(np.sum(x * x)))
    return {"r_per_decade": r, "se": se, "n_devices": len(xs), "t0_s": T0_REC}


def analyse(curves: list[dict], profiles: dict, jedec: dict, options: dict) -> dict:
    prof = dict(profiles.get(options.get("profile") or "HCI_NMOS") or profiles["custom"])
    prof.update({k: v for k, v in (options.get("profile_overrides") or {}).items() if v not in (None, "")})
    if prof.get("parameter") == "dVt":
        prof.setdefault("is_shift", True)
    o = {"kinetics": prof.get("kinetics", "auto"), "accel": prof.get("accel", "power"), "criterion": prof.get("criterion", 10.0),
         "method": "master", "per_lot": True, "use_V": prof.get("use", {}).get("V", 1.0), "use_T": prof.get("use", {}).get("T", 25.0),
         "Ea": 0.0, "mission_s": 10 * 3.156e7, "delay_s": None, "recovery": prof.get("recovery", "none"),
         "level": jedec["confidence_level"]["value"], "stress": prof.get("stress")}
    o.update({k: v for k, v in options.items() if v is not None and k not in ("profile_overrides",)})
    level = float(o["level"])
    dc = float(o["criterion"])
    warnings = []
    if prof.get("deferred"):
        warnings.append(f"{prof['label']}: models are deferred; the generic power-law drift is used.")

    # stress and recovery phases come as separate curves (secondary parameter "phase"): pair them per device
    by_dev: dict[tuple, dict] = {}
    for c in curves:
        a = c["attrs"]
        key = (a.get("lot"), a.get("wafer"), a.get("die"), a.get("device"))
        ph = float(a.get("phase", 0) or 0)
        by_dev.setdefault(key, {})["rec" if ph > 0 else "stress"] = c
    devs = []
    for pair in by_dev.values():
        c = pair.get("stress")
        if c is None:
            continue
        a = c["attrs"]
        dv = drift_of(c, prof, o)
        if dv is None:
            continue
        if pair.get("rec") is not None and dv["rec"] is None:
            rc = drift_of(pair["rec"], {**prof, "is_shift": True}, o) if prof.get("is_shift") else None
            if rc is not None and dv["t"].size:
                dv["rec"] = {"tr": rc["t"] - dv["t"][-1], "D": rc["D"], "D_end": float(dv["D"][-1]), "id": pair["rec"]["id"]}
        sv = a.get(o["stress"]) if o.get("stress") else None
        if sv is None:
            sv = next((a[k] for k in ("Vd_stress", "Vg_stress", "V_stress", "I_stress") if k in a), None)
        if sv is None:
            continue
        devs.append({"id": c["id"], "lot": a.get("lot"), "device": a.get("device"), "V": float(sv), "T": float(a.get("T", 25.0)), **dv})
    if not devs:
        return {"error": f"no {prof.get('meas') or 'drift'} curves with a stress attribute ({o.get('stress') or 'Vd_stress / Vg_stress'})"}

    rec = recovery_fit(devs)
    delay = o["delay_s"]
    corr = 1.0
    if rec and o["recovery"] == "delay_correction" and delay:
        corr = 1 / max(1 - rec["r_per_decade"] * math.log10(1 + float(delay) / T0_REC), 1e-3)
    if corr != 1.0:
        for d in devs:
            d["D"] = d["D"] * corr

    lots = sorted({d["lot"] for d in devs}) if o["per_lot"] else ["all"]
    li = {l: i for i, l in enumerate(lots)}
    for d in devs:
        d["g"] = li[d["lot"]] if o["per_lot"] else 0
    Vs = sorted({d["V"] for d in devs}, key=abs)
    Ts = sorted({d["T"] for d in devs})
    fit_ea = len(Ts) > 1
    T_ref = float(np.median(Ts))
    g_acc = ACCEL[o["accel"]][0]
    V_ref = float(np.median([abs(v) for v in Vs])) * (1 if Vs[0] > 0 else -1)
    multi_v = len(Vs) > 1
    if not multi_v:
        warnings.append("Only one stress condition: no voltage acceleration can be fitted; lifetimes are at the stress condition.")

    # every stress point after the reference point; weights from the measurement noise (estimated from
    # second differences) plus a relative term; each device has its own time shift u_i (random effect)
    floor = 0.02 * dc
    blocks = []
    sec = []
    for k, d in enumerate(devs):  # one block of rows per device, built with numpy
        m = d["t"] > d["t_ref"]
        nm = int(m.sum())
        if nm:
            blocks.append(np.column_stack([np.full(nm, d["g"], float), np.full(nm, d["V"], float), np.full(nm, d["T"], float),
                                           d["t"][m], d["D"][m], np.full(nm, d["t_ref"], float), np.full(nm, k, float)]))
        if d["D"].size >= 3:
            sec.append(np.abs(np.diff(d["D"], 2)))
    P = np.concatenate(blocks) if blocks else np.zeros((0, 7))
    if len(P) < 5:
        return {"error": "too few drift points", "devices": len(devs)}
    noise = 1.4826 * float(np.median(np.concatenate(sec))) / math.sqrt(6) if sec else 0.0
    noise = max(noise, 1e-3 * dc)
    G, V, T, t, D, tref, dev_i = (P[:, i] for i in range(7))
    gi = G.astype(int)
    di = dev_i.astype(int)
    nd = len(devs)
    gv = g_acc(V) - g_acc(np.array([V_ref]))[0]
    ix = 1 / (K_B * (T + 273.15)) - 1 / (K_B * (T_ref + 273.15))
    ix_fixed = 0 if fit_ea else float(o["Ea"]) * ix

    def nfix(kin):
        return _n_shape(kin) + len(lots) + (1 if multi_v else 0) + (1 if fit_ea else 0)

    def unpack(th, kin):
        ns = _n_shape(kin)
        shape = th[:ns]
        a = th[ns:ns + len(lots)]
        k = ns + len(lots)
        p = th[k] if multi_v else 0.0
        k += 1 if multi_v else 0
        ea = th[k] if fit_ea else 0.0
        return shape, a, p, ea

    def model(th, kin):
        shape, a, p, ea = unpack(th, kin)
        u = th[nfix(kin):]
        ln_s = a[gi] + p * gv + ea * ix + ix_fixed + u[di]
        s = np.exp(ln_s)
        f = _F(kin, t / s, shape, dc)
        f0 = _F(kin, tref / s, shape, dc) if np.any(tref > 0) else 0.0
        return f - f0

    def resid(th, kin, su):
        m = model(th, kin)
        w = np.sqrt(noise**2 + (0.02 * np.abs(m)) ** 2)
        return np.concatenate([(m - D) / w, th[nfix(kin):] / su])

    # power-law start: linear regression of ln D on ln t, lots and stress, on points above the floor
    ok = D > floor
    X = np.column_stack([np.log(t[ok])] + [(gi[ok] == k).astype(float) for k in range(len(lots))]
                        + ([gv[ok]] if multi_v else []) + ([ix[ok]] if fit_ea else []))
    b, *_ = np.linalg.lstsq(X, np.log(D[ok]), rcond=None)
    n0 = min(max(float(b[0]), 0.05), 2.0)
    a0 = [(math.log(dc) - b[1 + k]) / n0 for k in range(len(lots))]
    p0 = [-b[1 + len(lots)] / n0] if multi_v else []
    e0 = [-b[-1] / n0] if fit_ea else []
    fits = {}
    kin_list = KINETICS if o["kinetics"] == "auto" else [o["kinetics"]]
    starts = {"power": [n0], "saturating": [n0, math.log(max(D.max() * 3, dc * 1.5))], "stretched": [n0, math.log(max(D.max() * 3, dc * 1.5))],
              "log": [math.log(max(float(np.median(D)), 1e-6))]}
    for kin in kin_list:
        x0 = np.array(starts[kin] + a0 + p0 + e0 + [0.0] * nd, float)
        try:
            su = 0.3
            for _ in range(3):  # re-estimate the device-to-device scatter of ln s
                r = optimize.least_squares(resid, x0, args=(kin, su), method="trf", max_nfev=5000, x_scale="jac")
                x0 = r.x
                u = r.x[nfix(kin):]
                su = max(float(np.sqrt(np.mean(u**2))) if nd > 1 else 0.3, 1e-3)
        except Exception as e:  # noqa: BLE001 - one kinetics failing does not fail the analysis
            warnings.append(f"{kin} kinetics did not converge: {e}")
            continue
        n = D.size
        data_res = r.fun[:n]
        rss = float(np.sum(data_res**2))
        k = nfix(kin)
        aic = n * math.log(rss / n) + 2 * (k + 2)
        J = r.jac
        s2 = float(np.sum(r.fun**2)) / max(n - k, 1)
        try:
            cov = np.linalg.inv(J.T @ J) * s2
        except np.linalg.LinAlgError:
            cov = np.linalg.pinv(J.T @ J) * s2
        fits[kin] = {"x": r.x[:k], "u": r.x[k:], "cov": cov[:k, :k], "aic": aic, "rss": rss, "kin": kin, "sigma_ln": su}
    if not fits:
        return {"error": "no kinetics could be fitted", "warnings": warnings}
    # a saturation far above the data is a power law in disguise: it cannot be told apart, keep the simpler model
    for kin in ("saturating", "stretched"):
        f = fits.get(kin)
        if f and math.exp(f["x"][1]) > 20 * float(D.max()) and "power" in fits:
            f["degenerate"] = True
            f["aic"] = max(f["aic"], fits["power"]["aic"] + 2.0)
    ranked = sorted(fits.values(), key=lambda f: f["aic"])
    best = ranked[0]["kin"]
    chosen = fits.get(o["kinetics"]) if o["kinetics"] != "auto" else ranked[0]
    kin = chosen["kin"]
    th, cov = chosen["x"], chosen["cov"]
    shape, a, p, ea = unpack(th, kin)
    zq = sps.norm.ppf(0.5 + level / 2)
    se = np.sqrt(np.maximum(np.diag(cov), 0))
    ns = _n_shape(kin)

    def ci(i):
        return [float(th[i] - zq * se[i]), float(th[i] + zq * se[i])]

    params = {}
    names = {"power": ["n"], "saturating": ["n", "ln Dsat"], "stretched": ["β", "ln Dsat"], "log": ["ln A"]}[kin]
    for i, nm in enumerate(names):
        params[nm] = {"value": float(th[i]), "ci": ci(i)}
    if multi_v:
        k = ns + len(lots)
        params[ACCEL[o["accel"]][1]] = {"value": float(p), "ci": ci(k)}
        if kin == "power" and o["accel"] == "exponential":
            # drift acceleration: D ∝ exp(γ|V|) t^n  ⇔  ln s = … − (γ/n)|V|
            g = float(p * th[0])
            gse = math.sqrt(max(th[0] ** 2 * cov[k, k] + p**2 * cov[0, 0] + 2 * p * th[0] * cov[0, k], 0))
            params["γ (on the drift, 1/V)"] = {"value": g, "ci": [g - zq * gse, g + zq * gse]}
    if fit_ea:
        k = ns + len(lots) + (1 if multi_v else 0)
        params["Ea (eV)"] = {"value": float(ea), "ci": ci(k)}
    params["device scatter σ(ln s)"] = {"value": chosen["sigma_ln"], "ci": None}

    r_tau = _tau_over_s(kin, shape, dc)
    gv_use = float(g_acc(np.array([o["use_V"]]))[0] - g_acc(np.array([V_ref]))[0])
    ix_use = 1 / (K_B * (float(o["use_T"]) + 273.15)) - 1 / (K_B * (T_ref + 273.15))
    t_max = float(max(d["t"].max() for d in devs))
    lot_rows = []
    for k, lot in enumerate(lots):
        grad = np.zeros(th.size)
        grad[ns + k] = 1.0
        if multi_v:
            grad[ns + len(lots)] = gv_use
        if fit_ea:
            grad[-1] = ix_use
        ln_s = float(a[k] + p * gv_use + (ea * ix_use if fit_ea else float(o["Ea"]) * ix_use))
        # numerical gradient of ln(tau/s) wrt the shape parameters
        for i in range(ns):
            e = np.zeros(ns)
            e[i] = 1e-6
            r1 = _tau_over_s(kin, shape + e, dc)
            r0 = _tau_over_s(kin, shape - e, dc)
            grad[i] = (math.log(r1) - math.log(r0)) / 2e-6 if math.isfinite(r1) and math.isfinite(r0) else 0.0
        ln_tau = ln_s + (math.log(r_tau) if math.isfinite(r_tau) else math.inf)
        sd = math.sqrt(max(float(grad @ cov @ grad), 0))
        tau = math.exp(ln_tau) if math.isfinite(ln_tau) and ln_tau < 700 else math.inf
        drift_m = float(_F(kin, np.array([o["mission_s"] / math.exp(ln_s)]), shape, dc)[0])
        # reference condition lifetime (at V_ref, T_ref) for comparing lots
        ln_tau_ref = float(a[k]) + (math.log(r_tau) if math.isfinite(r_tau) else math.inf)
        lot_rows.append({"lot": lot, "n": sum(1 for d in devs if d["g"] == k),
                         "factor": math.exp(a[k] - a[0]),
                         "tau_ref_s": math.exp(ln_tau_ref) if math.isfinite(ln_tau_ref) else math.inf,
                         "t_use_s": tau, "t_use_ci": [math.exp(ln_tau - zq * sd), math.exp(ln_tau + zq * sd)] if math.isfinite(tau) else [math.inf, math.inf],
                         "drift_at_mission": drift_m,
                         "extrapolated_decades": math.log10(tau / t_max) if math.isfinite(tau) and tau > t_max else 0.0})
    worst = min(lot_rows, key=lambda r: r["t_use_ci"][0])["lot"] if len(lot_rows) > 1 else None

    # classic method: per-device power law, TTF per device, ln TTF on stress
    per_dev = []
    for d in devs:
        m = d["t"] > d["t_ref"]
        if m.sum() < 3 or d["D"][m].max() <= 3 * noise:
            continue
        td, Dd, t0 = d["t"][m], d["D"][m], d["t_ref"]

        def r1(x, td=td, Dd=Dd, t0=t0):
            sdev = math.exp(x[1])
            mm = dc * ((td / sdev) ** x[0] - ((t0 / sdev) ** x[0] if t0 > 0 else 0))
            return (mm - Dd) / np.sqrt(noise**2 + (0.02 * np.abs(mm)) ** 2)

        ok_d = Dd > floor
        x0 = [float(th[0]) if kin == "power" else 0.5, float(np.log(td[ok_d].max() if ok_d.any() else td.max()) + 1)]
        try:
            rr = optimize.least_squares(r1, x0, method="trf", bounds=([0.01, -50], [3, 80]))
        except Exception:  # noqa: BLE001
            continue
        nn, ttf = float(rr.x[0]), math.exp(rr.x[1])
        per_dev.append({"id": d["id"], "lot": d["lot"], "V": d["V"], "T": d["T"], "n": nn, "ttf_s": ttf,
                        "extrapolated": ttf > float(d["t"].max()), "reached": bool(d["D"].max() >= dc)})
    classic = None
    if per_dev and multi_v:
        Xc = np.column_stack([[1.0 if (r["lot"] == l or not o["per_lot"]) else 0.0 for r in per_dev] for l in lots]
                             + [g_acc(np.array([r["V"] for r in per_dev])) - g_acc(np.array([V_ref]))[0]])
        yc = np.log([r["ttf_s"] for r in per_dev])
        bc, *_ = np.linalg.lstsq(Xc, yc, rcond=None)
        res = yc - Xc @ bc
        s2 = float(res @ res) / max(len(yc) - Xc.shape[1], 1)
        cc = np.linalg.pinv(Xc.T @ Xc) * s2
        classic = {"p": float(bc[-1]), "p_ci": [float(bc[-1] - zq * math.sqrt(cc[-1, -1])), float(bc[-1] + zq * math.sqrt(cc[-1, -1]))],
                   "n_mean": float(np.mean([r["n"] for r in per_dev])),
                   "lots": [{"lot": l, "t_use_s": float(math.exp(bc[k] + bc[-1] * gv_use))} for k, l in enumerate(lots)]}
    if o["method"] == "classic" and classic:
        for row, cl in zip(lot_rows, classic["lots"]):
            row["t_use_s"] = cl["t_use_s"]

    # plots: drift curves per device and fitted master curves per (lot, V)
    plot = {"devices": [], "fits": [], "accel": []}
    for d in devs:
        plot["devices"].append({"id": d["id"], "lot": d["lot"], "V": d["V"], "t": d["t"].tolist(), "D": d["D"].tolist()})
    tt = np.logspace(math.log10(max(min(d["t"].min() for d in devs), 1e-6)), math.log10(t_max * 100), 60)
    for k, lot in enumerate(lots):
        for v in Vs:
            gvv = float(g_acc(np.array([v]))[0] - g_acc(np.array([V_ref]))[0])
            s = math.exp(a[k] + p * gvv)
            plot["fits"].append({"lot": lot, "V": v, "t": tt.tolist(), "D": _F(kin, tt / s, shape, dc).tolist(),
                                 "tau_s": s * r_tau if math.isfinite(r_tau) else None})
    for r in per_dev:
        plot["accel"].append({"id": r["id"], "lot": r["lot"], "V": r["V"], "ttf_s": r["ttf_s"], "extrapolated": r["extrapolated"]})
    vv = np.linspace(min(abs(x) for x in Vs + [o["use_V"]]), max(abs(x) for x in Vs), 40) * (1 if Vs[0] > 0 else -1)
    plot["accel_line"] = {lot: {"V": vv.tolist(), "tau_s": (np.exp(a[k] + p * (g_acc(vv) - g_acc(np.array([V_ref]))[0])) * (r_tau if math.isfinite(r_tau) else np.nan)).tolist()}
                          for k, lot in enumerate(lots)}

    models = [{"kinetics": f["kin"], "aic": f["aic"], "delta_aic": f["aic"] - ranked[0]["aic"], "sigma_ln": f["sigma_ln"],
               "note": "saturation beyond the data: same as power law" if f.get("degenerate") else ""} for f in ranked]
    _ = floor
    res = {"profile": {k: prof.get(k) for k in ("label", "standard", "device", "meas", "parameter", "relative", "stress", "unit")},
           "kinetics": kin, "best_kinetics": best, "runner_up": ranked[1]["kin"] if len(ranked) > 1 else None, "models": models,
           "accel": o["accel"], "params": params, "criterion": dc, "unit": prof.get("unit", ""),
           "V_ref": V_ref, "T_ref": T_ref, "voltages": Vs, "temperatures": Ts, "lots": lot_rows, "worst_lot": worst,
           "use": {"V": float(o["use_V"]), "T": float(o["use_T"]), "mission_s": float(o["mission_s"])},
           "method": o["method"], "classic": classic, "per_device": per_dev, "recovery": rec, "delay_correction": corr,
           "n_devices": len(devs), "n_reached": sum(1 for d in devs if d["D"].max() >= dc), "t_max_s": t_max,
           "level": level, "plot": plot, "warnings": warnings}
    res["checks"] = checks(res, jedec, o, prof)
    return res


def _chk(status, text, item, key):
    return {"status": status, "text": text, "clause": item.get("clause", ""), "key": key, "provisional": item.get("status") != "accepted"}


def checks(res: dict, j: dict, o: dict, prof: dict) -> list[dict]:
    out = []
    std = prof.get("standard", "")
    nv = len(res["voltages"])
    need = j["min_stress_conditions"]["value"]
    out.append(_chk("ok" if nv >= need else "warning", f"Stress conditions: {nv} (minimum {need})", j["min_stress_conditions"], "min_stress_conditions"))
    per = {}
    for d in res["plot"]["devices"]:
        per[(d["lot"], d["V"])] = per.get((d["lot"], d["V"]), 0) + 1
    mn = min(per.values()) if per else 0
    need_n = j["min_devices_per_condition"]["value"]
    out.append(_chk("ok" if mn >= need_n else "warning", f"Sampling plan achieved: {len(per)} conditions × lots, at least {mn} devices each (minimum {need_n})",
                    j["min_devices_per_condition"], "min_devices_per_condition"))
    tmin = min(min(d["t"]) for d in res["plot"]["devices"])
    dec = math.log10(res["t_max_s"] / max(tmin, 1e-9))
    need_d = j["min_decades"]["value"]
    out.append(_chk("ok" if dec >= need_d else "warning", f"Stress time span: {dec:.1f} decades (minimum {need_d})", j["min_decades"], "min_decades"))
    default_crit = float(o["criterion"]) == float(prof.get("criterion", o["criterion"]))
    out.append({"status": "ok" if default_crit else "warning",
                "text": f"Criterion: {o['criterion']:g} {res['unit']} ({'relative' if prof.get('relative') else 'absolute'} drift of {prof.get('parameter')})"
                        + ("" if default_crit else " — changed from the profile, not per JEDEC"),
                "clause": std, "key": "criterion", "provisional": True})
    ext = max((r["extrapolated_decades"] for r in res["lots"]), default=0)
    lim = j["max_extrapolation_decades"]["value"]
    out.append(_chk("warning" if ext > lim else "info", f"Time to criterion at use extrapolated {ext:.1f} decades beyond the longest stress (limit {lim})"
                    + (" — not per JEDEC" if ext > lim else ""), j["max_extrapolation_decades"], "max_extrapolation_decades"))
    out.append({"status": "info", "text": f"Kinetics: {res['kinetics']} (best by AIC: {res['best_kinetics']}, runner-up: {res['runner_up']})",
                "clause": "JEP122H", "key": "kinetics", "provisional": True})
    out.append({"status": "info", "text": f"Fitting: {'global master curve' if res['method'] == 'master' else 'classic per device'}; "
                f"{res['n_reached']} of {res['n_devices']} devices reached the criterion", "clause": std, "key": "method", "provisional": True})
    if res["recovery"]:
        out.append(_chk("info", f"Recovery: {res['recovery']['r_per_decade'] * 100:.1f} % of the drift per decade; "
                        + (f"delay correction ×{res['delay_correction']:.3f}" if res["delay_correction"] != 1 else "no measurement delay given, no correction"),
                        j["bti_measurement_delay"], "bti_measurement_delay"))
    out.append(_chk("info", f"Confidence level {res['level']:.0%} two-sided", j["confidence_level"], "confidence_level"))
    return out
