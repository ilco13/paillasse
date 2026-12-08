// Application context: dockview desktop, theme, active window, cursor, workspace, panels.

import type {PicturePart} from "./picture.ts"
import {createDockview, themeDark, themeLight, type DockviewApi, type IContentRenderer} from "dockview"
import {store, type Win} from "../store.ts"
import type {Sync, SyncState} from "../api.ts"
import {h} from "./dom.ts"

export interface WinView {
  element: HTMLElement
  update(): void
  png?(): Promise<{title: string; blob: Blob}[]>
  /** the plots of the window, for Copy graph and SVG / PNG export */
  pictureParts?(): PicturePart[]
  dispose(): void
  focusTarget?(): HTMLElement | null
}

export const app = {
  dv: null as DockviewApi | null,
  dark: false,
  user: "",
  admin: false,
  version: "",
  activeWin: "" as string,
  cursor: {x: null as number | null, y: null as number | null, y2: null as number | null},
  ws: null as null | {owner: string; name: string; session: string; readonly: boolean; private: boolean},
  sync: null as Sync | null,
  syncState: {state: "none" as SyncState, pending: 0, msg: ""},
  views: new Map<string, WinView>(),
  factories: {} as Record<string, (win: Win) => WinView>,
  fixed: {} as Record<string, () => {element: HTMLElement; update(): void}>,
  fixedViews: new Map<string, {element: HTMLElement; update(): void}>(),
  layout: null as null | {screen: {w: number; h: number; dpr: number}; json: any; minimised?: string[]},
  restoringLayout: false,
  listeners: new Set<(why: string) => void>(),
  warnings: [] as string[],
}

export function emit(why: string) { app.listeners.forEach(f => f(why)) }

export function setTheme(dark: boolean) {
  app.dark = dark
  document.documentElement.classList.toggle("dark", dark)
  app.dv?.updateOptions({theme: dark ? themeDark : themeLight})
  localStorage.setItem("paillasse:theme", dark ? "dark" : "light")
  for (const v of app.views.values()) v.update()
  emit("theme")
}

export function initDesktop(el: HTMLElement) {
  const dv = createDockview(el, {
    theme: app.dark ? themeDark : themeLight,
    createComponent: opts => {
      const fixed = app.fixed[opts.name]
      if (fixed) {
        const v = fixed()
        app.fixedViews.set(opts.name, v)
        return {element: v.element, init() { v.update() }} as IContentRenderer
      }
      const win = store.doc.windows[opts.id]
      const make = win && app.factories[win.kind]
      if (!win || !make) return {element: h("div", {class: "pane"}, "window not found"), init() {}} as IContentRenderer
      const view = make(win)
      app.views.set(opts.id, view)
      return {element: view.element, init() { requestAnimationFrame(() => view.update()) }, dispose() { view.dispose(); app.views.delete(opts.id) }} as IContentRenderer
    },
    floatingGroupBounds: "boundedWithinViewport",
    // window buttons on every tab bar: float/dock (MDI) and maximise
    createRightHeaderActionComponent: group => {
      const el = h("div", {class: "win-actions"})
      const render = () => {
        el.innerHTML = ""
        if (group.panels.some(p => app.fixed[p.id])) {
          el.append(h("button", {title: "Move to the other side", "aria-label": "move side bar", onclick: () => moveFixed(group.panels[0].id as any)}, "⇄"))
          return
        }
        const floating = group.api.location.type === "floating"
        el.append(
          floating ? h("button", {title: "Minimise (restore it from the bar at the bottom of the desktop)", "aria-label": "minimise", "data-action": "win-minimise",
            onclick: () => minimiseGroup(group)}, "▁") : "",
          h("button", {title: floating ? "Dock this window" : "Float this window (MDI)", "aria-label": floating ? "dock" : "float",
            onclick: () => { const p = group.activePanel; if (p) floating ? dockWindow(p.id) : floatWindow(p.id) }}, floating ? "⊟" : "⧉"),
          floating ? h("button", {title: "Maximise / restore", "aria-label": "maximise", "data-action": "win-maximise", onclick: () => toggleFloatMax(group)}, "□")
            : h("button", {title: "Maximise / restore", "aria-label": "maximise", onclick: () => group.api.isMaximized() ? group.api.exitMaximized() : group.api.maximize()}, "□"))
      }
      return {element: el, init: () => { render(); group.api.onDidLocationChange(() => { render(); if (group.api.location.type !== "floating") forgetMinimised(group.id) }) }, dispose() {}} as any
    },
  })
  app.dv = dv
  dv.onDidRemoveGroup(g => forgetMinimised(g.id))
  dv.onDidActivePanelChange(e => {
    const id = (e as any)?.panel?.id ?? (e as any)?.id
    if (id && store.doc.windows[id]) { app.activeWin = id; emit("active") }
  })
  dv.onDidRemovePanel(p => {
    // closing a window from its tab is a command (undoable); undo reopens it
    if (store.doc.windows[p.id] && !syncing && !app.restoringLayout) store.dispatch("window.close", {id: p.id})
  })
  dv.onDidLayoutChange(() => {
    if (app.restoringLayout || syncing) return
    saveLayout()
  })
  return dv
}

