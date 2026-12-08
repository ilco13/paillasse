// Workflow engine (spec "Workflows"): the file format's types, Record (from the command log),
// Bind / Adapt / Validate (a dry run that changes nothing) / Run / Review, and provenance.
// A workflow is a list of named commands and scripts: running one is the same as doing the
// steps by hand, so every step is undoable and synced like any other command.

import {api} from "../api.ts"
import {attr, attrOverrides, data, fieldsFor, filterIds, visibleIds} from "../data.ts"
import {newId, registry, store, type GraphWin, type Win, type WorkflowRun} from "../store.ts"
import {app} from "../ui/app.ts"
import {newDatabaseWin} from "../ui/database.ts"
import {newExtractionWin, recipeCurves, RECIPES} from "../ui/extraction.ts"
import {newGraphWin} from "../ui/graphview.ts"
import {newDegradationWin, newLifeWin} from "../ui/reliability.ts"
import {newTddbWin} from "../ui/tddb.ts"

export interface WfInput { name: string; kind: "load"; label?: string; needs?: {test_plan?: string; meas?: string[]; fields?: string[]}; example?: any; from_param?: string }
export interface WfColumn { name: string; type: "number" | "text" | "boolean" | "choice" | "files"; label?: string; unit?: string; default?: any; choices?: any[] }
/** A parameter of the configuration window: files are HDF5 paths picked from the data folders,
 * a table has rows of values (one per column), a comparison is a Comparison. */
export interface WfParam { name: string; type: "number" | "text" | "boolean" | "choice" | "files" | "table" | "comparison"; label?: string; unit?: string; help?: string; default?: any; choices?: any[]; columns?: WfColumn[] }
/** A parameter to compare: a recipe by name, or a point of a curve (y[at], y at x = at, x at y = at). */
export interface CompareCheck { use: boolean; parameter: string; operation: "% variation" | "decades"; criterion: number
  point?: {meas: string; mode: "index" | "value_at" | "x_at"; at: number; secondary: "lin" | "sat" | null} }
/** The value of a comparison parameter: before and after files; associations of a wafer
 * (lot/W<n>) or a device name of the after files with the one of the before files; wafers and
 * device names (before names) left out; the parameters. */
export interface Comparison { before: string[]; after: string[]; wafers: Record<string, string>; devices: Record<string, string>
  skip_wafers: string[]; skip_devices: string[]; checks: CompareCheck[] }

export function emptyComparison(): Comparison {
  return {before: [], after: [], wafers: {}, devices: {}, skip_wafers: [], skip_devices: [], checks: []}
}

/** A comparison with every key, from a saved or given value (unknown keys and wrong types dropped). */
export function asComparison(v: any): Comparison {
  const out = emptyComparison()
  if (!v || typeof v !== "object") return out
  const texts = (x: any) => Array.isArray(x) ? x.filter(s => typeof s === "string") : []
  const map = (x: any) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).filter(([, b]) => typeof b === "string" && b)) as Record<string, string> : {}
  return {before: texts(v.before), after: texts(v.after), wafers: map(v.wafers), devices: map(v.devices),
    skip_wafers: texts(v.skip_wafers), skip_devices: texts(v.skip_devices),
    checks: Array.isArray(v.checks) ? v.checks.filter((c: any) => c && typeof c === "object" && typeof c.parameter === "string").map((c: any) => ({
      use: c.use !== false, parameter: c.parameter, operation: c.operation === "decades" ? "decades" : "% variation",
      criterion: typeof c.criterion === "number" ? c.criterion : 10, ...(c.point ? {point: structuredClone(c.point)} : {})})) : out.checks}
}
export interface WfStep { id: string; label?: string; cmd?: string; args?: any; script?: string; enabled?: boolean }
export interface WfAdapt { kind: "field_alias" | "skip_if_empty" | "param_from_data"; field?: string; alternatives?: string[]; step?: string; param?: string; expr?: string; note?: string }
export interface Workflow {
  schema: "paillasse-workflow/1"; name: string; title: string; version: number; description?: string; author?: string; created?: string
  forked_from?: {folder: string; owner?: string; name: string; version: number} | null; tags?: string[]
  inputs: WfInput[]; params: WfParam[]; steps: WfStep[]; adapt?: WfAdapt[]; outputs?: {kind: string; step?: string; title?: string}[]
}
export interface WfRef { folder: "user" | "shared" | "reference"; owner?: string; name: string; version: number }

