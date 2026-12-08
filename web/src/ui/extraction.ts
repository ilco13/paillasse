// Extraction window (REQ-EXT-030..034): a table with one row per curve (failed rows red with the
// reason), the curve with the extraction point and construction lines, and a box plot and/or
// cumulative distribution of the values. All linked, in every direction.

import {Plot, type Scene, type Glyph} from "../graphs/adapter.ts"
import {buildBox, buildCdf, quantiles, sceneKey, type PickList} from "../graphs/build.ts"
import {attr, attrOverrides, bump, curveArrays, curveLabel, data, ensureArrays, filterIds, fmt, selection, setSelection, visibleIds} from "../data.ts"
import {store, newId, type ExtractionWin, type GraphWin} from "../store.ts"
import {api} from "../api.ts"
import {app, emit, type WinView} from "./app.ts"
import {h, toast} from "./dom.ts"
import {field} from "./fields.ts"
import {selectionMenu} from "./selection.ts"

export let RECIPES: Record<string, any> = {}
export async function loadRecipes() { RECIPES = await api("recipes") }

/** The "how" column: measured, interpolated, or extrapolated with how far outside the data. */
function how(r: Row): string {
  const m0 = r.method ?? {}
  if (m0.op === "event" && m0.status) {
    const st = {initial: "initial failure (broken at the first point)", censored: "censored at the end of the record",
      jump: "jump", drop: "drop (fuse)", "jump then drop": `jump, then fuse at ${fmt(m0.fuse_x)}`}[m0.status as string] ?? m0.status
    return m0.criterion ? `${st} · ${(m0.criteria_fired ?? [m0.criterion]).join(", ")}` : st
  }
  if (r.kind !== "extrapolated") return r.kind
  const m = r.method ?? {}
  return `extrapolated ${fmt(m.distance, 3)} beyond the data${m.distance_rel != null ? ` (${Math.round(m.distance_rel * 100)} % of the range)` : ""}, ${m.from}`
}

interface Row { id: string; value: number | null; reason: string | null; kind: string; method: any; construction: any[]; excluded?: boolean }

/** A recipe's parameters: its defaults, then the window's changes. */
export function paramsOf(w: ExtractionWin): Record<string, any> {
  return {...(RECIPES[w.recipe]?.params ?? {}), ...(w.params ?? {})}
}

/** What a recipe runs on; Interp and Event take the measurement and sub-curve as parameters
 * (the same rule as extract.needs_of on the server). */
export function needsOf(w: ExtractionWin): {meas: string; secondary?: string | null} {
  const r = RECIPES[w.recipe]
  if (!r) return {meas: ""}
  if (!("meas" in (r.params ?? {}))) return r.needs
  const p = paramsOf(w)
  return {meas: String(p.meas || r.needs.meas), secondary: p.secondary === "lin" || p.secondary === "sat" ? p.secondary : null}
}

/** The name an extraction's values take as a curve attribute: the recipe's name, or for the
 * configurable recipes the window's `name` parameter, else one made from the settings, so that
 * two windows with different targets keep separate columns. */
export function columnOf(w: ExtractionWin): string {
  const r = RECIPES[w.recipe]
  const p = paramsOf(w)
  if (p.name && /^[A-Za-z][A-Za-z0-9_]*$/.test(String(p.name))) return String(p.name)
  const num = (v: any) => String(Number(v)).replace("e-", "em").replace("e+", "e").replace("-", "m").replace(".", "p")
  if (r?.op === "interp") return `${p.mode === "x_at" ? "x_at" : "y_at"}_${num(p.target)}`
  if (r?.op === "event") return p.output === "y" ? "Event_y" : "Event"
  return w.recipe
}

/** Curves a recipe runs on: matching measurement, and the sub-curve it names (lin = lowest
 * secondary value per device and file, sat = highest). */
