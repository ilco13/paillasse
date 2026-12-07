// Edit database (spec "Edit database"): one tab per level (maskset, lot, wafer, die, device, test
// plan). Rows are the items of that level among the loaded curves; columns are the identity, the
// source attributes, the extracted values (mean per item) and the manual columns. A manual value
// overrides the source everywhere (graphs, filters, analyses). Every change is one db.* command,
// so one undo step, whatever its size; rules keep who, when and how many values they changed.

import {attr, data, DB_LEVELS, ensureArrays, fmt, itemKey, scalarOf, selection, setSelection, visibleIds} from "../data.ts"
import {newId, store, type DatabaseWin, type DbColumn, type DbLevel} from "../store.ts"
import {app, emit, type WinView} from "./app.ts"
import {contextMenu, dialog, download, h, toast} from "./dom.ts"

export const LEVEL_LABEL: Record<DbLevel, string> = {maskset: "Maskset", lot: "Lot", wafer: "Wafer", die: "Die", device: "Device", testplan: "Test plan"}
/** Attributes that name an item at each level (frozen on the left, never edited). */
export const IDENTITY: Record<DbLevel, string[]> = {
  maskset: ["technology", "maskset"], lot: ["maskset", "lot"], wafer: ["lot", "wafer"],
  die: ["lot", "wafer", "die"], device: ["lot", "wafer", "die", "device"], testplan: ["test_plan", "release"],
}
// per-curve attributes that never describe an item
const CURVE_ONLY = new Set(["meas", "x", "y", "file", "source_file", "curve", "secondary", "phase", "r", "repeat"])

export interface DbItem { key: string; ids: string[]; id: Record<string, any>; source: Record<string, any>; extracted: Record<string, number> }
export interface DbTable { level: DbLevel; items: DbItem[]; source: string[]; extracted: string[]; manual: DbColumn[] }

/** The items of one level among the given curves, with the source attributes constant within each item. */
export function dbTable(level: DbLevel, ids: string[] = visibleIds()): DbTable {
  const groups = new Map<string, string[]>()
  for (const id of ids) {
    const m = data.metas.get(id)
    if (!m) continue
    const k = itemKey(m.attrs, level)
    groups.set(k, [...(groups.get(k) ?? []), id])
  }
  const ident = new Set(IDENTITY[level])
  const varying = new Set<string>(), seen = new Set<string>(), ex = new Set<string>()
  const items: DbItem[] = []
  for (const [key, list] of groups) {
    const first = data.metas.get(list[0])!.attrs
    const source: Record<string, any> = {}
    const keys = new Set<string>()
    for (const id of list) for (const k of Object.keys(data.metas.get(id)!.attrs)) keys.add(k)
    for (const k of keys) {
      if (ident.has(k) || CURVE_ONLY.has(k)) continue
      seen.add(k)
      const vals = new Set(list.map(id => JSON.stringify(data.metas.get(id)!.attrs[k] ?? null)))
      if (vals.size === 1) source[k] = data.metas.get(list[0])!.attrs[k]
      else varying.add(k)
    }
    const extracted: Record<string, number> = {}
    const sums = new Map<string, number[]>()
    for (const id of list) for (const [k, v] of Object.entries(data.extracted.get(id) ?? {})) if (typeof v === "number" && isFinite(v)) sums.set(k, [...(sums.get(k) ?? []), v])
    for (const [k, v] of sums) { extracted[k] = v.reduce((a, b) => a + b, 0) / v.length; ex.add(k) }
    items.push({key, ids: list, id: Object.fromEntries(IDENTITY[level].map(k => [k, first[k]])), source, extracted})
  }
  items.sort((a, b) => a.key.localeCompare(b.key, undefined, {numeric: true}))
  const manual = store.doc.db.columns.filter(c => c.level === level)
  // values typed into source columns, or left by a removed column, are still shown
  const manualNames = new Set(manual.map(c => c.name))
  for (const item of Object.values(store.doc.db.values[level] ?? {}))
    for (const k of Object.keys(item)) if (!manualNames.has(k) && !seen.has(k) && !ident.has(k)) { manual.push({name: k, type: "text", level}); manualNames.add(k) }
  const constant = (k: string) => items.length > 1 && new Set(items.map(i => JSON.stringify(i.source[k] ?? null))).size === 1
  const source = [...seen].filter(k => !varying.has(k) && !manualNames.has(k) && !constant(k)).sort()
  return {level, items, source, extracted: [...ex].sort(), manual}
}

export function manualOf(level: DbLevel, key: string, col: string): any {
  return store.doc.db.values[level]?.[key]?.[col]
}

/** A typed value from what was typed or pasted: numbers stay numbers. */
export function coerce(s: string, type?: DbColumn["type"]): any {
  const t = s.trim()
  if (t === "") return null
  if (type === "text" || type === "category") return t
  const n = Number(t.replace(",", "."))
  return isFinite(n) && /^[-+]?[\d.,]+(e[-+]?\d+)?$/i.test(t) ? n : t
}

// ------------------------------------------------------------------ CSV

export function parseCsv(text: string): string[][] {
  const sep = text.split("\n")[0].includes("\t") ? "\t" : text.split("\n")[0].includes(";") && !text.split("\n")[0].includes(",") ? ";" : ","
  const rows: string[][] = []
  let row: string[] = [], cell = "", q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === sep) { row.push(cell); cell = "" }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++
      row.push(cell); cell = ""
      if (row.some(c => c !== "")) rows.push(row)
      row = []
    } else cell += ch
  }
  row.push(cell)
  if (row.some(c => c !== "")) rows.push(row)
  return rows
}

