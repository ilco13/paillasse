"""Shared fixtures. The mock data is generated once per test run (about 25 s) into a temporary
data root, or taken from PAILLASSE_TEST_DATA (a data root that already holds hdf5/truth.json)."""

import json
import os
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))

from paillasse.config import load_config  # noqa: E402
from paillasse.infra.factory import build  # noqa: E402
from paillasse.mock.generator import generate  # noqa: E402

SECRET = "test-secret"


@pytest.fixture(scope="session")
def hdf5_dir(tmp_path_factory) -> Path:
    given = os.environ.get("PAILLASSE_TEST_DATA")
    if given and (Path(given) / "hdf5" / "truth.json").exists():
        return Path(given) / "hdf5"
    out = tmp_path_factory.mktemp("hdf5")
    generate(out)
    return out


@pytest.fixture(scope="session")
def truth(hdf5_dir) -> dict:
    return json.loads((hdf5_dir / "truth.json").read_text())


@pytest.fixture()
def root(tmp_path, hdf5_dir) -> Path:
    """A fresh data root whose hdf5/ points at the generated data (symlink, or a copy on Windows)."""
    r = tmp_path / "data"
    r.mkdir()
    try:
        (r / "hdf5").symlink_to(hdf5_dir, target_is_directory=True)
    except OSError:
        shutil.copytree(hdf5_dir, r / "hdf5")
    load_config(r)  # creates the layout and default config
    return r


@pytest.fixture()
def cfg(root):
    return load_config(root)


@pytest.fixture()
def infra(cfg):
    return build(cfg, SECRET)


@pytest.fixture(scope="session")
def session_infra(tmp_path_factory, hdf5_dir):
    r = tmp_path_factory.mktemp("sroot")
    try:
        (r / "hdf5").symlink_to(hdf5_dir, target_is_directory=True)
    except OSError:
        shutil.copytree(hdf5_dir, r / "hdf5")
    return build(load_config(r), SECRET)


def truth_key(attrs: dict) -> str:
    return f"{attrs['lot']}/W{int(attrs['wafer']):02d}/{attrs['die']}/{attrs['device']}/{attrs['release']}"


def as_dict(c) -> dict:
    return {"id": c.id, "attrs": c.attrs, "arrays": c.arrays, "x": c.x, "y": c.y}
