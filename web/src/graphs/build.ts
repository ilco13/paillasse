// Graph builders: from a graph window's settings (text fields are the source of truth) and the
// loaded data, build Scenes for the BokehJS adapter. XY, box plot, cumulative distribution and
// wafer map share one Group by rule: (unit fields), group fields show statistics.

import {parseGroupBy, safeFilter, type GroupBy} from "../lang/filter.ts"
import {label as exprLabel, LangError} from "../lang/expr.ts"
import {store, type GraphWin, type Doc} from "../store.ts"
import {
  attr, catColour, CATEGORICAL, curveArrays, curveLabel, DASHES, data, evalOn, filterIds, fmt, lerpColour, MARKERS, scalarOf, selection,
  styleMap, unitFor, visibleIds, VIRIDIS, type StyleMap,
} from "../data.ts"
import type {Glyph, Scene} from "./adapter.ts"
import {aggregate} from "../lang/interp.ts"
import {decimate, extent} from "./decimate.ts"
import {prefs} from "../prefs.ts"

export {aggregate}

/** A drawn point and, when display decimation merged others into it, the points it stands for. */
export interface PickPoint { curve: string; point: number; more?: {curve: string; point: number}[] }

/** Index -> curve/point of a glyph's points: an array, or built on demand (PickTable). */
export interface PickList { readonly length: number; at(i: number): PickPoint | undefined }

/** One graph unit (a curve, or the points of curves merged by Unit fields), in typed arrays:
 * per point its x, y, y2, the curve (index into ids) and the point's index in that curve. */
interface Unit { key: string; ids: string[]; x: Float64Array; y: Float64Array; y2: Float64Array; pc: Int32Array; pp: Int32Array; excluded: boolean }

/** The drawn points of a scatter: built as typed arrays, a PickPoint made only when asked. */
class PickTable implements PickList {
  units: Unit[] = []
  private unit: Int32Array; private i: Int32Array; private next: Int32Array; private n = 0
  constructor(size: number) { this.unit = new Int32Array(size); this.i = new Int32Array(size); this.next = new Int32Array(size) }
  get length() { return this.n }
  /** per drawn point: its unit, its index there and the index of the next drawn point (decimation) */
  add(ui: number, i: number, next: number) { this.unit[this.n] = ui; this.i[this.n] = i; this.next[this.n++] = next }
  private pt(u: Unit, i: number): PickPoint { return {curve: u.ids[u.pc[i]], point: u.pp[i]} }
  at(j: number): PickPoint | undefined {
    if (j < 0 || j >= this.n) return undefined
    const u = this.units[this.unit[j]], i = this.i[j], nx = this.next[j]
    const p = this.pt(u, i)
    if (nx > i + 1) { p.more = []; for (let k = i + 1; k < nx; k++) p.more.push(this.pt(u, k)) }
    return p
  }
}

/** A curve's points on the graph's axes (finite, positive on log axes), with their indices. */
interface Seg { x: Float64Array; y: Float64Array; y2: Float64Array; pp: Int32Array }
const segCache = new Map<string, {sig: string; seg: Seg | null; dropped: number; errors: Record<string, string>}>()  // by curve and axes

// evaluated axes, per curve and expression, while the data and the document's relevant parts are unchanged
const axisCache = new Map<string, {sig: string; v: any; error?: string}>()
const docSigs = new WeakMap<object, string>()
function evalSig(doc: Doc): string {
  let s = docSigs.get(doc)
  if (s === undefined) {
    s = JSON.stringify([doc.excluded, doc.excludedPoints, doc.tags, doc.saved, doc.db])
    docSigs.set(doc, s)
  }
  return `${data.version}|${s.length}|${hashStr(s)}`
}
function hashStr(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}
function evalAxis(id: string, src: string, arrays: Record<string, Float64Array>, doc: Doc, sig: string) {
  const k = `${id}\u0000${src}`
  const c = axisCache.get(k)
  if (c && c.sig === sig) return c
  const r = evalOn(id, src, arrays, doc)
  if (axisCache.size > 50000) axisCache.clear()
  const e = {sig, v: r.v, error: r.error}
  axisCache.set(k, e)
  return e
}

/** How the window is drawn: plot sizes and current views (zoom) per panel, for display decimation. */
export interface BuildOpts {
  px?: {w: number; h: number}[]
  views?: ({x?: [number, number]; y?: [number, number]; y2?: [number, number]} | undefined)[]
  /** every point, no decimation (pictures for export) */
  full?: boolean
}

export interface Built {
  scenes: {title: string; scene: Scene}[]
  pick: Map<string, PickList> // glyph id -> index -> curve/point
  ids: string[] // curves shown
  warnings: string[]
  errors: Record<string, string> // field -> error
  /** points drawn and points in the data, when display decimation dropped some */
  drawn?: {shown: number; total: number}
  stats?: {group: string; N: number; mean: number; median: number; sigma: number; min: number; max: number; q1: number; q3: number}[]
}

export function graphIds(w: GraphWin, doc: Doc = store.doc): string[] {
  const fixed = (w as any).__ids as string[] | undefined
  if (fixed) return w.excludedStyle === "hide" ? fixed.filter(id => !doc.excluded[id]) : fixed
  const base = visibleIds(doc).filter(id => !doc.hidden[id])
  const seen = new Set<string>()
  const out: string[] = []
  const layers = w.layers.filter(l => l.visible)
  for (const l of layers.length ? layers : [{selection: "", visible: true}]) {
    for (const id of filterIds(base, l.selection, doc)) if (!seen.has(id)) { seen.add(id); out.push(id) }
  }
  let ids = filterIds(out, w.filter, doc)
  ids = filterIds(ids, w.secondary.includes("=") || w.secondary.includes(" in ") ? w.secondary : "", doc)
  if (w.excludedStyle === "hide") ids = ids.filter(id => !doc.excluded[id])
  return ids
}

function checkFields(w: GraphWin, errors: Record<string, string>) {
  for (const k of ["filter", "secondary"] as const) {
    const {error} = safeFilter(w[k].includes("=") || w[k].includes(" in ") || k === "filter" ? w[k] : "")
    if (error) errors[k] = `${error.message} (at ${error.at + 1})`
  }
  let g: GroupBy = {unit: [], groups: [], show: []}
  try { g = parseGroupBy(w.groupBy) } catch (e) { errors.groupBy = (e as LangError).message }
  return g
}

function keyOf(id: string, fields: string[], doc: Doc) {
  return fields.map(f => String(attr(id, f, doc) ?? scalarOf(id, f, doc).v ?? "—")).join(" · ")
}

function styleValues(ids: string[], field: string, doc: Doc, errors: Record<string, string>, name: string) {
  if (!field.trim()) return null
  const vals = new Map<string, any>()
  let err = ""
  for (const id of ids) {
    const r = scalarOf(id, field, doc)
    if (r.error && !err) err = r.error
    vals.set(id, r.v)
  }
  if (err && [...vals.values()].every(v => v === null)) errors[name] = err
  return vals
}

const PROB_TICKS = [0.001, 0.01, 0.05, 0.1, 0.2, 0.5, 0.8, 0.9, 0.95, 0.99, 0.999]

