# Handover — Paillasse standalone mockup, state at Dec 8, 2026

For a coding agent (or developer) taking over. It says **what exists, where it lives, what
tests guard it, and which rules must not be broken**. The product spec is `mockup.md` (and the
full spec it links to); requirement coverage is `requirements.md`; short rules are in
`AGENTS.md`. When this file and the code disagree, the code and its tests win: fix this file.

## 1. Run, test, push

| What | Command (from the repo root) |
| --- | --- |
| Set up (once) | `python3.13 scripts/setup_dev.py` (creates `.venv` with the pinned packages, builds the web app) |
| Start | `start-paillasse` (Windows) or `python start-paillasse.py` (entry point `paillasse.cli:main`: picks the user, opens `https://localhost:<port>`) |
| Server tests | `.venv/bin/python -m pytest` (≈230 tests, ≈2 min) |
| Web checks | `cd web && npx tsc --noEmit && npm test` (vitest) |
| Build the web app | `cd web && npm run build` (**required before e2e**: e2e serves `web/dist`) |
| End to end | `.venv/bin/python e2e/run.py` (Playwright, Chromium; ≈10 min; prints `step n: …`) |
| Offline bundle | `python scripts/make_bundle.py` |
| Example data | `python scripts/make_example_data.py` (then commit the files; `--check` must pass) |

All four checks pass before every push. The e2e scenario (`e2e/scenario.js`) is the
acceptance test of the whole app: it walks steps 1–9 of `mockup.md`, then the later features (6a–7g).
If you change a visible behaviour, update the scenario in the same commit.

## 2. Architecture

```
browser (TypeScript, Vite, BokehJS, dockview)
   │  HTTPS + WSS, same origin
local proxy  server/paillasse/proxy.py   adds identity + per-launch secret, CSP, Origin check
   │  http://127.0.0.1 (random port)
FastAPI app  server/paillasse/app.py     every /api route, the /ws WebSocket
   ├─ infra/factory.py → infra/local.py (mockup) | infra/company.py (portal) — chosen by config/paillasse.toml
   ├─ data/hdf5_reader.py               HDF5 → curves (mapping in defaults/hdf5_mapping.json)
   ├─ workspace/store.py                SQLite workspaces: open copy in cache, write-back, leases, sync
   ├─ analysis/*                        extraction, recipes, statistics, TDDB, EM, degradation, NVM, JEDEC
   ├─ workflows/*                       library, validation (schema.json), script sandbox
   └─ report/pptx_report.py             PowerPoint
```

The **same code** runs on the portal: only `infra/company.py` differs. Never add a
mockup-only branch elsewhere (`if local: …`).

### 2.1 Server (Python 3.13, `server/paillasse/`)

| File | Role | Main tests |
| --- | --- | --- |
| `cli.py` | start-up: pick user, certificate (`certs.py`), start backend + proxy, open the browser | e2e |
| `proxy.py` | identity header, secret, CSP, `cross_site()` refusal (CSRF / WebSocket hijacking), upload limit | `test_proxy.py` |
| `app.py` | routes; identity middleware (secret check, Content-Length limit); errors as `{"error": sentence}` | `test_api.py`, most tests |
| `config.py` | loads `config/paillasse.toml` (falls back to `defaults/`) | `test_config.py` |
| `infra/local.py` | data provider (HDF5 scan, uploads), user folders, cache, SQLite results / index / leases, recipes store | `test_results_store.py`, `test_example_files.py` |
| `data/hdf5_reader.py` | reads files in place; `path()` keeps every path inside its root | `test_example_files.py` |
| `workspace/store.py` | `WorkspaceManager` (list, create, open, close, write-back), `Handle` (curves, state, history, sync), `check_name` | `test_workspace.py`, `test_api.py` |
| `analysis/extract.py` | built-in recipes (Vt, SS, Ion, gm, breakdown…), `detect_event`, `RECIPES`, `CRITERIA` | `test_extraction.py`, `test_extract_menus.py`, `test_vectorised.py` |
| `analysis/interp.py` | `value_at`, `x_at`, `end_line`, extrapolation rules (kind, distance) | `test_interp_rules.py` |
| `analysis/recipes.py` | user recipes as data: AST-checked expression language (no eval), `needs_of`, store; `recipes_builtin/`: the built-ins written as recipes (examples, checked against the code) | `test_recipes.py` |
| `analysis/stats.py`, `tddb.py`, `em.py`, `degradation.py`, `nvm.py`, `jedec.py`, `cleaning.py` | analyses | `test_reliability.py`, `test_tddb.py`, `test_stats_quality.py`, `test_cleaning.py` |
| `workflows/library.py`, `validate.py`, `schema.json`, `reference/` | workflow library (versions immutable, fork) | `test_workflows.py`, `test_hts_workflow.py` |
| `workflows/sandbox.py` + `runner.py` | user scripts in a child process | `test_workflows.py` |
| `report/pptx_report.py` | PowerPoint (neutral template) | `test_api.py::test_report` |

