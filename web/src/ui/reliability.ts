// EM, degradation (HCI, BTI, any drift) and NVM analysis windows (spec: Reliability analyses).
// One view class, one description per mechanism: options bar, results (model, per-lot lifetimes,
// JEDEC checks with clauses), a main plot and a second plot, both linked to the shared selection.

import {Plot, type Glyph, type Scene} from "../graphs/adapter.ts"
import {probit, sceneKey} from "../graphs/build.ts"
import {catColour, CATEGORICAL, MARKERS, attr, attrOverrides, curveLabel, data, ensureArrays, filterIds, fmt, selection, setSelection, visibleIds} from "../data.ts"
import {store, newId, type LifeWin} from "../store.ts"
import {api} from "../api.ts"
import {app, emit, type WinView} from "./app.ts"
import {h, promptDialog, toast} from "./dom.ts"
import {selectionMenu} from "./selection.ts"

type Opts = Record<string, any>
type Pick = {curve: string; point: number}[]

interface Mech {
  kind: LifeWin["kind"]
  title: string
  help: string
  meas: string[]
  empty: string
  defaults(): Opts
  preset(o: Opts): Opts // the JEDEC (or profile) settings
  bar(o: Opts, set: (p: Opts) => void, view: LifeView): (HTMLElement | string)[]
  results(r: any, el: HTMLElement, view: LifeView): void
  plotA(r: any, view: LifeView): {scene: Scene; picks: Pick[]}
  plotB(r: any, view: LifeView): Promise<{scene: Scene; title: string; tools?: HTMLElement[]}>
  tables(r: any): {title: string; columns: string[]; rows: any[][]}[]
}

const Y = 3.156e7 // s per year

// ------------------------------------------------------------------ small builders

function num(o: Opts, set: (p: Opts) => void, key: string, label: string, step = "any", width = "70px") {
  return h("label", {title: label}, `${label} `, h("input", {type: "number", step, value: o[key] ?? "", style: {width}, "aria-label": label, "data-opt": key,
    onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value; set({[key]: v === "" ? null : Number(v)}) }}))
}
function sel(o: Opts, set: (p: Opts) => void, key: string, label: string, values: [string, string][]) {
  return h("label", {}, `${label} `, h("select", {"aria-label": label, "data-opt": key, onchange: (e: Event) => set({[key]: (e.target as HTMLSelectElement).value})},
    ...values.map(([v, l]) => h("option", {value: v, selected: String(o[key]) === v}, l))))
}
function chk(o: Opts, set: (p: Opts) => void, key: string, label: string) {
  return h("label", {}, h("input", {type: "checkbox", checked: !!o[key], "data-opt": key, onchange: (e: Event) => set({[key]: (e.target as HTMLInputElement).checked})}), ` ${label}`)
}
function kv(pairs: [string, string][]) {
  const el = h("div", {class: "kv"})
  for (const [k, v] of pairs) el.append(h("span", {class: "k"}, k), h("span", {class: "v"}, v))
  return el
}
function table(cols: string[], rows: (string | number | HTMLElement)[][], cls: (i: number) => string = () => "") {
  const t = h("table", {class: "grid"}, h("tr", {}, ...cols.map(c => h("th", {}, c))))
  rows.forEach((r, i) => t.append(h("tr", {class: cls(i)}, ...r.map(c => h("td", {class: typeof c === "number" ? "num" : ""}, typeof c === "number" ? fmt(c) : c)))))
  return t
}
const ci = (c: number[] | null | undefined) => c ? `[${fmt(c[0])}, ${fmt(c[1])}]` : "fixed"
const yrs = (s: number | null) => s === null || s === undefined ? "∞" : s / Y >= 1 ? `${fmt(s / Y)} y` : s >= 3600 ? `${fmt(s / 3600)} h` : `${fmt(s)} s`
function checksBlock(el: HTMLElement, checks: any[]) {
  el.append(h("div", {class: "section"}, "JEDEC compliance"))
  for (const c of checks ?? []) el.append(h("div", {class: "check"}, h("span", {class: `st ${c.status}`}, c.status),
    h("span", {}, c.text, c.clause ? h("span", {class: "muted"}, ` — ${c.clause}${c.provisional ? " (provisional)" : ""}`) : "")))
}
function lotColour(lots: string[], l: string) { return catColour(Math.max(lots.indexOf(l), 0), l) }
const PROB = [0.001, 0.01, 0.05, 0.1, 0.2, 0.5, 0.8, 0.9, 0.99, 0.999]

// ------------------------------------------------------------------ EM

