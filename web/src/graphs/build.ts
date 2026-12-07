// Graph builders: from a graph window's settings (text fields are the source of truth) and the
// loaded data, build Scenes for the BokehJS adapter. XY, box plot, cumulative distribution and
// wafer map share one Group by rule: (unit fields), group fields show statistics.

import {parseGroupBy, safeFilter, type GroupBy} from "../lang/filter.ts"
import {label as exprLabel, LangError} from "../lang/expr.ts"
import {store, type GraphWin, type Doc} from "../store.ts"
import {
  attr, CATEGORICAL, curveArrays, curveLabel, DASHES, data, evalOn, filterIds, fmt, lerpColour, MARKERS, scalarOf, selection,
  styleMap, unitFor, visibleIds, VIRIDIS, type StyleMap,
} from "../data.ts"
import type {Glyph, Scene} from "./adapter.ts"

export interface Built {
  scenes: {title: string; scene: Scene}[]
  pick: Map<string, {curve: string; point: number}[]> // glyph id -> index -> curve/point
  ids: string[] // curves shown
  warnings: string[]
  errors: Record<string, string> // field -> error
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
  return (t as number) >= 0 ? CATEGORICAL[(t as number) % CATEGORICAL.length] : "#999"
}

export function quantiles(v: number[]) {
  const s = [...v].sort((a, b) => a - b)
  const q = (p: number) => { const x = (s.length - 1) * p, i = Math.floor(x), f = x - i; return i + 1 < s.length ? s[i] + f * (s[i + 1] - s[i]) : s[i] }
  const mean = s.reduce((a, b) => a + b, 0) / s.length
  const sigma = s.length > 1 ? Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / (s.length - 1)) : 0
  return {N: s.length, mean, median: q(0.5), sigma, min: s[0], max: s[s.length - 1], q1: q(0.25), q3: q(0.75), q}
}

// ------------------------------------------------------------------ XY