let syncing = false

/** Make dockview panels follow the document windows (after undo/redo or reopening). */
export function syncPanels() {
  const dv = app.dv
  if (!dv) return
  syncing = true
  try {
    for (const p of [...dv.panels]) {
      if (app.fixed[p.id]) continue
      if (!store.doc.windows[p.id]) dv.removePanel(p)
    }
    for (const id of store.doc.order) {
      const w = store.doc.windows[id]
      if (!w) continue
      const p = dv.getPanel(id)
      if (!p) addWinPanel(w)
      else if (p.title !== w.title) p.api.setTitle(w.title)
    }
  } finally { syncing = false }
  for (const v of app.views.values()) v.update()
}

/** MDI mode: new windows open as floating windows, cascaded over the desktop. */
export const mdi = {on: localStorage.getItem("paillasse:mdi") === "1", n: 0}

export function setMdi(on: boolean) {
  mdi.on = on
  localStorage.setItem("paillasse:mdi", on ? "1" : "")
  if (on) cascade(); else { restoreAllMinimised(); for (const id of store.doc.order) dockWindow(id, false) }
  saveLayout()
}

function cascadeBox(i: number) {
  const el = document.getElementById("desktop")!
  const W = el.clientWidth, H = el.clientHeight
  const width = Math.min(760, Math.max(360, W * 0.5)), height = Math.min(520, Math.max(260, H * 0.6))
  const step = 32, k = i % Math.max(1, Math.floor((H - height) / step))
  return {x: 350 + k * step, y: 20 + k * step, width: Math.min(width, W - 360 - k * step), height}
}

/** The empty desktop behind floating windows, so the side panels keep their width. */
function ensureDesk() {
  const dv = app.dv!
  const gridWins = dv.groups.some(g => g.api.location.type === "grid" && g.panels.some(p => !app.fixed[p.id]))
  const desk = dv.getPanel("desk")
  if (!gridWins && !desk) {
    syncing = true
    try {
      const ref = dv.getPanel("sidebar")
      const np = dv.addPanel({id: "desk", component: "desk", title: "Desktop", position: ref ? {referencePanel: "sidebar", direction: "right"} as any : undefined})
      ;(np.group as any).header.hidden = true
      dv.getPanel("sidebar")?.group.api.setSize({width: 330})
      dv.getPanel("inspector")?.group.api.setSize({width: 270})
    } finally { syncing = false }
  } else if (gridWins && desk) {
    syncing = true
    try { dv.removePanel(desk) } finally { syncing = false }
  }
}