const EM: Mech = {
  kind: "em", title: "EM analysis", help: "em", meas: ["R(t)"],
  empty: "no R(t) curves in the selection: load the EM test plan",
  defaults: () => ({criterion_pct: 10, open_ratio: 10, per_lot: true, fit_n: true, n: 2, fit_Ea: true, Ea: 0.85, jcrit: 0,
    use_j: 1, use_T: 105, lines: 1000, ppm: 100, early: "keep", level: 0.95}),
  preset: o => ({...o, criterion_pct: 10, open_ratio: 10, per_lot: true, early: "keep", level: 0.95}),
  bar: (o, set) => [
    num(o, set, "criterion_pct", "ΔR/R0 %", "1", "55px"), num(o, set, "open_ratio", "open R/R0", "1", "50px"),
    chk(o, set, "per_lot", "per-lot offsets"),
    chk(o, set, "fit_n", "fit n"), o.fit_n ? "" : num(o, set, "n", "n", "0.1", "50px"),
    chk(o, set, "fit_Ea", "fit Ea"), o.fit_Ea ? "" : num(o, set, "Ea", "Ea eV", "0.05", "55px"),
    num(o, set, "jcrit", "jcrit MA/cm²", "0.1", "50px"),
    sel(o, set, "early", "early failures", [["keep", "keep"], ["exclude", "exclude"]]),
    num(o, set, "use_j", "use j MA/cm²", "0.1", "55px"), num(o, set, "use_T", "use T °C", "1", "55px"),
    num(o, set, "lines", "lines", "1", "70px"), num(o, set, "ppm", "ppm", "1", "60px"), num(o, set, "level", "CI level", "0.01", "55px"),
  ],
  results(r, el) {
    const p = r.params
    el.append(h("div", {class: "section"}, "Model: lognormal, common σ, Black's law"),
      kv([["σ", `${fmt(p.sigma.value)} ${ci(p.sigma.ci)}`], ["n", `${fmt(p.n.value)} ${ci(p.n.ci)}${p.n.fitted ? "" : " (fixed)"}`],
        ["Ea", `${fmt(p.Ea.value)} eV ${ci(p.Ea.ci)}${p.Ea.fitted ? "" : " (fixed)"}`], ["reference", `${fmt(r.j_ref)} MA/cm², ${fmt(r.T_ref)} °C`],
        ["material", r.material], ["data", `${r.n} lines, ${r.n_fail} failures, ${r.n - r.n_fail} survivors; ${r.conditions.length} conditions (j, T)`]]))
    for (const w of r.warnings) el.append(h("div", {class: "warn-text"}, w))
    el.append(h("div", {class: "section"}, `Per-lot lifetimes (${r.use.lines} lines, ${r.use.ppm} ppm at ${r.use.j} MA/cm², ${r.use.T} °C)`),
      table(["lot", "n / fail", "factor", "t50 at reference", "CI", "t at use", "CI (Wald)", "CI (likelihood ratio)"],
        r.lots.map((l: any) => [l.lot + (l.lot === r.worst_lot ? " (worst)" : ""), `${l.n} / ${l.n_fail}`, `×${fmt(l.factor)}`,
          `${fmt(l.t50_ref_h)} h`, ci(l.t50_ci), yrs(l.t_use_h * 3600), l.t_use_ci ? `${yrs(l.t_use_ci[0] * 3600)} – ${yrs(l.t_use_ci[1] * 3600)}` : "",
          l.t_use_ci_lr ? `${yrs(l.t_use_ci_lr[0] * 3600)} – ${yrs(l.t_use_ci_lr[1] * 3600)}` : "—"]),
        i => r.lots[i].lot === r.worst_lot ? "failed" : ""))
    checksBlock(el, r.checks)
  },
  plotA(r) {
    const glyphs: Glyph[] = [], legend: {label: string; glyphs: string[]}[] = [], picks: Pick[] = []
    const lots = [...new Set(r.plot.map((p: any) => p.lot))] as string[]
    const conds = [...new Set(r.plot.map((p: any) => `${p.j}|${p.T}`))] as string[]
    r.plot.forEach((p: any, i: number) => {
      const col = lotColour(lots, p.lot), mk = MARKERS[conds.indexOf(`${p.j}|${p.T}`) % MARKERS.length]
      const s = p.ids.map((id: string) => selection.curves.has(id))
      glyphs.push({id: `p${i}`, type: "scatter", data: {x: p.t, y: p.P, label: p.ids.map(curveLabel), size: s.map((b: boolean) => b ? 11 : 6), color: s.map((b: boolean) => b ? "#d62728" : col)},
        props: {marker: mk, fill_color: "@color", line_color: "@color", size: "@size"}, selectable: true, hover: [["line", "@label"], ["t", "@x{0.000g} h"]]})
      picks.push(p.ids.map((id: string) => ({curve: id, point: -1})))
      glyphs.push({id: `f${i}`, type: "line", data: {x: p.fit_t, y: p.fit_P}, props: {line_color: col, line_dash: [5, 3]}})
      legend.push({label: `${p.lot} · ${p.j} MA/cm² · ${p.T} °C (${p.n - p.n_censored}/${p.n})`, glyphs: [`p${i}`, `f${i}`]})
    })
    const scene: Scene = {key: "", glyphs, x: {label: "time to failure (h)", log: true},
      y: {label: "cumulative failure (lognormal scale)", range: [-3.3, 3.3], ticks: {values: PROB.map(probit), labels: PROB.map(f => `${+(f * 100).toPrecision(3)}%`)}},
      legend: {items: legend, location: "bottom_right"}}
    scene.key = sceneKey(scene, app.dark, "em" + r.plot.length)
    return {scene, picks}
  },
  async plotB(r, view) {
    const id = [...selection.curves].find(i => r.rows.some((x: any) => x.id === i))
    const glyphs: Glyph[] = [], marks: Scene["marks"] = []
    let title = "Resistance trace: click a point in the lognormal plot", tools: HTMLElement[] = []
    if (id) {
      await ensureArrays([id])
      const m = data.metas.get(id)!, a = data.arrays.get(id), row = r.rows.find((x: any) => x.id === id)
      if (a) {
        const R = Array.from(a[m.y]), r0 = row.R0
        glyphs.push({id: "c", type: "line", data: {x: Array.from(a[m.x]), y: R.map(v => (v - r0) / r0 * 100)}, props: {line_color: "#0072B2", line_width: 1.5}})
      }
      marks.push({kind: "hline", value: r.criterion_pct, label: `criterion ${r.criterion_pct} %`, colour: "#b25e00"})
      if (row.failed) marks.push({kind: "vline", value: row.t, label: `${row.manual ? "manual" : row.mode} at ${fmt(row.t)} h`})
      title = `${curveLabel(id)} — ${row.failed ? `failed at ${fmt(row.t)} h (${row.manual ? "manual" : row.mode})` : "survivor (censored)"}${row.early ? " · early failure" : ""}`
      tools = overrideTools(view, id, row, "h")
    }
    const scene: Scene = {key: "", glyphs, marks, x: {label: "t (h)"}, y: {label: "ΔR/R0 (%)", log: false, range: [-2, 60]}}
    scene.key = sceneKey(scene, app.dark, "emtrace" + title)
    return {scene, title, tools}
  },
  tables: r => [
    {title: "EM model (lognormal, Black's law)", columns: ["quantity", "value", "CI"],
      rows: [["σ", r.params.sigma.value, r.params.sigma.ci], ["n", r.params.n.value, r.params.n.ci ?? "fixed"], ["Ea (eV)", r.params.Ea.value, r.params.Ea.ci ?? "fixed"]]},
    {title: `EM per-lot lifetimes (${r.use.lines} lines, ${r.use.ppm} ppm, ${r.use.j} MA/cm², ${r.use.T} °C)`, columns: ["lot", "t50 ref (h)", "t at use (h)", "CI Wald (h)", "CI likelihood ratio (h)"],
      rows: r.lots.map((l: any) => [l.lot + (l.lot === r.worst_lot ? " (worst)" : ""), l.t50_ref_h, l.t_use_h, l.t_use_ci, l.t_use_ci_lr ?? ""])},
  ],
}

