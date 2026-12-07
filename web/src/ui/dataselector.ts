// Data selector (REQ-DATA-001..006): technology → maskset → wafers (by lot) → test plans and
// releases. Each level filters the next; counts are shown before anything loads.

import {api} from "../api.ts"
import {addMetas, data, ensureArrays} from "../data.ts"
import {store, newId} from "../store.ts"
import {dialog, h, toast} from "./dom.ts"

interface Sel { tech: string; mask: string; wafers: Set<string>; plans: Map<string, Set<string> | "latest"> }

export async function openDataSelector() {
  if (!data.session) return toast("Open a workspace first (File › Workspaces)", "warning")
  if (store.readonly) return toast("This workspace is open read-only", "warning")
  const techs = await api("catalog/technologies")
  const sel: Sel = {tech: "", mask: "", wafers: new Set(), plans: new Map()}
  let masks: any[] = [], lots: any[] = [], plans: any[] = [], existing: any = null
  const cols = h("div", {class: "cols"})
  const summary = h("span", {class: "muted"})
  const loadBtn = h("button", {class: "primary", disabled: true, "data-action": "load"}, "Load") as HTMLButtonElement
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
    summary.textContent = sel.plans.size ? `${sel.wafers.size} wafers, ${sel.plans.size} test plan(s), about ${nDev} device measurements` : "Pick wafers, then test plans"
    loadBtn.disabled = !sel.plans.size || !sel.wafers.size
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
  const go = await dialog<boolean>("Load data", close => {
    loadBtn.onclick = () => close(true)
    return {body: cols, foot: [summary, h("button", {onclick: () => close(false)}, "Cancel"), loadBtn]}
  })
  if (!go) return
  const query = {technology: sel.tech, maskset: sel.mask, wafers: [...sel.wafers].map(k => { const [lot, wafer] = k.split("/"); return {lot, wafer} }),
    test_plans: [...sel.plans.entries()].map(([name, rels]) => ({name, releases: rels === "latest" ? "latest" : [...rels]}))}
  await loadQuery(query)
}

export async function loadQuery(query: any) {
  const id = newId("D")
  const r = await api(`ws/${data.session}/load`, {...query, load_id: id}, {job: "load data"})
  addMetas(r.curves, r.flags)
  const lots = [...new Set(query.wafers.map((w: any) => w.lot))]
  const label = `${query.maskset} ${lots.join(",")} · ${query.test_plans.map((p: any) => `${p.name}${p.releases === "latest" ? " (latest)" : " " + p.releases.join("+")}`).join(", ")}`
  store.dispatch("data.add_load", {load: {id, label, query, n: r.curves.length}})
  const nf = Object.keys(r.flags).length
  toast(`Loaded ${r.curves.length} curves${nf ? `; cleaning rules flagged ${nf} (see facet "cleaning")` : ""}`)
  ensureArrays(r.curves.map((c: any) => c.id))
}