export function floatWindow(id: string, save = true) {
  const dv = app.dv!, p = dv.getPanel(id)
  if (!p || p.group.api.location.type === "floating") return
  dv.addFloatingGroup(p, cascadeBox(mdi.n++))
  ensureDesk()
  if (save) saveLayout()
}

export function dockWindow(id: string, save = true) {
  const dv = app.dv!, p = dv.getPanel(id)
  if (!p || p.group.api.location.type !== "floating") return
  if (minimisedGroups.has(p.group.id)) restoreGroup(p.group, false)
  const target = dv.groups.find(g => g.api.location.type === "grid" && !g.panels.some(x => app.fixed[x.id]))
  const desk = dv.getPanel("desk")
  if (target) p.api.moveTo({group: target, position: "center"})
  else if (desk) p.api.moveTo({group: desk.group, position: "center"})
  else {
    const side = dv.getPanel("sidebar")?.group
    if (side) p.api.moveTo({group: side, position: "right"})
  }
  if (desk && dv.getPanel("desk")) { (desk.group as any).header.hidden = false; ensureDesk() }
  if (save) saveLayout()
}

// ------------------------------------------------------------------ minimised floating windows

/** Floating (MDI) groups that are minimised: hidden, with a button each in the bar at the bottom
 * of the desktop. Kept in the saved layout (never undone, like the rest of the layout). */
export const minimisedGroups = new Set<string>()
const floatMax = new Map<string, any>()

type Group = DockviewApi["groups"][number]
function overlayOf(g: Group): any {
  return (app.dv as any)?.component?.floatingGroups?.find((f: any) => f.group === g)?.overlay
}
function floatBox(g: Group): HTMLElement | null {
  return overlayOf(g)?.element ?? (g as any).element?.closest?.(".dv-resize-container") ?? null
}

export function minimiseGroup(g: Group, save = true) {
  if (g.api.location.type !== "floating") return
  const box = floatBox(g)
  if (!box) return
  box.style.display = "none"
  minimisedGroups.add(g.id)
  renderMdiBar()
  if (save) saveLayout()
}

export function restoreGroup(g: Group, save = true) {
  const box = floatBox(g)
  if (box) box.style.display = ""
  minimisedGroups.delete(g.id)
  renderMdiBar()
  if (save) saveLayout()
}

/** The window's group is shown again if it was minimised; returns a function that minimises it
 * again (for taking a picture of a minimised window). */
export function unminimise(panelId: string): () => void {
  const g = app.dv?.getPanel(panelId)?.group
  if (!g || !minimisedGroups.has(g.id)) return () => {}
  restoreGroup(g, false)
  return () => minimiseGroup(g, false)
}

/** Bring a window to the front, restoring it first if it is minimised. */
export function showWindow(id: string) {
  const p = app.dv?.getPanel(id)
  if (!p) return
  if (minimisedGroups.has(p.group.id)) restoreGroup(p.group)
  p.api.setActive()
}

export function restoreAllMinimised() {
  for (const g of app.dv?.groups ?? []) if (minimisedGroups.has(g.id)) restoreGroup(g, false)
  saveLayout()
}

function forgetMinimised(id: string) {
  if (!minimisedGroups.delete(id)) return
  renderMdiBar()
}

/** A floating window fills the desktop, or goes back to where it was. */
export function toggleFloatMax(g: Group) {
  const ov = overlayOf(g)
  if (!ov?.setBounds) return
  const el = document.getElementById("desktop")!
  const prev = floatMax.get(g.id)
  if (prev) { ov.setBounds(prev); floatMax.delete(g.id) }
  else { floatMax.set(g.id, ov.toJSON()); ov.setBounds({left: 0, top: 0, width: el.clientWidth, height: el.clientHeight}) }
  saveLayout()
}

