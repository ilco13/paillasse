"""Results store: versioned migrations, leases, team index (REQ-IT-004)."""

import time

from paillasse.infra.local import MIGRATIONS, SqliteResultsStore


def test_migrations_are_idempotent(tmp_path):
    p = tmp_path / "r.sqlite"
    s = SqliteResultsStore(p)
    assert s.schema_version == len(MIGRATIONS)
    s2 = SqliteResultsStore(p)
    assert s2.schema_version == len(MIGRATIONS)


def test_leases(tmp_path):
    s = SqliteResultsStore(tmp_path / "r.sqlite")
    assert s.acquire_lease("a/w", "alice", "s1")["ok"]
    assert not s.acquire_lease("a/w", "bob", "s2")["ok"]
    assert s.lease_holder("a/w")["user"] == "alice"
    s.release_lease("a/w", "s1")
    assert s.acquire_lease("a/w", "bob", "s2", ttl_s=0.01)["ok"]
    time.sleep(0.05)
    assert s.acquire_lease("a/w", "alice", "s3")["ok"]  # an expired lease is free


def test_index_and_search_respects_privacy(tmp_path):
    s = SqliteResultsStore(tmp_path / "r.sqlite")
    row = {"technology": "T28LP", "maskset": "M28A", "lot": "K2801", "wafer": 1, "test_plan": "PARAM_MOS", "release": "r1"}
    s.index_workspace("alice/pub", "alice", [row], False)
    s.index_workspace("alice/priv", "alice", [row], True)
    assert {h["key"] for h in s.search({"text": "K2801"}, "bob")} == {"alice/pub"}
    assert {h["key"] for h in s.search({"text": "K2801"}, "alice")} == {"alice/pub", "alice/priv"}
    assert s.counts_for("M28A", ["K2801"])["workspaces"] >= 1
