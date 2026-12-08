// What is loaded in the browser: curve metadata, arrays (cached by curve id), cleaning flags,
// extracted values, and the shared selection. Graphs, tables and the inspector read from here.

import {onPrefs, prefs, SEQUENTIAL} from "./prefs.ts"
import {fetchArrays} from "./api.ts"
import {evaluate, parseExpr, unitOf, Missing, type EvalCtx, type Node, type Val} from "./lang/expr.ts"
import {matches, safeFilter} from "./lang/filter.ts"
import {store, type DbLevel, type Doc} from "./store.ts"

export interface CurveMeta {
  id: string; load_id: string; attrs: Record<string, any>; units: Record<string, string>
  x: string; y: string; names: string[]; n: number
}
export interface Flag { rule: string; value: number }

export const data = {
  session: "" as string,
  metas: new Map<string, CurveMeta>(),
  arrays: new Map<string, Record<string, Float64Array>>(),
  flags: new Map<string, Flag[]>(),
  extracted: new Map<string, Record<string, number>>(), // curve id -> recipe -> value
  extractedUnits: {} as Record<string, string>,
  version: 0,
  listeners: new Set<(why: string) => void>(),
}

export function bump(why: string) { data.version++; data.listeners.forEach(f => f(why)) }

export function resetData() {
  data.metas.clear(); data.arrays.clear(); data.flags.clear(); data.extracted.clear()
  bump("reset")
}

export function addMetas(curves: CurveMeta[], flags?: Record<string, Flag[]>) {
  for (const c of curves) data.metas.set(c.id, c)
  if (flags) for (const [k, v] of Object.entries(flags)) data.flags.set(k, v)
  bump("metas")
}

/** Curves of the loads in the document, minus deleted ones. */
export function visibleIds(doc: Doc = store.doc): string[] {
  const loads = new Set(doc.loads.map(l => l.id))
  const out: string[] = []
  for (const m of data.metas.values()) if (loads.has(m.load_id) && !doc.deleted[m.id]) out.push(m.id)
  return out
}

export function isExcluded(id: string, doc: Doc = store.doc) { return !!doc.excluded[id] }

// ------------------------------------------------------------------ Edit database: manual attributes

export const DB_LEVELS: DbLevel[] = ["maskset", "lot", "wafer", "die", "device", "testplan"]
/** Most specific first: a value set on a device wins over its die, wafer, lot, test plan, maskset. */
const PRECEDENCE: DbLevel[] = ["device", "die", "wafer", "lot", "testplan", "maskset"]

/** The key of the item a curve belongs to, at one level of Edit database. */
export function itemKey(a: Record<string, any>, level: DbLevel): string {
  switch (level) {
    case "maskset": return `${a.technology}/${a.maskset}`
    case "lot": return `${a.maskset}/${a.lot}`
    case "wafer": return `${a.lot}/W${a.wafer}`
    case "die": return `${a.lot}/W${a.wafer}/${a.die}`
    case "device": return `${a.lot}/W${a.wafer}/${a.die}/${a.device}`
    case "testplan": return `${a.test_plan}/${a.release}`
  }
}

/** Manual attributes of a curve (Edit database), merged over levels; empty when none. */
export function manualAttrs(id: string, doc: Doc = store.doc): Record<string, any> {
  const m = data.metas.get(id)
  const vals = doc.db?.values
  if (!m || !vals) return {}
  let out: Record<string, any> | null = null
  for (let i = PRECEDENCE.length - 1; i >= 0; i--) {
    const lv = vals[PRECEDENCE[i]]
    if (!lv) continue
    const item = lv[itemKey(m.attrs, PRECEDENCE[i])]
    if (item) out = {...(out ?? {}), ...item}
  }
  return out ?? {}
}

/** Source attributes with the manual ones on top: what graphs, filters, facets and analyses see. */
export function effAttrs(id: string, doc: Doc = store.doc): Record<string, any> {
  const m = data.metas.get(id)
  if (!m) return {}
  const man = manualAttrs(id, doc)
  return Object.keys(man).length ? {...m.attrs, ...man} : m.attrs
}

/** Manual attributes of the given curves, to send with an analysis request. */
export function attrOverrides(ids: string[], doc: Doc = store.doc): Record<string, Record<string, any>> {
  const out: Record<string, Record<string, any>> = {}
  if (!doc.db || !Object.keys(doc.db.values).length) return out
  for (const id of ids) {
    const m = manualAttrs(id, doc)
    if (Object.keys(m).length) out[id] = m
  }
  return out
}

