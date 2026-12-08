// The only module that calls BokehJS (REQ-FE-001..006). Graph modules describe a Scene; this
// adapter builds the figure, updates its data sources in place when only data changed, wires
// selections and cursor events, applies the theme and exports PNG.
// No CustomJS, no CustomJSHover: callbacks are plain TypeScript functions on Bokeh events.

import {figure, show} from "@bokeh/bokehjs/build/js/lib/api/plotting"
import {
  BoxSelectTool, ColorBar, ColumnDataSource, FixedTicker, HoverTool, Label, LassoSelectTool, LinearAxis, LinearColorMapper,
  LinearScale, LogAxis, LogColorMapper, LogScale, Range1d, Span, BoxAnnotation, TapTool, Legend, LegendItem,
  PanTool, WheelZoomTool, BoxZoomTool, ResetTool, SaveTool,
} from "@bokeh/bokehjs/build/js/lib/api/models"
import {MouseMove, MouseLeave, RangesUpdate, SelectionGeometry} from "@bokeh/bokehjs/build/js/lib/core/bokeh_events"

export type GlyphType = "multi_line" | "scatter" | "line" | "segment" | "rect" | "vbar" | "text"

export interface Glyph {
  id: string
  type: GlyphType
  data: Record<string, any>
  props?: Record<string, any> // "@name" means a column of data
  y2?: boolean
  selectable?: boolean
  hover?: [string, string][]
  legend?: string
}

export interface Axis { label: string; log?: boolean; range?: [number, number]; ticks?: {values: number[]; labels: string[]} }

export interface Scene {
  key: string // structure: when it changes the figure is rebuilt; otherwise data is updated in place
  x: Axis
  y: Axis
  y2?: Axis
  glyphs: Glyph[]
  marks?: {kind: "hline" | "vline" | "band"; value: number; value2?: number; label: string; colour?: string}[]
  legend?: {items: {label: string; glyphs: string[]}[]; location: string}
  colorbar?: {min: number; max: number; log: boolean; label: string; palette: string[]}
  aspect?: boolean
  dense?: boolean
  title?: string
}

export interface Theme { dark: boolean }

export interface Handlers {
  onSelect?: (glyph: string, indices: number[], op: "replace" | "add" | "remove" | "toggle") => void
  onMove?: (x: number | null, y: number | null, y2: number | null) => void
  onLegend?: (label: string, dbl: boolean) => void
  /** the view changed (zoom, pan, reset): x, y and secondary y ranges */
  onRanges?: (x: [number, number], y: [number, number], y2?: [number, number]) => void
}

const mods = {shift: false, ctrl: false, alt: false}
window.addEventListener("keydown", e => { mods.shift = e.shiftKey; mods.ctrl = e.ctrlKey || e.metaKey; mods.alt = e.altKey }, true)
window.addEventListener("keyup", e => { mods.shift = e.shiftKey; mods.ctrl = e.ctrlKey || e.metaKey; mods.alt = e.altKey }, true)
window.addEventListener("pointerdown", e => { mods.shift = e.shiftKey; mods.ctrl = e.ctrlKey || e.metaKey; mods.alt = e.altKey }, true)

function colours(t: Theme) {
  return t.dark
    ? {bg: "#1e2127", border: "#1e2127", grid: "#3a3f4b", text: "#d7dae0", axis: "#8a91a0"}
    : {bg: "#ffffff", border: "#ffffff", grid: "#e6e8eb", text: "#1d2330", axis: "#5f6775"}
}

function propsFor(p: Record<string, any> | undefined) {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(p ?? {})) {
    if (typeof v === "string" && v.startsWith("@")) out[k] = {field: v.slice(1)}
    else if (k === "line_dash" && Array.isArray(v)) out[k] = {value: v} // one dash pattern, not one value per line
    else out[k] = v
  }
  return out
}

export class Plot {
  el: HTMLElement
  key = ""
  fig: any = null
  view: any = null
  sources = new Map<string, any>()
  renderers = new Map<string, any>()
  handlers: Handlers
  theme: Theme
  silent = false
  cleared = new Set<string>()
  ro: ResizeObserver
  y2map: {y: [number, number]; y2: [number, number]; ylog: boolean; y2log: boolean} | null = null
  building: Promise<void> | null = null
  lastScene: Scene | null = null

