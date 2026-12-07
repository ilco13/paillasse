# Spec — Paillasse standalone mockup (no IT infrastructure)

Dec 7, 2026 · @Loïc

## Purpose

This spec defines a **standalone mockup** of Paillasse: the same application, running entirely on one Windows PC, with no company infrastructure at all. It needs no portal, no LDAP, no NFS, no MariaDB, no data API and no network access.

It is used to:

- develop and demonstrate Paillasse before the portal, the data API and the servers are available;
- let engineers try the full workflow (find, plot, extract, analyse, report) on realistic mock data;
- give the coding agent an environment it can run and test on its own.

**Relation to the full spec.** The [full spec](https://claude.ai/artifact/NpaiJmUmRr76Hm7vdivpZu) remains the reference for every feature, behaviour, test and requirement ID. This document only says what replaces each IT component in the mockup and which parts are in scope. It is **the same code base, not a fork**: each IT component sits behind an interface with a local implementation (used here) and a company implementation (used on the portal). Switching is a configuration change, never a code change.

## Fixed decisions

Every IT component of the full spec has a local stand-in, chosen by configuration. Everything else in the full spec's "Fixed decisions" applies unchanged: Python 3.13 server, TypeScript in Chrome, BokehJS, dockview, WebSocket transport, SQLite workspaces in an xarray-compatible layout, undo and redo, JEDEC defaults.

| IT component (full spec) | Stand-in in the mockup |
| --- | --- |
| Company portal and LDAP identity | A small local proxy adds the user name header. The user is picked at start-up from a list in a local config file (e.g. `alice`, `bob`, `admin`), so sharing and roles can be tried with several users on one PC |
| Admin list on the server | The same list, in the local config file |
| Red Hat server | The developer's Windows PC. The code stays portable, so it also runs on Linux |
| HTTPS and wss through the portal | `https://localhost` and `wss://localhost` with a self-signed certificate created at first start. Plain http on localhost is allowed as a fallback |
| Portal security policy | Enforced by the local proxy: WebAssembly allowed, no `eval` or `new Function` |
| Company data API | The mock provider (technology → maskset → wafers → test plans and releases), plus a scan of a local HDF5 folder |
| HDF5 files on NFS | A local folder of HDF5 files, read in place |
| User directories on NFS | A local folder with one sub-folder per user (workspaces, preferences, workflows, libraries) |
| Server local disk for open workspaces | A local cache folder. The same open-copy and write-back rules apply |
| MariaDB (shared results, team index, workspace leases) | One local SQLite file, used through the same data-access layer and the same schema migrations |
| Wafer geometry from the API | A local file with wafer size, die size, grid offset and notch per maskset; mock values by default |
| `.snapshot` backups | None. The user copies the data folder if needed |
| PowerPoint company template | A neutral template shipped with the mockup; a company template can be dropped in |
| Network access | None needed at run time. Installation needs the package registries only, or an offline bundle (see "Install and run") |

## Scope

Every feature of the full spec that does not depend on IT runs in the mockup, and runs there first. The mockup grows with the milestones of the full spec.

**First demo (the minimum to show engineers):**

- data selector on the mock provider, including two releases of one test plan;
- data browser with facets, named selections and drag onto graphs;
- XY graphs with secondary axis, secondary sweep parameter, expressions and Group by; box plots, cumulative distributions and wafer maps;
- the four zones of the screen (menus and toolbar, side bar with Settings and Style fields, inspector, status bar), in dockview windows;
- lasso selection in curve and point mode, with exclude, restore and delete;
- cleaning rules and extraction of Vt, SS, Ion and breakdown, with linked table, curve and box plot;
- one reliability analysis end to end: TDDB in CVS with per-lot offsets and JEDEC checks;
- undo and redo, workspace save, close and reopen, including on a smaller screen;
- PowerPoint report with the neutral template.

**Then, in the order of the full spec's milestones:** Edit database, EM, degradation (HCI, BTI), process splits, mission profiles, shared results and team index (on the local SQLite file), workflows and live runs (on a local folder being filled), and NVM.

**Not in the mockup:**

- the portal pilot, LDAP, NFS, `.snapshot` and IT's MariaDB: they are checked only on the real infrastructure;
- the real data API and the company HDF5 mapping, unless sample files are dropped into the local folder;
- many simultaneous users: several user names can be used on one PC, one at a time or in two browser tabs, which is enough to test sharing, read-only opening and leases;
- performance figures on the server hardware: the mockup checks the UI stays instant on the PC, not server capacity.

## Mock data and local files

The mockup ships with mock data good enough for an engineer to recognise their own work, and with known true values for the tests.

- **Mock catalogue:** two technologies, two masksets each, three lots of a few wafers each (200 mm and 300 mm), test plans with two releases, process splits recorded in wafer comments (e.g. `split=HVT`).
- **Mock measurements,** written as real HDF5 files with the same layout the mapping expects:
  - Id(Vg) families at two Vd in one array, Id(Vd), C(V), resistors and Kelvin structures, diodes, matched pairs for mismatch;
  - TDDB in CVS and CCS, ramps, EM, HCI and BTI kinetics with recovery, NVM cycling and bakes;
  - a "foreign lab" set with other names, units and conditions, to test workflow binding;
  - a growing file and a folder that fills over time, to try live runs.
- **Seeded generator:** one command regenerates every file from a seed, so the data and the true values are reproducible. The true values are stored next to the files.
- **Your own files:** any HDF5 file dropped into the local data folder is scanned at start-up and appears in the data selector, under a technology and maskset read from its attributes or set in a small mapping file.
- **Folder layout** (one root, set in the config file):

```text
paillasse-data/
  hdf5/            measurement files (mock and your own)
  users/<name>/    workspaces, preferences, workflows, libraries
  shared/          shared library and the local results database (SQLite)
  cache/           open workspaces (local working copies)
  config/          users, admins, wafer geometry, HDF5 mapping, template
```

## Install and run

An engineer with no developer tools installs and starts the mockup in a few minutes, without administrator rights.

- **Prerequisites:** Windows 10 or 11 and Google Chrome. Nothing else is installed system-wide.
- **Two ways to get it:**
  - **From the repository:** a developer runs one Python script that creates a project-local environment with Python 3.13, installs the pinned packages and builds the web app.
  - **Offline bundle:** a zip with an embedded Python 3.13, the pinned packages as wheels, the built web app and the mock data. Unzip anywhere (e.g. in the user's documents), no installer, no network.
- **One command or one double-click** (`start-paillasse`) starts the server and the local proxy, creates the certificate and the data folders on first run, and opens Chrome on the app.
- **Start-up choices:** pick a user from the list, and optionally a data root other than the default.
- **Stop:** closing the console window, or File › Quit, stops the server after writing back every open workspace.
- **Reset:** one command restores the mock data and empties the users' folders, for a clean demo.
- **Updates:** a new bundle replaces the program folder; the data root is kept, and workspace and database migrations run at first start.

## Switching to the real infrastructure

The move from mockup to portal changes one configuration file, never the code.

| Interface | Mockup implementation | Portal implementation |
| --- | --- | --- |
| Identity | local proxy header + user list | portal header from LDAP |
| Data provider | mock provider + local HDF5 scan | company data API |
| File storage | local data root | NFS mount (HDF5 and user directories) |
| Results, team index, leases | local SQLite file | IT's MariaDB server |
| Wafer geometry | local file | data API |
| Workspace cache | local cache folder | server local disk |

- **Same tests on both:** the end-to-end and GUI tests run against the mockup in CI, and against the portal after each deployment.
- **No mockup-only paths:** code may not check whether it runs in the mockup. Differences live only in the interface implementations above.
- **Data carried over:** workspaces, workflows and libraries made in the mockup open on the portal unchanged. Published results can be exported from the local database and imported into MariaDB with one admin command.

## Testing and acceptance

The mockup is accepted when an engineer can do a real piece of work on it, offline, and every automated test of the full spec that does not need IT passes.

- **Offline check:** with the PC's network disconnected, the bundle installs, starts and runs the whole first demo.
- **Engineer scenario,** run by hand by an engineer who has not seen the app, then automated through the GUI (real mouse and keyboard in Chrome, as in the full spec):
  1. pick a user and start;
  2. find a lot through the data selector and load two releases of a test plan;
  3. plot Id(Vg) at Vd = 0.1 V, coloured by wafer, with gm on the secondary axis;
  4. lasso noisy curves and exclude them;
  5. extract Vt and SS, and click from the box plot to the curve;
  6. run the TDDB analysis with per-lot offsets and read the JEDEC checks;
  7. export the PowerPoint report;
  8. save, close, and reopen the workspace on a smaller window size, then undo the last steps.
- **True values:** every extraction and analysis in the scenario recovers the generator's true values within the tolerances of the full spec.
- **Two users:** a second user opens the first user's workspace read-only, finds it through Find analyses, and cannot open it for writing while the first holds the lease.
- **Crash:** killing the server during a write-back leaves no corrupted workspace; restarting replays the commands the browser still holds.
- **Clean machine:** the bundle is tested on a fresh Windows user account with no Python, no Node and no admin rights.

## Steps

Steps A and B are milestone 0 of the full spec. Steps C and D bring forward, on mock data only, a slice of milestones 3 and 4 so that engineers can try a complete piece of work early. Something runnable comes out of each step, and later milestones are built on the mockup first.

| Step | Content | Done when |
| --- | --- | --- |
| A | Repository, spec with requirement IDs, CI on Windows and Linux; the interfaces of "Switching to the real infrastructure" with their mockup implementations; seeded mock data generator | `start-paillasse` opens an empty app in Chrome; mock files are generated with their true values |
| B | Data selector, data browser, XY graph, dockview windows, the four screen zones, undo and redo, workspace save and reopen | Find, Load and Plot of the engineer scenario pass through the GUI |
| C | Box plots, distributions, wafer maps, Group by, Style fields, lasso, cleaning and extraction | Steps 1 to 5 of the engineer scenario pass, with true values recovered |
| D | TDDB analysis with JEDEC checks, PowerPoint report | The whole engineer scenario passes, by hand and through the GUI |
| E | Offline bundle, reset command, two-user and crash tests | The offline and clean-machine checks pass; an engineer completes the scenario alone |

After step E the mockup is shown to the team, then the portal pilot (milestone 0c of the full spec) starts.
