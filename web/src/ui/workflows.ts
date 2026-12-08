// Workflow menu (spec "Workflows"): library (user, shared and reference folders, versions,
// forks), Run (Bind → Adapt → Validate → Run → Review), Record, the editor, the script console
// and the runs of the workspace with their provenance and "Rerun exactly".

import {api} from "../api.ts"
import {registry, store, type WorkflowRun} from "../store.ts"
import {app} from "./app.ts"
import {loadQuery, openDataSelector} from "./dataselector.ts"
import {confirmDialog, dialog, download, h, toast} from "./dom.ts"
import {fmt, visibleIds} from "../data.ts"
import {commandLog} from "./sidebar.ts"
import {configDialog, configSummary} from "./wfconfig.ts"
import {
  configure, effectiveBindings, hashOf, paramFiles, plan, queryLabel, recorder, run, runScript, slugName, startRecording, stopRecording, workflowFromSteps,
  type Binding, type PlanRow, type RunReport, type WfRef, type Workflow,
} from "../workflows/engine.ts"

interface Entry { folder: WfRef["folder"]; owner: string; name: string; title: string; description: string; author: string; versions: number[]; latest: number; steps: number; inputs: string[]; modified: string; forked_from: any }

const FOLDER_LABEL: Record<string, string> = {user: "My workflows", shared: "Shared (team)", reference: "Reference (Paillasse)"}

export async function getWorkflow(ref: WfRef): Promise<Workflow> {
  return api(`workflows/get?folder=${ref.folder}&name=${encodeURIComponent(ref.name)}&owner=${encodeURIComponent(ref.owner ?? "")}${ref.version ? `&version=${ref.version}` : ""}`)
}

async function saveWorkflow(wf: Workflow, folder: "user" | "shared" = "user"): Promise<{folder: string; name: string; version: number} | null> {
  try {
    const r = await api("workflows/save", {folder, workflow: wf}, {job: "save workflow"})
    toast(`Saved ${r.name} version ${r.version} in ${FOLDER_LABEL[folder].toLowerCase()}`)
    return r
  } catch (e) { toast(`Not saved: ${(e as Error).message}`, "error", 10000); return null }
}

function table(rows: any[], max = 500) {
  if (!rows.length) return h("p", {class: "muted"}, "empty")
  const cols = [...new Set(rows.flatMap(r => Object.keys(r)))]
  return h("table", {class: "grid"}, h("tr", {}, ...cols.map(c => h("th", {}, c))),
    ...rows.slice(0, max).map(r => h("tr", {}, ...cols.map(c => h("td", {class: typeof r[c] === "number" ? "num" : ""}, r[c] === null || r[c] === undefined ? "" : typeof r[c] === "number" ? fmt(r[c], 5) : String(r[c]))))))
}

// ------------------------------------------------------------------ library

