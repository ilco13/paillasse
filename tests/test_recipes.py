"""User-defined recipes: the safe expression language, validation, the library, and the
reference recipes against the generator's true values."""

import json
from pathlib import Path

import numpy as np
import pytest

from conftest import as_dict, truth_key
from paillasse.analysis import extract, recipes
from test_extraction import t28  # noqa: F401  (fixture)

REF = Path(recipes.__file__).parent / "recipes_reference"

# Vt by linear extrapolation at max gm, the built-in method written as a recipe (no parabola refinement)
ELR = {"name": "Vt_elr", "label": "Vt by linear extrapolation", "unit": "V", "needs": {"meas": "Id(Vg)", "secondary": "lin"},
       "steps": [{"name": "i", "expr": "abs(y)"}, {"name": "gm", "expr": "d(i, x)"}, {"name": "k", "expr": "argmax(gm)"}],
       "result": "x[k] - i[k] / gm[k] - attr('Vd', 0) / 2",
       "construction": [{"type": "segment", "x": "x[k] - i[k] / gm[k]", "y": "0", "x2": "x[k]", "y2": "i[k]"},
                        {"type": "point", "x": "x[k]", "y": "i[k]", "label": "max gm"}]}


def curve(x, y, **attrs):
    return {"attrs": attrs, "arrays": {"V": np.asarray(x, float), "I": np.asarray(y, float)}, "x": "V", "y": "I"}


def _devices(t28, truth, vd=0.1):
    for c in t28:
        k = truth_key(c.attrs)
        if c.attrs.get("Vd") == vd and k not in truth["bad"] and k in truth["devices"]:
            yield c, truth["devices"][k]


def test_recipe_reproduces_the_built_in_method(t28, truth):
    r = recipes.compile_recipe(ELR)
    d = []
    for c, _ in _devices(t28, truth):
        a = recipes.run(r, as_dict(c)).value
        b = extract.vt_max_gm(c.arrays[c.x], c.arrays[c.y], 0.1, refine=False).value
        d.append(a - b)
    assert len(d) > 100 and np.abs(d).max() < 1e-12


@pytest.mark.parametrize("name, bias, spread", [("Vt_Y", 0.06, 0.015), ("Vt_d2", 0.09, 0.015)])
def test_reference_recipes_track_the_true_vt(t28, truth, name, bias, spread):
    """A literature method has its own definition of Vt, so it differs from the model's by an
    offset; across devices it must follow the true Vt closely (small spread), on every curve."""
    r = recipes.compile_recipe(json.loads((REF / f"{name}.json").read_text()))
    e = []
    for c, t in _devices(t28, truth):
        v = recipes.run(r, as_dict(c))
        assert v.ok, f"{name} missing: {v.reason}"
        e.append(v.value - t["Vth_model"])
    e = np.array(e)
    assert len(e) > 100 and abs(e.mean()) < bias and e.std() < spread


def test_reference_recipes_are_valid_and_cite_their_source():
    for p in REF.glob("*.json"):
        r = json.loads(p.read_text())
        assert recipes.validate(r, extract.RECIPES) == [], p.name
        assert r["name"] == p.stem and r.get("reference")


@pytest.mark.parametrize("expr, why", [
    ("__import__('os')", "unknown function"),
    ("x.__class__", "Attribute"),
    ("(lambda: 1)()", "Lambda|calls are written"),
    ("[i for i in x]", "ListComp"),
    ("open('f')", "unknown function"),
    ("max(a=x)", "without keywords"),
    ("x" + "+x" * 300, "longer than"),
    ("x +", "syntax error"),
    ("{}", "Dict"),
])
def test_expressions_outside_the_language_are_refused(expr, why):
    with pytest.raises(recipes.RecipeError, match=why):
        recipes.parse(expr)


