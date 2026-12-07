#!/usr/bin/env python3
"""Start Paillasse (standalone mockup): server, local proxy and Chrome, in one command.

Works from the repository (after `python scripts/setup_dev.py`) and from the offline bundle
(embedded Python in ./python). Arguments are passed to `paillasse start` (see --help).
"""

import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _project_python() -> Path | None:
    for p in (HERE / "python" / "python.exe", HERE / ".venv" / "Scripts" / "python.exe", HERE / ".venv" / "bin" / "python"):
        if p.exists():
            return p
    return None


def main() -> None:
    py = _project_python()
    if py and Path(sys.executable).resolve() != py.resolve() and not os.environ.get("PAILLASSE_NO_REEXEC"):
        env = dict(os.environ, PAILLASSE_NO_REEXEC="1")
        raise SystemExit(subprocess.call([str(py), str(Path(__file__).resolve()), *sys.argv[1:]], env=env))
    if sys.version_info[:2] != (3, 13):
        print(f"Paillasse needs Python 3.13 (this is {sys.version.split()[0]}). Run: python scripts/setup_dev.py")
        raise SystemExit(1)
    sys.path.insert(0, str(HERE / "server"))
    from paillasse.cli import main as cli_main

    cli_main(sys.argv[1:])


if __name__ == "__main__":
    main()
