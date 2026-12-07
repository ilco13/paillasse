// UI commands (REQ-CMD): menus, toolbar, command palette, keyboard shortcuts and the status bar.
// Every entry calls a named command from the registry, so menus, keys and tests share one path.

import {api, jobs} from "../api.ts"
import {data, filterIds, selection, visibleIds, clearSelection} from "../data.ts"
import {smartDefaults} from "../graphs/build.ts"
import {defineCommand, registry, store, type GraphWin, type ExtractionWin, type TddbWin} from "../store.ts"
import {app, cascade, dockWindow, emit, fitToScreen, floatWindow, mdi, moveFixed, setMdi, setTheme, tile, toggleFixed} from "./app.ts"
import {openDataSelector} from "./dataselector.ts"
import {confirmDialog, dialog, dialogOpen, download, h, notifications, notifyListeners, promptDialog, toast} from "./dom.ts"
import {newExtractionWin, RECIPES} from "./extraction.ts"
import {newGraphWin} from "./graphview.ts"
import {copyValues, deleteSelection, excludeSelection, invertSelection, keepOnly, restoreSelection, selectAll} from "./selection.ts"
import {browser} from "./sidebar.ts"
import {newTddbWin, TddbView} from "./tddb.ts"
import {findAnalyses, workspaceDialog, wsMetaSet, type OpenFn} from "./workspaces.ts"
import {ExtractionView} from "./extraction.ts"

const needWs = () => !!app.ws
const canEdit = () => !!app.ws && !app.ws.readonly

function activeWin() { return store.doc.windows[app.activeWin] }
function among(): string[] {
  const w = activeWin()
  const v = w && app.views.get(w.id) as any
  return v?.ids?.length ? v.ids : v?.built?.ids ?? visibleIds()
}

export function openWindow(win: GraphWin | ExtractionWin | TddbWin) {
  store.dispatch("window.open", {win})
  app.activeWin = win.id
}

function plotSelection(type?: GraphWin["type"]) {
  const ids = filterIds(visibleIds(), browser.text)
  if (!ids.length) return toast(browser.text ? "Nothing matches the search" : "Load data first (Ctrl+O)", "warning")
  const d = smartDefaults(ids, type)
  openWindow(newGraphWin(d.type ?? "xy", browser.text, {...d, title: (browser.text ? `${browser.text} · ` : "") + (d.title ?? "Graph")}))
}