/** Binding of an input: data already in the workspace, or a data query to load. */
export type Binding = {kind: "loaded"} | {kind: "query"; query: any}

export interface PlanRow { step: string; label: string; what: string; status: "ok" | "adapted" | "skip" | "error" | "load"; note: string; args?: any; script?: string; cmd?: string }
export interface Plan { rows: PlanRow[]; params: Record<string, any>; adaptations: string[]; errors: string[]; ids: string[] }

// commands a workflow may run: document changes and the window factory, never UI actions that
// open dialogs, quit, or touch other workspaces
const ALLOWED = (name: string) => {
  const c = registry.get(name)
  if (!c) return false
  if (name === "window.new") return true
  return !!c.apply && !["data.add_load", "data.remove_load", "workflow.record_run"].includes(name)
}

// ------------------------------------------------------------------ windows by description

/** A window from a short description (kind, selection, recipe, profile, graph settings, options). */
export function buildWindow(a: any): Win {
  const sel = a.selection ?? ""
  let w: Win
  switch (a.kind) {
    case "graph": {
      const g = a.graph ?? {}
      w = newGraphWin((g.type ?? "xy") as GraphWin["type"], sel, {title: a.title ?? g.title ?? "Graph", ...g})
      break
    }
    case "extraction": w = newExtractionWin(a.recipe ?? Object.keys(RECIPES)[0], sel); if (a.params) (w as any).params = {...a.params}; break
    case "tddb": w = newTddbWin(sel); break
    case "em": case "nvm": w = newLifeWin(a.kind, sel); break
    case "degradation": w = newDegradationWin(sel, a.profile ?? a.options?.profile ?? "HCI_NMOS"); break
    case "database": w = newDatabaseWin(a.level ?? "device"); break
    default: throw new Error(`unknown window kind ${a.kind}`)
  }
  if (a.options && "options" in w) (w as any).options = {...(w as any).options, ...a.options}
  if (a.title) w.title = a.title
  return w
}

// ------------------------------------------------------------------ parameters

/** ${name} in step arguments: a whole string becomes the typed value, inside a string the text. */
export function substitute(v: any, params: Record<string, any>): any {
  if (typeof v === "string") {
    const whole = /^\$\{(\w+)\}$/.exec(v)
    if (whole && whole[1] in params) return params[whole[1]]
    return v.replace(/\$\{(\w+)\}/g, (m, k) => k in params ? String(params[k]) : m)
  }
  if (Array.isArray(v)) return v.map(x => substitute(x, params))
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substitute(x, params)]))
  return v
}

/** Renames a field in every string of the arguments (whole words only). */
export function renameField(v: any, from: string, to: string): any {
  const re = new RegExp(`(?<![\\w.])${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w(])`, "g")
  const go = (x: any): any => typeof x === "string" ? x.replace(re, to) : Array.isArray(x) ? x.map(go) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, go(y)])) : x
  return go(v)
}

/** The value of a parameter or table column that gives none. */
export function emptyValue(p: WfParam | WfColumn): any {
  if (p.type === "comparison") return asComparison("default" in p ? p.default : null)
  if ("default" in p && p.default !== undefined) return structuredClone(p.default)
  return p.type === "number" ? 0 : p.type === "boolean" ? false : p.type === "choice" ? p.choices?.[0] : p.type === "files" || p.type === "table" ? [] : ""
}

export function defaults(wf: Workflow): Record<string, any> {
  return Object.fromEntries(wf.params.map(p => [p.name, p.type === "table" ? (p.default ?? []).map((r: any) => newRow(p, r)) : emptyValue(p)]))
}

/** A table row with every column (the given values, then the columns' defaults). */
export function newRow(p: WfParam, from: Record<string, any> = {}): Record<string, any> {
  return Object.fromEntries((p.columns ?? []).map(c => [c.name, c.name in from ? structuredClone(from[c.name]) : emptyValue(c)]))
}

/** The configuration the workflow asks for: parameters, merged over the defaults (names it no
 * longer has are dropped, table rows get the columns they lack). */
export function configure(wf: Workflow, given: Record<string, any> = {}): Record<string, any> {
  const out = defaults(wf)
  for (const p of wf.params) {
    if (!(p.name in given)) continue
    const v = given[p.name]
    out[p.name] = p.type === "table" ? (Array.isArray(v) ? v.filter(r => r && typeof r === "object").map(r => newRow(p, r)) : out[p.name])
      : p.type === "files" ? (Array.isArray(v) ? v.filter(x => typeof x === "string") : out[p.name])
      : p.type === "comparison" ? (v && typeof v === "object" ? asComparison(v) : out[p.name]) : v
  }
  return out
}