// inverse normal CDF (Acklam)
export function probit(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239]
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1]
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
  const pl = 0.02425
  if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1) }
  if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1) }
  const q = p - 0.5, r = q * q
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
}

function colourFor(sm: StyleMap | null, v: any, fallback: string) {
  if (!sm) return fallback
  const t = sm.of(v)
  if (sm.kind === "num") return typeof t === "number" && t >= 0 ? lerpColour(t) : "#999"
  return (t as number) >= 0 ? catColour(t as number, v) : "#999"
}

export function quantiles(v: number[]) {
  const s = [...v].sort((a, b) => a - b)
  const q = (p: number) => { const x = (s.length - 1) * p, i = Math.floor(x), f = x - i; return i + 1 < s.length ? s[i] + f * (s[i + 1] - s[i]) : s[i] }
  const mean = s.reduce((a, b) => a + b, 0) / s.length
  const sigma = s.length > 1 ? Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / (s.length - 1)) : 0
  return {N: s.length, mean, median: q(0.5), sigma, min: s[0], max: s[s.length - 1], q1: q(0.25), q3: q(0.75), q}
}

// ------------------------------------------------------------------ XY

export function buildXY(w: GraphWin, dark: boolean, doc: Doc = store.doc, opts: BuildOpts = {}): Built {
  const errors: Record<string, string> = {}
  const warnings: string[] = []
  const g = checkFields(w, errors)
  const ids = graphIds(w, doc)
  const pick = new Map<string, PickList>()
  let shownPts = 0, totalPts = 0
  const units = {x: unitFor(w.x, ids), y: "", y2: ""}
  try { units.y = unitFor(w.y, ids); units.y2 = unitFor(w.y2, ids) } catch { /* reported below */ }
  const colourVals = styleValues(ids, w.colourBy, doc, errors, "colourBy")
  const dashVals = styleValues(ids, w.lineBy, doc, errors, "lineBy")
  const markVals = styleValues(ids, w.markerBy, doc, errors, "markerBy")
  const panelVals = styleValues(ids, w.panelsBy, doc, errors, "panelsBy")
  const cmap = colourVals ? styleMap([...colourVals.values()]) : null
  const dmap = dashVals ? styleMap([...dashVals.values()], true) : null
  const mmap = markVals ? styleMap([...markVals.values()], true) : null
  // units: merge points of curves sharing the unit fields (table points), sorted by x
  const curves: Unit[] = []
  let firstErr: Record<string, string> = {}
  let dropped = 0
  const unitKey = (id: string) => g.unit.length ? keyOf(id, g.unit, doc) : id
  const parts = new Map<string, {key: string; ids: string[]; excluded: boolean; segs: Seg[]}>()
  const sig = evalSig(doc)
  const hasY2 = !!w.y2.trim()
  const addSeg = (id: string, seg: Seg) => {
    const k = unitKey(id)
    const pt = parts.get(k) ?? {key: k, ids: [], excluded: !!doc.excluded[id], segs: []}
    pt.ids.push(id); pt.segs.push(seg)
    if (!parts.has(k)) parts.set(k, pt)
  }
  const segKey = [w.x, w.y, hasY2 ? w.y2 : "", w.xlog, w.ylog, hasY2 && w.y2log].join("\u0000")
  for (const id of ids) {
    const ck = id + "\u0001" + segKey
    const cached = segCache.get(ck)
    if (cached && cached.sig === sig) {
      dropped += cached.dropped
      for (const [k, v] of Object.entries(cached.errors)) if (!firstErr[k]) firstErr[k] = v
      if (cached.seg) addSeg(id, cached.seg)
      continue
    }
    const ca = curveArrays(id, doc)
    if (!ca) continue
    const rx = evalAxis(id, w.x, ca.arrays, doc, sig), ry = evalAxis(id, w.y, ca.arrays, doc, sig)
    const ry2 = hasY2 ? evalAxis(id, w.y2, ca.arrays, doc, sig) : null
    if (rx.error && !firstErr.x) firstErr.x = rx.error
    if (ry.error && !firstErr.y) firstErr.y = ry.error
    if (ry2?.error && !firstErr.y2) firstErr.y2 = ry2.error
    const errs: Record<string, string> = {}
    if (rx.error) errs.x = rx.error
    if (ry.error) errs.y = ry.error
    if (ry2?.error) errs.y2 = ry2.error
    const xs = rx.v, ys = ry.v
    if ((!(xs instanceof Float64Array) && typeof xs !== "number") || (!(ys instanceof Float64Array) && typeof ys !== "number")) {
      segCache.set(ck, {sig, seg: null, dropped: 0, errors: errs})
      continue
    }
    const dropped0 = dropped
    const n = xs instanceof Float64Array ? xs.length : ys instanceof Float64Array ? ys.length : 1
    const y2v = ry2?.v
    const X = (i: number) => xs instanceof Float64Array ? xs[i] : (xs as number)
    const Y = (i: number) => ys instanceof Float64Array ? ys[i] : (ys as number)
    const Y2 = (i: number) => { const v = y2v instanceof Float64Array ? y2v[i] : typeof y2v === "number" ? y2v : NaN; return w.y2log && !(v > 0) ? NaN : v }
    let m = 0
    const ok = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      const xv = X(i), yv = Y(i)
      if (!Number.isFinite(xv) || !Number.isFinite(yv) || (w.xlog && xv <= 0) || (w.ylog && yv <= 0)) { dropped++; continue }
      ok[i] = 1; m++
    }
    const seg = {x: new Float64Array(m), y: new Float64Array(m), y2: new Float64Array(m), pp: new Int32Array(m)}
    for (let i = 0, j = 0; i < n; i++) if (ok[i]) {
      seg.x[j] = X(i); seg.y[j] = Y(i); seg.y2[j] = Y2(i); seg.pp[j] = ca.index[i] ?? i; j++
    }
    if (segCache.size > 50000) segCache.clear()
    segCache.set(ck, {sig, seg, dropped: dropped - dropped0, errors: errs})
    addSeg(id, seg)
  }
  for (const pt of parts.values()) {
    if (pt.segs.length === 1) {
      const sg = pt.segs[0]
      curves.push({key: pt.key, ids: pt.ids, x: sg.x, y: sg.y, y2: sg.y2, pp: sg.pp, pc: new Int32Array(sg.x.length), excluded: pt.excluded})
      continue
    }
    // merged curves: concatenated, then sorted by x
    const N = pt.segs.reduce((t, sg) => t + sg.x.length, 0)
    const cat = {x: new Float64Array(N), y: new Float64Array(N), y2: new Float64Array(N), pp: new Int32Array(N), pc: new Int32Array(N)}
    let o = 0
    pt.segs.forEach((sg, c) => { cat.x.set(sg.x, o); cat.y.set(sg.y, o); cat.y2.set(sg.y2, o); cat.pp.set(sg.pp, o); cat.pc.fill(c, o, o + sg.x.length); o += sg.x.length })
    const ord = Int32Array.from({length: N}, (_, i) => i).sort((a, b) => cat.x[a] - cat.x[b])
    const take = <T extends Float64Array | Int32Array>(a: T): T => { const r = new (a.constructor as any)(N); for (let i = 0; i < N; i++) r[i] = a[ord[i]]; return r }
    curves.push({key: pt.key, ids: pt.ids, x: take(cat.x), y: take(cat.y), y2: take(cat.y2), pp: take(cat.pp), pc: take(cat.pc), excluded: pt.excluded})
  }
  for (const [k, v] of Object.entries(firstErr)) if (curves.length === 0) errors[k] = v
  if (dropped) warnings.push(`${dropped} points not shown (missing, or not positive on a log axis)`)
  if (Object.keys(firstErr).length && curves.length) warnings.push(`some curves have missing values: ${Object.values(firstErr)[0]}`)
  // panels
  const panelOf = (u: typeof curves[number]) => panelVals ? String(panelVals.get(u.ids[0]) ?? "—") : ""
  const panels = Array.from(new Set(curves.map(panelOf))).sort((a, b) => a.localeCompare(b, undefined, {numeric: true}))
  // shared ranges across panels
  const ext = (f: "x" | "y" | "y2", log: boolean): [number, number] | undefined => {
    let lo = Infinity, hi = -Infinity
    for (const u of curves) { const arr = u[f]; for (let i = 0; i < arr.length; i++) { const v = arr[i]; if (Number.isFinite(v) && (!log || v > 0)) { if (v < lo) lo = v; if (v > hi) hi = v } } }
    if (!Number.isFinite(lo)) return undefined
    if (log) { const f = (hi / lo) ** 0.04; return [lo / f, hi * f] }
    const pad = (hi - lo) * 0.04 || Math.abs(hi) * 0.05 || 1
    return [lo - pad, hi + pad]
  }
  const xr = panels.length > 1 ? ext("x", w.xlog) : undefined
  const yr = panels.length > 1 ? ext("y", w.ylog) : undefined
  const y2r = w.y2.trim() ? ext("y2", w.y2log) : undefined
  const scenes: {title: string; scene: Scene}[] = []
  const anySel = selection.curves.size > 0
  const show = g.show.length ? g.show : []
  for (const pv of panels) {
    const inPanel = curves.filter(u => panelOf(u) === pv)
    const glyphs: Glyph[] = []
    // display decimation: pixel scales from the plot's size and current view (else the data extent)
    const pi = scenes.length
    const size = opts.px?.[pi] ?? opts.px?.[0] ?? {w: 1400, h: 900}
    const view = opts.views?.[pi]
    const span = (f: "x" | "y" | "y2", log: boolean, given?: [number, number]): [number, number] | null => {
      // a view a scale cannot use (zoomed out past zero on a log axis) falls back to the data
      const v = view?.[f]
      if (v && Number.isFinite(v[0]) && Number.isFinite(v[1]) && v[0] !== v[1] && (!log || (v[0] > 0 && v[1] > 0))) return v
      if (given) return given
      let lo = Infinity, hi = -Infinity
      for (const u of inPanel) { const e = extent(u[f], log); if (e) { lo = Math.min(lo, e[0]); hi = Math.max(hi, e[1]) } }
      return lo < hi ? [lo, hi] : null
    }
    const rX = span("x", w.xlog, xr), rY = span("y", w.ylog, yr), rY2 = w.y2.trim() ? span("y2", w.y2log, y2r) : null
    const plotW = Math.max(50, size.w - 70), plotH = Math.max(50, size.h - 60)
    const sX = rX && {lo: rX[0], hi: rX[1], log: w.xlog, px: plotW}, sY = rY && {lo: rY[0], hi: rY[1], log: w.ylog, px: plotH}
    const sY2 = rY2 && {lo: rY2[0], hi: rY2[1], log: w.y2log, px: plotH}
    const kept = new Map<typeof curves[number], Int32Array | null>()
    for (const u of inPanel) {
      const k = opts.full || !sX || !sY ? null : decimate(u.x, u.y, sX, sY, sY2 ? u.y2 : null, sY2)
      kept.set(u, k && k.length < u.x.length ? k : null)
      totalPts += u.x.length; shownPts += k ? k.length : u.x.length
    }
    const thin = (u: Unit, a: Float64Array) => {
      const k = kept.get(u)
      if (!k) return a
      const r = new Float64Array(k.length)
      for (let j = 0; j < k.length; j++) r[j] = a[k[j]]
      return r
    }
    const legendItems: {label: string; glyphs: string[]}[] = []
    // one multi_line per colour category and dash, so the legend can hide/show them
    const buckets = new Map<string, {xs: Float64Array[]; ys: Float64Array[]; ys2: Float64Array[]; color: string[]; alpha: number[]; width: number[]; label: string[]; dash: number; cat: string}>()
    const faint = show.length > 0 && !show.includes("all")
    for (const u of inPanel) {
      const id = u.ids[0]
      const excl = u.excluded
      const dash = dmap ? (dmap.of(dashVals!.get(id)) as number) % DASHES.length : 0
      const cv = colourVals?.get(id)
      const cat = excl ? "excluded" : cmap?.kind === "cat" ? String(cv) : "all"
      const bkey = `${cat}|${dash}`
      const b = buckets.get(bkey) ?? {xs: [], ys: [], ys2: [], color: [], alpha: [], width: [], label: [], dash, cat}
      const sel = u.ids.some(i => selection.curves.has(i))
      b.xs.push(thin(u, u.x)); b.ys.push(thin(u, u.y)); b.ys2.push(thin(u, u.y2))
      b.color.push(excl ? "#9aa0a6" : colourFor(cmap, cv, CATEGORICAL[0]))
      b.alpha.push(excl ? 0.35 : faint ? 0.18 : anySel && !sel ? 0.3 : 0.9)
      b.width.push(sel ? Math.max(3, prefs.lineWidth + 1.7) : prefs.lineWidth)
      b.label.push(g.unit.length ? u.key : curveLabel(id))
      buckets.set(bkey, b)
    }
    const sortedBuckets = [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, {numeric: true}))
    let bi = 0
    for (const [, b] of sortedBuckets) {
      const gid = `l${bi++}`
      glyphs.push({id: gid, type: "multi_line", data: {xs: b.xs, ys: b.ys, color: b.color, alpha: b.alpha, width: b.width, label: b.label},
        props: {line_color: "@color", line_alpha: "@alpha", line_width: "@width", line_dash: DASHES[b.dash][1].length ? DASHES[b.dash][1] : "solid"}})
      if (w.y2.trim()) {
        glyphs.push({id: gid + "y2", type: "multi_line", y2: true, data: {xs: b.xs, ys: b.ys2, color: b.color, alpha: b.alpha, width: b.width},
          props: {line_color: "@color", line_alpha: "@alpha", line_width: "@width", line_dash: [2, 3]}})
      }
      const lbl = b.cat === "excluded" ? "excluded" : b.cat === "all" ? (cmap?.kind === "num" ? w.colourBy : "curves") : `${w.colourBy}=${b.cat}`
      const dl = dmap ? ` · ${w.lineBy}=${dmap.values[b.dash] ?? ""}` : ""
      legendItems.push({label: lbl + dl, glyphs: w.y2.trim() ? [gid, gid + "y2"] : [gid]})
    }
    // aggregates per group
    if (show.length) {
      const grpKey = (u: typeof curves[number]) => g.groups.length ? keyOf(u.ids[0], g.groups, doc) : "all"
      const groups = new Map<string, typeof curves>()
      for (const u of inPanel) if (!u.excluded) { const k = grpKey(u); groups.set(k, [...(groups.get(k) ?? []), u]) }
      const gmap = styleMap([...groups.keys()])
      let gi = 0
      for (const [k, us] of [...groups.entries()].sort()) {
        const col = colourFor(gmap, k, CATEGORICAL[0])
        const agg = aggregate(us.map(u => ({x: Array.from(u.x), y: Array.from(u.y)})), w.xlog)
        const lines: {xs: number[][]; ys: number[][]} = {xs: [], ys: []}
        const bands: {xs: number[][]; ys: number[][]} = {xs: [], ys: []}
        for (const st of show) {
          if (st === "all") continue
          if (st === "median") { lines.xs.push(agg.x); lines.ys.push(agg.q(0.5)) }
          if (st === "mean") { lines.xs.push(agg.x); lines.ys.push(agg.mean) }
          if (st === "mean±sd" || st === "mean+-sd") { bands.xs.push(agg.x, agg.x); bands.ys.push(agg.mean.map((m, i) => m - agg.sd[i]), agg.mean.map((m, i) => m + agg.sd[i])); lines.xs.push(agg.x); lines.ys.push(agg.mean) }
          if (st === "min-max") { bands.xs.push(agg.x, agg.x); bands.ys.push(agg.q(0), agg.q(1)) }
          const pm = st.match(/^p(\d+)-p(\d+)$/)
          if (pm) { bands.xs.push(agg.x, agg.x); bands.ys.push(agg.q(+pm[1] / 100), agg.q(+pm[2] / 100)) }
        }
        const gid = `agg${gi++}`
        glyphs.push({id: gid, type: "multi_line", data: lines, props: {line_color: col, line_width: 3}})
        glyphs.push({id: gid + "b", type: "multi_line", data: bands, props: {line_color: col, line_width: 1.5, line_dash: [5, 3]}})
        legendItems.push({label: `${g.groups.join(", ") || "all"}=${k} (${show.join(", ")}; n=${us.length})`, glyphs: [gid, gid + "b"]})
      }
    }
    // points (for lasso, tap and hover; visible as markers when Marker by is set). Without
    // markers they are invisible, so they carry no per-point style: the selected points are
    // drawn by a separate small glyph.
    let np = 0
    for (const u of inPanel) { const k = kept.get(u); np += k ? k.length : u.x.length }
    const px = new Float64Array(np), py = new Float64Array(np)
    const plab: string[] = new Array(np)
    const styled = !!mmap
    const pc: string[] = styled ? new Array(np) : [], pm: string[] = styled ? new Array(np) : []
    const pa = styled ? new Float32Array(np) : null, ps = styled ? new Float32Array(np) : null
    const sel = {x: [] as number[], y: [] as number[]}
    const pk = new PickTable(np)
    const selPts = selection.points.size > 0
    const isSel = (u: Unit, i: number) => !!selection.points.get(u.ids[u.pc[i]])?.has(u.pp[i])
    let o = 0
    for (const u of inPanel) {
      const ui = pk.units.push(u) - 1
      const id = u.ids[0]
      const col = styled ? (u.excluded ? "#9aa0a6" : colourFor(cmap, colourVals?.get(id), CATEGORICAL[0])) : ""
      const mk = styled ? MARKERS[(mmap!.of(markVals!.get(id)) as number) % MARKERS.length] : ""
      const labels = u.ids.map(curveLabel)
      const k = kept.get(u)
      const n = k ? k.length : u.x.length
      for (let j = 0; j < n; j++, o++) {
        const i = k ? k[j] : j
        // the points merged into this one (closer than a pixel) go with it when it is selected
        const next = k ? (j + 1 < n ? k[j + 1] : u.x.length) : i + 1
        let sp = false
        if (selPts) for (let q = i; q < next && !sp; q++) sp = isSel(u, q)
        px[o] = u.x[i]; py[o] = u.y[i]; plab[o] = labels[u.pc[i]]
        if (styled) { pc[o] = sp ? "#d62728" : col; pm[o] = mk; pa![o] = sp ? 1 : 0.8; ps![o] = sp ? prefs.markerSize + 2 : prefs.markerSize }
        if (sp) { sel.x.push(u.x[i]); sel.y.push(u.y[i]) }
        pk.add(ui, i, next)
      }
    }
    // points excluded inside curves: grey crosses
    const ex: {x: number[]; y: number[]} = {x: [], y: []}
    for (const u of inPanel) for (const id of u.ids) {
      const pts = doc.excludedPoints[id]
      if (!pts?.length) continue
      const full = curveArrays(id, doc, true)
      if (!full) continue
      const rx = evalOn(id, w.x, full.arrays, doc).v, ry = evalOn(id, w.y, full.arrays, doc).v
      if (rx instanceof Float64Array && ry instanceof Float64Array) for (const i of pts) if (Number.isFinite(rx[i]) && Number.isFinite(ry[i]) && (!w.ylog || ry[i] > 0)) { ex.x.push(rx[i]); ex.y.push(ry[i]) }
    }
    if (ex.x.length) glyphs.push({id: "exp", type: "scatter", data: ex, props: {marker: "x", size: 7, line_color: "#9aa0a6"}})
    const pid = styled ? "ptsm" : "pts"
    const hover: [string, string][] = [["curve", "@label"], ["x", "@x{0.000g}"], ["y", "@y{0.000g}"]]
    if (styled) glyphs.push({id: pid, type: "scatter", data: {x: px, y: py, color: pc, marker: pm, alpha: pa, size: ps, label: plab},
      props: {marker: "@marker", fill_color: "@color", line_color: "@color", fill_alpha: "@alpha", line_alpha: "@alpha", size: "@size"},
      selectable: true, hover})
    else {
      glyphs.push({id: pid, type: "scatter", data: {x: px, y: py, label: plab},
        props: {marker: "circle", fill_alpha: 0, line_alpha: 0, size: 5}, selectable: true, hover})
      glyphs.push({id: "selpts", type: "scatter", data: sel, props: {marker: "circle", fill_color: "#d62728", line_color: "#d62728", size: prefs.markerSize + 2}})
    }
    pick.set(scenes.length + "|" + pid, pk)
    const scene: Scene = {
      key: "", x: {label: exprLabel(w.x, units.x), log: w.xlog, range: xr}, y: {label: exprLabel(w.y, units.y), log: w.ylog, range: yr},
      y2: w.y2.trim() ? {label: exprLabel(w.y2, units.y2), log: w.y2log, range: y2r ?? [0, 1]} : undefined,
      glyphs, dense: px.length > 30000,
      legend: {items: legendItems, location: w.legend},
      colorbar: cmap?.kind === "num" ? {min: cmap.min!, max: cmap.max!, log: !!cmap.log, label: w.colourBy, palette: VIRIDIS} : undefined,
      marks: w.marks.map(m => ({...m})),
    }
    scene.key = sceneKey(scene, dark, pv)
    scenes.push({title: panelVals ? `${w.panelsBy} = ${pv}` : "", scene})
  }
  if (!scenes.length) scenes.push({title: "", scene: emptyScene(w, dark, exprLabel(w.x, units.x), exprLabel(w.y, units.y))})
  return {scenes, pick, ids, warnings, errors, drawn: shownPts < totalPts ? {shown: shownPts, total: totalPts} : undefined}
}

