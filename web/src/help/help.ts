// Help (spec: Application shell › Help): an English manual with a page per window and command,
// opened on the active window's page with F1; a getting-started tour; one standards page per
// mechanism; examples and demos. The manual is Markdown in src/help/pages, bundled with the app.
// The Help panel is not part of the workspace document: opening it is never an undo step.

import {api} from "../api.ts"
import {registry, store} from "../store.ts"
import {FUNCTIONS} from "../lang/expr.ts"
import {app} from "../ui/app.ts"
import {h} from "../ui/dom.ts"
import {parse, plain, title, type Block, type Inline} from "./markdown.ts"

const RAW = import.meta.glob("./pages/*.md", {query: "?raw", import: "default", eager: true}) as Record<string, string>

/** Table of contents: group → page ids, in reading order. */
export const CONTENTS: [string, string[]][] = [
  ["Start here", ["index", "getting-started", "screen", "preferences", "glossary"]],
  ["Workspaces and data", ["workspaces", "data-selector", "data-browser", "language", "database"]],
  ["Graphs and selection", ["graph", "selection", "inspector"]],
  ["Analyses", ["cleaning", "extraction", "recipes", "tddb", "em", "degradation", "nvm", "jedec"]],
  ["Workflows", ["workflows", "hts", "script-console"]],
  ["Reports", ["report"]],
  ["Reference", ["commands", "shortcuts", "standards", "standards-tddb", "standards-em", "standards-hci", "standards-bti", "standards-nvm", "examples"]],
]

export function pageIds(): string[] { return Object.keys(RAW).map(k => k.replace(/^.*\/(.*)\.md$/, "$1")) }
function src(id: string): string | undefined { return RAW[`./pages/${id}.md`] }
export function pageTitle(id: string): string { const s = src(id); return s ? title(s) : id }

/** Where a command lives when it is not in a menu (the title bar has no duplicates). */
const WHERE: [RegExp, string][] = [
  [/^edit\.(undo|redo)$/, "title bar (↶ ↷)"],
  [/^selection\./, "right-click menu on a graph, table or analysis window"],
  [/^graph\.plot_selection$/, "side bar, Data tab: Plot button"],
  [/^graph\.new_from_selection$/, "right-click menu: Open in a new graph"],
  [/^graph\.set_type$/, "side bar, Settings tab: Type"],
  [/^window\.(float|dock)$/, "window tab bar (⧉ float, ⊟ dock)"],
  [/^view\.(sidebar|inspector)_side$/, "panel tab bar (⇄)"],
  [/^window\.close_active$/, "window tab (×)"],
  [/^db\.(set|add_column|remove_column)$/, "Edit database window (cells, bar, column menu)"],
  [/^(analysis|tddb)\.override$/, "analysis window: right-click a point (override detection)"],
  [/^curves\./, "right-click menu on the selection"],
  [/^window\.new$/, "workflows and scripts (paillasse.open_window)"],
  [/^workflow\.record_run$/, "recorded by every workflow run"],
  [/^window\.(open|set|close)$/, "Analysis and Graph menus, window settings, tab ×"],
  [/^data\.(add|remove)_load$/, "File › Load data…; side bar, Data tab"],
]
export function whereIs(name: string): string {
  const c = registry.get(name)
  if (c?.menu) return `${c.menu} menu`
  return WHERE.find(([re]) => re.test(name))?.[1] ?? "command palette (Ctrl+K)"
}

/** The page for the active window or the focused panel, for F1. */
export function contextPage(): string {
  const dlg = document.querySelector(".dialog[data-help]") as HTMLElement | null
  if (dlg) return dlg.dataset.help!
  const focus = document.activeElement as HTMLElement | null
  if (focus?.closest(".pane.sidebar")) return "data-browser"
  if (focus?.closest(".pane.inspector")) return "inspector"
  const w = store.doc.windows[app.activeWin]
  const byKind: Record<string, string> = {graph: "graph", extraction: "extraction", tddb: "tddb", em: "em", degradation: "degradation", nvm: "nvm", database: "database"}
  return (w && byKind[w.kind]) || (app.ws ? "screen" : "getting-started")
}

// ------------------------------------------------------------------ the panel

export const help = {page: "index", anchor: "", back: [] as string[], query: "", view: null as HelpView | null}

export function openHelp(page = "index", anchor = "") {
  if (help.page !== page) help.back.push(help.page)
  help.page = src(page) ? page : "index"
  help.anchor = anchor
  const dv = app.dv
  if (!dv) return
  const p = dv.getPanel("help")
  if (p) { p.api.setActive(); help.view?.render(); return }
  const w = Math.min(760, innerWidth - 80), hh = Math.min(640, innerHeight - 120)
  dv.addPanel({id: "help", component: "help", title: "Help", floating: {width: w, height: hh, x: Math.max(20, innerWidth - w - 300), y: 60}} as any)
}