const csvCell = (v: any) => { const s = v === null || v === undefined ? "" : String(v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }

export function tableCsv(t: DbTable): string {
  const cols = [...IDENTITY[t.level], ...t.source, ...t.extracted, ...t.manual.map(c => c.name)]
  const lines = [cols.map(csvCell).join(",")]
  for (const it of t.items) lines.push(cols.map(c => csvCell(manualOf(t.level, it.key, c) ?? it.id[c] ?? it.source[c] ?? (it.extracted[c] !== undefined ? fmt(it.extracted[c], 6) : ""))).join(","))
  return lines.join("\n") + "\n"
}

/** Values of a CSV keyed on the level's identity columns. Unknown items are reported, not added. */
export function importCsv(level: DbLevel, text: string, t: DbTable): {values: Record<string, Record<string, any>>; columns: DbColumn[]; unmatched: number; changed: number; error?: string} {
  const rows = parseCsv(text)
  const head = (rows.shift() ?? []).map(s => s.trim())
  const ident = IDENTITY[level]
  const miss = ident.filter(k => !head.includes(k))
  if (miss.length) return {values: {}, columns: [], unmatched: 0, changed: 0, error: `the file needs the columns ${miss.join(", ")} to find the ${LEVEL_LABEL[level].toLowerCase()}s`}
  const byKey = new Map(t.items.map(i => [i.key, i]))
  const values: Record<string, Record<string, any>> = {}
  const known = new Set([...t.source, ...t.manual.map(c => c.name)])
  const newCols = new Set<string>()
  let unmatched = 0, changed = 0
  for (const r of rows) {
    const a: Record<string, any> = {}
    head.forEach((k, i) => { a[k] = r[i] ?? "" })
    const probe: Record<string, any> = {}
    for (const k of ident) probe[k] = a[k]
    let key = itemKey(probe, level)
    // wafer numbers may be written 1 or 01
    if (!byKey.has(key)) key = [...byKey.keys()].find(k => k.replace(/\b0+(\d)/g, "$1") === key.replace(/\b0+(\d)/g, "$1")) ?? key
    const item = byKey.get(key)
    if (!item) { unmatched++; continue }
    for (const k of head) {
      if (ident.includes(k) || t.extracted.includes(k) || !k) continue
      const v = coerce(a[k])
      const cur = manualOf(level, key, k) ?? item.source[k] ?? null
      if (v === null && manualOf(level, key, k) === undefined) continue
      if (v === cur || (v !== null && String(v) === String(cur) && manualOf(level, key, k) === undefined)) continue
      ;(values[key] ??= {})[k] = v
      changed++
      if (!known.has(k)) newCols.add(k)
    }
  }
  return {values, columns: [...newCols].map(name => ({name, type: "text", level})), unmatched, changed}
}

// ------------------------------------------------------------------ rules

export type RuleKind = "expression" | "pattern" | "lookup" | "position" | "numbering"
export const RULE_LABEL: Record<RuleKind, string> = {
  expression: "Expression", pattern: "Name pattern", lookup: "Lookup table", position: "Wafer position", numbering: "Numbering",
}

function dieXY(die: string): [number, number] | null {
  const m = /X([+-]?\d+)Y([+-]?\d+)/i.exec(die ?? "")
  return m ? [Number(m[1]), Number(m[2])] : null
}

/** New values of a rule for every item; null where the rule gives nothing (the item is left alone). */
export function ruleValues(kind: RuleKind, spec: Record<string, any>, t: DbTable): {values: Map<string, any>; error?: string} {
  const out = new Map<string, any>()
  const field = (it: DbItem, f: string) => it.id[f] ?? manualOf(t.level, it.key, f) ?? it.source[f] ?? it.extracted[f] ?? attr(it.ids[0], f)
  try {
    switch (kind) {
      case "expression": {
        if (!String(spec.expr ?? "").trim()) return {values: out, error: "type an expression"}
        let err = ""
        for (const it of t.items) {
          const r = scalarOf(it.ids[0], spec.expr)
          if (r.error) err ||= r.error
          if (r.v !== null && r.v !== undefined) out.set(it.key, r.v)
        }
        return {values: out, error: out.size ? undefined : err || "no value"}
      }
      case "pattern": {
        const re = new RegExp(spec.regex ?? "", spec.icase ? "i" : "")
        for (const it of t.items) {
          const m = re.exec(String(field(it, spec.field || IDENTITY[t.level].at(-1)!) ?? ""))
          if (!m) continue
          const v = String(spec.template || "$1").replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? "")
          out.set(it.key, coerce(v))
        }
        return {values: out}
      }
      case "lookup": {
        const table = new Map<string, string>()
        for (const line of String(spec.table ?? "").split("\n")) {
          const c = line.split(/\t|;|,|=/).map(s => s.trim())
          if (c.length >= 2 && c[0]) table.set(c[0], c[1])
        }
        for (const it of t.items) {
          const k = String(field(it, spec.field || IDENTITY[t.level].at(-1)!) ?? "")
          if (table.has(k)) out.set(it.key, coerce(table.get(k)!))
        }
        return {values: out}
      }
      case "position": {
        if (t.level !== "die" && t.level !== "device") return {values: out, error: "wafer positions need the Die or Device tab"}
        const edge = Number(spec.edge ?? 3)
        for (const it of t.items) {
          const xy = dieXY(it.id.die)
          if (!xy) continue
          const [x, y] = xy, r = Math.hypot(x, y)
          const v = spec.what === "radius" ? Math.round(r * 100) / 100
            : spec.what === "ring" ? Math.max(Math.abs(x), Math.abs(y))
            : spec.what === "quadrant" ? (x === 0 && y === 0 ? "center" : `${y >= 0 ? "top" : "bottom"}-${x >= 0 ? "right" : "left"}`)
            : r >= edge ? "edge" : "center"
          out.set(it.key, v)
        }
        return {values: out}
      }
      case "numbering": {
        const start = Number(spec.start ?? 1), step = Number(spec.step ?? 1)
        const by = String(spec.by ?? "").trim(), order = String(spec.order ?? "").trim()
        const groups = new Map<string, DbItem[]>()
        for (const it of t.items) { const g = by ? String(field(it, by)) : ""; groups.set(g, [...(groups.get(g) ?? []), it]) }
        for (const list of groups.values()) {
          if (order) list.sort((a, b) => { const x = field(a, order), y = field(b, order); return typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, {numeric: true}) })
          list.forEach((it, i) => out.set(it.key, spec.prefix ? `${spec.prefix}${start + i * step}` : start + i * step))
        }
        return {values: out}
      }
    }
  } catch (e) { return {values: out, error: (e as Error).message} }
  return {values: out}
}

