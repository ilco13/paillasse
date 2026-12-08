// Left side bar: Data (the data browser), Settings (the active window), Layers, Workflow.

import {recorder} from "../workflows/engine.ts"
import {attr, curveLabel, data, effAttrs, filterIds, selection, visibleIds, fmt} from "../data.ts"
import {safeFilter} from "../lang/filter.ts"
import {store, newId, type GraphWin, type ExtractionWin, type LifeWin, type TddbWin} from "../store.ts"
import {app, emit} from "./app.ts"
import {h, promptDialog} from "./dom.ts"
import {field} from "./fields.ts"
import {DRAG_TYPE} from "./graphview.ts"
import {graphIds} from "../graphs/build.ts"
import {RECIPES, columnOf} from "./extraction.ts"

export const browser = {text: "", tree: false}

type Tab = "Data" | "Settings" | "Layers" | "Workflow"

export function sidebarView() {
  let tab: Tab = (localStorage.getItem("paillasse:sidetab") as Tab) || "Data"
  const tabs = h("div", {class: "tabs", role: "tablist"})
  const pane = h("div", {class: "tabpane"})
  const element = h("div", {class: "pane", "data-panel": "sidebar"}, tabs, pane)
  const render = () => {
    tabs.innerHTML = ""
    for (const t of ["Data", "Settings", "Layers", "Workflow"] as Tab[]) {
      tabs.append(h("button", {role: "tab", "aria-selected": String(t === tab), class: t === tab ? "on" : "", "data-tab": t,
        onclick: () => { tab = t; localStorage.setItem("paillasse:sidetab", t); render() }}, t))
    }
    const active = document.activeElement
    const keepFocus = active && pane.contains(active) ? (active as HTMLElement).getAttribute("data-field") ?? (active as HTMLElement).id : null
    pane.innerHTML = ""
    if (tab === "Data") pane.append(dataTab())
    else if (tab === "Settings") pane.append(settingsTab())
    else if (tab === "Layers") pane.append(layersTab())
    else pane.append(workflowTab())
    if (keepFocus) (pane.querySelector(`[data-field="${keepFocus}"]`) ?? pane.querySelector(`#${CSS.escape(keepFocus)}`) as HTMLElement | null as any)?.focus?.()
  }
  const show = (t: Tab) => { tab = t; render() }
  ;(element as any).__show = show
  return {element, update: render, show}
}

// ------------------------------------------------------------------ data browser