/** The HDF5 files a parameter names: a files parameter, or every files cell of a table. */
export function paramFiles(wf: Workflow, params: Record<string, any>, name: string): string[] {
  const p = wf.params.find(x => x.name === name)
  if (!p) return []
  const v = params[name]
  const out: string[] = []
  if (p.type === "files") out.push(...(v ?? []))
  if (p.type === "comparison") out.push(...(v?.before ?? []), ...(v?.after ?? []))
  if (p.type === "table") for (const r of v ?? []) for (const c of p.columns ?? []) if (c.type === "files") out.push(...(r[c.name] ?? []))
  return [...new Set(out)]
}

/** The files of the data loaded in the workspace (their paths, as Load data › Files lists them). */
export function loadedFiles(): Set<string> {
  return new Set(visibleIds().map(id => String(attr(id, "source_file") ?? "")).filter(Boolean))
}

/** Inputs that take their files from a parameter are bound to them: the files not loaded yet
 * are loaded first, and an input with no file chosen is an error. */
export function effectiveBindings(wf: Workflow, params: Record<string, any>, bindings: Record<string, Binding>): {bindings: Record<string, Binding>; notes: Record<string, string>; errors: string[]} {
  const out = {...bindings}, notes: Record<string, string> = {}, errors: string[] = []
  const loaded = loadedFiles()
  for (const inp of wf.inputs) {
    if (!inp.from_param) continue
    const files = paramFiles(wf, params, inp.from_param)
    const missing = files.filter(f => !loaded.has(f))
    if (!files.length) { errors.push(`input ${inp.name}: no file chosen in the configuration (${inp.from_param})`); out[inp.name] = {kind: "loaded"}; continue }
    out[inp.name] = missing.length ? {kind: "query", query: {files: missing}} : {kind: "loaded"}
    notes[inp.name] = `${files.length} file(s) chosen in the configuration${missing.length ? `, ${missing.length} to load` : ", all loaded"}`
  }
  return {bindings: out, notes, errors}
}

/** min(field), max(field), median(field), mean(field), optionally followed by * / + - a number. */
export function dataExpr(expr: string, ids: string[]): number | null {
  const m = /^\s*(min|max|median|mean)\(\s*([\w.]+)\s*\)\s*(?:([*/+-])\s*([\d.eE+-]+))?\s*$/.exec(expr)
  if (!m) return null
  const vals = ids.map(id => Number(attr(id, m[2]))).filter(v => isFinite(v)).sort((a, b) => a - b)
  if (!vals.length) return null
  let v = m[1] === "min" ? vals[0] : m[1] === "max" ? vals[vals.length - 1] : m[1] === "mean" ? vals.reduce((a, b) => a + b, 0) / vals.length : vals[Math.floor(vals.length / 2)]
  const k = Number(m[4])
  if (m[3] === "*") v *= k; else if (m[3] === "/") v /= k; else if (m[3] === "+") v += k; else if (m[3] === "-") v -= k
  return Math.round(v * 1e6) / 1e6
}

// ------------------------------------------------------------------ Validate (dry run)

/** The curves a step works on, to tell whether it has data (no change is made). */
function stepCurves(cmd: string, args: any, ids: string[]): string[] | null {
  if (cmd !== "window.new" && cmd !== "window.open") return null
  const w = cmd === "window.open" ? args.win : buildWindow(args)
  if (!w) return null
  if (w.kind === "extraction") return recipeCurves(w as any)
  const sel = (w as any).selection ?? (w as any).layers?.[0]?.selection ?? ""
  return filterIds(ids, sel)
}

/** The plan of a run: what each step will do with these bindings and parameters, the
 * adaptations, and the errors that block the run. Changes nothing. */
