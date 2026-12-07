# Workflows

A workflow is a recorded or written sequence of steps that can be run again on other data: the same analysis on every new lot, the same qualification on every technology. It is a **file**, versioned and checked against a schema, kept in a **library**.

## What a workflow holds

| part | what |
|---|---|
| inputs | typed **slots** for data (today: a data load), with what they need (test plan, measurements, fields) and the recorded data as an example |
| params | named values with a type, unit and default (`number`, `text`, `boolean`, `choice`); steps use them as `${name}` |
| steps | named commands (the same as the menus, so each is undoable) or **scripts** run in the server sandbox |
| adapt | adaptation rules: `field_alias` (a field under another name), `skip_if_empty` (skip a step that finds no curves), `param_from_data` (fill an empty parameter from the data, e.g. `min(Vd_stress) / 1.8`) |
| outputs | the windows, tables and report the workflow produces |

The format is JSON, schema `paillasse-workflow/1` (Workflow › Workflow editor shows it; the server refuses a file that does not match).

## Three ways to author

- **Record** — **Workflow › Record / stop recording** starts recording: every change you make becomes a step, an undone change is dropped, a redo brings it back. Stop to save: each data load becomes an input slot, window settings changed after opening are merged into the step that opened the window, and closed windows disappear. The editor opens on the saved workflow.
- **Save session as workflow…** does the same with everything done in this session so far.
- **Edit** — the [workflow editor](#editor).
- **Script** — a step can be Python run on the server (see [Script console](script-console)); the console's **Save as workflow…** turns a script into a workflow.

## Running: Bind → Adapt → Validate → Run → Review

**Workflow › Run a workflow…** lists the library; **Run…** opens the run dialog.

1. **Bind** each input to the data loaded in this workspace, to the recorded data (loaded at run time), or load other data. Set the parameters.
2. **Adapt** — the rules are applied to the bound data: renamed fields, skipped steps, parameters from the data. Every adaptation is listed.
3. **Validate (dry run)** shows the plan: each step, what it will do, how many curves it finds, and whether it is *ok*, *adapted*, *skipped* or in *error*. Nothing has changed yet. **Run** is enabled only when nothing is in error.
4. **Run** executes the steps in order and shows their progress. A failing step stops the run; the steps already done stay (each one undoable).
5. **Review**: the steps and their status, the tables the scripts produced, the messages, and the **provenance**.

## Provenance and "Rerun exactly"

Each run is recorded in the workspace: workflow, folder and version, a hash of the workflow file, who and when, the parameters, the bindings, the adaptations, every step's status, a hash of the data (the curves used) and the Paillasse version. It is in the report and in **Workflow › Runs and reports…**, where **Rerun exactly** runs the same version with the same parameters and data (you are warned when the workspace's data differ).

## Library {#library}

**Workflow › Library…** has three folders:

| folder | who writes | what |
|---|---|---|
| My workflows | you | your recordings, edits and forks |
| Shared (team) | administrators only | workflows the team uses; others fork them |
| Reference | nobody (shipped) | *MOS Vt, SS, Ion per geometry* and *HCI qualification (JEDEC)* |

Versions are **immutable**: saving writes the next version, and every version stays runnable. **Fork** copies a version into your folder and remembers where it came from. Administrators can **Publish to shared**. **Export** and **Import a file…** exchange workflow files. On the company infrastructure the same library sits on the shared storage.

## Editor {#editor}

**Workflow › Workflow editor…** (or **Edit…** in the library): title, file name and description; the steps (enable/disable, reorder, rename, remove, edit scripts, add a script step); the whole file as JSON on the right. **Validate** checks it against the schema; **Save as new version** (your folder) or **Save in my folder** (a reference or shared workflow is saved as a fork).

## Reference workflows

- **MOS Vt, SS, Ion per geometry**: extracts Vt (constant current, parameter `i_ref`), SS and Ion, plots each against L as box plots coloured by `group`, and makes a table of medians per geometry with a script. Adaptations: L and W under other names; Ion skipped without saturation curves.
- **HCI qualification (JEDEC)**: the degradation analysis with the HCI profile and the JEDEC settings, then a script that gives PASS/FAIL per lot against the mission, marked "not per JEDEC" when the lifetime is extrapolated more than two decades.

{{command:workflow.library}}
{{command:workflow.run}}
{{command:workflow.record}}
{{command:workflow.save_session}}
{{command:workflow.editor}}
{{command:workflow.new}}
{{command:workflow.runs}}
{{command:workflow.log}}
{{command:workflow.record_run}}
{{command:window.new}}