function dataTab() {
  const box = h("div", {})
  const all = visibleIds()
  if (!all.length) {
    box.append(h("p", {class: "muted"}, "Nothing loaded yet. Use ", h("b", {}, "File › Load data…"), " (Ctrl+O) to choose HDF5 files (the examples, or yours), or technology → maskset → wafers → test plans."))
    return box
  }
  const {f, error} = safeFilter(browser.text)
  const ids = filterIds(all, browser.text)
  const search = h("input", {id: "browser-search", type: "search", value: browser.text, placeholder: "lot=K2801 wafer=1-3 L<0.1 Vd=0.1 Id(Vg)", style: {width: "100%"},
    "aria-label": "Search loaded data", spellcheck: false}) as HTMLInputElement
  let t: number | undefined
  search.addEventListener("input", () => { clearTimeout(t); t = window.setTimeout(() => { browser.text = search.value; emit("browser") }, 250) })
  search.addEventListener("keydown", e => {
    if (e.key === "Enter") { browser.text = search.value; e.preventDefault(); store.exec("graph.plot_selection") }
  })
  box.append(search)
  if (error) box.append(h("div", {class: "err-text"}, `${error.message} (at ${error.at + 1})`))
  // live preview
  const nEx = ids.filter(id => store.doc.excluded[id]).length
  const flags = ids.filter(id => data.flags.get(id)?.length).length
  const split = (k: string) => { const m = new Map<string, number>(); for (const id of ids) { const v = String(attr(id, k)); m.set(v, (m.get(v) ?? 0) + 1) } return m }
  const meas = split("meas")
  const drag = h("div", {class: "preview dragme", draggable: true, title: "Drag onto a graph to add a layer, or onto the desktop for a new graph", "data-drag": "selection"},
    h("b", {}, `${ids.length} curves`), ` of ${all.length}`, nEx ? h("span", {class: "muted"}, ` · ${nEx} excluded`) : "",
    flags ? h("span", {class: "warn-text"}, ` · ${flags} flagged`) : "",
    h("div", {class: "muted"}, [...meas.entries()].map(([k, n]) => `${k}: ${n}`).join(" · ")),
    h("div", {class: "muted"}, ["lot", "wafer", "release"].map(k => `${k}: ${split(k).size}`).join(" · ")))
  drag.addEventListener("dragstart", e => { e.dataTransfer!.setData(DRAG_TYPE, browser.text); e.dataTransfer!.setData("text/plain", browser.text); e.dataTransfer!.effectAllowed = "copy" })
  box.append(drag, h("div", {class: "row"},
    h("button", {class: "primary", onclick: () => store.exec("graph.plot_selection"), title: "Enter"}, "Plot"),
    h("button", {onclick: async () => { const n = await promptDialog("Save selection", "Name", browser.text); if (n) store.dispatch("selection.save", {name: n, filter: browser.text}) }}, "Save selection…"),
    h("button", {onclick: () => { browser.tree = !browser.tree; emit("browser") }}, browser.tree ? "Facets" : "Tree"),
    h("button", {onclick: () => { browser.text = ""; emit("browser") }}, "Clear")))
  // named selections
  const named = Object.entries(store.doc.selections)
  if (named.length) {
    box.append(h("div", {class: "section"}, "Named selections"))
    for (const [n, flt] of named) box.append(h("div", {class: "row"},
      h("span", {class: "chip", title: flt, onclick: () => { browser.text = flt; emit("browser") }}, n, h("span", {class: "n"}, String(filterIds(all, flt).length))),
      h("button", {title: "Remove", onclick: () => store.dispatch("selection.remove", {name: n})}, "✕")))
  }
  if (browser.tree) { box.append(treeView(all)); return box }
  // facets: every attribute present; the most useful (few distinct values, recently used) first
  const fields = new Map<string, Map<string, number>>()
  const skip = new Set(["source_file", "date", "die", "die_x", "die_y", "secondary", "converted_units", "comment"])
  for (const id of all) {
    const a = effAttrs(id)
    for (const [k, v] of Object.entries(a)) {
      if (skip.has(k)) continue
      const m = fields.get(k) ?? new Map()
      m.set(String(v), 0)
      fields.set(k, m)
    }
    const c = attr(id, "cleaning")
    const m = fields.get("cleaning") ?? new Map(); m.set(String(c), 0); fields.set("cleaning", m)
  }
  for (const id of ids) for (const [k, m] of fields) { const v = String(attr(id, k)); if (m.has(v)) m.set(v, m.get(v)! + 1) }
  const used = new Set([...(browser.text.matchAll(/([A-Za-z_][\w.]*)\s*(?:=|<|>|!=| in )/g))].map(m => m[1]))
  const order = [...fields.entries()].filter(([, m]) => m.size > 1 || used.size === 0)
    .sort((a, b) => Number(used.has(b[0])) - Number(used.has(a[0])) || a[1].size - b[1].size)
  for (const [k, m] of order) {
    if (m.size > 200) continue
    const vals = [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, {numeric: true}))
    const sel = currentValues(k)
    const det = h("details", {class: "facet", open: m.size <= 8 || used.has(k)}, h("summary", {}, `${k} `, h("span", {class: "muted"}, `(${m.size})`)))
    const v = h("div", {class: "vals"})
    for (const [val, n] of vals) v.append(h("span", {class: `chip ${sel.has(val) ? "on" : ""}`, role: "checkbox", "aria-checked": String(sel.has(val)), "data-facet": k, "data-value": val,
      onclick: () => toggleFacet(k, val)}, /^-?\d+(\.\d+)?$/.test(val) && Math.abs(Number(val)) >= 1e6 ? Number(val).toExponential() : val, h("span", {class: "n"}, String(n))))
    det.append(v)
    box.append(det)
  }
  void f
  return box
}

function currentValues(field: string): Set<string> {
  const m = browser.text.match(new RegExp(`(?:^|\\s)${field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=(\\S+)`))
  return new Set(m ? m[1].split(",") : [])
}

function toggleFacet(field: string, val: string) {
  const cur = currentValues(field)
  if (cur.has(val)) cur.delete(val); else cur.add(val)
  const esc = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  let text = browser.text.replace(new RegExp(`(^|\\s)${esc}=\\S+`), "").trim()
  if (cur.size) text = `${text} ${field}=${[...cur].join(",")}`.trim()
  browser.text = text
  emit("browser")
}