def test_validation_names_each_problem():
    bad = {"name": "SS", "label": "", "needs": {}, "params": {"x": 1, "k": "a"},
           "steps": [{"name": "a", "expr": "b + 1"}, {"name": "max", "expr": "1"}], "result": "zz",
           "construction": [{"type": "circle"}]}
    errs = " | ".join(recipes.validate(bad, extract.RECIPES))
    for s in ("built-in recipe", "label", "needs.meas", "params", "unknown name b", "reserved name", "result: unknown name zz", "construction 1"):
        assert s in errs, s


def test_functions_on_a_known_curve():
    x = np.linspace(0, 2, 201)
    y = 3 * x - 1
    def ev(e):
        r = recipes.compile_recipe({"name": "t", "label": "t", "needs": {"meas": "m"}, "result": e})
        return recipes.run(r, curve(x, y, W=2)).value
    assert ev("slope(x, y, 0.5, 1.5)") == pytest.approx(3)
    assert ev("root(x, y, 0, 2)") == pytest.approx(1 / 3)
    assert ev("intercept(x, y, 0, 2)") == pytest.approx(-1)
    assert ev("x_at(x, y, 2)") == pytest.approx(1)
    # y spans more than 2 decades of positive values: interpolated in log between the points, as built-ins do
    assert ev("value_at(x, y + 2, 1.234)") == pytest.approx(3 * 1.234 + 1)
    assert ev("max(d(y, x))") == pytest.approx(3)
    assert ev("x[first(y > 0)]") == pytest.approx(0.34)
    assert ev("count(window(x, 0, 1))") == 101
    assert ev("mean(smooth(y, 5)[2:-2])") == pytest.approx(np.mean(y[2:-2]))
    assert ev("attr('W') * 2 if n > 10 else 0") == 4
    assert ev("max(where(x > 1, -y, y))") == pytest.approx(2)
    assert ev("steepest(x, x ** 3, 5)") == 196  # the last 5-point window of 201
    assert ev("len(x[(x > 1) & (x < 1.5)])") == 49


def test_a_step_that_finds_nothing_gives_a_missing_value_with_its_reason():
    r = recipes.compile_recipe({"name": "t", "label": "t", "needs": {"meas": "m"},
                                "steps": [{"name": "v", "expr": "x_at(x, y, 100)"}], "result": "v"})
    v = recipes.run(r, curve([0, 1, 2], [0, 1, 2]))
    assert v.value is None and v.reason.startswith("v: no crossing")
    r = recipes.compile_recipe({"name": "t", "label": "t", "needs": {"meas": "m"}, "result": "y"})
    assert "not one" in recipes.run(r, curve([0, 1], [0, 1])).reason
    r = recipes.compile_recipe({"name": "t", "label": "t", "needs": {"meas": "m"}, "result": "x[5]"})
    assert "outside the curve" in recipes.run(r, curve([0, 1], [0, 1])).reason


def test_trace_shows_each_step():
    r = recipes.compile_recipe(ELR)
    x = np.linspace(0, 1, 50)
    v = recipes.run(r, curve(x, np.maximum(x - 0.3, 0) ** 1.5 * 1e-4, Vd=0.1), trace=True)
    names = [s["name"] for s in v.method["steps"]]
    assert names == ["i", "gm", "k"] and v.method["steps"][1]["size"] == 50 and "value" in v.method["steps"][2]
    assert [c["type"] for c in v.construction] == ["segment", "point"]


def test_library_folders_and_rights(session_infra):
    lib = recipes.RecipeLibrary(session_infra.files, session_infra.identity, extract.RECIPES)
    lib.save("user", ELR, "alice")
    assert lib.all("alice")["Vt_elr"]["folder"] == "user" and "Vt_elr" not in lib.all("bob")
    assert lib.all("bob")["Vt_Y"]["folder"] == "reference" and lib.all("bob")["SS"]["folder"] == "builtin"
    with pytest.raises(recipes.RecipeError, match="administrators"):
        lib.save("shared", ELR, "alice")
    with pytest.raises(recipes.RecipeError, match="built-in"):
        lib.save("user", {**ELR, "name": "SS"}, "alice")
    with pytest.raises(recipes.RecipeError, match="unknown name"):
        lib.save("user", {**ELR, "result": "nope"}, "alice")
    lib.delete("user", "Vt_elr", "alice")
    assert "Vt_elr" not in lib.all("alice")