// ------------------------------------------------------------------ the window

export function newDatabaseWin(level: DbLevel = "device"): DatabaseWin {
  return {id: newId("db"), kind: "database", title: "Edit database", level, filter: "", groups: {source: true, extracted: true, manual: true}, order: []}
}

/** Opens (or brings up) the database window, at a level. */
export function openDatabase(level?: DbLevel) {
  const open = Object.values(store.doc.windows).find(w => w.kind === "database") as DatabaseWin | undefined
  if (open) {
    if (level && open.level !== level) store.dispatch("window.set", {id: open.id, patch: {level}})
    app.activeWin = open.id
    app.dv?.getPanel(open.id)?.api.setActive()
    emit("active")
    return open.id
  }
  const w = newDatabaseWin(level)
  store.dispatch("window.open", {win: w})
  app.activeWin = w.id
  return w.id
}

export class DatabaseView implements WinView {
  id: string
  element: HTMLElement
  tabs: HTMLElement
  bar: HTMLElement
  grid: HTMLElement
  detail: HTMLElement
  table: DbTable | null = null
  rows: DbItem[] = []
  sel = new Set<string>() // item keys
  anchor = ""
  cell: {key: string; col: string} | null = null
  pending = false
  editing = false
  ids: string[] = []
  private off: () => void

  constructor(win: DatabaseWin) {
    this.id = win.id
    this.tabs = h("div", {class: "db-tabs", role: "tablist"})
    this.bar = h("div", {class: "graph-head db-bar"})
    this.grid = h("div", {class: "db-grid", tabindex: 0})
    this.detail = h("div", {class: "db-detail"})
    this.element = h("div", {class: "pane graph database", "data-window": win.id}, this.tabs, this.bar,
      h("div", {class: "db-main"}, this.grid, this.detail))
    this.element.addEventListener("pointerdown", () => { if (app.activeWin !== this.id) { app.activeWin = this.id; emit("active") } }, true)
    this.grid.addEventListener("keydown", e => this.key(e))
    this.grid.addEventListener("paste", e => { const t = e.clipboardData?.getData("text"); if (t) { e.preventDefault(); this.paste(t) } })
    const onSel = () => { if (selection.source !== this.id) this.syncFromSelection(); this.update() }
    selection.listeners.add(onSel)
    this.off = () => selection.listeners.delete(onSel)
  }

  get win() { return store.doc.windows[this.id] as DatabaseWin | undefined }
  dispose() { this.off() }
  focusTarget() { return this.grid }

  update() {
    if (this.pending) return
    this.pending = true
    requestAnimationFrame(() => { this.pending = false; if (!this.editing) this.render() })
  }

  private syncFromSelection() {
    if (!this.table) return
    this.sel = new Set(this.table.items.filter(it => it.ids.some(id => selection.curves.has(id))).map(it => it.key))
  }

  private render() {
    const w = this.win
    if (!w) return
    this.ids = visibleIds()
    this.table = dbTable(w.level, this.ids)
    const f = w.filter.trim().toLowerCase()
    this.rows = f ? this.table.items.filter(it => [it.key, ...Object.values(it.source), ...Object.values(store.doc.db.values[w.level]?.[it.key] ?? {})].some(v => String(v).toLowerCase().includes(f))) : this.table.items
    this.renderTabs(w)
    this.renderBar(w)
    this.renderGrid(w)
    this.renderDetail(w)
  }

  private renderTabs(w: DatabaseWin) {
    this.tabs.innerHTML = ""
    for (const lv of DB_LEVELS) {
      const n = Object.keys(store.doc.db.values[lv] ?? {}).length
      this.tabs.append(h("button", {class: `db-tab ${lv === w.level ? "on" : ""}`, role: "tab", "aria-selected": lv === w.level, "data-level": lv,
        onclick: () => { this.sel.clear(); this.cell = null; store.dispatch("window.set", {id: w.id, patch: {level: lv}}) }},
        LEVEL_LABEL[lv], n ? h("span", {class: "db-count", title: `${n} item(s) with manual values`}, String(n)) : ""))
    }
  }