export function registerUiCommands(openWs: OpenFn, closeWs: () => Promise<void>, sidebar: () => any) {
  const C = defineCommand
  // File
  C({name: "workspace.open", label: "Workspaces…", menu: "File", key: "Ctrl+Shift+O", run: () => workspaceDialog(openWs)})
  C({name: "data.selector", label: "Load data…", menu: "File", key: "Ctrl+O", enabled: canEdit, run: () => openDataSelector()})
  C({name: "workspace.find", label: "Find analyses…", menu: "File", run: () => findAnalyses(openWs)})
  C({name: "workspace.save", label: "Save now", menu: "File", key: "Ctrl+S", enabled: canEdit, run: () => {
    app.sync?.touchState(); app.sync?.flush(); toast("Saved (every change is saved automatically)")
  }})
  C({name: "workspace.download", label: "Download a copy", menu: "File", enabled: needWs, run: async () => {
    const r = await fetch(`api/workspaces/download?owner=${encodeURIComponent(app.ws!.owner)}&name=${encodeURIComponent(app.ws!.name)}`)
    download(await r.blob(), `${app.ws!.name}.paillasse`)
  }})
  C({name: "workspace.private", label: "Private workspace", enabled: canEdit, run: async (a: {value: boolean}) => {
    await wsMetaSet({private: a.value ? "1" : "0"}); app.ws!.private = a.value; emit("ws")
  }})
  C({name: "report.export", label: "Export PowerPoint report…", menu: "File", key: "Ctrl+P", enabled: needWs, run: () => exportReport()})
  C({name: "workspace.close", label: "Close workspace", menu: "File", enabled: needWs, run: () => closeWs()})
  C({name: "app.quit", label: "Quit Paillasse", menu: "File", run: async () => {
    if (!(await confirmDialog("Quit", "Save, close the workspace and stop the Paillasse server?", "Quit"))) return
    await closeWs(); await api("quit", {}); document.body.innerHTML = "<p style='padding:2em'>Paillasse stopped. You can close this tab.</p>"
  }})
  // Edit
  C({name: "edit.undo", label: "Undo", menu: "Edit", key: "Ctrl+Z", enabled: () => canEdit() && store.undoStack.length > 0, run: () => store.undo()})
  C({name: "edit.redo", label: "Redo", menu: "Edit", key: "Ctrl+Y", enabled: () => canEdit() && store.redoStack.length > 0, run: () => store.redo()})
  C({name: "selection.exclude", label: "Exclude selection", menu: "Edit", key: "Del", enabled: canEdit, run: () => excludeSelection()})
  C({name: "selection.exclude_reason", label: "Exclude with a reason…", menu: "Edit", enabled: canEdit, run: () => excludeSelection(true)})
  C({name: "selection.restore", label: "Restore", menu: "Edit", key: "Ctrl+R", enabled: canEdit, run: () => restoreSelection()})
  C({name: "selection.delete", label: "Delete selection…", menu: "Edit", key: "Shift+Del", enabled: canEdit, run: () => deleteSelection()})
  C({name: "selection.keep_only", label: "Keep only the selection", menu: "Edit", enabled: canEdit, run: () => keepOnly(among())})
  C({name: "selection.all", label: "Select all", menu: "Edit", key: "Ctrl+A", run: () => selectAll(among())})
  C({name: "selection.invert", label: "Invert selection", menu: "Edit", key: "Ctrl+I", run: () => invertSelection(among())})
  C({name: "selection.clear", label: "Clear selection", menu: "Edit", key: "Esc", run: () => clearSelection()})
  C({name: "selection.toggle_mode", label: "Selection mode: curve / point", menu: "Edit", key: "M", run: () => {
    selection.mode = selection.mode === "curve" ? "point" : "curve"
    toast(`Selection mode: ${selection.mode}`); emit("selection")
  }})
  C({name: "selection.copy", label: "Copy values", menu: "Edit", key: "Ctrl+C", run: () => copyValues()})
  // Analysis
  C({name: "analysis.clean", label: "Check cleaning flags…", menu: "Analysis", enabled: canEdit, run: () => cleaningDialog()})
  for (const r of ["Vt_maxgm", "Vt_cc", "SS", "Ion", "VBD"]) {
    C({name: `analysis.extract.${r}`, label: `Extract ${r}`, menu: "Analysis", enabled: canEdit, run: () => {
      const sel = browser.text || (r === "VBD" ? "meas=\"I(V) ramp\"" : "meas=Id(Vg)")
      openWindow(newExtractionWin(r, sel))
    }})
  }
  C({name: "analysis.tddb", label: "TDDB analysis (CVS)", menu: "Analysis", enabled: canEdit, run: () => openWindow(newTddbWin(browser.text))})
  // Graph
  C({name: "graph.plot_selection", label: "Plot the search", menu: "Graph", key: "Enter", enabled: canEdit, run: () => plotSelection()})
  for (const [t, label] of [["xy", "XY graph"], ["box", "Box plot"], ["cdf", "Cumulative distribution"], ["wafer", "Wafer map"]] as const)
    C({name: `graph.new.${t}`, label: `New ${label}`, menu: "Graph", enabled: canEdit, run: () => plotSelection(t)})
  C({name: "graph.new_from_selection", label: "Open the selection in a new graph", menu: "Graph", enabled: canEdit, run: () => {
    const ids = [...selection.curves]
    if (!ids.length) return toast("Nothing selected", "warning")
    const d = smartDefaults(ids)
    const name = `sel${Object.keys(store.doc.selections).length + 1}`
    const filter = `curve in (${ids.map(i => `"${i}"`).join(",")})`
    store.dispatch("selection.save", {name, filter})
    const win = newGraphWin("xy", filter, {...d, title: `${d.title} · ${name}`})
    win.layers[0].label = name
    openWindow(win)
  }})
  C({name: "graph.set_type", label: "Graph type", enabled: canEdit, run: (a: {id: string; type: GraphWin["type"]}) => {
    const w = store.doc.windows[a.id] as GraphWin
    if (!w) return
    const patch: Partial<GraphWin> = {type: a.type}
    if ((a.type === "box" || a.type === "cdf" || a.type === "wafer") && w.type === "xy") {
      const extr = Object.keys(data.extractedUnits)[0]
      patch.y = extr ? extr : `${w.y}[max]`
      patch.groupBy = a.type === "wafer" ? "" : w.groupBy || "wafer"
    }
    if (a.type === "xy" && w.type !== "xy") Object.assign(patch, smartDefaults(store.doc.windows[a.id] ? visibleIds() : []), {title: w.title})
    store.dispatch("window.set", {id: a.id, patch})
  }})
  // Window
  C({name: "window.mdi", label: "Floating windows (MDI mode) on/off", menu: "Window", run: () => { setMdi(!mdi.on); toast(mdi.on ? "MDI mode: windows float over the desktop" : "Docked mode: windows are tiled") }})
  C({name: "window.cascade", label: "Cascade windows (floating)", menu: "Window", run: () => cascade()})
  C({name: "window.tile", label: "Tile windows (docked)", menu: "Window", run: () => { for (const id of store.doc.order) dockWindow(id, false); tile() }})
  C({name: "window.float", label: "Float the active window", menu: "Window", enabled: () => !!activeWin(), run: () => floatWindow(app.activeWin)})
  C({name: "window.dock", label: "Dock the active window", menu: "Window", enabled: () => !!activeWin(), run: () => dockWindow(app.activeWin)})
  C({name: "window.fit", label: "Fit to screen", menu: "Window", run: () => fitToScreen()})
  C({name: "window.close_active", label: "Close window", menu: "Window", key: "Ctrl+W", enabled: () => !!activeWin() && canEdit(),
    run: () => store.dispatch("window.close", {id: app.activeWin})})
  C({name: "window.close_all", label: "Close all windows", menu: "Window", enabled: canEdit, run: async () => {
    if (!store.doc.order.length) return
    for (const id of [...store.doc.order]) store.dispatch("window.close", {id})
    toast(`Closed — Ctrl+Z reopens them one by one`)
  }})
  // View
  C({name: "view.sidebar", label: "Show/hide side bar", menu: "View", key: "Ctrl+B", run: () => toggleFixed("sidebar")})
  C({name: "view.inspector", label: "Show/hide inspector", menu: "View", key: "Ctrl+J", run: () => toggleFixed("inspector")})
  C({name: "view.sidebar_side", label: "Move side bar to the other side", menu: "View", run: () => moveFixed("sidebar")})
  C({name: "view.inspector_side", label: "Move inspector to the other side", menu: "View", run: () => moveFixed("inspector")})
  C({name: "view.theme", label: "Dark / light theme", menu: "View", run: () => setTheme(!app.dark)})
  C({name: "view.palette", label: "Command palette…", menu: "View", key: "Ctrl+K", run: () => palette()})
  C({name: "view.notifications", label: "Notifications…", menu: "View", run: () => notificationsDialog()})
  C({name: "view.search", label: "Search loaded data", menu: "View", key: "Ctrl+F", run: () => {
    sidebar()?.show?.("Data"); setTimeout(() => (document.getElementById("browser-search") as HTMLInputElement | null)?.focus(), 30)
  }})
  // Workflow
  C({name: "workflow.log", label: "Show session commands", menu: "Workflow", run: () => sidebar()?.show?.("Workflow")})
  // Help
  C({name: "help.shortcuts", label: "Keyboard shortcuts", menu: "Help", key: "F1", run: () => shortcutsDialog()})
  C({name: "help.about", label: "About Paillasse", menu: "Help", run: () => dialog("About", c => ({
    body: h("div", {}, h("p", {}, `Paillasse ${app.version} — standalone mockup.`), h("p", {class: "muted"},
      "Every IT component runs locally behind an interface: mock data provider, local files, SQLite results store, file wafer geometry, local identity proxy. JEDEC values are provisional until milestone 0b.")),
    foot: [h("button", {onclick: () => c(null)}, "Close")]}))})
}

