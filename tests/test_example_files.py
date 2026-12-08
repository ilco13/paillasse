"""The example HDF5 files, loaded the way the app loads them (Load data › Files, through the HTTP
API), for every use case: Id–Vg at several drain voltages and the parameters extracted from them
(Vt, SS, Ion, Ioff, DIBL), box plots, wafer maps and distributions of those parameters, Id–Vd,
C(V), TDDB, EM, HCI, BTI, NVM, voltage ramps; sets spread over several files; uploads.
Every value is checked against the model's true values (examples/hdf5/truth.json)."""

import io
import json
import math
import shutil
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi.testclient import TestClient

from conftest import EXAMPLES, SECRET, truth_key
from paillasse.analysis.extract import recipe_curves
from paillasse.app import create_app
from paillasse.config import load_config

H = {"X-Paillasse-Proxy": SECRET, "X-Remote-User": "alice"}
M28A = "examples/T28LP/M28A"
LOTS = ["K2801", "K2802", "K2803"]


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    cfg = load_config(tmp_path_factory.mktemp("root"))
    with TestClient(create_app(cfg, SECRET, tmp_path_factory.mktemp("nodist"))) as c:
        c.cfg = cfg
        yield c


@pytest.fixture(scope="module")
def files(client) -> list[dict]:
    return client.get("/api/data/files", headers=H).json()["files"]


_n = 0


def session(client) -> str:
    global _n
    _n += 1
    client.post("/api/workspaces", json={"name": f"ex{_n}"}, headers=H)
    return client.post("/api/workspaces/open", json={"name": f"ex{_n}"}, headers=H).json()["session"]


def load(client, s, paths) -> list[dict]:
    r = client.post(f"/api/ws/{s}/load", json={"files": paths}, headers=H)
    assert r.status_code == 200, r.text
    return r.json()["curves"]


def pick(files, plan=None, lot=None, release=None, folder=M28A) -> list[str]:
    return [f["path"] for f in files if f["path"].startswith(folder + "/") and (plan is None or f.get("test_plan") == plan)
            and (lot is None or f.get("lot") == lot) and (release is None or f.get("release") == release)]


# ---------------------------------------------------------------- the files themselves

