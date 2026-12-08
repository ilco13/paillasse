// REQ-LANG-001..012: expression, filter and group-by language
import {test} from "node:test"
import assert from "node:assert/strict"
import {parseExpr, evaluate, unitOf, LangError, label, type EvalCtx} from "../src/lang/expr.ts"
import {parseFilter, matches, parseGroupBy, formatGroupBy} from "../src/lang/filter.ts"

const vg = new Float64Array([0, 0.5, 1.0, 1.5])
const id = new Float64Array([1e-9, 1e-7, 1e-5, 2e-5])
const ctx: EvalCtx = {
  array: n => ({Vg: vg, Id: id} as Record<string, Float64Array>)[n],
  attr: n => ({W: 2, L: 0.1, lot: "A"} as Record<string, number | string>)[n],
  unit: n => ({Vg: "V", Id: "A", W: "µm", L: "µm"} as Record<string, string>)[n] ?? "",
  xname: "Vg",
  saved: {gm: "d(Id)/d(Vg)"},
}
const ev = (s: string) => evaluate(parseExpr(s), ctx)

test("in-curve references", () => {
  assert.equal(ev("Id[first]"), 1e-9)
  assert.equal(ev("Id[0]"), 1e-9)
  assert.equal(ev("Id[-1]"), 2e-5)
  assert.equal(ev("Id[last]"), 2e-5)
  assert.equal(ev("Id[max]"), 2e-5)
  assert.equal(ev("Vg[argmax(gm)]"), 1.5)
  assert.equal(ev("Vg[argmin(gm)]"), 0)
  // log interpolation: between 1e-7 and 1e-5 at the middle -> 1e-6
  assert.ok(Math.abs((ev("Id[@Vg=0.75]") as number) / 1e-6 - 1) < 1e-9)
  assert.throws(() => ev("Id[@Vg=3]"), /out of range/)
})

test("operations of the transformation buttons", () => {
  const d = ev("100*(Id-Id[first])/Id[first]") as Float64Array
  assert.equal(d[0], 0)
  assert.ok(Math.abs(d[1] - 9900) < 1e-6)
  const g = ev("d(Id)/d(Vg)") as Float64Array
  assert.equal(g.length, 4)
  assert.deepEqual(Array.from(ev("-Id") as Float64Array), Array.from(id).map(v => -v))
  assert.ok(Math.abs((ev("Id*L/W") as Float64Array)[3] - 1e-6) < 1e-18)
  const lg = ev("log10(abs(Id))") as Float64Array
  assert.ok(Math.abs(lg[0] + 9) < 1e-12)
})

test("units carried and checked", () => {
  assert.equal(unitOf(parseExpr("d(Id)/d(Vg)"), ctx.unit), "A/V")
  assert.equal(unitOf(parseExpr("Id/W"), ctx.unit), "A/µm")
  assert.throws(() => unitOf(parseExpr("Id+Vg"), ctx.unit), (e: LangError) => /A and V/.test(e.message))
  assert.equal(label("100*(Id-Id[first])/Id[first]", ""), "Id drift (%)")
})

test("errors point at the faulty part", () => {
  try { parseExpr("Id + foo(") ; assert.fail() } catch (e) { assert.ok(e instanceof LangError); assert.equal((e as LangError).at, 5) }
  assert.throws(() => parseExpr("Id[@Vg]"), LangError)
})

test("filters", () => {
  const a = {lot: "A", wafer: 2, L: 0.06, Vd: 0.1, meas: "Id(Vg)", device: "NMOS_W1_L0.06"}
  const get = (k: string) => (a as Record<string, unknown>)[k]
  for (const [src, exp] of [
    ["lot=A wafer=1-3 L<0.1 Vd=0.1 Id(Vg)", true], ["lot=B", false], ["wafer=3-5", false],
    ["Vd in (0.1, 5)", true], ["lot=B or wafer=2", true], ["not lot=A", false], ["(lot=B or L<0.1) Vd=0.1", true],
    ["device=NMOS*", true], ["L>=0.1", false], ["lot!=A", false], ["wafer=1,2", true],
  ] as [string, boolean][]) assert.equal(matches(parseFilter(src), get), exp, src)
})

test("a curve with several tags matches each of them", () => {
  const get = (k: string) => k === "tag" ? "odd,HTS_Vt_cc,HTS_Ioff" : undefined
  for (const [src, exp] of [["tag=HTS_Vt_cc", true], ["tag=HTS_Ioff", true], ["tag=HTS_R", false], ["tag!=HTS_R", true],
    ["tag!=odd", false], ["tag in (x, HTS_Ioff)", true]] as [string, boolean][]) assert.equal(matches(parseFilter(src), get), exp, src)
})

test("group by", () => {
  const g = parseGroupBy("(device, Vd), lot show median, min-max")
  assert.deepEqual(g, {unit: ["device", "Vd"], groups: ["lot"], show: ["median", "min-max"]})
  assert.equal(formatGroupBy(g), "(device, Vd), lot show median, min-max")
  assert.deepEqual(parseGroupBy("(die), wafer"), {unit: ["die"], groups: ["wafer"], show: []})
  assert.deepEqual(parseGroupBy("wafer"), {unit: [], groups: ["wafer"], show: []})
  assert.throws(() => parseGroupBy("lot show average"), LangError)
})

test("sg: Savitzky–Golay on any spacing keeps a quadratic and reduces noise", async () => {
  const {savgol} = await import("../src/lang/expr.ts")
  const x = Float64Array.from({length: 60}, (_, i) => i * 0.02 + (i % 3) * 0.004)  // uneven steps
  const q = x.map(v => 2 - 3 * v + 5 * v * v)
  const s = savgol(x, q, 7)
  for (let i = 0; i < x.length; i++) assert.ok(Math.abs(s[i] - q[i]) < 1e-9, `point ${i}`)
  let seed = 1
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5)
  const noisy = q.map(v => v + 0.05 * rnd())
  const sm = savgol(x, noisy, 9)
  const err = (a: Float64Array) => Math.sqrt(a.reduce((t, v, i) => t + (v - q[i]) ** 2, 0) / a.length)
  assert.ok(err(sm) < 0.6 * err(noisy))
  const y = parseExpr("sg(Id, 3)")
  assert.equal((evaluate(y, ctx) as Float64Array).length, 4)
})

test("names are the curve's own: Object's members are not attributes or saved expressions", () => {
  const c: EvalCtx = {...ctx, attr: n => (Object.hasOwn({W: 2}, n) ? ({W: 2} as Record<string, number>)[n] : undefined), saved: {gm: "d(Id)/d(Vg)"}}
  for (const n of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.throws(() => evaluate(parseExpr(n), c), /missing/, n)
  }
  assert.equal(evaluate(parseExpr("W*2"), c), 4)
})