export async function libraryDialog(mode: "all" | "run" | "edit" = "all") {
  let list: {workflows: Entry[]; admin: boolean}
  try { list = await api("workflows") } catch (e) { return toast(`Library: ${(e as Error).message}`, "error") }
  const title = mode === "run" ? "Run a workflow" : mode === "edit" ? "Edit a workflow" : "Workflow library"
  await dialog(title, close => {
    const body = h("div", {class: "wf-lib"})
    for (const folder of ["user", "shared", "reference"] as const) {
      const es = list.workflows.filter(e => e.folder === folder)
      body.append(h("div", {class: "section"}, FOLDER_LABEL[folder]))
      if (!es.length) { body.append(h("p", {class: "muted"}, folder === "user" ? "None yet: record one (Workflow › Record), save the session as a workflow, or fork a reference workflow." : "None.")); continue }
      const t = h("table", {class: "grid"}, h("tr", {}, ...["workflow", "version", "steps", "inputs", "author", "modified", ""].map(c => h("th", {}, c))))
      for (const e of es) {
        const ver = h("select", {"aria-label": "version"}, ...[...e.versions].reverse().map(v => h("option", {value: v}, `v${v}`))) as HTMLSelectElement
        const ref = (): WfRef => ({folder: e.folder, owner: e.owner, name: e.name, version: Number(ver.value)})
        const b = (label: string, act: string, fn: () => void, primary = false) => h("button", {class: primary ? "primary" : "", "data-action": act, "data-wf": e.name, onclick: fn}, label)
        t.append(h("tr", {"data-wf": e.name},
          h("td", {}, h("b", {}, e.title), h("div", {class: "muted"}, e.description.slice(0, 140)), e.forked_from ? h("div", {class: "muted"}, `forked from ${e.forked_from.folder}/${e.forked_from.name} v${e.forked_from.version}`) : ""),
          h("td", {}, ver), h("td", {class: "num"}, String(e.steps)), h("td", {}, e.inputs.join(", ")), h("td", {}, e.author), h("td", {}, e.modified),
          h("td", {class: "actions"},
            mode !== "edit" ? b("Run…", "wf-run", async () => { close(null); runDialog(await getWorkflow(ref()), ref()) }, mode === "run") : "",
            mode !== "run" ? b("Edit…", "wf-edit", async () => { close(null); editorDialog(await getWorkflow(ref()), ref()) }, mode === "edit") : "",
            mode === "all" && e.folder !== "user" ? b("Fork", "wf-fork", async () => {
              try { const r = await api("workflows/fork", {...ref()}); toast(`Forked into your folder as ${r.name} v${r.version}`); close(null); libraryDialog(mode) }
              catch (x) { toast((x as Error).message, "error") }
            }) : "",
            mode === "all" && e.folder === "user" && list.admin ? b("Publish to shared", "wf-publish", async () => {
              const wf = await getWorkflow(ref())
              if (await saveWorkflow({...wf, forked_from: {folder: "user", owner: app.user, name: wf.name, version: wf.version}}, "shared")) { close(null); libraryDialog(mode) }
            }) : "",
            mode === "all" ? b("Export", "wf-export", async () => download(new Blob([JSON.stringify(await getWorkflow(ref()), null, 1)], {type: "application/json"}), `${e.name}-v${ver.value}.workflow.json`)) : "")))
      }
      body.append(t)
    }
    const imp = h("button", {onclick: () => {
      const inp = h("input", {type: "file", accept: ".json"}) as HTMLInputElement
      inp.onchange = async () => {
        const f = inp.files?.[0]
        if (!f) return
        try { const wf = JSON.parse(await f.text()); if (await saveWorkflow(wf)) { close(null); libraryDialog(mode) } }
        catch (x) { toast(`Import: ${(x as Error).message}`, "error") }
      }
      inp.click()
    }}, "Import a file…")
    const blank = h("button", {"data-action": "wf-new", onclick: () => { close(null); editorDialog(blankWorkflow(), null) }}, "New workflow…")
    return {body, foot: [imp, blank, h("button", {onclick: () => close(null)}, "Close")]}
  }, "wide", "workflows")
}

function blankWorkflow(): Workflow {
  return {schema: "paillasse-workflow/1", name: "my-workflow", title: "My workflow", version: 1, description: "",
    inputs: [{name: "data", kind: "load", label: "Data"}], params: [], steps: [{id: "s1", label: "Script", script: "for c in paillasse.curves()[:5]:\n    print(c.id)\n"}], adapt: [], outputs: []}
}

// ------------------------------------------------------------------ run: bind, adapt, validate, run, review

/** Run a workflow: its configuration window first (when it has parameters), then the run window.
 * Rerun exactly skips the configuration: it uses the parameters of the earlier run. */
export async function runDialog(wf: Workflow, ref: WfRef, preset?: {params: Record<string, any>; bindings: Record<string, Binding>; exact?: boolean; configured?: boolean}) {
  if (!app.ws || app.ws.readonly) return toast("Open a workspace you can edit first", "warning")
  if (wf.params.length && !preset?.exact && !preset?.configured) {
    const p = await configDialog(wf, ref, preset?.params)
    if (!p) return
    preset = {bindings: preset?.bindings ?? {}, params: p, configured: true}
  }
  return runStages(wf, ref, preset)
}

