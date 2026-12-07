#!/usr/bin/env python3
"""Developer setup, from the repository: a project-local environment with Python 3.13, the pinned
packages (requirements-dev.lock) and the built web app. No administrator rights, nothing installed
system-wide.

    py -3.13 scripts/setup_dev.py        (Windows)
    python3.13 scripts/setup_dev.py      (Linux)

Uses `uv` when it is on the PATH (it can also fetch Python 3.13), else `venv` + `pip`.
Then: start-paillasse (or `python start-paillasse.py`).
"""

import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENV = ROOT / ".venv"
PY = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def run(*cmd, cwd=ROOT):
    print("+", " ".join(map(str, cmd)), flush=True)
    subprocess.run([str(c) for c in cmd], cwd=cwd, check=True, shell=os.name == "nt" and str(cmd[0]) in ("npm", "npx"))


def main() -> None:
    uv = shutil.which("uv")
    if not PY.exists():
        if uv:
            run(uv, "venv", "-p", "3.13", VENV)
        else:
            if sys.version_info[:2] != (3, 13):
                raise SystemExit(f"Python 3.13 is needed (this is {sys.version.split()[0]}); install it or install uv")
            run(sys.executable, "-m", "venv", VENV)
    if uv:
        run(uv, "pip", "install", "-p", PY, "-r", ROOT / "requirements-dev.lock")
        run(uv, "pip", "install", "-p", PY, "--no-deps", "-e", ROOT)
    else:
        run(PY, "-m", "pip", "install", "-r", ROOT / "requirements-dev.lock")
        run(PY, "-m", "pip", "install", "--no-deps", "-e", ROOT)
    if "--no-web" not in sys.argv:
        if not shutil.which("npm"):
            raise SystemExit("Node.js (npm) is needed to build the web app; or run with --no-web and copy web/dist")
        run("npm", "ci", cwd=ROOT / "web")
        run("npm", "run", "build", cwd=ROOT / "web")
    print("\nReady. Start with: start-paillasse   (or: python start-paillasse.py)")


if __name__ == "__main__":
    main()
