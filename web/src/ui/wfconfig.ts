// The configuration window of a workflow (spec "Workflows", Run): the first window of a run, for
// every workflow with parameters. Numbers, text, choices and booleans; HDF5 files picked from the
// data folders; tables (one row per item, one column per setting, files columns included). The
// last configuration of each workflow is remembered in this browser.

import {api} from "../api.ts"
import {configure, defaults, newRow, type WfColumn, type WfParam, type WfRef, type Workflow} from "../workflows/engine.ts"
import {comparisonEditor} from "./compare.ts"
import {dialog, h} from "./dom.ts"

export interface FileInfo { path: string; source?: string; test_plan?: string; release?: string; part?: string; lot?: string; wafers?: string[]; error?: string }

const KEY = (ref: WfRef) => `paillasse.wfconfig.${ref.folder}/${ref.owner ?? ""}/${ref.name}`

/** The configuration last used with this workflow in this browser, if any. */
export function lastConfig(wf: Workflow, ref: WfRef): Record<string, any> | null {
  try {
    const s = localStorage.getItem(KEY(ref))
    return s ? configure(wf, JSON.parse(s)) : null
  } catch { return null }
}

function remember(ref: WfRef, params: Record<string, any>) {
  try { localStorage.setItem(KEY(ref), JSON.stringify(params)) } catch { /* storage full or off: not kept */ }
}

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1)
const folderOf = (p: string) => p.slice(0, p.lastIndexOf("/"))

/** Summary of a list of files for a button. */
export function filesLabel(v: string[]): string {
  if (!v.length) return "choose files…"
  if (v.length === 1) return base(v[0])
  return `${v.length} files: ${v.map(base).join(", ")}`
}

/** A drop-down list of HDF5 files with a check box each (several may be chosen) and a filter. */
export function filesPicker(files: FileInfo[], value: string[], onChange: (v: string[]) => void, label = "files", prefix = ""): HTMLElement {
  let cur = [...value]
  const known = new Set(files.filter(f => !f.error).map(f => f.path))
  const btn = h("button", {type: "button", class: "fp-btn", "data-picker": "files", "aria-haspopup": "listbox", "aria-label": label}) as HTMLButtonElement
  const show = () => {
    btn.textContent = prefix + filesLabel(cur)
    btn.title = cur.length ? cur.join("\n") : "No file chosen"
    btn.classList.toggle("empty", !cur.length)
    btn.classList.toggle("warn", cur.some(p => !known.has(p)))
  }
  show()
  let pop: HTMLElement | null = null
  const close = () => { pop?.remove(); pop = null; document.removeEventListener("mousedown", outside, true) }
  const outside = (e: MouseEvent) => { if (pop && !pop.contains(e.target as Node) && e.target !== btn) close() }
  btn.onclick = () => {
    if (pop) return close()
    const filter = h("input", {type: "search", placeholder: "Filter (lot, test plan, name)", "data-field": "fp-filter", "aria-label": "filter files"}) as HTMLInputElement
    const list = h("div", {class: "fp-list", role: "listbox", "aria-multiselectable": "true"})
    const set = (p: string, on: boolean) => {
      const s = new Set(cur)
      if (on) s.add(p); else s.delete(p)
      // the order of the data folders (a retest file after the set it completes)
      const order = files.map(f => f.path)
      cur = [...s].sort((a, b) => (order.indexOf(a) + 1 || 1e9) - (order.indexOf(b) + 1 || 1e9) || a.localeCompare(b))
      show(); onChange(cur)
    }
    const render = () => {
      list.innerHTML = ""
      const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean)
      const hit = (f: FileInfo) => words.every(w => [f.path, f.test_plan, f.release, f.part, f.lot].some(x => String(x ?? "").toLowerCase().includes(w)))
      for (const p of cur.filter(p => !known.has(p)))
        list.append(h("label", {class: "fp-file missing", title: "This file is not in the data folders (moved, renamed or deleted)"},
          h("input", {type: "checkbox", checked: true, onchange: () => { set(p, false); render() }}), ` ${p} `, h("span", {class: "warn-text"}, "not found")))
      let folder = ""
      for (const f of files.filter(f => !f.error && hit(f))) {
        const fo = folderOf(f.path)
        if (fo !== folder) {
          folder = fo
          const inFolder = files.filter(x => !x.error && folderOf(x.path) === fo && hit(x)).map(x => x.path)
          list.append(h("label", {class: "fp-folder"}, h("input", {type: "checkbox", checked: inFolder.every(p => cur.includes(p)),
            title: "All the files of this folder shown", onchange: (e: Event) => { const on = (e.target as HTMLInputElement).checked; for (const p of inFolder) set(p, on); render() }}), ` ${fo}`))
        }
        list.append(h("label", {class: "fp-file", "data-file": f.path, role: "option", "aria-selected": String(cur.includes(f.path))},
          h("input", {type: "checkbox", checked: cur.includes(f.path), onchange: (e: Event) => { set(f.path, (e.target as HTMLInputElement).checked); render() }}),
          ` ${base(f.path)} `, h("span", {class: "muted"}, [f.test_plan, f.release, f.part, f.wafers?.length ? `wafers ${f.wafers.join(",")}` : ""].filter(Boolean).join(" · "))))
      }
      if (!list.childElementCount) list.append(h("p", {class: "muted"}, files.length ? "No file matches the filter." : "No HDF5 file in the data folders."))
    }
    filter.oninput = render
    render()
    pop = h("div", {class: "fp-pop", "data-popup": "files"}, filter, list,
      h("div", {class: "row"}, h("button", {type: "button", onclick: () => { cur = []; show(); onChange(cur); render() }}, "None"),
        h("button", {type: "button", class: "primary", "data-action": "fp-done", onclick: close}, "Done")))
    const r = btn.getBoundingClientRect()
    Object.assign(pop.style, {left: `${Math.max(8, Math.min(r.left, innerWidth - 520))}px`, top: `${Math.min(r.bottom + 2, innerHeight - 340)}px`})
    ;(btn.closest(".dialog") ?? document.body).append(pop)
    document.addEventListener("mousedown", outside, true)
    setTimeout(() => filter.focus(), 0)
  }
  return btn
}