export function buildXY(w: GraphWin, dark: boolean, doc: Doc = store.doc): Built {
  const errors: Record<string, string> = {}
  const warnings: string[] = []
  const g = checkFields(w, errors)
  const ids = graphIds(w, doc)
  const pick = new Map<string, {curve: string; point: number}[]>()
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
  const curves: {key: string; ids: string[]; x: number[]; y: number[]; y2: number[]; pt: {curve: string; point: number}[]; excluded: boolean}[] = []
  let firstErr: Record<string, string> = {}
  let dropped = 0
  const unitKey = (id: string) => g.unit.length ? keyOf(id, g.unit, doc) : id
  const byUnit = new Map<string, typeof curves[number]>()
  for (const id of ids) {
    const ca = curveArrays(id, doc)
    if (!ca) continue
    const rx = evalOn(id, w.x, ca.arrays, doc), ry = evalOn(id, w.y, ca.arrays, doc)
    const ry2 = w.y2.trim() ? evalOn(id, w.y2, ca.arrays, doc) : null
    if (rx.error && !firstErr.x) firstErr.x = rx.error
    if (ry.error && !firstErr.y) firstErr.y = ry.error
    if (ry2?.error && !firstErr.y2) firstErr.y2 = ry2.error
    const xs = rx.v, ys = ry.v
    if (!(xs instanceof Float64Array) && typeof xs !== "number") continue
    if (!(ys instanceof Float64Array) && typeof ys !== "number") continue
    const n = xs instanceof Float64Array ? xs.length : ys instanceof Float64Array ? ys.length : 1
    const k = unitKey(id)
    const u = byUnit.get(k) ?? {key: k, ids: [], x: [], y: [], y2: [], pt: [], excluded: !!doc.excluded[id]}
    u.ids.push(id)
    const y2v = ry2?.v
    for (let i = 0; i < n; i++) {
      const xv = xs instanceof Float64Array ? xs[i] : (xs as number)
      const yv = ys instanceof Float64Array ? ys[i] : (ys as number)
      if (!Number.isFinite(xv) || !Number.isFinite(yv) || (w.xlog && xv <= 0) || (w.ylog && yv <= 0)) { dropped++; continue }
      u.x.push(xv); u.y.push(yv)
      const y2x = y2v instanceof Float64Array ? y2v[i] : typeof y2v === "number" ? y2v : NaN
      u.y2.push(w.y2log && !(y2x > 0) ? NaN : y2x)
      u.pt.push({curve: id, point: ca.index[i] ?? i})
    }
    if (!byUnit.has(k)) { byUnit.set(k, u); curves.push(u) }
  }
  if (g.unit.length) for (const u of curves) {
    const o = u.x.map((_, i) => i).sort((a, b) => u.x[a] - u.x[b])
    u.x = o.map(i => u.x[i]); u.y = o.map(i => u.y[i]); u.y2 = o.map(i => u.y2[i]); u.pt = o.map(i => u.pt[i])
  }
  for (const [k, v] of Object.entries(firstErr)) if (curves.length === 0) errors[k] = v
  if (dropped) warnings.push(`${dropped} points not shown (missing, or not positive on a log axis)`)
  if (Object.keys(firstErr).length && curves.length) warnings.push(`some curves have missing values: ${Object.values(firstErr)[0]}`)
  // panels
  const panelOf = (u: typeof curves[number]) => panelVals ? String(panelVals.get(u.ids[0]) ?? "—") : ""
  const panels = Array.from(new Set(curves.map(panelOf))).sort((a, b) => a.localeCompare(b, undefined, {numeric: true}))
  // shared ranges across panels
  const ext = (arr: number[], log: boolean): [number, number] | undefined => {
    let lo = Infinity, hi = -Infinity
    for (const v of arr) if (Number.isFinite(v) && (!log || v > 0)) { if (v < lo) lo = v; if (v > hi) hi = v }
    if (!Number.isFinite(lo)) return undefined
    if (log) { const f = (hi / lo) ** 0.04; return [lo / f, hi * f] }
    const pad = (hi - lo) * 0.04 || Math.abs(hi) * 0.05 || 1
    return [lo - pad, hi + pad]
  }
  const all = (f: "x" | "y" | "y2") => curves.flatMap(u => u[f])
  const xr = panels.length > 1 ? ext(all("x"), w.xlog) : undefined
  const yr = panels.length > 1 ? ext(all("y"), w.ylog) : undefined
  const y2r = w.y2.trim() ? ext(all("y2"), w.y2log) : undefined
  const scenes: {title: string; scene: Scene}[] = []
  const anySel = selection.curves.size > 0
  const show = g.show.length ? g.show : []
  for (const pv of panels) {
    const inPanel = curves.filter(u => panelOf(u) === pv)
    const glyphs: Glyph[] = []
    const legendItems: {label: string; glyphs: string[]}[] = []
    // one multi_line per colour category and dash, so the legend can hide/show them
    const buckets = new Map<string, {xs: number[][]; ys: number[][]; ys2: number[][]; color: string[]; alpha: number[]; width: number[]; label: string[]; dash: number; cat: string}>()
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
      b.xs.push(u.x); b.ys.push(u.y); b.ys2.push(u.y2)
      b.color.push(excl ? "#9aa0a6" : colourFor(cmap, cv, CATEGORICAL[0]))
      b.alpha.push(excl ? 0.35 : faint ? 0.18 : anySel && !sel ? 0.3 : 0.9)
      b.width.push(sel ? 3 : 1.3)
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
        const agg = aggregate(us.map(u => ({x: u.x, y: u.y})), w.xlog)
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
    // points (for lasso, tap and hover; visible as markers when Marker by is set)
    const px: number[] = [], py: number[] = [], pc: string[] = [], pm: string[] = [], pa: number[] = [], plab: string[] = [], ps: number[] = []
    const pk: {curve: string; point: number}[] = []
    for (const u of inPanel) {
      const id = u.ids[0]
      const col = u.excluded ? "#9aa0a6" : colourFor(cmap, colourVals?.get(id), CATEGORICAL[0])
      const mk = mmap ? MARKERS[(mmap.of(markVals!.get(id)) as number) % MARKERS.length] : "circle"
      for (let i = 0; i < u.x.length; i++) {
        const sp = selection.points.get(u.pt[i].curve)?.has(u.pt[i].point)
        px.push(u.x[i]); py.push(u.y[i]); pc.push(sp ? "#d62728" : col); pm.push(mk)
        pa.push(sp ? 1 : mmap ? 0.8 : 0); ps.push(sp ? 8 : mmap ? 6 : 5); plab.push(curveLabel(u.pt[i].curve)); pk.push(u.pt[i])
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
    const pid = "pts"
    glyphs.push({id: pid, type: "scatter", data: {x: px, y: py, color: pc, marker: pm, alpha: pa, size: ps, label: plab},
      props: {marker: "@marker", fill_color: "@color", line_color: "@color", fill_alpha: "@alpha", line_alpha: "@alpha", size: "@size"},
      selectable: true, hover: [["curve", "@label"], ["x", "@x{0.000g}"], ["y", "@y{0.000g}"]]})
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
  return {scenes, pick, ids, warnings, errors}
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
export function aggregate(cs: {x: number[]; y: number[]}[], xlog: boolean) {
  let grid: number[]
  const same = cs.length > 0 && cs.every(c => c.x.length === cs[0].x.length && c.x.every((v, i) => Math.abs(v - cs[0].x[i]) < 1e-12 * Math.max(1, Math.abs(v))))
  if (same) grid = cs[0].x
  else {
    const lo = Math.max(...cs.map(c => Math.min(...c.x))), hi = Math.min(...cs.map(c => Math.max(...c.x)))
    grid = []
    if (hi > lo) for (let i = 0; i <= 60; i++) grid.push(xlog && lo > 0 ? 10 ** (Math.log10(lo) + (Math.log10(hi) - Math.log10(lo)) * i / 60) : lo + (hi - lo) * i / 60)
  }
  const cols = grid.map((gx, gi) => {
    const v: number[] = []
    for (const c of cs) {
      if (same) { if (Number.isFinite(c.y[gi])) v.push(c.y[gi]); continue }
      for (let i = 1; i < c.x.length; i++) {
        const a = c.x[i - 1], b = c.x[i]
        if ((a <= gx && gx <= b) || (b <= gx && gx <= a)) {
          const t = b === a ? 0 : (gx - a) / (b - a)
          const ya = c.y[i - 1], yb = c.y[i]
          v.push(ya > 0 && yb > 0 && Math.max(ya, yb) / Math.min(ya, yb) > 10 ? 10 ** (Math.log10(ya) + t * (Math.log10(yb) - Math.log10(ya))) : ya + t * (yb - ya))
          break
        }
      }
    }
    return v.sort((a, b) => a - b)
  })
  const q = (p: number) => cols.map(v => { if (v.length < 1) return NaN; const x = (v.length - 1) * p, i = Math.floor(x), f = x - i; return i + 1 < v.length ? v[i] + f * (v[i + 1] - v[i]) : v[i] })
  const mean = cols.map(v => v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN)
  const sd = cols.map((v, i) => v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean[i]) ** 2, 0) / (v.length - 1)) : 0)
  return {x: grid, q, mean, sd, n: cols.map(v => v.length)}
}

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
    const col = subs.length > 1 ? CATEGORICAL[(smap.of(s) as number) % CATEGORICAL.length] : CATEGORICAL[0]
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
      pts.alpha.push(u.excluded ? 0.5 : 0.85); pts.size.push(sel ? 9 : 6)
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
    const col = CATEGORICAL[(gm.of(grp) as number) % CATEGORICAL.length]
    const n = kept.length
    const d = {x: [] as number[], y: [] as number[], color: [] as string[], size: [] as number[], label: [] as string[]}
    const pk: {curve: string; point: number}[] = []
    kept.forEach((u, i) => {
      const F = (i + 1 - 0.3) / (n + 0.4) // Bernard
      const sel = u.ids.some(x => selection.curves.has(x))
      d.x.push(u.value); d.y.push(tr(F)); d.color.push(sel ? "#d62728" : col); d.size.push(sel ? 9 : 6)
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

export function build(w: GraphWin, dark: boolean, doc: Doc = store.doc): Built {
  if (w.type === "box") return buildBox(w, dark, doc)
  if (w.type === "cdf") return buildCdf(w, dark, doc)
  if (w.type === "wafer") return buildWafer(w, dark, doc)
  return buildXY(w, dark, doc)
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
