// Undo and redo. Every document command must undo and redo exactly; a new command without an
// example below fails the first test, so nothing that changes the document escapes the history.
import {test} from "node:test"
import assert from "node:assert/strict"
import {readFileSync, readdirSync, statSync} from "node:fs"
import {apply, diff, isStep, type Step} from "../src/history.ts"
import {emptyDoc, registry, Store, type Doc, type HistoryDelta} from "../src/store.ts"

const plain = (x: unknown) => JSON.parse(JSON.stringify(x))
const same = (a: unknown, b: unknown, msg?: string) => assert.deepEqual(plain(a), plain(b), msg)

/** A document with something of every kind, so each command has something to change. */
function base(): Doc {
  const d = emptyDoc()
  d.loads = [{id: "L1", label: "PARAM_MOS", query: {plan: "PARAM_MOS"}, n: 3}]
  d.excluded = {c1: {reason: "noisy", by: "alice", at: "t", mode: "manual"}}
  d.excludedPoints = {c2: [1, 4]}
  d.pointExclusions = {c2: {reason: "spike", by: "alice", at: "t", mode: "manual"}}
  d.tags = {c3: ["odd"]}
  d.selections = {hvt: "split == 'HVT'"}
  d.windows = {
    g1: {id: "g1", kind: "graph", title: "Id-Vg", x: "Vg", y: "Id", layers: [{id: "l1", selection: "", label: "all", visible: true}]} as any,
    t1: {id: "t1", kind: "tddb", title: "TDDB", overrides: {c9: {t: 10, failed: true}}} as any,
    e1: {id: "e1", kind: "em", title: "EM", overrides: {}} as any,
  }
  d.order = ["g1", "t1", "e1"]
  d.db = {columns: [{name: "comment", type: "text", level: "wafer"}], values: {wafer: {"LOT1/W01": {comment: "edge"}}}, rules: []}
  return d
}

/** One example per document command: arguments that change the base document. */
const EXAMPLES: Record<string, any> = {
  "data.add_load": {load: {id: "L2", label: "TDDB_CVS", query: {plan: "TDDB_CVS"}, n: 9}},
  "data.remove_load": {id: "L1"},
  "curves.exclude": {ids: ["c4", "c5"], points: {c2: [7]}, reason: "outlier", mode: "lasso"},
  "curves.restore": {ids: ["c1"], points: {c2: [1]}},
  "curves.delete": {ids: ["c6"], reason: "broken", mode: "manual"},
  "curves.keep_only": {keep: ["c1"], among: ["c1", "c7", "c8"], mode: "manual"},
  "curves.hide": {ids: ["c3"], hide: true},
  "curves.tag": {ids: ["c3", "c4"], tag: "check"},
  "curves.untag": {ids: ["c3"], tag: "odd"},
  "window.open": {win: {id: "g2", kind: "graph", title: "Second", x: "Vd", y: "Id", layers: []}},
  "window.close": {id: "t1"},
  "window.set": {id: "g1", patch: {title: "Renamed", ylog: true}},
  "selection.save": {name: "lvt", filter: "split == 'LVT'"},
  "selection.remove": {name: "hvt"},
  "expr.save": {name: "gm2", expr: "d(gm)/d(Vg)"},
  "report.set": {title: "Q3 qualification", conclusion: "pass"},
  "tddb.override": {win: "t1", id: "c9", value: null},
  "analysis.override": {win: "e1", id: "c10", value: {t: 3, failed: false}},
  "db.add_column": {name: "owner", type: "text", level: "lot"},
  "db.remove_column": {name: "comment", level: "wafer"},
  "db.set": {level: "wafer", values: {"LOT1/W01": {comment: ""}, "LOT1/W02": {comment: "centre", group: "A"}}, columns: [{name: "group", type: "category", level: "wafer"}]},
  "workflow.record_run": {run: {id: "r1", workflow: "mos", version: "v1", by: "alice", at: "t", params: {}, bindings: {}, adaptations: [], steps: [], data_hash: "h", app_version: "1"}},
}

const docCommands = () => [...registry.values()].filter(c => c.apply).map(c => c.name).sort()

function storeWith(doc: Doc) { const s = new Store(); s.user = "alice"; s.restore({doc}); return s }

test("every document command has an example here and is undoable", () => {
  const missing = docCommands().filter(n => !(n in EXAMPLES))
  assert.deepEqual(missing, [], `add an example to EXAMPLES in web/tests/undo.test.ts for: ${missing.join(", ")}`)
  for (const n of docCommands()) assert.ok(registry.get(n)!.undoable, `${n} must be undoable`)
  assert.deepEqual(Object.keys(EXAMPLES).filter(n => !registry.get(n)?.apply), [], "examples for commands that no longer exist")
})

