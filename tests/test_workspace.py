"""Workspaces: round trip, crash safety, leases and read-only access (REQ-WS)."""

import sqlite3

import pytest

from paillasse.workspace.store import WorkspaceManager, is_valid


def _load(infra, h):
    cs = infra.data.load("T28LP", "M28A", [{"lot": "K2801", "wafer": 2}], [{"name": "RAMP", "releases": "latest"}])
    h.add_curves("D1", cs)
    return cs


def test_round_trip(infra):
    wm = WorkspaceManager(infra)
    wm.create("alice", "w1")
    h = wm.open_ws("alice", "w1", "alice", False)
    cs = _load(infra, h)
    doc = {"loads": [{"id": "D1"}], "windows": {"G1": {"kind": "graph"}}}
    h.sync(2, [{"seq": 1, "name": "data.add_load"}, {"seq": 2, "name": "window.open"}], {"doc": doc, "undo": [], "redo": []})
    h.sync(2, [{"seq": 2, "name": "window.open"}], None)  # replay is idempotent
    wm.close(h.session)
    h2 = wm.open_ws("alice", "w1", "alice", False)
    assert h2.state()["doc"] == doc
    assert h2.max_seq() == 2 and len(h2.commands()) == 2
    assert len(h2.curve_metas()) == len(cs)
    a = h2.arrays(cs[0].id)
    assert set(a) == set(cs[0].arrays) and (a[cs[0].x] == cs[0].arrays[cs[0].x]).all()
    assert h2.sources() and all(len(s["hash"]) == 64 for s in h2.sources())
    wm.close(h2.session)


def test_crash_during_write_back_keeps_last_good_copy(infra, monkeypatch):
    wm = WorkspaceManager(infra)
    wm.create("alice", "w2")
    h = wm.open_ws("alice", "w2", "alice", False)
    h.sync(1, [{"seq": 1, "name": "a"}], {"doc": {"v": 1}})
    wm.write_back(h)
    good = h.ref_path.read_bytes()

    def boom(src, dst):
        dst.with_name(dst.name + ".tmp").write_bytes(b"partial")
        raise OSError("disk unplugged")

    monkeypatch.setattr(infra.files, "atomic_write", boom)
    h.sync(2, [{"seq": 2, "name": "b"}], {"doc": {"v": 2}})
    with pytest.raises(OSError):
        wm.write_back(h)
    assert h.ref_path.read_bytes() == good and is_valid(h.ref_path)
    monkeypatch.undo()
    # the cache copy is newer and valid: reopening keeps it, nothing is lost
    h.conn.close()
    wm.open.pop(h.session)
    infra.results.release_lease(h.key, h.session)
    h2 = wm.open_ws("alice", "w2", "alice", False)
    assert h2.state()["doc"] == {"v": 2}
    wm.close(h2.session)


def test_lease_and_read_only(infra):
    wm = WorkspaceManager(infra)
    wm.create("alice", "w3")
    h = wm.open_ws("alice", "w3", "alice", False)
    # alice in a second tab: refused, unless she takes over
    with pytest.raises(PermissionError):
        wm.open_ws("alice", "w3", "alice", False)
    h_b = wm.open_ws("alice", "w3", "bob", False)  # bob: always read-only on alice's workspace
    assert h_b.readonly
    with pytest.raises(PermissionError):
        h_b.sync(1, [{"seq": 1}], None)
    h.sync(1, [{"seq": 1, "name": "x"}], {"doc": {"v": 1}})
    h2 = wm.open_ws("alice", "w3", "alice", False, takeover=True)
    assert h.session not in wm.open and h2.state()["doc"] == {"v": 1}
    for s in list(wm.open):
        wm.close(s)
    assert infra.results.lease_holder("alice/w3") is None


def test_private_workspace_hidden_from_others(infra):
    wm = WorkspaceManager(infra)
    wm.create("alice", "secret")
    h = wm.open_ws("alice", "secret", "alice", False)
    h.set_meta("private", "1")
    h.dirty = True
    wm.close(h.session)
    assert ("alice", "secret") in {(w["owner"], w["name"]) for w in wm.list("alice")}
    assert ("alice", "secret") not in {(w["owner"], w["name"]) for w in wm.list("bob")}


def test_xarray_compatible_layout(infra):
    from paillasse.workspace.store import to_dataset_dict
    wm = WorkspaceManager(infra)
    wm.create("alice", "w4")
    h = wm.open_ws("alice", "w4", "alice", False)
    cs = _load(infra, h)
    d = to_dataset_dict(h)
    assert "data_vars" in d and "coords" in d and d["data_vars"]["row_size"][1].sum() > 0
    tables = {r[0] for r in sqlite3.connect(h.work_path).execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"meta", "curves", "variables", "sources", "commands", "state"} <= tables
    assert len(cs) > 0
    wm.close(h.session)


