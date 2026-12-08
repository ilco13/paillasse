// Entry point: session → desktop → workspace. Wires the store, sync, views and status bar.

import {loadPrefs, onPrefs} from "./prefs.ts"
import "dockview/dist/styles/dockview.css"
import "./style.css"
import {api, ApiError, jobs, Sync} from "./api.ts"
import {addMetas, data, ensureArrays, resetData, selection, visibleIds} from "./data.ts"
import {emptyDoc, registry, store} from "./store.ts"
import {recordLog, recorder} from "./workflows/engine.ts"
import {ConsoleView} from "./ui/workflows.ts"
import {addFixedPanels, app, emit, initDesktop, mdi, restoreLayout, setMdi, setTheme, syncPanels} from "./ui/app.ts"
import {buildMenubar, buildStatusbar, buildTitleTools, installShortcuts, registerUiCommands} from "./ui/commands.ts"
import {confirmDialog, h, notifyListeners, reportClientError, toast} from "./ui/dom.ts"
import {ExtractionView, loadRecipes} from "./ui/extraction.ts"
import {GraphView} from "./ui/graphview.ts"
import {inspectorView} from "./ui/inspector.ts"
import {commandLog, sidebarView} from "./ui/sidebar.ts"
import {TddbView} from "./ui/tddb.ts"
import {LifeView} from "./ui/reliability.ts"
import {DatabaseView} from "./ui/database.ts"
import {HelpView, openHelp} from "./help/help.ts"
import {workspaceDialog} from "./ui/workspaces.ts"

;(window as any).__paillasse = store
;(window as any).__paillasseData = {data, selection, app}

