// Axis picker: one editable text field plus a helper button (REQ-AX-001..015). The text is the
// source of truth: the helper writes into the field; Enter applies; Escape restores the last
// valid text. Autocompletion, inline errors pointing at the faulty part, and a small preview.

import {prefs} from "../prefs.ts"
import {FUNCTIONS, LangError, parseExpr} from "../lang/expr.ts"
import {formatGroupBy, parseFilter, parseGroupBy, STATS} from "../lang/filter.ts"
import {attr, fieldsFor, fmt, unitFor, type FieldInfo} from "../data.ts"
import {h} from "./dom.ts"

export type FieldKind = "expr" | "filter" | "groupby" | "style" | "secondary"

export interface FieldOpts {
  label: string
  kind: FieldKind
  value: string
  ids: () => string[] // curves of the layer, for the picker and preview
  apply: (v: string) => void
  xname?: () => string
  error?: string
  shortcut?: string
}

const HIST_KEY = "paillasse:history:"

function history(kind: string): string[] {
  try { return JSON.parse(localStorage.getItem(HIST_KEY + kind) ?? "[]") } catch { return [] }
}
function remember(kind: string, v: string) {
  if (!v.trim()) return
  localStorage.setItem(HIST_KEY + kind, JSON.stringify([v, ...history(kind).filter(x => x !== v)].slice(0, prefs.historySize)))
}

export function validate(kind: FieldKind, v: string): LangError | null {
  if (!v.trim()) return null
  try {
    if (kind === "expr" || kind === "style") parseExpr(v)
    else if (kind === "groupby") parseGroupBy(v)
    else if (kind === "filter") parseFilter(v)
    else if (kind === "secondary") { if (/[=<>]|\bin\b/.test(v)) parseFilter(v); else parseExpr(v) }
    return null
  } catch (e) { return e instanceof LangError ? e : new LangError(String(e), 0) }
}

export function field(o: FieldOpts): HTMLElement {
  const inp = h("input", {type: "text", value: o.value, spellcheck: false, "aria-label": o.label, "data-field": o.label}) as HTMLInputElement
  let last = o.value
  const msg = h("div", {class: "msg"})
  const wrap = h("div", {class: "field"}, h("label", {}, o.label), inp,
    h("button", {class: "helper", title: `Helper for ${o.label}`, "aria-label": `${o.label} helper`, onclick: () => openHelper(o, inp, wrap)}, "⋯"), msg)
  const showError = (e: LangError | null, external?: string) => {
    msg.innerHTML = ""
    wrap.classList.toggle("err", !!e || !!external)
    if (e) {
      const v = inp.value
      msg.append(h("span", {class: "err-text"}, `${e.message} — `, h("code", {}, v.slice(0, e.at)), h("code", {style: {background: "var(--err)", color: "#fff"}}, v.slice(e.at, e.at + Math.max(1, e.len)) || " "), h("code", {}, v.slice(e.at + Math.max(1, e.len)))))
    } else if (external) msg.append(h("span", {class: "err-text"}, external))
    else if (o.kind === "expr" && inp.value.trim()) {
      const ids = o.ids()
      let u = ""
      try { u = unitFor(inp.value, ids) } catch (er) { if (er instanceof LangError) return showError(er) }
      msg.append(h("span", {class: "muted"}, `${ids.length} curves${u ? ` · unit ${u}` : ""}`))
    }
  }
  showError(null, o.error)
  const commit = () => {
    const e = validate(o.kind, inp.value)
    if (e) { showError(e); return }
    if (inp.value !== last) { last = inp.value; remember(o.kind + o.label, inp.value); o.apply(inp.value) }
    showError(null)
  }
  inp.addEventListener("input", () => { showError(validate(o.kind, inp.value)); autocomplete(o, inp) })
  inp.addEventListener("keydown", e => {
    const ac = document.querySelector(".ac") as HTMLElement | null
    if (ac && (e.key === "ArrowDown" || e.key === "ArrowUp" || (e.key === "Tab" && ac.querySelector(".on")))) {
      e.preventDefault()
      const items = [...ac.querySelectorAll("div")]
      const i = items.findIndex(d => d.classList.contains("on"))
      if (e.key === "Tab") { (items[i] as HTMLElement).click(); return }
      items[i]?.classList.remove("on")
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.classList.add("on")
      return
    }
    if (e.key === "Enter") {
      const on = ac?.querySelector(".on") as HTMLElement | null
      if (on) { e.preventDefault(); on.click(); return }
      ac?.remove(); commit(); e.preventDefault()
    }
    if (e.key === "Escape") { ac?.remove(); inp.value = last; showError(null); e.stopPropagation() }
  })
  inp.addEventListener("blur", () => setTimeout(() => document.querySelector(".ac")?.remove(), 150))
  return wrap
}

