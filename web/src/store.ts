// Everything is a command (REQ-CMD-001..006): every user action has a named, typed,
// serialisable command. The UI, undo/redo, the sync log and the tests all go through it.
// Undo/redo: 30 steps back, 30 forward. Layout and view changes are never undo steps.

export type GraphType = "xy" | "box" | "cdf" | "wafer"

export interface Excl { reason: string; by: string; at: string; mode: string; rule?: string }
export interface Layer { id: string; selection: string; label: string; visible: boolean }
export interface Mark { kind: "hline" | "vline" | "band"; value: number; value2?: number; label: string; criterion?: boolean }

export interface GraphWin {
  id: string; kind: "graph"; type: GraphType; title: string
  layers: Layer[]
  x: string; y: string; y2: string; filter: string; secondary: string; groupBy: string
  colourBy: string; lineBy: string; markerBy: string; panelsBy: string
  xlog: boolean; ylog: boolean; y2log: boolean
  excludedStyle: "grey" | "hide"
  prob: "normal" | "weibull" | "linear"
  stat: "median" | "mean" | "first"
  legend: "top_right" | "bottom_right" | "top_left" | "bottom_left" | "none"
  marks: Mark[]
}
export interface ExtractionWin {
  id: string; kind: "extraction"; title: string; recipe: string; selection: string; groupBy: string
  show: {box: boolean; cdf: boolean}; params: Record<string, number>
}
export interface TddbWin {
  id: string; kind: "tddb"; title: string; selection: string
  options: {accel: string; per_lot: boolean; use_V: number; use_area: number; ppm: number; level: number}
  overrides: Record<string, {t: number; failed: boolean}>
}
export type Win = GraphWin | ExtractionWin | TddbWin

export interface Load { id: string; label: string; query: any; n: number }

export interface Doc {
  version: 1
  loads: Load[]
  excluded: Record<string, Excl>
  excludedPoints: Record<string, number[]>
  pointExclusions: Record<string, Excl>
  deleted: Record<string, Excl>
  hidden: Record<string, boolean>
  tags: Record<string, string[]>
  selections: Record<string, string>
  saved: Record<string, string>
  windows: Record<string, Win>
  order: string[]
  report: {title: string; conclusion: string}
}

export const emptyDoc = (): Doc => ({
  version: 1, loads: [], excluded: {}, excludedPoints: {}, pointExclusions: {}, deleted: {}, hidden: {}, tags: {},
  selections: {}, saved: {gm: "d(Id)/d(Vg)", "Drift %": "100*(Id-Id[first])/Id[first]"},
  windows: {}, order: [], report: {title: "", conclusion: ""},
})

export interface CmdDef {
  name: string
  label: string
  menu?: string // "File", "Edit", ...: shown in that menu and in the command palette
  key?: string // shortcut, e.g. "Ctrl+Z"
  undoable?: boolean // document commands
  apply?: (d: Doc, args: any, ctx: CmdCtx) => void // mutate the draft
  run?: (args: any) => unknown // UI actions (dialogs, server jobs), which then dispatch document commands
  enabled?: () => boolean
  hint?: string
}

export interface CmdCtx { user: string; now: string }

export const registry = new Map<string, CmdDef>()

export function defineCommand(c: CmdDef) { registry.set(c.name, c) }

const MAX_UNDO = 30

export interface Hist { doc: Doc; label: string }

export class Store {
  doc: Doc = emptyDoc()
  undoStack: Hist[] = []
  redoStack: Hist[] = []
  user = ""
  readonly = false
  listeners = new Set<(why: string) => void>()
  log: (cmd: any) => void = () => {}
  recent: string[] = []

  subscribe(f: (why: string) => void) { this.listeners.add(f); return () => this.listeners.delete(f) }
  notify(why: string) { this.listeners.forEach(f => f(why)) }

  /** Run any command by name: a document command (undoable or not) or a UI action. */
  exec(name: string, args: any = {}): unknown {
    const def = registry.get(name)
    if (!def) throw new Error(`unknown command ${name}`)
    this.recent = [name, ...this.recent.filter(n => n !== name)].slice(0, 10)
    if (def.run) return def.run(args)
    return this.dispatch(name, args)
  }

  dispatch(name: string, args: any = {}) {
    const def = registry.get(name)
    if (!def?.apply) throw new Error(`not a document command: ${name}`)
    if (this.readonly && def.undoable) throw new Error("workspace opened read-only")
    const draft = structuredClone(this.doc)
    def.apply(draft, args, {user: this.user, now: new Date().toISOString()})
    if (def.undoable) {
      this.undoStack.push({doc: this.doc, label: def.label})
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift()
      this.redoStack = []
    }
    this.doc = draft
    this.log({name, args, at: new Date().toISOString(), user: this.user})
    this.notify(name)
  }

  undo() {
    const h = this.undoStack.pop()
    if (!h) return
    this.redoStack.push({doc: this.doc, label: h.label})
    if (this.redoStack.length > MAX_UNDO) this.redoStack.shift()
    this.doc = h.doc
    this.log({name: "edit.undo", args: {label: h.label}, at: new Date().toISOString(), user: this.user})
    this.notify("edit.undo")
  }