  constructor(el: HTMLElement, handlers: Handlers, theme: Theme) {
    this.el = el
    this.handlers = handlers
    this.theme = theme
    this.ro = new ResizeObserver(() => { try { if (this.el.clientWidth > 20 && this.el.clientHeight > 20) { this.view?.resize_layout?.() ?? this.view?.invalidate_layout?.() } } catch { /* view gone */ } })
    this.ro.observe(el)
    // modifier semantics of the spec: Shift adds, Ctrl toggles, Alt removes. Bokeh merges with its
    // own modes (Shift append, Ctrl intersect), so before each gesture its selection is primed so
    // that the result is always "the items hit", and the merge is done here.
    el.addEventListener("pointerdown", () => {
      this.silent = true
      for (const [id, s] of this.sources) {
        if (!this.renderers.get(id)?.__selectable) continue
        const n = (Object.values(s.data)[0] as any[] | undefined)?.length ?? 0
        s.selected.indices = mods.ctrl && !mods.shift ? Array.from({length: n}, (_, i) => i) : []
      }
      this.silent = false
    }, true)
  }

  async render(scene: Scene, theme: Theme) {
    if (this.building) await this.building
    this.lastScene = scene
    const themeChanged = theme.dark !== this.theme.dark
    this.theme = theme
    if (scene.key === this.key && this.fig && !themeChanged) {
      for (const g of scene.glyphs) {
        const s = this.sources.get(g.id)
        if (s) s.data = g.data
      }
      this.setRanges(scene)
      return
    }
    this.building = this.build(scene)
    await this.building
    this.building = null
  }

  private setRanges(scene: Scene) {
    if (scene.y2?.range && this.fig?.extra_y_ranges?.y2) {
      const r = this.fig.extra_y_ranges.y2
      r.start = scene.y2.range[0]; r.end = scene.y2.range[1]
    }
  }

