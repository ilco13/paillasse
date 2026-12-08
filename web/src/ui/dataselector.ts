// Data selector (REQ-DATA-001..006). Two ways to choose what to load:
// - Files: the HDF5 files themselves (the examples that ship with the app and the data folder),
//   one or several, from any folder; a set spread over several files is loaded by ticking them all.
//   Files can be uploaded from this computer into the data folder.
// - By lot: technology → maskset → wafers (by lot) → test plans and releases; every file of a
//   chosen set is read, however the set is split into files.

import {api} from "../api.ts"
import {addMetas, data, ensureArrays} from "../data.ts"
import {store, newId} from "../store.ts"
import {dialog, h, toast} from "./dom.ts"

interface Sel { tech: string; mask: string; wafers: Set<string>; plans: Map<string, Set<string> | "latest"> }

interface Tab { body: HTMLElement; summary: () => string; ready: () => boolean; query: () => any; onChange: (f: () => void) => void }

export interface H5File {
  path: string; source: "examples" | "data"; technology?: string; maskset?: string; lot?: string; test_plan?: string; release?: string
  part?: string; size?: number; wafers?: string[]; comments?: Record<string, string>; meas?: Record<string, number>; n_devices?: number; error?: string
}

const SOURCES: Record<string, string> = {examples: "Examples (ship with Paillasse, read-only)", data: "Data folder"}

export async function openDataSelector(tab: "files" | "lots" = "files") {
  if (!data.session) return toast("Open a workspace first (File › Workspaces)", "warning")
  if (store.readonly) return toast("This workspace is open read-only", "warning")
  const tabs: Record<string, Tab> = {files: await filesTab(), lots: await lotsTab()}
  let cur = tab
  const summary = h("span", {class: "muted", "data-status": "load-summary"})
  const loadBtn = h("button", {class: "primary", disabled: true, "data-action": "load"}, "Load") as HTMLButtonElement
  const bodyBox = h("div", {class: "ds-body"})
  const bar = h("div", {class: "ds-tabs", role: "tablist"})
  const refresh = () => {
    summary.textContent = tabs[cur].summary()
    loadBtn.disabled = !tabs[cur].ready()
  }
  const show = (t: string) => {
    cur = t as typeof cur
    bar.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.tab === t))
    bodyBox.replaceChildren(tabs[t].body)
    refresh()
  }
  for (const [k, label] of [["files", "Files"], ["lots", "By lot"]]) {
    bar.append(h("button", {role: "tab", "data-tab": k, onclick: () => show(k)}, label))
    tabs[k].onChange(refresh)
  }
  show(cur)
  const go = await dialog<boolean>("Load data", close => {
    loadBtn.onclick = () => close(true)
    return {body: h("div", {}, bar, bodyBox), foot: [summary, h("button", {onclick: () => close(false)}, "Cancel"), loadBtn]}
  }, "dataselector", "data-selector")
  if (!go) return
  await loadQuery(tabs[cur].query())
}

// ------------------------------------------------------------------ Files