/** Attribute (or extracted value, or status field) of a curve. */
export function attr(id: string, field: string, doc: Doc = store.doc): any {
  const m = data.metas.get(id)
  if (!m) return undefined
  switch (field) {
    case "curve": return id
    case "excluded": return doc.excluded[id] ? "yes" : "no"
    case "cleaning": {
      const f = data.flags.get(id)
      return f && f.length ? f.map(x => x.rule).join("+") : "ok"
    }
    case "tag": return (doc.tags[id] ?? []).join(",") || undefined
    case "N": return m.n
    case "x": return m.x
    case "y": return m.y
  }
  const ex = data.extracted.get(id)
  if (ex && Object.hasOwn(ex, field)) return ex[field]
  const a = effAttrs(id, doc)
  const v = Object.hasOwn(a, field) ? a[field] : undefined
  if (v !== undefined) return v
  // case-insensitive fallback
  const k = Object.keys(a).find(k => k.toLowerCase() === field.toLowerCase())
  return k ? a[k] : undefined
}

export function filterIds(ids: string[], src: string, doc: Doc = store.doc): string[] {
  const {f} = safeFilter(src)
  if (f.k === "all") return ids
  return ids.filter(id => matches(f, k => attr(id, k, doc)))
}

export async function ensureArrays(ids: string[]) {
  const missing = ids.filter(id => !data.arrays.has(id))
  if (!missing.length || !data.session) return
  const got = await fetchArrays(data.session, missing)
  for (const [k, v] of got) data.arrays.set(k, v)
  bump("arrays")
}

/** Arrays of a curve with its excluded points removed (or kept, for grey display). */
// 0, 1, 2 ... n-1, shared (read-only) between calls
let ident = new Int32Array(0)
function identity(n: number): Int32Array {
  if (ident.length < n) { ident = new Int32Array(Math.max(n, 2 * ident.length)); for (let i = 0; i < ident.length; i++) ident[i] = i }
  return ident.subarray(0, n)
}

export function curveArrays(id: string, doc: Doc = store.doc, withExcludedPoints = false): {arrays: Record<string, Float64Array>; index: Int32Array} | null {
  const a = data.arrays.get(id)
  if (!a) return null
  const ex = doc.excludedPoints[id]
  const n = a[data.metas.get(id)!.x]?.length ?? 0
  if (!ex || !ex.length || withExcludedPoints) return {arrays: a, index: identity(n)}
  const drop = new Set(ex)
  const keep: number[] = []
  for (let i = 0; i < n; i++) if (!drop.has(i)) keep.push(i)
  const out: Record<string, Float64Array> = {}
  for (const [k, v] of Object.entries(a)) out[k] = Float64Array.from(keep, i => v[i])
  return {arrays: out, index: Int32Array.from(keep)}
}

// ------------------------------------------------------------------ evaluation per curve

const parsed = new Map<string, Node>()
export function parseCached(src: string): Node {
  let n = parsed.get(src)
  if (!n) { n = parseExpr(src); parsed.set(src, n) }
  return n
}

/** Device key used for in-curve references to other curves of the same device (Id[t=0]). */
function deviceKey(m: CurveMeta) {
  const a = m.attrs
  return [a.technology, a.maskset, a.lot, a.wafer, a.die, a.device].join("|")
}
let devIndex: Map<string, string[]> | null = null
let devIndexVersion = -1
function devices() {
  if (!devIndex || devIndexVersion !== data.version) {
    devIndex = new Map()
    for (const m of data.metas.values()) {
      const k = deviceKey(m)
      const l = devIndex.get(k) ?? []
      l.push(m.id); devIndex.set(k, l)
    }
    devIndexVersion = data.version
  }
  return devIndex
}

export function ctxFor(id: string, arrays: Record<string, Float64Array>, doc: Doc = store.doc): EvalCtx {
  const m = data.metas.get(id)!
  return {
    array: n => Object.hasOwn(arrays, n) ? arrays[n] : undefined,
    attr: n => attr(id, n, doc),
    unit: n => m.units[n] ?? data.extractedUnits[n] ?? "",
    xname: m.x,
    saved: doc.saved,
    other: (field, value) => {
      const sib = devices().get(deviceKey(m)) ?? []
      const o = sib.find(s => s !== id && String(attr(s, field, doc)) === String(value))
      if (!o) return undefined
      const ca = curveArrays(o, doc)
      return ca ? ctxFor(o, ca.arrays, doc) : undefined
    },
  }
}