test("document commands are defined in store.ts only, and nothing else changes the document", () => {
  const root = new URL("../src/", import.meta.url)
  const files: URL[] = []
  const walk = (dir: URL) => {
    for (const f of readdirSync(dir)) {
      const u = new URL(f, dir)
      if (statSync(u).isDirectory()) walk(new URL(f + "/", dir))
      else if (f.endsWith(".ts")) files.push(u)
    }
  }
  walk(root)
  for (const f of files) {
    const src = readFileSync(f, "utf8")
    const rel = f.href.slice(root.href.length)
    if (rel !== "store.ts") {
      // a document command's apply takes the draft and the arguments: (d, a) => ...
      const cmd = src.match(/apply\s*:\s*\(\s*\w+\s*(:\s*\w+)?\s*,/)
      assert.equal(cmd, null, `${rel}: define document commands in store.ts (${cmd?.[0]})`)
      // direct changes to the document (they would bypass the history)
      const bad = src.match(/store\.doc(\.\w+|\[[^\]]+\])*\s*(=(?!=)|\+=|-=)|delete store\.doc|store\.doc(\.\w+|\[[^\]]+\])*\.(push|splice|pop|shift|unshift|sort|reverse|fill)\(|Object\.assign\(store\.doc/)
      assert.equal(bad, null, `${rel}: changes store.doc directly (${bad?.[0]}): use a document command`)
    }
  }
})

for (const name of Object.keys(EXAMPLES)) {
  test(`undo and redo: ${name}`, () => {
    const s = storeWith(base())
    const before = plain(s.doc)
    s.dispatch(name, EXAMPLES[name])
    const after = plain(s.doc)
    assert.notDeepEqual(after, before, `the example for ${name} must change the document`)
    assert.equal(s.pos, 1)
    s.undo(); same(s.doc, before, "undo restores the document")
    s.redo(); same(s.doc, after, "redo gives the same document again")
    // the same after saving and reopening the workspace (the history goes through JSON)
    const r = new Store(); r.restore(plain({doc: s.doc, history: s.steps, history_pos: s.pos}))
    r.undo(); same(r.doc, before, "undo after reopening")
    r.redo(); same(r.doc, after, "redo after reopening")
  })
}

test("the document cannot be changed outside a command", () => {
  const s = storeWith(base())
  assert.throws(() => { (s.doc.excluded as any).c99 = {} })
  assert.throws(() => { s.doc.loads.push({} as any) })
  s.dispatch("curves.tag", EXAMPLES["curves.tag"])
  assert.throws(() => { s.doc.tags.c3.push("x") })
  s.undo()
  assert.throws(() => { (s.doc.windows as any).g1.title = "x" })
})

// ---------------------------------------------------------------- random sessions

function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 } }

test("random sessions: undo and redo match whole-document snapshots, before and after reopening", () => {
  const names = Object.keys(EXAMPLES)
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed)
    const s = storeWith(base())
    // reference: the old way, a whole copy of the document per step
    let snaps = [plain(s.doc)], at = 0
    for (let i = 0; i < 60; i++) {
      const x = r()
      if (x < 0.25 && at > 0) { s.undo(); at-- }
      else if (x < 0.4 && at < snaps.length - 1) { s.redo(); at++ }
      else {
        const n = names[Math.floor(r() * names.length)]
        const args = plain(EXAMPLES[n])
        if (args.ids) args.ids = args.ids.map((id: string) => r() < 0.5 ? id : id + Math.floor(r() * 5))
        if (args.win?.id) args.win.id += Math.floor(r() * 4)
        if (n === "report.set") args.title = "T" + Math.floor(r() * 9)
        const prev = plain(s.doc)
        s.dispatch(n, args)
        if (JSON.stringify(plain(s.doc)) !== JSON.stringify(prev)) { snaps = snaps.slice(0, at + 1); snaps.push(plain(s.doc)); at++ }
      }
      same(s.doc, snaps[at], `seed ${seed}, operation ${i}`)
      assert.equal(s.pos, at); assert.equal(s.steps.length, snaps.length - 1)
    }
    const re = new Store(); re.restore(plain({doc: s.doc, history: s.steps, history_pos: s.pos}))
    while (re.canUndo) { re.undo(); at-- ; same(re.doc, snaps[at], `seed ${seed}: undo after reopening`) }
    while (re.canRedo) { re.redo(); at++; same(re.doc, snaps[at], `seed ${seed}: redo after reopening`) }
  }
})

