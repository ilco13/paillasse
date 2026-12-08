// User preferences (Edit › Preferences): one JSON file per user on the server
// (users/<name>/preferences.json). Personal settings, not part of any workspace and not undoable.
// Unknown or invalid values fall back to the defaults, so a hand-edited file never breaks the app.

export const PALETTES: Record<string, string[]> = {
  "Okabe–Ito + Tol (colour-blind safe)": ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#56B4E9", "#D55E00", "#F0E442", "#000000",
    "#332288", "#88CCEE", "#44AA99", "#117733", "#999933", "#DDCC77", "#CC6677", "#882255", "#AA4499"],
  "Tableau 10": ["#4E79A7", "#F28E2B", "#E15759", "#76B7B2", "#59A14F", "#EDC948", "#B07AA1", "#FF9DA7", "#9C755F", "#BAB0AC"],
  "Dark 2": ["#1B9E77", "#D95F02", "#7570B3", "#E7298A", "#66A61E", "#E6AB02", "#A6761D", "#666666"],
  "Black first (print)": ["#000000", "#D55E00", "#0072B2", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#999999"],
}

export const SEQUENTIAL: Record<string, string[]> = {
  viridis: ["#440154", "#482878", "#3E4989", "#31688E", "#26828E", "#1F9E89", "#35B779", "#6DCD59", "#B4DE2C", "#FDE725"],
  cividis: ["#00204D", "#00336F", "#39486B", "#575C6D", "#707173", "#8A8779", "#A69D75", "#C4B56C", "#E4CF5B", "#FFEA46"],
  magma: ["#000004", "#180F3D", "#440F76", "#721F81", "#9E2F7F", "#CD4071", "#F1605D", "#FD9668", "#FEC98D", "#FCFDBF"],
  greys: ["#F0F0F0", "#D9D9D9", "#BDBDBD", "#A3A3A3", "#878787", "#6E6E6E", "#545454", "#3B3B3B", "#252525", "#000000"],
}

export const LEGEND_PLACES = ["top_left", "top_right", "bottom_left", "bottom_right", "none"] as const

export interface ExportPrefs {
  /** PNG resolution (clipboard, PNG files): 96 = screen, 300 = print */
  dpi: number
  /** picture width in screen pixels, 0 = as on screen (the height keeps the window's proportions) */
  width: number
  /** colours of exported pictures: the light theme (default) or as on screen */
  theme: "light" | "screen"
  /** SVG and PNG background */
  background: "white" | "transparent"
  /** what Copy graph puts on the clipboard */
  clipboard: "png" | "svg" | "both"
}

export interface Prefs {
  version: 1
  theme: "light" | "dark"
  /** floating (MDI) windows by default */
  mdi: boolean
  /** significant digits in tables, the inspector and labels */
  digits: number
  /** default colour order for categories (lots, wafers, splits…) */
  palette: string[]
  /** colour scale for numeric values */
  sequential: keyof typeof SEQUENTIAL | string
  /** a fixed colour for a value, whatever its position, e.g. {"K2801": "#000000", "HVT": "#D55E00"} */
  fixedColours: Record<string, string>
  lineWidth: number
  markerSize: number
  /** new graphs */
  legend: typeof LEGEND_PLACES[number]
  excludedStyle: "grey" | "hide"
  /** entries kept in each text field's history */
  historySize: number
  export: ExportPrefs
}

export function defaultPrefs(): Prefs {
  return {
    version: 1, theme: "light", mdi: false, digits: 4,
    palette: [...PALETTES["Okabe–Ito + Tol (colour-blind safe)"]], sequential: "viridis", fixedColours: {},
    lineWidth: 1.3, markerSize: 6, legend: "top_left", excludedStyle: "grey", historySize: 12,
    export: {dpi: 300, width: 0, theme: "light", background: "white", clipboard: "both"},
  }
}

const COLOUR = /^#[0-9a-fA-F]{6}$/
const num = (v: any, lo: number, hi: number, d: number) => typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d
const one = <T extends string>(v: any, allowed: readonly T[], d: T): T => allowed.includes(v) ? v : d

/** Defaults filled in, invalid values replaced: what the app uses. */
export function sanitise(raw: any): Prefs {
  const d = defaultPrefs()
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
  const e = r.export && typeof r.export === "object" ? r.export : {}
  const pal = Array.isArray(r.palette) ? r.palette.filter((c: any) => typeof c === "string" && COLOUR.test(c)).slice(0, 40) : []
  const fixed: Record<string, string> = {}
  if (r.fixedColours && typeof r.fixedColours === "object") {
    for (const [k, v] of Object.entries(r.fixedColours)) if (k.trim() && typeof v === "string" && COLOUR.test(v)) fixed[k.trim()] = v
  }
  return {
    version: 1,
    theme: one(r.theme, ["light", "dark"], d.theme),
    mdi: typeof r.mdi === "boolean" ? r.mdi : d.mdi,
    digits: Math.round(num(r.digits, 2, 10, d.digits)),
    palette: pal.length >= 2 ? pal : d.palette,
    sequential: typeof r.sequential === "string" && SEQUENTIAL[r.sequential] ? r.sequential : d.sequential,
    fixedColours: fixed,
    lineWidth: num(r.lineWidth, 0.3, 8, d.lineWidth),
    markerSize: num(r.markerSize, 2, 20, d.markerSize),
    legend: one(r.legend, LEGEND_PLACES, d.legend),
    excludedStyle: one(r.excludedStyle, ["grey", "hide"], d.excludedStyle),
    historySize: Math.round(num(r.historySize, 0, 50, d.historySize)),
    export: {
      dpi: Math.round(num(e.dpi, 72, 1200, d.export.dpi)),
      width: Math.round(num(e.width, 0, 8000, d.export.width)),
      theme: one(e.theme, ["light", "screen"], d.export.theme),
      background: one(e.background, ["white", "transparent"], d.export.background),
      clipboard: one(e.clipboard, ["png", "svg", "both"], d.export.clipboard),
    },
  }
}

/** The preferences in use. Read anywhere; change them only with setPrefs. */
export const prefs: Prefs = defaultPrefs()
const listeners = new Set<(p: Prefs, before: Prefs) => void>()

export function onPrefs(f: (p: Prefs, before: Prefs) => void) { listeners.add(f); return () => listeners.delete(f) }

/** Replace the preferences in use (sanitised) and tell the listeners. */
export function applyPrefs(raw: any) {
  const before: Prefs = JSON.parse(JSON.stringify(prefs))
  Object.assign(prefs, sanitise(raw))
  for (const f of listeners) f(prefs, before)
}

/** Loaded from the server at start-up; a server without the file gives the defaults. */
export async function loadPrefs(fetchJson: () => Promise<any>) {
  let raw: any = {}
  try { raw = await fetchJson() } catch { /* offline or no file: defaults */ }
  applyPrefs(raw)
}

/** Change some preferences and save them to the user's preferences.json. */
export async function setPrefs(patch: Partial<Prefs>, save: (p: Prefs) => Promise<unknown>) {
  applyPrefs({...prefs, ...patch, export: {...prefs.export, ...(patch.export ?? {})}})
  await save(prefs)
}
