// Comparison of before and after HDF5 files (configuration of a comparison parameter): which
// wafers and devices are common to both sides, which are on one side only (orphans, maybe
// renamed by mistake: a suggested association), and which parameters the common devices give.
// Pure functions over the device lists of /api/data/devices; the workflow script applies the
// same associations at run time.

import type {CompareCheck, Comparison} from "./engine.ts"

export interface DevRec { wafer: string | number; die: string; device: string; meas: string; date?: string }
export interface FileDevs { lot: string; devices: DevRec[] }
export interface MeasInfo { x: string; y: string; secondary: string | null }
export interface RecipeInfo { label?: string; unit?: string; needs?: {meas?: string}; params?: Record<string, any> }

export const waferKey = (lot: string, wafer: string | number) => `${lot}/W${wafer}`

interface Rec { wafer: string; name: string; meas: string }

/** The devices of one side: key lot/W<n>/<die>/<device> (after names mapped to before names). */
function sideDevices(files: string[], all: Record<string, FileDevs>, wafers: Record<string, string> = {}, names: Record<string, string> = {}): Map<string, Rec> {
  const out = new Map<string, Rec>()
  for (const f of files) {
    const fd = all[f]
    if (!fd) continue
    for (const d of fd.devices) {
      let w = waferKey(fd.lot, d.wafer)
      w = wafers[w] ?? w
      const name = names[d.device] ?? d.device
      out.set(`${w}/${d.die}/${name}`, {wafer: w, name, meas: d.meas})
    }
  }
  return out
}

export interface WaferRow { key: string; before: number; after: number; common: number; skipped: boolean; from?: string }
export interface NameRow { name: string; meas: string[]; before: number; after: number; common: number; skipped: boolean; from?: string }
/** A wafer or device name with devices on one side only: n of them, of total on that side, and
 * where they are (wafer/die for a name, die/device for a wafer). */
export interface Orphan { name: string; meas: string[]; n: number; total: number; where: string[] }
export interface Match {
  wafers: WaferRow[]; names: NameRow[]
  /** wafers and device names with devices on one side only (not left out) */
  waferOrphans: {before: Orphan[]; after: Orphan[]}; nameOrphans: {before: Orphan[]; after: Orphan[]}
  /** associations to suggest (after name -> before name), see suggest() */
  suggestions: {wafers: Record<string, string>; devices: Record<string, string>}
  /** devices compared (on both sides, not left out), and those on one side only */
  common: number; onlyBefore: number; onlyAfter: number
  /** common devices per measurement */
  measures: Record<string, number>
}

function count<K>(m: Map<K, number>, k: K) { m.set(k, (m.get(k) ?? 0) + 1) }
function add<K, V>(m: Map<K, Set<V>>, k: K, v: V) { if (!m.has(k)) m.set(k, new Set()); m.get(k)!.add(v) }