export function evalOn(id: string, src: string, arrays: Record<string, Float64Array>, doc: Doc = store.doc): {v: Val; error?: string} {
  try {
    return {v: evaluate(parseCached(src), ctxFor(id, arrays, doc))}
  } catch (e) {
    return {v: null, error: e instanceof Missing ? e.message : String((e as Error).message ?? e)}
  }
}

export function scalarOf(id: string, src: string, doc: Doc = store.doc): {v: number | string | null; error?: string} {
  if (!src.trim()) return {v: null}
  // plain attribute names need no arrays
  if (/^[A-Za-z_µ][\w.µ]*$/.test(src.trim())) {
    const v = attr(id, src.trim(), doc)
    if (v !== undefined) return {v}
  }
  const ca = curveArrays(id, doc)
  const r = evalOn(id, src, ca?.arrays ?? {}, doc)
  if (r.v instanceof Float64Array) return {v: null, error: "a single value is needed (use [first], [max], [@x=…])"}
  return {v: r.v as number | string | null, error: r.error}
}

export function unitFor(src: string, ids: string[]): string {
  const id = ids[0]
  if (!id || !src.trim()) return ""
  const m = data.metas.get(id)!
  try { return unitOf(parseCached(src), n => m.units[n] ?? data.extractedUnits[n] ?? "") } catch { return "" }
}

// ------------------------------------------------------------------ fields available for pickers

export interface FieldInfo { name: string; group: "measured" | "attribute" | "extracted" | "saved"; unit: string; count: number; range?: [number, number]; values?: number }

export function fieldsFor(ids: string[]): FieldInfo[] {
  const arrays = new Map<string, {unit: string; count: number}>()
  const attrs = new Map<string, {count: number; nums: number[]; distinct: Set<string>}>()
  for (const id of ids) {
    const m = data.metas.get(id)
    if (!m) continue
    for (const n of m.names) {
      const e = arrays.get(n) ?? {unit: m.units[n] ?? "", count: 0}
      e.count++; arrays.set(n, e)
    }
    for (const [k, v] of Object.entries(effAttrs(id))) {
      const e = attrs.get(k) ?? {count: 0, nums: [], distinct: new Set()}
      e.count++
      if (typeof v === "number") e.nums.push(v)
      if (e.distinct.size < 500) e.distinct.add(String(v))
      attrs.set(k, e)
    }
  }
  const out: FieldInfo[] = []
  for (const [n, e] of arrays) out.push({name: n, group: "measured", unit: e.unit, count: e.count})
  for (const [n, e] of attrs) out.push({name: n, group: "attribute", unit: "", count: e.count, values: e.distinct.size,
    range: e.nums.length ? [Math.min(...e.nums), Math.max(...e.nums)] : undefined})
  const ex = new Map<string, number>()
  for (const id of ids) for (const k of Object.keys(data.extracted.get(id) ?? {})) ex.set(k, (ex.get(k) ?? 0) + 1)
  for (const [n, c] of ex) out.push({name: n, group: "extracted", unit: data.extractedUnits[n] ?? "", count: c})
  for (const n of Object.keys(store.doc.saved)) out.push({name: n, group: "saved", unit: "", count: ids.length})
  return out
}

// ------------------------------------------------------------------ shared selection

export const selection = {
  curves: new Set<string>(),
  points: new Map<string, Set<number>>(), // curve id -> point indices (in the full arrays)
  mode: "curve" as "curve" | "point",
  source: "" as string,
  listeners: new Set<() => void>(),
}

export function setSelection(curves: Iterable<string>, points: Map<string, Set<number>> | null, source: string, op: "replace" | "add" | "remove" | "toggle" = "replace") {
  const c = new Set(curves)
  if (op === "replace") { selection.curves = c; selection.points = points ?? new Map() }
  else if (op === "add") { c.forEach(x => selection.curves.add(x)); points?.forEach((v, k) => selection.points.set(k, new Set([...(selection.points.get(k) ?? []), ...v]))) }
  else if (op === "remove") { c.forEach(x => selection.curves.delete(x)); points?.forEach((v, k) => { const s = selection.points.get(k); v.forEach(i => s?.delete(i)) }) }
  else c.forEach(x => selection.curves.has(x) ? selection.curves.delete(x) : selection.curves.add(x))
  selection.source = source
  store.log({name: "selection.set", args: {n: selection.curves.size, mode: selection.mode, source}, at: new Date().toISOString(), user: store.user})
  selection.listeners.forEach(f => f())
}

