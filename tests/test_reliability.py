"""EM, degradation (HCI, BTI) and NVM analyses against the generator's true values."""

import math

import pytest

from paillasse.analysis import degradation, em, nvm

LOTS = ["K2801", "K2802", "K2803"]


def _load(infra, plan, lots=LOTS, wafer=1):
    cs = infra.data.load("T28LP", "M28A", [{"lot": l, "wafer": wafer} for l in lots], [{"name": plan, "releases": "latest"}])
    return [{"id": c.id, "attrs": c.attrs, "x": c.arrays[c.x], "y": c.arrays[c.y], "arrays": c.arrays, "xname": c.x, "yname": c.y} for c in cs]


@pytest.fixture(scope="module")
def jedec(session_infra):
    return session_infra.cfg.config_json("jedec_defaults.json")


def test_em_black_law_recovers_truth(session_infra, truth, jedec):
    tr = truth["mechanisms"]["EM"]
    r = em.analyse(_load(session_infra, "EM"), jedec["em"], {})
    p = r["params"]
    for key, true in (("sigma", tr["sigma"]), ("n", tr["n"]), ("Ea", tr["Ea_eV"])):
        lo, hi = p[key]["ci"]
        assert lo <= true <= hi, f"{key}: {p[key]['value']:.3g} [{lo:.3g}, {hi:.3g}] vs {true}"
    f = {l["lot"]: l["factor"] for l in r["lots"]}
    assert abs(f["K2802"] / 2.23 - 1) < 0.1 and abs(f["K2803"] / 0.55 - 1) < 0.1
    assert r["worst_lot"] == "K2803"
    # t50 at the generator's reference condition (2 MA/cm², 300 °C) for the first lot
    o = {"use_j": 2.0, "use_T": 300.0, "lines": 1, "ppm": 5e5}
    r2 = em.analyse(_load(session_infra, "EM"), jedec["em"], o)
    t50 = next(l for l in r2["lots"] if l["lot"] == "K2801")["t_use_h"]
    assert abs(t50 / tr["t50_ref_h"] - 1) < 0.1
    assert all(c.get("clause") for c in r["checks"] if c["key"] != "censoring")


def test_em_detection_matches_truth(session_infra, truth, jedec):
    import numpy as np
    dev = truth["mechanisms"]["EM"]["devices"]
    for c in _load(session_infra, "EM", ["K2801"]):
        a = c["attrs"]
        d = em.detect(np.asarray(c["x"]), np.asarray(c["y"]), 10.0, 10.0)
        assert d["failed"]
        assert abs(d["t"] / dev[f"{a['lot']}/W01/{a['die']}/{a['device']}"]["tf_true"] - 1) < 0.05


def test_em_manual_override_and_fixed_parameters(session_infra, jedec):
    cv = _load(session_infra, "EM", ["K2801"])
    first = cv[0]["id"]
    r = em.analyse(cv, jedec["em"], {"overrides": {first: {"t": 5000.0, "failed": False}}, "fit_Ea": False, "Ea": 0.85})
    row = next(x for x in r["rows"] if x["id"] == first)
    assert row["manual"] and not row["failed"]
    assert not r["params"]["Ea"]["fitted"] and r["params"]["Ea"]["value"] == 0.85


def test_hci_master_curve_recovers_truth(session_infra, truth, jedec):
    tr = truth["mechanisms"]["HCI"]
    profiles = session_infra.cfg.config_json("degradation_profiles.json")
    r = degradation.analyse(_load(session_infra, "HCI"), profiles, jedec["degradation"], {"profile": "HCI_NMOS"})
    assert r["kinetics"] == "power" and r["best_kinetics"] == "power"
    assert abs(r["params"]["n"]["value"] / tr["n"] - 1) < 0.03
    lo, hi = r["params"]["B (V)"]["ci"]
    assert lo <= tr["B_V"] <= hi
    # time to 10 % at the reference stress (2 V) for the first lot ≈ tau_ref
    r2 = degradation.analyse(_load(session_infra, "HCI"), profiles, jedec["degradation"], {"profile": "HCI_NMOS", "use_V": 2.0})
    tau = next(l for l in r2["lots"] if l["lot"] == "K2801")["t_use_s"]
    assert abs(math.log(tau / tr["tau_ref_s"])) < 0.25
    f = {l["lot"]: l["factor"] for l in r["lots"]}
    assert abs(math.log(f["K2802"] / 2.23)) < 0.15 and abs(math.log(f["K2803"] / 0.55)) < 0.15
    # extrapolation to use voltage is flagged
    assert any(c["key"] == "max_extrapolation_decades" and c["status"] == "warning" for c in r["checks"])


def test_bti_kinetics_acceleration_and_recovery(session_infra, truth, jedec):
    tr = truth["mechanisms"]["BTI"]
    profiles = session_infra.cfg.config_json("degradation_profiles.json")
    r = degradation.analyse(_load(session_infra, "BTI"), profiles, jedec["degradation"], {"profile": "NBTI"})
    assert abs(r["params"]["n"]["value"] - tr["n"]) < 0.01
    assert abs(r["params"]["γ (on the drift, 1/V)"]["value"] - tr["gamma_per_V"]) < 0.15
    assert abs(r["recovery"]["r_per_decade"] - tr["recovery_frac_per_dec"]) < 0.005
    # a measurement delay shortens the corrected lifetime
    r2 = degradation.analyse(_load(session_infra, "BTI"), profiles, jedec["degradation"], {"profile": "NBTI", "delay_s": 0.01})
    assert r2["delay_correction"] > 1
    assert r2["lots"][0]["t_use_s"] < r["lots"][0]["t_use_s"]