function emptyScene(w: GraphWin, dark: boolean, xl: string, yl: string): Scene {
  const s: Scene = {key: "", x: {label: xl, log: w.xlog}, y: {label: yl, log: w.ylog}, glyphs: [
    {id: "pts", type: "scatter", data: {x: [], y: []}, selectable: true}]}
  s.key = sceneKey(s, dark, "")
  return s
}

export function sceneKey(s: Scene, dark: boolean, extra: string) {
  return JSON.stringify([dark, extra, s.x.label, s.x.log, s.y.label, s.y.log, s.y2?.label, s.y2?.log, s.x.ticks, s.y.ticks,
    s.x.range, s.y.range, s.glyphs.map(g => g.id + g.type), s.legend?.location, s.legend?.items.map(i => i.label),
    s.colorbar && [s.colorbar.min, s.colorbar.max, s.colorbar.label], s.marks, s.aspect])
}

/** Combine curves on a common x grid: exact when they share x, otherwise interpolated, only
 * where at least 2 curves overlap. */

// ------------------------------------------------------------------ box and cumulative distribution

interface UnitVal { key: string; ids: string[]; value: number; group: string; sub: string; excluded: boolean }

function unitValues(w: GraphWin, doc: Doc, errors: Record<string, string>): {units: UnitVal[]; g: GroupBy; ids: string[]} {
  const g = checkFields(w, errors)
  const ids = graphIds(w, doc)
  const per = new Map<string, {ids: string[]; vals: number[]; group: string; sub: string; excluded: boolean}>()
  let err = ""
  for (const id of ids) {
    const r = scalarOf(id, w.y, doc)
    if (r.error && !err) err = r.error
    const v = typeof r.v === "number" ? r.v : NaN
    if (!Number.isFinite(v)) continue
    const key = g.unit.length ? keyOf(id, g.unit, doc) : id
    const group = g.groups.length ? String(attr(id, g.groups[0], doc) ?? scalarOf(id, g.groups[0], doc).v ?? "—") : "all"
    const sub = g.groups.length > 1 ? keyOf(id, g.groups.slice(1), doc) : ""
    const k = `${group}|${sub}|${key}`
    const e = per.get(k) ?? {ids: [], vals: [], group, sub, excluded: true}
    e.ids.push(id); e.vals.push(v)
    if (!doc.excluded[id]) e.excluded = false
    per.set(k, e)
  }
  if (!per.size && err) errors.y = err
  const units: UnitVal[] = []
  for (const [k, e] of per) {
    const s = [...e.vals].sort((a, b) => a - b)
    const value = w.stat === "mean" ? s.reduce((a, b) => a + b, 0) / s.length : w.stat === "first" ? e.vals[0] : s[Math.floor((s.length - 1) / 2)] * 0.5 + s[Math.ceil((s.length - 1) / 2)] * 0.5
    units.push({key: k.split("|")[2], ids: e.ids, value, group: e.group, sub: e.sub, excluded: e.excluded})
  }
  return {units, g, ids}
}