  redo() {
    const h = this.redoStack.pop()
    if (!h) return
    this.undoStack.push({doc: this.doc, label: h.label})
    this.doc = h.doc
    this.log({name: "edit.redo", args: {label: h.label}, at: new Date().toISOString(), user: this.user})
    this.notify("edit.redo")
  }

  snapshot() {
    return {doc: this.doc, undo: this.undoStack, redo: this.redoStack}
  }

  restore(s: {doc?: Doc; undo?: Hist[]; redo?: Hist[]}) {
    this.doc = s.doc ? {...emptyDoc(), ...s.doc} : emptyDoc()
    this.undoStack = s.undo ?? []
    this.redoStack = s.redo ?? []
    this.notify("restore")
  }
}

export const store = new Store()

let idSeq = 0
export function newId(prefix: string) {
  return `${prefix}${Date.now().toString(36)}${(idSeq++).toString(36)}`
}

// ------------------------------------------------------------------ document commands

defineCommand({name: "data.add_load", label: "Load data", undoable: true, apply: (d, a: {load: Load}) => { d.loads.push(a.load) }})
defineCommand({name: "data.remove_load", label: "Remove loaded data", undoable: true,
  apply: (d, a: {id: string}) => { d.loads = d.loads.filter(l => l.id !== a.id) }})

defineCommand({name: "curves.exclude", label: "Exclude", undoable: true,
  apply: (d, a: {ids: string[]; points?: Record<string, number[]>; reason?: string; mode: string; rule?: string}, c) => {
    const e: Excl = {reason: a.reason ?? "", by: c.user, at: c.now, mode: a.mode, ...(a.rule ? {rule: a.rule} : {})}
    for (const id of a.ids) d.excluded[id] = e
    for (const [id, pts] of Object.entries(a.points ?? {})) {
      d.excludedPoints[id] = Array.from(new Set([...(d.excludedPoints[id] ?? []), ...pts])).sort((x, y) => x - y)
      d.pointExclusions[id] = e
    }
  }})
defineCommand({name: "curves.restore", label: "Restore", undoable: true,
  apply: (d, a: {ids: string[]; points?: Record<string, number[]>}) => {
    for (const id of a.ids) { delete d.excluded[id]; delete d.excludedPoints[id]; delete d.pointExclusions[id] }
    for (const [id, pts] of Object.entries(a.points ?? {})) {
      const keep = (d.excludedPoints[id] ?? []).filter(i => !pts.includes(i))
      if (keep.length) d.excludedPoints[id] = keep
      else { delete d.excludedPoints[id]; delete d.pointExclusions[id] }
    }
  }})
defineCommand({name: "curves.delete", label: "Delete", undoable: true,
  apply: (d, a: {ids: string[]; reason?: string; mode: string}, c) => {
    for (const id of a.ids) d.deleted[id] = {reason: a.reason ?? "", by: c.user, at: c.now, mode: a.mode}
  }})
defineCommand({name: "curves.keep_only", label: "Keep only", undoable: true,
  apply: (d, a: {keep: string[]; among: string[]; mode: string}, c) => {
    const k = new Set(a.keep)
    for (const id of a.among) if (!k.has(id)) d.excluded[id] = {reason: "keep only", by: c.user, at: c.now, mode: a.mode}
  }})
defineCommand({name: "curves.hide", label: "Hide", undoable: true,
  apply: (d, a: {ids: string[]; hide: boolean}) => { for (const id of a.ids) { if (a.hide) d.hidden[id] = true; else delete d.hidden[id] } }})
defineCommand({name: "curves.tag", label: "Tag", undoable: true,
  apply: (d, a: {ids: string[]; tag: string}) => { for (const id of a.ids) d.tags[id] = Array.from(new Set([...(d.tags[id] ?? []), a.tag])) }})

defineCommand({name: "window.open", label: "Open window", undoable: true,
  apply: (d, a: {win: Win}) => { d.windows[a.win.id] = a.win; d.order.push(a.win.id) }})
defineCommand({name: "window.close", label: "Close window", undoable: true,
  apply: (d, a: {id: string}) => { delete d.windows[a.id]; d.order = d.order.filter(x => x !== a.id) }})
defineCommand({name: "window.set", label: "Change graph settings", undoable: true,
  apply: (d, a: {id: string; patch: Partial<Win>}) => {
    const w = d.windows[a.id]
    if (w) Object.assign(w, a.patch)
  }})

defineCommand({name: "selection.save", label: "Save named selection", undoable: true,
  apply: (d, a: {name: string; filter: string}) => { d.selections[a.name] = a.filter }})
defineCommand({name: "selection.remove", label: "Remove named selection", undoable: true,
  apply: (d, a: {name: string}) => { delete d.selections[a.name] }})
defineCommand({name: "expr.save", label: "Save transformation", undoable: true,
  apply: (d, a: {name: string; expr: string}) => { d.saved[a.name] = a.expr }})
defineCommand({name: "report.set", label: "Report settings", undoable: true,
  apply: (d, a: Partial<Doc["report"]>) => { Object.assign(d.report, a) }})
defineCommand({name: "tddb.override", label: "Override breakdown detection", undoable: true,
  apply: (d, a: {win: string; id: string; value: {t: number; failed: boolean} | null}) => {
    const w = d.windows[a.win] as TddbWin
    if (!w) return
    if (a.value) w.overrides[a.id] = a.value
    else delete w.overrides[a.id]
  }})