export function clearSelection() { setSelection([], null, "") }

// ------------------------------------------------------------------ palettes

// The categorical colour order and the numeric colour scale come from the user preferences
// (Edit › Preferences); the default is colour-blind safe (Okabe–Ito, then Tol muted). The arrays
// are updated in place, so every module reading them follows a change.
export const CATEGORICAL = [...prefs.palette]
export const VIRIDIS = [...(SEQUENTIAL[prefs.sequential] ?? SEQUENTIAL.viridis)]
onPrefs(p => {
  CATEGORICAL.splice(0, CATEGORICAL.length, ...p.palette)
  VIRIDIS.splice(0, VIRIDIS.length, ...(SEQUENTIAL[p.sequential] ?? SEQUENTIAL.viridis))
})

/** The colour of category number i, unless the preferences fix a colour for that value. */
export function catColour(i: number, value?: unknown): string {
  const f = value !== undefined && value !== null ? prefs.fixedColours[String(value)] : undefined
  return f ?? CATEGORICAL[((i % CATEGORICAL.length) + CATEGORICAL.length) % CATEGORICAL.length]
}
export const DASHES: [string, number[]][] = [["solid", []], ["dashed", [6, 4]], ["dotted", [2, 3]], ["dashdot", [6, 3, 2, 3]], ["long", [12, 4]]]
export const MARKERS = ["circle", "square", "triangle", "diamond", "inverted_triangle", "plus", "star", "hex"]

export function lerpColour(t: number, pal = VIRIDIS) {
  const x = Math.max(0, Math.min(1, t)) * (pal.length - 1)
  const i = Math.floor(x), f = x - i
  if (i >= pal.length - 1) return pal[pal.length - 1]
  const h = (s: string) => [1, 3, 5].map(k => parseInt(s.slice(k, k + 2), 16))
  const a = h(pal[i]), b = h(pal[i + 1])
  return "#" + a.map((v, k) => Math.round(v + f * (b[k] - v)).toString(16).padStart(2, "0")).join("")
}

export interface StyleMap { kind: "cat" | "num"; values: (string | number)[]; of: (v: any) => number | string; min?: number; max?: number; log?: boolean }

/** Categorical when few distinct values or text; continuous scale for many numeric values. */
export function styleMap(values: any[], forceCat = false): StyleMap {
  const distinct = Array.from(new Set(values.filter(v => v !== null && v !== undefined).map(v => typeof v === "number" ? v : String(v))))
  const numeric = distinct.length > 0 && distinct.every(v => typeof v === "number")
  if (numeric) (distinct as number[]).sort((a, b) => a - b)
  else distinct.sort((a, b) => String(a).localeCompare(String(b), undefined, {numeric: true}))
  if (numeric && distinct.length > 10 && !forceCat) {
    const nums = distinct as number[]
    const min = nums[0], max = nums[nums.length - 1]
    const log = min > 0 && max / min > 100
    const t = (v: number) => log ? (Math.log10(v) - Math.log10(min)) / (Math.log10(max) - Math.log10(min) || 1) : (v - min) / (max - min || 1)
    return {kind: "num", values: distinct, min, max, log, of: v => t(Number(v))}
  }
  const idx = new Map(distinct.map((v, i) => [String(v), i]))
  return {kind: "cat", values: distinct, of: v => idx.get(String(v)) ?? -1}
}

export function fmt(v: any, digits = prefs.digits): string {
  if (v === null || v === undefined) return "—"
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "—"
    if (v !== 0 && (Math.abs(v) < 1e-3 || Math.abs(v) >= 1e5)) return v.toExponential(digits - 1)
    return String(Number(v.toPrecision(digits)))
  }
  return String(v)
}

/** Label of a curve for tooltips and tables. */
export function curveLabel(id: string): string {
  const a = data.metas.get(id)?.attrs ?? {}
  const sec = a.secondary ? ` ${a.secondary}=${a[a.secondary]}` : ""
  return `${a.lot ?? ""} W${a.wafer ?? ""} ${a.die ?? ""} ${a.device ?? ""}${sec}`.trim()
}