// ------------------------------------------------------------------ menus, toolbar

const MENUS = ["File", "Edit", "Analysis", "Graph", "Window", "View", "Workflow", "Help"]

export function buildMenubar(el: HTMLElement) {
  el.innerHTML = ""
  let openMenu: HTMLElement | null = null
  const closeAll = () => { el.querySelectorAll(".menu-items.open").forEach(m => m.classList.remove("open")); el.querySelectorAll("[aria-expanded]").forEach(b => b.setAttribute("aria-expanded", "false")); openMenu = null }
  for (const name of MENUS) {
    const items = h("div", {class: "menu-items", role: "menu"})
    const btn = h("button", {role: "menuitem", "aria-haspopup": "true", "aria-expanded": "false", "data-menu": name}, name)
    const fill = () => {
      items.innerHTML = ""
      let lastGroup = ""
      for (const c of registry.values()) {
        if (c.menu !== name) continue
        const grp = c.name.split(".")[0]
        if (lastGroup && grp !== lastGroup) items.append(h("hr"))
        lastGroup = grp
        const enabled = c.enabled ? c.enabled() : true
        items.append(h("button", {role: "menuitem", disabled: !enabled, "data-cmd": c.name, onclick: () => { closeAll(); run(c.name) }},
          h("span", {}, c.label), h("span", {class: "key"}, c.key ?? "")))
      }
    }
    btn.addEventListener("click", e => {
      e.stopPropagation()
      const was = items.classList.contains("open")
      closeAll()
      if (!was) { fill(); items.classList.add("open"); btn.setAttribute("aria-expanded", "true"); openMenu = items }
    })
    btn.addEventListener("mouseenter", () => { if (openMenu && openMenu !== items) { closeAll(); fill(); items.classList.add("open"); btn.setAttribute("aria-expanded", "true"); openMenu = items } })
    el.append(h("div", {class: "menu"}, btn, items))
  }
  document.addEventListener("click", closeAll)
}

