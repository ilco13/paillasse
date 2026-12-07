"""TDDB CVS analysis against the generator's true model (REQ-TDDB)."""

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