function cellInput(c: WfParam | WfColumn, value: any, set: (v: any) => void, files: FileInfo[], label: string): HTMLElement {
  if (c.type === "files") return filesPicker(files, value ?? [], set, label)
  if (c.type === "choice") return h("select", {"aria-label": label, onchange: (e: Event) => set((e.target as HTMLSelectElement).value)},
    ...(c.choices ?? []).map(x => h("option", {value: x, selected: x === value}, String(x))))
  if (c.type === "boolean") return h("input", {type: "checkbox", "aria-label": label, checked: !!value, onchange: (e: Event) => set((e.target as HTMLInputElement).checked)})
  return h("input", {"aria-label": label, value: value === null || value === undefined ? "" : String(value), class: c.type === "number" ? "num" : "",
    onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value; set(c.type === "number" ? (v.trim() === "" ? null : Number(v)) : v) }})
}

function tableEditor(p: WfParam, rows: Record<string, any>[], files: FileInfo[], changed: () => void): HTMLElement {
  const box = h("div", {class: "wf-ptable-box"})
  const render = () => {
    box.innerHTML = ""
    const cols = p.columns ?? []
    const head = h("tr", {}, ...cols.map(c => h("th", {}, `${c.label ?? c.name}${c.unit ? ` (${c.unit})` : ""}`)), h("th", {}, ""))
    // files columns: the same files for every row in one go
    const all = h("tr", {class: "wf-all"}, ...cols.map(c => h("td", {"data-col-all": c.name}, c.type === "files" && rows.length > 1
      ? filesPicker(files, rows[0]?.[c.name] ?? [], v => { for (const r of rows) r[c.name] = [...v]; changed(); render() }, `${c.label ?? c.name}, every row`, "Every row: ") : "")),
      h("td", {}, ""))
    const t = h("table", {class: "grid wf-ptable", "data-param": p.name}, head, ...(all.querySelector("button") ? [all] : []))
    rows.forEach((r, i) => t.append(h("tr", {"data-row": String(i)},
      ...cols.map(c => h("td", {"data-col": c.name}, cellInput(c, r[c.name], v => { r[c.name] = v; changed() }, files, `${c.label ?? c.name}, row ${i + 1}`))),
      h("td", {}, h("button", {type: "button", title: "Remove this row", "aria-label": `remove row ${i + 1}`, onclick: () => { rows.splice(i, 1); changed(); render() }}, "✕")))))
    box.append(t, h("button", {type: "button", "data-action": "wf-add-row", onclick: () => {
      rows.push(newRow(p, rows.length ? rows[rows.length - 1] : {})); changed(); render()
    }}, "Add a row"))
  }
  render()
  return box
}