export function plan(wf: Workflow, params: Record<string, any>, bindings0: Record<string, Binding>): Plan {
  const ids = visibleIds()
  const rows: PlanRow[] = [], adaptations: string[] = []
  const eff = effectiveBindings(wf, params, bindings0)
  const bindings = eff.bindings, errors = [...eff.errors]
  const p = {...params}
  const fields = new Set(fieldsFor(ids).map(f => f.name))
  for (const inp of wf.inputs) {
    const b = bindings[inp.name]
    if (!b) { errors.push(`input ${inp.name} is not bound`); continue }
    if (inp.from_param && !eff.notes[inp.name]) rows.push({step: inp.name, label: inp.label ?? inp.name, what: "use the files of the configuration", status: "error", note: "no file chosen"})
    else if (inp.from_param) rows.push({step: inp.name, label: inp.label ?? inp.name, what: b.kind === "query" ? "load data" : "use the loaded data", status: b.kind === "query" ? "load" : "ok", note: `${eff.notes[inp.name]}${b.kind === "query" ? `: ${queryLabel(b.query)}` : ""}`})
    else if (b.kind === "query") rows.push({step: inp.name, label: inp.label ?? inp.name, what: "load data", status: "load", note: queryLabel(b.query)})
    else {
      const need = inp.needs ?? {}
      const missing = (need.meas ?? []).filter(m => !ids.some(id => attr(id, "meas") === m))
      rows.push({step: inp.name, label: inp.label ?? inp.name, what: "use the loaded data", status: missing.length ? "error" : "ok",
        note: missing.length ? `no ${missing.join(", ")} curves loaded` : `${ids.length} curves`})
      if (missing.length) errors.push(`input ${inp.name}: no ${missing.join(", ")} curves in the workspace`)
    }
  }
  const pending = wf.inputs.some(i => bindings[i.name]?.kind === "query")
  // field aliases: a field the workflow uses that the data call something else
  let steps = wf.steps.filter(s => s.enabled !== false).map(s => ({...s}))
  for (const a of wf.adapt ?? []) {
    if (a.kind === "field_alias" && a.field && !pending && !fields.has(a.field)) {
      const alt = (a.alternatives ?? []).find(x => fields.has(x))
      if (alt) {
        steps = steps.map(s => ({...s, args: renameField(s.args, a.field!, alt), script: s.script?.replace(new RegExp(`(['"])${a.field}\\1`, "g"), `$1${alt}$1`)}))
        adaptations.push(`field ${a.field} → ${alt}${a.note ? ` (${a.note})` : ""}`)
      }
    }
    if (a.kind === "param_from_data" && a.param && a.expr && !pending) {
      const v = dataExpr(a.expr, ids)
      // only a parameter left empty is taken from the data
      if (v !== null && (p[a.param] === null || p[a.param] === undefined || p[a.param] === "")) {
        p[a.param] = v
        adaptations.push(`${a.param} = ${a.expr} = ${v}${a.note ? ` (${a.note})` : ""}`)
      }
    }
  }
  const skip = new Set<string>()
  for (const s of steps) {
    const args = s.cmd ? substitute(s.args ?? {}, p) : undefined
    const row: PlanRow = {step: s.id, label: s.label ?? s.cmd ?? "script", what: s.cmd ? describe(s.cmd, args) : "script (server sandbox)", status: "ok", note: "", args, script: s.script, cmd: s.cmd}
    if (s.cmd) {
      if (!registry.has(s.cmd)) { row.status = "error"; row.note = `unknown command ${s.cmd}`; errors.push(`${s.id}: unknown command ${s.cmd}`) }
      else if (!ALLOWED(s.cmd)) { row.status = "error"; row.note = `${s.cmd} cannot run in a workflow`; errors.push(`${s.id}: ${s.cmd} cannot run in a workflow`) }
      else if (!pending) {
        try {
          const c = stepCurves(s.cmd, args, ids)
          if (c && !c.length) {
            const rule = (wf.adapt ?? []).find(a => a.kind === "skip_if_empty" && a.step === s.id)
            if (rule) { row.status = "skip"; row.note = rule.note ?? "no curves for this step"; skip.add(s.id); adaptations.push(`skip ${s.id}: ${row.note}`) }
            else { row.status = "error"; row.note = "no curves for this step"; errors.push(`${s.id}: no curves match`) }
          } else if (c) row.note = `${c.length} curves`
        } catch (e) { row.status = "error"; row.note = (e as Error).message; errors.push(`${s.id}: ${row.note}`) }
      } else row.note = "checked after loading"
      const orig = s.cmd ? substitute(wf.steps.find(x => x.id === s.id)?.args ?? {}, params) : undefined
      if (row.status === "ok" && JSON.stringify(orig) !== JSON.stringify(args)) { row.status = "adapted"; row.note = `${row.note}${row.note ? " · " : ""}arguments adapted` }
    }
    rows.push(row)
  }
  return {rows, params: p, adaptations, errors, ids}
}

