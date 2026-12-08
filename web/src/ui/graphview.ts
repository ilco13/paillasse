// Graph window: XY, box plot, cumulative distribution or wafer map, built from its settings.

import type {PicturePart} from "./picture.ts"
import {prefs} from "../prefs.ts"
import {Plot} from "../graphs/adapter.ts"
import {build, geometryCache, type Built} from "../graphs/build.ts"
import {data, ensureArrays, fmt, selection, setSelection} from "../data.ts"
import {store, newId, type GraphWin} from "../store.ts"
import {api} from "../api.ts"
import {app, emit, type WinView} from "./app.ts"
import {h} from "./dom.ts"
import {selectionMenu} from "./selection.ts"

export const DRAG_TYPE = "application/x-paillasse-selection"

export class GraphView implements WinView {
  id: string
  element: HTMLElement
  head: HTMLElement
  body: HTMLElement
  foot: HTMLElement
  plots: Plot[] = []
  boxes: HTMLElement[] = []
  built: Built | null = null
  pending = false
  lastKey = ""
  /** current view (zoom) of each panel, for display decimation; dropped when the axes change */
  views: ({x?: [number, number]; y?: [number, number]; y2?: [number, number]} | undefined)[] = []
  viewsFor = ""
  private rangeTimer = 0
  private sizeSeen = ""

  constructor(win: GraphWin) {
    this.id = win.id
    this.head = h("div", {class: "graph-head"})
    this.body = h("div", {class: "graph-body", tabindex: 0, "aria-label": "graph"})
    this.foot = h("div", {class: "graph-foot"})
    this.element = h("div", {class: "pane graph", "data-window": win.id}, this.head, this.body, this.foot)
    // capture phase: BokehJS stops the contextmenu event inside the figure
    this.body.addEventListener("contextmenu", e => {
      e.preventDefault(); e.stopPropagation()
      selectionMenu(e.clientX, e.clientY, this.built?.ids ?? [])
    }, true)
    // a new plot size changes which points are closer than a pixel: draw again once resizing stops
    new ResizeObserver(() => {
      const s = `${Math.round(this.body.clientWidth / 40)}x${Math.round(this.body.clientHeight / 40)}`
      if (s === this.sizeSeen || !this.body.clientWidth) return
      this.sizeSeen = s
      clearTimeout(this.rangeTimer)
      this.rangeTimer = window.setTimeout(() => this.update(), 250)
    }).observe(this.body)
    this.element.addEventListener("pointerdown", () => { if (app.activeWin !== this.id) { app.activeWin = this.id; emit("active") } }, true)
    // drop a data browser selection onto the graph: adds a layer
    this.element.addEventListener("dragover", e => { if (e.dataTransfer?.types.includes(DRAG_TYPE)) { e.preventDefault(); this.element.classList.add("drop-hint") } })
    this.element.addEventListener("dragleave", () => this.element.classList.remove("drop-hint"))
    this.element.addEventListener("drop", e => {
      this.element.classList.remove("drop-hint")
      const sel = e.dataTransfer?.getData(DRAG_TYPE)
      if (sel === undefined || sel === null) return
      e.preventDefault(); e.stopPropagation()
      const w = this.win
      if (!w) return
      store.dispatch("window.set", {id: w.id, patch: {layers: [...w.layers, {id: newId("L"), selection: sel, label: sel || "all", visible: true}]}})
    })
  }

  get win(): GraphWin | undefined { return store.doc.windows[this.id] as GraphWin | undefined }

  update() {
    if (this.pending) return
    this.pending = true
    requestAnimationFrame(() => { this.pending = false; this.render() })
  }

  private async render() {
    const w = this.win
    if (!w) return
    if (w.type === "wafer") {
      const ms = new Set<string>()
      for (const m of data.metas.values()) ms.add(m.attrs.maskset)
      for (const m of ms) if (m && !geometryCache.has(m)) {
        geometryCache.set(m, null)
        api(`geometry/${m}`).then(r => { geometryCache.set(m, r.geometry); this.update() }).catch(() => {})
      }
    }
    let b: Built
    const axes = [w.type, w.x, w.y, w.y2, w.xlog, w.ylog, w.y2log, w.panelsBy].join("|")
    if (axes !== this.viewsFor) { this.views = []; this.viewsFor = axes }
    const size = this.plots.length ? this.plots.map(p => ({w: p.el.clientWidth, h: p.el.clientHeight}))
      : [{w: this.body.clientWidth || 1400, h: this.body.clientHeight || 900}]
    try { b = build(w, app.dark, store.doc, {px: size, views: this.views}) } catch (e) { this.head.textContent = `Error: ${(e as Error).message}`; return }
    // fetch arrays the graph needs, then rebuild
    const missing = b.ids.filter(id => !data.arrays.has(id))
    if (missing.length) {
      ensureArrays(missing).then(() => this.update())
      // nothing to draw yet: wait for the arrays rather than draw empty axes
      if (missing.length === b.ids.length) { this.renderHead(w, b); return }
    }
    this.built = b
    this.renderHead(w, b)
    while (this.plots.length < b.scenes.length) {
      const idx = this.plots.length
      const plotEl = h("div", {class: "plot"})
      const box = h("div", {class: "plotbox"}, h("div", {class: "ptitle"}), plotEl)
      this.body.append(box)
      this.boxes.push(box)
      this.plots.push(new Plot(plotEl, {
        onSelect: (glyph, indices, op) => this.onSelect(idx, glyph, indices, op),
        onMove: (x, y, y2) => { app.cursor = {x, y, y2}; emit("cursor") },
        onRanges: (x, y, y2) => {
          // zoom or pan: thin the points again for the new view, once the gesture stops
          this.views[idx] = {x, y, y2}
          clearTimeout(this.rangeTimer)
          this.rangeTimer = window.setTimeout(() => this.update(), 150)
        },
      }, {dark: app.dark}))
    }
    while (this.plots.length > b.scenes.length) { this.plots.pop()!.dispose(); this.boxes.pop()!.remove() }
    await Promise.all(b.scenes.map((s, i) => {
      (this.boxes[i].firstChild as HTMLElement).textContent = s.title
      return this.plots[i].render(s.scene, {dark: app.dark})
    }))
    this.renderFoot(w, b)
  }