# ---------------------------------------------------------------- the built-in recipes written as recipes

BUILTIN = Path(recipes.__file__).parent / "recipes_builtin"
# exact: the same value (to rounding) and the same missing curves; SS is a simplified form
EXACT = {"Vt_cc", "Vt_maxgm", "Ion", "Ioff", "Cmax", "R", "VBD"}


@pytest.fixture(scope="module")
def example_curves(tmp_path_factory):
    from paillasse.config import load_config
    from paillasse.infra.local import MockDataProvider
    d = MockDataProvider(load_config(tmp_path_factory.mktemp("root")))
    paths = [f["path"] for f in d.files() if "error" not in f and set(f["meas"]) & {"Id(Vg)", "C(V)", "R", "I(V) ramp"}]
    return {c.id: c for c in d.load_files(paths)}


def test_every_built_in_is_written_as_a_recipe_and_gives_its_values(example_curves):
    code = recipes.builtin_code()
    assert set(code) == {k for k, r in extract.RECIPES.items() if k not in ("Interp", "Event")}  # those two are configurable
    metas = [{"id": i, "attrs": c.attrs} for i, c in example_curves.items()]
    for k, r in code.items():
        assert recipes.validate(r, extract.RECIPES) == [], k
        assert r["name"] == f"{k}_recipe" and r["needs"] == {kk: v for kk, v in extract.RECIPES[k]["needs"].items()}, k
        cr = recipes.compile_recipe(r, extract.RECIPES)
        ids = extract.recipe_curves(k, metas)
        assert len(ids) > 100, k
        rel, differ = [], 0
        for i in ids:
            c = as_dict(example_curves[i])
            a, b = extract.run_recipe(k, c).value, recipes.run(cr, c).value
            if (a is None) != (b is None):
                differ += 1
            elif a is not None:
                rel.append(abs(a - b) / max(abs(a), 1e-30))
        rel = np.array(rel)
        if k in EXACT:
            assert differ == 0 and rel.max() < 1e-12, (k, differ, rel.max())
        else:  # SS: 4 points instead of a window spanning a decade
            assert differ < 0.02 * len(ids) and np.percentile(rel, 95) < 0.01, (k, differ, np.percentile(rel, 95))


def test_the_recipe_list_shows_the_built_ins_as_recipes(session_infra):
    lib = recipes.RecipeLibrary(session_infra.files, session_infra.identity, extract.RECIPES)
    allr = lib.all("alice")
    assert allr["Vt_cc"]["folder"] == "builtin" and allr["Vt_cc"]["as_recipe"]["result"] == "x_at(x, i, icc)"
    assert "as_recipe" not in allr["Interp"]
    # a copy saved in the user's folder runs like the built-in
    lib.save("user", allr["R"]["as_recipe"], "dora")
    assert lib.user_recipes("dora")["R_recipe"]["folder"] == "user"


def test_an_event_with_a_default_when_there_is_none():
    x = np.linspace(0, 10, 11)
    flat = curve(x, np.full(11, 1e-9))
    r = {"name": "E", "label": "e", "needs": {"meas": "I(V) ramp"}, "steps": [], "result": "event(x, y, 'jump_up', 10, 'first', 'event', nan)"}
    assert recipes.run(r, flat).reason == "the result is not a finite number"
    r["result"] = "event(x, y, 'jump_up', 10, 'first', 'event', -1)"
    assert recipes.run(r, flat).value == -1
    r["result"] = "event(x, y, 'jump_up', 10)"
    assert "no jump_up event" in recipes.run(r, flat).reason