export class HelpView {
  element: HTMLElement
  nav: HTMLElement
  body: HTMLElement
  search: HTMLInputElement

  constructor() {
    this.search = h("input", {type: "search", placeholder: "Search the manual", "aria-label": "search the manual", style: {flex: "1"},
      oninput: () => { help.query = this.search.value; this.renderNav() }}) as HTMLInputElement
    const bar = h("div", {class: "help-bar"},
      h("button", {title: "Back", "aria-label": "back", onclick: () => { const b = help.back.pop(); if (b) { help.page = b; help.anchor = ""; this.render() } }}, "←"),
      h("button", {onclick: () => openHelp("index")}, "Contents"), this.search)
    this.nav = h("nav", {class: "help-nav", "aria-label": "manual contents"})
    this.body = h("article", {class: "help-page", tabindex: 0})
    this.element = h("div", {class: "pane help"}, bar, h("div", {class: "help-main"}, this.nav, this.body))
    help.view = this
    this.render()
  }

  update() {}

  render() {
    this.renderNav()
    this.body.innerHTML = ""
    const s = src(help.page) ?? "# Not found"
    this.body.dataset.page = help.page
    for (const b of parse(s)) this.body.append(block(b))
    if (help.anchor) this.body.querySelector(`#${CSS.escape(help.anchor)}`)?.scrollIntoView()
    else this.body.scrollTop = 0
  }

  private renderNav() {
    this.nav.innerHTML = ""
    const q = help.query.trim().toLowerCase()
    if (q) {
      const hits = pageIds().map(id => ({id, text: plain(parse(src(id)!)).toLowerCase()})).filter(p => p.text.includes(q) || p.id.includes(q))
      this.nav.append(h("div", {class: "section"}, `${hits.length} page(s)`))
      for (const p of hits) this.nav.append(navLink(p.id))
      return
    }
    for (const [group, ids] of CONTENTS) {
      this.nav.append(h("div", {class: "section"}, group))
      for (const id of ids) if (src(id)) this.nav.append(navLink(id))
    }
  }

  dispose() { if (help.view === this) help.view = null }
}

function navLink(id: string) {
  return h("a", {href: "#", class: id === help.page ? "on" : "", "data-page": id, onclick: (e: Event) => { e.preventDefault(); openHelp(id) }}, pageTitle(id))
}

// ------------------------------------------------------------------ rendering

function inl(c: Inline[]): (Node | string)[] {
  return c.map(x => {
    switch (x.k) {
      case "text": return x.v
      case "code": return h("code", {}, x.v)
      case "kbd": return h("kbd", {}, x.v)
      case "b": return h("strong", {}, ...inl(x.c))
      case "i": return h("em", {}, ...inl(x.c))
      case "link": {
        if (x.target.startsWith("cmd:")) {
          const name = x.target.slice(4)
          return h("button", {class: "help-run", "data-cmd": name, title: `Run ${name}`, onclick: () => store.exec(name)}, ...inl(x.c), " ▸")
        }
        const [page, anchor] = x.target.startsWith("#") ? [help.page, x.target.slice(1)] : x.target.split("#")
        return h("a", {href: "#", "data-page": page, onclick: (e: Event) => { e.preventDefault(); openHelp(page, anchor ?? "") }}, ...inl(x.c))
      }
    }
  })
}

function block(b: Block): HTMLElement {
  switch (b.k) {
    case "h": return h(`h${b.level}` as "h1", {id: b.id}, ...inl(b.c))
    case "p": return h("p", {}, ...inl(b.c))
    case "ul": return h("ul", {}, ...b.items.map(i => h("li", {}, ...inl(i))))
    case "ol": return h("ol", {}, ...b.items.map(i => h("li", {}, ...inl(i))))
    case "note": return h("div", {class: "help-note"}, ...inl(b.c))
    case "code": return h("pre", {}, h("code", {}, b.v))
    case "table": return h("table", {class: "grid"}, h("tr", {}, ...b.head.map(c => h("th", {}, ...inl(c)))), ...b.rows.map(r => h("tr", {}, ...r.map(c => h("td", {}, ...inl(c))))))
    case "gen": return generated(b.name, b.arg)
  }
}

function cmdLine(name: string) {
  const c = registry.get(name)
  if (!c) return h("div", {class: "warn-text"}, `unknown command ${name}`)
  return h("div", {class: "help-cmd"}, h("code", {}, name), " · ", h("span", {}, whereIs(name)),
    c.key ? " · " : "", c.key ? h("kbd", {}, c.key) : "", " · ", h("span", {class: "muted"}, c.undoable || c.apply ? "document change (undoable)" : "action"), " ",
    (c.menu || c.key) ? h("button", {class: "help-run", "data-cmd": name, onclick: () => store.exec(name)}, "Try it ▸") : "")
}