export function matchDevices(all: Record<string, FileDevs>, cfg: Comparison): Match {
  const b = sideDevices(cfg.before, all)
  const a = sideDevices(cfg.after, all, cfg.wafers, cfg.devices)
  const skipW = new Set(cfg.skip_wafers), skipN = new Set(cfg.skip_devices)
  const wB = new Map<string, number>(), wA = new Map<string, number>(), wC = new Map<string, number>()
  const nB = new Map<string, number>(), nA = new Map<string, number>(), nC = new Map<string, number>()
  const nMeas = new Map<string, Set<string>>()
  // devices on one side only: per name, their wafer/die; per wafer, their die/name
  const loneNB = new Map<string, Set<string>>(), loneNA = new Map<string, Set<string>>()
  const loneWB = new Map<string, Set<string>>(), loneWA = new Map<string, Set<string>>()
  const measures: Record<string, number> = {}
  let common = 0, onlyBefore = 0, onlyAfter = 0
  for (const r of b.values()) { count(wB, r.wafer); count(nB, r.name); add(nMeas, r.name, r.meas) }
  for (const [k, r] of a) { count(wA, r.wafer); count(nA, r.name); add(nMeas, r.name, r.meas); if (b.has(k)) { count(wC, r.wafer); count(nC, r.name) } }
  const die = (k: string, r: Rec) => k.slice(r.wafer.length + 1, k.length - r.name.length - 1)
  for (const [k, r] of b) {
    if (skipW.has(r.wafer) || skipN.has(r.name)) continue
    if (a.has(k)) { common++; measures[r.meas] = (measures[r.meas] ?? 0) + 1; continue }
    onlyBefore++
    add(loneNB, r.name, `${r.wafer}/${die(k, r)}`)
    add(loneWB, r.wafer, `${die(k, r)}/${r.name}`)
  }
  for (const [k, r] of a) {
    if (b.has(k) || skipW.has(r.wafer) || skipN.has(r.name)) continue
    onlyAfter++
    add(loneNA, r.name, `${r.wafer}/${die(k, r)}`)
    add(loneWA, r.wafer, `${die(k, r)}/${r.name}`)
  }
  const fromW = Object.fromEntries(Object.entries(cfg.wafers).map(([x, y]) => [y, x]))
  const fromN = Object.fromEntries(Object.entries(cfg.devices).map(([x, y]) => [y, x]))
  const byNum = (x: string, y: string) => x.localeCompare(y, undefined, {numeric: true})
  const wafers = [...new Set([...wB.keys(), ...wA.keys()])].sort(byNum).map(k => ({key: k, before: wB.get(k) ?? 0, after: wA.get(k) ?? 0,
    common: wC.get(k) ?? 0, skipped: skipW.has(k), ...(fromW[k] && wB.has(k) ? {from: fromW[k]} : {})}))
  const names = [...new Set([...nB.keys(), ...nA.keys()])].sort(byNum).map(k => ({name: k, meas: [...nMeas.get(k) ?? []].sort(),
    before: nB.get(k) ?? 0, after: nA.get(k) ?? 0, common: nC.get(k) ?? 0, skipped: skipN.has(k), ...(fromN[k] && nB.has(k) ? {from: fromN[k]} : {})}))
  const orphans = (lb: Map<string, Set<string>>, la: Map<string, Set<string>>, tb: Map<string, number>, ta: Map<string, number>, meas: (k: string) => string[]) => ({
    before: [...lb].sort((x, y) => byNum(x[0], y[0])).map(([k, v]) => ({name: k, meas: meas(k), n: v.size, total: tb.get(k) ?? 0, where: [...v].sort(byNum)})),
    after: [...la].sort((x, y) => byNum(x[0], y[0])).map(([k, v]) => ({name: k, meas: meas(k), n: v.size, total: ta.get(k) ?? 0, where: [...v].sort(byNum)}))})
  const nameOrphans = orphans(loneNB, loneNA, nB, nA, k => [...nMeas.get(k) ?? []].sort())
  const waferOrphans = orphans(loneWB, loneWA, wB, wA, () => [])
  const overlap = (lb: Map<string, Set<string>>, la: Map<string, Set<string>>) => (x: string, y: string) => {
    let n = 0
    for (const p of la.get(x) ?? []) if (lb.get(y)?.has(p)) n++
    return n
  }
  const suggestions = {wafers: suggest(waferOrphans, false, overlap(loneWB, loneWA)), devices: suggest(nameOrphans, true, overlap(loneNB, loneNA))}
  return {wafers, names, waferOrphans, nameOrphans, suggestions, common, onlyBefore, onlyAfter, measures}
}

function levenshtein(s: string, t: string): number {
  let prev = Array.from({length: t.length + 1}, (_, j) => j)
  for (let i = 1; i <= s.length; i++) {
    const cur = [i]
    for (let j = 1; j <= t.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[t.length]
}

/** How alike two names are, 0 to 1 (case and separators ignored). */
export function likeness(x: string, y: string): number {
  const n = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "")
  const a = n(x), b = n(y)
  if (!a.length && !b.length) return 1
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length)
}