async function runStages(wf: Workflow, ref: WfRef, preset?: {params: Record<string, any>; bindings: Record<string, Binding>; exact?: boolean}) {
  const params: Record<string, any> = configure(wf, preset?.params ?? {})
  const bindings: Record<string, Binding> = {}
  const loaded = visibleIds().length > 0
  for (const i of wf.inputs) bindings[i.name] = i.from_param ? {kind: "loaded"} : preset?.bindings?.[i.name] ?? (loaded ? {kind: "loaded"} : i.example ? {kind: "query", query: i.example} : {kind: "loaded"})
  await dialog(`${preset?.exact ? "Rerun exactly" : "Run"} — ${wf.title} (v${wf.version})`, close => {
    const stage = h("div", {class: "wf-stages"})
    const steps = ["Bind", "Adapt", "Validate", "Run", "Review"]
    const setStage = (k: number) => { stage.innerHTML = ""; steps.forEach((s, i) => stage.append(h("span", {class: i === k ? "on" : i < k ? "done" : ""}, `${i + 1} ${s}`))) }
    setStage(0)
    // Bind
    const bind = h("div", {class: "wf-bind"}, h("div", {class: "section"}, "Inputs"))
    const eff = effectiveBindings(wf, params, bindings)
    for (const inp of wf.inputs) {
      if (inp.from_param) {
        const files = paramFiles(wf, params, inp.from_param)
        bind.append(h("div", {class: "wf-input", "data-input": inp.name}, h("b", {}, inp.label ?? inp.name),
          h("div", {class: files.length ? "" : "warn-text"}, files.length ? `${eff.notes[inp.name]}: ${files.map(f => f.slice(f.lastIndexOf("/") + 1)).join(", ")}` : "No file chosen: choose them in the configuration.")))
        continue
      }
      const name = `bind-${inp.name}`
      const radio = (kind: string, label: string, b: () => Binding, on: boolean, disabled = false) => h("label", {class: "check"},
        h("input", {type: "radio", name, checked: on, disabled, "data-bind": kind, onchange: () => { bindings[inp.name] = b(); invalidate() }}), ` ${label}`)
      const cur = bindings[inp.name]
      bind.append(h("div", {class: "wf-input"}, h("b", {}, inp.label ?? inp.name),
        inp.needs ? h("span", {class: "muted"}, ` needs ${[inp.needs.test_plan, ...(inp.needs.meas ?? []), ...(inp.needs.fields ?? [])].filter(Boolean).join(", ")}`) : "",
        h("div", {}, radio("loaded", `the data loaded in this workspace (${visibleIds().length} curves)`, () => ({kind: "loaded"}), cur.kind === "loaded", !loaded)),
        inp.example ? h("div", {}, radio("example", `the recorded data: ${queryLabel(inp.example)}`, () => ({kind: "query", query: inp.example}), cur.kind === "query" && JSON.stringify((cur as any).query) === JSON.stringify(inp.example))) : "",
        preset?.bindings?.[inp.name]?.kind === "query" && JSON.stringify((preset.bindings[inp.name] as any).query) !== JSON.stringify(inp.example) ? h("div", {}, radio("run", `the data of the earlier run: ${queryLabel((preset.bindings[inp.name] as any).query)}`, () => preset!.bindings[inp.name], true)) : "",
        h("div", {}, h("button", {onclick: async () => { await openDataSelector(); bindings[inp.name] = {kind: "loaded"}; close(null); runDialog(wf, ref, {params, bindings, configured: true}) }}, "Load other data…"))))
    }
    // Configuration (set in the configuration window)
    if (wf.params.length) bind.append(h("div", {class: "section"}, "Configuration"),
      h("table", {class: "grid wf-config-summary", "data-status": "wf-config-summary"}, ...configSummary(wf, params).map(r => h("tr", {"data-param": r.name}, h("td", {}, r.label), h("td", {}, r.value)))),
      h("button", {"data-action": "wf-configure", onclick: () => { close(null); runDialog(wf, ref, {params, bindings}) }}, "Change the configuration…"))
    const planBox = h("div", {class: "wf-plan"})
    const review = h("div", {class: "wf-review"})
    let validated = false
    const invalidate = () => { validated = false; runBtn.disabled = true; planBox.innerHTML = ""; setStage(0) }
    const validate = () => {
      const pl = plan(wf, params, bindings)
      setStage(2)
      planBox.innerHTML = ""
      planBox.append(h("div", {class: "section"}, "Adaptations"),
        pl.adaptations.length ? h("ul", {}, ...pl.adaptations.map(a => h("li", {}, a))) : h("p", {class: "muted"}, "None: the data match the workflow as written."),
        h("div", {class: "section"}, "Plan (dry run: nothing has changed)"), planTable(pl.rows),
        pl.errors.length ? h("div", {class: "warn-text", "data-status": "wf-errors"}, `Cannot run: ${pl.errors.join("; ")}`) : h("div", {class: "muted", "data-status": "wf-ok"}, `Ready: ${pl.rows.filter(r => r.status !== "skip").length} step(s)`))
      validated = !pl.errors.length
      runBtn.disabled = !validated
    }
    const validateBtn = h("button", {"data-action": "wf-validate", onclick: validate}, "Validate (dry run)")
    const runBtn = h("button", {class: "primary", "data-action": "wf-go", disabled: true, onclick: async () => {
      if (!validated) return
      setStage(3)
      runBtn.disabled = true; validateBtn.disabled = true
      const rows = [...planBox.querySelectorAll<HTMLTableRowElement>("tr[data-step]")]
      try {
        const rep = await run(wf, ref, params, bindings, loadQuery, (_i, r: PlanRow, status) => {
          const tr = rows.find(x => x.dataset.step === r.step)
          if (tr) { tr.querySelector(".st")!.textContent = status; tr.className = status.startsWith("failed") ? "failed" : status === "done" ? "done" : "" }
        })
        setStage(4)
        review.innerHTML = ""
        review.append(reviewView(rep.run, rep))
        toast(`Run ${rep.run.steps.every(s => s.status !== "failed") ? "finished" : "stopped"}: ${wf.title}`)
      } catch (e) { toast(`Run: ${(e as Error).message}`, "error", 10000); validateBtn.disabled = false }
    }}, "Run")
    setTimeout(() => { if (preset?.exact) validate() }, 0)
    return {body: h("div", {class: "wf-run"}, stage, h("p", {class: "muted"}, wf.description ?? ""), bind, planBox, review),
      foot: [h("button", {onclick: () => close(null)}, "Close"), validateBtn, runBtn]}
  }, "wide", "workflows")
}