function overrideTools(view: LifeView, id: string, row: any, unit: string): HTMLElement[] {
  const w = view.win!
  return [
    h("button", {onclick: () => store.dispatch("analysis.override", {win: w.id, id, value: {t: row.auto.t, failed: false}})}, "mark survivor"),
    h("button", {onclick: async () => {
      const v = await promptDialog("Failure time", `Time (${unit})`, String(row.t))
      const t = Number(v)
      if (v !== null && t > 0) store.dispatch("analysis.override", {win: w.id, id, value: {t, failed: true}})
    }}, "set time…"),
    ...(w.overrides[id] ? [h("button", {onclick: () => store.dispatch("analysis.override", {win: w.id, id, value: null})}, "automatic")] : []),
  ]
}

// ------------------------------------------------------------------ degradation

let PROFILES: Record<string, any> = {}
export async function loadProfiles() { try { PROFILES = await api("degradation/profiles") } catch { PROFILES = {} } }

const DEG: Mech = {
  kind: "degradation", title: "Degradation analysis", help: "degradation", meas: [],
  empty: "no drift curves for this profile in the selection: load the HCI or BTI test plan",
  defaults: () => ({profile: "HCI_NMOS", kinetics: "auto", accel: "takeda", criterion: 10, method: "master", per_lot: true,
    use_V: 1.0, use_T: 25, Ea: 0, mission_years: 10, delay_s: null, level: 0.95}),
  preset: o => {
    const p = PROFILES[o.profile] ?? {}
    return {...o, kinetics: p.kinetics ?? "auto", accel: p.accel ?? o.accel, criterion: p.criterion ?? o.criterion, method: "master",
      per_lot: true, level: 0.95, use_V: p.use?.V ?? o.use_V, use_T: p.use?.T ?? o.use_T}
  },
  bar: (o, set) => [
    h("label", {}, "profile ", h("select", {"aria-label": "profile", "data-opt": "profile", onchange: (e: Event) => {
      const k = (e.target as HTMLSelectElement).value
      set(DEG.preset({...o, profile: k}))
    }}, ...Object.entries(PROFILES).map(([k, p]) => h("option", {value: k, selected: k === o.profile}, `${p.label} (${p.standard})`)))),
    sel(o, set, "kinetics", "kinetics", [["auto", "auto (AIC)"], ["power", "power law"], ["saturating", "saturating power"], ["stretched", "stretched exp"], ["log", "log"]]),
    sel(o, set, "accel", "acceleration", [["takeda", "Takeda (1/V)"], ["power", "power law"], ["exponential", "exponential"]]),
    sel(o, set, "method", "fitting", [["master", "global master curve"], ["classic", "classic per device"]]),
    num(o, set, "criterion", `criterion ${PROFILES[o.profile]?.unit ?? ""}`, "any", "55px"),
    chk(o, set, "per_lot", "per-lot offsets"),
    num(o, set, "use_V", "use V", "0.1", "55px"), num(o, set, "use_T", "use T °C", "1", "50px"), num(o, set, "Ea", "Ea eV (fixed)", "0.01", "50px"),
    num(o, set, "mission_years", "mission y", "1", "45px"), num(o, set, "delay_s", "meas. delay s", "any", "60px"), num(o, set, "level", "CI level", "0.01", "50px"),
  ],
  results(r, el) {
    const u = r.unit
    el.append(h("div", {class: "section"}, `${r.profile.label} — ${r.profile.standard}`),
      kv([["monitored", `${r.profile.parameter} (${r.profile.relative ? "relative" : "absolute"} drift), criterion ${r.criterion} ${u}`],
        ["kinetics", `${r.kinetics} (best by AIC: ${r.best_kinetics}; runner-up: ${r.runner_up ?? "—"})`],
        ["acceleration", `${r.accel} on ${r.profile.stress}, reference ${fmt(r.V_ref)} V, ${fmt(r.T_ref)} °C`],
        ["fitting", r.method === "master" ? "global master curve (uses devices that never reach the criterion)" : "classic per device"],
        ["data", `${r.n_devices} devices, ${r.n_reached} reached the criterion; stress ${r.voltages.join(", ")} V`]]))
    el.append(table(["parameter", "value", `CI (${Math.round(r.level * 100)} %)`], Object.entries(r.params).map(([k, p]: [string, any]) => [k, p.value, ci(p.ci)])))
    for (const w of r.warnings) el.append(h("div", {class: "warn-text"}, w))
    el.append(h("div", {class: "section"}, "Kinetics compared"),
      table(["kinetics", "AIC", "ΔAIC", "device scatter", "note"], r.models.map((m: any) => [m.kinetics + (m.kinetics === r.kinetics ? " (used)" : ""), m.aic, m.delta_aic, m.sigma_ln, m.note])))
    const mis = r.use.mission_s / Y
    el.append(h("div", {class: "section"}, `Verdict at use (${r.use.V} V, ${r.use.T} °C)`),
      table(["lot", "n", "factor", "τ at reference", "time to criterion", "CI", `drift after ${fmt(mis)} y`, "extrapolated"],
        r.lots.map((l: any) => [l.lot + (l.lot === r.worst_lot ? " (worst)" : ""), String(l.n), `×${fmt(l.factor)}`, yrs(l.tau_ref_s), yrs(l.t_use_s),
          `${yrs(l.t_use_ci?.[0])} – ${yrs(l.t_use_ci?.[1])}`, `${fmt(l.drift_at_mission)} ${u}`, l.extrapolated_decades > 0 ? `${fmt(l.extrapolated_decades)} decades` : "no"]),
        i => r.lots[i].lot === r.worst_lot ? "failed" : ""))
    if (r.classic) el.append(h("div", {class: "muted"}, `Classic per-device method: acceleration parameter ${fmt(r.classic.p)} ${ci(r.classic.p_ci)}, mean n ${fmt(r.classic.n_mean)}`))
    if (r.recovery) el.append(h("div", {class: "section"}, "Recovery"), kv([["recovered per decade", `${fmt(r.recovery.r_per_decade * 100)} % (± ${fmt(r.recovery.se * 100)}), ${r.recovery.n_devices} devices`],
      ["delay correction", r.delay_correction === 1 ? "none (no measurement delay given)" : `×${fmt(r.delay_correction)}`]]))
    checksBlock(el, r.checks)
  },
  plotA(r) {
    const glyphs: Glyph[] = [], legend: {label: string; glyphs: string[]}[] = [], picks: Pick[] = []
    const Vs = r.voltages as number[]
    Vs.forEach((v, k) => {
      const col = CATEGORICAL[k % CATEGORICAL.length]
      const ds = r.plot.devices.filter((d: any) => d.V === v)
      const keep = (d: any) => d.t.map((t: number, i: number) => [t, d.D[i]]).filter(([t, D]: number[]) => t > 0 && D > 0)
      const pts = ds.map(keep)
      glyphs.push({id: `l${k}`, type: "multi_line", data: {xs: pts.map((p: number[][]) => p.map(q => q[0])), ys: pts.map((p: number[][]) => p.map(q => q[1]))},
        props: {line_color: col, line_alpha: 0.55, line_width: 1}})
      const xs: number[] = [], ys: number[] = [], lab: string[] = [], c: string[] = [], pk: Pick = []
      ds.forEach((d: any, j: number) => { for (const [t, D] of pts[j]) { xs.push(t); ys.push(D); lab.push(curveLabel(d.id)); c.push(selection.curves.has(d.id) ? "#d62728" : col); pk.push({curve: d.id, point: -1}) } })
      glyphs.push({id: `p${k}`, type: "scatter", data: {x: xs, y: ys, label: lab, color: c}, props: {size: 4, fill_color: "@color", line_color: "@color"}, selectable: true, hover: [["device", "@label"], ["t", "@x{0.000g} s"], ["drift", "@y{0.000g}"]]})
      picks.push([], pk)
      const fits = r.plot.fits.filter((f: any) => f.V === v)
      fits.forEach((f: any, j: number) => glyphs.push({id: `f${k}_${j}`, type: "line", data: {x: f.t, y: f.D}, props: {line_color: col, line_dash: [6, 3], line_width: 2}}))
      legend.push({label: `${r.profile.stress} = ${v} V (${ds.length})`, glyphs: [`l${k}`, `p${k}`, ...fits.map((_: any, j: number) => `f${k}_${j}`)]})
    })
    const scene: Scene = {key: "", glyphs, x: {label: "stress time (s)", log: true}, y: {label: `drift (${r.unit})`, log: true},
      marks: [{kind: "hline", value: r.criterion, label: `criterion ${r.criterion} ${r.unit}`, colour: "#b25e00"}], legend: {items: legend, location: "top_left"}}
    scene.key = sceneKey(scene, app.dark, "deg" + Vs.length)
    return {scene, picks}
  },
  async plotB(r) {
    const glyphs: Glyph[] = [], legend: {label: string; glyphs: string[]}[] = []
    const lots = Object.keys(r.plot.accel_line)
    lots.forEach((l, k) => {
      const col = lotColour(lots, l)
      const pts = r.plot.accel.filter((p: any) => p.lot === l || l === "all")
      glyphs.push({id: `a${k}`, type: "scatter", data: {x: pts.map((p: any) => Math.abs(p.V)), y: pts.map((p: any) => p.ttf_s), label: pts.map((p: any) => curveLabel(p.id) + (p.extrapolated ? " (extrapolated)" : "")),
        fill: pts.map((p: any) => p.extrapolated ? "rgba(0,0,0,0)" : col)}, props: {size: 7, line_color: col, fill_color: "@fill"}, hover: [["device", "@label"], ["TTF", "@y{0.000g} s"]]})
      const ln = r.plot.accel_line[l]
      glyphs.push({id: `m${k}`, type: "line", data: {x: ln.V.map(Math.abs), y: ln.tau_s}, props: {line_color: col, line_dash: [6, 3]}})
      legend.push({label: `${l}: per-device TTF (hollow: extrapolated), master-curve τ`, glyphs: [`a${k}`, `m${k}`]})
    })
    const scene: Scene = {key: "", glyphs, x: {label: `|${r.profile.stress}| (V)`}, y: {label: "time to criterion (s)", log: true},
      marks: [{kind: "vline", value: Math.abs(r.use.V), label: `use ${r.use.V} V`, colour: "#b25e00"}], legend: {items: legend, location: "top_right"}}
    scene.key = sceneKey(scene, app.dark, "degacc" + lots.length)
    return {scene, title: "Acceleration: time to criterion vs stress"}
  },
  tables: r => [
    {title: `Degradation ${r.profile.label}: model`, columns: ["parameter", "value", "CI"], rows: Object.entries(r.params).map(([k, p]: [string, any]) => [k, p.value, p.ci ?? ""])},
    {title: `Degradation ${r.profile.label}: verdict at ${r.use.V} V, ${r.use.T} °C`, columns: ["lot", "time to criterion (s)", "CI (s)", `drift after mission (${r.unit})`],
      rows: r.lots.map((l: any) => [l.lot + (l.lot === r.worst_lot ? " (worst)" : ""), l.t_use_s, l.t_use_ci, l.drift_at_mission])},
  ],
}

