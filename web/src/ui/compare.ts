// The editor of a comparison parameter in the configuration window (spec "Workflows",
// configuration; help page hts): 1. the before and after HDF5 files; 2. the wafers and devices
// common to both, those on one side only with an association to suggest or choose (a scribe or a
// structure renamed by mistake), and those to leave out; 3. the parameters the common devices
// give (extractions, points of curves) with the difference and the criterion.

import {api} from "../api.ts"
import {defaultCheck, matchDevices, pointLabel, pointName, recipeOptions, type FileDevs, type Match, type MeasInfo, type Orphan, type RecipeInfo} from "../workflows/compare.ts"
import type {CompareCheck, Comparison, WfParam} from "../workflows/engine.ts"
import {h} from "./dom.ts"
import {filesPicker, type FileInfo} from "./wfconfig.ts"

const MAX_WHERE = 12

function where(o: Orphan): string {
  return o.where.slice(0, MAX_WHERE).join("\n") + (o.where.length > MAX_WHERE ? `\n… ${o.where.length - MAX_WHERE} more` : "")
}

export function comparisonEditor(p: WfParam, v: Comparison, files: FileInfo[]): HTMLElement {
  const box = h("div", {class: "cmp", "data-param": p.name})
  let devs: Record<string, FileDevs> | null = null
  let meas: Record<string, MeasInfo> = {}
  let recipes: Record<string, RecipeInfo> | null = null
  let state: "idle" | "loading" | "error" = "idle", err = "", asked = ""

  const load = async () => {
    const key = [...v.before, "|", ...v.after].join("\n")
    if (key === asked) return
    asked = key
    if (!v.before.length || !v.after.length) { devs = null; state = "idle"; return render() }
    state = "loading"; render()
    try {
      const [r, rec] = await Promise.all([api("data/devices", {files: [...new Set([...v.before, ...v.after])]}), recipes ?? api("recipes")])
      if (key !== asked) return // a newer choice is on its way
      devs = r.files; meas = r.measurements; recipes = rec; state = "idle"
    } catch (e) {
      if (key !== asked) return
      devs = null; state = "error"; err = (e as Error).message
    }
    render()
  }

  const filesRow = () => h("div", {class: "form cmp-files"},
    h("label", {"data-cmp": "before"}, "Before (t0) ", filesPicker(files, v.before, f => { v.before = f; void load() }, "before files")),
    h("label", {"data-cmp": "after"}, "After (stress) ", filesPicker(files, v.after, f => { v.after = f; void load() }, "after files")))

  const toggle = (list: string[], k: string, on: boolean) => { const s = new Set(list); if (on) s.delete(k); else s.add(k); return [...s] }

  /** One side-only row: the name, how many alone, and the association to choose. */
  const orphanRow = (kind: "wafer" | "device", o: Orphan, side: "before" | "after", m: Match) => {
    const map = kind === "wafer" ? v.wafers : v.devices
    const sug = (kind === "wafer" ? m.suggestions.wafers : m.suggestions.devices)[o.name]
    const other = (kind === "wafer" ? m.waferOrphans : m.nameOrphans).before
      .filter(b => b.name !== o.name && (kind === "wafer" || b.meas.some(x => o.meas.includes(x))) && !Object.values(map).includes(b.name))
    const cell = side === "after"
      ? h("select", {"data-assoc": o.name, "aria-label": `associate ${o.name} with`, onchange: (e: Event) => {
          const to = (e.target as HTMLSelectElement).value
          if (to) map[o.name] = to; else delete map[o.name]
          render()
        }}, h("option", {value: ""}, "— not associated —"),
        ...other.sort((x, y) => Number(y.name === sug) - Number(x.name === sug)).map(b => h("option", {value: b.name}, `${b.name}${b.name === sug ? "  (suggested)" : ""}`)))
      : h("span", {class: "muted"}, "not measured after")
    return h("tr", {class: "cmp-orphan", "data-orphan": `${kind}:${side}:${o.name}`},
      h("td", {}, side === "before" ? "before only" : "after only"),
      h("td", {title: where(o)}, o.name, o.meas.length ? h("span", {class: "muted"}, ` ${o.meas.join(", ")}`) : ""),
      h("td", {title: where(o)}, o.n === o.total ? `${o.n}` : `${o.n} of ${o.total}`), h("td", {}, cell))
  }

  const devicesPart = (m: Match): HTMLElement => {
    const part = h("div", {class: "cmp-devices", "data-status": "cmp-devices"})
    const nSug = Object.keys(m.suggestions.wafers).length + Object.keys(m.suggestions.devices).length
    part.append(h("p", {"data-status": "cmp-count"}, h("b", {}, `${m.common} devices common to both sides`),
      m.onlyBefore || m.onlyAfter ? ` · ${m.onlyBefore} before only · ${m.onlyAfter} after only (listed as missing)` : " · none on one side only"))
    if (nSug) part.append(h("p", {class: "warn-text"}, `${nSug} name(s) found on one side only look like a rename. `,
      h("button", {type: "button", "data-action": "cmp-suggest", onclick: () => {
        Object.assign(v.wafers, m.suggestions.wafers); Object.assign(v.devices, m.suggestions.devices); render()
      }}, `Associate the suggestion${nSug > 1 ? "s" : ""}`)))
    const table = (kind: "wafer" | "device") => {
      const rows = kind === "wafer" ? m.wafers : m.names
      const skip = kind === "wafer" ? "skip_wafers" : "skip_devices"
      const t = h("table", {class: "grid cmp-table", "data-table": `cmp-${kind}s`},
        h("tr", {}, ...["Use", kind === "wafer" ? "Wafer (scribe)" : "Device", "Before", "After", "Common", ""].map(c => h("th", {}, c))))
      for (const r of rows) {
        const name = "key" in r ? r.key : r.name
        if (!r.before) continue // after only: in the rows below, with its association
        t.append(h("tr", {"data-row": name, class: r.skipped ? "muted" : ""},
          h("td", {}, h("input", {type: "checkbox", checked: !r.skipped, "aria-label": `use ${name}`, onchange: (e: Event) => {
            v[skip] = toggle(v[skip], name, (e.target as HTMLInputElement).checked); render()
          }})),
          h("td", {}, name, "meas" in r ? h("span", {class: "muted"}, ` ${r.meas.join(", ")}`) : ""),
          h("td", {}, String(r.before)), h("td", {}, String(r.after)), h("td", {}, String(r.common)),
          h("td", {}, r.from ? h("span", {class: "muted", title: "Associated: its name in the after files"}, `after: ${r.from} `,
            h("button", {type: "button", title: "Remove the association", "aria-label": `dissociate ${r.from}`, onclick: () => {
              delete (kind === "wafer" ? v.wafers : v.devices)[r.from!]; render()
            }}, "✕")) : "")))
      }
      const o = kind === "wafer" ? m.waferOrphans : m.nameOrphans
      for (const x of o.after) t.append(orphanRow(kind, x, "after", m))
      for (const x of o.before) t.append(orphanRow(kind, x, "before", m))
      return t
    }
    part.append(h("div", {class: "section"}, "Wafers"), table("wafer"), h("div", {class: "section"}, "Devices"), table("device"))
    return part
  }

  const paramsPart = (m: Match): HTMLElement => {
    const part = h("div", {class: "cmp-params"})
    const opts = recipeOptions(m.measures, recipes ?? {})
    const byName = new Map(v.checks.map(c => [c.parameter, c]))
    const t = h("table", {class: "grid cmp-table", "data-table": "cmp-checks"},
      h("tr", {}, ...["Use", "Parameter", "Measured on", "Devices", "Difference", "Criterion (±)", ""].map(c => h("th", {}, c))))
    const row = (c: CompareCheck | null, name: string, label: string, measName: string, n: number | null, removable: boolean) => {
      const get = () => { let x = byName.get(name); if (!x) { x = {...(c ?? defaultCheck(name)), use: false}; v.checks.push(x); byName.set(name, x) } return x }
      const cur = byName.get(name)
      return h("tr", {"data-check": name, class: n === null && cur?.use ? "warn" : ""},
        h("td", {}, h("input", {type: "checkbox", checked: !!cur?.use, "aria-label": `use ${name}`, onchange: (e: Event) => { get().use = (e.target as HTMLInputElement).checked; render() }})),
        h("td", {title: label}, name, h("span", {class: "muted"}, ` ${label}`)),
        h("td", {}, measName), h("td", {}, n === null ? h("span", {class: "warn-text"}, "not on the common devices") : String(n)),
        h("td", {}, h("select", {"aria-label": `difference of ${name}`, onchange: (e: Event) => { get().operation = (e.target as HTMLSelectElement).value as any }},
          ...["% variation", "decades"].map(o => h("option", {value: o, selected: (cur ?? defaultCheck(name)).operation === o}, o)))),
        h("td", {}, h("input", {class: "num", "aria-label": `criterion of ${name}`, value: String((cur ?? defaultCheck(name)).criterion),
          onchange: (e: Event) => { const x = Number((e.target as HTMLInputElement).value); if (isFinite(x)) get().criterion = x }})),
        h("td", {}, removable ? h("button", {type: "button", title: "Remove this point", "aria-label": `remove ${name}`, onclick: () => {
          v.checks = v.checks.filter(x => x.parameter !== name); render()
        }}, "✕") : ""))
    }
    const shown = new Set<string>()
    for (const o of opts) { shown.add(o.parameter); t.append(row(byName.get(o.parameter) ?? null, o.parameter, o.label, o.meas, o.devices, false)) }
    for (const c of v.checks) {
      if (shown.has(c.parameter)) continue
      const info = c.point ? meas[c.point.meas] : undefined
      const n = c.point ? m.measures[c.point.meas] ?? null : null
      t.append(row(c, c.parameter, c.point && info ? pointLabel(info, c.point) : c.point ? `a point of ${c.point.meas}` : "", c.point?.meas ?? "", n, !!c.point))
    }
    part.append(t)
    // a point of a curve: y[i], y at x = …, x at y = …, on the lowest or highest sub-curve
    const measList = Object.keys(m.measures).filter(k => meas[k])
    if (measList.length) {
      const mSel = h("select", {"data-field": "pt-meas", "aria-label": "measurement"}, ...measList.map(k => h("option", {value: k}, k))) as HTMLSelectElement
      const mode = h("select", {"data-field": "pt-mode", "aria-label": "which point"}) as HTMLSelectElement
      const at = h("input", {class: "num", "data-field": "pt-at", "aria-label": "index or value", value: "0"}) as HTMLInputElement
      const sec = h("select", {"data-field": "pt-sec", "aria-label": "sub-curve"}) as HTMLSelectElement
      const fill = () => {
        const i = meas[mSel.value]
        const keep = mode.value
        mode.replaceChildren(h("option", {value: "index"}, `${i.y}[i]: point i (0 first, -1 last)`),
          h("option", {value: "value_at"}, `${i.y} at ${i.x} =`), h("option", {value: "x_at"}, `${i.x} at ${i.y} =`))
        if (keep) mode.value = keep
        sec.replaceChildren(...(i.secondary ? [h("option", {value: "lin"}, `lowest ${i.secondary}`), h("option", {value: "sat"}, `highest ${i.secondary}`)] : [h("option", {value: ""}, "whole curve")]))
        sec.disabled = !i.secondary
      }
      mSel.onchange = fill
      fill()
      const msg = h("span", {class: "warn-text"})
      part.append(h("div", {class: "row cmp-point"}, "Add a point of a curve: ", mSel, mode, at, sec,
        h("button", {type: "button", "data-action": "cmp-add-point", onclick: () => {
          const x = Number(at.value.trim())
          const md = mode.value as "index" | "value_at" | "x_at"
          if (at.value.trim() === "" || !isFinite(x) || (md === "index" && !Number.isInteger(x))) { msg.textContent = md === "index" ? "an integer index (0 first, -1 last)" : "a number"; return }
          const point = {meas: mSel.value, mode: md, at: x, secondary: (sec.value || null) as "lin" | "sat" | null}
          let name = pointName(meas[mSel.value], md, x)
          if (point.secondary) name = `${name}_${point.secondary === "lin" ? "lo" : "hi"}`.slice(0, 40)
          if (byName.has(name) || opts.some(o => o.parameter === name)) { msg.textContent = `${name} is already in the list`; return }
          v.checks.push(defaultCheck(name, point)); render()
        }}, "Add"), msg))
    }
    return part
  }

  const render = () => {
    box.replaceChildren(h("div", {class: "section"}, "1. Files"), filesRow())
    box.append(h("div", {class: "section"}, "2. Wafers and devices"))
    if (!v.before.length || !v.after.length) box.append(h("p", {class: "muted"}, "Choose the before and the after files: their devices are listed here."))
    else if (state === "loading") box.append(h("p", {class: "muted", "data-status": "cmp-loading"}, "Reading the devices of the files…"))
    else if (state === "error") box.append(h("p", {class: "warn-text"}, `The devices could not be read: ${err}`))
    else if (devs) {
      const m = matchDevices(devs, v)
      box.append(devicesPart(m), h("div", {class: "section"}, "3. Parameters"), paramsPart(m))
    }
  }
  render()
  void load()
  return box
}
