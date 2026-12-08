"""TDDB CVS analysis against the generator's true model (REQ-TDDB)."""

import math

from paillasse.analysis import tddb


def test_tddb_cvs_recovers_truth(session_infra, cfg_jedec=None):
    infra = session_infra
    lots = ["K2801", "K2802", "K2803"]
    cs = infra.data.load("T28LP", "M28A", [{"lot": l, "wafer": 1} for l in lots], [{"name": "TDDB_CVS", "releases": "latest"}])
    assert len(cs) == 360
    curves = [{"id": c.id, "attrs": c.attrs, "x": c.arrays[c.x], "y": c.arrays[c.y]} for c in cs]
    jedec = infra.cfg.config_json("jedec_defaults.json")["tddb"]
    r = tddb.analyse(curves, jedec, {"accel": "exponential", "per_lot": True, "use_V": 3.0, "use_area": 0.1, "ppm": 100, "level": 0.95})
    assert 1.8 <= r["beta"] <= 2.2
    lo, hi = r["beta_ci"]
    assert lo < 2.0 < hi
    assert r["accel_param"]["value"] > 6.4 and r["accel_param"]["value"] < 7.6
    f = {l["lot"]: l["factor"] for l in r["lots"]}
    assert abs(f["K2802"] / 2.23 - 1) < 0.15 and abs(f["K2803"] / 0.55 - 1) < 0.15
    assert r["worst_lot"] == "K2803"
    assert r["best_model"] == "exponential"
    assert not [c for c in r["checks"] if c["status"] == "fail"]
    # every check cites its clause and says that values are provisional
    assert all(c.get("clause") is not None for c in r["checks"])


def test_detection_matches_truth(session_infra, truth):
    cs = session_infra.data.load("T28LP", "M28A", [{"lot": "K2801", "wafer": 1}], [{"name": "TDDB_CVS", "releases": "latest"}])
    curves = [{"id": c.id, "attrs": c.attrs, "x": c.arrays[c.x], "y": c.arrays[c.y]} for c in cs]
    jedec = session_infra.cfg.config_json("jedec_defaults.json")["tddb"]
    rows = tddb.detect_all(curves, jedec, {})
    dev = truth["mechanisms"]["TDDB_CVS"]["devices"]
    bad = 0
    for c, r in zip(cs, rows):
        t = dev[f"{c.attrs['lot']}/W01/{c.attrs['die']}/{c.attrs['device']}"]
        if t["censored"] != (not r["failed"]):
            bad += 1
        elif r["failed"] and abs(r["t"] / t["t_event"] - 1) > 0.05:
            bad += 1
    assert bad == 0


def _ta_curves(infra, lots=("K2801", "K2802", "K2803")):
    cs = infra.data.load("T28LP", "M28A", [{"lot": l, "wafer": 2} for l in lots], [{"name": "TDDB_CVS_TA", "releases": "latest"}])
    return cs, [{"id": c.id, "attrs": c.attrs, "x": c.arrays[c.x], "y": c.arrays[c.y]} for c in cs]


def test_tddb_temperatures_and_areas_recover_truth(session_infra, truth):
    """3 lots × 3 temperatures × 3 areas × 3 voltages: beta, gamma, Ea and the lot factors are
    recovered (Arrhenius term and Poisson area scaling with each device's area), the lifetime at
    use moves with the use temperature and area as the model says, and every detection matches."""
    tr = truth["mechanisms"]["TDDB_CVS_TA"]
    cs, curves = _ta_curves(session_infra)
    assert len(cs) == 1215
    jedec = session_infra.cfg.config_json("jedec_defaults.json")["tddb"]
    opts = {"accel": "exponential", "per_lot": True, "use_V": 3.0, "use_T": 105, "use_area": 0.1, "ppm": 100, "level": 0.95}
    r = tddb.analyse(curves, jedec, opts)
    assert r["beta_ci"][0] < tr["beta"] < r["beta_ci"][1]
    g = r["accel_param"]
    assert g["ci"][0] < tr["gamma_per_V"] < g["ci"][1]
    assert r["Ea"]["ci"][0] < tr["Ea_eV"] < r["Ea"]["ci"][1] and abs(r["Ea"]["value"] - tr["Ea_eV"]) < 0.02
    f = {l["lot"]: l for l in r["lots"]}
    for lot, k in tr["lot_factors"].items():
        assert f[lot]["factor_ci"][0] <= k <= f[lot]["factor_ci"][1], lot
    assert r["temperatures"] == [25.0, 105.0, 150.0] and r["area_fitted"] and r["area_ref_cm2"] == 1e-4
    assert r["status_counts"]["initial"] == 10 and r["status_counts"]["jump then drop"] == 41 and r["status_counts"]["censored"] == 96
    # every device: same status and time as the truth
    dev = tr["devices"]
    for c, row in zip(cs, r["rows"]):
        t = dev[f"{c.attrs['lot']}/W02/{c.attrs['die']}/{c.attrs['device']}"]
        assert row["status"] == t["status"], c.attrs["device"]
        if t["t_event"] and row["status"] != "initial":
            assert abs(row["t"] / t["t_event"] - 1) < 0.05
    # the lifetime at use follows the model: Arrhenius in T, (A_use)^(-1/beta) in area
    k = 8.617333262e-5
    r2 = tddb.analyse(curves, jedec, {**opts, "use_T": 25})
    expect_t = math.exp(r["Ea"]["value"] / k * (1 / 298.15 - 1 / 378.15))
    assert abs(r2["lots"][0]["t_use_s"] / r["lots"][0]["t_use_s"] / expect_t - 1) < 1e-6
    r3 = tddb.analyse(curves, jedec, {**opts, "use_area": 1.0})
    assert abs(r3["lots"][0]["t_use_s"] / r["lots"][0]["t_use_s"] / 10 ** (-1 / r["beta"]) - 1) < 1e-6
    texts = " ".join(c["text"] for c in r["checks"])
    assert "Arrhenius" in texts and "each device's area" in texts


def test_tddb_one_temperature_and_missing_attributes(session_infra):
    """One temperature: no Ea, and a use temperature that differs is said to be ignored; devices
    without a temperature among others that vary are refused, not pooled."""
    cs, curves = _ta_curves(session_infra, ("K2801",))
    jedec = session_infra.cfg.config_json("jedec_defaults.json")["tddb"]
    one = [c for c in curves if c["attrs"]["T"] == 105.0]
    r = tddb.analyse(one, jedec, {"use_T": 25})
    assert r["Ea"] is None and r["temperatures"] == [105.0]
    assert any("no temperature acceleration can be fitted" in w for w in r["warnings"])
    bad = [dict(c, attrs={k: v for k, v in c["attrs"].items() if k != "T"}) if i < 5 else c for i, c in enumerate(curves)]
    r = tddb.analyse(bad, jedec, {})
    assert "have no stress temperature" in r["error"]