// ------------------------------------------------------------------ NVM

const NVM: Mech = {
  kind: "nvm", title: "NVM endurance and retention", help: "nvm", meas: ["Vt(cycles)", "Vt(bake)"],
  empty: "no NVM curves (cycles or bake time) in the selection: load the NVM test plan",
  defaults: () => ({read_mode: "voltage", window_min: 3.0, shift_max: 0.5, use_T: 85, target_years: 10, level: 0.95}),
  preset: o => ({...o, target_years: 10, level: 0.95}),
  bar: (o, set) => [
    sel(o, set, "read_mode", "read", [["voltage", "voltage (differences)"], ["current", "current / resistance (log ratios)"]]),
    num(o, set, "window_min", "window limit", "0.1", "55px"), num(o, set, "shift_max", "retention shift V", "0.05", "55px"),
    num(o, set, "use_T", "use T °C", "1", "50px"), num(o, set, "target_years", "target y", "1", "45px"), num(o, set, "level", "CI level", "0.01", "50px"),
  ],
  results(r, el) {
    const e = r.endurance, t = r.retention
    if (e) {
      el.append(h("div", {class: "section"}, `Endurance — ${e.n_cells} cells, window = ${e.high} − ${e.low ?? "0"} (${e.metric})`),
        kv([["closure", `${fmt(e.closure_per_decade)} per decade ${ci(e.closure_ci)}`],
          ["per state", Object.entries(e.state_slope_per_decade).map(([s, v]) => `${s} ${fmt(v as number)}/decade`).join(" · ")],
          ["window at 1 cycle", fmt(e.window_at_1)],
          ["endurance limit", e.limit ? `${fmt(e.limit.cycles)} cycles — ${e.limit.label}` : "window does not close"],
          ["odd vs even", e.parity ? `final window Δ ${fmt(e.parity.final_window.diff)} (Welch p = ${fmt(e.parity.final_window.p)}), closure Δ ${fmt(e.parity.closure.diff)} (p = ${fmt(e.parity.closure.p)})` : "no parity attribute"]]))
      const cp = e.checkpoints.filter((_: any, i: number) => i % Math.ceil(e.checkpoints.length / 8) === 0 || i === e.checkpoints.length - 1)
      el.append(table(["cycles", ...e.states.map((s: string) => `${s} mean`), "window mean", "window min", "fail bits"],
        cp.map((c: any) => [c.cycles, ...e.states.map((s: string) => c[s].mean), c.window.mean, c.window.min, String(c.fail_bits)])))
      const map = h("div", {class: "nvm-map", style: {gridTemplateColumns: `repeat(${Math.max(...e.map.map((m: any) => m.col)) + 1}, 28px)`}})
      for (const m of e.map) map.append(h("div", {class: m.fail ? "fail" : "", title: `cell ${m.cell}: final window ${fmt(m.window)}`,
        style: {gridRow: String(m.row + 1), gridColumn: String(m.col + 1), background: `hsl(${Math.round(120 * Math.max(0, Math.min(1, (m.window - e.window_min) / Math.max(e.window_at_1 - e.window_min, 1e-9))))},60%,${app.dark ? 35 : 75}%)`},
        onclick: () => setSelection([m.id], null, "nvm-map")}, String(m.cell)))
      el.append(h("div", {class: "muted"}, "Array map: final window per cell, green at the fresh window, red at the limit (outlined: below the limit; click a cell to select it)"), map)
    }
    if (t) {
      el.append(h("div", {class: "section"}, `Retention — ${t.n_cells} cells, ${t.direction}`),
        kv([["model", "Vt = V0 − a·log10(1 + k(T)·t), Arrhenius k(T)"], ["a", `${fmt(t.a_V_per_decade)} V/decade ${ci(t.a_ci)}`],
          ["Ea", `${fmt(t.Ea.value)} eV ${ci(t.Ea.ci)}`], [`at ${t.use_T} °C`, `${yrs(t.t_use_h * 3600)} to a ${t.shift_max} V shift (CI ${yrs(t.t_use_ci_h[0] * 3600)} – ${yrs(t.t_use_ci_h[1] * 3600)})`],
          ["verdict", t.meets_target ? `meets ${fmt(t.target_h / 8766)} years` : `does not meet ${fmt(t.target_h / 8766)} years`]]),
        table(["bake T (°C)", "ln k", "time to criterion (h)", "model (h)"], t.arrhenius.map((a: any) => [a.T, a.ln_k, a.t_crit_h, a.t_crit_model_h])))
      if (t.cycled_vs_fresh) el.append(table(["history", "t at use (h)", "Ea"], Object.entries(t.cycled_vs_fresh).map(([k, v]: [string, any]) => [k, v.t_use_h, v.Ea.value])))
    }
    for (const w of r.warnings) el.append(h("div", {class: "warn-text"}, w))
    checksBlock(el, r.checks)
  },
  plotA(r) {
    const glyphs: Glyph[] = [], legend: {label: string; glyphs: string[]}[] = [], picks: Pick[] = []
    const e = r.endurance
    if (e) e.states.forEach((s: string, k: number) => {
      const col = CATEGORICAL[k % CATEGORICAL.length]
      glyphs.push({id: `s${k}`, type: "multi_line", data: {xs: e.curves.map((c: any) => c.cycles), ys: e.curves.map((c: any) => c[s])}, props: {line_color: col, line_alpha: 0.6}})
      const xs: number[] = [], ys: number[] = [], lab: string[] = [], cc: string[] = [], pk: Pick = []
      for (const c of e.curves) c.cycles.forEach((n: number, i: number) => { xs.push(n); ys.push(c[s][i]); lab.push(`cell ${c.cell} (${c.parity})`); cc.push(selection.curves.has(c.id) ? "#d62728" : col); pk.push({curve: c.id, point: -1}) })
      glyphs.push({id: `p${k}`, type: "scatter", data: {x: xs, y: ys, label: lab, color: cc}, props: {size: 4, fill_color: "@color", line_color: "@color"}, selectable: true, hover: [["cell", "@label"], ["cycles", "@x{0.000g}"], [s, "@y{0.000}"]]})
      picks.push([], pk)
      legend.push({label: s, glyphs: [`s${k}`, `p${k}`]})
    })
    const scene: Scene = {key: "", glyphs, x: {label: "cycles", log: true}, y: {label: "level (V)"}, legend: {items: legend, location: "right"}}
    scene.key = sceneKey(scene, app.dark, "nvmend" + (e?.states.length ?? 0))
    return {scene, picks}
  },
  async plotB(r) {
    const glyphs: Glyph[] = [], legend: {label: string; glyphs: string[]}[] = []
    const t = r.retention
    if (t) {
      const Ts = [...t.temperatures, t.use_T]
      Ts.forEach((T: number, k: number) => {
        const col = CATEGORICAL[k % CATEGORICAL.length]
        const cs = t.curves.filter((c: any) => c.T === T)
        const ids: string[] = []
        if (cs.length) {
          glyphs.push({id: `c${k}`, type: "multi_line", data: {xs: cs.map((c: any) => c.t), ys: cs.map((c: any) => c.shift)}, props: {line_color: col, line_alpha: 0.5}})
          ids.push(`c${k}`)
        }
        const f = t.fit_lines.find((l: any) => l.T === T)
        if (f) { glyphs.push({id: `f${k}`, type: "line", data: {x: f.t, y: f.shift}, props: {line_color: col, line_width: 2, line_dash: [6, 3]}}); ids.push(`f${k}`) }
        legend.push({label: `${T} °C${k === Ts.length - 1 ? " (use, model)" : ""}`, glyphs: ids})
      })
    }
    const scene: Scene = {key: "", glyphs, x: {label: "bake time (h)", log: true}, y: {label: "|ΔVt| (V)", range: t ? [-0.05, Math.max(t.shift_max * 1.6, 0.1)] : undefined},
      marks: t ? [{kind: "hline", value: t.shift_max, label: `criterion ${t.shift_max} V`, colour: "#b25e00"}, {kind: "vline", value: t.target_h, label: `${fmt(t.target_h / 8766)} y`}] : [],
      legend: {items: legend, location: "top_left"}}
    scene.key = sceneKey(scene, app.dark, "nvmret" + (t?.temperatures.length ?? 0))
    return {scene, title: t ? "Retention: shift vs bake time, Arrhenius model per temperature" : "Retention: no bake curves in the selection"}
  },
  tables: r => [
    ...(r.endurance ? [{title: "NVM endurance", columns: ["quantity", "value"], rows: [["closure per decade", r.endurance.closure_per_decade], ["endurance limit (cycles)", r.endurance.limit ? `${fmt(r.endurance.limit.cycles)} — ${r.endurance.limit.label}` : "—"],
      ["fail bits at last checkpoint", r.endurance.checkpoints.at(-1).fail_bits]]}] : []),
    ...(r.retention ? [{title: "NVM retention", columns: ["quantity", "value", "CI"], rows: [["Ea (eV)", r.retention.Ea.value, r.retention.Ea.ci], [`time to ${r.retention.shift_max} V at ${r.retention.use_T} °C (h)`, r.retention.t_use_h, r.retention.t_use_ci_h]]}] : []),
  ],
}