export function recipeCurves(w: ExtractionWin): string[] {
  const r = RECIPES[w.recipe]
  if (!r) return []
  const need = needsOf(w)
  let ids = filterIds(visibleIds().filter(id => !store.doc.hidden[id]), w.selection)
  ids = ids.filter(id => attr(id, "meas") === need.meas)
  const sec = need.secondary
  if (!sec) return ids
  const byDev = new Map<string, {id: string; v: number}[]>()
  for (const id of ids) {
    const a = data.metas.get(id)!.attrs
    const k = [a.lot, a.wafer, a.die, a.device, a.release, a.source_file].join("|")
    const v = Number(a[a.secondary ?? ""] ?? 0)
    byDev.set(k, [...(byDev.get(k) ?? []), {id, v}])
  }
  const out: string[] = []
  for (const l of byDev.values()) {
    l.sort((a, b) => a.v - b.v)
    out.push((sec === "lin" ? l[0] : l[l.length - 1]).id)
  }
  return out
}

export class ExtractionView implements WinView {
  id: string
  element: HTMLElement
  bar: HTMLElement
  tableBox: HTMLElement
  curvePlot: Plot
  boxPlot: Plot
  cdfPlot: Plot
  boxCell: HTMLElement
  cdfCell: HTMLElement
  rows: Row[] = []
  sig = ""
  status = ""
  pending = false
  ids: string[] = []
  column = ""
  unit = ""

  constructor(win: ExtractionWin) {
    this.id = win.id
    this.bar = h("div", {class: "graph-head"})
    this.tableBox = h("div", {style: {gridRow: "1 / 3"}})
    const curveCell = h("div", {}, h("div", {class: "plot"}))
    this.boxCell = h("div", {}, h("div", {class: "plot"}))
    this.cdfCell = h("div", {}, h("div", {class: "plot"}))
    const right = h("div", {style: {display: "grid", gridTemplateColumns: "1fr 1fr", padding: "0", border: "none"}}, this.boxCell, this.cdfCell)
    const split = h("div", {class: "split"}, this.tableBox, curveCell, right)
    this.element = h("div", {class: "pane graph", "data-window": win.id}, this.bar, h("div", {style: {flex: "1", minHeight: "0"}}, split))
    const onMove = (x: number | null, y: number | null, y2: number | null) => { app.cursor = {x, y, y2}; emit("cursor") }
    this.curvePlot = new Plot(curveCell.firstChild as HTMLElement, {onSelect: (_g, idx) => this.pickCurvePoint(idx), onMove}, {dark: app.dark})
    const onSel = (kind: "box" | "cdf") => (glyph: string, idx: number[], op: any) => this.pickDist(kind, glyph, idx, op)
    this.boxPlot = new Plot(this.boxCell.firstChild as HTMLElement, {onSelect: onSel("box"), onMove}, {dark: app.dark})
    this.cdfPlot = new Plot(this.cdfCell.firstChild as HTMLElement, {onSelect: onSel("cdf"), onMove}, {dark: app.dark})
    this.element.addEventListener("pointerdown", () => { if (app.activeWin !== this.id) { app.activeWin = this.id; emit("active") } }, true)
    this.element.addEventListener("contextmenu", e => { e.preventDefault(); selectionMenu(e.clientX, e.clientY, this.ids) })
  }

  get win() { return store.doc.windows[this.id] as ExtractionWin | undefined }

  update() {
    if (this.pending) return
    this.pending = true
    requestAnimationFrame(() => { this.pending = false; this.render() })
  }

  private async compute(w: ExtractionWin) {
    const ids = recipeCurves(w)
    this.ids = ids
    const doc = store.doc
    const active = ids.filter(id => !doc.excluded[id])
    const ex: Record<string, number[]> = {}
    for (const id of active) if (doc.excludedPoints[id]) ex[id] = doc.excludedPoints[id]
    const sig = JSON.stringify([w.recipe, w.params, active, ex, ids.length, attrOverrides(active)])
    if (sig === this.sig) return
    this.sig = sig
    this.status = "computing…"
    this.renderBar(w)
    try {
      const r = await api(`ws/${data.session}/extract`, {recipe: w.recipe, ids: active, excluded_points: ex, params: w.params, attrs: attrOverrides(active)}, {job: `extract ${w.recipe}`})
      if (this.sig !== sig) return
      const byId = new Map<string, Row>(r.rows.map((x: Row) => [x.id, x]))
      this.rows = ids.map(id => byId.get(id) ?? {id, value: null, reason: "excluded", kind: "excluded", method: {}, construction: [], excluded: true})
      const col = columnOf(w)
      if (this.column && this.column !== col) for (const rec of data.extracted.values()) delete rec[this.column]
      this.column = col
      for (const id of ids) {
        const rec = data.extracted.get(id) ?? {}
        const row = byId.get(id)
        if (row && row.value !== null) rec[col] = row.value
        else delete rec[col]
        data.extracted.set(id, rec)
      }
      data.extractedUnits[col] = r.unit
      this.unit = r.unit
      const failed = this.rows.filter(x => x.value === null && !x.excluded).length
      this.status = `${r.stats.N ?? 0} values${failed ? `, ${failed} failed` : ""}`
      bump("extracted")
    } catch (e) {
      this.status = `error: ${(e as Error).message}`
      toast(`Extraction failed: ${(e as Error).message}`, "error")
    }
  }

