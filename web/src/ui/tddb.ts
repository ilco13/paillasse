// TDDB analysis window (REQ-TDDB-001..012): Weibull plot per lot and voltage with the fitted
// common-β model, acceleration models side by side, per-lot offsets with lifetimes at use, the
// worst lot highlighted, JEDEC checks with their clauses, and a detector trace per device.

import {Plot, type Glyph, type Scene} from "../graphs/adapter.ts"
import {probit, sceneKey} from "../graphs/build.ts"
import {catColour, MARKERS, attrOverrides, curveLabel, data, ensureArrays, filterIds, fmt, selection, setSelection, visibleIds} from "../data.ts"
import {store, newId, type TddbWin} from "../store.ts"
import {api} from "../api.ts"
import {app, emit, type WinView} from "./app.ts"
import {h, toast} from "./dom.ts"
import {selectionMenu} from "./selection.ts"

export function tddbCurves(w: TddbWin): string[] {
  const base = visibleIds().filter(id => !store.doc.hidden[id])
  return filterIds(base, w.selection).filter(id => ["I(t)", "V(t)", "I(V) ramp"].includes(data.metas.get(id)?.attrs.meas))
}

/** Devices per status: initial failure, jump, drop (fuse), jump then drop, censored. */
export function statusText(r: any): string {
  const c = r.status_counts ?? {}
  const parts = [["jump", "jump"], ["drop", "drop (fuse)"], ["jump then drop", "jump then fuse"], ["censored", "censored at the end of the record"], ["initial", `initial (${r.initial ?? ""})`]]
    .filter(([k]) => c[k]).map(([k, l]) => `${c[k]} ${l}`)
  return parts.join(" · ") || "—"
}

export class TddbView implements WinView {
  id: string
  element: HTMLElement
  bar: HTMLElement
  results: HTMLElement
  weibull: Plot
  trace: Plot
  res: any = null
  sig = ""
  status = ""
  pending = false
  pick: {curve: string; point: number}[][] = []

  constructor(win: TddbWin) {
    this.id = win.id
    this.bar = h("div", {class: "graph-head"})
    this.results = h("div", {style: {padding: "6px 8px", gridRow: "1 / 3", gridColumn: "2"}})
    const wcell = h("div", {}, h("div", {class: "plot"}))
    const tcell = h("div", {}, h("div", {class: "plot"}))
    const grid = h("div", {class: "split", style: {gridTemplateColumns: "1.25fr 1fr", gridTemplateRows: "1.4fr 1fr"}}, wcell, this.results, tcell)
    this.element = h("div", {class: "pane graph", "data-window": win.id}, this.bar, h("div", {style: {flex: "1", minHeight: "0"}}, grid))
    const onMove = (x: number | null, y: number | null, y2: number | null) => { app.cursor = {x, y, y2}; emit("cursor") }
    this.weibull = new Plot(wcell.firstChild as HTMLElement, {onSelect: (g, idx, op) => this.onPick(g, idx, op), onMove}, {dark: app.dark})
    this.trace = new Plot(tcell.firstChild as HTMLElement, {onMove}, {dark: app.dark})
    this.element.addEventListener("pointerdown", () => { if (app.activeWin !== this.id) { app.activeWin = this.id; emit("active") } }, true)
    this.element.addEventListener("contextmenu", e => { e.preventDefault(); selectionMenu(e.clientX, e.clientY, tddbCurves(this.win!)) })
  }

  get win() { return store.doc.windows[this.id] as TddbWin | undefined }

  update() {
    if (this.pending) return
    this.pending = true
    requestAnimationFrame(() => { this.pending = false; this.render() })
  }