/** Associations to suggest (after name -> before name). A pair is a candidate when the devices
 * the after name has alone sit where the before name has devices alone (same wafer and die for
 * a device name, same die and device for a wafer: overlap > 0), and, for devices, the same
 * measurement. Ranked by how many places match, then by how alike the names are; each name is
 * used once. */
export function suggest(orphans: {before: Orphan[]; after: Orphan[]}, devices: boolean, overlap: (after: string, before: string) => number): Record<string, string> {
  const pairs: [number, number, string, string][] = []
  for (const a of orphans.after) for (const b of orphans.before) {
    if (a.name === b.name || (devices && !a.meas.some(m => b.meas.includes(m)))) continue
    const n = overlap(a.name, b.name)
    if (n > 0) pairs.push([n, likeness(a.name, b.name), a.name, b.name])
  }
  pairs.sort((x, y) => y[0] - x[0] || y[1] - x[1] || x[2].localeCompare(y[2]))
  const out: Record<string, string> = {}, used = new Set<string>()
  for (const [, , a, b] of pairs) if (!(a in out) && !used.has(b)) { out[a] = b; used.add(b) }
  return out
}

export interface ParamOption { parameter: string; label: string; meas: string; devices: number; unit?: string; point?: CompareCheck["point"] }

/** Configurable extractions (their measurement is a parameter): replaced here by points of curves. */
const CONFIGURABLE = new Set(["Interp", "Event"])

/** The extractions the common devices give: the recipes (built-in and of the library) whose
 * measurement the common devices have, with how many devices. */
export function recipeOptions(measures: Record<string, number>, recipes: Record<string, RecipeInfo>): ParamOption[] {
  return Object.entries(recipes).filter(([k, r]) => !CONFIGURABLE.has(k) && r.needs?.meas && measures[r.needs.meas])
    .map(([k, r]) => ({parameter: k, label: r.label ?? k, meas: r.needs!.meas!, devices: measures[r.needs!.meas!], unit: r.unit}))
}

const numName = (v: number) => String(v).replace(/^-/, "m").replace(/\./g, "p").replace(/e-/i, "em").replace(/e\+?/i, "e").replace(/[^A-Za-z0-9]/g, "")

/** A column name for a point of a curve: Id_0, Id_m1 (last point), Id_at_Vg1p1, Vg_at_Id1em7. */
export function pointName(info: MeasInfo, mode: "index" | "value_at" | "x_at", at: number): string {
  const n = mode === "index" ? `${info.y}_${numName(at)}` : mode === "value_at" ? `${info.y}_at_${info.x}${numName(at)}` : `${info.x}_at_${info.y}${numName(at)}`
  const s = n.replace(/[^A-Za-z0-9_]/g, "_").replace(/^[^A-Za-z]+/, "")
  return (s || "P").slice(0, 40)
}

/** How a point of a curve reads: Id[0] (lowest Vd), Id at Vg = 1.1, Vg at Id = 1e-7. */
export function pointLabel(info: MeasInfo, pt: NonNullable<CompareCheck["point"]>): string {
  const what = pt.mode === "index" ? `${info.y}[${pt.at}]` : pt.mode === "value_at" ? `${info.y} at ${info.x} = ${pt.at}` : `${info.x} at ${info.y} = ${pt.at}`
  const sub = info.secondary && pt.secondary ? ` (${pt.secondary === "lin" ? "lowest" : "highest"} ${info.secondary})` : ""
  return `${what}${sub}, ${pt.meas}`
}

/** The difference and criterion a new parameter starts with: decades for a leakage current, else %. */
export function defaultCheck(parameter: string, point?: CompareCheck["point"]): CompareCheck {
  const leak = /^Ioff$|^Ig/.test(parameter)
  return {use: true, parameter, operation: leak ? "decades" : "% variation", criterion: leak ? 2 : 10, ...(point ? {point} : {})}
}
