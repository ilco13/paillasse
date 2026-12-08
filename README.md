# Paillasse — standalone mockup

Paillasse is a workbench for electrical characterisation and reliability engineers: find data,
plot it, clean it, extract parameters, analyse lifetimes (TDDB, EM, HCI, BTI, NVM), complete the
database, automate with workflows and scripts, and write the report.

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
python start-paillasse.py reset --yes       # empty the users' folders (workspaces, shared results)
```

Stop with File › Quit, or by closing the console window: open workspaces are written back first.

## What runs locally

| Interface | Mockup implementation | Portal implementation |
| --- | --- | --- |
| Identity | local proxy header + user list (`config/paillasse.toml`) | portal header from LDAP |
| Data provider | HDF5 files: the examples (`examples/hdf5`) and the data folder (`hdf5/`) | company data API |
| File storage | local data root (`users/<name>/`) | NFS |
| Results, team index, leases | `shared/results.sqlite` | MariaDB |
| Wafer geometry | `config/wafer_geometry.json` | data API |
| Workspace cache | `cache/` | server local disk |

The local proxy serves `https://localhost:8443` with a self-signed certificate made at first start,
adds the identity header and enforces the portal's security policy (WebAssembly allowed, no `eval`).

Data root (default `paillasse-data/` next to the program): `hdf5/` (your HDF5 files, and the ones
uploaded from Load data), `users/<name>/`, `shared/`, `cache/`, `config/`.

## Data

The app has no built-in data: it reads HDF5 files. **File › Load data… › Files** lists them, by
folder, and loads one or several; files can be uploaded from the browser. The example files ship in
`examples/hdf5` (read-only; MOS parameters with Id–Vg at three Vd, Id–Vd, C(V), TDDB, EM, HCI, BTI,
NVM, ramps; some sets spread over several files on purpose) with the model's true values in
`examples/hdf5/truth.json`. They were written once by `scripts/make_example_data.py`, which is not
part of the app; `--check` verifies that the committed files match it.

## The first demo

Data selector (two releases of one test plan, "latest per wafer"), data browser with facets and
named selections, XY graphs with Y2 / expressions / Group by, box plot, distribution, wafer map,
lasso (curve and point mode) with exclude / restore / delete, cleaning rules, extraction of Vt, SS,
Ion and breakdown with linked table / curve / box plot, TDDB in CVS with per-lot offsets and JEDEC
checks, undo/redo (no step limit, kept with the workspace), workspace save / close / reopen on any screen size, PowerPoint report.

Reliability: TDDB in CVS, CCS (Qbd) and voltage ramps; electromigration (Black's law, N lines at a
ppm target); degradation with profiles for HCI NMOS/PMOS, NBTI and PBTI (master curve, recovery and
measurement-delay correction); NVM endurance and retention. Each window ends with its JEDEC checks.

Edit › Edit database completes and corrects the attributes per maskset, lot, wafer, die, device and
test plan (rules, CSV, paste); manual values override the source everywhere. The Workflow menu
records, edits and runs workflows (configuration window, bind, adapt, dry run, run, review,
provenance, rerun exactly) from a library with user, shared and reference folders (among them
HTS / Stress Voiding: the same devices before and after a bake, compared device by device), and
opens the script console (Python in a server sandbox). Help › Manual (F1) is the full user manual, with a page per window and command.

Windows are dockview panels: docked and tiled, or floating (Window › Floating windows, MDI mode);
the side bar and the inspector dock left or right (View menu, or ⇄ on their tab bar).

## Tests

```
.venv/bin/python -m pytest              # analysis vs true values, workspaces, API, config, results store
python e2e/run.py                       # engineer scenario through the GUI in Chromium (needs Node + Playwright)
cd web && npm test                      # expression / filter language, the manual (commands, links)
```

Requirement coverage: [docs/spec/requirements.md](docs/spec/requirements.md).

## Build the offline bundle

```
python scripts/make_bundle.py           # dist/paillasse-<version>-win_amd64.zip (embedded Python 3.13)
```

## License

Apache License 2.0: anyone may use, fork, change and redistribute the code, also in other
products, provided they keep the license and the [NOTICE](NOTICE) and say what they changed.
See [LICENSE](LICENSE). Dependencies keep their own (permissive) licenses.