function treeView(ids: string[]) {
  const root = h("div", {})
  const levels = ["technology", "maskset", "lot", "wafer", "test_plan", "release", "meas"]
  const build = (parent: HTMLElement, sub: string[], depth: number, path: string[]) => {
    if (depth >= levels.length) return
    const groups = new Map<string, string[]>()
    for (const id of sub) { const v = String(attr(id, levels[depth])); groups.set(v, [...(groups.get(v) ?? []), id]) }
    for (const [v, g] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, {numeric: true}))) {
      const p = [...path, `${levels[depth]}=${v}`]
      const det = h("details", {style: {marginLeft: `${depth * 8}px`}}, h("summary", {}, `${v} `, h("span", {class: "muted"}, `${g.length}`),
        " ", h("button", {style: {padding: "0 4px", fontSize: "11px"}, onclick: (e: Event) => { e.preventDefault(); browser.text = p.join(" "); browser.tree = false; emit("browser") }}, "select")))
      let filled = false
      det.addEventListener("toggle", () => { if (det.open && !filled) { filled = true; build(det, g, depth + 1, p) } })
      parent.append(det)
    }
  }
  build(root, ids, 0, [])
  return root
}

// ------------------------------------------------------------------ settings of the active window

function settingsTab() {
  const box = h("div", {})
  const w = store.doc.windows[app.activeWin]
  if (!w) {
    box.append(h("div", {class: "section"}, "Workspace"))
    box.append(h("div", {class: "kv"}, h("span", {class: "k"}, "name"), h("span", {class: "v"}, app.ws?.name ?? "—"),
      h("span", {class: "k"}, "owner"), h("span", {class: "v"}, app.ws?.owner ?? "—")))
    box.append(h("label", {class: "check"}, h("input", {type: "checkbox", checked: app.ws?.private, disabled: app.ws?.readonly,
      onchange: (e: Event) => store.exec("workspace.private", {value: (e.target as HTMLInputElement).checked})}), "private (others cannot open it)"))
    box.append(h("p", {class: "muted"}, "Click a graph or analysis window to see its settings here."))
    return box
  }
  const set = (patch: any) => store.dispatch("window.set", {id: w.id, patch})
  if (w.kind === "graph") {
    const g = w as GraphWin
    const ids = () => graphIds(g)
    const xname = () => { const id = ids()[0]; return id ? data.metas.get(id)!.x : "x" }
    box.append(h("div", {class: "row"}, h("b", {}, g.title), h("button", {onclick: async () => { const t = await promptDialog("Rename", "Title", g.title); if (t) set({title: t}) }}, "Rename")))
    box.append(h("div", {class: "row"}, "Type ", h("select", {"aria-label": "graph type", onchange: (e: Event) => store.exec("graph.set_type", {id: g.id, type: (e.target as HTMLSelectElement).value})},
      ...[["xy", "XY"], ["box", "Box plot"], ["cdf", "Cumulative distribution"], ["wafer", "Wafer map"]].map(([v, l]) => h("option", {value: v, selected: v === g.type}, l)))))
    const err = (k: string) => (app.views.get(g.id) as any)?.built?.errors?.[k]
    const f = (label: string, key: keyof GraphWin, kind: any) => field({label, kind, value: String(g[key] ?? ""), ids, xname, error: err(key as string), apply: v => set({[key]: v})})
    if (g.type === "xy") box.append(f("X", "x", "expr"))
    box.append(f(g.type === "xy" ? "Y" : "Value", "y", "expr"))
    if (g.type === "xy") box.append(f("Y2", "y2", "expr"))
    box.append(f("Filter", "filter", "filter"), f("Secondary", "secondary", "secondary"), f("Group by", "groupBy", "groupby"))
    box.append(h("div", {class: "section"}, "Style"))
    box.append(f("Colour by", "colourBy", "style"))
    if (g.type === "xy") box.append(f("Line style", "lineBy", "style"), f("Marker by", "markerBy", "style"), f("Panels by", "panelsBy", "style"))
    box.append(h("div", {class: "section"}, "Scales"))
    const cb = (label: string, key: "xlog" | "ylog" | "y2log") => h("label", {class: "check"}, h("input", {type: "checkbox", checked: g[key], "aria-label": label, onchange: (e: Event) => set({[key]: (e.target as HTMLInputElement).checked})}), label)
    box.append(h("div", {class: "row"}, ...(g.type === "xy" ? [cb("log x", "xlog"), cb("log y", "ylog"), cb("log y2", "y2log")] : g.type === "cdf" ? [cb("log x", "xlog")] : [cb("log value", "ylog")])))
    if (g.type === "cdf") box.append(h("div", {class: "row"}, "Probability scale ", h("select", {onchange: (e: Event) => set({prob: (e.target as HTMLSelectElement).value})},
      ...["normal", "weibull", "linear"].map(v => h("option", {value: v, selected: v === g.prob}, v)))))
    if (g.type !== "xy") box.append(h("div", {class: "row"}, "Unit statistic ", h("select", {onchange: (e: Event) => set({stat: (e.target as HTMLSelectElement).value})},
      ...["median", "mean", "first"].map(v => h("option", {value: v, selected: v === g.stat}, v)))))
    box.append(h("div", {class: "row"}, "Excluded ", h("select", {onchange: (e: Event) => set({excludedStyle: (e.target as HTMLSelectElement).value})},
      ...[["grey", "greyed"], ["hide", "hidden"]].map(([v, l]) => h("option", {value: v, selected: v === g.excludedStyle}, l)))),
      " Legend ", h("select", {onchange: (e: Event) => set({legend: (e.target as HTMLSelectElement).value})},
      ...["top_left", "top_right", "bottom_left", "bottom_right", "none"].map(v => h("option", {value: v, selected: v === g.legend}, v.replace("_", " ")))))
    box.append(h("div", {class: "section"}, "Limit lines and annotations"))
    for (const [i, m] of g.marks.entries()) box.append(h("div", {class: "row"}, `${m.kind} ${fmt(m.value)} ${m.label}${m.criterion ? " (criterion)" : ""}`,
      h("button", {onclick: () => set({marks: g.marks.filter((_, j) => j !== i)})}, "✕")))
    box.append(h("div", {class: "row"}, h("button", {onclick: async () => {
      const v = await promptDialog("Limit line", "y value (add 'x' first for a vertical line, e.g. x 0.5)")
      if (!v) return
      const vert = v.trim().startsWith("x")
      const num = Number(v.replace(/^x\s*/, ""))
      if (!Number.isFinite(num)) return
      const label = (await promptDialog("Limit line", "Label", "limit")) ?? ""
      set({marks: [...g.marks, {kind: vert ? "vline" : "hline", value: num, label, criterion: false}]})
    }}, "Add limit line…")))
  } else if (w.kind === "extraction") {
    const e = w as ExtractionWin
    const ids = () => visibleIds()
    box.append(h("b", {}, e.title))
    box.append(h("div", {class: "row"}, "Recipe ", h("select", {onchange: (ev: Event) => set({recipe: (ev.target as HTMLSelectElement).value, title: `Extraction ${(ev.target as HTMLSelectElement).value}`})},
      ...Object.keys(RECIPES).map(k => h("option", {value: k, selected: k === e.recipe}, k)))))
    box.append(field({label: "Selection", kind: "filter", value: e.selection, ids, apply: v => set({selection: v})}))
    box.append(field({label: "Group by", kind: "groupby", value: e.groupBy, ids, apply: v => set({groupBy: v})}))
    box.append(h("p", {class: "muted"}, RECIPES[e.recipe]?.label ?? ""))
    box.append(recipeParams(e, params => set({params})))
  } else if (w.kind === "tddb") {
    const t = w as TddbWin
    box.append(h("b", {}, t.title))
    box.append(field({label: "Selection", kind: "filter", value: t.selection, ids: () => visibleIds(), apply: v => set({selection: v})}))
    box.append(h("p", {class: "muted"}, "Model options are in the window's toolbar. Every default follows JEDEC; anything else is labelled \"not per JEDEC\" in the checks."))
  } else if (w.kind === "em" || w.kind === "degradation" || w.kind === "nvm") {
    const t = w as LifeWin
    box.append(h("b", {}, t.title))
    box.append(field({label: "Selection", kind: "filter", value: t.selection, ids: () => visibleIds(), apply: v => set({selection: v})}))
    box.append(h("p", {class: "muted"}, "Model options are in the window's own bar. The JEDEC preset restores the defaults; a changed default is labelled \"not per JEDEC\" in the checks. Overridden detections: ",
      String(Object.keys(t.overrides).length), "."))
  }
  return box
}

