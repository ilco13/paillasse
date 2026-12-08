// The interpolation rule shared with the server, and curve aggregation (full spec, "Aggregating curves")
import {test} from "node:test"
import assert from "node:assert/strict"
import {aggregate, interpAt, prepareCurve} from "../src/lang/interp.ts"
import {valueAt} from "../src/lang/expr.ts"

const near = (a: number, b: number, rel = 1e-9) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${a} != ${b}`)

test("log y is decided per bracketing pair: a zero elsewhere does not switch the curve to linear", () => {
  const x = Float64Array.from({length: 11}, (_, i) => i / 10)
  const y = x.map(v => 1e-12 * 10 ** (6 * v))
  y[0] = 0
  near(valueAt(x, y, 0.55), 1e-12 * 10 ** 3.3)
  near(valueAt(x, y, 0.05), 0.5 * y[1]) // the pair touching the zero is linear
  assert.throws(() => valueAt(x, y, 1.5), /out of range/)
})

test("log x for a stress time starting at zero", () => {
  const t = [0, 1, 10, 100, 1000, 10000]
  const d = [0, 1, 2, 3, 4, 5]
  const p = prepareCurve(t, d)
  assert.equal(p.xlog, true)
  near(interpAt(p, 10 ** 2.5), 3.5)
  near(interpAt(p, 0.5), 0.5) // linear from t = 0
})

test("aggregate: the union of the ranges, kept only where enough curves overlap", () => {
  const a = {x: [0, 1, 2, 3, 4], y: [0, 1, 2, 3, 4]}
  const b = {x: [0, 1, 2, 3, 4], y: [2, 3, 4, 5, 6]}
  const c = {x: [0, 0.5, 1], y: [10, 10, 10]} // a short curve no longer truncates the others
  const g = aggregate([a, b, c], false)
  assert.equal(g.need, 2)
  const i4 = g.x.indexOf(4)
  assert.ok(i4 >= 0, "the grid reaches the end of the long curves")
  assert.equal(g.n[i4], 2)
  near(g.q(0.5)[i4], 5)
  const i05 = g.x.indexOf(0.5)
  near(g.q(0.5)[i05], 2.5) // 0.5, 2.5 and 10
})
