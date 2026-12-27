# Notes for coding agents

- **Start with `docs/spec/handover.md`**: architecture, where each feature lives, the invariants
  not to break, and how to verify.
- **Direction and team rules: `docs/spec/agents.md`** (in French): recipes, analyses and workflows as
  composable bricks, one permanent branch per agent, an integrator who merges into `main`.
- Spec: `docs/spec/mockup.md` (mockup) and the full spec it links to; coverage in `docs/spec/requirements.md`.
- Layout: `server/paillasse/` (FastAPI backend, aiohttp proxy, analysis, workspaces),
  `web/` (TypeScript, Vite, BokehJS through `web/src/graphs/adapter.ts` only, dockview), `tests/`
  (pytest), `e2e/` (Playwright scenario), `scripts/` (setup, bundle).
- No mockup-only code paths: differences live in `server/paillasse/infra/local.py` vs `company.py`,
  chosen by `config/paillasse.toml` through `infra/factory.py`.
- Security policy: no `eval` / `new Function` in the browser. Do not use BokehJS CustomJS models or
  the WebGL backend (its shader compiler uses eval). Vite must keep class names (`esbuild.keepNames`):
  BokehJS derives CSS classes from them.
- Every user action is a named command (`web/src/store.ts`, `web/src/ui/commands.ts`); document
  commands are undoable and synced to the workspace over the WebSocket. A command changes a
  copy-on-write draft (`web/src/draft.ts`): change it in place, never `structuredClone` it or keep
  its objects after the command; the undo patch and the sync patch come from what it touched.
- Undo/redo (`web/src/history.ts`): every change to the document is a document command defined in
  `web/src/store.ts` (`apply`), and one undo step stored as a difference. The document is frozen:
  never change `store.doc` in place. A new document command needs an example in
  `web/tests/undo.test.ts`, which checks it undoes and redoes exactly (the test fails otherwise).
- Run before pushing: `.venv/bin/python -m pytest`, `cd web && npx tsc --noEmit && npm test`,
  `python e2e/run.py` (rebuild the web app first: `cd web && npm run build`).
- Help: the manual is `web/src/help/pages/*.md`. Every command needs a `{{command:name}}` line on
  some page and every link must resolve (`web/tests/help.test.ts`); update the pages with the code.
- Workflows (`server/paillasse/workflows/`): the schema is `schema.json`; scripts run only through
  `sandbox.py` (keep its checks and limits); reference workflows live in `workflows/reference/`.
- Data: the app reads HDF5 files only (`examples/hdf5`, read-only, and the data folder). The example files
  are committed, with their true values in `examples/hdf5/truth.json`; analysis tests compare against them.
  To change them, edit and run `scripts/make_example_data.py`, then commit the files (`--check` must pass).
- Extraction recipes: built-in ones are code (`analysis/extract.py`); user-defined ones are data
  (`analysis/recipes.py`: an AST-checked expression language, no eval; keep its whitelist and limits;
  reference examples in `analysis/recipes_reference/`).
- Dependencies are pinned (`pyproject.toml`, `requirements*.lock`, `web/package-lock.json`).
