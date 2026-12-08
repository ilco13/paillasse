"""Analysis › Extract › Value at / x at and Event / breakdown: settings, extrapolation, statuses."""

import numpy as np
import pytest

from paillasse.analysis import extract, interp, recipes, tddb


def curve(x, y, xn="V", yn="I", **attrs):
    return {"id": "c", "attrs": attrs, "arrays": {xn: np.asarray(x, float), yn: np.asarray(y, float)},
            "x": xn, "y": yn, "units": {xn: "V", yn: "A"}}


X = np.linspace(0, 1, 11)
Y = 10 ** (X * 5 - 9)  # exactly log-linear: extrapolation in log is exact


def test_value_at_extrapolates_only_when_asked_and_within_limit():
    assert interp.value_at(X, Y, 1.1).reason == "out of range"
    v = interp.value_at(X, Y, 1.1, extrapolate=3)
    assert v.kind == "extrapolated" and v.value == pytest.approx(10 ** -3.5)
    assert v.method["distance"] == pytest.approx(0.1) and v.method["from"] == "last 3 points"
    assert interp.value_at(X, Y, -0.1, extrapolate=3).value == pytest.approx(10 ** -9.5)
    assert not interp.value_at(X, Y, 1.5, extrapolate=3).ok  # beyond 0.25 x the range


def test_x_at_extrapolates_and_nearest():
    v = interp.x_at(X, Y, 1e-3, extrapolate=3)
    assert v.kind == "extrapolated" and v.value == pytest.approx(1.2)
    xx = np.linspace(0, 10, 200)
    yy = np.sin(xx)
    crossings = [np.arcsin(0.5) + 2 * np.pi * k for k in range(2)] + [np.pi - np.arcsin(0.5) + 2 * np.pi * k for k in range(2)]
    v = interp.x_at(xx, yy, 0.5, "nearest", 7.0)
    assert v.value == pytest.approx(min(crossings, key=lambda c: abs(c - 7)), abs=2e-3)
    assert not interp.x_at(xx, yy, 0.5, "nearest", None).ok


def test_forced_modes():
    lin = interp.value_at(X, Y, 0.05, ymode="lin").value
    log = interp.value_at(X, Y, 0.05, ymode="log").value
    assert log == pytest.approx(10 ** -8.75) and lin == pytest.approx((Y[0] + Y[1]) / 2)


def test_interp_recipe_units_and_construction():
    c = curve(X, -Y)  # a p-type current: abs = 1 by default
    v = extract.run_recipe("Interp", c, {"mode": "x_at", "target": 1e-6})
    assert v.value == pytest.approx(0.6) and v.method["unit"] == "V"
    assert {k["type"] for k in v.construction} >= {"hline", "point", "vline"}
    v = extract.run_recipe("Interp", c, {"mode": "value_at", "target": 0.5})
    assert v.value == pytest.approx(10 ** -6.5) and v.method["unit"] == "A"
    v = extract.run_recipe("Interp", c, {"target": 1.2, "extrapolate": 4})
    assert v.kind == "extrapolated" and v.value == pytest.approx(1e-3)


def test_needs_follow_params():
    metas = [{"id": "a", "attrs": {"meas": "Id(Vg)", "secondary": "Vd", "Vd": 0.1, "device": 1}},
             {"id": "b", "attrs": {"meas": "Id(Vg)", "secondary": "Vd", "Vd": 1.1, "device": 1}},
             {"id": "r", "attrs": {"meas": "I(V) ramp", "device": 1}}]
    assert extract.recipe_curves("Interp", metas) == ["a"]
    assert extract.recipe_curves("Interp", metas, {"secondary": "sat"}) == ["b"]
    assert sorted(extract.recipe_curves("Interp", metas, {"secondary": "all"})) == ["a", "b"]
    assert extract.recipe_curves("Event", metas) == ["r"]


def ramp(kind):
    v = np.linspace(0, 10, 51)
    i = 1e-12 * np.exp(v)
    if kind in ("jump", "fuse"):
        i[30:] *= 1e3
    if kind == "fuse":
        i[40:] = 1e-13
    if kind == "drop":
        i[30:] = 1e-14
    if kind == "initial":
        i[:] = 2e-3
    return v, i


