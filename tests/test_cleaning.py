"""Cleaning rules flag the defective devices the generator planted (REQ-CLEAN)."""

from conftest import as_dict, truth_key
from paillasse.analysis import cleaning


def test_cleaning_flags_planted_defects(session_infra, truth):
    cs = session_infra.data.load("T28LP", "M28A", [{"lot": "K2801", "wafer": w} for w in (1, 2, 3)],
                                 [{"name": "PARAM_MOS", "releases": "latest"}])
    cs = [c for c in cs if c.attrs["meas"] == "Id(Vg)"]
    flags = cleaning.clean([as_dict(c) for c in cs])
    planted = {c.id: truth["bad"][truth_key(c.attrs)] for c in cs if truth_key(c.attrs) in truth["bad"]}
    assert planted
    found = sum(1 for cid in planted if cid in flags)
    assert found / len(planted) >= 0.9
    good = [c.id for c in cs if c.id not in planted]
    false = sum(1 for cid in good if cid in flags)
    assert false / len(good) <= 0.02
    # opens and shorts are named as such
    for cid, kind in planted.items():
        if kind in ("open", "short") and cid in flags:
            assert kind in {f["rule"] for f in flags[cid]}


def test_cleaning_ignores_missing_points_and_identical_groups():
    import numpy as np

    from paillasse.analysis import cleaning

    def cv(i, x, y):
        return {"id": i, "attrs": {"meas": "Id(Vg)", "type": "n"}, "x": "Vg", "y": "Id", "arrays": {"Vg": x, "Id": y}}

    x, y = np.linspace(0, 1, 20), np.logspace(-9, -4, 20)
    # a missing point (NaN) is not a non-monotonic sweep; an all-NaN curve gives no warning
    assert cleaning.flags_for(cv("a", np.r_[x[:5], np.nan, x[6:]], y)) == []
    assert cleaning.flags_for(cv("b", x, np.full(20, np.nan))) == []
    # identical curves: a difference of 1e-7 is not a 5-sigma outlier; a decade is
    cs = [cv(f"g{i}", x, y.copy()) for i in range(9)]
    cs[0]["arrays"]["Id"] = y * 1.0000001
    cs[1]["arrays"]["Id"] = y * 10
    assert set(cleaning.clean(cs)) == {"g1"}