export const MECHS: Record<LifeWin["kind"], Mech> = {em: EM, degradation: DEG, nvm: NVM}

// ------------------------------------------------------------------ the view

export function lifeCurves(w: LifeWin): string[] {
  const base = filterIds(visibleIds().filter(id => !store.doc.hidden[id]), w.selection)
  const mech = MECHS[w.kind]
  if (w.kind === "degradation") {
    const p = PROFILES[w.options.profile] ?? {}
    return base.filter(id => (!p.meas || attr(id, "meas") === p.meas) && (!p.device || attr(id, "type") === p.device))
  }
  return base.filter(id => mech.meas.includes(attr(id, "meas")))
}

export class LifeView implements WinView {
  id: string
  element: HTMLElement
  bar: HTMLElement
  results: HTMLElement
  a: Plot
  b: Plot
  res: any = null
  sig = ""
  status = ""
  pending = false
  picks: Pick[] = []
  mech: Mech

  constructor(win: LifeWin) {
    this.id = win.id
    this.mech = MECHS[win.kind]
    this.bar = h("div", {class: "graph-head life-bar"})
    this.results = h("div", {class: "life-results", style: {padding: "6px 8px", gridRow: "1 / 3", gridColumn: "2", overflow: "auto"}})
    const ca = h("div", {}, h("div", {class: "plot"})), cb = h("div", {}, h("div", {class: "plot"}))
    const grid = h("div", {class: "split", style: {gridTemplateColumns: "1.25fr 1fr", gridTemplateRows: "1.4fr 1fr"}}, ca, this.results, cb)
    this.element = h("div", {class: "pane graph", "data-window": win.id, "data-kind": win.kind}, this.bar, h("div", {style: {flex: "1", minHeight: "0"}}, grid))
    const onMove = (x: number | null, y: number | null, y2: number | null) => { app.cursor = {x, y, y2}; emit("cursor") }
    this.a = new Plot(ca.firstChild as HTMLElement, {onSelect: (g, idx, op) => this.onPick(g, idx, op), onMove}, {dark: app.dark})
    this.b = new Plot(cb.firstChild as HTMLElement, {onMove}, {dark: app.dark})
    this.element.addEventListener("pointerdown", () => { if (app.activeWin !== this.id) { app.activeWin = this.id; emit("active") } }, true)
    this.element.addEventListener("contextmenu", e => { e.preventDefault(); e.stopPropagation(); selectionMenu(e.clientX, e.clientY, lifeCurves(this.win!)) }, true)
  }