function planTable(rows: PlanRow[]) {
  return h("table", {class: "grid"}, h("tr", {}, ...["step", "does", "check", "status"].map(c => h("th", {}, c))),
    ...rows.map(r => h("tr", {"data-step": r.step, class: r.status === "error" ? "failed" : r.status === "skip" ? "excl" : ""},
      h("td", {}, h("b", {}, r.step), h("div", {class: "muted"}, r.label)), h("td", {}, r.what), h("td", {}, r.note),
      h("td", {class: "st"}, r.status))))
}

function reviewView(r: WorkflowRun, rep?: RunReport) {
  const x = r as any
  const failed = r.steps.filter(s => s.status === "failed").length
  const box = h("div", {"data-status": "wf-review"},
    h("div", {class: "section"}, "Review"),
    h("p", {class: failed ? "warn-text" : ""}, `${r.steps.filter(s => s.status === "done").length} done, ${r.steps.filter(s => s.status === "skipped").length} skipped, ${failed} failed`),
    table(r.steps.map(s => ({step: s.id, command: s.cmd, status: s.status, note: s.note ?? ""}))))
  for (const t of (rep?.tables ?? x.tables ?? [])) box.append(h("div", {class: "section"}, `${t.title} (${t.step})`), table(t.rows))
  if (rep?.log.length) box.append(h("div", {class: "section"}, "Messages"), h("pre", {class: "wf-out"}, rep.log.join("\n")))
  box.append(h("div", {class: "section"}, "Provenance"), table([{
    workflow: r.workflow, version: r.version, "workflow hash": x.wf_hash ?? "", by: r.by, at: r.at.slice(0, 19).replace("T", " "),
    "data hash": r.data_hash, app: r.app_version, params: JSON.stringify(r.params), adaptations: r.adaptations.join("; ") || "none"}]))
  const wins = (x.windows ?? []).filter((id: string) => store.doc.windows[id])
  if (wins.length) box.append(h("div", {class: "row"}, ...wins.map((id: string) => h("button", {onclick: () => { app.dv?.getPanel(id)?.api.setActive(); app.activeWin = id }}, store.doc.windows[id].title))))
  return box
}