const TOOLS: ([string, string, string] | "|")[] = [
  ["workspace.open", "🗂", "Workspaces"], ["data.selector", "⤓", "Load data"], "|",
  ["edit.undo", "↶", "Undo"], ["edit.redo", "↷", "Redo"], "|",
  ["graph.plot_selection", "📈", "Plot"], ["graph.new.box", "▭", "Box"], ["graph.new.cdf", "∫", "CDF"], ["graph.new.wafer", "◎", "Wafer"], "|",
  ["selection.toggle_mode", "◌", "Mode"], ["selection.exclude", "⊘", "Exclude"], ["selection.restore", "↺", "Restore"], "|",
  ["analysis.extract.Vt_maxgm", "Vt", "Vt"], ["analysis.extract.SS", "SS", "SS"], ["analysis.tddb", "β", "TDDB"], "|",
  ["report.export", "▤", "Report"],
]

export function buildToolbar(el: HTMLElement) {
  const render = () => {
    el.innerHTML = ""
    for (const t of TOOLS) {
      if (t === "|") { el.append(h("span", {class: "sep"})); continue }
      const c = registry.get(t[0])!
      const label = t[0] === "selection.toggle_mode" ? `Mode: ${selection.mode}` : t[2]
      el.append(h("button", {"data-cmd": t[0], title: `${c.label}${c.key ? ` (${c.key})` : ""}`, disabled: c.enabled ? !c.enabled() : false,
        onclick: () => run(t[0])}, h("span", {class: "ico", "aria-hidden": "true"}, t[1]), label))
    }
  }
  render()
  return render
}

