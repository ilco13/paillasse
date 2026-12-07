#!/usr/bin/env python3
"""Build the offline bundle: one zip with an embedded Python 3.13, the pinned packages, the built
web app and the mock data. Unzip anywhere and double-click start-paillasse.cmd: no installer, no
network, no administrator rights.

    python scripts/make_bundle.py [--platform win_amd64] [--out dist] [--python-zip FILE] [--no-data]

Needs network while building (python.org embeddable zip and wheels from the package registry),
unless --python-zip and a wheel folder (--wheels DIR) are given. The web app must be built first
(scripts/setup_dev.py). The mock data is generated with the fixed seed, so every bundle holds the
same data and true values.
"""

import argparse
import io
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PY_VERSION = "3.13.11"
EMBED_URL = "https://www.python.org/ftp/python/{v}/python-{v}-embed-amd64.zip"
FILES = ["start-paillasse.py", "start-paillasse.cmd", "README.md", "pyproject.toml", "requirements.lock"]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--platform", default="win_amd64")
    ap.add_argument("--out", default=str(ROOT / "dist"))
    ap.add_argument("--python-zip", help="embeddable Python zip already downloaded")
    ap.add_argument("--wheels", help="folder of wheels already downloaded (pip download)")
    ap.add_argument("--no-data", action="store_true", help="leave the mock data out (generated at first start)")
    ap.add_argument("--no-python", action="store_true", help="no embedded Python (for a test on Linux)")
    a = ap.parse_args()

    sys.path.insert(0, str(ROOT / "server"))
    from paillasse import __version__

    out = Path(a.out)
    stage = out / f"paillasse-{__version__}"
    if stage.exists():
        shutil.rmtree(stage)
    stage.mkdir(parents=True)
    dist = ROOT / "web" / "dist"
    if not (dist / "index.html").exists():
        raise SystemExit("web/dist is missing: run scripts/setup_dev.py (or npm run build in web/) first")

    # program files
    for f in FILES:
        shutil.copy2(ROOT / f, stage / f)
    shutil.copytree(ROOT / "server", stage / "server", ignore=shutil.ignore_patterns("__pycache__", "*.egg-info"))
    shutil.copytree(dist, stage / "web" / "dist")

    # embedded Python + packages
    if not a.no_python:
        py = stage / "python"
        raw = Path(a.python_zip).read_bytes() if a.python_zip else urllib.request.urlopen(EMBED_URL.format(v=PY_VERSION)).read()
        zipfile.ZipFile(io.BytesIO(raw)).extractall(py)
        site = py / "Lib" / "site-packages"
        site.mkdir(parents=True)
        pth = next(py.glob("python3*._pth"))
        pth.write_text(pth.read_text().replace("#import site", "import site") + "Lib\\site-packages\n..\\server\n")
        if shutil.which("uv"):
            plat = {"win_amd64": "x86_64-pc-windows-msvc"}.get(a.platform, a.platform)
            cmd = ["uv", "pip", "install", "--target", str(site), "--python-platform", plat, "--python-version", "3.13",
                   "--only-binary", ":all:", "-r", str(ROOT / "requirements.lock")]
        else:
            cmd = [sys.executable, "-m", "pip", "install", "--target", str(site), "--platform", a.platform,
                   "--python-version", "3.13", "--implementation", "cp", "--only-binary=:all:", "--no-compile",
                   "-r", str(ROOT / "requirements.lock")]
        if a.wheels:
            cmd += ["--no-index", "--find-links", a.wheels]
        subprocess.run(cmd, check=True)

    # mock data with its true values (seeded: identical in every bundle)
    if not a.no_data:
        from paillasse.mock.generator import generate
        generate(stage / "paillasse-data" / "hdf5")

    zpath = out / f"paillasse-{__version__}-{a.platform if not a.no_python else 'nopython'}.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for p in sorted(stage.rglob("*")):
            z.write(p, p.relative_to(out))
    print(f"bundle: {zpath} ({zpath.stat().st_size / 1e6:.0f} MB)")


if __name__ == "__main__":
    main()