// ------------------------------------------------------------------ runs of the workspace

export async function runsDialog() {
  const runs = [...(store.doc.runs ?? [])].reverse()
  await dialog("Workflow runs in this workspace", close => {
    if (!runs.length) return {body: h("p", {class: "muted"}, "No run yet. Run a workflow from Workflow › Run a workflow…"), foot: [h("button", {onclick: () => close(null)}, "Close")]}
    const detail = h("div", {})
    const t = h("table", {class: "grid"}, h("tr", {}, ...["when", "workflow", "version", "by", "steps", "data", ""].map(c => h("th", {}, c))))
    for (const r of runs) {
      const failed = r.steps.some(s => s.status === "failed")
      t.append(h("tr", {class: failed ? "failed" : ""}, h("td", {}, r.at.slice(0, 16).replace("T", " ")), h("td", {}, (r as any).title ?? r.workflow), h("td", {}, `v${r.version}`),
        h("td", {}, r.by), h("td", {}, `${r.steps.filter(s => s.status === "done").length}/${r.steps.length}${failed ? " (failed)" : ""}`), h("td", {class: "muted"}, r.data_hash),
        h("td", {class: "actions"}, h("button", {onclick: () => { detail.innerHTML = ""; detail.append(reviewView(r)) }}, "Report"),
          h("button", {"data-action": "wf-rerun", onclick: () => { close(null); rerunExactly(r) }}, "Rerun exactly"))))
    }
    return {body: h("div", {}, t, detail), foot: [h("button", {onclick: () => close(null)}, "Close")]}
  }, "wide", "workflows")
}

/** The same workflow version, the same parameters and the same data. */
export async function rerunExactly(r: WorkflowRun) {
  const m = /^(user|shared|reference)(?::([^/]+))?\/(.+)$/.exec(r.workflow)
  if (!m) return toast(`Cannot read the workflow reference ${r.workflow}`, "error")
  const ref: WfRef = {folder: m[1] as WfRef["folder"], owner: m[2] ?? "", name: m[3], version: Number(r.version)}
  let wf: Workflow
  try { wf = await getWorkflow(ref) } catch (e) { return toast(`${r.workflow} v${r.version} is not in the library any more: ${(e as Error).message}`, "error") }
  const now = await hashOf([...visibleIds()].sort())
  if (now !== r.data_hash && !Object.values(r.bindings ?? {}).some((b: any) => b.kind === "query"))
    if (!await confirmDialog("Rerun exactly", "The data in the workspace are not the data of that run (different curves). Run on the current data anyway?", "Run anyway")) return
  runDialog(wf, ref, {params: r.params, bindings: r.bindings, exact: true})
}

// ------------------------------------------------------------------ editor