  private renderBar(w: DatabaseWin) {
    const t = this.table!
    this.bar.innerHTML = ""
    const filter = h("input", {type: "search", placeholder: "Filter rows", value: w.filter, "aria-label": "filter rows",
      onchange: (e: Event) => store.dispatch("window.set", {id: w.id, patch: {filter: (e.target as HTMLInputElement).value}})})
    const grp = (k: string, label: string) => h("label", {}, h("input", {type: "checkbox", checked: w.groups[k] !== false,
      onchange: (e: Event) => store.dispatch("window.set", {id: w.id, patch: {groups: {...w.groups, [k]: (e.target as HTMLInputElement).checked}}})}), ` ${label}`)
    const b = (label: string, act: string, run: () => void, title = "") => h("button", {"data-action": act, title, onclick: run}, label)
    this.bar.append(filter, grp("source", "source"), grp("extracted", "extracted"), grp("manual", "manual"),
      b("Add column…", "db-add-column", () => this.addColumn()),
      b("Set value…", "db-set-value", () => this.setValue(), "Set one value on the selected rows"),
      b("Fill down", "db-fill-down", () => this.fillDown(), "Copy the active cell's value to the selected rows below it (Ctrl+D)"),
      b("Rules…", "db-rules", () => this.rules()),
      b("Import CSV…", "db-import", () => this.importFile()),
      b("Export CSV", "db-export", () => download(new Blob([tableCsv(t)], {type: "text/csv"}), `${LEVEL_LABEL[w.level].toLowerCase().replace(" ", "_")}.csv`)),
      h("span", {class: "muted"}, `${this.rows.length} ${LEVEL_LABEL[w.level].toLowerCase()}${this.rows.length === 1 ? "" : "s"}${this.sel.size ? ` · ${this.sel.size} selected` : ""}`))
  }

  private columns(w: DatabaseWin): {name: string; group: "id" | "source" | "extracted" | "manual"; col?: DbColumn}[] {
    const t = this.table!
    return [
      ...IDENTITY[w.level].map(name => ({name, group: "id" as const})),
      ...(w.groups.source !== false ? t.source.map(name => ({name, group: "source" as const})) : []),
      ...(w.groups.extracted !== false ? t.extracted.map(name => ({name, group: "extracted" as const})) : []),
      ...(w.groups.manual !== false ? t.manual.map(col => ({name: col.name, group: "manual" as const, col})) : []),
    ]
  }

  private renderGrid(w: DatabaseWin) {
    const cols = this.columns(w)
    const tb = h("table", {class: "grid db", role: "grid"})
    tb.append(h("tr", {}, ...cols.map(c => h("th", {class: `g-${c.group}`, "data-col": c.name, title: c.group === "manual" ? `manual column (${c.col?.type}${c.col?.unit ? `, ${c.col.unit}` : ""}) — right-click for options` : c.group,
      oncontextmenu: (e: MouseEvent) => { e.preventDefault(); this.columnMenu(e, c.name, c.group) }}, c.name, c.col?.unit ? h("span", {class: "muted"}, ` (${c.col.unit})`) : ""))))
    const MAX = 2000
    for (const it of this.rows.slice(0, MAX)) {
      const tr = h("tr", {class: this.sel.has(it.key) ? "sel" : "", "data-key": it.key})
      for (const c of cols) {
        const man = c.group !== "id" && c.group !== "extracted" ? manualOf(w.level, it.key, c.name) : undefined
        const src = c.group === "id" ? it.id[c.name] : c.group === "extracted" ? it.extracted[c.name] : it.source[c.name]
        const v = man !== undefined ? man : src
        const active = this.cell?.key === it.key && this.cell?.col === c.name
        const td = h("td", {class: `${c.group === "id" ? "frozen" : ""} ${man !== undefined ? "manual" : ""} ${active ? "active" : ""} ${typeof v === "number" ? "num" : ""}`,
          "data-col": c.name, title: man !== undefined ? `manual value — source: ${src === undefined ? "none" : fmt(src, 6)}` : "",
          onclick: (e: MouseEvent) => this.click(e, it, c.name),
          ondblclick: () => c.group !== "id" && c.group !== "extracted" && this.edit(it.key, c.name)},
          v === undefined || v === null ? "" : typeof v === "number" ? fmt(v, 5) : String(v))
        tr.append(td)
      }
      tr.addEventListener("contextmenu", e => { e.preventDefault(); if (!this.sel.has(it.key)) this.selectRows([it.key], "replace"); this.rowMenu(e) })
      tb.append(tr)
    }
    const sc = [this.grid.scrollTop, this.grid.scrollLeft]
    this.grid.innerHTML = ""
    if (!this.rows.length) this.grid.append(h("p", {class: "muted", style: {padding: "12px"}}, this.ids.length ? "No row matches the filter." : "Load data first (File › Load data…)."))
    else this.grid.append(tb)
    if (this.rows.length > MAX) this.grid.append(h("p", {class: "muted"}, `Showing ${MAX} of ${this.rows.length} rows: filter to see the others.`))
    ;[this.grid.scrollTop, this.grid.scrollLeft] = sc
  }

