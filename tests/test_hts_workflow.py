"""The reference workflow "HTS / Stress Voiding": the same devices measured before (t0) and after a
250 °C bake (t168h, written as one file per wafer plus a retest file), compared per device. Its
configuration (a table of parameters with before and after files, difference and criterion) is
checked by the validator; its script runs in the sandbox on the example files, and every change
and pass or fail is checked against the model's true values (examples/hdf5/truth.json, "hts")."""

import copy
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import SECRET
from paillasse.analysis.extract import recipe_curves
from paillasse.app import create_app
from paillasse.config import load_config
from paillasse.workflows.validate import validate

H = {"X-Paillasse-Proxy": SECRET, "X-Remote-User": "alice"}
WF = json.loads((Path(__file__).resolve().parents[1] / "server" / "paillasse" / "workflows" / "reference" / "hts-stress-voiding.json").read_text())
SCRIPT = WF["steps"][0]["script"]
F = "examples/T28LP/M28A/K2804_HTS_"
BEFORE = [F + "t0.h5"]
AFTER = [F + "t168h_W01.h5", F + "t168h_W02.h5", F + "t168h_retest.h5"]
# device in the Edit database key form (lot/W<wafer>/<die>/<device>) for each parameter
DEVICE = {"Vt_cc": "NMOS_W1_L0.1", "Ioff": "NMOS_W1_L0.1", "Cmax": "MOSCAP_100x100", "R": "VIA_M1M2_1000"}
TRUE = {"Vt_cc": "Vt_cc_pct", "Ioff": "Ioff_dec", "Cmax": "Cmax_pct", "R": "R_pct"}
# measurement noise against the model: Vt to 0.5 % (1.4 mV), Ioff to 0.02 decade, C and R to 0.5 %
TOL = {"Vt_cc": 0.5, "Ioff": 0.02, "Cmax": 0.5, "R": 0.5}


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    cfg = load_config(tmp_path_factory.mktemp("root"))
    with TestClient(create_app(cfg, SECRET, tmp_path_factory.mktemp("nodist"))) as c:
        yield c


@pytest.fixture(scope="module")
def hts(truth):
    return truth["hts"]


_n = 0


def loaded(client, files):
    global _n
    _n += 1
    client.post("/api/workspaces", json={"name": f"hts{_n}"}, headers=H)
    s = client.post("/api/workspaces/open", json={"name": f"hts{_n}"}, headers=H).json()["session"]
    r = client.post(f"/api/ws/{s}/load", json={"files": files}, headers=H)
    assert r.status_code == 200, r.text
    return s, r.json()["curves"]


RENAME = {"VIA_M1M2_1k": "VIA_M1M2_1000"}  # the via chain of wafer 2, renamed by mistake after the bake


def comparison(**kw):
    """The default configuration with the rename associated, changed by kw."""
    return {**WF["params"][0]["default"], "devices": dict(RENAME), **kw}


def run(client, s, curves, compare, **params):
    out = client.post(f"/api/ws/{s}/script", json={"code": SCRIPT, "ids": [c["id"] for c in curves],
                                                  "params": {"compare": compare, **params}}, headers=H).json()
    return out


def db_values(out):
    return next(c for c in out["commands"] if c["cmd"] == "db.set")["args"]["values"]


def key(truth_key, param):
    lot, w, die = truth_key.split("/")
    return f"{lot}/W{int(w[1:])}/{die}/{DEVICE[param]}"