  private async render() {
    const w = this.win
    if (!w) return
    if (!Object.keys(RECIPES).length) await loadRecipes()
    await ensureArrays(recipeCurves(w))
    await this.compute(w)
    this.renderBar(w)
    this.renderTable(w)
    await this.renderCurve(w)
    await this.renderDist(w)
  }

  private renderBar(w: ExtractionWin) {
    this.bar.innerHTML = ""
    const sel = h("select", {"aria-label": "recipe", onchange: (e: Event) => store.dispatch("window.set", {id: w.id, patch: {recipe: (e.target as HTMLSelectElement).value, title: `Extraction ${(e.target as HTMLSelectElement).value}`}})},
      ...Object.entries(RECIPES).map(([k, r]) => h("option", {value: k, selected: k === w.recipe}, `${k} — ${r.label}${r.folder && r.folder !== "builtin" ? ` (${r.folder === "user" ? "mine" : r.folder})` : ""}`)),
      ...(RECIPES[w.recipe] ? [] : [h("option", {value: w.recipe, selected: true}, `${w.recipe} — not available to you (another user's recipe, or deleted)`)])) as HTMLSelectElement
    const box = h("input", {type: "checkbox", checked: w.show.box, onchange: (e: Event) => store.dispatch("window.set", {id: w.id, patch: {show: {...w.show, box: (e.target as HTMLInputElement).checked}}})})
    const cdf = h("input", {type: "checkbox", checked: w.show.cdf, onchange: (e: Event) => store.dispatch("window.set", {id: w.id, patch: {show: {...w.show, cdf: (e.target as HTMLInputElement).checked}}})})
    this.bar.append(h("b", {}, "Recipe"), sel, h("label", {}, box, " box plot"), h("label", {}, cdf, " distribution"),
      h("span", {class: "muted"}, this.status), h("span", {class: "muted"}, `· group by: ${w.groupBy || "—"} (Settings)`))
    this.boxCell.style.display = w.show.box ? "" : "none"
    this.cdfCell.style.display = w.show.cdf ? "" : "none"
    ;(this.boxCell.parentElement as HTMLElement).style.gridTemplateColumns = w.show.box && w.show.cdf ? "1fr 1fr" : "1fr"
  }

  private renderTable(w: ExtractionWin) {
    const unit = this.unit || RECIPES[w.recipe]?.unit || ""
    const t = h("table", {class: "grid", role: "grid"})
    t.append(h("tr", {}, ...["lot", "wafer", "die", "device", "release", `${columnOf(w)} (${unit})`, "how", "reason"].map(c => h("th", {}, c))))
    const sel = selection.curves
    for (const r of this.rows) {
      const a = data.metas.get(r.id)?.attrs ?? {}
      const tr = h("tr", {class: `${sel.has(r.id) ? "sel" : ""} ${r.excluded ? "excl" : r.value === null ? "failed" : ""}`, "data-id": r.id, tabindex: -1,
        onclick: (e: MouseEvent) => setSelection([r.id], null, this.id, e.shiftKey ? "add" : e.ctrlKey || e.metaKey ? "toggle" : "replace")},
        h("td", {}, a.lot), h("td", {}, a.wafer), h("td", {}, a.die), h("td", {}, a.device), h("td", {}, a.release),
        h("td", {class: "num"}, r.value === null ? "—" : fmt(r.value, 5)), h("td", {}, how(r)), h("td", {}, r.reason ?? ""))
      t.append(tr)
    }
    const scroll = this.tableBox.scrollTop
    this.tableBox.innerHTML = ""
    this.tableBox.append(t)
    this.tableBox.scrollTop = scroll
    if (selection.source !== this.id && sel.size === 1) {
      const row = t.querySelector<HTMLElement>(`tr[data-id="${[...sel][0]}"]`)
      row?.scrollIntoView({block: "nearest"})
    }
  }