  private renderDetail(w: DatabaseWin) {
    this.detail.innerHTML = ""
    const key = this.cell?.key ?? [...this.sel][0]
    const it = this.table?.items.find(i => i.key === key)
    if (!it) { this.detail.append(h("p", {class: "muted"}, "Select a row to see its details: the curves, the source and manual values, and the rules that set them.")); return }
    const man = store.doc.db.values[w.level]?.[it.key] ?? {}
    const rules = store.doc.db.rules.filter(r => r.level === w.level && man[r.column] !== undefined).slice(-5)
    this.detail.append(h("h4", {}, `${LEVEL_LABEL[w.level]} ${it.key}`),
      h("div", {class: "muted"}, `${it.ids.length} curve${it.ids.length === 1 ? "" : "s"}`),
      h("table", {class: "grid"}, ...Object.entries({...it.source, ...man}).map(([k, v]) =>
        h("tr", {class: man[k] !== undefined ? "manual" : ""}, h("td", {}, k), h("td", {}, fmt(v, 6)), h("td", {class: "muted"}, man[k] !== undefined ? (it.source[k] !== undefined ? `source ${fmt(it.source[k], 6)}` : "manual") : "")))),
      rules.length ? h("div", {class: "muted"}, ...rules.map(r => h("div", {}, `${r.column}: ${RULE_LABEL[r.kind as RuleKind] ?? r.kind} by ${r.by}, ${r.at.slice(0, 16).replace("T", " ")}`))) : "",
      h("button", {onclick: () => setSelection(it.ids, null, this.id)}, "Select its curves"))
  }

  // ---------------------------------------------------------------- selection and keys

  private selectRows(keys: string[], op: "replace" | "add" | "toggle") {
    if (op === "replace") this.sel = new Set(keys)
    else for (const k of keys) op === "toggle" && this.sel.has(k) ? this.sel.delete(k) : this.sel.add(k)
    const ids = this.table!.items.filter(i => this.sel.has(i.key)).flatMap(i => i.ids)
    setSelection(ids, null, this.id)
    this.update()
  }

  private click(e: MouseEvent, it: DbItem, col: string) {
    this.cell = {key: it.key, col}
    if (e.shiftKey && this.anchor) {
      const a = this.rows.findIndex(r => r.key === this.anchor), b = this.rows.findIndex(r => r.key === it.key)
      this.selectRows(this.rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(r => r.key), e.ctrlKey || e.metaKey ? "add" : "replace")
    } else {
      this.anchor = it.key
      this.selectRows([it.key], e.ctrlKey || e.metaKey ? "toggle" : "replace")
    }
    this.grid.focus({preventScroll: true})
  }

