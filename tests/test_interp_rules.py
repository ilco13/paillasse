"""The fixed interpolation, extrapolation and breakdown rules (full spec, "Interpolation,
extrapolation and breakdown: required behaviour"), on small curves with exact answers."""

import math

import numpy as np
import pytest

from paillasse.analysis import em, extract, interp


def test_log_y_is_decided_per_bracketing_pair_not_per_curve():
    # an exponential over 6 decades, with one zero reading at the start (noise floor at 0)
    x = np.linspace(0, 1, 11)
    y = 1e-12 * 10 ** (6 * x)
    y[0] = 0.0
    v = interp.value_at(x, y, 0.55)
    assert v.method["ymode"] == "log"
    assert v.value == pytest.approx(1e-12 * 10 ** 3.3, rel=1e-9)
    # the pair that touches the zero point is linear
    v0 = interp.value_at(x, y, 0.05)
    assert v0.method["ymode"] == "lin"
    assert v0.value == pytest.approx(0.5 * y[1], rel=1e-9)


def test_x_at_uses_log_y_despite_a_zero_elsewhere():
    x = np.linspace(0, 1, 11)
    y = 1e-12 * 10 ** (6 * x)
    y[0] = 0.0
    v = interp.x_at(x, y, 1e-9)  # 1e-9 = 1e-12 * 10**3 -> x = 0.5 exactly with log y
    assert v.method["ymode"] == "log"
    assert v.value == pytest.approx(0.5, abs=1e-12)


def test_vt_cc_is_not_moved_by_a_zero_reading():
    vg = np.linspace(-0.2, 1.0, 61)
    i = 1e-13 + 1e-7 * 10 ** ((vg - 0.4) / 0.08)
    i = np.minimum(i, 1e-4)
    ref = extract.vt_constant_current(vg, i, 1.0, 1.0, 1e-7).value
    i0 = i.copy()
    i0[0] = 0.0
    assert extract.vt_constant_current(vg, i0, 1.0, 1.0, 1e-7).value == pytest.approx(ref, abs=1e-12)


def test_log_x_for_a_stress_time_starting_at_zero():
    t = np.concatenate([[0.0], np.logspace(0, 4, 9)])  # 0, 1, 3.16, 10, ... 1e4 s
    d = np.concatenate([[0.0], np.log10(t[1:]) + 1])  # drift linear in log t
    v = interp.x_at(t, d, 3.5)  # log10 t = 2.5
    assert v.method["xmode"] == "log"
    assert v.value == pytest.approx(10 ** 2.5, rel=1e-9)
    # the pair from t = 0 is linear
    v0 = interp.value_at(t, d, 0.5)
    assert v0.method["xmode"] == "lin"


def test_breakdown_time_interpolated_at_the_level_crossing():
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0])
    y = np.array([1e-9, 1e-9, 1e-9, 1e-3, 1e-3])
    crit = [{"kind": "max", "level": 1e-6}]
    ev = extract.detect_event(x, y, crit, timing="interp")
    # log y between 1e-9 and 1e-3: 1e-6 is half way; x linear
    assert ev["x"] == pytest.approx(3.5)
    assert "crossing" in ev["timing_method"]
    assert extract.detect_event(x, y, crit)["x"] == 4.0  # default: the event point


def test_jump_event_interpolated_in_the_middle_of_the_interval():
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0])  # linear sweep: arithmetic middle
    y = np.array([1e-9, 1e-9, 1e-9, 1e-3, 1e-3])
    ev = extract.detect_event(x, y, [{"kind": "jump_up", "ratio": 10, "persistence": 2}], timing="interp")
    assert ev["x"] == pytest.approx(3.5)
    t = np.logspace(0, 4, 9)  # log-spaced times: geometric middle
    yt = np.where(np.arange(9) >= 5, 1e-3, 1e-9)
    ev = extract.detect_event(t, yt, [{"kind": "jump_up", "ratio": 10, "persistence": 2}], timing="interp")
    assert ev["x"] == pytest.approx(math.sqrt(t[4] * t[5]))


def test_min_criterion_reports_the_value_of_the_point_it_keeps():
    x = np.arange(6.0)
    y = np.array([5.0, 0.5, 3.0, 0.2, 4.0, 6.0])
    ev = extract.detect_event(x, y, [{"kind": "min", "level": 1.0}], which="last", direction="down")
    assert ev["index"] == 3 and ev["value"] == pytest.approx(0.2)


def test_em_line_failed_at_first_readout_is_a_failure_not_a_survivor():
    t = np.linspace(0, 100, 11)
    r = np.full(11, 500.0)  # already open against its pre-stress R0 = 10 Ω
    ev = em.detect(t, r, 10.0, 5.0, r0=10.0)
    assert ev["failed"] and ev["mode"] == "failed before first readout" and ev["t"] == 0.0


def test_em_single_high_first_readout_is_a_glitch():
    t = np.linspace(0, 100, 11)
    r = np.full(11, 10.0)
    r[0] = 12.0
    ev = em.detect(t, r, 10.0, 5.0, r0=10.0)
    assert not ev["failed"]


def test_em_failure_time_interpolated_in_log_time_for_log_spaced_readouts():
    t = np.logspace(0, 4, 9)
    r0 = 10.0
    rel = np.array([0, 1, 2, 4, 8, 12, 16, 20, 24.0])  # the 10 % criterion is crossed between t[4] and t[5]
    ev = em.detect(t, r0 * (1 + rel / 100), 10.0, 5.0, r0=r0)
    assert ev["failed"] and ev["mode"] == "criterion"
    assert ev["t"] == pytest.approx(10 ** (2.0 + 0.5 * 0.5), rel=1e-9)
