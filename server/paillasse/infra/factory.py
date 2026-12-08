"""Build the implementations named in the config file. This is the only place that knows them."""

from __future__ import annotations

from dataclasses import dataclass

from ..config import Config
from . import company, local
from ..analysis.extract import RECIPES
from ..analysis.recipes import RecipeLibrary
from ..workflows.library import FileWorkflowLibrary

REGISTRY = {
    "identity": {"local-proxy": local.LocalProxyIdentity, "portal-header": company.PortalHeaderIdentity},
    "data_provider": {"mock": local.MockDataProvider, "company-api": company.CompanyDataApi},
    "file_storage": {"local": local.LocalFileStorage, "nfs": company.NfsFileStorage},
    "results_store": {"sqlite": lambda cfg: local.SqliteResultsStore(cfg.shared_dir / "results.sqlite"),
                      "mariadb": company.MariaDbResultsStore},
    "wafer_geometry": {"file": local.FileWaferGeometry, "api": company.ApiWaferGeometry},
    "workspace_cache": {"local": local.LocalWorkspaceCache, "server-disk": local.LocalWorkspaceCache},
}


@dataclass
class Infra:
    cfg: Config
    identity: object
    data: object
    files: object
    results: object
    geometry: object
    cache: object
    workflows: object = None
    recipes: object = None


def build(cfg: Config, proxy_secret: str | None) -> Infra:
    impl = cfg.implementations

    def make(kind, *extra):
        name = impl.get(kind)
        try:
            cls = REGISTRY[kind][name]
        except KeyError:
            raise ValueError(f"config: unknown implementation '{name}' for '{kind}' (choices: {', '.join(REGISTRY[kind])})")
        return cls(cfg, *extra)

    infra = Infra(cfg, make("identity", proxy_secret), make("data_provider"), make("file_storage"),
                  make("results_store"), make("wafer_geometry"), make("workspace_cache"))
    # one library over the FileStorage interface, whichever storage the config chose
    infra.workflows = FileWorkflowLibrary(infra.files, infra.identity)
    infra.recipes = RecipeLibrary(infra.files, infra.identity, RECIPES)
    return infra
