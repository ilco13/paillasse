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


def run(client, s, curves, checks, **params):
    out = client.post(f"/api/ws/{s}/script", json={"code": SCRIPT, "ids": [c["id"] for c in curves],
                                                  "params": {"checks": checks, **params}}, headers=H).json()
    return out


def db_values(out):
    return next(c for c in out["commands"] if c["cmd"] == "db.set")["args"]["values"]


def key(truth_key, param):
    lot, w, die = truth_key.split("/")
    return f"{lot}/W{int(w[1:])}/{die}/{DEVICE[param]}"


def test_the_workflow_and_its_configuration_are_valid():
    assert validate(WF) == []
    table = WF["params"][0]
    assert table["type"] == "table" and [c["type"] for c in table["columns"]] == ["boolean", "choice", "files", "files", "choice", "number"]
    assert {r["parameter"]: (r["operation"], r["criterion"]) for r in table["default"]} == \
        {"Vt_cc": ("% variation", 10), "Ioff": ("decades", 2), "Cmax": ("% variation", 10), "R": ("% variation", 10)}
    bad = copy.deepcopy(WF)
    bad["params"][0]["default"][0]["criterion"] = "ten"
    bad["params"][0]["default"][0]["before"] = "t0.h5"
    bad["params"][0]["columns"].append({"name": "use", "type": "choice"})
    bad["inputs"][0]["from_param"] = "plots"
    errs = "\n".join(validate(bad))
    for e in ["row 1 'criterion': must be a number", "row 1 'before': must be a list of file paths", "column 'use' twice",
              "column 'use' is a choice without choices", "'plots', which holds no files"]:
        assert e in errs
    bad = copy.deepcopy(WF)
    bad["inputs"][0]["from_param"] = "nope"
    bad["params"][1]["columns"] = [{"name": "x", "type": "number"}]
    errs = "\n".join(validate(bad))
    assert "'nope', which is not declared" in errs and "'group' has columns but is not a table" in errs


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
    out = run(client, s, curves, WF["params"][0]["default"])
    assert out["ok"], out["error"]
    vals = db_values(out)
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


def test_without_the_retest_file_the_open_device_is_flagged(client, hts):
    s, curves = loaded(client, BEFORE + AFTER[:2])
    rows = [dict(r, after=AFTER[:2]) for r in WF["params"][0]["default"]]
    out = run(client, s, curves, rows, plots="box plot")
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
    rows = [dict(r, after=AFTER[:1], use=r["parameter"] in ("Cmax", "R")) for r in WF["params"][0]["default"]]
    out = run(client, s, curves, rows, plots="distribution", group="wafer")
    assert out["ok"], out["error"]
    summary = {r["parameter"]: r for r in out["tables"][0]["rows"]}
    assert set(summary) == {"Cmax", "R"}
    # wafer 2 was not measured after: its devices are listed, not counted as passing
    assert summary["R"]["missing"] == 29 and summary["R"]["pass"] + summary["R"]["fail"] == 29
    why = {r["why"] for r in out["tables"][1]["rows"] if r["status"] == "missing"}
    assert why == {"not measured after"}


@pytest.mark.parametrize("change, error", [
    (lambda r: r.update(before=[]), "choose the before and the after file(s)"),
    (lambda r: r.update(after=r["after"] + r["before"]), "is both a before and an after file"),
    (lambda r: r.update(before=["examples/T28LP/M28A/K2801_EM_r1.h5"]), "no curves loaded from the before file(s)"),
])
def test_configuration_mistakes_are_explained(client, change, error):
    s, curves = loaded(client, BEFORE + AFTER)
    rows = copy.deepcopy(WF["params"][0]["default"])
    change(rows[1])
    out = run(client, s, curves, rows)
    assert not out["ok"] and error in out["error"] and "row 2 (Ioff)" in out["error"], out["error"]
    out = run(client, s, curves, [dict(r, use=False) for r in rows])
    assert not out["ok"] and "no parameter is ticked" in out["error"]
