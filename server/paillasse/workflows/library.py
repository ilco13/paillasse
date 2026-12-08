"""The workflow library: the user's folder, a shared folder written only by administrators, and
the reference workflows shipped with Paillasse. One implementation over the FileStorage
interface, so the mockup (local folders) and the portal (NFS) share it.

Layout: <folder>/workflows/<name>/v<version>.json. Versions are immutable: saving writes the
next version; forking copies a version into the user's folder with `forked_from`."""

from __future__ import annotations

import json
import re
import tempfile
import time
from pathlib import Path

from .validate import validate

REFERENCE = Path(__file__).parent / "reference"


_NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")  # the schema's name pattern


class WorkflowError(ValueError):
    pass


class FileWorkflowLibrary:
    def __init__(self, files, identity):
        self.files = files
        self.identity = identity

    # ------------------------------------------------------------ folders
    def _dir(self, folder: str, owner: str) -> Path:
        if folder == "user":
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._@-]{0,119}", owner or "") or ".." in owner:
                raise WorkflowError(f"unknown user '{owner}'")
            return self.files.user_dir(owner) / "workflows"
        if folder == "shared":
            return self.files.shared_dir() / "workflows"
        if folder == "reference":
            return REFERENCE
        raise WorkflowError(f"unknown folder '{folder}'")

    def _versions(self, d: Path) -> list[int]:
        if not d.is_dir():
            return []
        return sorted(int(p.stem[1:]) for p in d.glob("v*.json") if p.stem[1:].isdigit())

    def _reference(self) -> dict[str, dict]:
        out = {}
        for p in sorted(REFERENCE.glob("*.json")):
            wf = json.loads(p.read_text())
            out[wf["name"]] = wf
        return out

    # ------------------------------------------------------------ reading
    def list(self, user: str) -> list[dict]:
        out = []
        for name, wf in self._reference().items():
            out.append(self._entry("reference", "", wf, [wf["version"]]))
        for folder, owner in (("shared", ""), ("user", user)):
            base = self._dir(folder, owner)
            if not base.is_dir():
                continue
            for d in sorted(base.iterdir()):
                vs = self._versions(d)
                if vs:
                    wf = json.loads((d / f"v{vs[-1]}.json").read_text())
                    out.append(self._entry(folder, owner, wf, vs, (d / f"v{vs[-1]}.json").stat().st_mtime))
        return out

    @staticmethod
    def _entry(folder, owner, wf, versions, mtime=None):
        return {"folder": folder, "owner": owner, "name": wf["name"], "title": wf.get("title", wf["name"]),
                "description": wf.get("description", ""), "author": wf.get("author", ""), "versions": versions,
                "latest": versions[-1], "steps": len(wf.get("steps", [])), "inputs": [i["name"] for i in wf.get("inputs", [])],
                "modified": time.strftime("%Y-%m-%d %H:%M", time.localtime(mtime)) if mtime else "",
                "forked_from": wf.get("forked_from")}

    def get(self, folder: str, name: str, user: str, owner: str = "", version: int | None = None) -> dict:
        if folder == "reference":
            wf = self._reference().get(name)
            if not wf:
                raise WorkflowError(f"no reference workflow '{name}'")
            return wf
        if not _NAME.fullmatch(name or ""):
            raise WorkflowError(f"no workflow '{name}' in the {folder} folder")
        d = self._dir(folder, owner or user) / name
        vs = self._versions(d)
        if not vs:
            raise WorkflowError(f"no workflow '{name}' in the {folder} folder")
        v = version or vs[-1]
        if v not in vs:
            raise WorkflowError(f"'{name}' has no version {v} (versions: {', '.join(map(str, vs))})")
        return json.loads((d / f"v{v}.json").read_text())

    # ------------------------------------------------------------ writing
    def save(self, folder: str, wf: dict, user: str) -> dict:
        if folder == "reference":
            raise WorkflowError("reference workflows are read-only: fork one to change it")
        if folder == "shared" and not self.identity.is_admin(user):
            raise WorkflowError("only administrators write to the shared folder: fork the workflow into your folder, or ask an administrator to publish it")
        if not _NAME.fullmatch(str(wf.get("name", ""))):
            raise WorkflowError("name: lower-case letters, digits, '-' and '_' (at most 64)")
        d = self._dir(folder, user) / str(wf.get("name", ""))
        vs = self._versions(d)
        wf = {**wf, "version": (vs[-1] + 1) if vs else 1, "author": wf.get("author") or user,
              "created": time.strftime("%Y-%m-%dT%H:%M:%S")}
        errs = validate(wf)
        if errs:
            raise WorkflowError("; ".join(errs[:8]))
        d.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=d, suffix=".tmp", delete=False) as f:
            json.dump(wf, f, indent=1)
        try:
            self.files.atomic_write(Path(f.name), d / f"v{wf['version']}.json")
        finally:
            Path(f.name).unlink(missing_ok=True)
        return {"folder": folder, "name": wf["name"], "version": wf["version"]}

    def fork(self, folder: str, name: str, user: str, owner: str = "", version: int | None = None, new_name: str | None = None) -> dict:
        wf = self.get(folder, name, user, owner, version)
        wf = {**wf, "name": new_name or wf["name"], "author": user,
              "forked_from": {"folder": folder, "owner": owner, "name": name, "version": wf["version"]}}
        return self.save("user", wf, user)