  get win() { return store.doc.windows[this.id] as LifeWin | undefined }

  update() {
    if (this.pending) return
    this.pending = true
    requestAnimationFrame(() => { this.pending = false; this.render() })
  }

  private async compute(w: LifeWin) {
    if (w.kind === "degradation" && !Object.keys(PROFILES).length) await loadProfiles()
    const ids = lifeCurves(w).filter(id => !store.doc.excluded[id])
    const ex: Record<string, number[]> = {}
    for (const id of ids) if (store.doc.excludedPoints[id]) ex[id] = store.doc.excludedPoints[id]
    const attrs = attrOverrides(ids)
    const sig = JSON.stringify([ids, ex, w.options, w.overrides, attrs])
    if (sig === this.sig) return
    this.sig = sig
    if (!ids.length) { this.res = null; this.status = this.mech.empty; return }
    this.status = "fitting…"
    this.renderBar(w)
    const opts: Opts = {...w.options, overrides: w.overrides}
    if (w.kind === "degradation") opts.mission_s = (w.options.mission_years ?? 10) * Y
    try {
      const r = await api(`ws/${data.session}/${w.kind}`, {ids, excluded_points: ex, options: opts, attrs}, {job: `${this.mech.title}`})
      if (this.sig !== sig) return
      if (r.error) { this.status = r.error; this.res = null; return }
      this.res = r
      this.status = w.kind === "em" ? `${r.n} lines, ${r.n_fail} failures` : w.kind === "degradation" ? `${r.n_devices} devices` : `${r.endurance?.n_cells ?? 0} endurance cells, ${r.retention?.n_cells ?? 0} retention cells`
      app.warnings = (r.checks ?? []).filter((c: any) => c.status === "warning").map((c: any) => c.text)
      emit("warnings")
    } catch (e) {
      this.status = `error: ${(e as Error).message}`
      toast(`${this.mech.title} failed: ${(e as Error).message}`, "error")
    }
  }