function sortCats(v: string[]) { return [...new Set(v)].sort((a, b) => a.localeCompare(b, undefined, {numeric: true})) }

export function buildBox(w: GraphWin, dark: boolean, doc: Doc = store.doc): Built {
  const errors: Record<string, string> = {}
  const {units, g, ids} = unitValues(w, doc, errors)
  const cats = sortCats(units.map(u => u.group))
  const subs = sortCats(units.map(u => u.sub))
  const smap = styleMap(subs)
  const glyphs: Glyph[] = []
  const box = {x: [] as number[], top: [] as number[], bottom: [] as number[], color: [] as string[]}
  const seg = {x0: [] as number[], y0: [] as number[], x1: [] as number[], y1: [] as number[]}
  const med = {x0: [] as number[], y0: [] as number[], x1: [] as number[], y1: [] as number[]}
  const pts = {x: [] as number[], y: [] as number[], color: [] as string[], alpha: [] as number[], size: [] as number[], label: [] as string[]}
  const pk: {curve: string; point: number}[] = []
  const stats: Built["stats"] = []
  const width = 0.7 / Math.max(subs.length, 1)
  const legendItems: {label: string; glyphs: string[]}[] = []
  let seed = 1
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  cats.forEach((c, ci) => subs.forEach((s, si) => {
    const us = units.filter(u => u.group === c && u.sub === s)
    if (!us.length) return
    const xc = ci + (si - (subs.length - 1) / 2) * width
    const kept = us.filter(u => !u.excluded).map(u => u.value)
    const col = subs.length > 1 ? catColour(smap.of(s) as number, s) : catColour(0)
    if (kept.length) {
      const q = quantiles(kept)
      const iqr = q.q3 - q.q1
      const lo = Math.min(...kept.filter(v => v >= q.q1 - 1.5 * iqr)), hi = Math.max(...kept.filter(v => v <= q.q3 + 1.5 * iqr))
      box.x.push(xc); box.top.push(q.q3); box.bottom.push(q.q1); box.color.push(col)
      seg.x0.push(xc, xc); seg.y0.push(q.q3, q.q1); seg.x1.push(xc, xc); seg.y1.push(hi, lo)
      med.x0.push(xc - width * 0.4); med.x1.push(xc + width * 0.4); med.y0.push(q.median); med.y1.push(q.median)
      stats.push({group: s ? `${c} · ${s}` : c, N: q.N, mean: q.mean, median: q.median, sigma: q.sigma, min: q.min, max: q.max, q1: q.q1, q3: q.q3})
    }
    for (const u of us) {
      if (u.excluded && w.excludedStyle === "hide") continue
      const sel = u.ids.some(i => selection.curves.has(i))
      pts.x.push(xc + (rnd() - 0.5) * width * 0.6); pts.y.push(u.value)
      pts.color.push(u.excluded ? "#9aa0a6" : sel ? "#d62728" : col)
      pts.alpha.push(u.excluded ? 0.5 : 0.85); pts.size.push(sel ? prefs.markerSize + 3 : prefs.markerSize)
      pts.label.push(g.unit.length ? u.key : curveLabel(u.ids[0]))
      pk.push({curve: u.ids.join(","), point: -1})
    }
  }))
  glyphs.push({id: "box", type: "vbar", data: box, props: {fill_color: "@color", fill_alpha: 0.18, line_color: "@color", width: width * 0.8}})
  glyphs.push({id: "whisk", type: "segment", data: seg, props: {line_color: dark ? "#aab" : "#555"}})
  glyphs.push({id: "med", type: "segment", data: med, props: {line_color: dark ? "#fff" : "#111", line_width: 2}})
  glyphs.push({id: "pts", type: "scatter", data: pts, props: {fill_color: "@color", line_color: "@color", fill_alpha: "@alpha", size: "@size"},
    selectable: true, hover: [["unit", "@label"], ["value", "@y{0.0000g}"]]})
  if (subs.length > 1) for (const s of subs) legendItems.push({label: `${g.groups.slice(1).join(", ")}=${s}`, glyphs: []})
  const unit = unitFor(w.y, ids)
  const scene: Scene = {key: "", glyphs,
    x: {label: g.groups[0] ?? "", ticks: {values: cats.map((_, i) => i), labels: cats}, range: [-0.6, cats.length - 0.4]},
    y: {label: exprLabel(w.y, unit), log: w.ylog},
    marks: w.marks.map(m => ({...m}))}
  scene.key = sceneKey(scene, dark, "box")
  const pick = new Map([["0|pts", pk]])
  return {scenes: [{title: "", scene}], pick, ids, warnings: [], errors, stats}
}