export async function run(name: string, args: any = {}) {
  const c = registry.get(name)
  if (!c) return
  if (c.enabled && !c.enabled()) { toast(app.ws?.readonly ? "This workspace is open read-only" : `${c.label}: not available now`, "warning"); return }
  try { await store.exec(name, args) } catch (e) { toast(String((e as Error).message ?? e), "error") }
}

// ------------------------------------------------------------------ palette and keys

function palette() {
  const q = h("input", {type: "search", placeholder: "Type a command…", "aria-label": "command"}) as HTMLInputElement
  const list = h("div", {class: "list", role: "listbox"})
  let idx = 0, items: string[] = []
  const render = () => {
    const s = q.value.toLowerCase()
    const all = [...registry.values()].filter(c => c.menu && (c.label.toLowerCase().includes(s) || c.name.includes(s)))
    all.sort((a, b) => (store.recent.indexOf(a.name) + 1 || 99) - (store.recent.indexOf(b.name) + 1 || 99))
    items = all.map(c => c.name)
    idx = Math.min(idx, Math.max(0, items.length - 1))
    list.innerHTML = ""
    all.forEach((c, i) => list.append(h("div", {class: `item ${i === idx ? "on" : ""}`, role: "option", onclick: () => pick(c.name)},
      h("span", {}, `${c.menu} › ${c.label}`), h("span", {class: "key muted"}, c.key ?? ""))))
  }
  let close: (v: any) => void = () => {}
  const pick = (n: string) => { close(null); setTimeout(() => run(n), 0) }
  q.addEventListener("input", () => { idx = 0; render() })
  q.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { idx = Math.min(idx + 1, items.length - 1); render(); e.preventDefault() }
    else if (e.key === "ArrowUp") { idx = Math.max(idx - 1, 0); render(); e.preventDefault() }
    else if (e.key === "Enter" && items[idx]) pick(items[idx])
  })
  render()
  dialog("Commands", c => { close = c; return {body: h("div", {}, q, list), focus: q} }, "palette")
}

function keyOf(e: KeyboardEvent) {
  const k = e.key === "Delete" ? "Del" : e.key === "Escape" ? "Esc" : e.key.length === 1 ? e.key.toUpperCase() : e.key
  return `${e.ctrlKey || e.metaKey ? "Ctrl+" : ""}${e.shiftKey && k.length > 1 || e.shiftKey && (e.ctrlKey || e.metaKey) ? "Shift+" : ""}${e.altKey ? "Alt+" : ""}${k}`
}

export function installShortcuts() {
  document.addEventListener("keydown", e => {
    if (dialogOpen() && e.key !== "F1") return
    const t = e.target as HTMLElement
    const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)
    const k = keyOf(e)
    if (typing && !["Ctrl+K", "Ctrl+S", "Ctrl+O", "F1"].includes(k)) return
    if (k === "Enter") return // Enter only plots from the search field
    if (k === "Ctrl+C" && getSelection()?.toString()) return
    const c = [...registry.values()].find(c => c.key === k)
    if (!c) return
    e.preventDefault()
    run(c.name)
  })
}

function shortcutsDialog() {
  const t = h("table", {class: "grid"})
  for (const c of registry.values()) if (c.key) t.append(h("tr", {}, h("td", {}, h("kbd", {}, c.key)), h("td", {}, `${c.menu ?? ""} › ${c.label}`)))
  t.append(h("tr", {}, h("td", {}, "Shift / Ctrl / Alt + drag"), h("td", {}, "lasso/box: add / toggle / remove")))
  dialog("Keyboard shortcuts", c => ({body: t, foot: [h("button", {onclick: () => c(null)}, "Close")]}))
}

function notificationsDialog() {
  const box = h("div", {style: {minWidth: "480px"}})
  for (const n of [...notifications].reverse()) { n.read = true; box.append(h("div", {class: n.level === "info" ? "" : "warn-text"}, `${n.at.slice(11, 19)} · ${n.text}`)) }
  for (const w of app.warnings) box.append(h("div", {class: "warn-text"}, w))
  if (!box.childNodes.length) box.append(h("p", {class: "muted"}, "No notifications."))
  notifyListeners.forEach(f => f())
  dialog("Notifications", c => ({body: box, foot: [h("button", {onclick: () => c(null)}, "Close")]}))
}