  private async render() {
    const w = this.win
    if (!w) return
    await this.compute(w)
    this.renderBar(w)
    this.results.innerHTML = ""
    if (!this.res) this.results.append(h("p", {class: "muted"}, this.status))
    else this.mech.results(this.res, this.results, this)
    const A = this.res ? this.mech.plotA(this.res, this) : {scene: {key: "empty", glyphs: [], x: {label: ""}, y: {label: ""}} as Scene, picks: []}
    this.picks = A.picks
    await this.a.render(A.scene, {dark: app.dark})
    if (this.res) {
      const B = await this.mech.plotB(this.res, this)
      await this.b.render(B.scene, {dark: app.dark})
      const cell = this.b.el.parentElement as HTMLElement
      let cap = cell.querySelector(".ptitle") as HTMLElement | null
      if (!cap) { cap = h("div", {class: "ptitle", style: {position: "absolute", top: "0", left: "60px", right: "60px", zIndex: "5", fontSize: "11px"}}); cell.append(cap) }
      cap.innerHTML = ""
      cap.append(B.title, " ", ...(B.tools ?? []))
    }
  }

  private renderBar(w: LifeWin) {
    const set = (p: Opts) => store.dispatch("window.set", {id: w.id, patch: {options: {...w.options, ...p}}})
    this.bar.innerHTML = ""
    this.bar.append(h("b", {}, this.mech.title), ...this.mech.bar(w.options, set, this),
      h("button", {title: "Apply the JEDEC settings", "data-action": "jedec-preset", onclick: () => set(this.mech.preset(w.options))}, "JEDEC preset"),
      h("span", {class: "muted", "data-status": "analysis"}, this.status))
  }