/** The bar of minimised windows, at the bottom of the desktop. */
export function renderMdiBar() {
  const desk = document.getElementById("desktop")
  if (!desk) return
  let bar = desk.querySelector<HTMLElement>(":scope > .mdi-bar")
  const groups = (app.dv?.groups ?? []).filter(g => minimisedGroups.has(g.id))
  if (!groups.length) { bar?.remove(); return }
  if (!bar) { bar = h("div", {class: "mdi-bar", role: "toolbar", "aria-label": "minimised windows"}); desk.append(bar) }
  bar.innerHTML = ""
  for (const g of groups) {
    const titles = g.panels.map(p => p.title ?? p.id)
    bar.append(h("button", {"data-minimised": g.activePanel?.id ?? g.id, title: `Restore ${titles.join(", ")}`,
      onclick: () => { restoreGroup(g); g.activePanel?.api.setActive() }}, `▣ ${titles[0]}${titles.length > 1 ? ` +${titles.length - 1}` : ""}`))
  }
}

export function cascade() {
  restoreAllMinimised()
  mdi.n = 0
  for (const id of store.doc.order) { dockWindow(id, false); floatWindow(id, false) }
  saveLayout()
}

/** Move the side bar or the inspector to the other edge of the desktop. */
export function moveFixed(id: "sidebar" | "inspector") {
  const dv = app.dv!, p = dv.getPanel(id)
  if (!p) return
  const left = p.group.element.getBoundingClientRect().left < innerWidth / 2
  syncing = true
  try {
    dv.removePanel(p)
    const np = dv.addPanel({id, component: id, title: p.title ?? id, position: {direction: left ? "right" : "left"} as any} as any)
    np.group.api.setSize({width: id === "sidebar" ? 330 : 270})
  } finally { syncing = false }
  localStorage.setItem(`paillasse:side:${id}`, left ? "right" : "left")
  saveLayout()
}

function addWinPanel(w: Win) {
  const dv = app.dv!
  const graphs = dv.panels.filter(p => !app.fixed[p.id])
  const ref = graphs.find(p => p.id === app.activeWin) ?? graphs[graphs.length - 1]
  const position = ref ? {referencePanel: ref.id, direction: graphs.length % 2 ? "right" : "below"} as any
    : dv.getPanel("sidebar") ? {referencePanel: "sidebar", direction: "right"} as any : undefined
  dv.addPanel({id: w.id, component: w.kind, title: w.title, position})
  app.activeWin = w.id
  if (mdi.on && !app.restoringLayout) floatWindow(w.id, false)
  // the first window takes the space: side panels keep their width
  if (!graphs.length) {
    dv.getPanel("sidebar")?.group.api.setSize({width: 330})
    dv.getPanel("inspector")?.group.api.setSize({width: 270})
  }
}

export function addFixedPanels(sidebar: boolean, inspector: boolean) {
  const dv = app.dv!
  if (sidebar && !dv.getPanel("sidebar")) {
    const p = dv.addPanel({id: "sidebar", component: "sidebar", title: "Data · Settings", position: {direction: localStorage.getItem("paillasse:side:sidebar") || "left"} as any, initialWidth: 330} as any)
    p.group.api.setSize({width: 330})
  }
  if (inspector && !dv.getPanel("inspector")) {
    const p = dv.addPanel({id: "inspector", component: "inspector", title: "Inspector", position: {direction: localStorage.getItem("paillasse:side:inspector") || "right"} as any, initialWidth: 270} as any)
    p.group.api.setSize({width: 270})
  }
}

export function toggleFixed(id: "sidebar" | "inspector") {
  const dv = app.dv!
  const p = dv.getPanel(id)
  if (p) dv.removePanel(p)
  else addFixedPanels(id === "sidebar", id === "inspector")
  localStorage.setItem(`paillasse:hide:${id}`, p ? "1" : "")
}

// ------------------------------------------------------------------ layout (saved, never undone)

export function saveLayout() {
  if (!app.dv || !app.ws || app.ws.readonly) return
  app.layout = {screen: {w: innerWidth, h: innerHeight, dpr: devicePixelRatio}, json: app.dv.toJSON(), minimised: [...minimisedGroups]}
  app.sync?.touchState()
}

