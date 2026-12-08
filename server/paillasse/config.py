"""Configuration: one data root, one config file. Paths and implementations come from here."""

from __future__ import annotations

import json
import shutil
import tomllib
from dataclasses import dataclass, field
from importlib import resources
from pathlib import Path

DEFAULT_FILES = ["paillasse.toml", "wafer_geometry.json", "hdf5_mapping.json", "jedec_defaults.json", "aliases.json", "degradation_profiles.json"]


PROGRAM_DIR = Path(__file__).resolve().parents[2]


def default_data_root() -> Path:
    """Default data root: `paillasse-data` next to the program folder."""
    return PROGRAM_DIR / "paillasse-data"


@dataclass
class Config:
    root: Path
    users: list[str]
    admins: list[str]
    implementations: dict[str, str]
    server: dict = field(default_factory=dict)
    data: dict = field(default_factory=dict)

    # Folder layout (docs/spec/mockup.md, "Mock data and local files")
    @property
    def hdf5_dir(self) -> Path:
        return self.root / "hdf5"

    @property
    def examples_dir(self) -> Path | None:
        """The example HDF5 files that ship with the program (read-only), or None when turned
        off ([data] examples = "" in paillasse.toml) or absent."""
        v = self.data.get("examples", "default")
        if not v:
            return None
        p = PROGRAM_DIR / "examples" / "hdf5" if v == "default" else Path(v)
        if not p.is_absolute():
            p = self.root / p
        return p if p.is_dir() else None

    @property
    def users_dir(self) -> Path:
        return self.root / "users"

    @property
    def shared_dir(self) -> Path:
        return self.root / "shared"

    @property
    def cache_dir(self) -> Path:
        return self.root / "cache"

    @property
    def config_dir(self) -> Path:
        return self.root / "config"

    def config_json(self, name: str) -> dict:
        """A config file from the data root, over the shipped defaults: sections added by a newer
        version (e.g. new mechanisms in jedec_defaults.json) appear without touching the user's file."""
        p = self.config_dir / name
        base = json.loads(resources.files("paillasse.defaults").joinpath(name).read_text("utf-8"))
        if not p.exists():
            return base
        user = json.loads(p.read_text("utf-8"))
        if isinstance(base, dict) and isinstance(user, dict):
            return {**base, **user}
        return user

    @property
    def identity_header(self) -> str:
        return self.server.get("identity_header", "X-Remote-User")


def ensure_layout(root: Path) -> None:
    """Create the data root folders and default config files on first start."""
    for sub in ("hdf5", "users", "shared", "cache", "config"):
        (root / sub).mkdir(parents=True, exist_ok=True)
    for name in DEFAULT_FILES:
        dst = root / "config" / name
        if not dst.exists():
            with resources.as_file(resources.files("paillasse.defaults").joinpath(name)) as src:
                shutil.copyfile(src, dst)


def load_config(root: Path | None = None) -> Config:
    root = Path(root or default_data_root()).resolve()
    ensure_layout(root)
    data = tomllib.loads((root / "config" / "paillasse.toml").read_text("utf-8"))
    users = data.get("users", {})
    cfg = Config(
        root=root,
        users=list(users.get("list", ["alice"])),
        admins=list(users.get("admins", [])),
        implementations=dict(data.get("implementations", {})),
        server=dict(data.get("server", {})),
        data=dict(data.get("data", {})),
    )
    for u in cfg.users:
        (cfg.users_dir / u).mkdir(parents=True, exist_ok=True)
    return cfg
