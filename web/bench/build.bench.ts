// Benchmark of the XY graph build: N curves of P points, with gm on Y2 (an expression).
// Run: node bench/build.bench.ts [curves] [points]
import {data} from "../src/data.ts"
import {store} from "../src/store.ts"
import {build} from "../src/graphs/build.ts"

const N = Number(process.argv[2] ?? 2000), P = Number(process.argv[3] ?? 1401)
const doc: any = structuredClone(store.doc)
doc.loads = [{id: "L1"}]
store.doc = doc
for (let c = 0; c < N; c++) {
  const id = `c${c}`
  data.metas.set(id, {id, load_id: "L1", attrs: {lot: `K${c % 5}`, wafer: c % 3, die: `d${c}`, device: "N", meas: "Id(Vg)", Vd: 0.1},
    units: {Vg: "V", Id: "A"}, x: "Vg", y: "Id", names: ["Vg", "Id"], n: P})
  const vg = new Float64Array(P), id_ = new Float64Array(P)
  const vt = 0.3 + 0.05 * Math.sin(c)
  for (let i = 0; i < P; i++) { vg[i] = -0.2 + 1.4 * i / (P - 1); id_[i] = 1e-12 + 1e-5 * Math.log1p(Math.exp((vg[i] - vt) / 0.035)) ** 2 }
  data.arrays.set(id, {Vg: vg, Id: id_})
}
const w: any = {id: "G1", kind: "graph", type: "xy", title: "g", layers: [{id: "l", selection: "", label: "all", visible: true}],
  x: "Vg", y: "abs(Id)", y2: "gm", filter: "", secondary: "", groupBy: "", colourBy: "lot", lineBy: "", markerBy: "", panelsBy: "",
  xlog: false, ylog: true, y2log: false, excludedStyle: "grey", prob: "normal", stat: "median", legend: "top_right", marks: []}
const time = (label: string, f: () => any) => {
  const t = performance.now(); const r = f(); const dt = performance.now() - t
  console.log(`${label}: ${dt.toFixed(0)} ms`); return r
}
const mem = () => (process.memoryUsage().heapUsed / 1e6).toFixed(0) + " MB"
console.log(`${N} curves × ${P} points = ${(N * P / 1e6).toFixed(2)} M points; heap ${mem()}`)
const b = time("first build", () => build(w, false, store.doc, {px: [{w: 1000, h: 800}]}))
console.log(`  drawn ${b.drawn?.shown ?? "all"} of ${b.drawn?.total ?? ""}; heap ${mem()}`)
time("rebuild, same data (zoom, selection)", () => build(w, false, store.doc, {px: [{w: 1000, h: 800}]}))
time("rebuild, full (picture)", () => build(w, false, store.doc, {px: [{w: 1000, h: 800}], full: true}))
