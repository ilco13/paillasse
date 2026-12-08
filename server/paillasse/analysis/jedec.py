"""JEDEC compliance checks. Values and clause numbers only, never the standards' text.
The defaults catalogue lives in config/jedec_defaults.json (status "provisional" until milestone 0b)."""

from __future__ import annotations


def _chk(status: str, text: str, item: dict, key: str) -> dict:
    return {"status": status, "text": text, "clause": item.get("clause", ""), "key": key,
            "provisional": item.get("status") != "accepted"}


def tddb_checks(res: dict, jedec: dict, opts: dict) -> list[dict]:
    j = jedec
    out = []
    nv = len(res["voltages"])
    need = j["min_stress_conditions"]["value"]
    if res.get("mode", "CVS") == "CVS":
        out.append(_chk("ok" if nv >= need else "warning",
                         f"Stress conditions: {nv} voltages (minimum {need})", j["min_stress_conditions"], "min_stress_conditions"))
    nl = len(res["lots"])
    need_l = j["min_lots"]["value"]
    out.append(_chk("ok" if nl >= need_l else "warning", f"Lots: {nl} (minimum {need_l})", j["min_lots"], "min_lots"))
    per = {}
    for r in res["rows"]:  # a condition is a voltage, temperature and area: each is a cell of the plan
        k = (r["lot"], r["V"], r.get("T") if res.get("Ea") else None, r.get("area") if res.get("area_fitted") else None)
        per[k] = per.get(k, 0) + 1
    min_n = min(per.values()) if per else 0
    need_n = j["min_devices_per_condition"]["value"]
    out.append(_chk("ok" if min_n >= need_n else "warning",
                     f"Sampling plan achieved: {len(per)} conditions × lots, at least {min_n} devices each (minimum {need_n})",
                     j["min_devices_per_condition"], "min_devices_per_condition"))
    bc = res.get("beta_check")
    if bc:
        out.append(_chk("ok" if bc["ok"] else "warning",
                         f"Common β across voltages: LR test p = {bc['p']:.3f}" + ("" if bc["ok"] else " — data contradict a common β"),
                         j["common_beta_check"], "common_beta_check"))
    crit_default = not opts.get("criteria")
    out.append(_chk("ok" if crit_default else "warning",
                     "Breakdown criteria: JESD263 defaults (jump, noise, HBD level, compliance)" if crit_default
                     else "Breakdown criteria changed by the user — not per JEDEC", j["breakdown_criteria"], "breakdown_criteria"))
    chosen = res.get("accel")
    out.append(_chk("info", f"Voltage acceleration: {chosen} (best by AIC: {res['best_model']}, runner-up: {res['runner_up']})",
                     j["acceleration_models"], "acceleration_models"))
    if res.get("mode", "CVS") != "CVS":
        what = "charge to breakdown and time at the stress current" if res["mode"] == "CCS" else "breakdown voltage distribution"
        out.append({"status": "info", "text": f"{res['mode']}: single stress condition, no acceleration model; results are the {what}",
                    "clause": "JESD263", "key": "mode", "provisional": True})
        out.append(_chk("info", f"Confidence level {res['level']:.0%} two-sided", j["confidence_level"], "confidence_level"))
        out.append({"status": "info", "text": f"Censored devices (no breakdown before end of test): {sum(1 for r in res['rows'] if not r['failed'])}",
                    "clause": "", "key": "censoring", "provisional": False})
        return out
    vmin, vmax = min(res["voltages"]), max(res["voltages"])
    span = max(vmax - vmin, 1e-9)
    use_v = res["use"]["V"]
    far = (vmin - use_v) / span
    limit = j["max_extrapolation_ratio_V"]["value"] * 10
    out.append(_chk("warning" if far > limit else "info",
                     f"Extrapolation to use voltage {use_v:g} V: {vmin - use_v:.2f} V below the lowest stress ({far:.1f}× the stressed range)"
                     + (" — not per JEDEC" if far > limit else ""), j["max_extrapolation_ratio_V"], "max_extrapolation_ratio_V"))
    lvl = res["level"]
    out.append(_chk("info", f"Confidence level {lvl:.0%} two-sided", j["confidence_level"], "confidence_level"))
    if res.get("area_fitted"):
        txt = (f"Area scaling: Poisson, fitted with each device's area ({', '.join(f'{a:g}' for a in res['areas'])} cm², "
               f"reference {res['area_ref_cm2']:g}) → use {res['use']['area_cm2']:g} cm²")
    elif res['use']['area_cm2']:
        txt = f"Area scaling: Poisson, test {res['use']['area_test_cm2']:g} cm² → use {res['use']['area_cm2']:g} cm²"
    else:
        txt = "Area scaling: none (VBD on the tested area)"
    out.append(_chk("info", txt, j["area_scaling"], "area_scaling"))
    temps = res.get("temperatures") or []
    if res.get("Ea"):
        e = res["Ea"]
        tu = res["use"]["T"]
        out.append({"status": "warning" if tu is not None and tu < min(temps) - 50 else "info",
                    "text": f"Temperature acceleration: Arrhenius, Ea = {e['value']:.3f} eV [{e['ci'][0]:.3f}, {e['ci'][1]:.3f}] from "
                            f"{len(temps)} temperatures ({', '.join(f'{t:g}' for t in temps)} °C) → use {tu:g} °C"
                            + (" — more than 50 °C below the lowest stress temperature" if tu is not None and tu < min(temps) - 50 else ""),
                    "clause": "JEP122H", "key": "temperature", "provisional": True})
    elif temps:
        out.append({"status": "info", "text": f"Temperature: one stress temperature ({temps[0]:g} °C), no temperature acceleration",
                    "clause": "JEP122H", "key": "temperature", "provisional": True})
    cens = sum(1 for r in res["rows"] if not r["failed"])
    out.append({"status": "info", "text": f"Censored devices (no breakdown before end of test): {cens}", "clause": "", "key": "censoring",
                "provisional": False})
    return out
