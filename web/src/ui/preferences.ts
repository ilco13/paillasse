// Edit › Preferences: the user's personal settings, saved as users/<name>/preferences.json on the
// server. Personal, not part of a workspace, not undoable. Edits apply on Save; Cancel drops them.

import {api} from "../api.ts"
import {app} from "./app.ts"
import {defaultPrefs, LEGEND_PLACES, PALETTES, prefs, sanitise, SEQUENTIAL, setPrefs, type Prefs} from "../prefs.ts"
import {dialog, download, h, toast} from "./dom.ts"

export const savePrefs = (p: Prefs) => api("preferences", p)

/** Save a change made elsewhere (theme toggle, MDI mode) without opening the window. */
export function savePref(patch: Partial<Prefs>) {
  setPrefs(patch, savePrefs).catch(e => toast(`Preferences not saved: ${e.message}`, "error"))
}

function legendLabel(v: string) { return v === "none" ? "hidden" : v.replace("_", " ") }

export async function preferencesDialog() {
  let d: Prefs = sanitise(JSON.parse(JSON.stringify(prefs)))
  const body = h("div", {class: "prefs"})

  const row = (label: string, ctl: HTMLElement, help = "") =>
    h("label", {class: "pref-row"}, h("span", {class: "pref-label"}, label), ctl, help ? h("span", {class: "muted pref-help"}, help) : null)
  const numberInput = (field: string, v: number, min: number, max: number, step: number, set: (v: number) => void) => {
    const i = h("input", {type: "number", min, max, step, value: String(v), "data-pref": field, style: {width: "6em"}}) as HTMLInputElement
    i.addEventListener("change", () => { set(Number(i.value)); d = sanitise(d); i.value = String(field.split(".").reduce((o: any, k) => o[k], d)) })
    return i
  }
  const select = <T extends string>(field: string, v: T, options: readonly T[] | [T, string][], set: (v: T) => void) => {
    const s = h("select", {"data-pref": field}) as HTMLSelectElement
    for (const o of options) {
      const [val, lab] = Array.isArray(o) ? o : [o, o]
      s.append(h("option", {value: val, selected: val === v}, lab))
    }
    s.addEventListener("change", () => set(s.value as T))
    return s
  }
  const check = (field: string, v: boolean, set: (v: boolean) => void) => {
    const c = h("input", {type: "checkbox", checked: v, "data-pref": field}) as HTMLInputElement
    c.addEventListener("change", () => set(c.checked))
    return c
  }

  // ---- colour order (categories)
  const palBox = h("div", {class: "pal-list", "data-pref": "palette"})
  const renderPalette = () => {
    palBox.replaceChildren(...d.palette.map((c, i) => {
      const inp = h("input", {type: "color", value: c, title: `Colour ${i + 1}`, "aria-label": `colour ${i + 1}`}) as HTMLInputElement
      inp.addEventListener("input", () => { d.palette[i] = inp.value.toUpperCase() })
      const mv = (k: number) => { const j = i + k; if (j < 0 || j >= d.palette.length) return; [d.palette[i], d.palette[j]] = [d.palette[j], d.palette[i]]; renderPalette() }
      return h("span", {class: "pal-item", "data-colour": c},
        h("span", {class: "pal-n"}, String(i + 1)), inp,
        h("button", {class: "mini", title: "Earlier", "aria-label": "earlier", onclick: () => mv(-1), disabled: i === 0}, "◀"),
        h("button", {class: "mini", title: "Later", "aria-label": "later", onclick: () => mv(1), disabled: i === d.palette.length - 1}, "▶"),
        h("button", {class: "mini", title: "Remove", "aria-label": "remove", onclick: () => { if (d.palette.length > 2) { d.palette.splice(i, 1); renderPalette() } }}, "×"))
    }), h("button", {class: "mini", onclick: () => { d.palette.push("#777777"); renderPalette() }}, "+ colour"))
  }
  renderPalette()
  const preset = h("select", {"data-pref": "palette-preset"}, h("option", {value: ""}, "Start from a palette…"),
    ...Object.keys(PALETTES).map(k => h("option", {value: k}, k))) as HTMLSelectElement
  preset.addEventListener("change", () => { if (preset.value) { d.palette = [...PALETTES[preset.value]]; renderPalette(); preset.value = "" } })

  // ---- fixed colours per value
  const fixedBox = h("div", {class: "fixed-list", "data-pref": "fixedColours"})
  const renderFixed = () => {
    const entries = Object.entries(d.fixedColours)
    fixedBox.replaceChildren(...entries.map(([k, c]) => {
      const name = h("input", {value: k, size: 14, placeholder: "value, e.g. K2801", "aria-label": "value"}) as HTMLInputElement
      const col = h("input", {type: "color", value: c, "aria-label": "colour"}) as HTMLInputElement
      const set = () => {
        const out: Record<string, string> = {}
        for (const [kk, cc] of Object.entries(d.fixedColours)) {
          if (kk === k) { if (name.value.trim()) out[name.value.trim()] = col.value.toUpperCase() } else out[kk] = cc
        }
        d.fixedColours = out
      }
      name.addEventListener("change", () => { set(); renderFixed() })
      col.addEventListener("input", set)
      return h("div", {class: "fixed-item"}, name, col,
        h("button", {class: "mini", "aria-label": "remove", onclick: () => { delete d.fixedColours[k]; renderFixed() }}, "×"))
    }), h("button", {class: "mini", "data-pref": "fixed-add", onclick: () => {
      let n = 1
      while (d.fixedColours[`value${n}`]) n++
      d.fixedColours[`value${n}`] = "#000000"; renderFixed()
    }}, "+ fixed colour"))
  }
  renderFixed()

  const fill = () => {
    body.replaceChildren(
      h("h3", {}, "Appearance"),
      row("Theme", select("theme", d.theme, [["light", "Light"], ["dark", "Dark"]], v => { d.theme = v })),
      row("Floating windows (MDI)", check("mdi", d.mdi, v => { d.mdi = v }), "new sessions open windows floating"),
      row("Significant digits", numberInput("digits", d.digits, 2, 10, 1, v => { d.digits = v }), "tables, inspector, labels"),
      row("Field history", numberInput("historySize", d.historySize, 0, 50, 1, v => { d.historySize = v }), "entries kept per text field"),
      h("h3", {}, "Colours"),
      row("Category colours, in order", h("div", {}, palBox, preset), "lots, wafers, splits… take them in this order"),
      row("Fixed colours", fixedBox, "a value always drawn in its colour, e.g. a reference split in black"),
      row("Numeric colour scale", select("sequential", d.sequential, Object.keys(SEQUENTIAL), v => { d.sequential = v })),
      h("h3", {}, "Graphs"),
      row("Line width", numberInput("lineWidth", d.lineWidth, 0.3, 8, 0.1, v => { d.lineWidth = v })),
      row("Marker size", numberInput("markerSize", d.markerSize, 2, 20, 1, v => { d.markerSize = v })),
      row("Legend of new graphs", select("legend", d.legend, LEGEND_PLACES.map(v => [v, legendLabel(v)] as [typeof v, string]), v => { d.legend = v })),
      row("Excluded curves in new graphs", select("excludedStyle", d.excludedStyle, [["grey", "greyed"], ["hide", "hidden"]], v => { d.excludedStyle = v })),
      h("h3", {}, "Pictures: copy to clipboard, SVG and PNG export"),
      row("PNG resolution (dpi)", h("span", {},
        numberInput("export.dpi", d.export.dpi, 72, 1200, 1, v => { d.export.dpi = v }),
        ...[96, 150, 300, 600].map(v => h("button", {class: "mini", onclick: () => { d.export.dpi = v; fill() }}, String(v)))),
        "96 = screen, 300 = print"),
      row("Picture width (px)", numberInput("export.width", d.export.width, 0, 8000, 10, v => { d.export.width = v }), "0 = as on screen; the height keeps the window's proportions"),
      row("Colours", select("export.theme", d.export.theme, [["light", "light theme (for slides and documents)"], ["screen", "as on screen"]], v => { d.export.theme = v })),
      row("Background", select("export.background", d.export.background, [["white", "white"], ["transparent", "transparent"]], v => { d.export.background = v })),
      row("Copy graph puts", select("export.clipboard", d.export.clipboard, [["both", "PNG and SVG (the pasting program picks)"], ["png", "PNG only"], ["svg", "SVG only"]], v => { d.export.clipboard = v })),
      h("p", {class: "muted"}, `Saved for ${app.user} in users/${app.user}/preferences.json on the server.`),
    )
  }
  fill()

  const ok = await dialog<boolean>("Preferences", close => ({
    body,
    foot: [
      h("button", {title: "Download preferences.json", onclick: () => download(new Blob([JSON.stringify(sanitise(d), null, 2)], {type: "application/json"}), "preferences.json")}, "Download…"),
      h("button", {title: "Load a preferences.json", onclick: () => {
        const f = h("input", {type: "file", accept: ".json,application/json"}) as HTMLInputElement
        f.addEventListener("change", async () => {
          try { d = sanitise(JSON.parse(await f.files![0].text())); renderPalette(); renderFixed(); fill(); toast("Preferences loaded: Save to keep them") }
          catch { toast("Not a preferences file (JSON expected)", "error") }
        })
        f.click()
      }}, "Import…"),
      h("button", {"data-pref": "reset", onclick: () => { d = defaultPrefs(); renderPalette(); renderFixed(); fill() }}, "Reset to defaults"),
      h("span", {style: {flex: "1"}}),
      h("button", {onclick: () => close(false)}, "Cancel"),
      h("button", {class: "primary", "data-pref": "save", onclick: () => close(true)}, "Save"),
    ],
  }), "prefs-dialog", "preferences")
  if (!ok) return
  try { await setPrefs(sanitise(d), savePrefs); toast("Preferences saved") }
  catch (e: any) { toast(`Preferences not saved: ${e.message}`, "error") }
}