Mock data: `examples/hdf5/*.h5` (committed, read-only) with the true values in
`examples/hdf5/truth.json`. Analysis tests compare against the truth: if you change
the generator, the tests tell you which numbers moved.

### 2.2 Web (`web/src/`)

| File | Role | Tests |
| --- | --- | --- |
| `store.ts` | the document (`Doc`), document commands (`apply`), `Store.dispatch` | `undo.test.ts` |
| `draft.ts` | copy-on-write draft used by every command; `finishWithPatch` → `{doc, fwd, back, fresh}` | `draft.test.ts` |
| `history.ts` | undo/redo as differences (`diff`, `patch`) | `undo.test.ts` |
| `api.ts` | HTTP calls, `fetchArrays` (binary), `Sync` (WebSocket: commands + state patches) | e2e (sync assertions) |
| `data.ts` | curve metadata, arrays cache, effective attributes (database rules), selection, colours | `build.test.ts` |
| `lang/expr.ts`, `filter.ts`, `interp.ts` | expression and filter languages (own parser + evaluator, **no eval**) | `lang.test.ts`, `interp.test.ts` |
| `graphs/build.ts` | graph model → plot data (XY, box, distribution, wafer map); `graphTables` (Excel) | `build.test.ts` |
| `graphs/adapter.ts` | **the only file that imports BokehJS** | e2e |
| `graphs/decimate.ts` | sub-pixel point dropping (redone on zoom) | `decimate.test.ts` |
| `ui/commands.ts` | every UI command (menus, toolbar, shortcuts) | `help.test.ts` (each documented) |
| `ui/app.ts`, `sidebar.ts`, `inspector.ts`, `fields.ts`, `selection.ts`, `graphview.ts` | screen zones, dockview windows | e2e |
| `ui/dataselector.ts`, `database.ts`, `extraction.ts`, `recipes.ts`, `tddb.ts`, `reliability.ts`, `workflows.ts`, `wfconfig.ts`, `workspaces.ts`, `preferences.ts` | feature windows | e2e |
| `ui/picture.ts` | graph → SVG / PNG (clipboard, export, PowerPoint) | e2e 7f–7g |
| `xlsx.ts` | minimal .xlsx writer (zip + deflate through CompressionStream), `csvCell` | `xlsx.test.ts` |
| `workflows/engine.ts` | runs workflow steps as commands, records runs | e2e 7d–7e |
| `help/help.ts`, `markdown.ts`, `pages/*.md` | the manual (own Markdown → DOM, no HTML injection) | `help.test.ts` |
| `prefs.ts` | user preferences (JSON on the server) | `prefs.test.ts` |

## 3. Invariants — do not break

1. **No eval anywhere in the browser.** CSP is `script-src 'self' 'wasm-unsafe-eval'`. No
   `eval`, `new Function`, BokehJS `CustomJS`, BokehJS WebGL. Vite keeps class names
   (`esbuild.keepNames`) because BokehJS derives CSS classes from them. Expressions, filters and
   recipes are parsed and interpreted by our own code.
2. **No HTML from data.** Build the DOM with `h()` / `textContent`. The only `innerHTML` is a
   constant string (Quit). Error messages from the server are shown as text.
3. **Every user action is a named command** (`store.ts` for document commands, `ui/commands.ts`
   for the rest), reachable from one place, and documented: each command has a
   `{{command:name}}` line on a help page, and every help link resolves (`help.test.ts`).
4. **Document commands** change a copy-on-write draft in place: never `structuredClone` the
   document, never keep a draft object after the command returns, never change `store.doc`
   (it is frozen). A new document command needs a case in `undo.test.ts` (undo and redo exactly).
5. **Sync protocol** (`api.ts` `Sync` ↔ `store.py` `Handle.sync`): commands carry a sequence
   number; the state goes per key, as a patch on the version the server holds (`patch: {key:
   {from, ops}}`) or whole with `versions`. The server answers `state: false` when it cannot
   apply a patch (version mismatch, bad ops) and the client resends the whole state. A bad patch
   must leave the server's copy unchanged (it works on a copy). Keep both sides in step.
6. **Workspaces**: the open copy lives in the cache; write-back is atomic; one writer per
   workspace (lease); other users open read-only; a **private** workspace is invisible to others
   (list, open, download). Names and owners from the browser go through `check_name` /
   `_known_owner`: nothing leaves `users/<owner>/workspaces/`, and no folder is created for an
   unknown user.
