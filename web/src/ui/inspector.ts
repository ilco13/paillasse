// Inspector: cursor coordinates when nothing is selected; one item: all its metadata, extracted
// values and flags; two: side by side with the differences; several: shared fields, differing
// fields and statistics.

import {attr, curveLabel, data, fmt, manualAttrs, selection} from "../data.ts"
import {quantiles} from "../graphs/build.ts"
import {store} from "../store.ts"
import {app} from "./app.ts"
import {h} from "./dom.ts"

const HIDE = new Set(["secondary"])

function fieldsOf(id: string): Record<string, any> {
  const m = data.metas.get(id)
  if (!m) return {}
  const out: Record<string, any> = {}
  const man = manualAttrs(id)
  for (const [k, v] of Object.entries(m.attrs)) if (!HIDE.has(k)) out[k] = v
  for (const [k, v] of Object.entries(man)) out[k] = m.attrs[k] !== undefined && m.attrs[k] !== v ? `${v} (manual; source: ${m.attrs[k]})` : v
  for (const [k, v] of Object.entries(data.extracted.get(id) ?? {})) out[`⟨${k}⟩`] = v
  out.points = m.n
  out.cleaning = attr(id, "cleaning")
  if (store.doc.excluded[id]) out.excluded = `${store.doc.excluded[id].mode} by ${store.doc.excluded[id].by}${store.doc.excluded[id].reason ? ": " + store.doc.excluded[id].reason : ""}`
  if (store.doc.excludedPoints[id]) out["excluded points"] = store.doc.excludedPoints[id].join(", ")
  return out
}

export function inspectorView() {
  const element = h("div", {class: "pane", "data-panel": "inspector", style: {padding: "6px 8px"}})
  const update = () => {
    element.innerHTML = ""
    const ids = [...selection.curves]
    if (!ids.length) {
      const c = app.cursor
      element.append(h("div", {class: "section"}, "Cursor"), h("div", {class: "kv"},
        h("span", {class: "k"}, "x"), h("span", {class: "v"}, fmt(c.x)),
        h("span", {class: "k"}, "y"), h("span", {class: "v"}, fmt(c.y)),
        h("span", {class: "k"}, "y2"), h("span", {class: "v"}, fmt(c.y2))),
        h("p", {class: "muted"}, "Click, lasso or box-select curves or points to inspect them."))
      return
    }
    if (ids.length === 1) {
      const f = fieldsOf(ids[0])
      element.append(h("div", {class: "section"}, curveLabel(ids[0])))
      const kv = h("div", {class: "kv"})
      for (const [k, v] of Object.entries(f)) kv.append(h("span", {class: "k"}, k), h("span", {class: "v"}, fmt(v, 6)))
      const flags = data.flags.get(ids[0]) ?? []
      element.append(kv)
      if (flags.length) element.append(h("div", {class: "warn-text"}, "Flags: " + flags.map(x => `${x.rule} (${fmt(x.value, 3)})`).join(", ")))
      const pts = selection.points.get(ids[0])
      if (pts?.size) element.append(h("div", {class: "muted"}, `${pts.size} points selected: ${[...pts].slice(0, 20).join(", ")}`))
      return
    }
    const fs = ids.slice(0, 500).map(fieldsOf)
    const keys = [...new Set(fs.flatMap(f => Object.keys(f)))]
    const shared: [string, any][] = [], differ: string[] = []
    for (const k of keys) {
      const vals = new Set(fs.map(f => String(f[k])))
      if (vals.size === 1) shared.push([k, fs[0][k]]); else differ.push(k)
    }
    if (ids.length === 2) {
      element.append(h("div", {class: "section"}, "Two items, side by side"))
      const t = h("table", {class: "grid"}, h("tr", {}, h("th", {}, ""), h("th", {}, curveLabel(ids[0])), h("th", {}, curveLabel(ids[1]))))
      for (const k of keys) t.append(h("tr", {class: differ.includes(k) ? "diff" : ""}, h("td", {}, k), h("td", {}, fmt(fs[0][k], 6)), h("td", {}, fmt(fs[1][k], 6))))
      element.append(t)
      // Δy at the cursor
      const c = app.cursor
      if (c.x !== null) {
        const yAt = (id: string) => { const m = data.metas.get(id)!, a = data.arrays.get(id); if (!a) return NaN; const x = a[m.x], y = a[m.y]; let best = 0; for (let i = 1; i < x.length; i++) if (Math.abs(x[i] - c.x!) < Math.abs(x[best] - c.x!)) best = i; return y[best] }
        element.append(h("div", {class: "muted"}, `Δy at x = ${fmt(c.x)}: ${fmt(yAt(ids[1]) - yAt(ids[0]))}`))
      }
      return
    }
    element.append(h("div", {class: "section"}, `${ids.length} items`))
    element.append(h("div", {class: "muted"}, "Shared"))
    const kv = h("div", {class: "kv"})
    for (const [k, v] of shared) kv.append(h("span", {class: "k"}, k), h("span", {class: "v"}, fmt(v, 6)))
    element.append(kv, h("div", {class: "muted", style: {marginTop: "6px"}}, "Differ"))
    const t = h("table", {class: "grid"}, h("tr", {}, ...["field", "values", "N", "mean", "median", "σ", "min", "max"].map(c => h("th", {}, c))))
    for (const k of differ) {
      const nums = fs.map(f => f[k]).filter(v => typeof v === "number") as number[]
      const distinct = new Set(fs.map(f => String(f[k]))).size
      if (nums.length >= 2) { const q = quantiles(nums); t.append(h("tr", {}, h("td", {}, k), h("td", {}, String(distinct)), ...[q.N, q.mean, q.median, q.sigma, q.min, q.max].map(v => h("td", {class: "num"}, fmt(v))))) }
      else t.append(h("tr", {}, h("td", {}, k), h("td", {}, String(distinct)), h("td", {colspan: 6}, [...new Set(fs.map(f => String(f[k])))].slice(0, 6).join(", "))))
    }
    element.append(t)
  }
  return {element, update}
}
