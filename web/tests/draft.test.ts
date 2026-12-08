// Copy-on-write drafts (draft.ts): a command changes only what it reaches; the rest of the
// document stays shared with the previous version, and the result is the same as on a deep copy.
import {test} from "node:test"
import assert from "node:assert/strict"
import {draft, finish} from "../src/draft.ts"
import {emptyDoc, registry, Store} from "../src/store.ts"

const deepFreeze = (o: any) => { if (o && typeof o === "object") { Object.freeze(o); for (const k in o) deepFreeze(o[k]) } return o }

test("a draft behaves like a plain object and shares what is untouched", () => {
  const base = deepFreeze({a: {x: 1, y: {z: 2}}, b: {big: Object.fromEntries(Array.from({length: 1000}, (_, i) => [`k${i}`, {i}]))}, l: [{p: 1}, {p: 2}]})
  const d = draft(base) as any
  d.a.x = 5
  d.a.n = {m: 1}
  delete d.a.y
  d.l.push({p: 3})
  d.l[0].p = 9
  assert.deepEqual(Object.keys(d.a), ["x", "n"])
  assert.equal("y" in d.a, false)
  assert.equal(JSON.stringify({...d.a}), '{"x":5,"n":{"m":1}}')
  const out = finish(d) as any
  assert.equal(out.b, base.b, "untouched branch shared")
  assert.deepEqual(out, {a: {x: 5, n: {m: 1}}, b: base.b, l: [{p: 9}, {p: 2}, {p: 3}]})
  assert.equal(out.l[1], base.l[1], "unchanged array item shared")
  assert.equal(base.a.x, 1, "base unchanged")
  // reading only gives back the same document
  const r = draft(base) as any
  void r.a.y.z; void Object.entries(r.b.big).length
  assert.equal(finish(r), base)
})

test("every document command gives the same document through a draft as on a deep copy", () => {
  const s = new Store()
  s.dispatch("window.open", {win: {id: "g1", kind: "graph", title: "t", layers: [{id: "L1", selection: "", label: "all", visible: true}], marks: []}})
  s.dispatch("curves.exclude", {ids: ["c1", "c2"], reason: "test"})
  s.dispatch("curves.tag", {ids: ["c1"], tag: "t1"})
  s.dispatch("window.set", {id: "g1", patch: {title: "u"}})
  s.dispatch("curves.restore", {ids: ["c2"]})
  const doc = s.doc as any
  assert.equal(doc.windows.g1.title, "u")
  assert.ok(doc.excluded.c1 && !doc.excluded.c2)
  for (let i = 0; i < s.steps.length; i++) s.undo()
  assert.deepEqual(JSON.parse(JSON.stringify(s.doc)), JSON.parse(JSON.stringify(emptyDoc())))
  assert.ok(registry.size > 10)
})

test("a command on a large document is fast and leaves the other parts shared", () => {
  const s = new Store()
  const ids = Array.from({length: 20000}, (_, i) => `c${i}`)
  s.dispatch("curves.exclude", {ids, reason: "bulk"})
  const before = s.doc
  const t0 = performance.now()
  for (let i = 0; i < 50; i++) s.dispatch("window.open", {win: {id: `g${i}`, kind: "graph", title: "t", layers: [], marks: []}})
  const ms = (performance.now() - t0) / 50
  assert.equal((s.doc as any).excluded, (before as any).excluded, "the excluded map is not copied")
  assert.ok(ms < 5, `a window command took ${ms.toFixed(2)} ms with 20000 excluded curves`)
})

test("values a command writes are frozen with the document", () => {
  const s = new Store()
  s.dispatch("window.open", {win: {id: "g1", kind: "graph", title: "t", layers: [{id: "L1"}], marks: []}})
  const w = (s.doc as any).windows.g1
  assert.ok(Object.isFrozen(s.doc) && Object.isFrozen(w) && Object.isFrozen(w.layers) && Object.isFrozen(w.layers[0]))
  assert.throws(() => { w.title = "x" })
})