def test_the_workflow_and_its_configuration_are_valid():
    assert validate(WF) == []
    cmp = WF["params"][0]
    assert cmp["type"] == "comparison" and WF["inputs"][0]["from_param"] == "compare"
    d = cmp["default"]
    assert d["before"] == BEFORE and d["after"] == AFTER
    assert {r["parameter"]: (r["operation"], r["criterion"]) for r in d["checks"]} == \
        {"Vt_cc": ("% variation", 10), "Ioff": ("decades", 2), "Cmax": ("% variation", 10), "R": ("% variation", 10)}
    bad = copy.deepcopy(WF)
    b = bad["params"][0]["default"]
    b["before"] = "t0.h5"
    b["devices"] = {"A": "X", "B": "X"}
    b["checks"][0]["criterion"] = "ten"
    b["checks"][1]["operation"] = "ratio"
    b["checks"][2]["parameter"] = "Id[0]"
    b["checks"].append(dict(b["checks"][3]))
    b["checks"].append({"parameter": "Id_0", "point": {"meas": "Id(Vg)", "mode": "index", "at": 0.5}})
    b["checks"].append({"parameter": "Id_1", "point": {"meas": "Id(Vg)", "mode": "first"}})
    b["oops"] = 1
    bad["inputs"][0]["from_param"] = "plots"
    errs = "\n".join(validate(bad))
    for e in ["'before' must be a list of texts", "two after names are associated with the same before name",
              "parameter 1: 'criterion' must be a number", "parameter 2: 'operation' is one of % variation, decades",
              "parameter 3: 'parameter' must be a name", "the parameter 'R' is there twice",
              "parameter 6: 'point.at' must be a number (an integer index", "parameter 7: 'point' needs meas and mode",
              "unknown key oops", "'plots', which holds no files"]:
        assert e in errs, e
    bad = copy.deepcopy(WF)
    bad["inputs"][0]["from_param"] = "nope"
    bad["params"][1]["columns"] = [{"name": "x", "type": "number"}]
    errs = "\n".join(validate(bad))
    assert "'nope', which is not declared" in errs and "'group' has columns but is not a table" in errs


def test_the_devices_of_files_without_loading_them(client):
    r = client.post("/api/data/devices", json={"files": BEFORE + AFTER}, headers=H)
    assert r.status_code == 200, r.text
    f = r.json()["files"]
    assert r.json()["measurements"] == {"Id(Vg)": {"x": "Vg", "y": "Id", "secondary": "Vd"}, "C(V)": {"x": "V", "y": "C", "secondary": "f"},
                                        "R": {"x": "I", "y": "V", "secondary": None}}
    assert [len(f[p]["devices"]) for p in BEFORE + AFTER] == [3 * 58, 3 * 29, 3 * 29, 1]
    assert all(v["lot"] == "K2804" for v in f.values())
    names = lambda p: {(d["device"], d["meas"]) for d in f[p]["devices"]}
    assert names(BEFORE[0]) == names(AFTER[0]) == {("NMOS_W1_L0.1", "Id(Vg)"), ("MOSCAP_100x100", "C(V)"), ("VIA_M1M2_1000", "R")}
    assert names(AFTER[1]) == {("NMOS_W1_L0.1", "Id(Vg)"), ("MOSCAP_100x100", "C(V)"), ("VIA_M1M2_1k", "R")}
    d = f[AFTER[2]]["devices"][0]
    assert d == {"wafer": 1, "die": d["die"], "device": "NMOS_W1_L0.1", "meas": "Id(Vg)", "date": "2026-11-29"}
    assert client.post("/api/data/devices", json={"files": ["examples/nope.h5"]}, headers=H).status_code == 404
    assert client.post("/api/data/devices", json={"files": "x"}, headers=H).status_code == 400


def test_example_files_and_extraction_per_file(client):
    files = {f["path"]: f for f in client.get("/api/data/files", headers=H).json()["files"]}
    assert [files[p]["release"] for p in BEFORE + AFTER] == ["t0", "t168h", "t168h", "t168h"]
    assert [files[p].get("part") for p in AFTER] == ["wafer 1", "wafer 2", "retest"]
    _, curves = loaded(client, BEFORE + AFTER)
    # a device measured in two files (before and after) keeps one curve per file for a recipe
    for recipe, n in [("Vt_cc", 2 * 58 + 1), ("Ioff", 2 * 58 + 1), ("Cmax", 2 * 58), ("R", 2 * 58)]:
        assert len(recipe_curves(recipe, curves)) == n, recipe