export async function editorDialog(wf0: Workflow, ref: WfRef | null) {
  let wf: Workflow = structuredClone(wf0)
  await dialog(`Workflow editor — ${wf.title}${ref ? ` (${ref.folder}, v${wf.version})` : " (new)"}`, close => {
    const meta = h("div", {class: "form wf-meta"})
    const stepsBox = h("div", {class: "wf-steps"})
    const json = h("textarea", {class: "wf-json", spellcheck: false, "aria-label": "workflow JSON", rows: 24}) as HTMLTextAreaElement
    const msg = h("div", {class: "muted", "data-status": "wf-validate"})
    const sync = () => { json.value = JSON.stringify(wf, null, 1) }
    const field = (k: "title" | "name" | "description", label: string) => {
      const e = h(k === "description" ? "textarea" : "input", {value: (wf as any)[k] ?? "", "aria-label": k, rows: 2, oninput: () => { (wf as any)[k] = (e as HTMLInputElement).value; sync() }}) as HTMLInputElement
      if (k === "description") e.value = wf.description ?? ""
      return h("label", {}, label, e)
    }
    meta.append(field("title", "Title"), field("name", "File name"), field("description", "Description"))
    const renderSteps = () => {
      stepsBox.innerHTML = ""
      stepsBox.append(h("div", {class: "section"}, `Steps (${wf.steps.length})`))
      wf.steps.forEach((s, i) => {
        const move = (d: number) => { const a = wf.steps; [a[i], a[i + d]] = [a[i + d], a[i]]; sync(); renderSteps() }
        const label = h("input", {value: s.label ?? "", "aria-label": "label", oninput: (e: Event) => { s.label = (e.target as HTMLInputElement).value; sync() }})
        const row = h("div", {class: `wf-step ${s.enabled === false ? "off" : ""}`, "data-step": s.id},
          h("input", {type: "checkbox", checked: s.enabled !== false, title: "enabled", onchange: (e: Event) => { s.enabled = (e.target as HTMLInputElement).checked ? undefined : false; sync(); renderSteps() }}),
          h("code", {}, s.id), label, h("span", {class: "muted"}, s.cmd ?? "script"),
          h("button", {disabled: i === 0, onclick: () => move(-1)}, "↑"), h("button", {disabled: i === wf.steps.length - 1, onclick: () => move(1)}, "↓"),
          h("button", {onclick: () => { wf.steps.splice(i, 1); sync(); renderSteps() }}, "Remove"))
        stepsBox.append(row)
        if (s.script !== undefined) {
          const ta = h("textarea", {class: "wf-code", spellcheck: false, rows: Math.min(14, s.script.split("\n").length + 1), oninput: (e: Event) => { s.script = (e.target as HTMLTextAreaElement).value; sync() }}) as HTMLTextAreaElement
          ta.value = s.script
          stepsBox.append(ta)
        }
      })
      stepsBox.append(h("div", {class: "row"},
        h("button", {onclick: () => { wf.steps.push({id: `s${wf.steps.length + 1}`, label: "Script", script: "# the paillasse API: see Help › Script console\n"}); sync(); renderSteps() }}, "Add a script step"),
        h("button", {onclick: () => { wf.params.push({name: `p${wf.params.length + 1}`, type: "number", default: 0}); sync() }}, "Add a parameter (then edit the JSON)")))
    }
    json.addEventListener("change", () => {
      try { wf = JSON.parse(json.value); renderSteps(); msg.textContent = "JSON read"; msg.className = "muted" }
      catch (e) { msg.textContent = `JSON: ${(e as Error).message}`; msg.className = "warn-text" }
    })
    sync(); renderSteps()
    const validate = async () => {
      const r = await api("workflows/validate", {workflow: wf})
      msg.className = r.errors.length ? "warn-text" : "muted"
      msg.textContent = r.errors.length ? r.errors.join("\n") : "Valid against the schema (paillasse-workflow/1)"
      return !r.errors.length
    }
    const save = async (folder: "user" | "shared") => {
      wf.name = slugName(wf.name)
      if (ref && ref.folder !== "user" && folder === "user") wf.forked_from = {folder: ref.folder, owner: ref.owner, name: ref.name, version: wf0.version}
      if (await validate() && await saveWorkflow(wf, folder)) close(null)
    }
    return {body: h("div", {class: "wf-editor"}, h("div", {}, meta, stepsBox), h("div", {}, h("div", {class: "section"}, "File (JSON, schema paillasse-workflow/1)"), json, msg)),
      foot: [h("button", {onclick: () => close(null)}, "Cancel"), h("button", {"data-action": "wf-check", onclick: validate}, "Validate"),
        ...(app.admin ? [h("button", {onclick: () => save("shared")}, "Save to shared")] : []),
        h("button", {class: "primary", "data-action": "wf-save", onclick: () => save("user")}, ref?.folder === "user" ? "Save as new version" : "Save in my folder")]}
  }, "wide", "workflows")
}

// ------------------------------------------------------------------ record

export async function toggleRecording() {
  if (!recorder.on) {
    if (!app.ws || app.ws.readonly) return toast("Open a workspace you can edit first", "warning")
    startRecording()
    return toast("Recording: every change from now on becomes a step (undone steps are dropped). Workflow › Stop recording to save.", "info", 7000)
  }
  stopRecording()
  if (!recorder.steps.length) return toast("Nothing recorded", "warning")
  await saveStepsDialog(recorder.steps, "Save the recording as a workflow")
}