export function buildCdf(w: GraphWin, dark: boolean, doc: Doc = store.doc): Built {
  const errors: Record<string, string> = {}
  const {units, g, ids} = unitValues(w, doc, errors)
  const groups = sortCats(units.map(u => u.sub ? `${u.group} · ${u.sub}` : u.group))
  const gm = styleMap(groups)
  const glyphs: Glyph[] = []
  const legendItems: {label: string; glyphs: string[]}[] = []
  const pick = new Map<string, {curve: string; point: number}[]>()
  const tr = (F: number) => w.prob === "normal" ? probit(F) : w.prob === "weibull" ? Math.log(-Math.log(1 - F)) : F * 100
  const xlog = w.prob === "weibull" || w.xlog
  const stats: Built["stats"] = []
  groups.forEach((grp, gi) => {
    const us = units.filter(u => (u.sub ? `${u.group} · ${u.sub}` : u.group) === grp && !(u.excluded && w.excludedStyle === "hide"))
    const kept = us.filter(u => !u.excluded && (!xlog || u.value > 0)).sort((a, b) => a.value - b.value)
    const col = catColour(gm.of(grp) as number, grp)
    const n = kept.length
    const d = {x: [] as number[], y: [] as number[], color: [] as string[], size: [] as number[], label: [] as string[]}
    const pk: {curve: string; point: number}[] = []
    kept.forEach((u, i) => {
      const F = (i + 1 - 0.3) / (n + 0.4) // Bernard
      const sel = u.ids.some(x => selection.curves.has(x))
      d.x.push(u.value); d.y.push(tr(F)); d.color.push(sel ? "#d62728" : col); d.size.push(sel ? prefs.markerSize + 3 : prefs.markerSize)
      d.label.push(g.unit.length ? u.key : curveLabel(u.ids[0])); pk.push({curve: u.ids.join(","), point: -1})
    })
    for (const u of us.filter(u => u.excluded)) {
      d.x.push(u.value); d.y.push(tr(0.5)); d.color.push("#9aa0a6"); d.size.push(5); d.label.push("excluded"); pk.push({curve: u.ids.join(","), point: -1})
    }
    const gid = `g${gi}`
    glyphs.push({id: gid, type: "scatter", data: d, props: {fill_color: "@color", line_color: "@color", size: "@size"}, selectable: true,
      hover: [["unit", "@label"], ["value", "@x{0.0000g}"]]})
    pick.set("0|" + gid, pk)
    if (n >= 2) {
      // fit overlay: normal (lognormal on a log x axis), Weibull on a Weibull scale
      const v = kept.map(u => xlog ? Math.log(u.value) : u.value)
      const q = quantiles(v)
      const fx: number[] = [], fy: number[] = []
      for (const F of [0.001, 0.01, 0.05, 0.2, 0.5, 0.8, 0.95, 0.99, 0.999]) {
        let x: number
        if (w.prob === "weibull") {
          // least squares on the Weibull plot
          const ys = kept.map((_, i) => Math.log(-Math.log(1 - (i + 0.7) / (n + 0.4))))
          const mx = v.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n
          const beta = v.reduce((a, b, i) => a + (b - mx) * (ys[i] - my), 0) / v.reduce((a, b) => a + (b - mx) ** 2, 0)
          x = Math.exp(mx + (Math.log(-Math.log(1 - F)) - my) / beta)
        } else {
          const z = probit(F)
          x = q.mean + q.sigma * z
          if (xlog) x = Math.exp(x)
        }
        fx.push(x); fy.push(tr(F))
      }
      glyphs.push({id: gid + "f", type: "line", data: {x: fx, y: fy}, props: {line_color: col, line_dash: [5, 3], line_width: 1.2}})
      const qs = quantiles(kept.map(u => u.value))
      stats.push({group: grp, N: qs.N, mean: qs.mean, median: qs.median, sigma: qs.sigma, min: qs.min, max: qs.max, q1: qs.q1, q3: qs.q3})
    }
    legendItems.push({label: `${grp} (n=${n})`, glyphs: n >= 2 ? [gid, gid + "f"] : [gid]})
  })
  const ticks = w.prob === "linear" ? undefined : {values: PROB_TICKS.map(tr), labels: PROB_TICKS.map(p => `${+(p * 100).toPrecision(3)}%`)}
  const unit = unitFor(w.y, ids)
  const scene: Scene = {key: "", glyphs, x: {label: exprLabel(w.y, unit), log: xlog},
    y: {label: w.prob === "linear" ? "Cumulative (%)" : `Cumulative probability (${w.prob} scale)`, ticks},
    legend: {items: legendItems, location: w.legend === "none" ? "none" : "bottom_right"}, marks: w.marks.map(m => ({...m}))}
  scene.key = sceneKey(scene, dark, "cdf" + w.prob)
  return {scenes: [{title: "", scene}], pick, ids, warnings: [], errors, stats}
}