// ------------------------------------------------------------------ cleaning flags

async function cleaningDialog() {
  const ids = visibleIds().filter(id => data.flags.get(id)?.length && !store.doc.excluded[id])
  if (!ids.length) return toast("No cleaning flag on curves that are still included")
  const byRule = new Map<string, string[]>()
  for (const id of ids) for (const f of data.flags.get(id)!) byRule.set(f.rule, [...(byRule.get(f.rule) ?? []), id])
  const checks = new Map<string, HTMLInputElement>()
  const body = h("div", {}, h("p", {class: "muted"}, "The cleaning rules flagged these curves. Nothing is excluded until you confirm; each rule becomes one undo step."))
  for (const [rule, list] of byRule) {
    const cb = h("input", {type: "checkbox", checked: rule !== "outlier", "data-rule": rule}) as HTMLInputElement
    checks.set(rule, cb)
    body.append(h("label", {class: "row"}, cb, ` ${rule}: ${list.length} curves `,
      h("button", {onclick: () => { browser.text = `cleaning=${rule}`; emit("browser"); toast(`Search set to cleaning=${rule}`) }}, "show")))
  }
  const ok = await dialog<boolean>("Cleaning flags", c => ({body, foot: [h("button", {onclick: () => c(false)}, "Cancel"), h("button", {class: "primary", onclick: () => c(true)}, "Exclude checked")]}))
  if (!ok) return
  let n = 0
  for (const [rule, list] of byRule) {
    if (!checks.get(rule)!.checked) continue
    const todo = list.filter(id => !store.doc.excluded[id])
    if (!todo.length) continue
    store.dispatch("curves.exclude", {ids: todo, reason: `cleaning rule ${rule}`, mode: "rule", rule})
    n += todo.length
  }
  toast(`Excluded ${n} curves by rule`)
}

// ------------------------------------------------------------------ report

async function exportReport() {
  const d = store.doc
  const title = h("input", {value: d.report.title || app.ws?.name || "Paillasse report", style: {width: "100%"}}) as HTMLInputElement
  const concl = h("textarea", {rows: 4, style: {width: "100%"}}, d.report.conclusion) as HTMLTextAreaElement
  const wins = d.order.map(id => d.windows[id]).filter(Boolean)
  const pick = new Map<string, HTMLInputElement>()
  const list = h("div", {})
  for (const w of wins) { const cb = h("input", {type: "checkbox", checked: true}) as HTMLInputElement; pick.set(w.id, cb); list.append(h("label", {class: "row"}, cb, ` ${w.title}`)) }
  const ok = await dialog<boolean>("PowerPoint report", c => ({
    body: h("div", {style: {minWidth: "460px"}}, h("label", {}, "Title"), title, h("label", {}, "Conclusion"), concl, h("div", {class: "section"}, "Windows"), list),
    foot: [h("button", {onclick: () => c(false)}, "Cancel"), h("button", {class: "primary", "data-action": "export", onclick: () => c(true)}, "Export")]}))
  if (!ok) return
  if (!store.readonly && (title.value !== d.report.title || concl.value !== d.report.conclusion)) store.dispatch("report.set", {title: title.value, conclusion: concl.value})
  const fd = new FormData()
  const graphs: any[] = [], tables: any[] = []
  let jedec: any[] = []
  let k = 0
  for (const w of wins) {
    if (!pick.get(w.id)?.checked) continue
    const v = app.views.get(w.id)
    if (!v?.png) continue
    for (const img of await v.png()) {
      const name = `img${k++}.png`
      fd.append("images", img.blob, name)
      graphs.push({title: img.title, image: name, caption: w.kind === "graph" ? `${(w as GraphWin).y} vs ${(w as GraphWin).x}${(w as GraphWin).groupBy ? ` · group by ${(w as GraphWin).groupBy}` : ""}` : ""})
    }
    if (v instanceof ExtractionView) tables.push(v.tableRows())
    if (v instanceof TddbView) { tables.push(...v.tables()); jedec = (v as any).res?.checks ?? jedec }
  }
  const metas = visibleIds().map(id => data.metas.get(id)!).filter(Boolean)
  const uniq = (k: string) => [...new Set(metas.map(m => String(m.attrs[k])))].sort()
  const byRule: Record<string, number> = {}
  let manual = 0
  for (const e of Object.values(d.excluded)) { if (e.rule) byRule[e.rule] = (byRule[e.rule] ?? 0) + 1; else manual++ }
  const spec = {title: title.value, conclusion: concl.value, n_curves: metas.length, graphs, tables, jedec,
    context: {technology: uniq("technology"), maskset: uniq("maskset"), lots: uniq("lot"), wafers: uniq("wafer").length + " wafers", test_plans: uniq("test_plan"), releases: uniq("release")},
    cleaning: {by_rule: byRule, manual, deleted: Object.keys(d.deleted).length}}
  fd.append("spec", JSON.stringify(spec))
  jobs.running++
  try {
    const r = await fetch(`api/ws/${data.session}/report`, {method: "POST", body: fd})
    if (!r.ok) throw new Error(await r.text())
    const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "report.pptx"
    download(await r.blob(), name)
    toast(`Report ${name} saved in your reports folder and downloaded`)
  } catch (e) { toast(`Report failed: ${(e as Error).message}`, "error") } finally { jobs.running--; jobs.listeners.forEach(f => f()) }
}

