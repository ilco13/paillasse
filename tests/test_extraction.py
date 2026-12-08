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


def _noisy(t28, truth, sd, seed=3):
    rng = np.random.default_rng(seed)
    for c in t28:
        k = truth_key(c.attrs)
        if c.attrs.get("Vd") != 0.1 or k in truth["bad"] or k not in truth["devices"]:
            continue
        x, y = np.asarray(c.arrays[c.x], float), np.asarray(c.arrays[c.y], float)
        yield x, y * (1 + rng.normal(0, sd, y.size)), c.attrs, truth["devices"][k]


def test_gm_smoothing_keeps_vt_on_noisy_curves(t28, truth):
    """With 1 % noise on Id, raw gm (point-to-point differences) peaks on noise: Vt moves, or the
    maximum lands at the end of the sweep and Vt is missing. A local quadratic fit over 7 points
    gives Vt on every curve, close to the true value. Noise-free, smoothing changes little."""
    raw, sm, raw_missing = [], [], 0
    for x, y, a, t in _noisy(t28, truth, 0.01):
        r = extract.vt_max_gm(x, y, 0.1)
        if r.ok:
            raw.append(r.value - t["Vt_maxgm"])
        else:
            raw_missing += 1
        v = extract.vt_max_gm(x, y, 0.1, smooth=7)
        assert v.ok, v.reason
        sm.append(v.value - t["Vt_maxgm"])
    raw, sm = np.abs(raw), np.abs(sm)
    print(f"Vt_maxgm with 1 % noise: raw {raw_missing} missing, mean |error| {raw.mean() * 1000:.1f} mV (max {raw.max() * 1000:.0f}); "
          f"smoothed 0 missing, mean {sm.mean() * 1000:.1f} mV (max {sm.max() * 1000:.0f})")
    assert raw_missing > 0 and sm.mean() < raw.mean() and sm.max() < 0.02
    clean = [extract.vt_max_gm(x, y, 0.1, smooth=7).value - t["Vt_maxgm"] for x, y, a, t in _noisy(t28, truth, 0.0)]
    assert np.abs(clean).max() < 0.012


def test_ss_window_over_a_decade_resists_noise(t28, truth):
    """A window of one decade holds more points than a fixed 4-point window on fine steps, so
    noise moves SS less (the old window is decades=0, min_points=4)."""
    old, new = [], []
    for x, y, a, t in _noisy(t28, truth, 0.05):
        icc = 1e-7 * a["W"] / a["L"]
        old.append(extract.subthreshold_slope(x, y, 0.0, 4, i_max=icc).value / t["SS_mV_dec"] - 1)
        new.append(extract.subthreshold_slope(x, y, 1.0, 4, i_max=icc).value / t["SS_mV_dec"] - 1)
    old, new = np.abs(old), np.abs(new)
    print(f"SS with 5 % noise: 4 points {old.mean():.3f} (max {old.max():.3f}), one decade {new.mean():.3f} (max {new.max():.3f})")
    assert new.mean() < old.mean() and new.max() < 0.1


def test_noise_after_a_noisy_start_is_found():
    """The noise baseline trails the record: noisy first points (e.g. settling) no longer hide a
    later burst, and the burst is found where it starts."""
    rng = np.random.default_rng(11)
    la = np.concatenate([rng.normal(0, 0.3, 10), rng.normal(0, 0.005, 40), rng.normal(0, 0.4, 20)])
    a = 1e-9 * 10 ** la
    t = np.arange(a.size, dtype=float) + 1
    ev = extract.detect_event(t, a, [{"kind": "noise", "window": 5, "ratio": 4.0}])
    assert ev["event"] and 50 <= ev["index"] <= 53, ev
    # the old baseline (spread of the first 10 points) was large: the burst was not seen
    old_base = np.std(np.diff(la[:10]))
    assert np.std(np.diff(la[50:56])) < 4 * old_base