// ------------------------------------------------------------------ wafer map

export const geometryCache = new Map<string, any>()

export function buildWafer(w: GraphWin, dark: boolean, doc: Doc = store.doc): Built {
  const errors: Record<string, string> = {}
  const warnings: string[] = []
  const g = checkFields(w, errors)
  const ids = graphIds(w, doc)
  // value per die, one map per group (default: per wafer)
  const groupsF = g.groups.length ? g.groups : ["lot", "wafer"]
  const unitF = g.unit.length ? g.unit : ["die"]
  const per = new Map<string, {ids: string[]; vals: number[]; dx: number; dy: number; excluded: boolean; group: string; maskset: string}>()
  let err = ""
  for (const id of ids) {
    const dx = Number(attr(id, "die_x", doc)), dy = Number(attr(id, "die_y", doc))
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue
    const r = scalarOf(id, w.y, doc)
    if (r.error && !err) err = r.error
    const v = typeof r.v === "number" ? r.v : NaN
    const group = keyOf(id, groupsF, doc)
    const k = `${group}|${keyOf(id, unitF, doc)}`
    const e = per.get(k) ?? {ids: [], vals: [], dx, dy, excluded: true, group, maskset: String(attr(id, "maskset", doc))}
    e.ids.push(id)
    if (Number.isFinite(v) && !doc.excluded[id]) e.vals.push(v)
    if (!doc.excluded[id]) e.excluded = false
    per.set(k, e)
  }
  if (!per.size && err) errors.y = err
  const allVals = [...per.values()].flatMap(e => e.vals)
  const log = w.ylog && allVals.every(v => v > 0)
  const lo = allVals.length ? Math.min(...allVals) : 0, hi = allVals.length ? Math.max(...allVals) : 1
  const t = (v: number) => log ? (Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo) || 1) : (v - lo) / (hi - lo || 1)
  const groups = sortCats([...per.values()].map(e => e.group)).slice(0, 12)
  if (sortCats([...per.values()].map(e => e.group)).length > 12) warnings.push("only the first 12 maps are shown")
  const scenes: {title: string; scene: Scene}[] = []
  const pick = new Map<string, {curve: string; point: number}[]>()
  for (const grp of groups) {
    const es = [...per.values()].filter(e => e.group === grp)
    const geo = geometryCache.get(es[0]?.maskset)
    const gw = geo?.die_w_mm ?? 1, gh = geo?.die_h_mm ?? 1, ox = geo?.offset_x_mm ?? 0, oy = geo?.offset_y_mm ?? 0
    if (!geo) warnings.push(`wafer geometry missing for ${es[0]?.maskset}: die coordinates from the data`)
    const r = {x: [] as number[], y: [] as number[], w: [] as number[], h: [] as number[], color: [] as string[], line: [] as string[], lw: [] as number[], label: [] as string[], value: [] as string[]}
    const pk: {curve: string; point: number}[] = []
    for (const e of es) {
      const val = e.vals.length ? e.vals.sort((a, b) => a - b)[Math.floor((e.vals.length - 1) / 2)] : NaN
      const sel = e.ids.some(i => selection.curves.has(i))
      r.x.push(e.dx * gw + ox); r.y.push(e.dy * gh + oy); r.w.push(gw * 0.94); r.h.push(gh * 0.94)
      r.color.push(e.excluded ? (dark ? "#3a3f4b" : "#e0e0e0") : Number.isFinite(val) ? lerpColour(t(val)) : "#bbb")
      r.line.push(sel ? "#d62728" : e.excluded ? "#9aa0a6" : "rgba(0,0,0,0)"); r.lw.push(sel ? 3 : e.excluded ? 1.5 : 0)
      r.label.push(`${unitF.map(f => attr(e.ids[0], f, doc)).join(" ")} (${e.dx}, ${e.dy})`); r.value.push(fmt(val))
      pk.push({curve: e.ids.join(","), point: -1})
    }
    const glyphs: Glyph[] = [
      {id: "dies", type: "rect", data: r, props: {fill_color: "@color", line_color: "@line", line_width: "@lw"}},
      {id: "pts", type: "scatter", data: {x: r.x, y: r.y, label: r.label, value: r.value}, props: {size: 10, fill_alpha: 0, line_alpha: 0}, selectable: true,
        hover: [["die", "@label"], [w.y, "@value"]]},
    ]
    if (geo) {
      const R = geo.diameter_mm / 2
      const cx: number[] = [], cy: number[] = []
      for (let i = 0; i <= 180; i++) {
        const a = -Math.PI / 2 + 0.04 + (2 * Math.PI - 0.08) * i / 180
        cx.push(R * Math.cos(a)); cy.push(R * Math.sin(a))
      }
      cx.push(cx[0]); cy.push(cy[0])
      glyphs.push({id: "outline", type: "line", data: {x: cx, y: cy}, props: {line_color: dark ? "#8a91a0" : "#555", line_width: 1.5}})
    }
    pick.set(scenes.length + "|pts", pk)
    const scene: Scene = {key: "", glyphs, aspect: true, x: {label: "x (mm)"}, y: {label: "y (mm)"},
      colorbar: allVals.length ? {min: lo, max: hi, log, label: w.y, palette: VIRIDIS} : undefined}
    scene.key = sceneKey(scene, dark, "wafer" + grp + es.length)
    scenes.push({title: `${groupsF.join(" · ")} ${grp}`, scene})
  }
  if (!scenes.length) scenes.push({title: "", scene: emptyScene(w, dark, "x (mm)", "y (mm)")})
  return {scenes, pick, ids, warnings, errors}
}

