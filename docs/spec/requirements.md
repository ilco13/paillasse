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
| MK-DATA-01 | Example HDF5 files ship with the app (`examples/hdf5`, read-only) with their true values (`truth.json`); written once by `scripts/make_example_data.py` (not part of the app); some sets spread over several files | `tests/test_example_files.py::test_examples_match_the_script_that_made_them`, all analysis tests |
| MK-DATA-03 | Load data › Files: every HDF5 file (examples, data folder) with what it holds, one or several loaded together, sets in several files marked, upload checked files to the data folder; By lot reads every file of a set | `tests/test_example_files.py`, e2e steps 2 and 7c |
| MK-DATA-04 | Use cases on the example files: Id–Vg at three Vd (Vt, SS, Ion, Ioff, DIBL vs truth), box plot by split, wafer maps (radial bowl), distributions (Pelgrom), matched pairs, Id–Vd, C(V), TDDB, EM, HCI, BTI, NVM, ramps | `tests/test_example_files.py`, e2e step 6b |
| MK-DATA-02 | Data selector technology → maskset → wafers → test plans and releases, two releases of one test plan, "latest per wafer" | `tests/test_api.py::test_catalog_and_load`, e2e step 2 |
| MK-UI-01 | Four screen zones in dockview (menu/toolbar, side bar, desktop of windows, inspector, status bar) | e2e (all steps) |
| MK-UI-02 | Windows docked or floating (MDI mode), side panels dockable left or right | Window and View menus; manual |
| MK-UI-03 | Data browser with facets, named selections, drag onto graphs | e2e step 3 |
| MK-GR-01 | XY graphs with Y2, expressions (gm), colour by, Group by; box plot, distribution, wafer map | e2e steps 3, 6 |
| MK-GR-02 | Display decimation: a point less than a pixel from the last drawn point of its curve (X, Y, Y2) is not drawn; redone for the plot size and the current view after a zoom or pan; header shows points drawn; data, selections and pictures keep every point | `web/tests/decimate.test.ts`, e2e step 4 |
| MK-GR-03 | Graph build speed: axes evaluated once per curve and expression while data and document are unchanged, typed arrays, pick table built on demand, unstyled pick points (2 000 curves × 1 401 points: first build 1.6 s → 0.53 s, rebuild 2.3 s → 0.30 s, heap 777 → 38 MB; `web/bench/build.bench.ts`); sync sends only the state parts that changed | `web/tests/build.test.ts`, e2e step 6b (sync frames) |
| MK-GR-04 | Command speed: a command works on a copy-on-write draft (only what it reaches is copied) and its undo patch comes from the draft, not from a diff of the whole document (a window command with 20 000 excluded curves: 37 ms → 0.07 ms); the sync sends a patch on the version the server holds, and the whole part only when the server holds no version or refuses the patch | `web/tests/draft.test.ts`, `tests/test_workspace.py::test_state_patches_apply_on_the_version_held_and_are_refused_otherwise`, e2e step 6b |
| MK-EXT-05 | Analysis › Extract › Value at / x at: target, lin/log/auto per axis, first/last/nearest crossing, explicit extrapolation through N end points within a limit, labelled "extrapolated" with the distance; Event / breakdown: combinable criteria, first/last, direction, timing, output, detector trace; status per device (initial, jump, drop/fuse, jump then fuse, censored at the end of the record); TDDB leaves initial failures out of the fit by default | `tests/test_extract_menus.py`, e2e step 7a |
| MK-SEL-01 | Lasso in curve and point mode; exclude, restore, delete; one undo step per action | e2e step 4 |
| MK-CLN-01 | Cleaning rules flag defective curves; nothing excluded until confirmed | `tests/test_cleaning.py`, e2e step 5 |
| MK-EXT-01 | Vt (max gm, constant current), SS, Ion recover the true values within tolerance | `tests/test_extraction.py` |
| MK-EXT-02 | Linked table, curve and box plot | e2e step 6 |
| MK-EXT-03 | User-defined recipes (new extraction methods as data): JSON steps of safe vectorised expressions (no Python reachable), validated step by step, tried on curves with each step's value, saved privately or (administrators) shared; used by extraction windows, workflows and scripts; reference literature recipes (Y-function, d²Id/dVg²) track the true Vt | `tests/test_recipes.py`, `tests/test_api.py::test_user_recipes_api`, e2e step 6a |
| MK-TDDB-01 | TDDB CVS: Weibull common β, per-lot offsets, acceleration models side by side, true values recovered | `tests/test_tddb.py` |
| MK-TDDB-02 | JEDEC checks with clause numbers, marked provisional until milestone 0b | `tests/test_tddb.py`, e2e step 7 |
| MK-TDDB-04 | TDDB CVS at several temperatures and areas: Arrhenius Ea and Poisson area scaling (each device's own area) fitted with β, γ and the lot offsets; lifetime at use V, T and area; mixed missing T or area refused; example set TDDB_CVS_TA (3 lots × 3 T × 3 areas × 3 V) recovered against its truth | `tests/test_tddb.py`, e2e step 10 |
| MK-TDDB-03 | TDDB CCS (time and charge to breakdown Qbd) and voltage ramps (VBD); modes never mixed | `tests/test_tddb.py`, `tests/test_reliability.py` |
| MK-STAT-01 | Life-data fits with the analytic gradient and Hessian of the censored likelihood (Newton-polished optimum, exact observed information, warning when not positive definite); profile-likelihood interval on the lifetime at use next to the Wald one (TDDB, EM), with a warning when they disagree | `tests/test_stats_quality.py` |
| MK-EXT-04 | SS over a decade of current, optional Savitzky-Golay gm for Vt_maxgm, trailing robust noise baseline, recipe parameters in the extraction window, `sg()` in expressions | `tests/test_extraction.py`, `tests/test_vectorised.py`, `web/tests/lang.test.ts` |
| MK-EM-01 | EM: resistance criterion or open, lognormal with common σ, Black's law with n and Ea fitted or fixed, JEP122H ranges, optional Jcrit, early failures, lifetime for N lines at a ppm target; true values recovered | `tests/test_reliability.py`, e2e step 7c |
| MK-DEG-01 | Degradation profiles (HCI NMOS/PMOS, NBTI, PBTI, custom; BJT deferred), kinetics chosen by AIC, global master curve with device scatter, classic method for comparison, dual verdict (time to criterion, drift after mission), extrapolation flagged | `tests/test_reliability.py`, e2e step 7c |
| MK-DEG-02 | BTI recovery per decade and measurement-delay correction (default on) | `tests/test_reliability.py` |
| MK-NVM-01 | NVM endurance (states, window, odd/even, distributions, array map, fail bits, limit "not per JEDEC" when extrapolated) and retention (Arrhenius, time to criterion, cycled vs fresh); checks provisional | `tests/test_reliability.py` |
| MK-DB-01 | Edit database: a tab per level, manual values override the source everywhere (graphs, filters, analyses), add column, fill down, set value, paste, CSV import/export, rules (expression, name pattern, lookup, wafer position, numbering) with a preview, one undo step per change, detail pane, linked selection | e2e step 7b; `test_workflows.py::test_script_endpoint_and_library_api` (manual attributes reach the server) |
| MK-WF-01 | Workflow file: versioned, schema-validated (`paillasse-workflow/1`), typed input slots, parameters, steps (commands or scripts), adaptation rules, outputs | `tests/test_workflows.py` |
| MK-WF-02 | Library: user folder, shared folder written only by administrators, reference workflows; immutable versions; forks; one implementation over the file-storage interface | `tests/test_workflows.py::test_library_versions_forks_and_shared` |
| MK-WF-03 | Record (undone steps dropped, loads become slots), editor, Run as Bind / Adapt / Validate (dry run) / Run / Review, provenance and "Rerun exactly" | e2e step 7d; manual |
| MK-WF-04 | Script console: Python in a sandboxed server process (syntax check, import whitelist, restricted builtins, CPU/memory/file limits, time limit) with the paillasse API; changes come back as undoable commands | `tests/test_workflows.py` (sandbox tests), e2e step 7d |
| MK-WF-05 | Reference workflows "MOS Vt, SS, Ion per geometry", "HCI qualification (JEDEC)" and "HTS / Stress Voiding" | `tests/test_workflows.py`, `tests/test_hts_workflow.py`, e2e steps 7d and 7e |
| MK-WF-06 | Configuration window first in every workflow with parameters: numbers, text, booleans, choices, HDF5 files picked from the data folders (several, with a filter), tables of rows (one column per setting, files columns, "every row"); defaults; last configuration remembered; inputs bound to the chosen files | `tests/test_hts_workflow.py::test_the_workflow_and_its_configuration_are_valid`, e2e steps 7d and 7e |
| MK-REP-02 | File › Export graphs to PowerPoint: one slide per graph window, the slide title is the graph title, panels tiled, every plotting window kind, hidden or minimised windows drawn | `tests/test_api.py::test_graphs_powerpoint_one_slide_per_graph`, e2e step 7f |
| MK-UI-MDI-02 | Floating windows: minimise to a bar at the bottom of the desktop and restore, maximise to the desktop, kept in the saved layout | e2e step 7f |
| MK-REP-03 | Edit › Copy graph (PNG and/or SVG on the clipboard) and File › Export graph as SVG / PNG for the active window: every plot of the window as laid out on screen, light theme by default, PNG drawn from the SVG at the chosen dpi and carrying it (pHYs) | `web/tests/prefs.test.ts`, e2e step 7g |
| MK-UI-PREF-01 | Edit › Preferences: personal settings saved as `users/<name>/preferences.json` (theme, MDI, digits, field history, category colour order, fixed colours per value, numeric scale, line width, marker size, new-graph legend and excluded style, picture dpi, width, colours, background, clipboard formats); invalid values fall back to the defaults; download and import | `tests/test_api.py::test_preferences_saved_as_json_per_user`, `web/tests/prefs.test.ts`, e2e step 7g |
| MK-ANA-INTERP-01 | Interpolation rule per bracketing pair (log only between positive points, curve-level span test), shared by server and browser; aggregated curves over the union of ranges where at least half the curves contribute; EM failure time on log t for log-spaced readouts, a line failed at its first readout is a failure; breakdown time at the level crossing | `tests/test_interp_rules.py`, `web/tests/interp.test.ts` |
| MK-WF-07 | HTS / stress voiding: the same devices before and after a bake, each side one or more files (split sets, retest files: latest measurement wins); per parameter % variation or decades against a criterion; pass, fail or missing per device in Edit database; box plots and distributions of the changes with the criterion; summary and failing devices | `tests/test_hts_workflow.py` (against `truth.json`), e2e step 7e |
| MK-HELP-01 | English manual in the app: a page per window and command (F1 on the active window), getting started, a standards page per mechanism, examples and demos; every command documented, every link valid | `web/tests/help.test.ts`, e2e step 7c |
| MK-WS-01 | Workspace save, close, reopen (also on a smaller screen); undo history kept, with no step limit, saved a step at a time as differences | `tests/test_workspace.py::test_round_trip`, `test_undo_history_saved_step_by_step`, `web/tests/undo.test.ts`, e2e step 8 |
| MK-WS-02 | Crash during write-back leaves no corrupted workspace; nothing lost | `tests/test_workspace.py::test_crash_during_write_back_keeps_last_good_copy` |
| MK-WS-03 | Leases: a second user opens read-only; private workspaces hidden; take-over by the same user | `tests/test_workspace.py`, e2e step 9 |
| MK-WS-04 | SQLite workspace in an xarray-compatible layout (CF ragged arrays) | `tests/test_workspace.py::test_xarray_compatible_layout` |
| MK-REP-01 | PowerPoint report from a neutral template (or `config/template.pptx`), native tables | `tests/test_api.py::test_report`, e2e step 8 |
| MK-RUN-01 | `start-paillasse`, reset command, offline bundle | `start-paillasse.py/.cmd`, `paillasse reset`, `scripts/make_bundle.py` |

## Not in the mockup yet

Step E checks that need a Windows PC: the offline check (network disconnected) and the clean-machine
check. Later milestones of the full spec: process splits, AC mission profiles (duty factors), BJT
degradation, live runs streamed from test benches, and the JESD22-A117 / JESD47 review of the NVM
checks.