  private key(e: KeyboardEvent) {
    if ((e.target as HTMLElement | null)?.tagName === "INPUT") return
    const w = this.win!
    const cols = this.columns(w).map(c => c.name)
    if (!this.cell) return
    let r = this.rows.findIndex(x => x.key === this.cell!.key), c = cols.indexOf(this.cell.col)
    const move = (dr: number, dc: number) => {
      r = Math.max(0, Math.min(this.rows.length - 1, r + dr)); c = Math.max(0, Math.min(cols.length - 1, c + dc))
      this.cell = {key: this.rows[r].key, col: cols[c]}
      if (e.shiftKey && dr) this.selectRows([this.rows[r].key], "add")
      else if (dr) { this.anchor = this.rows[r].key; this.selectRows([this.rows[r].key], "replace") }
      else this.update()
      e.preventDefault(); e.stopPropagation()
    }
    if (e.key === "ArrowDown") move(1, 0)
    else if (e.key === "ArrowUp") move(-1, 0)
    else if (e.key === "ArrowRight" || e.key === "Tab") move(0, 1)
    else if (e.key === "ArrowLeft") move(0, -1)
    else if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); this.edit(this.cell.key, this.cell.col) }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); e.stopPropagation(); this.clearCells() }
    else if (e.key.toLowerCase() === "d" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); this.fillDown() }
    else if (e.key.toLowerCase() === "c" && (e.ctrlKey || e.metaKey)) {
      e.stopPropagation()
      const td = this.grid.querySelector("td.active")
      navigator.clipboard?.writeText(td?.textContent ?? "").catch(() => {})
    }
  }

  private editable(col: string) {
    const w = this.win!
    return !IDENTITY[w.level].includes(col) && !this.table!.extracted.includes(col)
  }

  private colType(col: string) { return this.table!.manual.find(c => c.name === col)?.type }

  private set(values: Record<string, Record<string, any>>, extra: Record<string, any> = {}) {
    if (!Object.keys(values).length) return toast("Nothing to change")
    store.dispatch("db.set", {level: this.win!.level, values, ...extra})
  }

  private edit(key: string, col: string) {
    if (!this.editable(col)) return toast(`${col} ${IDENTITY[this.win!.level].includes(col) ? "names the item" : "is an extracted value"}: it cannot be edited`, "warning")
    const td = this.grid.querySelector<HTMLElement>(`tr[data-key="${CSS.escape(key)}"] td[data-col="${CSS.escape(col)}"]`)
    if (!td) return
    const cur = manualOf(this.win!.level, key, col) ?? this.table!.items.find(i => i.key === key)?.source[col] ?? ""
    const inp = h("input", {class: "db-edit", value: String(cur)})
    td.innerHTML = ""; td.append(inp); inp.focus(); inp.select()
    this.editing = true
    let done = false
    const commit = (save: boolean) => {
      if (done) return
      done = true
      this.editing = false
      if (save && inp.value !== String(cur)) this.set({[key]: {[col]: coerce(inp.value, this.colType(col))}})
      else this.update()
      this.grid.focus({preventScroll: true})
    }
    inp.addEventListener("keydown", e => {
      e.stopPropagation()
      if (e.key === "Enter") { commit(true); this.key(new KeyboardEvent("keydown", {key: "ArrowDown"})) }
      if (e.key === "Escape") commit(false)
      if (e.key === "Tab") { e.preventDefault(); commit(true) }
    })
    inp.addEventListener("blur", () => commit(true))
  }

  private clearCells() {
    if (!this.cell || !this.editable(this.cell.col)) return
    const keys = this.sel.size ? [...this.sel] : [this.cell.key]
    const values: Record<string, Record<string, any>> = {}
    for (const k of keys) if (manualOf(this.win!.level, k, this.cell.col) !== undefined) values[k] = {[this.cell.col]: null}
    if (!Object.keys(values).length) return toast("No manual value to clear: source values come back by clearing the manual one")
    this.set(values)
    toast(`Cleared ${Object.keys(values).length} manual value(s): the source values are used again`)
  }

  fillDown() {
    if (!this.cell || !this.editable(this.cell.col)) return toast("Click a cell of an editable column first", "warning")
    const w = this.win!, col = this.cell.col
    const start = this.rows.findIndex(r => r.key === this.cell!.key)
    const it = this.rows[start]
    const v = manualOf(w.level, it.key, col) ?? it.source[col]
    if (v === undefined) return toast("The active cell is empty", "warning")
    const targets = this.rows.slice(start + 1).filter(r => this.sel.has(r.key))
    if (!targets.length) return toast("Select the rows below to fill (Shift+click)", "warning")
    this.set(Object.fromEntries(targets.map(r => [r.key, {[col]: v}])))
    toast(`Filled ${targets.length} row(s) with ${fmt(v, 6)}`)
  }

  private paste(text: string) {
    if (!this.cell) return toast("Click the top-left cell first", "warning")
    const block = parseCsv(text.endsWith("\n") ? text : text + "\n")
    const w = this.win!, cols = this.columns(w).map(c => c.name)
    const r0 = this.rows.findIndex(r => r.key === this.cell!.key), c0 = cols.indexOf(this.cell.col)
    const values: Record<string, Record<string, any>> = {}
    let skipped = 0
    block.forEach((line, i) => line.forEach((cell, j) => {
      const row = this.rows[r0 + i], col = cols[c0 + j]
      if (!row || !col) return
      if (!this.editable(col)) { skipped++; return }
      ;(values[row.key] ??= {})[col] = coerce(cell, this.colType(col))
    }))
    this.set(values)
    toast(`Pasted ${Object.values(values).reduce((a, v) => a + Object.keys(v).length, 0)} value(s)${skipped ? `, ${skipped} in identity or extracted columns skipped` : ""}`)
  }

  // ---------------------------------------------------------------- dialogs and menus

  async addColumn() {
    const w = this.win!
    const r = await dialog<DbColumn>(`Add a column — ${LEVEL_LABEL[w.level]}`, close => {
      const name = h("input", {placeholder: "e.g. split, anneal_T, comment", "aria-label": "column name"})
      const type = h("select", {"aria-label": "type"}, ...["text", "number", "category", "date"].map(t => h("option", {value: t}, t)))
      const unit = h("input", {placeholder: "unit (optional)", "aria-label": "unit"})
      const ok = () => {
        const n = name.value.trim()
        if (!/^[A-Za-z_µ][\w.µ]*$/.test(n)) return toast("A column name is letters, digits, _ and . (it is used in expressions)", "warning")
        if (IDENTITY[w.level].includes(n) || this.table!.manual.some(c => c.name === n)) return toast(`${n} already exists`, "warning")
        close({name: n, type: type.value as DbColumn["type"], unit: unit.value.trim() || undefined, level: w.level})
      }
      name.addEventListener("keydown", e => { if (e.key === "Enter") ok() })
      return {body: h("div", {class: "form"}, h("label", {}, "Name", name), h("label", {}, "Type", type), h("label", {}, "Unit", unit),
        h("p", {class: "muted"}, "A column on this level applies to every curve of each item. Its values override a source attribute of the same name.")),
        foot: [h("button", {onclick: () => close(null)}, "Cancel"), h("button", {class: "primary", onclick: ok}, "Add")], focus: name}
    }, "", "database")
    if (r) store.dispatch("db.add_column", r)
  }

  async setValue(col?: string) {
    const w = this.win!
    if (!this.sel.size) return toast("Select rows first", "warning")
    const names = [...this.table!.source, ...this.table!.manual.map(c => c.name)]
    const r = await dialog<{col: string; v: any}>(`Set a value on ${this.sel.size} ${LEVEL_LABEL[w.level].toLowerCase()}(s)`, close => {
      const c = h("input", {list: "db-cols", value: col ?? this.cell?.col ?? "", "aria-label": "column"})
      const dl = h("datalist", {id: "db-cols"}, ...names.map(n => h("option", {value: n})))
      const v = h("input", {"aria-label": "value"})
      const ok = () => c.value.trim() && close({col: c.value.trim(), v: v.value})
      v.addEventListener("keydown", e => { if (e.key === "Enter") ok() })
      return {body: h("div", {class: "form"}, h("label", {}, "Column", c, dl), h("label", {}, "Value (empty clears the manual value)", v)),
        foot: [h("button", {onclick: () => close(null)}, "Cancel"), h("button", {class: "primary", onclick: ok}, "Set")], focus: v}
    }, "", "database")
    if (!r) return
    if (IDENTITY[w.level].includes(r.col)) return toast(`${r.col} names the item: it cannot be set`, "warning")
    const known = names.includes(r.col)
    this.set(Object.fromEntries([...this.sel].map(k => [k, {[r.col]: coerce(r.v, this.colType(r.col))}])),
      known ? {} : {columns: [{name: r.col, type: typeof coerce(r.v) === "number" ? "number" : "text", level: w.level}]})
  }

  private columnMenu(e: MouseEvent, col: string, group: string) {
    const w = this.win!
    contextMenu(e.clientX, e.clientY, [
      {label: "Set value on selected rows…", run: () => this.setValue(col), disabled: group === "id" || group === "extracted"},
      {label: "Assign with a rule…", run: () => this.rules(col), disabled: group === "id" || group === "extracted"},
      {label: "Clear manual values in this column", disabled: group === "id" || group === "extracted", run: () => {
        const values: Record<string, Record<string, any>> = {}
        for (const [k, item] of Object.entries(store.doc.db.values[w.level] ?? {})) if (item[col] !== undefined) values[k] = {[col]: null}
        this.set(values)
      }},
      "-",
      {label: "Remove column", disabled: group !== "manual", run: () => store.dispatch("db.remove_column", {name: col, level: w.level})},
    ])
  }

  private rowMenu(e: MouseEvent) {
    contextMenu(e.clientX, e.clientY, [
      {label: `Set value on ${this.sel.size} row(s)…`, run: () => this.setValue()},
      {label: "Fill down", key: "Ctrl+D", run: () => this.fillDown()},
      {label: "Clear manual values", key: "Del", run: () => this.clearCells()},
      "-",
      {label: "Select their curves", run: () => this.selectRows([...this.sel], "replace")},
    ])
  }

  async importFile() {
    const inp = h("input", {type: "file", accept: ".csv,.tsv,.txt"}) as HTMLInputElement
    inp.onchange = async () => {
      const f = inp.files?.[0]
      if (f) await this.importText(await f.text(), f.name)
    }
    inp.click()
  }

  async importText(text: string, name = "pasted") {
    const w = this.win!
    const r = importCsv(w.level, text, this.table!)
    if (r.error) return toast(`Import ${name}: ${r.error}`, "error")
    if (!r.changed) return toast(`Import ${name}: nothing changes${r.unmatched ? ` (${r.unmatched} row(s) match no loaded item)` : ""}`, "warning")
    store.dispatch("db.set", {level: w.level, values: r.values, columns: r.columns, rule: {id: newId("rule"), level: w.level, column: "*", kind: "import", spec: {file: name}}})
    toast(`Imported ${r.changed} value(s) from ${name}${r.columns.length ? `, new columns ${r.columns.map(c => c.name).join(", ")}` : ""}${r.unmatched ? `; ${r.unmatched} row(s) matched no loaded item` : ""}`, r.unmatched ? "warning" : "info", 7000)
  }

  async rules(col?: string) {
    const w = this.win!, t = this.table!
    await ensureArrays(t.items.map(i => i.ids[0]))
    const kinds = Object.keys(RULE_LABEL) as RuleKind[]
    await dialog(`Assign values with a rule — ${LEVEL_LABEL[w.level]}`, close => {
      const target = h("input", {list: "db-rule-cols", value: col ?? "", placeholder: "column to fill", "aria-label": "column"})
      const dl = h("datalist", {id: "db-rule-cols"}, ...[...t.source, ...t.manual.map(c => c.name)].map(n => h("option", {value: n})))
      const kind = h("select", {"aria-label": "rule kind"}, ...kinds.map(k => h("option", {value: k, selected: k === (w.level === "die" ? "position" : "expression")}, RULE_LABEL[k])))
      const onlySel = h("input", {type: "checkbox", checked: false})
      const specBox = h("div", {class: "form"})
      const preview = h("div", {class: "db-preview"})
      const spec: Record<string, any> = {}
      const inp = (k: string, label: string, ph = "", def = "") => {
        spec[k] = def
        const e = h("input", {placeholder: ph, value: def, "aria-label": k, oninput: () => { spec[k] = e.value; run() }})
        return h("label", {}, label, e)
      }
      const area = (k: string, label: string, ph = "") => {
        spec[k] = ""
        const e = h("textarea", {placeholder: ph, rows: 5, "aria-label": k, oninput: () => { spec[k] = e.value; run() }})
        return h("label", {}, label, e)
      }
      const choice = (k: string, label: string, opts: [string, string][]) => {
        spec[k] = opts[0][0]
        const e = h("select", {"aria-label": k, onchange: () => { spec[k] = e.value; run() }}, ...opts.map(([v, l]) => h("option", {value: v}, l)))
        return h("label", {}, label, e)
      }
      const lastId = IDENTITY[w.level].at(-1)!
      const build = () => {
        for (const k of Object.keys(spec)) delete spec[k]
        specBox.innerHTML = ""
        const k = kind.value as RuleKind
        if (k === "expression") specBox.append(inp("expr", "Expression (the expression language; attributes by name)", "e.g. W/L, Vt_cc*1000, if(L<0.1, \"short\", \"long\")"))
        if (k === "pattern") specBox.append(inp("field", "Field", lastId, lastId), inp("regex", "Regular expression, with groups", "e.g. _W([\\d.]+)_L([\\d.]+)"), inp("template", "Value ($1, $2… are the groups)", "$1", "$1"))
        if (k === "lookup") specBox.append(inp("field", "Match on", lastId, lastId), area("table", "Table: one 'key, value' per line (tab, comma, ; or =)", "K2801, split A\nK2802, split B"))
        if (k === "position") specBox.append(choice("what", "Value", [["edge", "edge / center"], ["ring", "ring number"], ["radius", "radius (dies)"], ["quadrant", "quadrant"]]), inp("edge", "Edge from radius (dies)", "3", "3"))
        if (k === "numbering") specBox.append(inp("order", "Order by", lastId, lastId), inp("by", "Restart for each (optional)", "e.g. wafer"), inp("start", "Start", "1", "1"), inp("step", "Step", "1", "1"), inp("prefix", "Prefix (optional)", "e.g. S"))
        run()
      }
      let result = new Map<string, any>()
      const run = () => {
        const r = ruleValues(kind.value as RuleKind, spec, t)
        const c = target.value.trim()
        result = r.values
        if (onlySel.checked) for (const k of [...result.keys()]) if (!this.sel.has(k)) result.delete(k)
        preview.innerHTML = ""
        let changed = 0
        const tb = h("table", {class: "grid"}, h("tr", {}, h("th", {}, LEVEL_LABEL[w.level]), h("th", {}, "now"), h("th", {}, "new")))
        let shown = 0
        for (const it of t.items) {
          if (!result.has(it.key)) continue
          const now = manualOf(w.level, it.key, c) ?? it.source[c]
          const nv = result.get(it.key)
          const diff = String(now ?? "") !== String(nv)
          if (diff) changed++
          if (shown++ < 200) tb.append(h("tr", {class: diff ? "changed" : ""}, h("td", {}, it.key), h("td", {}, fmt(now ?? "", 6)), h("td", {}, fmt(nv, 6))))
        }
        preview.append(h("div", {class: r.error ? "warn-text" : "muted", "data-status": "rule"}, r.error ? r.error : `${result.size} of ${t.items.length} items get a value · ${changed} change`), tb)
        applyBtn.disabled = !c || !changed
      }
      target.addEventListener("input", run)
      onlySel.addEventListener("change", run)
      kind.addEventListener("change", build)
      const applyBtn = h("button", {class: "primary", "data-action": "apply-rule", onclick: () => {
        const c = target.value.trim()
        if (IDENTITY[w.level].includes(c)) return toast(`${c} names the item: it cannot be set`, "warning")
        const known = [...t.source, ...t.manual.map(x => x.name)].includes(c)
        const vals = Object.fromEntries([...result].map(([k, v]) => [k, {[c]: v}]))
        const type = [...result.values()].every(v => typeof v === "number") ? "number" : "text"
        store.dispatch("db.set", {level: w.level, values: vals, columns: known ? [] : [{name: c, type, level: w.level}],
          rule: {id: newId("rule"), level: w.level, column: c, kind: kind.value, spec: {...spec}}})
        toast(`Rule applied: ${result.size} value(s) in ${c} — Ctrl+Z to undo`)
        close(true)
      }}, "Apply") as HTMLButtonElement
      build()
      return {body: h("div", {class: "db-rules"}, h("div", {class: "form"}, h("label", {}, "Column", target, dl), h("label", {}, "Rule", kind),
        h("label", {class: "check"}, onlySel, " selected rows only")), specBox, preview),
        foot: [h("button", {onclick: () => close(null)}, "Cancel"), applyBtn], focus: target}
    }, "wide", "database")
  }
}