def test_every_change_and_verdict_matches_the_truth(client, hts):
    s, curves = loaded(client, BEFORE + AFTER)
    out = run(client, s, curves, comparison())
    assert out["ok"], out["error"]
    vals = db_values(out)
    assert all(t["renamed_after"] == ({"VIA_M1M2_1000": "VIA_M1M2_1k"} if "/W02/" in tk else {}) for tk, t in hts.items())
    for tk, t in hts.items():
        for p in DEVICE:
            v = vals[key(tk, p)]
            col = f"HTS_{p}"
            want_fail = p in t["fails"]
            assert v[f"{col}_status"] == ("fail" if want_fail else "pass"), (tk, p, v)
            if t["open_via"] and p == "R":
                assert v[col] > 1e6  # an open chain: R from 1 kΩ to about 1 GΩ
            else:
                assert abs(v[col] - t[TRUE[p]]) < TOL[p], (tk, p, v[col], t[TRUE[p]])
            assert v[f"{col}_before"] is not None and v[f"{col}_after"] is not None
        # HTS_status: the verdict of each device over its own parameters (the MOS: Vt and Ioff)
        for p in DEVICE:
            own = [q for q in DEVICE if DEVICE[q] == DEVICE[p]]
            assert vals[key(tk, p)]["HTS_status"] == ("fail" if any(q in t["fails"] for q in own) else "pass")
    summary = {r["parameter"]: r for r in out["tables"][0]["rows"]}
    expect = {p: sum(p in t["fails"] for t in hts.values()) for p in DEVICE}
    assert {p: r["fail"] for p, r in summary.items()} == expect == {"Vt_cc": 2, "Ioff": 2, "Cmax": 1, "R": 4}
    assert all(r["devices"] == 58 and r["missing"] == 0 for r in summary.values())
    # the device of the retest file: its later measurement is used, the open one of the wafer file is not
    assert summary["Vt_cc"]["remeasured after"] == 1 and summary["Cmax"]["remeasured after"] == 0
    failing = {(r["device"], r["parameter"]) for r in out["tables"][1]["rows"]}
    assert failing == {(key(tk, p), p) for tk, t in hts.items() for p in t["fails"]}
    # one tagged curve per device (its after measurement) and one box plot and one distribution per parameter
    tags = [c["args"] for c in out["commands"] if c["cmd"] == "curves.tag"]
    assert [(t["tag"], len(t["ids"])) for t in tags] == [(f"HTS_{p}", 58) for p in DEVICE]
    after = {c["id"] for c in curves if c["attrs"]["source_file"] in AFTER}
    assert all(set(t["ids"]) <= after for t in tags)
    wins = [c["args"] for c in out["commands"] if c["cmd"] == "window.new"]
    assert [(w["graph"]["type"], w["selection"]) for w in wins] == [(g, f"tag=HTS_{p}") for p in DEVICE for g in ("box", "cdf")]
    assert wins[2]["graph"]["marks"][0] == {"kind": "hline", "value": 2.0, "label": "+2 dec", "criterion": True}
    # tags of an earlier run are removed first (a rerun on other files leaves no stale curves)
    assert [c["cmd"] for c in out["commands"]].count("curves.untag") == 4
    # the association used, with the curves it matched (the 29 via chains of wafer 2)
    assert out["tables"][2]["rows"] == [{"kind": "device", "after": "VIA_M1M2_1k", "before": "VIA_M1M2_1000", "curves": 29}]


def test_without_the_retest_file_the_open_device_is_flagged(client, hts):
    s, curves = loaded(client, BEFORE + AFTER[:2])
    out = run(client, s, curves, comparison(after=AFTER[:2]), plots="box plot")
    assert out["ok"], out["error"]
    retest = next(tk for tk, t in hts.items() if t["retest"])
    v = db_values(out)[key(retest, "Ioff")]
    assert v["HTS_Ioff_status"] == "fail" and v["HTS_Ioff"] < -3  # an open measures ~1e-13 A
    assert v["HTS_Vt_cc_status"] == "missing" and v["HTS_Vt_cc"] is None and v["HTS_status"] == "fail"
    why = {(r["device"], r["parameter"]): r["why"] for r in out["tables"][1]["rows"]}
    assert why[(key(retest, "Vt_cc"), "Vt_cc")] == "extraction failed"
    assert [c["args"]["graph"]["type"] for c in out["commands"] if c["cmd"] == "window.new"] == ["box"] * 4