function describe(cmd: string, a: any): string {
  if (cmd === "window.new") return `open ${a.kind}${a.recipe ? ` ${a.recipe}` : ""}${a.profile ? ` ${a.profile}` : ""}${a.title ? ` "${a.title}"` : ""}`
  if (cmd === "window.open") return `open ${a.win?.kind} "${a.win?.title}"`
  return registry.get(cmd)?.label ?? cmd
}

export function queryLabel(q: any): string {
  if (!q) return ""
  if (q.files) return `${q.files.length} file(s): ${q.files.map((p: string) => p.slice(p.lastIndexOf("/") + 1)).join(", ")}`
  const lots = [...new Set((q.wafers ?? []).map((w: any) => w.lot))]
  return `${q.technology}/${q.maskset} ${lots.join(",")} · ${(q.test_plans ?? []).map((t: any) => t.name).join(", ")}`
}

// ------------------------------------------------------------------ Run

export interface RunReport { run: WorkflowRun; tables: {step: string; title: string; rows: any[]}[]; outputs: string[]; log: string[]; results: Record<string, any> }

export async function hashOf(x: any): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(typeof x === "string" ? x : JSON.stringify(x)))
  return [...new Uint8Array(buf)].slice(0, 8).map(b => b.toString(16).padStart(2, "0")).join("")
}

/** Runs a script in the server sandbox on the visible curves; returns the sandbox result after
 * applying its commands (each one an undo step). */
export async function runScript(code: string, params: Record<string, any> = {}, apply = true) {
  const ids = visibleIds().filter(id => !store.doc.excluded[id])
  const r = await api(`ws/${data.session}/script`, {code, params, ids, attrs: attrOverrides(ids), excluded_points: store.doc.excludedPoints}, {job: "script"})
  const applied: string[] = []
  if (apply) for (const c of r.commands ?? []) {
    if (!["db.set", "curves.exclude", "curves.tag", "curves.untag", "window.new"].includes(c.cmd)) { applied.push(`refused ${c.cmd}`); continue }
    store.exec(c.cmd, c.args)
    applied.push(c.cmd)
  }
  return {...r, applied}
}

export async function run(wf: Workflow, ref: WfRef, params: Record<string, any>, bindings: Record<string, Binding>,
  load: (q: any) => Promise<void>, progress: (i: number, row: PlanRow, status: string) => void): Promise<RunReport> {
  const log: string[] = [], tables: RunReport["tables"] = [], outputs: string[] = [], results: Record<string, any> = {}
  const eff = effectiveBindings(wf, params, bindings)
  if (eff.errors.length) throw new Error(eff.errors.join("; "))
  bindings = eff.bindings
  for (const inp of wf.inputs) {
    const b = bindings[inp.name]
    if (b?.kind === "query") { log.push(`load ${queryLabel(b.query)}`); await load(b.query) }
  }
  const pl = plan(wf, params, Object.fromEntries(wf.inputs.map(i => [i.name, {kind: "loaded"} as Binding])))
  if (pl.errors.length) throw new Error(pl.errors.join("; "))
  const steps: WorkflowRun["steps"] = []
  const idMap = new Map<string, string>()
  const rows = pl.rows.filter(r => r.status !== "load" && wf.steps.some(s => s.id === r.step))
  for (const [i, r] of rows.entries()) {
    if (r.status === "skip") { steps.push({id: r.step, cmd: r.cmd ?? "script", status: "skipped", note: r.note}); progress(i, r, "skipped"); continue }
    progress(i, r, "running")
    try {
      if (r.script !== undefined) {
        const s = await runScript(r.script, pl.params)
        if (s.stdout) log.push(`${r.step}: ${s.stdout.trim()}`)
        for (const t of s.tables ?? []) tables.push({step: r.step, ...t})
        results[r.step] = s.result
        if (!s.ok) throw new Error(s.error)
        steps.push({id: r.step, cmd: "script", status: "done", note: s.result !== null && s.result !== undefined ? `result: ${JSON.stringify(s.result)}` : `${s.applied.length} change(s)`})
      } else {
        let args = r.args
        // recorded ids are remapped to the windows this run opened
        args = JSON.parse(JSON.stringify(args), (_k, v) => typeof v === "string" && idMap.has(v) ? idMap.get(v) : v)
        if (r.cmd === "window.open") {
          const old = args.win.id
          args = {win: {...args.win, id: newId(args.win.id.replace(/[^A-Za-z].*$/, "") || "W")}}
          idMap.set(old, args.win.id)
        }
        const out = store.exec(r.cmd!, args)
        if (r.cmd === "window.new" && typeof out === "string") { idMap.set(r.step, out); outputs.push(out) }
        if (r.cmd === "window.open") outputs.push(args.win.id)
        steps.push({id: r.step, cmd: r.cmd!, status: "done", note: r.status === "adapted" ? "adapted" : ""})
      }
      progress(i, r, "done")
    } catch (e) {
      steps.push({id: r.step, cmd: r.cmd ?? "script", status: "failed", note: (e as Error).message})
      progress(i, r, `failed: ${(e as Error).message}`)
      log.push(`${r.step} failed: ${(e as Error).message}`)
      break
    }
  }
  const ids = visibleIds()
  const runRec: WorkflowRun = {
    id: newId("run"), workflow: `${ref.folder}${ref.owner ? `:${ref.owner}` : ""}/${wf.name}`, version: String(wf.version),
    by: store.user, at: new Date().toISOString(), params: pl.params, bindings, adaptations: pl.adaptations, steps,
    data_hash: await hashOf([...ids].sort()), app_version: app.version,
    ...({title: wf.title, wf_hash: await hashOf(wf), tables, results, windows: outputs} as any),
  }
  store.dispatch("workflow.record_run", {run: runRec})
  return {run: runRec, tables, outputs, log, results}
}