/** Right-click "Set attribute…" on curves: a value on the items (at a level) of the selected curves. */
export async function setAttributeOnSelection() {
  const ids = [...selection.curves]
  if (!ids.length) return toast("Nothing selected", "warning")
  const r = await dialog<{level: DbLevel; col: string; v: string}>(`Set an attribute on ${ids.length} curve(s)`, close => {
    const level = h("select", {"aria-label": "level"}, ...DB_LEVELS.map(l => h("option", {value: l, selected: l === "device"}, LEVEL_LABEL[l])))
    const c = h("input", {"aria-label": "attribute", placeholder: "e.g. split"})
    const v = h("input", {"aria-label": "value"})
    const ok = () => c.value.trim() && close({level: level.value as DbLevel, col: c.value.trim(), v: v.value})
    v.addEventListener("keydown", e => { if (e.key === "Enter") ok() })
    return {body: h("div", {class: "form"}, h("label", {}, "On each", level), h("label", {}, "Attribute", c), h("label", {}, "Value (empty clears)", v),
      h("p", {class: "muted"}, "The value goes to the database, on each item of that level that holds a selected curve: other curves of the same item get it too.")),
      foot: [h("button", {onclick: () => close(null)}, "Cancel"), h("button", {class: "primary", onclick: ok}, "Set")], focus: c}
  }, "", "database")
  if (!r) return
  if (IDENTITY[r.level].includes(r.col)) return toast(`${r.col} names the item: it cannot be set`, "warning")
  const keys = new Set(ids.map(id => data.metas.get(id)).filter(Boolean).map(m => itemKey(m!.attrs, r.level)))
  const value = coerce(r.v)
  const exists = store.doc.db.columns.some(c => c.level === r.level && c.name === r.col) || ids.some(id => data.metas.get(id)?.attrs[r.col] !== undefined)
  store.dispatch("db.set", {level: r.level, values: Object.fromEntries([...keys].map(k => [k, {[r.col]: value}])),
    columns: exists ? [] : [{name: r.col, type: typeof value === "number" ? "number" : "text", level: r.level}]})
  toast(`${r.col} set on ${keys.size} ${LEVEL_LABEL[r.level].toLowerCase()}(s) — Ctrl+Z to undo`)
}

