"""Switching an IT component is a configuration change only (REQ-IT-001)."""

import pytest

from conftest import SECRET
from paillasse.config import load_config
from paillasse.infra import company, local
from paillasse.infra.factory import REGISTRY, build


def _set(root, kind, name):
    p = root / "config" / "paillasse.toml"
    s = p.read_text()
    import re
    s = re.sub(rf'(?m)^{kind}\s*=\s*".*"$', f'{kind} = "{name}"', s)
    p.write_text(s)


def test_default_is_local(infra):
    assert isinstance(infra.data, local.MockDataProvider)
    assert isinstance(infra.results, local.SqliteResultsStore)


def test_company_implementations_are_selected_by_config(root):
    _set(root, "data_provider", "company-api")
    with pytest.raises(company.NotAvailableInMockup):
        build(load_config(root), SECRET)
    _set(root, "data_provider", "mock")
    _set(root, "identity", "portal-header")
    inf = build(load_config(root), SECRET)
    assert isinstance(inf.identity, company.PortalHeaderIdentity)
    # the user name becomes a folder name: a header that is not a plain name is no identity
    h = inf.cfg.identity_header.lower()
    assert inf.identity.user_from_headers({h: "j.doe@corp"}) == "j.doe@corp"
    for bad in ("../alice", "a/b", "..", "", "x\\y"):
        assert inf.identity.user_from_headers({h: bad}) is None, bad


def test_unknown_implementation_is_a_clear_error(root):
    _set(root, "results_store", "oracle")
    with pytest.raises(ValueError, match="unknown implementation 'oracle'"):
        build(load_config(root), SECRET)


def test_every_component_has_both_implementations():
    for kind, impls in REGISTRY.items():
        assert len(impls) >= 2, kind