export async function saveSessionAsWorkflow() {
  const steps = commandLog.filter(c => c.args !== undefined).map(c => ({name: c.name, args: c.args}))
  const kept: {name: string; args: any}[] = []
  // replay undo/redo so the workflow is what the document became
  const undone: {name: string; args: any}[] = []
  for (const s of steps) {
    if (s.name === "edit.undo") { const x = kept.pop(); if (x) undone.push(x) }
    else if (s.name === "edit.redo") { const x = undone.pop(); if (x) kept.push(x) }
    else if (registry.get(s.name)?.undoable && s.name !== "data.remove_load") { kept.push(s); undone.length = 0 }
  }
  if (!kept.length) return toast("No change in this session yet", "warning")
  await saveStepsDialog(kept, "Save the session as a workflow")
}

async function saveStepsDialog(steps: {name: string; args: any}[], title: string) {
  const r = await dialog<{title: string; description: string; keep: boolean[]}>(title, close => {
    const t = h("input", {value: app.ws?.name ?? "Recorded workflow", "aria-label": "title"}) as HTMLInputElement
    const d = h("textarea", {rows: 2, "aria-label": "description"}) as HTMLTextAreaElement
    const keep = steps.map(() => true)
    const list = h("div", {class: "wf-steps"}, ...steps.map((s, i) => h("label", {class: "check"},
      h("input", {type: "checkbox", checked: true, onchange: (e: Event) => { keep[i] = (e.target as HTMLInputElement).checked }}),
      ` ${s.name === "data.add_load" ? `input slot: ${s.args.load.label}` : s.name === "window.open" ? `open ${s.args.win.kind}: ${s.args.win.title}` : s.name}`)))
    return {body: h("div", {class: "form"}, h("label", {}, "Title", t), h("label", {}, "Description", d),
      h("p", {class: "muted"}, "Loads become input slots: at run time you bind them to the data loaded then, or to the recorded data. Window settings changed after opening are merged into the step that opens the window."), list),
      foot: [h("button", {onclick: () => close(null)}, "Discard"), h("button", {class: "primary", "data-action": "wf-save-recording", onclick: () => close({title: t.value, description: d.value, keep})}, "Save in my folder")], focus: t}
  }, "wide", "workflows")
  if (!r) return
  const wf = workflowFromSteps(steps.filter((_, i) => r.keep[i]), slugName(r.title), r.title, r.description)
  const saved = await saveWorkflow(wf)
  if (saved) {
    const ref: WfRef = {folder: "user", owner: app.user, name: saved.name, version: saved.version}
    editorDialog(await getWorkflow(ref), ref)
  }
}

// ------------------------------------------------------------------ script console

const EXAMPLES: [string, string][] = [
  ["Count curves per measurement", "from collections import Counter\nn = Counter(c['meas'] for c in paillasse.curves())\nfor meas, k in n.most_common():\n    print(f'{meas:12} {k}')\n"],
  ["Vt per lot (median)", "import statistics\nvt = paillasse.extract('Vt_cc')\nby = {}\nfor c in paillasse.curves(meas='Id(Vg)'):\n    if vt.get(c.id) is not None:\n        by.setdefault(c['lot'], []).append(vt[c.id])\npaillasse.table('Vt per lot', [{'lot': k, 'N': len(v), 'median Vt (V)': statistics.median(v)} for k, v in sorted(by.items())])\n"],
  ["Ion/Ioff from the arrays", "rows = []\nfor c in paillasse.curves(meas='Id(Vg)')[:40]:\n    a = c.arrays()\n    i = np.abs(a['Id'])\n    rows.append({'curve': c.id, 'Ion/Ioff': float(i.max() / max(i.min(), 1e-15))})\npaillasse.table('Ion/Ioff', rows)\n"],
  ["Set a split per wafer", "for c in paillasse.curves():\n    pass\npaillasse.set_attrs('wafer', {'K2801/W1': {'split': 'A'}, 'K2801/W2': {'split': 'B'}})\nprint('splits set: Ctrl+Z to undo')\n"],
  ["EM lifetime per lot", "r = paillasse.analyse('em')\nif r.get('error'):\n    print(r['error'])\nelse:\n    paillasse.table('EM', [{'lot': l['lot'], 't50 (h)': l['t50_ref_h'], 'use (h)': l['t_use_h']} for l in r['lots']])\n    paillasse.result(r['params']['n'])\n"],
]