def _step(i):
    return {"label": f"s{i}", "fwd": [{"p": ["report", "title"], "v": f"t{i}"}], "back": [{"p": ["report", "title"], "v": f"t{i - 1}"}]}


def test_undo_history_saved_step_by_step(infra):
    """The undo history is stored a step at a time, has no length limit and survives a reopen."""
    wm = WorkspaceManager(infra)
    wm.create("alice", "hist")
    h = wm.open_ws("alice", "hist", "alice", False)
    # an older workspace kept whole documents: they go once the new form is stored
    h.sync(1, [{"seq": 1}], {"doc": {"v": 0}, "undo": [{"doc": {}, "label": "x"}], "redo": []})
    assert h.sync(2, [{"seq": 2}], {"doc": {"v": 1}}, {"from": 0, "steps": [_step(i) for i in range(500)], "n": 500, "pos": 500})[:2] == (2, True)
    assert "undo" not in h.state() and "redo" not in h.state()
    # a new command after three undos replaces the three redoable steps
    assert h.sync(3, [{"seq": 3}], None, {"from": 497, "steps": [_step(900)], "n": 498, "pos": 498})[1]
    # only the position changes (undo, redo)
    assert h.sync(4, [{"seq": 4}], None, {"from": 498, "steps": [], "n": 498, "pos": 400})[1]
    # a delta that would leave a gap is refused and changes nothing
    assert h.sync(5, [{"seq": 5}], None, {"from": 600, "steps": [_step(1)], "n": 601, "pos": 601})[:2] == (5, False)
    with pytest.raises(ValueError):
        h.sync(6, [], None, {"from": 0, "steps": [_step(1)], "n": 5, "pos": 0})
    wm.close(h.session)
    h2 = wm.open_ws("alice", "hist", "alice", True)
    st = h2.state()
    assert len(st["history"]) == 498 and st["history"][497]["label"] == "s900" and st["history"][496]["label"] == "s496"
    assert st["history_pos"] == 400
    wm.close(h2.session)


def test_state_patches_apply_on_the_version_held_and_are_refused_otherwise(infra):
    from paillasse.workspace.store import apply_patch
    assert apply_patch({"a": {"b": [1, 2, 3]}}, [{"p": ["a", "b", 3], "v": 4}, {"p": ["a", "c", "d"], "v": 1},
                                                 {"p": ["a", "b"], "t": 2}, {"p": ["x"], "v": [0]}]) == \
        {"a": {"b": [1, 2], "c": {"d": 1}}, "x": [0]}
    wm = WorkspaceManager(infra)
    wm.create("alice", "wp")
    h = wm.open_ws("alice", "wp", "alice", False)
    doc = {"excluded": {f"c{i}": {"reason": "r"} for i in range(1000)}, "windows": {}}
    assert h.sync(1, [{"seq": 1}], {"doc": doc}, None, None, {"doc": 1}) == (1, True, True)
    ops = [{"p": ["windows", "G1"], "v": {"kind": "graph"}}, {"p": ["excluded", "c5"], "d": 1}]
    assert h.sync(2, [{"seq": 2}], None, None, {"doc": {"from": 1, "ops": ops}}) == (2, True, True)
    st = h.state()["doc"]
    assert st["windows"] == {"G1": {"kind": "graph"}} and "c5" not in st["excluded"] and len(st["excluded"]) == 999
    # a patch on a version the server does not hold changes nothing and is refused
    assert h.sync(3, [{"seq": 3}], None, None, {"doc": {"from": 1, "ops": [{"p": ["windows"], "v": {}}]}})[2] is False
    assert h.state()["doc"]["windows"] == {"G1": {"kind": "graph"}}
    # a malformed patch is refused, and the next patch is refused too until the part comes whole
    assert h.sync(4, [{"seq": 4}], None, None, {"doc": {"from": 2, "ops": [{"p": ["windows", "G2"], "v": 1}, {"p": ["windows"], "t": 0}]}})[2] is False
    assert h.sync(5, [{"seq": 5}], None, None, {"doc": {"from": 2, "ops": []}})[2] is False
    assert h.state()["doc"]["windows"] == {"G1": {"kind": "graph"}}
    wm.close(h.session)
    # after a reopen the server holds no version: the first patch is refused, the whole part is sent
    h = wm.open_ws("alice", "wp", "alice", False)
    assert h.sync(6, [{"seq": 6}], None, None, {"doc": {"from": 2, "ops": []}})[2] is False
    wm.close(h.session)