def test_examples_match_the_script_that_made_them():
    r = subprocess.run([sys.executable, str(Path(__file__).resolve().parents[1] / "scripts" / "make_example_data.py"), "--check"],
                       capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stdout + r.stderr


def test_every_example_file_is_listed_with_what_it_holds(files):
    on_disk = sorted(p.relative_to(EXAMPLES).as_posix() for p in EXAMPLES.rglob("*.h5"))
    listed = sorted(f["path"].removeprefix("examples/") for f in files if f["path"].startswith("examples/"))
    assert listed == on_disk and len(on_disk) >= 30
    assert not [f for f in files if "error" in f]
    for f in files:
        assert f["source"] == "examples" and f["technology"] and f["lot"] and f["test_plan"] and f["release"]
        assert f["n_devices"] == sum(f["meas"].values()) > 0 and f["size"] > 0 and f["wafers"]
    pm = next(f for f in files if f["path"] == f"{M28A}/K2802_PARAM_MOS_r1.h5")
    assert set(pm["meas"]) == {"Id(Vg)", "Id(Vd)", "C(V)", "R", "I(V)"} and pm["wafers"] == ["1", "2"]
    assert pm["comments"]["2"].startswith("split=HVT")


def test_sets_spread_over_several_files_are_marked(files):
    parts = defaultdict(list)
    for f in files:
        if f["part"]:
            parts[(f["lot"], f["test_plan"], f["release"])].append(f["part"])
    assert sorted(parts) == [("K2801", "BTI", "r1"), ("K2801", "PARAM_MOS", "r1"), ("K2801", "TDDB_CVS_TA", "r1"),
                             ("K2802", "TDDB_CVS", "r1"), ("K2802", "TDDB_CVS_TA", "r1"), ("K2803", "EM", "r1"),
                             ("K2803", "TDDB_CVS_TA", "r1"), ("K2804", "HTS", "t168h")]
    for lot in ("K2801", "K2802", "K2803"):  # one file per oven temperature
        assert sorted(parts[(lot, "TDDB_CVS_TA", "r1")]) == ["temperature 105C", "temperature 150C", "temperature 25C"]
    assert sorted(parts[("K2802", "TDDB_CVS", "r1")]) == ["voltage 3.6V", "voltage 3.8V", "voltage 4.0V"]
    assert sorted(parts[("K2801", "PARAM_MOS", "r1")]) == ["wafer 1", "wafer 2"]
    assert sorted(parts[("K2804", "HTS", "t168h")]) == ["retest", "wafer 1", "wafer 2"]


# ---------------------------------------------------------------- loading files

def test_parts_load_like_one_file_and_like_by_lot(client, files):
    s = session(client)
    parts = pick(files, "TDDB_CVS", "K2802")
    assert len(parts) == 3
    each = [load(client, s, [p]) for p in parts]
    assert [len(c) for c in each] == [40, 40, 40]
    together = load(client, s, parts)
    assert {c["id"] for c in together} == {c["id"] for part in each for c in part} and len(together) == 120
    assert {c["attrs"]["V_stress"] for c in together} == {3.6, 3.8, 4.0}
    by_lot = client.post(f"/api/ws/{s}/load", json={"technology": "T28LP", "maskset": "M28A", "wafers": [{"lot": "K2802", "wafer": "1"}],
                                                    "test_plans": [{"name": "TDDB_CVS", "releases": "latest"}]}, headers=H).json()["curves"]
    assert {c["id"] for c in by_lot} == {c["id"] for c in together}
    # By lot, latest release per wafer, PARAM_MOS of K2801: wafer 1 only in r1 (its own file), wafers 2-3 in r2
    r = client.post(f"/api/ws/{s}/load", json={"technology": "T28LP", "maskset": "M28A", "wafers": [{"lot": "K2801", "wafer": w} for w in "123"],
                                               "test_plans": [{"name": "PARAM_MOS", "releases": "latest"}]}, headers=H).json()["curves"]
    got = {(c["attrs"]["wafer"], c["attrs"]["release"], c["attrs"]["source_file"].rsplit("/", 1)[1]) for c in r}
    assert got == {(1, "r1", "K2801_PARAM_MOS_r1_W01.h5"), (2, "r2", "K2801_PARAM_MOS_r2.h5"), (3, "r2", "K2801_PARAM_MOS_r2.h5")}


def test_files_from_several_folders_and_bad_paths(client, files):
    s = session(client)
    paths = pick(files, "PARAM_MOS", "H4001", "r1", "examples/T40HV/M40A") + pick(files, "RAMP", "K2801")
    cs = load(client, s, paths)
    assert {c["attrs"]["technology"] for c in cs} == {"T28LP", "T40HV"}
    # the 5 V technology: Id–Vg at Vd = 0.1, 2.5, 5 V
    assert {c["attrs"]["Vd"] for c in cs if c["attrs"]["meas"] == "Id(Vg)"} == {0.1, 2.5, 5.0}
    for bad in ["examples/../../etc/passwd", "examples/T28LP/nope.h5", "data/../examples/T28LP/M28A/K2801_RAMP_r1.h5", "/etc/passwd"]:
        assert client.post(f"/api/ws/{s}/load", json={"files": [bad]}, headers=H).status_code == 404, bad


def test_foreign_lab_file_names_and_units(client, files):
    s = session(client)
    cs = load(client, s, pick(files, "LABX_IDVG"))
    assert len(cs) == 8
    a = cs[0]["attrs"]
    assert a["meas"] == "Id(Vg)" and a["Vd"] == 0.05 and "IDRAIN" not in a  # VDRAIN attribute read as Vd
    assert "Id:mA->A" in a["converted_units"]


def test_upload_checks_files_and_adds_them_to_the_data_folder(client, files, tmp_path):
    src = EXAMPLES / "T28LP" / "M28A" / "K2801_HCI_r1.h5"
    up = lambda name, content: client.post("/api/data/upload", files=[("files", (name, content, "application/x-hdf5"))], headers=H).json()  # noqa: E731
    r = up("my lab/../HCI run 1.h5", src.read_bytes())
    assert r["errors"] == [] and r["added"] == ["data/uploads/alice/HCI_run_1.h5"]
    assert up("HCI run 1.h5", src.read_bytes())["added"] == ["data/uploads/alice/HCI_run_1_2.h5"]  # never overwrites
    bad = up("notes.h5", b"not an HDF5 file")
    assert bad["added"] == [] and "not a readable HDF5" in bad["errors"][0]["error"]
    empty = tmp_path / "empty.h5"
    with h5py.File(empty, "w") as f:
        f.create_group("W01")
    assert "no wafer group with measurements" in up("empty.h5", empty.read_bytes())["errors"][0]["error"]
    old = client.cfg.server.get("upload_limit_mb")
    client.cfg.server["upload_limit_mb"] = 0  # the server enforces the limit, not only the browser
    try:
        assert "larger than the 0 MB limit" in up("big.h5", src.read_bytes())["errors"][0]["error"]
    finally:
        if old is None:
            client.cfg.server.pop("upload_limit_mb")
        else:
            client.cfg.server["upload_limit_mb"] = old
    listed = {f["path"]: f for f in client.get("/api/data/files", headers=H).json()["files"]}
    assert listed["data/uploads/alice/HCI_run_1.h5"]["source"] == "data" and "data/uploads/alice/notes.h5" not in listed
    assert not list((client.cfg.hdf5_dir / "uploads" / "alice").glob("*.part"))
    s = session(client)
    cs = load(client, s, ["data/uploads/alice/HCI_run_1.h5"])
    assert len(cs) == 15 and cs[0]["attrs"]["source_file"] == "data/uploads/alice/HCI_run_1.h5"
    # the workspace notices when a file it loaded has gone
    (client.cfg.hdf5_dir / "uploads" / "alice" / "HCI_run_1.h5").unlink()
    client.post(f"/api/ws/{s}/close", headers=H)
    o = client.post("/api/workspaces/open", json={"name": f"ex{_n}"}, headers=H).json()
    assert {"path": "data/uploads/alice/HCI_run_1.h5", "problem": "missing"} in o["changed_sources"]
    client.post("/api/catalog/rescan", json={}, headers=H)


# ---------------------------------------------------------------- Id–Vg and what is extracted from it

@pytest.fixture(scope="module")
def param(client, files):
    """Every PARAM_MOS file of the three lots (both releases), and the extraction of every recipe."""
    s = session(client)
    curves = load(client, s, pick(files, "PARAM_MOS"))
    ext = {}
    for recipe in ("Vt_cc", "Vt_maxgm", "SS", "Ion", "Ioff"):
        ids = recipe_curves(recipe, curves)
        r = client.post(f"/api/ws/{s}/extract", json={"recipe": recipe, "ids": ids}, headers=H).json()
        ext[recipe] = {row["id"]: row for row in r["rows"]}
    return {"session": s, "curves": curves, "by_id": {c["id"]: c for c in curves}, "ext": ext}


def _vs_truth(param, truth, recipe, name, rel=False):
    errs = []
    for cid, row in param["ext"][recipe].items():
        k = truth_key(param["by_id"][cid]["attrs"])
        if k in truth["bad"]:
            continue
        assert row["value"] is not None, f"{recipe} missing on {k}: {row['reason']}"
        t = truth["devices"][k][name]
        errs.append(abs(row["value"] - t) / abs(t) if rel else abs(row["value"] - t))
    assert len(errs) > 500
    return np.array(errs)


def test_idvg_has_three_drain_voltages_per_device(param):
    by_dev = defaultdict(set)
    for c in param["curves"]:
        a = c["attrs"]
        if a["meas"] == "Id(Vg)":
            by_dev[(a["lot"], a["wafer"], a["die"], a["device"], a["release"])].add(a["Vd"])
    assert len(by_dev) > 1500 and all(v == {0.1, 0.55, 1.1} for v in by_dev.values())


def test_extracted_parameters_match_truth(param, truth):
    e = _vs_truth(param, truth, "Vt_cc", "Vt_cc")
    assert e.max() <= 0.002
    e = _vs_truth(param, truth, "Vt_maxgm", "Vt_maxgm")
    assert e.max() <= 0.010 and e.mean() <= 0.003
    assert _vs_truth(param, truth, "SS", "SS_mV_dec", rel=True).max() <= 0.025
    assert _vs_truth(param, truth, "Ion", "Ion", rel=True).max() <= 0.015
    assert np.median(_vs_truth(param, truth, "Ioff", "Ioff", rel=True)) <= 0.02


def test_dibl_from_two_drain_voltages(client, param, truth):
    """Vt at the saturation drain voltage, from the same devices: DIBL = ΔVt / ΔVd."""
    s = param["session"]
    sat = [c["id"] for c in param["curves"] if c["attrs"]["meas"] == "Id(Vg)" and c["attrs"]["Vd"] == 1.1]
    rows = client.post(f"/api/ws/{s}/extract", json={"recipe": "Vt_cc", "ids": sat}, headers=H).json()["rows"]
    lin = {truth_key(param["by_id"][cid]["attrs"]): r["value"] for cid, r in param["ext"]["Vt_cc"].items()}
    errs = []
    for r in rows:
        k = truth_key(param["by_id"][r["id"]]["attrs"])
        if k in truth["bad"]:
            continue
        dibl = 1000 * (lin[k] - r["value"]) / (1.1 - 0.1)
        errs.append(abs(dibl - truth["devices"][k]["DIBL_mV_per_V"]))
    assert len(errs) > 500 and max(errs) < 2.0  # mV/V


def _vt_table(param, truth):
    """Vt_cc per device, as an extraction window's table: the attributes a graph groups by."""
    out = []
    for cid, row in param["ext"]["Vt_cc"].items():
        a = param["by_id"][cid]["attrs"]
        if truth_key(a) in truth["bad"] or row["value"] is None:
            continue
        out.append({**a, "Vt": row["value"], "r2": a["die_x"] ** 2 + a["die_y"] ** 2})
    return out


def test_box_plot_by_split(param, truth):
    """Box plot of Vt grouped by the process split (from the wafer comment): HVT is 40 mV above REF."""
    rows = [r for r in _vt_table(param, truth) if r["L"] == 0.1 and r["release"] == "r1" and r["device"] == "NMOS_W1_L0.1"]
    by = defaultdict(list)
    for r in rows:
        by[r["split"]].append(r["Vt"])
    assert set(by) == {"REF", "HVT"} and min(len(v) for v in by.values()) > 50
    d = np.median(by["HVT"]) - np.median(by["REF"])
    assert abs(d - 0.040) < 0.006, d
    q1, q3 = np.percentile(by["REF"], [25, 75])
    assert 0 < q3 - q1 < 0.02  # a box, not a line


def test_wafer_map_shows_the_radial_bowl(client, param, truth):
    """Wafer map of Vt: every die sits on the maskset's grid, and Vt rises with r² as the model says."""
    g = client.get("/api/geometry/M28A", headers=H).json()["geometry"]
    r_max = g["diameter_mm"] / 2
    rows = [r for r in _vt_table(param, truth) if r["device"] == "NMOS_W1_L0.5"]
    for r in rows:
        x = r["die_x"] * g["die_w_mm"] + g["offset_x_mm"]
        y = r["die_y"] * g["die_h_mm"] + g["offset_y_mm"]
        assert math.hypot(x, y) < r_max
    # Vt = wafer offset + b·r²: fit per (lot, wafer, release) offsets and one slope
    groups = sorted({(r["lot"], r["wafer"], r["release"]) for r in rows})
    A = np.zeros((len(rows), len(groups) + 1))
    for i, r in enumerate(rows):
        A[i, groups.index((r["lot"], r["wafer"], r["release"]))] = 1
        A[i, -1] = r["r2"]
    b = np.linalg.lstsq(A, np.array([r["Vt"] for r in rows]), rcond=None)[0][-1]
    assert abs(b - 0.004 / 9) < 0.00006, b  # V per die²
    assert len({(r["die_x"], r["die_y"]) for r in rows}) == 29  # the maskset's 29 dies (a few bad devices left out)


def test_distributions_follow_pelgrom(param, truth):
    """Distribution of Vt per geometry, without wafer offsets and the radial bowl: the spread is the
    mismatch, A_vt / sqrt(2·W·L) with A_vt = 3 mV·µm, so smaller devices spread more."""
    rows = _vt_table(param, truth)
    sig = {}
    for dev, (w, l) in {"NMOS_W1_L0.5": (1, 0.5), "NMOS_W1_L0.1": (1, 0.1), "NMOS_W1_L0.06": (1, 0.06)}.items():
        rs = [r for r in rows if r["device"] == dev]
        groups = sorted({(r["lot"], r["wafer"], r["release"]) for r in rs})
        A = np.zeros((len(rs), len(groups) + 1))
        for i, r in enumerate(rs):
            A[i, groups.index((r["lot"], r["wafer"], r["release"]))] = 1
            A[i, -1] = r["r2"]
        y = np.array([r["Vt"] for r in rs])
        res = y - A @ np.linalg.lstsq(A, y, rcond=None)[0]
        sig[dev] = res.std(ddof=len(groups) + 1)
        expected = 0.003 / math.sqrt(2 * w * l)
        assert abs(sig[dev] / expected - 1) < 0.2, (dev, sig[dev], expected)
        # normal: the quantiles of the residuals follow a straight line on a normal probability plot
        from scipy import stats
        r = stats.probplot(res, dist="norm")[1][2]
        assert r > 0.99, (dev, r)
    assert sig["NMOS_W1_L0.06"] > sig["NMOS_W1_L0.1"] > sig["NMOS_W1_L0.5"]


def test_matched_pair_mismatch(param, truth):
    """The A/B pair on each die: the difference cancels the wafer and the bowl, σ(ΔVt) = A_vt/sqrt(W·L)."""
    vt = {}
    for r in _vt_table(param, truth):
        if r["device"].startswith("NMOS_W1_L0.1_P"):
            vt.setdefault((r["lot"], r["wafer"], r["die"], r["release"]), {})[r["side"]] = r["Vt"]
    d = np.array([v["A"] - v["B"] for v in vt.values() if len(v) == 2])
    assert len(d) > 300 and abs(d.std() / (0.003 / math.sqrt(0.1)) - 1) < 0.15 and abs(d.mean()) < 0.001


def test_idvd_and_cv_and_other_structures(param):
    by = defaultdict(list)
    for c in param["curves"]:
        by[c["attrs"]["meas"]].append(c)
    vgs = {c["attrs"]["Vg"] for c in by["Id(Vd)"]}
    assert vgs == {0.6, 0.9, 1.2}
    assert {c["attrs"]["f"] for c in by["C(V)"]} == {1e4, 1e5}
    assert all(c["attrs"]["secondary"] == "f" for c in by["C(V)"])
    assert by["R"] and by["I(V)"]


def test_curve_arrays_cv_and_idvd(client, param):
    """Arrays of a die: C(V) accumulation ≈ Cox, inversion only at low frequency; Id(Vd) rises with Vg."""
    s = param["session"]
    die = next(c["attrs"] for c in param["curves"] if c["attrs"]["meas"] == "C(V)")
    pick_ = [c for c in param["curves"] if all(c["attrs"].get(k) == die[k] for k in ("lot", "wafer", "die", "release"))
             and c["attrs"]["meas"] in ("C(V)", "Id(Vd)")]
    arrays = _arrays(client, s, [c["id"] for c in pick_])
    cv = {c["attrs"]["f"]: arrays[c["id"]] for c in pick_ if c["attrs"]["meas"] == "C(V)"}
    for f, a in cv.items():
        assert len(a["V"]) == 41 and abs(a["C"][0] / 2.0e-12 - 1) < 0.03, f  # accumulation at -2 V
    assert cv[1e4]["C"][-1] > 1.5 * cv[1e5]["C"][-1]  # inversion layer answers at 10 kHz, not at 100 kHz
    idvd = sorted((c["attrs"]["Vg"], arrays[c["id"]]) for c in pick_ if c["attrs"]["meas"] == "Id(Vd)")
    at_vdd = [a["Id"][-1] for _, a in idvd]
    assert at_vdd == sorted(at_vdd) and at_vdd[0] > 0


def _arrays(client, s, ids) -> dict:
    import struct
    b = client.post(f"/api/ws/{s}/arrays", json={"ids": ids}, headers=H).content
    n = struct.unpack("<I", b[:4])[0]
    index = json.loads(b[4:4 + n])
    data = np.frombuffer(b[4 + n:], dtype="<f8")
    out = defaultdict(dict)
    for cid, name, off, size in index:
        out[cid][name] = data[off:off + size]
    return out


# ---------------------------------------------------------------- reliability, from files

def _analyse(client, kind, paths, options=None):
    s = session(client)
    cs = load(client, s, paths)
    r = client.post(f"/api/ws/{s}/{kind}", json={"ids": [c["id"] for c in cs], "options": options or {}}, headers=H)
    assert r.status_code == 200, r.text
    return r.json()


def test_tddb_from_files_including_a_split_lot(client, files, truth):
    paths = [p for lot in LOTS for p in pick(files, "TDDB_CVS", lot)]
    assert len(paths) == 5  # K2802 in three files
    r = _analyse(client, "tddb", paths, {"accel": "exponential", "per_lot": True, "use_V": 3.0, "use_area": 0.1, "ppm": 100, "level": 0.95})
    lo, hi = r["beta_ci"]
    assert lo < 2.0 < hi and 6.4 < r["accel_param"]["value"] < 7.6
    f = {l["lot"]: l["factor"] for l in r["lots"]}
    assert abs(f["K2802"] / 2.23 - 1) < 0.15 and abs(f["K2803"] / 0.55 - 1) < 0.15


def test_tddb_ccs_and_ramps(client, files, truth):
    r = _analyse(client, "tddb", [p for lot in LOTS for p in pick(files, "TDDB_CCS", lot)], {"per_lot": True})
    assert "error" not in r and r.get("beta") and 1.5 < r["beta"] < 2.6
    s = session(client)
    cs = load(client, s, pick(files, "RAMP"))
    rows = client.post(f"/api/ws/{s}/extract", json={"recipe": "VBD", "ids": [c["id"] for c in cs]}, headers=H).json()["rows"]
    v = np.array([x["value"] for x in rows])
    assert len(v) == 120 and abs(v.mean() - 7.05) < 0.05 and abs(v.std() - 0.15) < 0.04


def test_em_from_files_including_a_split_lot(client, files, truth):
    tr = truth["mechanisms"]["EM"]
    paths = [p for lot in LOTS for p in pick(files, "EM", lot)]
    assert len(paths) == 4  # K2803 in two files (one per temperature)
    r = _analyse(client, "em", paths)
    for key, true in (("sigma", tr["sigma"]), ("n", tr["n"]), ("Ea", tr["Ea_eV"])):
        lo, hi = r["params"][key]["ci"]
        assert lo <= true <= hi, key
    assert r["worst_lot"] == "K2803"


def test_hci_from_files(client, files, truth):
    tr = truth["mechanisms"]["HCI"]
    r = _analyse(client, "degradation", pick(files, "HCI"), {"profile": "HCI_NMOS"})
    assert abs(r["params"]["n"]["value"] / tr["n"] - 1) < 0.03
    lo, hi = r["params"]["B (V)"]["ci"]
    assert lo <= tr["B_V"] <= hi


def test_bti_from_files_including_a_split_lot(client, files, truth):
    tr = truth["mechanisms"]["BTI"]
    paths = pick(files, "BTI")
    assert len(paths) == 5  # K2801 in three files (one per gate bias)
    r = _analyse(client, "degradation", paths, {"profile": "NBTI"})
    assert abs(r["params"]["n"]["value"] - tr["n"]) < 0.01
    assert abs(r["recovery"]["r_per_decade"] - tr["recovery_frac_per_dec"]) < 0.005


def test_nvm_from_files(client, files, truth):
    tr = truth["mechanisms"]["NVM"]
    r = _analyse(client, "nvm", pick(files, "NVM"))
    for slope in r["endurance"]["state_slope_per_decade"].values():
        assert abs(abs(slope) - tr["endurance_window_close_V_per_dec"]) < 0.01
    lo, hi = r["retention"]["Ea"]["ci"]
    assert lo - 0.02 <= tr["retention_Ea_eV"] <= hi + 0.02


def test_split_sets_give_the_same_analysis_as_one_file(client, files, tmp_path):
    """Merge the three K2802 TDDB_CVS parts into one file: the analysis is identical."""
    parts = pick(files, "TDDB_CVS", "K2802")
    merged = client.cfg.hdf5_dir / "merged" / "K2802_TDDB_CVS_r1.h5"
    merged.parent.mkdir(parents=True, exist_ok=True)
    with h5py.File(merged, "w") as out:
        for p in parts:
            with h5py.File(EXAMPLES / p.removeprefix("examples/"), "r") as f:
                for k, v in f.attrs.items():
                    if k != "part":
                        out.attrs[k] = v
                for w in f:
                    out.require_group(w).attrs.update(f[w].attrs)
                    for d in f[w]:
                        if d not in out[w]:
                            out[w].create_group(d).attrs.update(f[w][d].attrs)
                        for dev in f[w][d]:
                            f.copy(f[w][d][dev], out[w][d], dev)
    client.post("/api/catalog/rescan", json={}, headers=H)
    opts = {"accel": "exponential", "per_lot": False}
    a = _analyse(client, "tddb", parts, opts)
    b = _analyse(client, "tddb", ["data/merged/K2802_TDDB_CVS_r1.h5"], opts)
    assert a["beta"] == pytest.approx(b["beta"], rel=1e-6) and a["accel_param"]["value"] == pytest.approx(b["accel_param"]["value"], rel=1e-6)
    shutil.rmtree(merged.parent)
    client.post("/api/catalog/rescan", json={}, headers=H)
