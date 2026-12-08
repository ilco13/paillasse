// UI commands (REQ-CMD): title bar (menus, undo/redo), command palette, keyboard shortcuts and the status bar.
// Every entry calls a named command from the registry, so menus, keys and tests share one path.

import {api, jobs} from "../api.ts"
import {data, filterIds, fmt, selection, visibleIds, clearSelection} from "../data.ts"
import {graphIds, graphTables, smartDefaults} from "../graphs/build.ts"
import {xlsx, MAX_ROWS, type Cell, type Sheet} from "../xlsx.ts"
import {defineCommand, registry, store, type GraphWin, type Win} from "../store.ts"
import {app, cascade, dockWindow, emit, fitToScreen, floatWindow, mdi, minimisedGroups, moveFixed, restoreAllMinimised, setMdi, setTheme, tile, toggleFixed, unminimise} from "./app.ts"
import {openDataSelector} from "./dataselector.ts"
import {confirmDialog, dialog, dialogOpen, download, h, notifications, notifyListeners, promptDialog, toast} from "./dom.ts"
import {newExtractionWin, RECIPES} from "./extraction.ts"
import {newGraphWin} from "./graphview.ts"
import {copyValues, deleteSelection, excludeSelection, invertSelection, keepOnly, restoreSelection, selectAll} from "./selection.ts"
import {browser} from "./sidebar.ts"
import {newTddbWin, TddbView} from "./tddb.ts"
import {LifeView, loadProfiles, newDegradationWin, newLifeWin} from "./reliability.ts"
import {contextPage, openHelp} from "../help/help.ts"
import {openDatabase, setAttributeOnSelection} from "./database.ts"
import {buildWindow, recorder} from "../workflows/engine.ts"
import {editorDialog, libraryDialog, openConsole, runsDialog, saveSessionAsWorkflow, toggleRecording} from "./workflows.ts"
import type {DbLevel} from "../store.ts"
import {findAnalyses, workspaceDialog, wsMetaSet, type OpenFn} from "./workspaces.ts"
import {ExtractionView} from "./extraction.ts"
import {preferencesDialog, savePref} from "./preferences.ts"
import {recipeEditor} from "./recipes.ts"
import {composeSvg, copyPicture, svgToPng} from "./picture.ts"
import {prefs} from "../prefs.ts"

const needWs = () => !!app.ws
const canEdit = () => !!app.ws && !app.ws.readonly

function activeWin() { return store.doc.windows[app.activeWin] }
function among(): string[] {
  const w = activeWin()
  const v = w && app.views.get(w.id) as any
  return v?.ids?.length ? v.ids : v?.built?.ids ?? visibleIds()
}

