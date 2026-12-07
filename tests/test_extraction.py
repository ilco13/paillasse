"""Extraction recipes against the generator's true values (REQ-EXT)."""

import numpy as np
import pytest

from conftest import as_dict, truth_key
from paillasse.analysis import extract

T28_LOTS = ["K2801", "K2802", "K2803"]


@pytest.fixture(scope="module")
def t28(session_infra):
    cs = session_infra.data.load("T28LP", "M28A", [{"lot": l, "wafer": w} for l in T28_LOTS for w in (1, 2, 3)],
                                 [{"name": "PARAM_MOS", "releases": "latest"}])
    return [c for c in cs if c.attrs["meas"] == "Id(Vg)"]


def _errors(curves, truth, recipe, truth_name, vd, rel=False):
    errs = []
    for c in curves:
        if c.attrs.get("Vd") != vd:
            continue
        k = truth_key(c.attrs)
        if k in truth["bad"] or k not in truth["devices"]:
            continue
        v = extract.run_recipe(recipe, as_dict(c))
        assert v.value is not None, f"{recipe} missing on {k}: {v.reason}"
        t = truth["devices"][k][truth_name]
        errs.append(abs(v.value - t) / abs(t) if rel else abs(v.value - t))
    assert len(errs) > 100
    return np.array(errs)


def test_vt_max_gm(t28, truth):
    e = _errors(t28, truth, "Vt_maxgm", "Vt_maxgm", 0.1)
    assert e.max() <= 0.010 and e.mean() <= 0.003


def test_vt_constant_current(t28, truth):
    e = _errors(t28, truth, "Vt_cc", "Vt_cc", 0.1)
    assert e.max() <= 0.002


def test_subthreshold_slope(t28, truth):
    e = _errors(t28, truth, "SS", "SS_mV_dec", 0.1, rel=True)
    assert e.max() <= 0.025


def test_ion(t28, truth):
    e = _errors(t28, truth, "Ion", "Ion", 1.1, rel=True)
    assert e.max() <= 0.015


def test_missing_value_has_a_reason():
    x = np.linspace(0, 1, 20)
    v = extract.vt_constant_current(x, np.full(20, 1e-12), 1, 1)
    assert v.value is None and v.reason


def test_detect_event_first_jump():
    t = np.logspace(0, 3, 100)
    i = np.full(100, 1e-9)
    i[60:] = 1e-5
    v = extract.detect_event(t, i, [{"kind": "jump_up", "ratio": 10, "persistence": 2}])
    assert v["event"] and v["index"] == 60 and v["criterion"] == "jump_up"
    assert t[59] <= v["x"] <= t[60]