// ------------------------------------------------------------------ recipe parameters

/** The recipe's parameters (defaults from the recipe; a changed one is kept in the window):
 * numbers, choices, texts, and the criteria list of an Event extraction. */
export function recipeParams(e: ExtractionWin, apply: (p: Record<string, any>) => void): HTMLElement {
  const box = h("div", {})
  const r = RECIPES[e.recipe]
  const defaults: Record<string, any> = r?.params ?? {}
  const choices: Record<string, string[]> = r?.choices ?? {}
  if (!Object.keys(defaults).length) return box
  box.append(h("div", {class: "section"}, "Parameters"))
  const cur = (k: string) => e.params?.[k] ?? defaults[k]
  const change = (k: string, v: any) => {
    const params = {...(e.params ?? {})}
    if (v === undefined || JSON.stringify(v) === JSON.stringify(defaults[k])) delete params[k]; else params[k] = v
    apply(params)
  }
  const note = (k: string) => JSON.stringify(cur(k)) !== JSON.stringify(defaults[k]) ? h("span", {class: "muted"}, `default ${typeof defaults[k] === "object" ? "…" : String(defaults[k]) || "—"}`) : ""
  const meas = [...new Set([...data.metas.values()].map(m => String(m.attrs.meas ?? "")).filter(Boolean))].sort()
  for (const [k, d] of Object.entries(defaults)) {
    if (k === "criteria") { box.append(criteriaEditor(cur(k) ?? [], r?.criteria_kinds ?? {}, v => change(k, v)), note(k)); continue }
    let inp: HTMLElement
    if (choices[k]) {
      inp = h("select", {"data-param": k, onchange: (ev: Event) => change(k, (ev.target as HTMLSelectElement).value)},
        ...choices[k].map(c => h("option", {value: c, selected: c === cur(k)}, c)))
    } else if (typeof d === "number") {
      const i = h("input", {type: "number", step: "any", value: String(cur(k)), "data-param": k, style: {width: "8em"},
        onchange: () => { const v = Number(i.value); change(k, Number.isFinite(v) ? v : undefined) }}) as HTMLInputElement
      inp = i
    } else {
      const i = h("input", {type: "text", value: String(cur(k) ?? ""), "data-param": k, style: {width: "10em"},
        list: k === "meas" ? "recipe-meas" : undefined, placeholder: k === "name" ? "automatic" : "",
        onchange: () => change(k, i.value.trim())}) as HTMLInputElement
      inp = i
    }
    box.append(h("label", {class: "row"}, h("code", {}, k), inp, note(k)))
  }
  box.append(h("datalist", {id: "recipe-meas"}, ...meas.map(m => h("option", {value: m}))))
  if (r?.op === "interp" || r?.op === "event") box.append(h("p", {class: "muted"}, `Values are kept as the attribute ${columnOf(e)} (set name to choose).`))
  return box
}