7. **Script sandbox** (`workflows/sandbox.py` + `runner.py`) has three layers; keep all three:
   - a syntax check (whitelisted imports, no `_` attributes, `FORBIDDEN_ATTRS`, no `global`…);
   - module *views* (`_ModuleView`): a script never gets a real module, and a view never hands
     out another module except the whitelisted numpy submodules (modules re-export modules:
     `re.enum.bltns` is `builtins`, `json.codecs` opens files);
   - an audit hook armed just before the script runs: refuses open, os, subprocess, socket,
     imports, compile/exec (after the script's own start), frame access, private type writes;
   plus process limits (time, memory, `-I -B` interpreter, minimal environment, one process per run).
   Test any change with the cases in `test_workflows.py::test_sandbox_refuses`.
8. **Recipes are data**: user recipes are JSON checked by `compile_recipe` (names `NAME`, whitelisted
   functions, numeric parameters only); never evaluate them with Python's eval.
9. **The proxy is the only way in**: the app accepts the identity only with the per-launch secret.
   The proxy refuses cross-site requests (`cross_site`): foreign `Origin`, WebSocket without Origin,
   `Sec-Fetch-Site: cross-site` on non-GET requests.
10. **Dependencies are pinned** (`pyproject.toml`, `requirements*.lock`, `web/package-lock.json`).
    No new dependency without a reason; the offline bundle must still build.
11. **Numbers are checked against truth**: an analysis change that moves a value in `truth.json`
    tests needs an explanation, not a tolerance bump.

## 4. Features and where they live

| Feature (help page) | Web | Server | Tests |
| --- | --- | --- | --- |
| Data selector, upload, examples (`data-selector.md`) | `ui/dataselector.ts` | `infra/local.py`, `/api/catalog/*`, `/api/data/*` | `test_example_files.py`, e2e 2 |
| Data browser, facets, named selections (`data-browser.md`) | `ui/sidebar.ts`, `lang/filter.ts` | — | `lang.test.ts`, e2e 3 |
| Graphs: XY (secondary axis, sweep, Group by), box, distribution, wafer map (`graph.md`) | `graphs/*`, `ui/graphview.ts` | — | `build.test.ts`, e2e 6b |
| Lasso, exclude/restore/delete points and curves (`selection.md`) | `ui/selection.ts`, `store.ts` | — | `undo.test.ts`, e2e 4 |
| Cleaning flags (`cleaning.md`) | `ui/inspector.ts` | `analysis/cleaning.py` | `test_cleaning.py`, e2e 5 |
| Extraction: built-ins, Value at / x at, Event / breakdown with statuses (`extraction.md`) | `ui/extraction.ts` | `analysis/extract.py`, `interp.py`, `recipes.py` (`Interp`, `Event`) | `test_extraction.py`, `test_extract_menus.py`, `test_interp_rules.py`, e2e 6, 7a |
| User recipes (`recipes.md`) | `ui/recipes.ts` | `analysis/recipes.py` | `test_recipes.py`, e2e 6a |
| Edit database: rules and manual values per level (`database.md`) | `ui/database.ts`, `data.ts` (`effAttrs`) | — | e2e 7b |
| TDDB: CVS/CCS/ramps, per-lot offsets, statuses (initial, censored, jump, fuse), temperatures (Arrhenius Ea) and areas (Poisson, per device), JEDEC (`tddb.md`, `jedec.md`) | `ui/tddb.ts` | `analysis/tddb.py`, `stats.py` (`LifeData.temp`/`zo`, `ls_nll(zo=…)`), `jedec.py` | `test_tddb.py`, `test_reliability.py`, e2e 7, 10 |
| EM, HCI/BTI degradation, NVM (`em.md`, `degradation.md`, `nvm.md`) | `ui/reliability.ts` | `analysis/em.py`, `degradation.py`, `nvm.py` | `test_reliability.py`, e2e 7c |
| Workflows, script console, HTS / stress voiding with the before/after comparison (`workflows.md`, `script-console.md`, `hts.md`) | `ui/workflows.ts`, `wfconfig.ts`, `compare.ts`, `code.ts`, `workflows/engine.ts`, `workflows/compare.ts` | `workflows/*` | `test_workflows.py`, `test_hts_workflow.py`, e2e 7d–7e |
| Report: PowerPoint, graphs to PowerPoint, SVG/PNG/clipboard, Excel data (`report.md`) | `ui/commands.ts`, `ui/picture.ts`, `xlsx.ts`, `graphTables` | `report/pptx_report.py` | `xlsx.test.ts`, `build.test.ts`, e2e 7f–7g, 8 |
| Workspaces: create, open, read-only, private, upload/download, leases (`workspaces.md`) | `ui/workspaces.ts`, `api.ts` | `workspace/store.py`, `app.py` | `test_workspace.py`, `test_api.py`, e2e 1, 8, 9 |
| Undo/redo, history kept across reopen | `history.ts`, `draft.ts`, `store.ts` | `store.py` (history table) | `undo.test.ts`, `draft.test.ts`, e2e 8 |
| Preferences (`preferences.md`) | `prefs.ts`, `ui/preferences.ts` | `/api/prefs` | `prefs.test.ts`, e2e 7g |
| Shared results and team index | `ui/workspaces.ts` | `infra/local.py` (SQLite) | `test_results_store.py` |
| Help manual (F1 opens the window's page) | `help/*` | — | `help.test.ts`, e2e 7c |

## 5. How to add things safely

- **A document command**: add it to `store.ts` (`apply`), dispatch it from `ui/commands.ts` or a
  window, add an `undo.test.ts` case and a `{{command:name}}` line on a help page.
- **A UI command**: register it in `ui/commands.ts` with a menu place; document it; run `help.test.ts`.
- **A built-in extraction**: add to `RECIPES` in `extract.py` (vectorised over curves, see
  `test_vectorised.py`); the menu reads the recipe list from `/api/recipes`; add a truth-based test.
- **A workflow step**: it is a command; extend `schema.json` and `validate.py`, add it to
  `workflows/engine.ts`, add a reference workflow if useful, test in `test_workflows.py`.
- **An API route**: under `/api/` (the identity middleware covers it); take names from the
  browser through the existing checks (`check_name`, `NAME`, `_NAME`); return errors as sentences.
- **A graph type or export**: model in `graphs/build.ts` (testable without the DOM), drawing only
  in `graphs/adapter.ts`, data export in `graphTables`.

## 6. Pitfalls already met

- `window.__paillasse` in e2e *is* the store: use `window.__paillasse.doc`.
- In e2e, the sidebar tabs must be clicked (`[data-tab=Settings]`, `[data-tab=Data]`) before
  their fields exist in the DOM.
- A help-test failure "undocumented command X" can come from any object with a `name` key in
  `commands.ts` that looks like a command (that is why `ABOUT` is a constant).
- `database.ts` needs the DOM: put pure helpers used by tests elsewhere (`csvCell` is in `xlsx.ts`).
- `freeze` must not skip values written in a command (fresh containers are not pre-frozen).
- `Handle.sync` returns `(last, stored, state_ok)`.
- In the sandbox, a class definition is not available (`__build_class__` is not a safe builtin);
  each run is a fresh process, so the audit hook's one-time `exec` pass is per run.
- BokehJS: no WebGL and no CustomJS (eval); keep class names in the build.
- Scripts that read big arrays hit the memory limit as `MemoryError`: that is expected.

## 7. Review status (Dec 8, 2026)

A full review fixed:

- **critical**: a sandbox escape through modules re-exported by allowed modules (module views, audit hook);
- **high**: cross-site requests through the proxy (Origin check); workspace names and owners able
  to leave the workspaces folder; private workspaces openable read-only by another user;
- **lower**: client-chosen session ids replacing another user's handle; invalid Content-Length as a 500;
  workflow names and owners unchecked on read; recipe names accepting a trailing newline; recipe
  parameters that are not numbers; a malformed sync patch half-applied; upload limit not enforced
  by the server; CSV cells starting a formula; HTML in the start error; noise-baseline warnings.

A second pass on the lightly checked parts fixed wrong numbers and crashes:

- cleaning: a missing point (NaN) flagged the sweep as non-monotonic; identical curves made any tiny
  difference a 5σ outlier (the spread now has a floor of 0.01 decade);
- degradation: negative shifts (PMOS NBTI as testers give them) crashed the fit; one NaN point failed
  the whole analysis; a relative drift with R0 = 0 divided by zero;
- NVM endurance: values were read by position, so cells measured at other checkpoints had values at
  the wrong cycle count (and could crash); retention gave one V0 to the same cell number on other
  lots, wafers or dies;
- EM: a missing readout turned a failed line into a survivor, or gave a NaN failure time;
- report: a row longer than its columns, a table without columns, or a bad picture made a 500;
- expressions: `constructor`, `__proto__`… resolved to JavaScript's Object members;
- portal identity: the header user name is now checked (it becomes a folder name).

Rule kept everywhere: a missing value (NaN) drops that point, never the device or the analysis.

Deployment requirement (portal): `PortalHeaderIdentity` trusts its header, so the app must be
reachable only through the portal. Expressions nested thousands deep stop with an error message
(stack depth), which is accepted.

Known limits, by design: a user's workflows folder is readable by other users (a run can be
replayed by anyone who sees the workspace); several users on one PC is for trying sharing, not load.