test("no limit on the number of steps", () => {
  const s = storeWith(emptyDoc())
  for (let i = 0; i < 1000; i++) s.dispatch("report.set", {title: "t" + i})
  assert.equal(s.pos, 1000)
  while (s.canUndo) s.undo()
  assert.equal(s.doc.report.title, "")
  while (s.canRedo) s.redo()
  assert.equal(s.doc.report.title, "t999")
})

// ---------------------------------------------------------------- saving the history

/** The server side of history saving (server/paillasse/workspace/store.py::_store_history). */
class FakeWorkspace {
  rows: Step[] = []; pos = 0
  store(h: HistoryDelta): boolean {
    if (h.from > this.rows.length) return false
    this.rows = [...this.rows.slice(0, h.from), ...plain(h.steps)]
    this.pos = h.pos
    return true
  }
}

test("the history is saved a step at a time and reopens identical, also when syncs are lost", () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = rng(seed)
    const s = storeWith(base()), ws = new FakeWorkspace()
    let largest = 0, resend = false
    for (let i = 0; i < 80; i++) {
      const x = r()
      if (x < 0.2) s.undo()
      else if (x < 0.3) s.redo()
      else s.dispatch("report.set", {title: "T" + i})
      if (r() < 0.5) {
        const d = s.history()
        if (!d) continue
        if (!resend) largest = Math.max(largest, d.steps.length)
        resend = false
        const fate = r()
        if (fate < 0.1) { s.historyUnsaved(); resend = true } // connection lost: the sync never arrived
        else s.historySaved(d, ws.store(d))
      }
    }
    let d: HistoryDelta | null
    while ((d = s.history())) s.historySaved(d, ws.store(d))
    same(ws.rows, s.steps, `seed ${seed}: the workspace holds the same history`)
    assert.equal(ws.pos, s.pos)
    assert.ok(largest <= 6, `seed ${seed}: syncs send what changed, not the whole history (${largest} steps)`)
  }
})

test("a history saved with a gap is refused and sent again whole", () => {
  const s = storeWith(emptyDoc()), ws = new FakeWorkspace()
  s.dispatch("report.set", {title: "a"}); s.history() // sent, lost, never acked
  s.dispatch("report.set", {title: "b"})
  const d = s.history()!
  ws.rows = [] // the workspace never got step 0
  const ok = ws.store({...d, from: 1})
  assert.equal(ok, false)
  s.historySaved(d, false)
  const again = s.history()!
  assert.equal(again.from, 0); assert.equal(again.steps.length, 2)
})

test("older workspaces: whole-document undo and redo are turned into steps", () => {
  const d0 = base(), d1 = plain(d0), d2 = plain(d0), d3 = plain(d0)
  d1.report.title = "one"; d2.report.title = "two"; d3.report.title = "three"
  const s = new Store()
  s.restore({doc: d2, undo: [{doc: d0, label: "a"}, {doc: d1, label: "b"}], redo: [{doc: d3, label: "c"}]})
  assert.equal(s.pos, 2); assert.equal(s.steps.length, 3)
  s.undo(); same(s.doc, d1); s.undo(); same(s.doc, d0)
  s.redo(); s.redo(); s.redo(); same(s.doc, d3)
  assert.equal(s.history()!.from, 0, "saved again in the new form")
})

test("a damaged history is dropped, the document is kept", () => {
  const s = new Store()
  s.restore({doc: base(), history: [{label: "x", fwd: "nonsense"}], history_pos: 1})
  same(s.doc.loads, base().loads)
  assert.equal(s.canUndo, false)
})

test("patches: arrays, appends, removals, nested and root changes", () => {
  const cases: [unknown, unknown][] = [
    [{a: [1, 2, 3]}, {a: [1, 2, 3, 4, 5]}], [{a: [1, 2, 3]}, {a: [1]}], [{a: [1, 2, 3]}, {a: [9, 8, 7]}],
    [{a: {b: {c: 1}}}, {a: {b: {c: 2, d: [1]}}}], [{a: 1}, {}], [{}, {a: {b: null}}], [[1, {x: 1}], [1, {x: 2}, 3]],
    [{a: [1]}, {a: {0: 1}}], [{a: "x"}, {a: ["x"]}], [{a: undefined, b: 1}, {b: 1}], [1, 2], [{a: 1}, [1]],
  ]
  for (const [a, b] of cases) {
    const fa = plain(a), fb = plain(b)
    const {fwd, back} = diff(fa, fb)
    same(apply(fa, fwd), fb); same(apply(fb, back), fa)
    same(fa, plain(a), "apply never changes its input")
    assert.ok(isStep(plain({label: "x", fwd, back})))
  }
})
