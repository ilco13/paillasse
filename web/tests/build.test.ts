// The XY graph build: typed arrays, the lazy pick table, and the axis cache's invalidation.
import {test} from "node:test"
import assert from "node:assert/strict"
import {data, bump} from "../src/data.ts"
import {store} from "../src/store.ts"
import {build, graphTables} from "../src/graphs/build.ts"

function setup() {
  const doc: any = structuredClone(store.doc)
  doc.loads = [{id: "L1"}]; doc.excludedPoints = {}
  store.doc = Object.freeze(doc)
  for (const c of [0, 1]) {
    const id = `c${c}`
    data.metas.set(id, {id, load_id: "L1", attrs: {lot: "K1", meas: "Id(Vg)"}, units: {}, x: "Vg", y: "Id", names: ["Vg", "Id"], n: 5})
    data.arrays.set(id, {Vg: new Float64Array([0, 1, 2, 3, 4]), Id: new Float64Array([1, 2, 3, 4, 5].map(v => v * (c + 1)))})
  }
  bump("test")
}
const win: any = {id: "G", kind: "graph", type: "xy", title: "", layers: [{id: "l", selection: "", label: "", visible: true}],
  x: "Vg", y: "Id*2", y2: "", filter: "", secondary: "", groupBy: "", colourBy: "", lineBy: "", markerBy: "", panelsBy: "",
  xlog: false, ylog: false, y2log: false, excludedStyle: "grey", prob: "normal", stat: "median", legend: "top_right", marks: []}

test("points map back to their curve and index; the cache follows excluded points", () => {
  setup()
  const b = build(win, false, store.doc, {full: true})
  const pk = b.pick.get("0|pts")!
  assert.equal(pk.length, 10)
  assert.deepEqual(pk.at(7), {curve: "c1", point: 2})
  const pts = b.scenes[0].scene.glyphs.find(g => g.id === "pts")!
  assert.equal(pts.data.y[7], 12)
  // exclude point 1 of c0: the cached axes must not be reused
  const doc: any = structuredClone(store.doc)
  doc.excludedPoints = {c0: [1]}
  store.doc = Object.freeze(doc)
  const b2 = build(win, false, store.doc, {full: true})
  const pk2 = b2.pick.get("0|pts")!
  assert.equal(pk2.length, 9)
  assert.deepEqual(pk2.at(1), {curve: "c0", point: 2})
  // new data (bump): re-evaluated
  data.arrays.get("c1")!.Id[0] = 100; bump("arrays")
  const b3 = build(win, false, store.doc, {full: true})
  assert.equal(b3.scenes[0].scene.glyphs.find(g => g.id === "pts")!.data.y[4], 200)
})

test("decimated points stand for the points merged into them", () => {
  setup()
  for (const c of [0, 1]) {  // 400 points on a 50 px wide plot: many share a pixel
    const x = Float64Array.from({length: 400}, (_, i) => i / 100)
    data.arrays.set(`c${c}`, {Vg: x, Id: x.map(v => (c + 1) * v)})
    data.metas.get(`c${c}`)!.n = 400
  }
  bump("arrays")
  const b = build(win, false, store.doc, {px: [{w: 120, h: 110}]})
  const pk = b.pick.get("0|pts")!
  assert.ok(pk.length < 800 && b.drawn?.total === 800, `${pk.length} ${JSON.stringify(b.drawn)}`)
  const all = new Set<string>()
  for (let i = 0; i < pk.length; i++) { const p = pk.at(i)!; for (const q of [p, ...(p.more ?? [])]) all.add(`${q.curve}:${q.point}`) }
  assert.equal(all.size, 800)
})

test("graph data for Excel: points as drawn, a wide table on a shared x, the selection, values per unit", () => {
  setup()
  const t = graphTables(win, store.doc)
  assert.deepEqual(t.map(x => x.name), ["Points", "Wide", "Curves"])
  const pts = t[0]
  assert.equal(pts.rows.length, 10)
  const yi = pts.columns.indexOf("Id*2")
  assert.ok(yi > 0, pts.columns.join(","))
  assert.equal(pts.rows[7][yi], 12) // c1, point 2: 3 x 2 x 2
  assert.deepEqual(t[1].rows[2], [2, 6, 12])
  // selected points of one curve only
  const sel = graphTables(win, store.doc, new Set(["c1"]), new Map([["c1", new Set([0, 4])]]))
  assert.deepEqual(sel[0].rows.map(r => r[pts.columns.indexOf("point")]), [0, 4])
  assert.equal(sel.length, 2, "one curve: no wide table")
  // box plot: one value per curve and statistics per group
  const box = graphTables({...win, type: "box", y: "max(Id)", groupBy: "lot"}, store.doc)
  assert.deepEqual(box.map(x => x.name), ["Values", "Statistics"])
  assert.deepEqual(box[0].rows.map(r => r[box[0].columns.indexOf("max(Id)")] as number).sort((a, b) => a - b), [5, 10])
  assert.equal(box[1].rows[0][1], 2)
  // distribution: rank, plotting position and scale value
  const cdf = graphTables({...win, type: "cdf", y: "max(Id)"}, store.doc)
  const F = cdf[0].columns.indexOf("F (Bernard)")
  assert.ok(Math.abs((cdf[0].rows[0][F] as number) - 0.7 / 2.4) < 1e-12)
})