  private onPick(glyph: string, idx: number[], op: any) {
    const k = Number(glyph.slice(1))
    const pk = glyph.startsWith("p") ? (this.mech.kind === "em" ? this.picks[k] : this.picks[2 * k + 1]) : undefined
    if (!pk) return
    setSelection(idx.map(i => pk[i]?.curve).filter(Boolean), null, this.id, op)
  }

  pictureParts() { return [this.a, this.b].map(plot => ({plot})) }

  async png() {
    const out: {title: string; blob: Blob}[] = []
    const a = await this.a.png(), b = await this.b.png()
    if (a) out.push({title: `${this.mech.title} — main plot`, blob: a})
    if (b) out.push({title: `${this.mech.title} — second plot`, blob: b})
    return out
  }

  tables() { return this.res ? this.mech.tables(this.res) : [] }
  checks() { return this.res?.checks ?? [] }

  dispose() { this.a.dispose(); this.b.dispose() }
}

export function newLifeWin(kind: LifeWin["kind"], sel: string): LifeWin {
  const m = MECHS[kind]
  const def: Record<string, string> = {em: "meas=R(t)", degradation: "", nvm: "test_plan=NVM"}
  return {id: newId(kind[0].toUpperCase()), kind, title: m.title, selection: sel || def[kind], options: m.defaults(), overrides: {}}
}

export function newDegradationWin(sel: string, profile: string): LifeWin {
  const w = newLifeWin("degradation", sel)
  const p = PROFILES[profile]
  w.options = DEG.preset({...w.options, profile})
  w.title = `Degradation — ${p?.label ?? profile}`
  if (!sel && p?.meas) w.selection = `meas=${p.meas}`
  return w
}