  private async compute(w: TddbWin) {
    const ids = tddbCurves(w).filter(id => !store.doc.excluded[id])
    const ex: Record<string, number[]> = {}
    for (const id of ids) if (store.doc.excludedPoints[id]) ex[id] = store.doc.excludedPoints[id]
    const sig = JSON.stringify([ids, ex, w.options, w.overrides])
    if (sig === this.sig) return
    this.sig = sig
    if (!ids.length) { this.res = null; this.status = "no I(t), V(t) or I(V) ramp curves in the selection: load a TDDB or RAMP test plan"; return }
    this.status = "fitting…"
    this.renderBar(w)
    try {
      const r = await api(`ws/${data.session}/tddb`, {ids, excluded_points: ex, options: {...w.options, overrides: w.overrides}, attrs: attrOverrides(ids)}, {job: "TDDB fit"})
      if (this.sig !== sig) return
      if (r.error) { this.status = r.error; this.res = null; return }
      this.res = r
      this.status = `${r.n} devices, ${r.n_fail} failures`
      app.warnings = r.checks.filter((c: any) => c.status === "warning").map((c: any) => c.text)
      emit("warnings")
    } catch (e) {
      this.status = `error: ${(e as Error).message}`
      toast(`TDDB analysis failed: ${(e as Error).message}`, "error")
    }
  }

  private async render() {
    const w = this.win
    if (!w) return
    await this.compute(w)
    this.renderBar(w)
    this.renderResults(w)
    await this.renderWeibull()
    await this.renderTrace()
  }