/** Restore a saved layout on any screen size: the grid scales to the new desktop, floating
 * windows are clamped into view, windows that no longer fit are tabbed together. The original
 * layout is kept (not overwritten) until the user changes the layout. */
export function restoreLayout(saved: {screen: {w: number; h: number; dpr: number}; json: any; minimised?: string[]} | null) {
  const dv = app.dv!
  app.restoringLayout = true
  try {
    if (!saved?.json) return false
    const ids = new Set(Object.keys(store.doc.windows))
    const panels = saved.json.panels ?? {}
    for (const k of Object.keys(panels)) if (!ids.has(k) && !app.fixed[k]) return false
    dv.fromJSON(saved.json)
    fitToScreen(false)
    minimisedGroups.clear()
    for (const id of saved.minimised ?? []) { const g = dv.groups.find(x => x.id === id); if (g) minimiseGroup(g, false) }
    renderMdiBar()
    app.layout = saved
    return true
  } catch (e) {
    console.warn("layout restore failed", e)
    return false
  } finally {
    setTimeout(() => { app.restoringLayout = false }, 300)
  }
}

export function fitToScreen(save = true) {
  const dv = app.dv!
  const el = document.getElementById("desktop")!
  const W = el.clientWidth, H = el.clientHeight
  dv.layout(W, H, true)
  const minW = 260, minH = 180
  for (const g of dv.groups) {
    const loc = g.api.location
    if (loc.type !== "floating") continue
    const box = (g as any).element?.parentElement?.parentElement as HTMLElement | undefined
    const ov = (dv as any).component?.floatingGroups?.find((f: any) => f.group === g)?.overlay
    if (ov?.setBounds) {
      const r = ov.toJSON?.() ?? {left: 0, top: 0, width: minW, height: minH}
      const width = Math.max(minW, Math.min(r.width, W - 20)), height = Math.max(minH, Math.min(r.height, H - 20))
      const left = Math.max(0, Math.min(r.left ?? 0, W - width)), top = Math.max(0, Math.min(r.top ?? 0, H - height))
      ov.setBounds({left, top, width, height})
    } else if (box) { box.style.left = "10px"; box.style.top = "10px" }
  }
  // windows smaller than a usable minimum: tab them with a neighbour instead of shrinking
  const small = dv.groups.filter(g => g.api.location.type === "grid" && (g.width < minW * 0.6 || g.height < minH * 0.6))
  for (const g of small) {
    const target = dv.groups.find(o => o !== g && o.api.location.type === "grid" && o.width >= minW && o.height >= minH && !o.panels.some(p => app.fixed[p.id]))
    if (target && !g.panels.some(p => app.fixed[p.id])) for (const p of [...g.panels]) p.api.moveTo({group: target as any, position: "center"})
  }
  if (save) saveLayout()
}

export function tile() {
  const dv = app.dv!
  const wins = store.doc.order.map(id => dv.getPanel(id)).filter(Boolean) as any[]
  if (!wins.length) return
  syncing = true
  try {
    for (const p of wins) dv.removePanel(p)
    const cols = Math.ceil(Math.sqrt(wins.length))
    let first: string | null = null
    const colHeads: string[] = []
    wins.forEach((p, i) => {
      const w = store.doc.windows[p.id]
      const c = i % cols
      let position: any
      if (i === 0) position = dv.getPanel("sidebar") ? {referencePanel: "sidebar", direction: "right"} : undefined
      else if (i < cols) position = {referencePanel: colHeads[c - 1], direction: "right"}
      else position = {referencePanel: colHeads[c], direction: "below"}
      dv.addPanel({id: w.id, component: w.kind, title: w.title, position})
      if (i < cols) colHeads.push(w.id)
      first ??= w.id
    })
  } finally { syncing = false }
  saveLayout()
}