def test_one_wafer_after_and_unticked_rows(client):
    s, curves = loaded(client, BEFORE + AFTER[:1])
    checks = [dict(r, use=r["parameter"] in ("Cmax", "R")) for r in comparison()["checks"]]
    out = run(client, s, curves, comparison(after=AFTER[:1], checks=checks), plots="distribution", group="wafer")
    assert out["ok"], out["error"]
    summary = {r["parameter"]: r for r in out["tables"][0]["rows"]}
    assert set(summary) == {"Cmax", "R"}
    # wafer 2 was not measured after: its devices are listed, not counted as passing
    assert summary["R"]["missing"] == 29 and summary["R"]["pass"] + summary["R"]["fail"] == 29
    why = {r["why"] for r in out["tables"][1]["rows"] if r["status"] == "missing"}
    assert why == {"not measured after"}


def test_a_renamed_device_left_unassociated_is_missing_on_both_sides(client, hts):
    s, curves = loaded(client, BEFORE + AFTER)
    out = run(client, s, curves, comparison(devices={}))
    assert out["ok"], out["error"]
    summary = {r["parameter"]: r for r in out["tables"][0]["rows"]}
    # wafer 2: 29 via chains measured before only (VIA_M1M2_1000), 29 after only (VIA_M1M2_1k)
    assert summary["R"]["devices"] == 87 and summary["R"]["missing"] == 58 and summary["R"]["pass"] + summary["R"]["fail"] == 29
    why = {}
    for r in out["tables"][1]["rows"]:
        if r["parameter"] == "R" and r["status"] == "missing":
            why.setdefault(r["why"], set()).add(r["device"].rsplit("/", 1)[1])
    assert why == {"not measured after": {"VIA_M1M2_1000"}, "not measured before": {"VIA_M1M2_1k"}}
    assert all(summary[p]["missing"] == 0 for p in ("Vt_cc", "Ioff", "Cmax"))
    assert len(out["tables"]) == 2  # no association used


def test_wafers_associated_and_left_out(client):
    s, curves = loaded(client, BEFORE + AFTER[:1])
    # the after file of wafer 1 taken as wafer 2 (a scribe read wrong): wafer 1 before has no after
    no_cmax = [dict(r, use=r["parameter"] != "Cmax") for r in comparison()["checks"]]
    out = run(client, s, curves, comparison(after=AFTER[:1], wafers={"K2804/W1": "K2804/W2"}, devices={}, skip_devices=["MOSCAP_100x100"]))
    assert not out["ok"] and "Cmax: no curve of the chosen devices" in out["error"]  # its only device is left out
    out = run(client, s, curves, comparison(after=AFTER[:1], wafers={"K2804/W1": "K2804/W2"}, devices={}, skip_devices=["MOSCAP_100x100"],
                                            checks=no_cmax))
    assert out["ok"], out["error"]
    summary = {r["parameter"]: r for r in out["tables"][0]["rows"]}
    assert set(summary) == {"Vt_cc", "Ioff", "R"}
    assert summary["R"]["devices"] == 58 and summary["R"]["missing"] == 29
    assert {r["device"].split("/")[1] for r in out["tables"][1]["rows"] if r["why"] == "not measured after"} == {"W1"}
    assert out["tables"][2]["rows"] == [{"kind": "wafer", "after": "K2804/W1", "before": "K2804/W2", "curves": 29 * 3}]
    # left out: a wafer (before name)
    out = run(client, s, curves, comparison(after=AFTER[:1], devices={}, skip_wafers=["K2804/W2"]))
    assert out["ok"], out["error"]
    # wafer 1 only; without the retest file, the device measured open after has no Vt
    assert {r["parameter"]: (r["devices"], r["missing"]) for r in out["tables"][0]["rows"]} == \
        {"Vt_cc": (29, 1), "Ioff": (29, 0), "Cmax": (29, 0), "R": (29, 0)}