@pytest.mark.parametrize("kind,status", [("jump", "jump"), ("fuse", "jump then drop"), ("censored", "censored"),
                                         ("initial", "initial"), ("drop", "drop")])
def test_event_status(kind, status):
    v, i = ramp(kind)
    crit = [{"kind": "jump_up", "ratio": 10, "persistence": 2}, {"kind": "compliance", "level": 1e-3},
            {"kind": "jump_down", "ratio": 10, "persistence": 2}]
    ev = extract.detect_event(v, i, crit)
    assert ev["status"] == status
    if status == "jump then drop":
        assert ev["fuse_x"] == pytest.approx(v[40]) and ev["x"] == pytest.approx(v[30])
    r = extract.run_recipe("Event", curve(v, i), {"criteria": crit})
    assert r.method["status"] == status
    if status == "censored":
        assert r.kind == "censored" and r.value == pytest.approx(10.0)  # censored at the end of the record
        assert not extract.run_recipe("Event", curve(v, i), {"criteria": crit, "censored": "missing"}).ok
    if status == "initial":
        assert r.kind == "initial" and r.value == 0.0


def test_event_trace_and_output():
    v, i = ramp("jump")
    r = extract.run_recipe("Event", curve(v, i))
    labels = [c.get("label", "") for c in r.construction if c["type"] == "point"]
    assert any(l.startswith("jump_up") for l in labels) and any(l.startswith("event:") for l in labels)
    assert extract.run_recipe("Event", curve(v, i), {"output": "y"}).value == pytest.approx(i[30])
    assert not extract.run_recipe("Event", curve(v, i), {"criteria": [{"kind": "bogus"}]}).ok


def test_slope_criterion_honours_last():
    v, i = ramp("jump")
    i[45:] *= 1e3
    crit = [{"kind": "slope", "min_slope": 10}]
    assert extract.detect_event(v, i, crit)["index"] == 30
    assert extract.detect_event(v, i, crit, which="last")["index"] == 45


def test_recipe_language_event_nearest_modes_extrapolation():
    v, i = ramp("jump")
    env = {"x": v, "y": i}
    ev = lambda e: recipes.evaluate(recipes.parse(e), env, {})
    assert ev("event(x, y, 'jump_up', 100, 'first', 'event')") == pytest.approx(v[30])
    assert 5.8 < ev("x_at(x, y, 1e-9, 'nearest', 5, 'log', 'lin', 0)") < 6.0  # inside the jump
    env2 = {"x": X, "y": Y}
    assert recipes.evaluate(recipes.parse("value_at(x, y, 1.1, 'log', 'lin', 3)"), env2, {}) == pytest.approx(10 ** -3.5)
    with pytest.raises(recipes.RecipeError):
        recipes.evaluate(recipes.parse("x_at(x, y, 1e-6, 'middle')"), env2, {})
    with pytest.raises(recipes._NotFound):
        recipes.evaluate(recipes.parse("value_at(x, y, 1.1)"), env2, {})


def test_tddb_leaves_initial_failures_out_and_counts_statuses(session_infra):
    rng = np.random.default_rng(3)
    jedec = session_infra.cfg.config_json("jedec_defaults.json")["tddb"]
    curves = []
    for k in range(24):
        t = np.logspace(0, 5, 60)
        i = 1e-9 * np.ones_like(t) * (1 + 0.01 * rng.standard_normal(60))
        tb = rng.weibull(1.5) * 3e3
        if k == 0:
            i[:] = 1e-5  # initial failure
        elif tb < 1e5:
            i[t >= tb] = 1e-5
        curves.append({"id": f"d{k}", "attrs": {"lot": "L1", "V_stress": 4.0, "meas": "I(t)", "stress": "CVS"}, "x": t, "y": i})
    r = tddb.analyse(curves, jedec, {})
    assert r["n_initial"] == 1 and r["status_counts"]["initial"] == 1
    assert r["n"] == 23 and any("initial failure" in w for w in r["warnings"])
    r2 = tddb.analyse(curves, jedec, {"initial": "include"})
    assert r2["n"] == 24
