# Paillasse — standalone mockup

Paillasse is a workbench for electrical characterisation and reliability engineers: find data,
plot it, clean it, extract parameters, analyse lifetimes (TDDB), and write the report.

This is the **standalone mockup** ([spec](docs/spec/mockup.md)): the same application, running on one
PC with no company infrastructure. Every IT component sits behind an interface with a local
implementation (used here) and a company implementation (used on the portal); switching is a change
in `config/paillasse.toml`, never in the code.

## Start

**Offline bundle (engineers):** unzip `paillasse-<version>-win_amd64.zip` anywhere, double-click
`start-paillasse.cmd`, pick a user. Chrome opens on the app. No installer, no network, no admin rights.

**From the repository (developers):**

```
py -3.13 scripts/setup_dev.py      # Windows (python3.13 on Linux): .venv, pinned packages, web build
start-paillasse                    # or: python start-paillasse.py
```

Options: `--user alice --user bob` (one browser port per user: 8443, 8444, …), `--data-root DIR`,
`--http` (plain http fallback), `--no-browser`. Other commands:

```
python start-paillasse.py reset --yes       # restore the mock data, empty the users' folders
python start-paillasse.py generate --seed N # regenerate the mock data
```

Stop with File › Quit, or by closing the console window: open workspaces are written back first.

## What runs locally

| Interface | Mockup implementation | Portal implementation |
| --- | --- | --- |
| Identity | local proxy header + user list (`config/paillasse.toml`) | portal header from LDAP |
| Data provider | mock provider + local HDF5 scan (`hdf5/`) | company data API |
| File storage | local data root (`users/<name>/`) | NFS |
| Results, team index, leases | `shared/results.sqlite` | MariaDB |
| Wafer geometry | `config/wafer_geometry.json` | data API |
| Workspace cache | `cache/` | server local disk |

The local proxy serves `https://localhost:8443` with a self-signed certificate made at first start,
adds the identity header and enforces the portal's security policy (WebAssembly allowed, no `eval`).

Data root (default `paillasse-data/` next to the program): `hdf5/` (mock data and `truth.json`, the
generator's true values), `users/<name>/`, `shared/`, `cache/`, `config/`.

## The first demo

Data selector (two releases of one test plan, "latest per wafer"), data browser with facets and
named selections, XY graphs with Y2 / expressions / Group by, box plot, distribution, wafer map,
lasso (curve and point mode) with exclude / restore / delete, cleaning rules, extraction of Vt, SS,
Ion and breakdown with linked table / curve / box plot, TDDB in CVS with per-lot offsets and JEDEC
checks, undo/redo (30 steps), workspace save / close / reopen on any screen size, PowerPoint report.

Windows are dockview panels: docked and tiled, or floating (Window › Floating windows, MDI mode);
the side bar and the inspector dock left or right (View menu, or ⇄ on their tab bar).

## Tests

```
.venv/bin/python -m pytest              # analysis vs true values, workspaces, API, config, results store
python e2e/run.py                       # engineer scenario through the GUI in Chromium (needs Node + Playwright)
cd web && npm test                      # expression / filter language
```

Requirement coverage: [docs/spec/requirements.md](docs/spec/requirements.md).

## Build the offline bundle

```
python scripts/make_bundle.py           # dist/paillasse-<version>-win_amd64.zip (embedded Python 3.13)
```