function generated(name: string, arg: string): HTMLElement {
  const box = h("div", {class: "help-gen"})
  switch (name) {
    case "command": return cmdLine(arg)
    case "commands": {
      const t = h("table", {class: "grid"}, h("tr", {}, ...["command", "label", "where", "shortcut"].map(c => h("th", {}, c))))
      for (const c of [...registry.values()].filter(c => !arg || c.name.startsWith(arg)))
        t.append(h("tr", {}, h("td", {}, h("code", {}, c.name)), h("td", {}, c.label), h("td", {}, whereIs(c.name)), h("td", {}, c.key ? h("kbd", {}, c.key) : "")))
      box.append(t)
      return box
    }
    case "shortcuts": {
      const t = h("table", {class: "grid"}, h("tr", {}, h("th", {}, "shortcut"), h("th", {}, "command"), h("th", {}, "where")))
      for (const c of [...registry.values()].filter(c => c.key).sort((a, b) => a.key!.localeCompare(b.key!)))
        t.append(h("tr", {}, h("td", {}, h("kbd", {}, c.key!)), h("td", {}, c.label), h("td", {}, whereIs(c.name))))
      box.append(t)
      return box
    }
    case "functions": {
      const t = h("table", {class: "grid"}, h("tr", {}, h("th", {}, "function"), h("th", {}, "meaning")))
      for (const [f, d] of Object.entries(FUNCTIONS)) t.append(h("tr", {}, h("td", {}, h("code", {}, `${f}(…)`)), h("td", {}, d.doc)))
      box.append(t)
      return box
    }
    case "jedec": {
      box.append(h("p", {class: "muted"}, "Loading the defaults catalogue…"))
      api("jedec").then(j => {
        box.innerHTML = ""
        const sec = j[arg] ?? {}
        const t = h("table", {class: "grid"}, h("tr", {}, ...["setting", "value", "clause", "status"].map(c => h("th", {}, c))))
        for (const [k, v] of Object.entries(sec) as [string, any][]) t.append(h("tr", {}, h("td", {}, h("code", {}, k)),
          h("td", {}, typeof v.value === "object" ? JSON.stringify(v.value) : String(v.value) + (v.comment ? ` — ${v.comment}` : "")), h("td", {}, v.clause ?? ""), h("td", {}, v.status ?? "")))
        box.append(t, h("p", {class: "muted"}, "Values and clause numbers only, never the standards' text. Provisional values are accepted clause by clause before release."))
      }).catch(e => { box.textContent = `Could not load the catalogue: ${(e as Error).message}` })
      return box
    }
    case "profiles": {
      api("degradation/profiles").then(p => {
        const t = h("table", {class: "grid"}, h("tr", {}, ...["profile", "standard", "device", "measurement", "parameter", "stress", "acceleration", "criterion"].map(c => h("th", {}, c))))
        for (const [k, v] of Object.entries(p) as [string, any][]) t.append(h("tr", {}, h("td", {}, `${v.label} (${k})`), h("td", {}, v.standard), h("td", {}, v.device || "any"),
          h("td", {}, v.meas || "any"), h("td", {}, `${v.parameter || "any"}${v.relative ? " (relative)" : ""}`), h("td", {}, v.stress || "—"), h("td", {}, v.accel), h("td", {}, `${v.criterion} ${v.unit}`)))
        box.append(t)
      }).catch(() => box.append("Profiles could not be loaded."))
      return box
    }
    case "recipes": {
      api("recipes").then(r => {
        const t = h("table", {class: "grid"}, h("tr", {}, ...["recipe", "what it extracts", "unit", "needs", "from"].map(c => h("th", {}, c))))
        for (const [k, v] of Object.entries(r) as [string, any][]) t.append(h("tr", {}, h("td", {}, h("code", {}, k)), h("td", {}, v.label), h("td", {}, v.unit), h("td", {}, JSON.stringify(v.needs ?? {})),
          h("td", {}, ({builtin: "built-in", reference: "reference recipe", shared: "shared", user: "yours"} as Record<string, string>)[v.folder] ?? "")))
        box.append(t)
      }).catch(() => box.append("Recipes could not be loaded."))
      return box
    }
    case "recipe-functions": {
      api("recipes/functions").then(r => {
        const t = h("table", {class: "grid"}, h("tr", {}, h("th", {}, "name or function"), h("th", {}, "meaning")))
        for (const [k, v] of [...Object.entries(r.names), ...Object.entries(r.functions)] as [string, string][]) t.append(h("tr", {}, h("td", {}, h("code", {}, k)), h("td", {}, v)))
        box.append(t)
      }).catch(() => box.append("Functions could not be loaded."))
      return box
    }
    case "version": return h("span", {}, app.version)
  }
  return h("div", {class: "warn-text"}, `unknown block {{${name}}}`)
}