  private renderBar(w: TddbWin) {
    const o = w.options
    const set = (patch: Partial<TddbWin["options"]>) => store.dispatch("window.set", {id: w.id, patch: {options: {...o, ...patch}}})
    const num = (label: string, key: "use_V" | "use_area" | "ppm" | "level", step: string) => h("label", {}, `${label} `,
      h("input", {type: "number", step, value: String(o[key]), style: {width: "80px"}, "aria-label": label,
        onchange: (e: Event) => set({[key]: Number((e.target as HTMLInputElement).value)} as any)}))
    this.bar.innerHTML = ""
    this.bar.append(
      h("b", {}, "TDDB"),
      h("label", {}, "acceleration ", h("select", {"aria-label": "acceleration model", onchange: (e: Event) => set({accel: (e.target as HTMLSelectElement).value})},
        ...["exponential", "power", "1/V"].map(a => h("option", {value: a, selected: a === o.accel}, a)))),
      h("label", {}, h("input", {type: "checkbox", checked: o.per_lot, onchange: (e: Event) => set({per_lot: (e.target as HTMLInputElement).checked})}), " per-lot offsets"),
      h("label", {title: "Devices already broken at the first point are not wear-out: by default they are reported and left out of the fit"},
        h("input", {type: "checkbox", "aria-label": "initial failures in the fit", checked: o.initial === "include", onchange: (e: Event) => set({initial: (e.target as HTMLInputElement).checked ? "include" : "exclude"})}), " initial failures in fit"),
      ...(this.res?.mode && this.res.mode !== "CVS" ? [] : [num("use V", "use_V", "0.1"),
        // empty: the reference temperature (only used when the data hold several temperatures)
        h("label", {title: "Use temperature: used when the selection holds several stress temperatures (Arrhenius Ea is then fitted)"}, "use °C ",
          h("input", {type: "number", step: "5", value: o.use_T ?? "", placeholder: "T ref", style: {width: "70px"}, "aria-label": "use °C",
            onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value; set({use_T: v === "" ? null : Number(v)}) }}))]),
      ...(this.res?.mode === "RAMP" ? [] : [num("area cm²", "use_area", "0.01")]), num("ppm", "ppm", "1"), num("CI level", "level", "0.01"),
      h("button", {title: "Apply the JEDEC settings", onclick: () => set({accel: "exponential", per_lot: true, level: 0.95})}, "JEDEC preset"),
      h("span", {class: "muted"}, this.status))
  }

  private renderResults(w: TddbWin) {
    const r = this.res
    const el = this.results
    el.innerHTML = ""
    if (!r) { el.append(h("p", {class: "muted"}, this.status)); return }
    const lvl = `${Math.round(r.level * 100)} %`
    el.append(h("div", {class: "section"}, "Model"),
      h("div", {class: "kv"},
        h("span", {class: "k"}, "Stress"), h("span", {class: "v"}, {CVS: "constant voltage (CVS)", CCS: "constant current (CCS)", RAMP: "voltage ramps: breakdown voltage"}[r.mode as string] ?? r.mode),
        h("span", {class: "k"}, "Distribution"), h("span", {class: "v"}, "Weibull, common β"),
        h("span", {class: "k"}, "β"), h("span", {class: "v"}, `${fmt(r.beta)}  [${fmt(r.beta_ci[0])}, ${fmt(r.beta_ci[1])}] Wald · [${fmt(r.beta_ci_lr[0])}, ${fmt(r.beta_ci_lr[1])}] LR (${lvl})`),
        h("span", {class: "k"}, "Acceleration"), h("span", {class: "v"}, r.accel_param ? `${r.accel} ${r.accel_param.name} = ${fmt(r.accel_param.value)} [${fmt(r.accel_param.ci[0])}, ${fmt(r.accel_param.ci[1])}]` : "single stress"),
        h("span", {class: "k"}, "V ref"), h("span", {class: "v"}, `${fmt(r.V_ref)} V`),
        h("span", {class: "k"}, "Temperature"), h("span", {class: "v", "data-ea": ""}, r.Ea
          ? `Arrhenius Ea = ${fmt(r.Ea.value)} eV [${fmt(r.Ea.ci[0])}, ${fmt(r.Ea.ci[1])}], T ref ${fmt(r.T_ref)} °C (${(r.temperatures ?? []).join(", ")} °C)`
          : (r.temperatures ?? []).length ? `one stress temperature, ${r.temperatures[0]} °C: no temperature acceleration` : "not given"),
        h("span", {class: "k"}, "Area"), h("span", {class: "v"}, r.area_fitted
          ? `Poisson scaling with each device's area (${r.areas.join(", ")} cm²), reference ${fmt(r.area_ref_cm2)} cm²`
          : `${fmt(r.use.area_test_cm2)} cm² tested`),
        h("span", {class: "k"}, "Data"), h("span", {class: "v"}, `${r.n} devices, ${r.n_fail} failures, ${r.n - r.n_fail} censored; voltages ${r.voltages.join(", ")} V`),
        h("span", {class: "k"}, "Status"), h("span", {class: "v", "data-status": ""}, statusText(r))))
    for (const wv of r.warnings) el.append(h("div", {class: "warn-text"}, wv))
    const mt = h("table", {class: "grid"}, h("tr", {}, ...["acceleration", "AIC", "ΔAIC", "β", "parameter"].map(c => h("th", {}, c))))
    for (const m of r.models) mt.append(h("tr", {class: m.accel === r.accel ? "sel" : ""}, h("td", {}, m.accel + (m.accel === r.best_model ? " (best)" : m.accel === r.runner_up ? " (runner-up)" : "")),
      h("td", {class: "num"}, fmt(m.aic, 6)), h("td", {class: "num"}, fmt(m.delta_aic, 3)), h("td", {class: "num"}, fmt(m.beta)), h("td", {class: "num"}, m.param === null ? "—" : `${m.param_name} ${fmt(m.param)}`)))
    el.append(h("div", {class: "section"}, "Acceleration models, side by side"), mt)
    const ramp = r.mode === "RAMP", ccs = r.mode === "CCS"
    const useHead = ramp ? `VBD at ${r.use.ppm} ppm` : `t at use (${r.use.ppm} ppm, ${r.use.V} V${r.use.T != null ? `, ${r.use.T} °C` : ""}, ${r.use.area_cm2} cm²)`
    const lt = h("table", {class: "grid"}, h("tr", {}, ...["lot", "n / fail", "factor", `factor CI`, ramp ? "VBD63 (V)" : "η at V ref (s)", ...(ccs ? ["Qbd63 (C/cm²)"] : []), useHead, "CI (Wald)", "CI (likelihood ratio)"].map(c => h("th", {}, c))))
    for (const l of r.lots) lt.append(h("tr", {class: l.lot === r.worst_lot ? "failed" : ""}, h("td", {}, l.lot + (l.lot === r.worst_lot ? " (worst)" : "")),
      h("td", {}, `${l.n} / ${l.n_fail}`), h("td", {class: "num"}, `×${fmt(l.factor)}`), h("td", {class: "num"}, `${fmt(l.factor_ci[0])} – ${fmt(l.factor_ci[1])}`),
      h("td", {class: "num"}, fmt(l.eta_at_Vref_s)), ...(ccs ? [h("td", {class: "num"}, fmt(l.Qbd63_C_cm2))] : []),
      h("td", {class: "num"}, ramp ? `${fmt(l.t_use_s)} V` : `${fmt(l.t_use_s)} s (${fmt(l.t_use_s / 3.156e7)} y)`),
      h("td", {class: "num"}, `${fmt(l.t_use_ci[0])} – ${fmt(l.t_use_ci[1])} ${r.unit}`),
      h("td", {class: "num", "data-col": "lr"}, l.t_use_ci_lr ? `${fmt(l.t_use_ci_lr[0])} – ${fmt(l.t_use_ci_lr[1])} ${r.unit}` : "—")))
    el.append(h("div", {class: "section"}, "Per-lot offsets and lifetimes"), lt)
    el.append(h("div", {class: "section"}, "JEDEC compliance"))
    for (const c of r.checks) el.append(h("div", {class: "check"}, h("span", {class: `st ${c.status}`}, c.status),
      h("span", {}, c.text, c.clause ? h("span", {class: "muted"}, ` — ${c.clause}${c.provisional ? " (provisional)" : ""}`) : "")))
  }

  private async renderWeibull() {
    const r = this.res
    const glyphs: Glyph[] = []
    const legend: {label: string; glyphs: string[]}[] = []
    this.pick = []
    if (r) {
      const lots = [...new Set(r.plot.map((p: any) => p.lot))] as string[]
      const volts = [...new Set(r.plot.map((p: any) => p.V))] as number[]
      const many = r.plot.length > 12  // temperatures × areas × voltages: one legend entry per lot
      const perLot = new Map<string, string[]>()
      const cond = (p: any) => [r.mode === "CVS" ? `${p.V} V` : r.mode === "CCS" ? `${p.V} A/cm²` : `${p.V} V/s`,
        ...(p.T != null ? [`${p.T} °C`] : []), ...(p.area != null ? [`${p.area} cm²`] : [])].join(" · ")
      r.plot.forEach((p: any, i: number) => {
        const col = catColour(lots.indexOf(p.lot), p.lot)
        const mk = MARKERS[volts.indexOf(p.V) % MARKERS.length]
        const sel = p.ids.map((id: string) => selection.curves.has(id))
        glyphs.push({id: `p${i}`, type: "scatter", data: {x: p.t, y: p.W, label: p.ids.map(curveLabel), size: sel.map((s: boolean) => s ? 11 : 6),
          color: sel.map((s: boolean) => s ? "#d62728" : col)}, props: {marker: mk, fill_color: "@color", line_color: "@color", size: "@size"},
          selectable: true, hover: [["device", "@label"], ["condition", cond(p)], [r.mode === "RAMP" ? "VBD" : "t", `@x{0.000g} ${r.unit}`]]})
        this.pick.push(p.ids.map((id: string) => ({curve: id, point: -1})))
        glyphs.push({id: `f${i}`, type: "line", data: {x: p.fit_t, y: p.fit_W}, props: {line_color: col, line_dash: [5, 3]}})
        if (many) perLot.set(p.lot, [...(perLot.get(p.lot) ?? []), `p${i}`, `f${i}`])
        else legend.push({label: `${p.lot} · ${cond(p)} (${p.n - p.n_censored}/${p.n})`, glyphs: [`p${i}`, `f${i}`]})
      })
      for (const [lot, ids] of perLot) legend.push({label: `${lot} (${r.plot.filter((p: any) => p.lot === lot).length} conditions)`, glyphs: ids})
    }
    const F = [0.001, 0.01, 0.05, 0.1, 0.2, 0.5, 0.632, 0.9, 0.99, 0.999]
    const scene: Scene = {key: "", glyphs, x: {label: r?.mode === "RAMP" ? "breakdown voltage (V)" : "time to breakdown (s)", log: true},
      y: {label: "cumulative failure (Weibull scale)", ticks: {values: F.map(f => Math.log(-Math.log(1 - f))), labels: F.map(f => `${+(f * 100).toPrecision(3)}%`)}, range: [-7.5, 2.2]},
      legend: {items: legend, location: "top_left"}}
    scene.key = sceneKey(scene, app.dark, "weibull" + (r ? r.plot.length + r.mode : 0))
    void probit
    await this.weibull.render(scene, {dark: app.dark})
  }

  private async renderTrace() {
    const r = this.res
    const id = [...selection.curves].find(i => r?.rows?.some((x: any) => x.id === i))
    const glyphs: Glyph[] = []
    let title = "Detector trace: click a point in the Weibull plot"
    const marks: Scene["marks"] = []
    if (id) {
      await ensureArrays([id])
      const m = data.metas.get(id)!
      const a = data.arrays.get(id)
      const row = r.rows.find((x: any) => x.id === id)
      if (a) {
        const y = Array.from(a[m.y]).map(Math.abs)
        glyphs.push({id: "c", type: "line", data: {x: Array.from(a[m.x]), y}, props: {line_color: "#0072B2", line_width: 1.5}})
      }
      if (row?.failed) marks.push({kind: "vline", value: row.t, label: `${row.criterion}${row.manual ? " (manual)" : ""} at ${fmt(row.t)} ${r.unit}`})
      if (row?.fuse_t) marks.push({kind: "vline", value: row.fuse_t, label: `fuse (drop) at ${fmt(row.fuse_t)} ${r.unit}`})
      const st = row?.status === "initial" ? `initial failure (broken at the first point)${row.in_fit ? "" : ", left out of the fit"}`
        : row?.failed ? `breakdown at ${fmt(row.t)} ${r.unit}${row.Qbd ? ` (Qbd ${fmt(row.Qbd)} C/cm²)` : ""} by ${row.criterion} (fired: ${(row.criteria_fired ?? []).join(", ")}) — ${row.status ?? ""}`
        : `censored at ${fmt(row?.t)} ${r.unit} (no breakdown before the end of the record)`
      title = `${curveLabel(id)} — ${st}`
    }
    const m = id ? data.metas.get(id) : undefined
    const scene: Scene = {key: "", glyphs, marks, x: {label: m ? `${m.x} (${m.units[m.x]})` : "t (s)", log: m?.x === "t"}, y: {label: m ? `|${m.y}| (${m.units[m.y]})` : "I (A)", log: m?.y !== "V"}}
    scene.key = sceneKey(scene, app.dark, "trace" + title)
    await this.trace.render(scene, {dark: app.dark})
    const cell = (this.trace.el.parentElement as HTMLElement)
    let cap = cell.querySelector(".ptitle") as HTMLElement | null
    if (!cap) { cap = h("div", {class: "ptitle", style: {position: "absolute", top: "0", left: "60px", right: "60px", zIndex: "5", fontSize: "11px"}}); cell.append(cap) }
    cap.innerHTML = ""
    cap.append(title)
    if (id && r) {
      const w = this.win!
      const row = r.rows.find((x: any) => x.id === id)
      cap.append(" ", h("button", {onclick: () => store.dispatch("tddb.override", {win: w.id, id, value: {t: row.auto.t, failed: false}})}, "mark censored"),
        h("button", {onclick: () => { const t = Number(prompt("Breakdown time (s)", String(row.t))); if (t > 0) store.dispatch("tddb.override", {win: w.id, id, value: {t, failed: true}}) }}, "set time…"),
        w.overrides[id] ? h("button", {onclick: () => store.dispatch("tddb.override", {win: w.id, id, value: null})}, "automatic") : "")
    }
  }

  private onPick(glyph: string, idx: number[], op: any) {
    const k = Number(glyph.slice(1))
    const pk = this.pick[k]
    if (!pk) return
    setSelection(idx.map(i => pk[i]?.curve).filter(Boolean), null, this.id, op)
  }

  pictureParts() { return [this.weibull, this.trace].map(plot => ({plot})) }

  async png() {
    const out: {title: string; blob: Blob}[] = []
    const b = await this.weibull.png()
    if (b) out.push({title: "TDDB — Weibull plot", blob: b})
    return out
  }

  /** One row per device: time, censoring, status, criterion (File › Export graph data). */
  deviceRows() {
    const r = this.res
    if (!r) return null
    return {title: "TDDB devices", columns: ["curve", "lot", "wafer", "device", r.mode === "CCS" ? "J (A/cm²)" : r.mode === "RAMP" ? "ramp (V/s)" : "V (V)",
      "T (°C)", "area (cm²)", `t (${r.unit})`, "failed", "status", "criterion", "fired", "in fit", `fuse (${r.unit})`, "manual"],
      rows: r.rows.map((x: any) => [curveLabel(x.id), x.lot, x.wafer, x.device, x.V, x.T ?? null, x.area ?? null, x.t, x.failed, x.status ?? "", x.criterion ?? "",
        (x.criteria_fired ?? []).join(", "), x.in_fit ?? false, x.fuse_t ?? null, !!x.manual])}
  }

  tables() {
    const r = this.res
    if (!r) return []
    return [
      {title: "TDDB model", columns: ["quantity", "value", `CI (${Math.round(r.level * 100)} %)`],
        rows: [["β (common)", r.beta, r.beta_ci], ["β, likelihood ratio", r.beta, r.beta_ci_lr],
          ...(r.accel_param ? [[`${r.accel} ${r.accel_param.name}`, r.accel_param.value, r.accel_param.ci]] : []),
          ...(r.Ea ? [[`Arrhenius Ea (eV), T ref ${r.T_ref} °C`, r.Ea.value, r.Ea.ci]] : []),
          ...(r.area_fitted ? [["Poisson area scaling, reference (cm²)", r.area_ref_cm2, ""]] : []),
          ["devices / failures", `${r.n} / ${r.n_fail}`, ""]]},
      {title: "TDDB per-lot offsets and lifetimes", columns: ["lot", "factor", "factor CI", `t use (s), ${r.use.ppm} ppm at ${r.use.V} V${r.use.T != null ? `, ${r.use.T} °C` : ""}, ${r.use.area_cm2} cm²`, "CI Wald (s)", "CI likelihood ratio (s)"],
        rows: r.lots.map((l: any) => [l.lot + (l.lot === r.worst_lot ? " (worst)" : ""), l.factor, l.factor_ci, l.t_use_s, l.t_use_ci, l.t_use_ci_lr ?? ""])},
      {title: "TDDB acceleration models", columns: ["model", "AIC", "ΔAIC", "β", "parameter"],
        rows: r.models.map((m: any) => [m.accel, m.aic, m.delta_aic, m.beta, m.param])},
    ]
  }

  dispose() { this.weibull.dispose(); this.trace.dispose() }
}

export function newTddbWin(sel: string): TddbWin {
  return {id: newId("T"), kind: "tddb", title: "TDDB analysis", selection: sel || "meas=I(t)",
    options: {accel: "exponential", per_lot: true, use_V: 3.0, use_area: 0.1, ppm: 100, level: 0.95}, overrides: {}}
}
