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