  private renderHead(w: GraphWin, b: Built) {
    this.head.innerHTML = ""
    const nEx = b.ids.filter(id => store.doc.excluded[id]).length
    this.head.append(h("b", {}, w.title), h("span", {class: "muted"}, `${b.ids.length} curves${nEx ? `, ${nEx} excluded` : ""}`),
      h("span", {class: "muted"}, `· ${selection.mode} mode`))
    if (b.drawn) this.head.append(h("span", {class: "muted", "data-drawn": `${b.drawn.shown}/${b.drawn.total}`,
      title: "Points closer than a pixel to the previous one are not drawn; zoom in to see them. Every point is used in analyses, selections and exported pictures."},
      `· ${b.drawn.shown.toLocaleString("en")} of ${b.drawn.total.toLocaleString("en")} points drawn`))
    for (const [k, v] of Object.entries(b.errors)) this.head.append(h("span", {class: "err-text"}, `${k}: ${v}`))
    for (const wv of b.warnings) this.head.append(h("span", {class: "warn-text"}, wv))
    if (!b.ids.length && !Object.keys(b.errors).length) this.head.append(h("span", {class: "muted"}, "— no data: drag a selection from the data browser here"))
  }

  private renderFoot(w: GraphWin, b: Built) {
    this.foot.innerHTML = ""
    if (!b.stats?.length || (w.type !== "box" && w.type !== "cdf")) return
    const t = h("table", {class: "grid"}, h("tr", {}, ...["group", "N", "mean", "median", "σ", "min", "max", "Q1", "Q3"].map(c => h("th", {}, c))))
    for (const s of b.stats) t.append(h("tr", {}, h("td", {}, s.group), ...[s.N, s.mean, s.median, s.sigma, s.min, s.max, s.q1, s.q3].map(v => h("td", {class: "num"}, fmt(v)))))
    this.foot.append(t)
  }

  private onSelect(plotIdx: number, glyph: string, indices: number[], op: "replace" | "add" | "remove" | "toggle") {
    const b = this.built
    if (!b) return
    const pk = b.pick.get(`${plotIdx}|${glyph}`)
    if (!pk) return
    const curves = new Set<string>()
    const points = new Map<string, Set<number>>()
    for (const i of indices) {
      const p = pk.at(i)
      if (!p) continue
      // a drawn point also stands for the points merged into it by display decimation
      for (const q of p.more ? [p, ...p.more] : [p]) for (const c of q.curve.split(",")) {
        curves.add(c)
        if (q.point >= 0) { const s = points.get(c) ?? new Set(); s.add(q.point); points.set(c, s) }
      }
    }
    setSelection(curves, selection.mode === "point" ? points : null, this.id, op)
  }

  async png() {
    const out: {title: string; blob: Blob}[] = []
    const w = this.win
    for (let i = 0; i < this.plots.length; i++) {
      const blob = await this.plots[i].png()
      if (blob) out.push({title: `${w?.title ?? "Graph"}${this.boxes[i]?.firstChild?.textContent ? " — " + this.boxes[i].firstChild!.textContent : ""}`, blob})
    }
    return out
  }

  pictureParts(): PicturePart[] {
    const w = this.win
    // a dark screen exported in the light theme: the scenes built for the light theme
    // the picture has every point (no display decimation), in the picture's theme
    const full = w ? build(w, prefs.export.theme === "light" ? false : app.dark, store.doc, {full: true}).scenes : null
    return this.plots.map((plot, i) => ({plot, label: this.boxes[i]?.firstChild?.textContent || undefined, scene: full?.[i]?.scene}))
  }

  dispose() { for (const p of this.plots) p.dispose(); this.plots = [] }
  focusTarget() { return this.body }
}

export function newGraphWin(type: GraphWin["type"], layerSel: string, defaults: Partial<GraphWin>): GraphWin {
  const id = newId("G")
  const base: GraphWin = {
    id, kind: "graph", type, title: defaults.title ?? "Graph",
    layers: [{id: newId("L"), selection: layerSel, label: layerSel || "all", visible: true}],
    x: "Vg", y: "abs(Id)", y2: "", filter: "", secondary: "", groupBy: "",
    colourBy: "", lineBy: "", markerBy: "", panelsBy: "", xlog: false, ylog: false, y2log: false,
    excludedStyle: prefs.excludedStyle, prob: "normal", stat: "median", legend: prefs.legend, marks: [],
  }
  return {...base, ...defaults, id, kind: "graph", type}
}
