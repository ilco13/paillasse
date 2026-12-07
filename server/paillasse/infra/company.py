"""Portal implementations of the IT interfaces. They are written when the portal pilot
(milestone 0c) confirms the infrastructure; until then each one says what it will do.
The interfaces they implement are in paillasse/interfaces.py."""

from __future__ import annotations

from typing import Mapping

from ..config import Config


class NotAvailableInMockup(RuntimeError):
    pass


class PortalHeaderIdentity:
    """User name from the portal header, set by the portal after LDAP authentication."""

    def __init__(self, cfg: Config, proxy_secret: str | None = None):
        self.header = cfg.identity_header.lower()
        self.admins = set(cfg.admins)

    def user_from_headers(self, headers: Mapping[str, str]) -> str | None:
        return headers.get(self.header) or None

    def is_admin(self, user: str) -> bool:
        return user in self.admins


class CompanyDataApi:
    def __init__(self, cfg: Config):
        raise NotAvailableInMockup("company data API: implemented at milestone 1 on the portal")


class NfsFileStorage:
    def __init__(self, cfg: Config):
        raise NotAvailableInMockup("NFS storage: confirmed at the portal pilot (milestone 0c)")


class MariaDbResultsStore:
    def __init__(self, cfg: Config):
        raise NotAvailableInMockup("MariaDB results store: confirmed at the portal pilot (milestone 0c)")


class ApiWaferGeometry:
    def __init__(self, cfg: Config):
        raise NotAvailableInMockup("wafer geometry from the data API: milestone 1")