// ------------------------------------------------------------------ autocompletion

function autocomplete(o: FieldOpts, inp: HTMLInputElement) {
  document.querySelector(".ac")?.remove()
  const pos = inp.selectionStart ?? inp.value.length
  const before = inp.value.slice(0, pos)
  const m = before.match(/([A-Za-z_µ][\w.µ]*)$/)
  const valueMode = before.match(/([A-Za-z_µ][\w.µ]*)\s*(=|!=)\s*([\w.,*-]*)$/)
  let items: {text: string; hint: string; insert: string; from: number}[] = []
  const ids = o.ids()
  if (valueMode && (o.kind === "filter" || o.kind === "secondary")) {
    const f = valueMode[1], typed = valueMode[3].split(",").pop() ?? ""
    const counts = new Map<string, number>()
    for (const id of ids) { const v = attr(id, f); if (v !== undefined) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1) }
    items = [...counts.entries()].filter(([v]) => v.toLowerCase().startsWith(typed.toLowerCase())).slice(0, 40)
      .map(([v, n]) => ({text: v, hint: `${n}`, insert: v, from: pos - typed.length}))
  } else if (m) {
    const word = m[1].toLowerCase()
    const fields = fieldsFor(ids)
    items = fields.filter(f => f.name.toLowerCase().startsWith(word) && f.name.toLowerCase() !== word)
      .map(f => ({text: f.name, hint: `${f.group}${f.unit ? " · " + f.unit : ""}`, insert: f.name, from: pos - m[1].length}))
    if (o.kind === "expr" || o.kind === "style") for (const [fn, d] of Object.entries(FUNCTIONS)) if (fn.startsWith(word)) items.push({text: fn + "(", hint: d.doc, insert: fn + "(", from: pos - m[1].length})
    if (o.kind === "groupby" && "show".startsWith(word)) items.push({text: "show", hint: "statistics", insert: "show ", from: pos - m[1].length})
    if (o.kind === "groupby" && before.includes("show")) for (const s of STATS) if (s.startsWith(word)) items.push({text: s, hint: "statistic", insert: s, from: pos - m[1].length})
    items = items.slice(0, 30)
  } else if (!inp.value.trim()) {
    items = history(o.kind + o.label).map(v => ({text: v, hint: "recent", insert: v, from: 0}))
  }
  if (!items.length) return
  const box = h("div", {class: "ac", role: "listbox"})
  for (const it of items) {
    box.append(h("div", {role: "option", onmousedown: (e: Event) => e.preventDefault(), onclick: () => {
      inp.value = inp.value.slice(0, it.from) + it.insert + inp.value.slice(pos)
      inp.setSelectionRange(it.from + it.insert.length, it.from + it.insert.length)
      box.remove()
      inp.focus()
      inp.dispatchEvent(new Event("input"))
    }}, h("span", {}, it.text), h("span", {class: "muted"}, it.hint)))
  }
  const r = inp.getBoundingClientRect()
  Object.assign(box.style, {left: `${r.left}px`, top: `${r.bottom + 2}px`, minWidth: `${r.width}px`, position: "fixed"})
  document.body.append(box)
}

// ------------------------------------------------------------------ helper popover