export const consoleState = {code: EXAMPLES[0][1], apply: true, history: [] as string[], out: null as HTMLElement | null}

export class ConsoleView {
  element: HTMLElement
  code: HTMLTextAreaElement
  out: HTMLElement
  constructor() {
    this.code = h("textarea", {class: "console-code", spellcheck: false, "aria-label": "script", rows: 12}) as HTMLTextAreaElement
    this.code.value = consoleState.code
    this.code.addEventListener("input", () => { consoleState.code = this.code.value })
    this.code.addEventListener("keydown", e => {
      e.stopPropagation()
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.run() }
      if (e.key === "Tab") { e.preventDefault(); const s = this.code.selectionStart; this.code.setRangeText("    ", s, this.code.selectionEnd, "end"); consoleState.code = this.code.value }
    })
    this.out = h("div", {class: "console-out", "data-status": "console"})
    const ex = h("select", {"aria-label": "examples", onchange: (e: Event) => {
      const i = Number((e.target as HTMLSelectElement).value)
      if (i >= 0) { this.code.value = EXAMPLES[i][1]; consoleState.code = this.code.value }
      ;(e.target as HTMLSelectElement).value = "-1"
    }}, h("option", {value: -1}, "Examples…"), ...EXAMPLES.map(([l], i) => h("option", {value: i}, l)))
    const apply = h("input", {type: "checkbox", checked: consoleState.apply, onchange: (e: Event) => { consoleState.apply = (e.target as HTMLInputElement).checked }})
    this.element = h("div", {class: "pane console"},
      h("div", {class: "help-bar"}, h("button", {class: "primary", "data-action": "console-run", title: "Ctrl+Enter", onclick: () => this.run()}, "Run ▸"), ex,
        h("label", {class: "check", title: "Changes asked by the script (paillasse.set_attr, exclude, open_window) are applied, each as one undo step"}, apply, " apply changes"),
        h("button", {onclick: () => this.saveAs()}, "Save as workflow…"),
        h("button", {onclick: () => window.dispatchEvent(new CustomEvent("paillasse:help", {detail: "script-console"}))}, "API ?")),
      this.code, this.out)
  }
  update() {}
  async run() {
    if (!app.ws) return toast("Open a workspace first", "warning")
    this.out.innerHTML = ""
    this.out.append(h("div", {class: "muted"}, "running in the sandbox…"))
    try {
      const r = await runScript(this.code.value, {}, consoleState.apply)
      this.out.innerHTML = ""
      if (r.stdout) this.out.append(h("pre", {}, r.stdout))
      for (const t of r.tables ?? []) this.out.append(h("div", {class: "section"}, t.title), table(t.rows))
      if (r.result !== null && r.result !== undefined) this.out.append(h("div", {}, h("b", {}, "result: "), typeof r.result === "object" ? JSON.stringify(r.result) : String(r.result)))
      if (r.commands?.length) this.out.append(h("div", {class: "muted"}, consoleState.apply ? `${r.applied.length} change(s) applied: ${r.applied.join(", ")} — Ctrl+Z to undo` : `${r.commands.length} change(s) not applied ("apply changes" is off)`))
      if (r.error) this.out.append(h("pre", {class: "warn-text"}, r.error))
      this.out.append(h("div", {class: "muted"}, `${r.ok ? "done" : "failed"} in ${r.duration_s} s`))
    } catch (e) { this.out.innerHTML = ""; this.out.append(h("pre", {class: "warn-text"}, (e as Error).message)) }
  }
  async saveAs() {
    const wf = {...blankWorkflow(), title: "Script", name: "script", steps: [{id: "script", label: "Script", script: this.code.value}]}
    editorDialog(wf, null)
  }
}

export function openConsole() {
  const dv = app.dv
  if (!dv) return
  const p = dv.getPanel("console")
  if (p) { p.api.setActive(); return }
  const w = Math.min(720, innerWidth - 80), hh = Math.min(560, innerHeight - 120)
  dv.addPanel({id: "console", component: "console", title: "Script console", floating: {width: w, height: hh, x: 360, y: 80}} as any)
}