/** The criteria of an Event extraction: one row each (kind and its numeric settings), any of
 * them firing makes the event; the earliest (or latest) wins, ties go to the first in the list. */
function criteriaEditor(list: any[], CRITERIA: Record<string, Record<string, number>>, apply: (v: any[]) => void): HTMLElement {
  const box = h("div", {class: "criteria", "data-param": "criteria"})
  list.forEach((c, i) => {
    const row = h("div", {class: "row"},
      h("select", {"aria-label": `criterion ${i + 1}`, onchange: (ev: Event) => {
        const kind = (ev.target as HTMLSelectElement).value
        apply(list.map((x, j) => j === i ? {kind, ...(CRITERIA[kind] ?? {})} : x))
      }}, ...Object.keys(CRITERIA).map(k => h("option", {value: k, selected: k === c.kind}, k))))
    for (const [f, d] of Object.entries(CRITERIA[c.kind] ?? {})) {
      const inp = h("input", {type: "number", step: "any", value: String(c[f] ?? d), "aria-label": f, title: f, style: {width: "6em"},
        onchange: () => { const v = Number(inp.value); if (Number.isFinite(v)) apply(list.map((x, j) => j === i ? {...x, [f]: v} : x)) }}) as HTMLInputElement
      row.append(h("span", {class: "muted"}, f), inp)
    }
    row.append(h("button", {title: "Remove", disabled: list.length === 1, onclick: () => apply(list.filter((_, j) => j !== i))}, "✕"))
    box.append(row)
  })
  box.append(h("button", {onclick: () => apply([...list, {kind: "jump_down", ...CRITERIA.jump_down}])}, "Add criterion"))
  return box
}