const OPS: {label: string; make: (y: string, x: string) => string; title: string}[] = [
  {label: "abs", make: y => `abs(${y})`, title: "absolute value"},
  {label: "log10", make: y => `log10(abs(${y}))`, title: "log10 of the absolute value"},
  {label: "× −1", make: y => `-(${y})`, title: "negate"},
  {label: "d/dx", make: (y, x) => `d(${y})/d(${x})`, title: "derivative (e.g. gm)"},
  {label: "− first", make: y => `${y} - ${y}[first]`, title: "drift from the first point"},
  {label: "drift %", make: y => `100*(${y}-${y}[first])/${y}[first]`, title: "relative drift in %"},
  {label: "÷ first", make: y => `${y}/${y}[first]`, title: "normalise to the first point"},
  {label: "÷ max", make: y => `${y}/${y}[max]`, title: "normalise to the maximum"},
  {label: "÷ value at x", make: (y, x) => `${y}/${y}[@${x}=${prompt("x value", "1") ?? "1"}]`, title: "normalise to the value at a given x"},
  {label: "vs t=0", make: y => `${y} - ${y}[t=0]`, title: "drift against the same device's t = 0 curve"},
  {label: "per width", make: y => `${y}/W`, title: "divide by W"},
  {label: "× L/W", make: y => `${y}*L/W`, title: "multiply by L/W"},
  {label: "smooth", make: y => `smooth(${y}, 5)`, title: "moving average, window 5"},
  {label: "A → µA", make: y => `${y}*1e6`, title: "unit change"},
  {label: "s → h", make: y => `${y}/3600`, title: "unit change"},
]

function fieldList(fs: FieldInfo[], onPick: (f: FieldInfo) => void, role: string) {
  const list = h("div", {class: "flist"})
  const groups: Record<string, string> = {measured: "Measured arrays", attribute: "Attributes", extracted: "Extracted values", saved: "Saved expressions"}
  for (const g of Object.keys(groups)) {
    const items = fs.filter(f => f.group === g)
    if (!items.length) continue
    list.append(h("div", {class: "grp"}, groups[g]))
    for (const f of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const grey = role === "axis" && f.group === "attribute" && !f.range
      list.append(h("div", {class: grey ? "grey" : "", title: grey ? "text attribute: cannot go on a numeric axis" : "",
        onclick: () => { if (!grey) onPick(f) }},
        h("span", {}, f.name), h("span", {class: "muted"}, `${f.unit}${f.range ? ` [${fmt(f.range[0], 3)}…${fmt(f.range[1], 3)}]` : f.values ? ` ${f.values} values` : ""} · ${f.count}`)))
    }
  }
  return list
}