/** The configuration window. Resolves with the parameters, or null when cancelled. */
export async function configDialog(wf: Workflow, ref: WfRef, given?: Record<string, any>): Promise<Record<string, any> | null> {
  let files: FileInfo[] = []
  if (wf.params.some(p => p.type === "files" || p.type === "comparison" || p.columns?.some(c => c.type === "files"))) {
    try { files = (await api("data/files")).files } catch { files = [] }
  }
  let params = configure(wf, given ?? lastConfig(wf, ref) ?? {})
  return dialog<Record<string, any>>(`Configuration — ${wf.title}`, close => {
    const form = h("div", {class: "wf-config", "data-status": "wf-config"})
    const render = () => {
      form.innerHTML = ""
      if (wf.description) form.append(h("p", {class: "muted"}, wf.description))
      const simple = h("div", {class: "form"})
      for (const p of wf.params) {
        if (p.type === "comparison") {
          form.append(h("div", {class: "section"}, p.label ?? p.name), p.help ? h("p", {class: "muted"}, p.help) : "",
            comparisonEditor(p, params[p.name], files))
          continue
        }
        if (p.type === "table") {
          form.append(h("div", {class: "section"}, p.label ?? p.name), p.help ? h("p", {class: "muted"}, p.help) : "",
            tableEditor(p, params[p.name], files, () => {}))
          continue
        }
        simple.append(h("label", {"data-param": p.name, title: p.help ?? ""}, `${p.label ?? p.name}${p.unit ? ` (${p.unit})` : ""}`,
          cellInput(p, params[p.name], v => { params[p.name] = v }, files, p.label ?? p.name)))
      }
      if (simple.childElementCount) form.append(h("div", {class: "section"}, "Settings"), simple)
    }
    render()
    return {body: form, foot: [
      h("button", {type: "button", "data-action": "wf-config-defaults", title: "The values the workflow was written with", onclick: () => { params = defaults(wf); render() }}, "Defaults"),
      h("button", {type: "button", onclick: () => close(null)}, "Cancel"),
      h("button", {type: "button", class: "primary", "data-action": "wf-config-ok", onclick: () => { remember(ref, params); close(params) }}, "Next: check and run ›")]}
  }, "wide wf-config-dlg", "workflows")
}

/** One line per parameter, for the run window. */
export function configSummary(wf: Workflow, params: Record<string, any>): {name: string; label: string; value: string}[] {
  return wf.params.map(p => {
    const v = params[p.name]
    const c = p.type === "comparison" ? v ?? {} : null
    const value = c ? `before: ${filesLabel(c.before ?? [])}; after: ${filesLabel(c.after ?? [])}; ${(c.checks ?? []).filter((x: any) => x.use !== false).map((x: any) => x.parameter).join(", ") || "no parameter"}`
      + `${Object.keys({...c.wafers, ...c.devices}).length ? `; ${Object.keys({...c.wafers, ...c.devices}).length} association(s)` : ""}`
      + `${(c.skip_wafers ?? []).length + (c.skip_devices ?? []).length ? `; left out: ${[...(c.skip_wafers ?? []), ...(c.skip_devices ?? [])].join(", ")}` : ""}`
      : p.type === "table" ? `${(v ?? []).length} row(s)${(p.columns ?? []).some(c => c.name === "use") ? `, ${(v ?? []).filter((r: any) => r.use !== false).length} in use` : ""}`
      : p.type === "files" ? filesLabel(v ?? []) : v === null || v === undefined ? "—" : String(v)
    return {name: p.name, label: `${p.label ?? p.name}${p.unit ? ` (${p.unit})` : ""}`, value}
  })
}