// ------------------------------------------------------------------ layers

function layersTab() {
  const box = h("div", {})
  const w = store.doc.windows[app.activeWin]
  if (!w || w.kind !== "graph") { box.append(h("p", {class: "muted"}, "Click a graph to see its layers.")); return box }
  const g = w as GraphWin
  const set = (layers: GraphWin["layers"]) => store.dispatch("window.set", {id: g.id, patch: {layers}})
  g.layers.forEach((l, i) => {
    const n = filterIds(visibleIds(), l.selection).length
    box.append(h("div", {class: "preview"},
      h("div", {class: "row"}, h("input", {type: "checkbox", checked: l.visible, "aria-label": "visible", onchange: () => set(g.layers.map((x, j) => j === i ? {...x, visible: !x.visible} : x))}),
        h("b", {}, l.label || "all"), h("span", {class: "muted"}, `${n} curves`)),
      field({label: "Selection", kind: "filter", value: l.selection, ids: () => visibleIds(), apply: v => set(g.layers.map((x, j) => j === i ? {...x, selection: v, label: v || "all"} : x))}),
      h("div", {class: "row"},
        h("button", {disabled: i === 0, onclick: () => { const a = [...g.layers]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; set(a) }}, "↑"),
        h("button", {disabled: i === g.layers.length - 1, onclick: () => { const a = [...g.layers]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; set(a) }}, "↓"),
        h("button", {onclick: () => set([...g.layers.slice(0, i + 1), {...l, id: newId("L")}, ...g.layers.slice(i + 1)])}, "Duplicate"),
        h("button", {disabled: g.layers.length === 1, onclick: () => set(g.layers.filter((_, j) => j !== i))}, "Remove"))))
  })
  box.append(h("button", {onclick: () => set([...g.layers, {id: newId("L"), selection: browser.text, label: browser.text || "all", visible: true}])}, "Add layer from the data browser selection"))
  return box
}

function workflowTab() {
  const box = h("div", {})
  const rec = recorder.on
  box.append(h("div", {class: "row"},
    h("button", {class: rec ? "primary" : "", "data-action": "record", onclick: () => store.exec("workflow.record")}, rec ? `■ Stop recording (${recorder.steps.length})` : "● Record"),
    h("button", {onclick: () => store.exec("workflow.library")}, "Library…"),
    h("button", {onclick: () => store.exec("workflow.console")}, "Script console")))
  if (rec) box.append(h("p", {class: "muted"}, `Recording since ${recorder.started.slice(11, 19)}: ${recorder.steps.length} step(s). Undone steps are dropped.`))
  const runs = [...(store.doc.runs ?? [])].reverse().slice(0, 8)
  box.append(h("div", {class: "section"}, "Runs in this workspace"))
  if (!runs.length) box.append(h("p", {class: "muted"}, "None yet."))
  for (const r of runs) box.append(h("div", {class: r.steps.some(s => s.status === "failed") ? "warn-text" : ""}, `${r.at.slice(5, 16).replace("T", " ")} ${(r as any).title ?? r.workflow} v${r.version}`))
  if (runs.length) box.append(h("button", {onclick: () => store.exec("workflow.runs")}, "Reports and reruns…"))
  box.append(h("div", {class: "section"}, "Session commands"))
  const list = h("div", {style: {fontFamily: "var(--mono)", fontSize: "11px"}})
  for (const c of commandLog.slice(-60).reverse()) list.append(h("div", {}, `${c.at.slice(11, 19)} ${c.name}`))
  box.append(list, h("button", {onclick: () => store.exec("workflow.save_session")}, "Save session as workflow…"))
  return box
}

export const commandLog: {name: string; at: string; args?: any}[] = []

export function selectionSummary(): string {
  const n = selection.curves.size
  if (!n) return ""
  return n === 1 ? curveLabel([...selection.curves][0]) : `${n} curves`
}