// ------------------------------------------------------------------ status bar

export function buildStatusbar(el: HTMLElement) {
  const render = () => {
    el.innerHTML = ""
    const c = app.cursor
    const f = (v: number | null) => v === null ? "—" : Math.abs(v) < 1e-3 || Math.abs(v) >= 1e4 ? v.toExponential(3) : v.toPrecision(4)
    const ids = visibleIds()
    const nEx = ids.filter(i => store.doc.excluded[i]).length
    const nFlag = ids.filter(i => data.flags.get(i)?.length && !store.doc.excluded[i]).length
    const s = app.syncState
    const unread = notifications.filter(n => !n.read).length
    el.append(
      h("span", {"data-status": "cursor"}, `x ${f(c.x)}  y ${f(c.y)}${c.y2 !== null ? `  y2 ${f(c.y2)}` : ""}`),
      h("span", {"data-status": "selection"}, `${selection.curves.size} selected (${selection.mode})`),
      h("span", {"data-status": "data"}, `${ids.length} curves · ${nEx} excluded`),
      nFlag ? h("button", {"data-status": "flags", class: "warn-text", onclick: () => run("analysis.clean")}, `⚑ ${nFlag} flagged`) : "",
      h("span", {class: "grow"}),
      jobs.running ? h("span", {"data-status": "jobs"}, `⏳ ${jobs.running} job${jobs.running > 1 ? "s" : ""}`) : "",
      h("span", {"data-status": "workspace"}, app.ws ? `${app.ws.owner}/${app.ws.name}${app.ws.readonly ? " (read-only)" : ""}` : "no workspace"),
      h("span", {"data-status": "sync", title: s.msg, class: s.state === "offline" ? "warn-text" : ""},
        {saved: "✓ saved", syncing: `⟳ saving${s.pending ? ` (${s.pending})` : ""}`, offline: `⚠ offline${s.pending ? ` · ${s.pending} pending` : ""}`, readonly: "read-only", none: ""}[s.state]),
      h("button", {"data-status": "notifications", onclick: () => run("view.notifications"), title: "Notifications"}, `🔔${unread ? " " + unread : ""}${app.warnings.length ? " ⚠" : ""}`),
      h("span", {"data-status": "user"}, app.user, app.admin ? h("span", {class: "badge"}, "admin") : ""),
      h("span", {class: "muted"}, `v${app.version}`))
  }
  render()
  return render
}

export {promptDialog}