  private async build(scene: Scene) {
    this.dispose(false)
    const c = colours(this.theme)
    const tools: any[] = [new PanTool(), new WheelZoomTool(), new BoxZoomTool(), new ResetTool(), new SaveTool()]
    const fig: any = figure({
      sizing_mode: "stretch_both",
      x_axis_type: scene.x.log ? "log" : "linear",
      y_axis_type: scene.y.log ? "log" : "linear",
      tools, toolbar_location: "right",
      output_backend: "canvas", // never WebGL: its shader compiler needs eval, which the security policy forbids
      match_aspect: !!scene.aspect,
      background_fill_color: c.bg, border_fill_color: c.border,
      min_border_left: 60, min_border_bottom: 45,
      ...(scene.x.range ? {x_range: new Range1d({start: scene.x.range[0], end: scene.x.range[1]})} : {}),
      ...(scene.y.range ? {y_range: new Range1d({start: scene.y.range[0], end: scene.y.range[1]})} : {}),
    } as any)
    fig.xaxis.axis_label = scene.x.label
    fig.yaxis.axis_label = scene.y.label
    for (const ax of [...fig.xaxis, ...fig.yaxis] as any[]) this.styleAxis(ax, c)
    fig.xgrid.grid_line_color = c.grid
    fig.ygrid.grid_line_color = c.grid
    if (scene.x.ticks) {
      fig.xaxis.ticker = new FixedTicker({ticks: scene.x.ticks.values})
      fig.xaxis.major_label_overrides = new Map(scene.x.ticks.values.map((v, i) => [v, scene.x.ticks!.labels[i]]))
    }
    if (scene.y.ticks) {
      fig.yaxis.ticker = new FixedTicker({ticks: scene.y.ticks.values})
      fig.yaxis.major_label_overrides = new Map(scene.y.ticks.values.map((v, i) => [v, scene.y.ticks!.labels[i]]))
    }
    if (scene.y2) {
      // a secondary axis needs explicit extra_y_ranges and extra_y_scales (linear or log)
      fig.extra_y_ranges = {y2: new Range1d({start: scene.y2.range?.[0] ?? 0, end: scene.y2.range?.[1] ?? 1})}
      fig.extra_y_scales = {y2: scene.y2.log ? new LogScale() : new LinearScale()}
      const ax = scene.y2.log ? new LogAxis({y_range_name: "y2", axis_label: scene.y2.label}) : new LinearAxis({y_range_name: "y2", axis_label: scene.y2.label})
      this.styleAxis(ax, c)
      fig.add_layout(ax, "right")
    }
    const selectable: any[] = []
    const hoverable: [any, [string, string][]][] = []
    for (const g of scene.glyphs) {
      const src = new ColumnDataSource({data: g.data})
      const args = {source: src, ...propsFor(g.props), ...(g.y2 ? {y_range_name: "y2"} : {})}
      let r: any
      switch (g.type) {
        case "multi_line": r = fig.multi_line({field: "xs"}, {field: "ys"}, args); break
        case "scatter": r = fig.scatter({field: "x"}, {field: "y"}, args); break
        case "line": r = fig.line({field: "x"}, {field: "y"}, args); break
        case "segment": r = fig.segment({...args, x0: {field: "x0"}, y0: {field: "y0"}, x1: {field: "x1"}, y1: {field: "y1"}}); break
        case "rect": r = fig.rect({...args, x: {field: "x"}, y: {field: "y"}, width: {field: "w"}, height: {field: "h"}}); break
        case "vbar": r = fig.vbar({...args, x: {field: "x"}, top: {field: "top"}, bottom: {field: "bottom"}, width: g.props?.width ?? 0.6}); break
        case "text": r = fig.text({...args, x: {field: "x"}, y: {field: "y"}, text: {field: "text"}}); break
      }
      r.__selectable = !!g.selectable
      this.sources.set(g.id, src)
      this.renderers.set(g.id, r)
      if (g.selectable) {
        selectable.push(r)
        const cleared = this.cleared
        r.selection_glyph = null
        r.nonselection_glyph = null
        src.selected.change.connect(() => {
          if (this.silent) return
          const idx: number[] = Array.from(src.selected.indices as number[])
          // Bokeh signals one selection more than once; the repeat comes after it was cleared here
          if (!idx.length && cleared.has(g.id)) { cleared.delete(g.id); return }
          if (idx.length) cleared.add(g.id); else cleared.delete(g.id)
          const op = mods.alt ? "remove" : mods.ctrl ? "toggle" : mods.shift ? "add" : "replace"
          this.silent = true
          src.selected.indices = []
          this.silent = false
          this.handlers.onSelect?.(g.id, idx, op)
        })
      }
      if (g.hover) hoverable.push([r, g.hover])
    }
    if (selectable.length) {
      // lasso and box: Bokeh draws the region and reports its final geometry; the hit test is done
      // here, on the selectable glyphs (Bokeh's own region selection found no hits on these glyphs)
      const lasso = new LassoSelectTool({renderers: [], continuous: false} as any)
      fig.add_tools(lasso, new BoxSelectTool({renderers: [], continuous: false} as any), new TapTool({renderers: selectable}))
      fig.on_event(SelectionGeometry, (e: any) => {
        if (!e.final || !this.view) return
        const op = mods.alt ? "remove" : mods.ctrl ? "toggle" : mods.shift ? "add" : "replace"
        for (const [id, r] of this.renderers) {
          if (!r.__selectable) continue
          const rv = this.view.renderer_views?.get(r)
          const hit = rv?.hit_test(e.geometry)
          this.handlers.onSelect?.(id, hit ? Array.from(hit.indices as number[]) : [], op)
        }
      })
      fig.toolbar.active_drag = lasso // lasso is the main selection gesture; pan is one click away
      fig.toolbar.active_scroll = tools[1]
    }
    for (const [r, tips] of hoverable) fig.add_tools(new HoverTool({renderers: [r], tooltips: tips}))
    for (const m of scene.marks ?? []) {
      // limit lines are Span, bands are BoxAnnotation, notes are Label
      const col = m.colour ?? "#c0392b"
      if (m.kind === "hline" || m.kind === "vline") {
        fig.add_layout(new Span({location: m.value, dimension: m.kind === "hline" ? "width" : "height", line_color: col, line_dash: "dashed", line_width: 1.5}))
        fig.add_layout(new Label({x: m.kind === "vline" ? m.value : 8, y: m.kind === "hline" ? m.value : 8,
          x_units: m.kind === "vline" ? "data" : "screen", y_units: m.kind === "hline" ? "data" : "screen", text: m.label, text_color: col, text_font_size: "11px"} as any))
      } else {
        fig.add_layout(new BoxAnnotation({bottom: m.value, top: m.value2, fill_color: col, fill_alpha: 0.08}))
      }
    }
    if (scene.legend && scene.legend.items.length && scene.legend.location !== "none") {
      const items = scene.legend.items.slice(0, 30).map(it => new LegendItem({label: it.label,
        renderers: it.glyphs.map(g => this.renderers.get(g)).filter(Boolean)}))
      const lg = new Legend({items, location: scene.legend.location as any, click_policy: "hide",
        background_fill_alpha: 0.7, background_fill_color: c.bg, label_text_color: c.text, label_text_font_size: "11px",
        border_line_color: c.grid, spacing: 0, padding: 4})
      fig.add_layout(lg)
    }
    if (scene.colorbar) {
      const cb = scene.colorbar
      const mapper = cb.log ? new LogColorMapper({palette: cb.palette, low: cb.min, high: cb.max}) : new LinearColorMapper({palette: cb.palette, low: cb.min, high: cb.max})
      fig.add_layout(new ColorBar({color_mapper: mapper, title: cb.label, background_fill_color: c.bg,
        major_label_text_color: c.text, title_text_color: c.text, width: 12} as any), "right")
    }
    fig.on_event(MouseMove, (e: any) => {
      let y2: number | null = null
      const r = fig.extra_y_ranges?.y2
      if (r && scene.y2) {
        const yr = fig.y_range
        const t = scene.y.log ? (Math.log10(e.y) - Math.log10(yr.start)) / (Math.log10(yr.end) - Math.log10(yr.start)) : (e.y - yr.start) / (yr.end - yr.start)
        y2 = scene.y2.log ? 10 ** (Math.log10(r.start) + t * (Math.log10(r.end) - Math.log10(r.start))) : r.start + t * (r.end - r.start)
      }
      this.handlers.onMove?.(e.x, e.y, y2)
    })
    fig.on_event(MouseLeave, () => this.handlers.onMove?.(null, null, null))
    fig.on_event(RangesUpdate, (e: any) => {
      const r2 = fig.extra_y_ranges?.y2
      this.handlers.onRanges?.([e.x0, e.x1], [e.y0, e.y1], r2 ? [r2.start, r2.end] : undefined)
    })
    this.fig = fig
    this.key = scene.key
    // dockview attaches panel content before it has a size: a canvas created then stays tiny
    await waitForSize(this.el)
    this.view = await show(fig, this.el)
  }