const fmtSize = (n = 0) => n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`
const setKey = (f: H5File) => `${f.source}|${f.technology}|${f.maskset}|${f.lot}|${f.test_plan}|${f.release}`

async function filesTab(): Promise<Tab> {
  let files: H5File[] = []
  let limitMb = 200
  const chosen = new Set<string>()
  const open = new Set<string>(["examples", "data"])
  let listeners: (() => void)[] = []
  const changed = () => listeners.forEach(f => f())
  const search = h("input", {type: "search", placeholder: "Filter: file, lot, test plan, measurement…", "aria-label": "filter files", "data-field": "file-filter",
    oninput: () => render()}) as HTMLInputElement
  const upload = h("input", {type: "file", multiple: true, accept: ".h5,.hdf5,.he5", style: {display: "none"}, "data-field": "upload",
    onchange: () => doUpload()}) as HTMLInputElement
  const list = h("div", {class: "ds-files", role: "tree", "aria-label": "HDF5 files"})
  const body = h("div", {class: "ds-files-tab"},
    h("div", {class: "ds-bar"}, search,
      h("button", {onclick: () => upload.click(), "data-action": "upload", title: "Copy HDF5 files from this computer into the data folder"}, "Upload HDF5 files…"),
      h("button", {onclick: async () => { await api("catalog/rescan", {}); await reload() }, title: "Read the folders again (files added or changed)"}, "Rescan"), upload),
    list)

  const reload = async () => {
    const r = await api("data/files")
    files = r.files; limitMb = r.upload_limit_mb
    for (const p of [...chosen]) if (!files.some(f => f.path === p && !f.error)) chosen.delete(p)
    render(); changed()
  }
  const doUpload = async () => {
    const list = [...(upload.files ?? [])]
    upload.value = ""
    if (!list.length) return
    const big = list.filter(f => f.size > limitMb * 1e6)
    if (big.length) toast(`Too large (limit ${limitMb} MB): ${big.map(f => f.name).join(", ")}`, "warning")
    const ok = list.filter(f => f.size <= limitMb * 1e6)
    if (!ok.length) return
    const fd = new FormData()
    for (const f of ok) fd.append("files", f, f.name)
    const r = await api("data/upload", fd, {job: "upload HDF5 files"})
    for (const e of r.errors) toast(e.error, "error", 10000)
    for (const p of r.added) chosen.add(p)
    open.add("data")
    if (r.added.length) toast(`Added ${r.added.length} file(s) to the data folder`)
    await reload()
  }
  const matches = (f: H5File, q: string) => !q || [f.path, f.lot, f.test_plan, f.release, f.part, f.technology, f.maskset,
    ...Object.keys(f.meas ?? {}), ...Object.values(f.comments ?? {})].some(x => String(x ?? "").toLowerCase().includes(q))

  const render = () => {
    const q = search.value.trim().toLowerCase()
    list.innerHTML = ""
    const sets = new Map<string, H5File[]>()
    for (const f of files) if (!f.error) sets.set(setKey(f), [...(sets.get(setKey(f)) ?? []), f])
    for (const src of Object.keys(SOURCES)) {
      const mine = files.filter(f => f.path.startsWith(src + "/"))
      const shown = mine.filter(f => matches(f, q))
      const srcOpen = open.has(src) || !!q
      list.append(h("div", {class: "ds-src", "data-source": src},
        h("button", {class: "twisty", "aria-expanded": String(srcOpen), onclick: () => { open.has(src) ? open.delete(src) : open.add(src); render() }}, srcOpen ? "▾" : "▸"),
        h("b", {}, SOURCES[src]), h("span", {class: "muted"}, ` ${mine.length} file(s)`)))
      if (!srcOpen) continue
      if (!mine.length) {
        list.append(h("div", {class: "muted ds-empty"}, src === "data" ? "No file yet: put HDF5 files in the data folder (paillasse-data/hdf5) or use Upload HDF5 files…" : "No example files"))
        continue
      }
      const folders = new Map<string, H5File[]>()
      for (const f of shown) { const d = f.path.slice(0, f.path.lastIndexOf("/")); folders.set(d, [...(folders.get(d) ?? []), f]) }
      for (const [dir, fs] of [...folders].sort()) {
        const ok = fs.filter(f => !f.error)
        const all = ok.length > 0 && ok.every(f => chosen.has(f.path))
        list.append(h("label", {class: "ds-dir", "data-folder": dir},
          h("input", {type: "checkbox", checked: all, disabled: !ok.length, "aria-label": `all files in ${dir}`,
            onchange: () => { ok.forEach(f => all ? chosen.delete(f.path) : chosen.add(f.path)); render(); changed() }}),
          ` ${dir.slice(src.length + 1) || "(top)"}/`, h("span", {class: "muted"}, ` ${fs.length} file(s)`)))
        for (const f of fs.sort((a, b) => a.path.localeCompare(b.path))) {
          const name = f.path.slice(f.path.lastIndexOf("/") + 1)
          if (f.error) {
            list.append(h("div", {class: "ds-file err", "data-file": f.path, title: f.error}, h("input", {type: "checkbox", disabled: true}), ` ${name}`, h("span", {class: "ds-err"}, f.error)))
            continue
          }
          const set = sets.get(setKey(f)) ?? [f]
          const meas = Object.entries(f.meas ?? {}).map(([m, n]) => `${m} ×${n}`).join(", ")
          const parts = set.length > 1 ? h("button", {class: "ds-set", "data-action": "select-set", title: `This set (${f.lot} ${f.test_plan} ${f.release}) is spread over ${set.length} files: select them all`,
            onclick: (e: Event) => { e.preventDefault(); set.forEach(x => chosen.add(x.path)); render(); changed() }}, `part ${f.part || "?"} · 1 of ${set.length} files`) : h("span")
          list.append(h("label", {class: `ds-file ${chosen.has(f.path) ? "on" : ""}`, "data-file": f.path},
            h("input", {type: "checkbox", checked: chosen.has(f.path), onchange: () => { chosen.has(f.path) ? chosen.delete(f.path) : chosen.add(f.path); render(); changed() }}),
            h("span", {class: "ds-name"}, name),
            h("span", {class: "ds-tags"}, ...[f.lot, f.test_plan, f.release].filter(Boolean).map(t => h("span", {class: "tag"}, String(t))),
              h("span", {class: "muted"}, ` W${(f.wafers ?? []).join(",W")}`)),
            parts,
            h("span", {class: "ds-meas muted", title: meas}, meas),
            h("span", {class: "n"}, `${f.n_devices} · ${fmtSize(f.size)}`)))
        }
      }
    }
  }
  await reload()
  return {
    body,
    summary: () => {
      if (!chosen.size) return "Tick one or more files (a folder's box ticks all of its files)"
      const sel = files.filter(f => chosen.has(f.path))
      const n = sel.reduce((a, f) => a + (f.n_devices ?? 0), 0)
      const partial = new Set(sel.filter(f => (files.filter(g => !g.error && setKey(g) === setKey(f)).length) > sel.filter(g => setKey(g) === setKey(f)).length).map(f => `${f.lot} ${f.test_plan}`))
      return `${chosen.size} file(s), ${n} device measurements${partial.size ? ` · only part of: ${[...partial].join(", ")}` : ""}`
    },
    ready: () => chosen.size > 0,
    query: () => ({files: [...chosen].sort()}),
    onChange: f => { listeners.push(f) },
  }
}

// ------------------------------------------------------------------ By lot

async function lotsTab(): Promise<Tab> {
  const techs = await api("catalog/technologies")
  const sel: Sel = {tech: "", mask: "", wafers: new Set(), plans: new Map()}
  let masks: any[] = [], lots: any[] = [], plans: any[] = [], existing: any = null
  const cols = h("div", {class: "cols"})
  let listeners: (() => void)[] = []
  let text = "Pick a technology, a maskset, wafers, then test plans"
  const render = () => {
    cols.innerHTML = ""
    const c1 = h("div", {class: "col", "data-col": "technology"}, h("h3", {}, "Technology"))
    for (const t of techs) c1.append(h("div", {class: `item ${sel.tech === t.name ? "on" : ""}`, tabindex: 0, "data-item": t.name, onclick: () => pickTech(t.name),
      onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter") pickTech(t.name) }}, h("span", {}, t.name), h("span", {class: "n"}, `${t.n_masksets} masksets · ${t.n_lots} lots`)))
    const c2 = h("div", {class: "col", "data-col": "maskset"}, h("h3", {}, "Maskset"))
    for (const m of masks) c2.append(h("div", {class: `item ${sel.mask === m.name ? "on" : ""}`, tabindex: 0, "data-item": m.name, onclick: () => pickMask(m.name),
      onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter") pickMask(m.name) }}, h("span", {}, m.name), h("span", {class: "n"}, `${m.n_lots} lots · ${m.n_wafers} wafers`)))
    const c3 = h("div", {class: "col", "data-col": "wafers"}, h("h3", {}, "Wafers", lots.length ? h("button", {style: {padding: "0 6px", fontSize: "11px"}, onclick: () => {
      const all = lots.flatMap(l => l.wafers.map((w: any) => `${l.lot}/${w.wafer}`))
      if (all.every(k => sel.wafers.has(k))) sel.wafers.clear(); else all.forEach(k => sel.wafers.add(k))
      refreshPlans()
    }}, "all") : ""))
    for (const l of lots) {
      const keys = l.wafers.map((w: any) => `${l.lot}/${w.wafer}`)
      const on = keys.every((k: string) => sel.wafers.has(k))
      c3.append(h("div", {class: "lotrow"}, h("label", {}, h("input", {type: "checkbox", checked: on, "data-lot": l.lot, onchange: () => {
        keys.forEach((k: string) => on ? sel.wafers.delete(k) : sel.wafers.add(k)); refreshPlans()
      }}), ` ${l.lot}`), h("span", {class: "n muted"}, `${l.wafers.length} wafers`)))
      for (const w of l.wafers) {
        const k = `${l.lot}/${w.wafer}`
        c3.append(h("label", {class: "item", style: {paddingLeft: "22px"}}, h("span", {}, h("input", {type: "checkbox", checked: sel.wafers.has(k), "data-wafer": k, onchange: () => {
          sel.wafers.has(k) ? sel.wafers.delete(k) : sel.wafers.add(k); refreshPlans()
        }}), ` W${w.wafer} `, h("span", {class: "muted"}, w.comment)), h("span", {class: "n"}, `${w.n_devices}`)))
      }
    }
    const c4 = h("div", {class: "col", "data-col": "testplans"}, h("h3", {}, "Test plans and releases"))
    if (existing && (existing.workspaces || existing.results)) c4.append(h("div", {class: "muted", style: {padding: "4px 8px"}}, `Already analysed: ${existing.workspaces} workspace(s), ${existing.results} published result(s) for these lots — File › Find analyses`))
    for (const p of plans) {
      const cur = sel.plans.get(p.name)
      const total = p.releases.reduce((a: number, r: any) => a + r.n_devices, 0)
      c4.append(h("div", {class: "lotrow"}, h("label", {}, h("input", {type: "checkbox", checked: !!cur, "data-plan": p.name, onchange: () => {
        if (cur) sel.plans.delete(p.name); else sel.plans.set(p.name, p.releases.length > 1 ? "latest" : new Set(p.releases.map((r: any) => r.release)))
        render()
      }}), ` ${p.name}`), h("span", {class: "n muted"}, `${total} devices`)))
      if (p.releases.length > 1) {
        c4.append(h("label", {class: "item", style: {paddingLeft: "22px"}}, h("span", {}, h("input", {type: "radio", name: `rel-${p.name}`, checked: cur === "latest", "data-release": `${p.name}/latest`,
          onchange: () => { sel.plans.set(p.name, "latest"); render() }}), " latest per wafer"), h("span", {class: "n"}, "")))
      }
      for (const r of p.releases) {
        const on = cur instanceof Set && cur.has(r.release)
        c4.append(h("label", {class: "item", style: {paddingLeft: "22px"}}, h("span", {}, h("input", {type: "checkbox", checked: on, "data-release": `${p.name}/${r.release}`, onchange: () => {
          const s = cur instanceof Set ? new Set(cur) : new Set<string>()
          on ? s.delete(r.release) : s.add(r.release)
          if (s.size) sel.plans.set(p.name, s); else sel.plans.delete(p.name)
          render()
        }}), ` ${r.release} `, h("span", {class: "muted"}, r.wafers.map((w: any) => `${w.lot}/W${w.wafer}`).join(" "))),
          h("span", {class: "n", title: Object.entries(r.meas).map(([k, v]) => `${k}: ${v}`).join("\n")}, `${r.n_devices}`)))
      }
    }
    cols.append(c1, c2, c3, c4)
    const nDev = [...sel.plans.entries()].reduce((a, [name, rels]) => {
      const p = plans.find(x => x.name === name)
      if (!p) return a
      if (rels === "latest") return a + Math.max(...p.releases.map((r: any) => r.n_devices))
      return a + p.releases.filter((r: any) => rels.has(r.release)).reduce((b: number, r: any) => b + r.n_devices, 0)
    }, 0)
    text = sel.plans.size ? `${sel.wafers.size} wafers, ${sel.plans.size} test plan(s), about ${nDev} device measurements` : "Pick wafers, then test plans"
    listeners.forEach(f => f())
  }
  const pickTech = async (t: string) => { sel.tech = t; sel.mask = ""; sel.wafers.clear(); sel.plans.clear(); lots = []; plans = []; masks = await api(`catalog/masksets?technology=${encodeURIComponent(t)}`); render() }
  const pickMask = async (m: string) => {
    sel.mask = m; sel.wafers.clear(); sel.plans.clear(); plans = []
    const r = await api(`catalog/wafers?technology=${encodeURIComponent(sel.tech)}&maskset=${encodeURIComponent(m)}`)
    lots = r.lots
    render()
  }
  const refreshPlans = async () => {
    const wafers = [...sel.wafers].map(k => { const [lot, wafer] = k.split("/"); return {lot, wafer} })
    if (!wafers.length) { plans = []; existing = null; render(); return }
    const r = await api("catalog/testplans", {technology: sel.tech, maskset: sel.mask, wafers})
    plans = r.test_plans; existing = r.existing
    for (const k of [...sel.plans.keys()]) if (!plans.some(p => p.name === k)) sel.plans.delete(k)
    render()
  }
  render()
  return {
    body: cols,
    summary: () => text,
    ready: () => sel.plans.size > 0 && sel.wafers.size > 0,
    query: () => ({technology: sel.tech, maskset: sel.mask, wafers: [...sel.wafers].map(k => { const [lot, wafer] = k.split("/"); return {lot, wafer} }),
      test_plans: [...sel.plans.entries()].map(([name, rels]) => ({name, releases: rels === "latest" ? "latest" : [...rels]}))}),
    onChange: f => { listeners.push(f) },
  }
}

/** A short name for what a load holds. */
export function loadLabel(query: any): string {
  if (query.files) {
    const names = query.files.map((p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.h5$/, ""))
    return names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more files`
  }
  const lots = [...new Set(query.wafers.map((w: any) => w.lot))]
  return `${query.maskset} ${lots.join(",")} · ${query.test_plans.map((p: any) => `${p.name}${p.releases === "latest" ? " (latest)" : " " + p.releases.join("+")}`).join(", ")}`
}

export async function loadQuery(query: any) {
  const id = newId("D")
  const r = await api(`ws/${data.session}/load`, {...query, load_id: id}, {job: "load data"})
  addMetas(r.curves, r.flags)
  const label = loadLabel(query)
  store.dispatch("data.add_load", {load: {id, label, query, n: r.curves.length}})
  const nf = Object.keys(r.flags).length
  toast(`Loaded ${r.curves.length} curves${nf ? `; cleaning rules flagged ${nf} (see facet "cleaning")` : ""}`)
  ensureArrays(r.curves.map((c: any) => c.id))
}
