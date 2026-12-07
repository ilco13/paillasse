# Mockup requirements and where they are checked

The [full spec](https://claude.ai/artifact/NpaiJmUmRr76Hm7vdivpZu) stays the reference for every
feature and its requirement IDs. The mockup spec is [mockup.md](mockup.md). The IDs below (MK-…)
number the mockup's own requirements, so every test can say what it checks.

| ID | Requirement (mockup spec) | Checked by |
| --- | --- | --- |
| MK-IT-01 | Each IT component behind an interface, local and company implementations, switched by configuration only | `tests/test_config.py` |
| MK-IT-02 | Local proxy adds the identity header; the backend refuses requests that did not come through it | `tests/test_api.py::test_identity_required` |
| MK-IT-03 | Security policy: WebAssembly allowed, no `eval` / `new Function` (CSP from the proxy) | `e2e/scenario.js` (fails on any CSP violation) |
| MK-IT-04 | HTTPS / wss with a self-signed certificate made at first start; plain http fallback (`--http`) | `server/paillasse/certs.py`, manual start |
| MK-IT-05 | Results, team index and leases in local SQLite with versioned migrations | `tests/test_results_store.py` |
| MK-DATA-01 | Seeded generator writes the mock HDF5 data with its true values (`hdf5/truth.json`) | `tests/conftest.py` (generates), all analysis tests |
| MK-DATA-02 | Data selector technology → maskset → wafers → test plans and releases, two releases of one test plan, "latest per wafer" | `tests/test_api.py::test_catalog_and_load`, e2e step 2 |
| MK-UI-01 | Four screen zones in dockview (menu/toolbar, side bar, desktop of windows, inspector, status bar) | e2e (all steps) |
| MK-UI-02 | Windows docked or floating (MDI mode), side panels dockable left or right | Window and View menus; manual |
| MK-UI-03 | Data browser with facets, named selections, drag onto graphs | e2e step 3 |
| MK-GR-01 | XY graphs with Y2, expressions (gm), colour by, Group by; box plot, distribution, wafer map | e2e steps 3, 6 |
| MK-SEL-01 | Lasso in curve and point mode; exclude, restore, delete; one undo step per action | e2e step 4 |
| MK-CLN-01 | Cleaning rules flag defective curves; nothing excluded until confirmed | `tests/test_cleaning.py`, e2e step 5 |
| MK-EXT-01 | Vt (max gm, constant current), SS, Ion recover the true values within tolerance | `tests/test_extraction.py` |
| MK-EXT-02 | Linked table, curve and box plot | e2e step 6 |
| MK-TDDB-01 | TDDB CVS: Weibull common β, per-lot offsets, acceleration models side by side, true values recovered | `tests/test_tddb.py` |
| MK-TDDB-02 | JEDEC checks with clause numbers, marked provisional until milestone 0b | `tests/test_tddb.py`, e2e step 7 |
| MK-WS-01 | Workspace save, close, reopen (also on a smaller screen); undo history kept (30 steps) | `tests/test_workspace.py::test_round_trip`, e2e step 8 |
| MK-WS-02 | Crash during write-back leaves no corrupted workspace; nothing lost | `tests/test_workspace.py::test_crash_during_write_back_keeps_last_good_copy` |
| MK-WS-03 | Leases: a second user opens read-only; private workspaces hidden; take-over by the same user | `tests/test_workspace.py`, e2e step 9 |
| MK-WS-04 | SQLite workspace in an xarray-compatible layout (CF ragged arrays) | `tests/test_workspace.py::test_xarray_compatible_layout` |
| MK-REP-01 | PowerPoint report from a neutral template (or `config/template.pptx`), native tables | `tests/test_api.py::test_report`, e2e step 8 |
| MK-RUN-01 | `start-paillasse`, reset command, offline bundle | `start-paillasse.py/.cmd`, `paillasse reset`, `scripts/make_bundle.py` |

## Not in the mockup yet

Step E checks that need a Windows PC: the offline check (network disconnected) and the clean-machine
check. Later milestones of the full spec: Edit database, EM, HCI, BTI, NVM analyses (their mock data
is generated already), process splits, mission profiles, workflows and live runs.