  private styleAxis(ax: any, c: ReturnType<typeof colours>) {
    ax.axis_line_color = c.axis
    ax.major_tick_line_color = c.axis
    ax.minor_tick_line_color = c.axis
    ax.major_label_text_color = c.text
    ax.axis_label_text_color = c.text
    ax.axis_label_text_font_style = "normal"
  }

  /** PNG from the canvas (light theme by default for reports). */
  async png(): Promise<Blob | null> {
    if (!this.view) return null
    // a plot in a hidden tab has no size: nothing to export (and BokehJS would wait for a paint)
    if (!this.el.offsetWidth || !this.el.offsetHeight) return null
    const timeout = new Promise<null>(r => setTimeout(() => r(null), 8000))
    try { return await Promise.race([this.view.export("png", true).to_blob(), timeout]) } catch { return null }
  }

  /** The plot as SVG markup (BokehJS's SVG backend: vector, no eval). With `light`, a plot shown
   * in the dark theme is drawn again in the light theme for the picture, then put back. */
  async svg(opts: {light?: boolean; transparent?: boolean; scene?: Scene} = {}): Promise<{svg: string; width: number; height: number} | null> {
    if (this.building) await this.building
    if (!this.view || !this.el.offsetWidth || !this.el.offsetHeight) return null
    const theme = this.theme, shown = this.lastScene
    const target = opts.light ? {dark: false} : theme
    // the caller's scene for the picture (every point, built for the picture's theme), else the shown one
    const swap = shown && (opts.scene || target.dark !== theme.dark)
    if (swap) { if (target.dark !== theme.dark) this.key = ""; await this.render(opts.scene ?? shown!, target) }
    const fig = this.fig
    const alpha = [fig.background_fill_alpha, fig.border_fill_alpha]
    try {
      if (opts.transparent) { fig.background_fill_alpha = 0; fig.border_fill_alpha = 0 }
      const layer = this.view.export("svg", false)
      const svg = await (await layer.to_blob()).text()
      return {svg, width: layer.bbox?.width ?? this.el.offsetWidth, height: layer.bbox?.height ?? this.el.offsetHeight}
    } finally {
      if (opts.transparent) { fig.background_fill_alpha = alpha[0]; fig.border_fill_alpha = alpha[1] }
      if (swap) { if (target.dark !== theme.dark) this.key = ""; await this.render(shown!, theme) }
    }
  }

  dispose(full = true) {
    try { this.view?.remove() } catch { /* already removed */ }
    this.view = null
    this.fig = null
    this.key = ""
    this.sources.clear()
    this.renderers.clear()
    this.el.innerHTML = ""
    if (full) this.ro.disconnect()
  }
}

function waitForSize(el: HTMLElement): Promise<void> {
  if (el.isConnected && el.clientWidth > 50 && el.clientHeight > 50) return Promise.resolve()
  return new Promise(resolve => {
    const ro = new ResizeObserver(() => { if (el.isConnected && el.clientWidth > 50 && el.clientHeight > 50) { ro.disconnect(); resolve() } })
    ro.observe(el)
    setTimeout(() => { ro.disconnect(); resolve() }, 5000)
  })
}