// ------------------------------------------------------------------ Record

export const recorder = {
  on: false, started: "", steps: [] as {name: string; args: any}[], undone: [] as {name: string; args: any}[],
  loads: [] as any[], listeners: new Set<() => void>(),
}

/** Called for every command (store.log): keeps the document commands of a recording. An undo
 * drops the last step, a redo brings it back, so the workflow is what the document became. */
export function recordLog(cmd: {name: string; args: any}) {
  if (!recorder.on) return
  if (cmd.name === "edit.undo") { const s = recorder.steps.pop(); if (s) recorder.undone.push(s) }
  else if (cmd.name === "edit.redo") { const s = recorder.undone.pop(); if (s) recorder.steps.push(s) }
  else if (cmd.name === "data.add_load") { recorder.loads.push(cmd.args.load); recorder.steps.push({name: cmd.name, args: cmd.args}); recorder.undone = [] }
  else if (registry.get(cmd.name)?.undoable && ALLOWED(cmd.name)) { recorder.steps.push({name: cmd.name, args: structuredClone(cmd.args)}); recorder.undone = [] }
  else return
  recorder.listeners.forEach(f => f())
}

export function startRecording() {
  Object.assign(recorder, {on: true, started: new Date().toISOString(), steps: [], undone: [], loads: []})
  recorder.listeners.forEach(f => f())
}

export function stopRecording() { recorder.on = false; recorder.listeners.forEach(f => f()) }

/** A workflow from recorded commands: loads become input slots, the rest steps. Window
 * settings changed after opening are merged into the opening step. */
export function workflowFromSteps(steps: {name: string; args: any}[], name: string, title: string, description = ""): Workflow {
  const inputs: WfInput[] = []
  const out: WfStep[] = []
  const opened = new Map<string, WfStep>()
  let n = 0
  for (const s of steps) {
    if (s.name === "data.add_load") {
      const q = s.args.load.query
      inputs.push({name: inputs.length ? `data${inputs.length + 1}` : "data", kind: "load", label: s.args.load.label,
        needs: {test_plan: q.test_plans?.length === 1 ? q.test_plans[0].name : undefined}, example: q})
      continue
    }
    if (s.name === "window.set" && opened.has(s.args.id)) {
      const st = opened.get(s.args.id)!
      st.args = {win: {...st.args.win, ...s.args.patch}}
      continue
    }
    if (s.name === "window.close" && opened.has(s.args.id)) {
      const st = opened.get(s.args.id)!
      out.splice(out.indexOf(st), 1)
      opened.delete(s.args.id)
      continue
    }
    const st: WfStep = {id: `s${++n}`, label: registry.get(s.name)?.label ?? s.name, cmd: s.name, args: s.args}
    if (s.name === "window.open") { opened.set(s.args.win.id, st); st.label = `Open ${s.args.win.kind}: ${s.args.win.title}` }
    out.push(st)
  }
  for (const i of inputs) if (!i.needs?.test_plan) delete i.needs
  return {schema: "paillasse-workflow/1", name, title, version: 1, description, inputs, params: [], steps: out, adapt: [], outputs: []}
}

export function slugName(s: string) { return s.toLowerCase().normalize("NFKD").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "workflow" }