export function openHelper(o: FieldOpts, inp: HTMLInputElement, anchor: HTMLElement) {
  document.querySelectorAll(".helper-pop").forEach(e => e.remove())
  const ids = o.ids()
  const fs = fieldsFor(ids)
  const pop = h("div", {class: "helper-pop", role: "dialog", "aria-label": `${o.label} helper`})
  const set = (v: string) => { inp.value = v; inp.dispatchEvent(new Event("input")); o.apply(v) }
  const close = () => { pop.remove(); document.removeEventListener("pointerdown", off, true) }
  const off = (e: Event) => { if (!pop.contains(e.target as Node) && e.target !== inp) close() }
  pop.append(h("div", {style: {display: "flex", justifyContent: "space-between"}}, h("b", {}, o.label), h("button", {onclick: close}, "✕")))
  if (o.kind === "expr" || o.kind === "style") {
    pop.append(h("div", {class: "section"}, "Field"), fieldList(fs, f => set(f.name), o.kind === "expr" ? "axis" : "style"))
    if (o.kind === "expr") {
      const ops = h("div", {class: "ops"})
      for (const op of OPS) ops.append(h("button", {title: op.title, onclick: () => set(op.make(inp.value.trim() || "y", o.xname?.() || "x"))}, op.label))
      pop.append(h("div", {class: "section"}, "Transform"), ops)
      const saved = h("button", {onclick: () => { const n = prompt("Save this transformation as", ""); if (n) (window as any).__paillasse.exec("expr.save", {name: n, expr: inp.value}) }}, "Save transformation…")
      pop.append(saved)
    }
    if (o.kind === "style") pop.append(stylePreview(ids, inp.value))
  } else if (o.kind === "groupby") {
    let g = {unit: [] as string[], groups: [] as string[], show: [] as string[]}
    try { g = parseGroupBy(inp.value) } catch { /* start empty */ }
    const attrs = fs.filter(f => f.group === "attribute" || f.group === "extracted").map(f => f.name).sort()
    const picker = (title: string, key: "unit" | "groups") => {
      const box = h("div", {class: "vals", style: {display: "flex", flexWrap: "wrap", gap: "3px"}})
      for (const a of attrs) {
        const c = h("span", {class: `chip ${g[key].includes(a) ? "on" : ""}`, onclick: () => {
          g[key] = g[key].includes(a) ? g[key].filter(x => x !== a) : [...g[key], a]
          c.classList.toggle("on")
          set(formatGroupBy(g))
        }}, a)
        box.append(c)
      }
      return [h("div", {class: "section"}, title), box]
    }
    pop.append(...picker("Curve / unit (join points by)", "unit"), ...picker("Groups", "groups"))
    const st = h("div", {class: "vals", style: {display: "flex", flexWrap: "wrap", gap: "3px"}})
    for (const s of [...STATS, "p10-p90"]) {
      const c = h("span", {class: `chip ${g.show.includes(s) ? "on" : ""}`, onclick: () => {
        g.show = g.show.includes(s) ? g.show.filter(x => x !== s) : [...g.show, s]
        c.classList.toggle("on"); set(formatGroupBy(g))
      }}, s)
      st.append(c)
    }
    pop.append(h("div", {class: "section"}, "Statistic per group"), st)
  } else {
    // filter / secondary: pick a field, tick its values
    const attrs = fs.filter(f => f.group === "attribute" && (f.values ?? 0) <= 60).map(f => f.name).sort()
    const sel = h("select", {}, ...attrs.map(a => h("option", {value: a}, a))) as HTMLSelectElement
    const guess = o.kind === "secondary" ? (ids.map(i => attr(i, "secondary")).find(Boolean) as string | undefined) : undefined
    if (guess) sel.value = guess
    const vals = h("div", {})
    const render = () => {
      vals.innerHTML = ""
      const f = sel.value
      const counts = new Map<string, number>()
      for (const id of ids) { const v = attr(id, f); if (v !== undefined) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1) }
      const cur = new Set<string>()
      const mm = inp.value.match(new RegExp(`\\b${f}\\s*(?:=|in)\\s*\\(?([^)\\s]+(?:,\\s*[^)\\s]+)*)\\)?`))
      if (mm) mm[1].split(",").forEach(x => cur.add(x.trim()))
      for (const [v, n] of [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, {numeric: true}))) {
        const cb = h("input", {type: "checkbox", checked: cur.has(v)}) as HTMLInputElement
        cb.addEventListener("change", () => {
          if (cb.checked) cur.add(v); else cur.delete(v)
          const rest = inp.value.replace(new RegExp(`\\s*\\b${f}\\s*(?:=|in)\\s*(\\([^)]*\\)|\\S+)`), "").trim()
          const term = cur.size ? (cur.size === 1 ? `${f}=${[...cur][0]}` : `${f} in (${[...cur].join(", ")})`) : ""
          set([rest, term].filter(Boolean).join(" "))
        })
        vals.append(h("label", {class: "check"}, cb, `${v}`, h("span", {class: "muted"}, ` (${n})`)))
      }
    }
    sel.addEventListener("change", render)
    render()
    pop.append(h("div", {class: "row"}, "Field ", sel), vals)
  }
  const r = anchor.getBoundingClientRect()
  Object.assign(pop.style, {left: `${Math.min(r.right + 6, innerWidth - 400)}px`, top: `${Math.max(8, Math.min(r.top, innerHeight - 420))}px`})
  document.body.append(pop)
  setTimeout(() => document.addEventListener("pointerdown", off, true), 0)
}

function stylePreview(ids: string[], field: string) {
  const counts = new Map<string, number>()
  if (field.trim()) for (const id of ids) { const v = attr(id, field.trim()); counts.set(String(v), (counts.get(String(v)) ?? 0) + 1) }
  return h("div", {}, h("div", {class: "section"}, "Values found"),
    h("div", {class: "muted"}, counts.size ? [...counts.entries()].slice(0, 30).map(([v, n]) => `${v} (${n})`).join(", ") : "—"),
    h("div", {class: "muted", style: {marginTop: "4px"}}, "Palette: colour-blind safe categorical; numeric fields with many values use a continuous scale with a colour bar."))
}
