"""Shared fixtures. The data are the example HDF5 files (examples/hdf5) and their true values."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))

from paillasse.config import load_config  # noqa: E402
from paillasse.infra.factory import build  # noqa: E402

SECRET = "test-secret"


EXAMPLES = Path(__file__).resolve().parents[1] / "examples" / "hdf5"


@pytest.fixture(scope="session")
def hdf5_dir() -> Path:
    """The example HDF5 files (committed, read-only) and their true values."""
    assert (EXAMPLES / "truth.json").exists(), "examples/hdf5 is missing: run scripts/make_example_data.py"
    return EXAMPLES


@pytest.fixture(scope="session")
def truth(hdf5_dir) -> dict:
    return json.loads((hdf5_dir / "truth.json").read_text())


@pytest.fixture()
def root(tmp_path) -> Path:
    """A fresh data root (empty data folder); the examples are read from examples/hdf5."""
    r = tmp_path / "data"
    r.mkdir()
    load_config(r)  # creates the layout and default config
    return r


@pytest.fixture()
def cfg(root):
    return load_config(root)


@pytest.fixture()
def infra(cfg):
    return build(cfg, SECRET)


@pytest.fixture(scope="session")
def session_infra(tmp_path_factory):
    return build(load_config(tmp_path_factory.mktemp("sroot")), SECRET)


def truth_key(attrs: dict) -> str:
    return f"{attrs['lot']}/W{int(attrs['wafer']):02d}/{attrs['die']}/{attrs['device']}/{attrs['release']}"


def as_dict(c) -> dict:
    return {"id": c.id, "attrs": c.attrs, "arrays": c.arrays, "x": c.x, "y": c.y}