  private async renderCurve(w: ExtractionWin) {
    const id = [...selection.curves].find(i => this.rows.some(r => r.id === i)) ?? this.rows.find(r => r.value !== null)?.id
    const row = this.rows.find(r => r.id === id)
    const glyphs: Glyph[] = []
    const op = RECIPES[w.recipe]?.op
    const p = paramsOf(w)
    const ylog = op === "interp" ? (row?.method?.ymode ?? p.ymode) === "log" || (p.ymode === "auto" && !row?.method?.ymode)
      : !["vt_max_gm", "cmax", "resistance"].includes(op)
    if (id && data.arrays.has(id)) {
      const m = data.metas.get(id)!
      const ca = curveArrays(id, store.doc, true)!
      const x = Array.from(ca.arrays[m.x]), y = Array.from(ca.arrays[m.y]).map(Math.abs)
      const ex = new Set(store.doc.excludedPoints[id] ?? [])
      const keep = x.map((_, i) => i).filter(i => !ex.has(i) && (!ylog || y[i] > 0))
      glyphs.push({id: "c", type: "line", data: {x: keep.map(i => x[i]), y: keep.map(i => y[i])}, props: {line_color: "#0072B2", line_width: 1.6}})
      glyphs.push({id: "p", type: "scatter", data: {x: x.map((v, i) => v), y: y.map(v => ylog && v <= 0 ? NaN : v), color: x.map((_, i) => ex.has(i) ? "#bbb" : "#0072B2")},
        props: {size: 5, fill_color: "@color", line_color: "@color"}, selectable: true, hover: [["x", "@x"], ["y", "@y{0.000g}"]]})
      const cx: number[] = [], cy: number[] = [], cl: string[] = []
      const lines: {xs: number[][]; ys: number[][]} = {xs: [], ys: []}
      const vlines: number[] = []
      for (const c of row?.construction ?? []) {
        if (c.type === "point") { cx.push(c.x); cy.push(c.y); cl.push(c.label ?? "") }
        if (c.type === "tangent" || c.type === "segment") { lines.xs.push(c.x); lines.ys.push(c.y) }
        if (c.type === "hline") { lines.xs.push([Math.min(...x, ...cx), Math.max(...x, ...cx)]); lines.ys.push([c.y, c.y]) }
        if (c.type === "vline") vlines.push(c.x)
      }
      if (row?.value !== null && row?.value !== undefined && (op === "vt_max_gm" || op === "vt_cc" || op === "breakdown")) {
        vlines.push(row.value)
      }
      const pos = y.filter(v => v > 0)
      for (const vx of vlines) { lines.xs.push([vx, vx]); lines.ys.push(ylog ? [Math.max(Math.min(...pos), 1e-15), Math.max(...y)] : [Math.min(0, ...y), Math.max(...y)]) }
      glyphs.push({id: "cons", type: "multi_line", data: lines, props: {line_color: "#D55E00", line_dash: [5, 3], line_width: 1.5}})
      glyphs.push({id: "cp", type: "scatter", data: {x: cx, y: cy, label: cl}, props: {size: 10, marker: "diamond", fill_color: "#D55E00", line_color: "#D55E00"}, hover: [["", "@label"]]})
    }
    const m = id ? data.metas.get(id) : undefined
    const scene: Scene = {key: "", glyphs, x: {label: m ? `${m.x} (${m.units[m.x] ?? ""})` : "x"}, y: {label: m ? `${op === "resistance" ? m.y : `|${m.y}|`} (${m.units[m.y] ?? ""})` : "y", log: ylog},
      title: id ? curveLabel(id) : ""}
    scene.key = sceneKey(scene, app.dark, "excurve" + w.recipe)
    await this.curvePlot.render(scene, {dark: app.dark})
  }