def test_points_of_curves(client):
    import h5py
    import numpy as np
    s, curves = loaded(client, BEFORE + AFTER)
    pt = lambda name, meas, mode, at, sec=None, op="% variation": {"use": True, "parameter": name, "operation": op, "criterion": 10,
                                                                     "point": {"meas": meas, "mode": mode, "at": at, "secondary": sec}}
    checks = [pt("Id_0", "Id(Vg)", "index", 0, "sat", "decades"), pt("Id_last", "Id(Vg)", "index", -1, "lin"),
              pt("Id_at_Vg1p1", "Id(Vg)", "value_at", 1.1, "sat"), pt("Vg_at_1e_7", "Id(Vg)", "x_at", 1e-7, "lin"),
              pt("V_0", "R", "index", 0)]
    out = run(client, s, curves, comparison(checks=checks))
    assert out["ok"], out["error"]
    vals = db_values(out)
    summary = {r["parameter"]: r for r in out["tables"][0]["rows"]}
    assert all(summary[c["parameter"]]["devices"] == 58 for c in checks)
    root = Path(__file__).resolve().parents[1] / "examples" / "hdf5" / "T28LP" / "M28A"
    with h5py.File(root / "K2804_HTS_t0.h5") as f:
        g = f["W01/X+0Y+0/NMOS_W1_L0.1"]
        vg, vd, i = g["Vg"][()], g["Vd"][()], g["Id"][()]
        v = f["W01/X+0Y+0/VIA_M1M2_1000/V"][()]
    k = "K2804/W1/X+0Y+0/NMOS_W1_L0.1"
    sat, lin = vd == vd.max(), vd == vd.min()
    assert vals[k]["HTS_Id_0_before"] == pytest.approx(float(i[sat][0]), rel=1e-6)
    assert vals[k]["HTS_Id_last_before"] == pytest.approx(float(i[lin][-1]), rel=1e-6)
    assert vals[k]["HTS_Id_at_Vg1p1_before"] == pytest.approx(float(i[sat][list(vg[sat]).index(1.1) if 1.1 in vg[sat] else -1]), rel=1e-3)
    j = int(np.argmax(i[lin] > 1e-7))  # x at Id = 100 nA: between the two points around the crossing
    assert vg[lin][j - 1] <= vals[k]["HTS_Vg_at_1e_7_before"] <= vg[lin][j]
    assert vals["K2804/W1/X+0Y+0/VIA_M1M2_1000"]["HTS_V_0_before"] == pytest.approx(float(v[0]), rel=1e-6)
    # a point recipe that does not apply (no such measurement) is explained
    out = run(client, s, curves, comparison(checks=[pt("X_0", "I(t)", "index", 0)]))
    assert not out["ok"] and "X_0: no curve of the chosen devices gives this parameter" in out["error"]


@pytest.mark.parametrize("change, error", [
    (lambda c: c.update(before=[]), "choose the before and the after file(s)"),
    (lambda c: c.update(after=c["after"] + c["before"]), "is both a before and an after file"),
    (lambda c: c.update(before=["examples/T28LP/M28A/K2801_EM_r1.h5"]), "no curves loaded from the before file(s)"),
])
def test_configuration_mistakes_are_explained(client, change, error):
    s, curves = loaded(client, BEFORE + AFTER)
    c = copy.deepcopy(comparison())
    change(c)
    out = run(client, s, curves, c)
    assert not out["ok"] and error in out["error"], out["error"]
    out = run(client, s, curves, comparison(checks=[dict(r, use=False) for r in comparison()["checks"]]))
    assert not out["ok"] and "no parameter is ticked" in out["error"]