export function openWindow(win: Win) {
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
  C({name: "graph.export_svg", label: "Export graph as SVG…", menu: "File", enabled: () => !!pictureWin(), run: () => exportPicture("svg")})
  C({name: "graph.export_png", label: "Export graph as PNG…", menu: "File", enabled: () => !!pictureWin(), run: () => exportPicture("png")})
  C({name: "graph.export_data", label: "Export graph data to Excel…", menu: "File", enabled: () => !!dataWin(), run: () => exportData()})
  C({name: "report.export_graphs", label: "Export graphs to PowerPoint…", menu: "File", enabled: needWs, run: () => exportGraphs()})
  C({name: "workspace.close", label: "Close workspace", menu: "File", enabled: needWs, run: () => closeWs()})
  C({name: "app.quit", label: "Quit Paillasse", menu: "File", run: async () => {
    if (!(await confirmDialog("Quit", "Save, close the workspace and stop the Paillasse server?", "Quit"))) return
    await closeWs(); await api("quit", {}); document.body.innerHTML = "<p style='padding:2em'>Paillasse stopped. You can close this tab.</p>"
  }})
  // Edit
  C({name: "edit.undo", label: "Undo", key: "Ctrl+Z", enabled: () => canEdit() && store.canUndo, run: () => store.undo()})
  C({name: "edit.redo", label: "Redo", key: "Ctrl+Y", enabled: () => canEdit() && store.canRedo, run: () => store.redo()})
  C({name: "selection.exclude", label: "Exclude selection", key: "Del", enabled: canEdit, run: () => excludeSelection()})
  C({name: "selection.exclude_reason", label: "Exclude with a reason…", enabled: canEdit, run: () => excludeSelection(true)})
  C({name: "selection.restore", label: "Restore", key: "Ctrl+R", enabled: canEdit, run: () => restoreSelection()})
  C({name: "selection.delete", label: "Delete selection…", key: "Shift+Del", enabled: canEdit, run: () => deleteSelection()})
  C({name: "selection.keep_only", label: "Keep only the selection", enabled: canEdit, run: () => keepOnly(among())})
  C({name: "selection.all", label: "Select all", key: "Ctrl+A", run: () => selectAll(among())})
  C({name: "selection.invert", label: "Invert selection", key: "Ctrl+I", run: () => invertSelection(among())})
  C({name: "selection.clear", label: "Clear selection", key: "Esc", run: () => clearSelection()})
  C({name: "selection.toggle_mode", label: "Selection mode: curve / point", key: "M", run: () => {
    selection.mode = selection.mode === "curve" ? "point" : "curve"
    toast(`Selection mode: ${selection.mode}`); emit("selection")
  }})
  C({name: "selection.copy", label: "Copy values", key: "Ctrl+C", run: () => copyValues()})
  C({name: "graph.copy", label: "Copy graph (picture)", menu: "Edit", key: "Ctrl+Shift+C", enabled: () => !!pictureWin(), run: () => copyGraph()})
  // Analysis
  // Edit (undo and redo are in the title bar)
  C({name: "db.edit", label: "Edit database…", menu: "Edit", enabled: canEdit, run: (a?: {level?: DbLevel}) => openDatabase(a?.level)})
  C({name: "db.set_attribute", label: "Set attribute on the selected curves…", menu: "Edit", enabled: canEdit, run: () => setAttributeOnSelection()})
  C({name: "analysis.clean", label: "Check cleaning flags…", menu: "Analysis", enabled: canEdit, run: () => cleaningDialog()})
  const MEAS: Record<string, string> = {VBD: "meas=\"I(V) ramp\"", Cmax: "meas=C(V)", R: "meas=R"}
  for (const r of ["Vt_maxgm", "Vt_cc", "SS", "Ion", "Ioff", "Cmax", "R", "VBD"]) {
    C({name: `analysis.extract.${r}`, label: `Extract ${r}`, menu: "Analysis", enabled: canEdit, run: () => {
      const sel = browser.text || MEAS[r] || "meas=Id(Vg)"
      openWindow(newExtractionWin(r, sel))
    }})
  }
  C({name: "analysis.extract.Interp", label: "Extract › Value at / x at…", menu: "Analysis", enabled: canEdit, run: () =>
    openWindow(newExtractionWin("Interp", browser.text || "meas=Id(Vg)"))})
  C({name: "analysis.extract.Event", label: "Extract › Event / breakdown…", menu: "Analysis", enabled: canEdit, run: () =>
    openWindow(newExtractionWin("Event", browser.text || "meas=\"I(V) ramp\""))})
  C({name: "analysis.recipes", label: "Recipe editor (new extraction methods)…", menu: "Analysis", run: () => recipeEditor()})
  C({name: "analysis.tddb", label: "TDDB — constant voltage (CVS)", menu: "Analysis", enabled: canEdit, run: () => openWindow(newTddbWin(browser.text))})
  C({name: "analysis.tddb_ccs", label: "TDDB — constant current (CCS, Qbd)", menu: "Analysis", enabled: canEdit,
    run: () => openWindow({...newTddbWin(browser.text || "meas=V(t)"), title: "TDDB analysis (CCS)"})})
  C({name: "analysis.tddb_ramp", label: "TDDB — voltage ramps (VBD)", menu: "Analysis", enabled: canEdit,
    run: () => openWindow({...newTddbWin(browser.text || "meas=\"I(V) ramp\""), title: "Breakdown voltage (ramps)"})})
  C({name: "analysis.em", label: "EM — failure times, Black's law", menu: "Analysis", enabled: canEdit, run: () => openWindow(newLifeWin("em", browser.text))})
  for (const [k, label] of [["HCI_NMOS", "HCI NMOS (JESD28)"], ["HCI_PMOS", "HCI PMOS (JESD60)"], ["NBTI", "NBTI (JESD241)"], ["PBTI", "PBTI (JESD241)"], ["custom", "Custom drift"]])
    C({name: `analysis.degradation.${k}`, label: `Degradation — ${label}`, menu: "Analysis", enabled: canEdit,
      run: async () => { await loadProfiles(); openWindow(newDegradationWin(browser.text, k)) }})
  C({name: "analysis.nvm", label: "NVM — endurance and retention", menu: "Analysis", enabled: canEdit, run: () => openWindow(newLifeWin("nvm", browser.text))})
  // Graph
  C({name: "graph.plot_selection", label: "Plot the search", key: "Enter", enabled: canEdit, run: () => plotSelection()})
  // XY is the side bar's Plot button; the menu offers the other graph types
  for (const [t, label] of [["xy", "XY graph"], ["box", "Box plot"], ["cdf", "Cumulative distribution"], ["wafer", "Wafer map"]] as const)
    C({name: `graph.new.${t}`, label: `New ${label}`, ...(t === "xy" ? {} : {menu: "Graph"}), enabled: canEdit, run: () => plotSelection(t)})
  C({name: "graph.new_from_selection", label: "Open the selection in a new graph", enabled: canEdit, run: () => {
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
  C({name: "window.mdi", label: "Floating windows (MDI mode) on/off", menu: "Window", run: () => { setMdi(!mdi.on); savePref({mdi: mdi.on}); toast(mdi.on ? "MDI mode: windows float over the desktop" : "Docked mode: windows are tiled") }})
  C({name: "window.cascade", label: "Cascade windows (floating)", menu: "Window", run: () => cascade()})
  C({name: "window.restore_minimised", label: "Restore minimised windows", menu: "Window", enabled: () => minimisedGroups.size > 0, run: () => restoreAllMinimised()})
  C({name: "window.tile", label: "Tile windows (docked)", menu: "Window", run: () => { for (const id of store.doc.order) dockWindow(id, false); tile() }})
  C({name: "window.float", label: "Float the active window", enabled: () => !!activeWin(), run: () => floatWindow(app.activeWin)})
  C({name: "window.dock", label: "Dock the active window", enabled: () => !!activeWin(), run: () => dockWindow(app.activeWin)})
  C({name: "window.fit", label: "Fit to screen", menu: "Window", run: () => fitToScreen()})
  C({name: "window.close_active", label: "Close window", key: "Ctrl+W", enabled: () => !!activeWin() && canEdit(),
    run: () => store.dispatch("window.close", {id: app.activeWin})})
  C({name: "window.close_all", label: "Close all windows", menu: "Window", enabled: canEdit, run: async () => {
    if (!store.doc.order.length) return
    for (const id of [...store.doc.order]) store.dispatch("window.close", {id})
    toast(`Closed — Ctrl+Z reopens them one by one`)
  }})
  // View
  C({name: "view.sidebar", label: "Show/hide side bar", menu: "View", key: "Ctrl+B", run: () => toggleFixed("sidebar")})
  C({name: "view.inspector", label: "Show/hide inspector", menu: "View", key: "Ctrl+J", run: () => toggleFixed("inspector")})
  C({name: "view.sidebar_side", label: "Move side bar to the other side", run: () => moveFixed("sidebar")})
  C({name: "view.inspector_side", label: "Move inspector to the other side", run: () => moveFixed("inspector")})
  C({name: "view.theme", label: "Dark / light theme", menu: "View", run: () => { setTheme(!app.dark); savePref({theme: app.dark ? "dark" : "light"}) }})
  C({name: "edit.preferences", label: "Preferences…", menu: "Edit", key: "Ctrl+,", run: () => preferencesDialog()})
  C({name: "view.palette", label: "Command palette…", menu: "View", key: "Ctrl+K", run: () => palette()})
  C({name: "view.notifications", label: "Notifications…", menu: "View", run: () => notificationsDialog()})
  C({name: "view.search", label: "Search loaded data", menu: "View", key: "Ctrl+F", run: () => {
    sidebar()?.show?.("Data"); setTimeout(() => (document.getElementById("browser-search") as HTMLInputElement | null)?.focus(), 30)
  }})
  // Workflow
  C({name: "workflow.library", label: "Library…", menu: "Workflow", run: () => libraryDialog("all")})
  C({name: "workflow.run", label: "Run a workflow…", menu: "Workflow", enabled: canEdit, run: () => libraryDialog("run")})
  C({name: "workflow.record", label: "Record / stop recording", menu: "Workflow", enabled: () => recorder.on || canEdit(), run: () => toggleRecording()})
  C({name: "workflow.save_session", label: "Save session as workflow…", menu: "Workflow", enabled: needWs, run: () => saveSessionAsWorkflow()})
  C({name: "workflow.editor", label: "Workflow editor…", menu: "Workflow", run: () => libraryDialog("edit")})
  C({name: "workflow.new", label: "New workflow", run: () => editorDialog({schema: "paillasse-workflow/1", name: "my-workflow", title: "My workflow", version: 1, inputs: [], params: [], steps: [{id: "s1", script: ""}]}, null)})
  C({name: "workflow.console", label: "Script console", menu: "Workflow", key: "Ctrl+Shift+E", run: () => openConsole()})
  C({name: "workflow.runs", label: "Runs and reports (live and recent)…", menu: "Workflow", enabled: needWs, run: () => runsDialog()})
  C({name: "workflow.log", label: "Show session commands", menu: "Workflow", run: () => sidebar()?.show?.("Workflow")})
  // opens a window from a short description: used by workflows and scripts
  C({name: "window.new", label: "Open a window (by description)", enabled: canEdit, run: (a: any) => { const w = buildWindow(a); openWindow(w); return w.id }})
  // Help
  C({name: "help.manual", label: "Manual (help on the active window)", menu: "Help", key: "F1", run: () => openHelp(contextPage())})
  C({name: "help.getting_started", label: "Getting started", menu: "Help", run: () => openHelp("getting-started")})
  C({name: "help.standards", label: "Standards pages (one per mechanism)", menu: "Help", run: () => openHelp("standards")})
  C({name: "help.examples", label: "Examples and demos", menu: "Help", run: () => openHelp("examples")})
  C({name: "help.shortcuts", label: "Keyboard shortcuts", menu: "Help", run: () => openHelp("shortcuts")})
  C({name: "help.about", label: "About Paillasse", menu: "Help", run: () => dialog("About", c => ({
    body: h("div", {}, h("p", {}, `Paillasse ${app.version} — standalone mockup.`), h("p", {class: "muted"},
      "Every IT component runs locally behind an interface: mock data provider, local files, SQLite results store, file wafer geometry, local identity proxy. JEDEC values are provisional until milestone 0b.")),
    foot: [h("button", {onclick: () => c(null)}, "Close")]}))})
}

// ------------------------------------------------------------------ title bar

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

/** Right part of the title bar: undo/redo (their only buttons), then workspace and user. */
export function buildTitleTools(el: HTMLElement) {
  const render = () => {
    el.innerHTML = ""
    for (const [cmd, ico] of [["edit.undo", "↶"], ["edit.redo", "↷"]]) {
      const c = registry.get(cmd)!
      el.append(h("button", {class: "icon", "data-cmd": cmd, title: `${c.label} (${c.key})`, "aria-label": c.label,
        disabled: c.enabled ? !c.enabled() : false, onclick: () => run(cmd)}, ico))
    }
    el.append(h("span", {class: "grow"}),
      h("span", {"data-title": "workspace", class: "ws-name"}, app.ws ? `${app.ws.owner}/${app.ws.name}${app.ws.readonly ? " (read-only)" : ""}` : "no workspace"),
      h("span", {"data-title": "user"}, app.user, app.admin ? h("span", {class: "badge"}, "admin") : ""))
  }
  render()
  return render
}

export async function run(name: string, args: any = {}) {
  const c = registry.get(name)
  if (!c) return
  if (c.enabled && !c.enabled()) { toast(app.ws?.readonly ? "This workspace is open read-only" : `${c.label}: not available now`, "warning"); return }
  try { await store.exec(name, args) } catch (e) { toast(String((e as Error | undefined)?.message ?? e ?? "failed"), "error") }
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
    const imgs = await windowImages(w, false)
    for (const img of imgs) {
      const name = `img${k++}.png`
      fd.append("images", img.blob, name)
      graphs.push({title: img.title, image: name, caption: w.kind === "graph" ? `${(w as GraphWin).y} vs ${(w as GraphWin).x}${(w as GraphWin).groupBy ? ` · group by ${(w as GraphWin).groupBy}` : ""}` : ""})
    }
    if (v instanceof ExtractionView) tables.push(v.tableRows())
    if (v instanceof TddbView) { tables.push(...v.tables()); jedec = (v as any).res?.checks ?? jedec }
    if (v instanceof LifeView) { tables.push(...v.tables()); jedec = [...jedec, ...v.checks()] }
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

/** The windows that draw plots (graphs, extraction, TDDB, EM, degradation, NVM), in the order
 * they were opened. */
function plotWindows(): Win[] {
  const d = store.doc
  return d.order.map(id => d.windows[id]).filter(w => w && !!app.views.get(w.id)?.png)
}

/** The pictures of a window. A window in a hidden tab is brought to the front so its plots have a
 * size to draw at; `large`: a docked window is maximised for the picture, then put back. */
async function windowImages(w: Win, large: boolean): Promise<{title: string; blob: Blob}[]> {
  const v = app.views.get(w.id)
  if (!v?.png) return []
  const g0 = app.dv?.getPanel(w.id)?.group
  const wasMinimised = !!g0 && minimisedGroups.has(g0.id)
  const again = unminimise(w.id)
  const panel = app.dv?.getPanel(w.id)
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
  const front = app.dv?.activePanel
  const docked = panel && panel.group.api.location.type === "grid"
  const maximise = large && docked && !panel.group.api.isMaximized()
  // a hidden window (minimised, in a hidden tab) has no size: it is drawn again once shown
  if (panel && (wasMinimised || !panel.api.isVisible || maximise)) {
    panel.api.setActive()
    if (maximise) panel.group.api.maximize()
    await wait(600); v.update(); await wait(500)
  }
  try { return await v.png() } catch { toast(`${w.title}: no picture`, "warning"); return [] }
  finally {
    if (maximise) panel!.group.api.exitMaximized()
    if (front && front !== panel) front.api.setActive()
    again()
  }
}

// ------------------------------------------------------------------ pictures: copy, SVG, PNG

/** The window a picture is taken of: the active window (the last one clicked), when it has plots. */
export function pictureWin(): Win | null {
  const w = activeWin()
  if (w && app.views.get(w.id)?.pictureParts) return w
  return null
}

/** The window's picture, as composeSvg makes it. A minimised window or one in a hidden tab is
 * shown for the picture, then put back. */
async function windowSvg(w: Win) {
  const v = app.views.get(w.id)
  if (!v?.pictureParts) return null
  const again = unminimise(w.id)
  const panel = app.dv?.getPanel(w.id)
  const front = app.dv?.activePanel
  try {
    if (panel && !panel.api.isVisible) { panel.api.setActive(); await new Promise(r => setTimeout(r, 600)); v.update(); await new Promise(r => setTimeout(r, 400)) }
    return await composeSvg(v.pictureParts())
  } finally {
    if (front && front !== panel) front.api.setActive()
    again()
  }
}

const fileName = (w: Win, ext: string) => `${(w.title || "graph").replace(/[\\/:*?"<>|]+/g, "_").trim() || "graph"}.${ext}`

function copyGraph() {
  const w = pictureWin()
  if (!w) return toast("Select a graph window first", "warning")
  const what = prefs.export.clipboard === "both" ? "PNG and SVG" : prefs.export.clipboard.toUpperCase()
  copyPicture(() => windowSvg(w))
    .then(() => toast(`Graph copied (${what}${prefs.export.clipboard !== "svg" ? `, ${prefs.export.dpi} dpi` : ""}): paste it in PowerPoint, Word…`))
    .catch(e => toast(`Not copied: ${e.message}`, "error"))
}

async function exportPicture(kind: "svg" | "png") {
  const w = pictureWin()
  if (!w) return toast("Select a graph window first", "warning")
  const pic = await windowSvg(w)
  if (!pic) return toast(`${w.title}: no plot to export`, "warning")
  if (kind === "svg") download(new Blob([pic.svg], {type: "image/svg+xml"}), fileName(w, "svg"))
  else download(await svgToPng(pic), fileName(w, "png"))
}

// ------------------------------------------------------------------ data: Excel

const ABOUT = "About" // the sheet that says what was exported

/** The window whose data File › Export graph data writes: the active window, when it shows data. */
function dataWin(): Win | null {
  const w = activeWin()
  if (!w) return null
  const v = app.views.get(w.id) as any
  return w.kind === "graph" || v?.allRows || v?.tables ? w : null
}

const cellOf = (v: any): Cell => v === null || v === undefined ? null : typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? v
  : Array.isArray(v) ? v.map(x => typeof x === "number" ? fmt(x, 6) : String(x)).join(" – ") : JSON.stringify(v)

/** File › Export graph data to Excel: what the active window shows, as tables. A graph gives its
 * points (XY) or its values per unit and statistics (box plot, distribution), or its dies (wafer
 * map); an extraction window its table and statistics; TDDB and the reliability windows their
 * devices and results. With curves or points selected in the window, the choice of exporting
 * only them or everything. */
async function exportData() {
  const w = dataWin()
  if (!w) return toast("Click a graph or analysis window first", "warning")
  const v = app.views.get(w.id) as any
  const sheets: Sheet[] = []
  const about: Cell[][] = [["window", w.title], ["exported", new Date().toISOString().slice(0, 19).replace("T", " ")]]
  if (w.kind === "graph") {
    const g = w as GraphWin
    const ids = graphIds(g)
    const selIds = ids.filter(id => selection.curves.has(id))
    const pts = new Map([...selection.points].filter(([id, s]) => s.size && ids.includes(id)))
    let scope: "all" | "sel" = "all"
    if (selIds.length) {
      const npts = [...pts.values()].reduce((t, s) => t + s.size, 0)
      const what = npts && g.type === "xy" ? `${npts} selected point${npts > 1 ? "s" : ""} of ${pts.size} curve${pts.size > 1 ? "s" : ""}` : `${selIds.length} selected curve${selIds.length > 1 ? "s" : ""}`
      const r = await dialog<"all" | "sel">("Export graph data", close => {
        const sel = h("button", {class: "primary", "data-action": "export-selected", onclick: () => close("sel")}, `Selection: ${what}`)
        return {body: h("p", {}, `${g.title}: ${ids.length} curves in the graph.`),
          foot: [h("button", {onclick: () => close(null)}, "Cancel"), h("button", {"data-action": "export-all", onclick: () => close("all")}, `Everything (${ids.length} curves)`), sel], focus: sel}
      })
      if (!r) return
      scope = r
    }
    const only = scope === "sel" ? new Set(selIds) : undefined
    const tables = graphTables(g, store.doc, only, scope === "sel" && g.type === "xy" && pts.size ? pts : undefined)
    for (const t of tables) sheets.push({name: t.name, columns: t.columns, rows: t.rows})
    about.push(["graph", g.type], ["x", g.x], ["y", g.y], ...(g.y2 ? [["y2", g.y2]] : []) as Cell[][], ["filter", g.filter], ["group by", g.groupBy],
      ["colour by", g.colourBy], ["curves", only ? `${only.size} selected of ${ids.length}` : `${ids.length}`],
      ...tables.filter(t => t.note).map(t => [`sheet ${t.name}`, t.note!] as Cell[]))
    const big = tables.find(t => t.rows.length >= MAX_ROWS)
    if (big) toast(`${big.name}: more than ${MAX_ROWS - 1} rows, cut at Excel's limit`, "warning")
  } else {
    const tabs: {title: string; columns: string[]; rows: any[][]}[] = []
    if (v.allRows) tabs.push(v.allRows())
    if (v.tableRows) tabs.push(v.tableRows())
    if (v.deviceRows) { const d = v.deviceRows(); if (d) tabs.push(d) }
    if (v.tables) tabs.push(...v.tables())
    for (const t of tabs) sheets.push({name: t.title.replace(/^(Extraction|TDDB)\s*/, "") || t.title, columns: t.columns, rows: t.rows.map(r => r.map(cellOf))})
  }
  if (!sheets.some(s => s.rows.length)) return toast(`${w.title}: no data to export`, "warning")
  sheets.push({columns: ["", ""], rows: about, name: ABOUT})
  const bytes = await xlsx(sheets)
  download(new Blob([bytes as BlobPart], {type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}), fileName(w, "xlsx"))
  toast(`${fileName(w, "xlsx")}: ${sheets.filter(s => s.name !== ABOUT).map(s => `${s.name} (${s.rows.length} rows)`).join(", ")}`)
}

/** File › Export graphs to PowerPoint: one slide per graph, the slide's title being the graph's. */
async function exportGraphs() {
  const wins = plotWindows()
  if (!wins.length) return toast("No graph in this workspace: open one first (Graph › New graph)", "warning")
  const pick = new Map<string, HTMLInputElement>()
  const list = h("div", {class: "pp-list"})
  for (const w of wins) {
    const cb = h("input", {type: "checkbox", checked: true, "data-win": w.id}) as HTMLInputElement
    pick.set(w.id, cb)
    list.append(h("label", {class: "row"}, cb, ` ${w.title}`, h("span", {class: "muted"}, ` · ${w.kind === "graph" ? `${(w as GraphWin).type} graph` : w.kind}`)))
  }
  const all = (on: boolean) => pick.forEach(cb => { cb.checked = on })
  const large = h("input", {type: "checkbox", checked: true, "data-field": "pp-large"}) as HTMLInputElement
  const ok = await dialog<boolean>("Export graphs to PowerPoint", c => ({
    body: h("div", {style: {minWidth: "460px"}},
      h("p", {class: "muted"}, "One slide per graph, titled with the graph's title. A window with several panels (wafer maps per wafer, panels by…) has them side by side on its slide."),
      h("div", {class: "row"}, h("button", {onclick: () => all(true)}, "All"), h("button", {onclick: () => all(false)}, "None")),
      list, h("label", {class: "check"}, large, " Draw each graph at full size for its slide (the windows are enlarged one by one, then put back)")),
    foot: [h("button", {onclick: () => c(false)}, "Cancel"), h("button", {class: "primary", "data-action": "export-graphs", onclick: () => c(true)}, "Export")]}), "", "report")
  if (!ok) return
  const chosen = wins.filter(w => pick.get(w.id)?.checked)
  if (!chosen.length) return toast("No graph chosen", "warning")
  const fd = new FormData()
  const slides: {title: string; images: string[]; caption: string}[] = []
  let k = 0
  jobs.running++; jobs.listeners.forEach(f => f())
  try {
    for (const [i, w] of chosen.entries()) {
      toast(`Drawing ${i + 1} of ${chosen.length}: ${w.title}`, "info", 1500)
      const names: string[] = []
      for (const img of await windowImages(w, large.checked)) {
        const name = `g${k++}.png`
        fd.append("images", img.blob, name)
        names.push(name)
      }
      const g = w.kind === "graph" ? w as GraphWin : null
      slides.push({title: w.title, images: names, caption: g ? `${g.y}${g.type === "xy" ? ` vs ${g.x}` : ""}${g.groupBy ? ` · group by ${g.groupBy}` : ""}${g.colourBy ? ` · colour by ${g.colourBy}` : ""}` : ""})
    }
    fd.append("spec", JSON.stringify({kind: "graphs", title: app.ws?.name ?? "graphs", slides}))
    const r = await fetch(`api/ws/${data.session}/report`, {method: "POST", body: fd})
    if (!r.ok) throw new Error(await r.text())
    const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "graphs.pptx"
    download(await r.blob(), name)
    toast(`${slides.length} slide(s): ${name} saved in your reports folder and downloaded`)
  } catch (e) { toast(`Export failed: ${(e as Error).message}`, "error") } finally { jobs.running--; jobs.listeners.forEach(f => f()) }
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
      nFlag ? h("span", {"data-status": "flags", class: "warn-text", title: "Analysis › Check cleaning flags"}, `⚑ ${nFlag} flagged`) : "",
      h("span", {class: "grow"}),
      jobs.running ? h("span", {"data-status": "jobs"}, `⏳ ${jobs.running} job${jobs.running > 1 ? "s" : ""}`) : "",
      h("span", {"data-status": "sync", title: s.msg, class: s.state === "offline" ? "warn-text" : ""},
        {saved: "✓ saved", syncing: `⟳ saving${s.pending ? ` (${s.pending})` : ""}`, offline: `⚠ offline${s.pending ? ` · ${s.pending} pending` : ""}`, readonly: "read-only", none: ""}[s.state]),
      unread || app.warnings.length ? h("span", {"data-status": "notifications", title: "View › Notifications"}, `🔔${unread ? " " + unread : ""}${app.warnings.length ? " ⚠" : ""}`) : "")
  }
  render()
  return render
}

export {promptDialog}