export function build(w: GraphWin, dark: boolean, doc: Doc = store.doc, opts: BuildOpts = {}): Built {
  if (w.type === "box") return buildBox(w, dark, doc)
  if (w.type === "cdf") return buildCdf(w, dark, doc)
  if (w.type === "wafer") return buildWafer(w, dark, doc)
  return buildXY(w, dark, doc, opts)
}

/** Smart defaults: graph type, axes and colour follow the data (REQ-GB-010..013). */
export function smartDefaults(ids: string[], type?: GraphWin["type"]): Partial<GraphWin> {
  const metas = ids.map(i => data.metas.get(i)!).filter(Boolean)
  const meas = new Map<string, number>()
  for (const m of metas) meas.set(m.attrs.meas, (meas.get(m.attrs.meas) ?? 0) + 1)
  const main = [...meas.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ""
  const m0 = metas.find(m => m.attrs.meas === main)
  const out: Partial<GraphWin> = {type: type ?? "xy"}
  if (m0) {
    out.x = m0.x
    out.y = m0.y
    const logy = ["Id(Vg)", "I(t)", "I(V)", "I(V) ramp"].includes(main)
    if (logy) out.y = `abs(${m0.y})`
    out.ylog = logy
    out.xlog = ["I(t)", "Idsat(t)", "dVt(t)", "Vt(cycles)", "Vt(bake)"].includes(main) || main.endsWith("(t)")
  }
  // colour follows the attribute that varies most: the secondary parameter when present
  const varies = (k: string) => new Set(metas.map(m => String(m.attrs[k]))).size
  const sec = m0?.attrs.secondary
  if (sec && varies(sec) > 1) { out.colourBy = sec; out.lineBy = "" }
  else out.colourBy = ["wafer", "lot", "V_stress", "L", "die"].find(k => varies(k) > 1) ?? ""
  if (sec && varies(sec) > 1 && out.colourBy !== sec) out.lineBy = sec
  // box plot, distribution and wafer map need one value per curve: an extracted value when there
  // is one, else the maximum of the measured quantity
  if (out.type !== "xy" && m0) {
    const extr = Object.keys(data.extractedUnits).find(k => ids.some(id => data.extracted.get(id)?.[k] !== undefined))
    out.y = extr ?? `${m0.y}[max]`
    out.ylog = false; out.xlog = false
    out.groupBy = out.type === "wafer" ? "" : "wafer"
    out.colourBy = out.type === "wafer" ? "" : "lot"
    out.lineBy = ""
  }
  const units = new Set(metas.map(m => m.units[m.y]))
  out.title = main ? `${main}` : "Graph"
  if (out.type && out.type !== "xy") out.title += ` · ${out.type === "cdf" ? "distribution" : out.type === "box" ? "box plot" : "wafer map"} of ${out.y}`
  if (meas.size > 1 || units.size > 1) out.title += " (mixed measurements)"
  return out
}

// ------------------------------------------------------------------ data export (Excel)

export interface DataTable { name: string; columns: string[]; rows: (number | string | boolean | null)[][]; note?: string }

/** What a graph shows, as tables, for File › Export graph data: an XY graph gives its points (one
 * row per point, with the curve's identity and the fields that style or group it), plus a wide
 * table when every curve shares the same x, plus one row per curve; a box plot or distribution
 * gives one value per unit (with the plotting position and the scale value for a distribution)
 * and the statistics per group; a wafer map gives one value per die. `only` keeps those curves
 * (the selection), `points` those points (point selection), both in the graph's own terms. */
export function graphTables(w: GraphWin, doc: Doc = store.doc, only?: Set<string>, points?: Map<string, Set<number>>): DataTable[] {
  const errors: Record<string, string> = {}
  const g = checkFields(w, errors)
  let ids = graphIds(w, doc)
  if (only) ids = ids.filter(id => only.has(id))
  const ident = ["lot", "wafer", "die", "device", "release"]
  const styleFields = [...new Set([w.colourBy, w.lineBy, w.markerBy, w.panelsBy, ...g.groups, ...g.unit]
    .map(f => f.trim()).filter(f => f && !ident.includes(f)))]
  const idCols = (id: string) => [...ident.map(f => attr(id, f, doc) ?? null), ...styleFields.map(f => {
    const v = attr(id, f, doc) ?? scalarOf(id, f, doc).v
    return v === undefined ? null : typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? v : String(v)
  })]
  const idHead = [...ident, ...styleFields]
  const ex = (id: string) => !!doc.excluded[id]
  if (w.type === "box" || w.type === "cdf" || w.type === "wafer") {
    const sub = {...w, __ids: ids} as any
    const {units} = unitValues(sub, doc, errors)
    const yName = exprLabel(w.y, unitFor(w.y, ids))
    if (w.type === "wafer") {
      const rows = units.map(u => [...idCols(u.ids[0]), Number(attr(u.ids[0], "die_x", doc)), Number(attr(u.ids[0], "die_y", doc)), u.value, u.ids.length, ex(u.ids[0])])
      return [{name: "Dies", columns: [...idHead, "die_x", "die_y", yName, "curves", "excluded"], rows}]
    }
    const grp = (u: UnitVal) => u.sub ? `${u.group} · ${u.sub}` : u.group
    const values: DataTable = {name: "Values", columns: ["group", ...idHead, "unit", yName, `curves (${w.stat})`, "excluded"], rows: []}
    if (w.type === "cdf") values.columns.splice(values.columns.length - 2, 0, "rank", "F (Bernard)", `${w.prob} scale`)
    const tr = (F: number) => w.prob === "normal" ? probit(F) : w.prob === "weibull" ? Math.log(-Math.log(1 - F)) : F * 100
    const xlog = w.prob === "weibull" || w.xlog
    const stats: DataTable = {name: "Statistics", columns: ["group", "N", "mean", "median", "σ", "min", "q1", "q3", "max", "excluded"], rows: []}
    for (const gname of sortCats(units.map(grp))) {
      const us = units.filter(u => grp(u) === gname)
      const kept = us.filter(u => !u.excluded && (w.type !== "cdf" || !xlog || u.value > 0)).sort((a, b) => a.value - b.value)
      const rank = new Map(kept.map((u, i) => [u, i + 1]))
      for (const u of [...kept, ...us.filter(u => !rank.has(u))]) {
        const r = rank.get(u)
        const label = g.unit.length ? u.key : curveLabel(u.ids[0])
        const row: (number | string | boolean | null)[] = [gname, ...idCols(u.ids[0]), label, u.value]
        if (w.type === "cdf") {
          const F = r ? (r - 0.3) / (kept.length + 0.4) : null
          row.push(r ?? null, F, F === null ? null : tr(F))
        }
        row.push(u.ids.length, u.excluded)
        values.rows.push(row)
      }
      const q = quantiles(kept.map(u => u.value))
      stats.rows.push([gname, q.N, q.mean, q.median, q.sigma, q.min, q.q1, q.q3, q.max, us.length - kept.length])
    }
    return [values, stats]
  }
  // XY: points as drawn (expressions evaluated, excluded points left out, log axes keep positives)
  const hasY2 = !!w.y2.trim()
  const ux = unitFor(w.x, ids)
  let uy = "", uy2 = ""
  try { uy = unitFor(w.y, ids); uy2 = unitFor(w.y2, ids) } catch { /* no unit */ }
  const head = [exprLabel(w.x, ux), exprLabel(w.y, uy), ...(hasY2 ? [exprLabel(w.y2, uy2)] : [])]
  const sig = evalSig(doc)
  const pointsT: DataTable = {name: "Points", columns: ["curve", ...idHead, "point", ...head, "excluded curve"], rows: []}
  const curvesT: DataTable = {name: "Curves", columns: ["curve", ...idHead, "points", "excluded"], rows: []}
  const series: {id: string; x: number[]; y: number[]}[] = []
  for (const id of ids) {
    const ca = curveArrays(id, doc)
    if (!ca) continue
    const rx = evalAxis(id, w.x, ca.arrays, doc, sig), ry = evalAxis(id, w.y, ca.arrays, doc, sig)
    const ry2 = hasY2 ? evalAxis(id, w.y2, ca.arrays, doc, sig) : null
    const at = (v: any, i: number) => v instanceof Float64Array ? v[i] : typeof v === "number" ? v : NaN
    const n = rx.v instanceof Float64Array ? rx.v.length : ry.v instanceof Float64Array ? ry.v.length : 1
    const pts = points?.get(id)
    const label = curveLabel(id)
    const idc = idCols(id)
    const s = {id, x: [] as number[], y: [] as number[]}
    for (let i = 0; i < n; i++) {
      const xv = at(rx.v, i), yv = at(ry.v, i)
      if (!Number.isFinite(xv) || !Number.isFinite(yv) || (w.xlog && xv <= 0) || (w.ylog && yv <= 0)) continue
      const p = ca.index[i] ?? i
      if (pts && !pts.has(p)) continue
      const row: (number | string | boolean | null)[] = [label, ...idc, p, xv, yv]
      if (hasY2) row.push(at(ry2!.v, i))
      row.push(ex(id))
      pointsT.rows.push(row)
      s.x.push(xv); s.y.push(yv)
    }
    if (!s.x.length) continue
    series.push(s)
    curvesT.rows.push([label, ...idc, s.x.length, ex(id)])
  }
  const out = [pointsT, curvesT]
  // a wide table when every curve has the same x values: x, then one column per curve
  if (series.length > 1 && series.length <= 16_000 && series.every(s => s.x.length === series[0].x.length && s.x.every((v, i) => v === series[0].x[i]))) {
    const names = series.map(s => curveLabel(s.id))
    out.splice(1, 0, {name: "Wide", columns: [head[0], ...names], rows: series[0].x.map((x, i) => [x, ...series.map(s => s.y[i])]),
      note: "every curve shares the same x"})
  }
  return out
}