window.addEventListener("error", e => reportClientError(`${e.message} at ${e.filename}:${e.lineno}`))
window.addEventListener("unhandledrejection", e => { reportClientError(String(e.reason?.stack ?? e.reason)); toast(String(e.reason?.message ?? e.reason), "error") })
document.addEventListener("securitypolicyviolation", e => reportClientError(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`))

app.factories = {
  graph: w => new GraphView(w as any),
  extraction: w => new ExtractionView(w as any),
  tddb: w => new TddbView(w as any),
  em: w => new LifeView(w as any),
  degradation: w => new LifeView(w as any),
  nvm: w => new LifeView(w as any),
  database: w => new DatabaseView(w as any),
}
let sidebar: ReturnType<typeof sidebarView> | null = null
app.fixed = {
  sidebar: () => (sidebar = sidebarView()),
  inspector: () => inspectorView(),
  desk: () => ({element: h("div", {class: "pane desk"}), update() {}}),
  help: () => new HelpView(),
  console: () => new ConsoleView(),
}
recorder.listeners.add(() => emit("recorder"))
window.addEventListener("paillasse:help", e => openHelp((e as CustomEvent).detail))

async function openWorkspace(owner: string, name: string, readonly: boolean, session?: string) {
  if (app.ws && !session) await closeWorkspace()
  let r: any
  try {
    r = await api("workspaces/open", {owner, name, readonly, session}, {job: "open workspace"})
  } catch (e) {
    // the same user still holds it (another tab, or a tab that was closed abruptly): offer to take over
    if (!session && e instanceof ApiError && e.status === 423 && String(e.message).includes(`by ${app.user};`)) {
      if (!(await confirmDialog("Workspace already open", `${owner}/${name} is open in another tab or window. Take it over here? The other tab becomes read-only.`, "Take over")))
        return openWorkspace(owner, name, true)
      r = await api("workspaces/open", {owner, name, readonly, takeover: true}, {job: "open workspace"})
    } else if (session && e instanceof ApiError && e.status === 423) {
      // taken over elsewhere: this tab stays as it is, read-only
      app.ws!.readonly = true; store.readonly = true; app.sync!.readonly = true
      toast("This workspace was taken over in another tab: this one is now read-only", "warning", 10000)
      emit("ws"); return
    } else throw e
  }
  data.session = r.session
  app.ws = {owner: r.owner, name: r.name, session: r.session, readonly: r.readonly, private: r.meta?.private === "1"}
  store.readonly = r.readonly
  if (session) { app.sync!.restore(r.last_seq); return }
  resetData()
  addMetas(r.curves)
  const st = r.state ?? {}
  store.restore(st)
  app.sync!.readonly = r.readonly
  app.sync!.restore(r.last_seq)
  app.sync!.flush()
  syncPanels()
  if (!restoreLayout(st.layout ?? null)) syncPanels()
  if (r.changed_sources?.length) {
    const msg = `${r.changed_sources.length} source file(s) changed since they were loaded: ${r.changed_sources.slice(0, 3).join(", ")}`
    app.warnings.push(msg); toast(msg, "warning", 8000)
  }
  if (r.readonly) toast(`${owner}/${name} opened read-only`, "warning")
  history.replaceState(null, "", `#${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`)
  emit("ws")
  // cleaning flags are recomputed (they are not stored); arrays load in the background
  const ids = visibleIds()
  if (ids.length) {
    api(`ws/${r.session}/clean`, {ids, excluded_points: {}}, {job: "cleaning rules"}).then(c => addMetas([], c.flags))
    ensureArrays(ids)
  }
}

async function closeWorkspace() {
  if (!app.ws) return
  app.sync?.touchState(); app.sync?.flush()
  await new Promise(r => setTimeout(r, 300))
  await api(`ws/${app.ws.session}/close`, {}).catch(() => {})
  app.ws = null; data.session = ""
  store.restore({doc: emptyDoc()})
  resetData()
  syncPanels()
  history.replaceState(null, "", "#")
  emit("ws")
}

async function boot() {
  const s = await api("session")
  app.user = s.user; app.admin = s.admin; app.version = s.version
  store.user = s.user
  setTheme(localStorage.getItem("paillasse:theme") === "dark") // first paint; the preferences decide below
  onPrefs((p, before) => {
    if ((p.theme === "dark") !== app.dark) setTheme(p.theme === "dark")
    if (p.mdi !== mdi.on && app.dv) setMdi(p.mdi)
    else mdi.on = p.mdi
    if (JSON.stringify(p) !== JSON.stringify(before)) for (const v of app.views.values()) v.update()
  })
  await loadPrefs(() => api("preferences"))
  document.title = `Paillasse — ${s.user}`
  await loadRecipes()

  app.sync = new Sync({
    session: () => data.session || null,
    key: () => app.ws ? `${app.ws.owner}/${app.ws.name}` : null,
    state: () => ({...store.snapshot(), layout: app.layout}),
    history: {delta: () => store.history(), saved: (d, ok) => store.historySaved(d, ok), unsaved: () => store.historyUnsaved()},
    reopen: async () => { if (app.ws) await openWorkspace(app.ws.owner, app.ws.name, app.ws.readonly, app.ws.session) },
    onState: (state, pending, msg) => { app.syncState = {state, pending, msg: msg ?? ""}; renderStatus() },
  })
  store.log = cmd => {
    commandLog.push({name: cmd.name, at: cmd.at, args: registry.get(cmd.name)?.undoable || cmd.name.startsWith("edit.") ? cmd.args : undefined})
    recordLog(cmd)
    if (commandLog.length > 500) commandLog.shift()
    if (app.ws && !app.ws.readonly && !cmd.name.startsWith("selection.set")) app.sync!.push(cmd)
  }

  registerUiCommands((o, n, ro) => openWorkspace(o, n, ro), closeWorkspace, () => sidebar)
  buildMenubar(document.getElementById("menubar")!)
  const renderTools = buildTitleTools(document.getElementById("titletools")!)
  const renderStatus = buildStatusbar(document.getElementById("statusbar")!)
  ;(globalThis as any).__renderStatus = renderStatus
  installShortcuts()

  initDesktop(document.getElementById("desktop")!)
  addFixedPanels(!localStorage.getItem("paillasse:hide:sidebar"), !localStorage.getItem("paillasse:hide:inspector"))

  let raf = 0
  const refresh = (why: string) => {
    if (raf) return
    raf = requestAnimationFrame(() => {
      raf = 0
      for (const v of app.views.values()) v.update()
      for (const v of app.fixedViews.values()) v.update()
      renderTools(); renderStatus()
    })
    void why
  }
  store.subscribe(why => {
    if (why !== "restore") syncPanels()
    // a load or restore may need arrays
    if (why === "data.add_load" || why === "edit.undo" || why === "edit.redo") ensureArrays(visibleIds())
    refresh(why)
  })
  data.listeners.add(refresh)
  app.listeners.add(why => {
    if (why === "cursor") { for (const v of app.fixedViews.values()) if (!selection.curves.size) v.update(); renderStatus(); return }
    refresh(why)
  })
  jobs.listeners.add(() => renderStatus())
  notifyListeners.add(() => renderStatus())
  window.addEventListener("resize", () => { if (app.dv) app.dv.layout(innerWidth, document.getElementById("desktop")!.clientHeight) })
  window.addEventListener("beforeunload", () => { app.sync?.touchState(); app.sync?.flush() })
  // closing the tab closes the workspace (written back, lease released) once pending commands are sent
  window.addEventListener("pagehide", () => {
    if (app.ws) navigator.sendBeacon(`api/ws/${app.ws.session}/close?beacon=1`, new Blob(["{}"], {type: "application/json"}))
  })

  // reopen the workspace named in the URL, else ask
  const m = /^#([^/]+)\/(.+)$/.exec(location.hash)
  if (m) {
    const owner = decodeURIComponent(m[1]), name = decodeURIComponent(m[2])
    try { await openWorkspace(owner, name, owner !== app.user); return } catch (e) { toast(String((e as Error).message), "warning") }
  }
  await workspaceDialog((o, n, ro) => openWorkspace(o, n, ro), true)
}

function renderStatus() { (globalThis as any).__renderStatus?.() }

boot().catch(e => {
  reportClientError(String(e?.stack ?? e))
  const pre = document.createElement("pre")
  pre.textContent = String(e?.message ?? e) // text, never markup: the message may quote server data
  const box = document.createElement("div")
  box.className = "pane"; box.style.padding = "2em"
  box.append(Object.assign(document.createElement("h2"), {textContent: "Paillasse could not start"}), pre)
  document.getElementById("desktop")!.replaceChildren(box)
})