def test_bti_negative_shifts_and_missing_points(session_infra, jedec):
    """PMOS NBTI shifts come negative from real testers, and a sweep can miss a point: both give
    the same analysis as the clean, positive data."""
    import copy

    import numpy as np

    profiles = session_infra.cfg.config_json("degradation_profiles.json")
    base = _load(session_infra, "BTI")
    ref = degradation.analyse(base, profiles, jedec["degradation"], {"profile": "NBTI"})
    neg = copy.deepcopy(base)
    for c in neg:
        c["arrays"]["dVt"] = -np.asarray(c["arrays"]["dVt"], float)
    a = np.array(neg[0]["arrays"]["dVt"], float)
    a[5] = np.nan
    neg[0]["arrays"]["dVt"] = a
    r = degradation.analyse(neg, profiles, jedec["degradation"], {"profile": "NBTI"})
    assert r["n_devices"] == ref["n_devices"]
    assert abs(r["params"]["n"]["value"] - ref["params"]["n"]["value"]) < 0.005
    assert abs(math.log10(r["lots"][0]["t_use_s"] / ref["lots"][0]["t_use_s"])) < 0.1
    assert abs(r["recovery"]["r_per_decade"] - ref["recovery"]["r_per_decade"]) < 0.002


def test_nvm_endurance_and_retention(session_infra, truth, jedec):
    tr = truth["mechanisms"]["NVM"]
    r = nvm.analyse(_load(session_infra, "NVM", ["K2801"]), jedec["nvm"], {})
    e, t = r["endurance"], r["retention"]
    for s, slope in e["state_slope_per_decade"].items():
        assert abs(abs(slope) - tr["endurance_window_close_V_per_dec"]) < 0.01, s
    assert e["limit"]["extrapolated"]  # beyond the tested cycles: labelled not per JEDEC
    assert any("not per JEDEC" in c["text"] for c in r["checks"])
    lo, hi = t["Ea"]["ci"]
    assert lo - 0.02 <= tr["retention_Ea_eV"] <= hi + 0.02
    assert all(c["provisional"] for c in r["checks"])  # NVM standards are under review


def test_nvm_cells_with_their_own_checkpoints():
    """Cells measured at different cycle counts: each value is reported at its own count (it was
    read by position, so a cell measured at 1 and 1000 cycles had its 1000-cycle value at 10)."""
    import numpy as np

    def cell(i, cyc, prog, era=None):
        a = {"cycles": np.array(cyc, float), "Vt_prog": np.array(prog, float)}
        if era is not None:
            a["Vt_erase"] = np.array(era, float)
        return {"id": i, "xname": "cycles", "attrs": {"cell": i, "lot": "K"}, "arrays": a}

    cs = [cell("a", [1, 10, 100, 1000], [5, 5, 5, 5], [1, 1, 1, 1]), cell("b", [1, 1000], [5, 3], [1, 1]),
          cell("c", [1, 10], [5, 5])]  # c has no erase state: no window
    r = nvm.endurance(cs, {"read_mode": "voltage", "window_min": 3.0, "level": 0.9, "cycles_target": 1e4})
    by = {row["cycles"]: row for row in r["checkpoints"]}
    assert r["n_cells"] == 2
    assert by[10.0]["window"]["N"] == 1 and by[10.0]["fail_bits"] == 0
    assert by[1000.0]["window"]["N"] == 2 and by[1000.0]["window"]["min"] == 2.0 and by[1000.0]["fail_bits"] == 1
    assert by[10.0]["Vt_prog"]["N"] == 2  # c's states still count per state


def test_nvm_retention_same_cell_number_in_two_lots(session_infra):
    """Cell numbers repeat across lots (and wafers, dies): each physical cell has its own V0. A
    second lot of the same cells, 0.3 V higher, must not change the slope or Ea."""
    import copy

    import numpy as np

    jd = session_infra.cfg.config_json("jedec_defaults.json")["nvm"]
    cs = [c for c in _load(session_infra, "NVM", ["K2801"]) if c["attrs"].get("bake_T") is not None]
    ref = nvm.analyse(cs, jd, {})["retention"]
    other = copy.deepcopy(cs)
    for c in other:
        c["attrs"] = {**c["attrs"], "lot": "K9999"}
        c["id"] = c["id"] + "-2"
        c["arrays"][c["yname"]] = np.asarray(c["arrays"][c["yname"]], float) + 0.3
    r = nvm.analyse(cs + other, jd, {})["retention"]
    assert r["n_cells"] == 2 * ref["n_cells"]
    assert abs(r["a_V_per_decade"] - ref["a_V_per_decade"]) < 1e-3
    assert abs(r["Ea"]["value"] - ref["Ea"]["value"]) < 1e-3


def test_em_detection_skips_missing_readouts():
    """A missing readout (NaN) is skipped: a missing first readout must not turn a failed line into
    a survivor, and a missing readout before the failure must not give a NaN time."""
    import numpy as np

    t = np.logspace(0, 3, 20)
    r = np.full(20, 100.0)
    r[12:] = 115
    ref = em.detect(t, r, 10, 10)
    for i in (0, 11):
        rr = r.copy()
        rr[i] = np.nan
        e = em.detect(t, rr, 10, 10)
        assert e["failed"] and math.isfinite(e["t"]) and t[10] <= e["t"] <= t[12], (i, e)
    assert ref["failed"] and abs(em.detect(t, r, 10, 10)["t"] - ref["t"]) < 1e-9
    tt = t.copy()
    tt[-1] = np.nan
    e = em.detect(tt, np.full(20, 100.0), 10, 10)
    assert not e["failed"] and e["t"] == t[-2]  # censored at the last real readout