  private distWin(w: ExtractionWin, type: "box" | "cdf"): GraphWin {
    const ids = this.rows.map(r => r.id)
    const g: GraphWin = {id: w.id + type, kind: "graph", type, title: "", layers: [], x: "", y: columnOf(w), y2: "", filter: "", secondary: "",
      groupBy: w.groupBy, colourBy: "", lineBy: "", markerBy: "", panelsBy: "", xlog: false, ylog: false, y2log: false,
      excludedStyle: "grey", prob: "normal", stat: "median", legend: "bottom_right", marks: []}
    ;(g as any).__ids = ids
    return g
  }

  boxPick = new Map<string, PickList>()
  cdfPick = new Map<string, PickList>()

  private async renderDist(w: ExtractionWin) {
    if (w.show.box) {
      const b = buildBox(this.distWin(w, "box"), app.dark)
      this.boxPick = b.pick
      await this.boxPlot.render(b.scenes[0].scene, {dark: app.dark})
    }
    if (w.show.cdf) {
      const b = buildCdf(this.distWin(w, "cdf"), app.dark)
      this.cdfPick = b.pick
      await this.cdfPlot.render(b.scenes[0].scene, {dark: app.dark})
    }
  }

  private pickDist(kind: "box" | "cdf", glyph: string, idx: number[], op: any) {
    const pk = (kind === "box" ? this.boxPick : this.cdfPick).get(`0|${glyph}`)
    if (!pk) return
    const ids = new Set<string>()
    for (const i of idx) for (const c of (pk.at(i)?.curve ?? "").split(",")) if (c) ids.add(c)
    setSelection(ids, null, this.id + kind, op)
  }

  private pickCurvePoint(idx: number[]) {
    const id = [...selection.curves][0] ?? this.rows.find(r => r.value !== null)?.id
    if (!id || !idx.length || selection.mode !== "point") return
    setSelection([id], new Map([[id, new Set(idx)]]), this.id + "curve")
  }

  pictureParts() { return [this.curvePlot, this.boxPlot, this.cdfPlot].map(plot => ({plot})) }

  async png() {
    const out: {title: string; blob: Blob}[] = []
    const w = this.win
    for (const [p, t] of [[this.boxPlot, "box plot"], [this.cdfPlot, "distribution"], [this.curvePlot, "curve"]] as [Plot, string][]) {
      const b = await p.png()
      if (b) out.push({title: `${w ? columnOf(w) : ""} — ${t}`, blob: b})
    }
    return out
  }

  /** Report table: statistics per lot and group, not every row (the rows stay in the workspace). */
  tableRows() {
    const w = this.win!
    const groups = new Map<string, {vals: number[]; failed: number}>()
    for (const r of this.rows) {
      if (store.doc.excluded[r.id]) continue
      const k = `${attr(r.id, "lot")} · ${w.groupBy ? `${w.groupBy} ${attr(r.id, w.groupBy)}` : "all"}`
      const g = groups.get(k) ?? {vals: [], failed: 0}
      if (typeof r.value === "number" && Number.isFinite(r.value)) g.vals.push(r.value); else g.failed++
      groups.set(k, g)
    }
    const rows = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, {numeric: true})).map(([k, g]) => {
      const q = quantiles(g.vals)
      return [k, q.N, q.mean, q.median, q.sigma, q.min, q.max, g.failed]
    })
    return {title: `Extraction ${columnOf(w)} (${this.unit}) — statistics`, columns: ["group", "N", "mean", "median", "σ", "min", "max", "failed"], rows}
  }

  allRows() {
    const w = this.win!
    return {title: `Extraction ${columnOf(w)} (${this.unit})`, columns: ["lot", "wafer", "die", "device", "release", "value", "how", "reason"],
      rows: this.rows.map(r => { const a = data.metas.get(r.id)?.attrs ?? {}; return [a.lot, a.wafer, a.die, a.device, a.release, r.value, how(r), r.reason ?? ""] })}
  }

  dispose() { this.curvePlot.dispose(); this.boxPlot.dispose(); this.cdfPlot.dispose() }
}

export function newExtractionWin(recipe: string, sel: string): ExtractionWin {
  return {id: newId("E"), kind: "extraction", title: `Extraction ${recipe}`, recipe, selection: sel, groupBy: "wafer",
    show: {box: true, cdf: false}, params: {}}
}
