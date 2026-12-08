// Comparison of before and after files: common devices, orphans, suggested associations, parameters
import {test} from "node:test"
import assert from "node:assert/strict"
import {defaultCheck, likeness, matchDevices, pointLabel, pointName, recipeOptions, suggest, type FileDevs} from "../src/workflows/compare.ts"
import type {Comparison} from "../src/workflows/engine.ts"

const DIES = ["X+0Y+0", "X+0Y+1", "X+1Y+0"]
const dev = (wafer: number, names: [string, string][], dies = DIES) =>
  dies.flatMap(die => names.map(([device, meas]) => ({wafer, die, device, meas})))
const MOS: [string, string] = ["NMOS_W1_L0.1", "Id(Vg)"], CAP: [string, string] = ["MOSCAP_100x100", "C(V)"]
const FILES: Record<string, FileDevs> = {
  t0: {lot: "K1", devices: [...dev(1, [MOS, CAP, ["VIA_1000", "R"]]), ...dev(2, [MOS, CAP, ["VIA_1000", "R"]])]},
  w1: {lot: "K1", devices: dev(1, [MOS, CAP, ["VIA_1000", "R"]])},
  // wafer 2 after: the via chain renamed, one die not measured for the capacitor
  w2: {lot: "K1", devices: [...dev(2, [MOS, ["VIA_1k", "R"]]), ...dev(2, [CAP], DIES.slice(1))]},
  // a scribe read wrong: wafer 2 written as wafer 12
  w12: {lot: "K1", devices: dev(12, [MOS])},
}
const cfg = (c: Partial<Comparison> = {}): Comparison =>
  ({before: ["t0"], after: ["w1", "w2"], wafers: {}, devices: {}, skip_wafers: [], skip_devices: [], checks: [], ...c})

test("common devices, and names and wafers with devices on one side only", () => {
  const m = matchDevices(FILES, cfg())
  assert.deepEqual(m.wafers.map(w => [w.key, w.before, w.after, w.common]), [["K1/W1", 9, 9, 9], ["K1/W2", 9, 8, 5]])
  assert.deepEqual(m.nameOrphans.after, [{name: "VIA_1k", meas: ["R"], n: 3, total: 3, where: ["K1/W2/X+0Y+0", "K1/W2/X+0Y+1", "K1/W2/X+1Y+0"]}])
  assert.deepEqual(m.nameOrphans.before.map(o => [o.name, o.n, o.total, o.where.length]), [["MOSCAP_100x100", 1, 6, 1], ["VIA_1000", 3, 6, 3]])
  assert.deepEqual(m.nameOrphans.before[0].where, ["K1/W2/X+0Y+0"]) // the capacitor not measured on one die
  assert.deepEqual(m.names.find(n => n.name === "VIA_1000"), {name: "VIA_1000", meas: ["R"], before: 6, after: 3, common: 3, skipped: false})
  assert.equal(m.common, 14)
  assert.equal(m.onlyBefore, 4) // 3 via chains of wafer 2 and one capacitor
  assert.equal(m.onlyAfter, 3)
  assert.deepEqual(m.measures, {"Id(Vg)": 6, "C(V)": 5, "R": 3})
  // the renamed via chain sits where the old name is missing: suggested; the capacitor has no counterpart
  assert.deepEqual(m.suggestions, {wafers: {}, devices: {VIA_1k: "VIA_1000"}})
})

test("an association makes the renamed devices common; left-out names and wafers are not compared", () => {
  let m = matchDevices(FILES, cfg({devices: {VIA_1k: "VIA_1000"}}))
  assert.deepEqual(m.nameOrphans.after, [])
  assert.deepEqual(m.suggestions.devices, {})
  assert.equal(m.common, 17)
  assert.equal(m.names.find(n => n.name === "VIA_1000")?.from, "VIA_1k")
  assert.deepEqual(m.measures, {"Id(Vg)": 6, "C(V)": 5, "R": 6})
  m = matchDevices(FILES, cfg({devices: {VIA_1k: "VIA_1000"}, skip_devices: ["MOSCAP_100x100"], skip_wafers: ["K1/W1"]}))
  assert.equal(m.common, 6)
  assert.equal(m.onlyBefore, 0)
  assert.deepEqual(m.measures, {"Id(Vg)": 3, "R": 3})
  assert.ok(m.wafers.find(w => w.key === "K1/W1")!.skipped)
})

test("a wafer found on one side only, associated with its scribe on the other side", () => {
  let m = matchDevices(FILES, cfg({after: ["w1", "w12"]}))
  assert.deepEqual(m.waferOrphans.before.map(o => [o.name, o.n]), [["K1/W2", 9]])
  assert.deepEqual(m.waferOrphans.after.map(o => [o.name, o.n]), [["K1/W12", 3]])
  assert.deepEqual(m.suggestions, {wafers: {"K1/W12": "K1/W2"}, devices: {}})
  m = matchDevices(FILES, cfg({after: ["w1", "w12"], wafers: {"K1/W12": "K1/W2"}}))
  assert.deepEqual(m.waferOrphans.after, [])
  assert.equal(m.wafers.find(w => w.key === "K1/W2")?.from, "K1/W12")
  assert.equal(m.common, 12)
})

test("suggestions: names alone at the same places, of the same measurement, most places then most alike first", () => {
  assert.ok(likeness("NMOS_W1_L0.1", "nmos-w1-l01") === 1)
  const o = (name: string, meas: string, where: string[]) => ({name, meas: [meas], n: where.length, total: where.length, where})
  const orph = {before: [o("VIA_M1M2_1000", "R", ["W1/a", "W1/b"]), o("RES_POLY", "R", ["W1/a", "W1/b"]), o("PMOS_W1_L0.1", "Id(Vg)", ["W1/c"])],
    after: [o("VIA_M1M2_1k", "R", ["W1/a", "W1/b"]), o("PMOS_W1_L01", "Id(Vg)", ["W1/c"]), o("CAP_X", "C(V)", ["W1/c"]), o("RES_X", "R", ["W2/a"])]}
  const places = (after: string, before: string) => orph.after.find(x => x.name === after)!.where.filter(w => orph.before.find(x => x.name === before)!.where.includes(w)).length
  // VIA_M1M2_1k: same places as VIA_M1M2_1000 and RES_POLY, the more alike wins; RES_X is elsewhere; CAP_X has no C(V) counterpart
  assert.deepEqual(suggest(orph, true, places), {PMOS_W1_L01: "PMOS_W1_L0.1", VIA_M1M2_1k: "VIA_M1M2_1000"})
})

test("parameters: the recipes of the measurements the common devices have, and points of curves", () => {
  const recipes = {Vt_cc: {label: "Vt", unit: "V", needs: {meas: "Id(Vg)"}}, Cmax: {needs: {meas: "C(V)"}}, VBD: {needs: {meas: "I(V) ramp"}},
    Interp: {needs: {meas: "Id(Vg)"}}, Mine: {label: "my Vt", needs: {meas: "Id(Vg)"}}}
  assert.deepEqual(recipeOptions({"Id(Vg)": 6, "C(V)": 5}, recipes).map(o => [o.parameter, o.devices]), [["Vt_cc", 6], ["Cmax", 5], ["Mine", 6]])
  const id = {x: "Vg", y: "Id", secondary: "Vd"}
  assert.equal(pointName(id, "index", 0), "Id_0")
  assert.equal(pointName(id, "index", -1), "Id_m1")
  assert.equal(pointName(id, "value_at", 1.1), "Id_at_Vg1p1")
  assert.equal(pointName(id, "x_at", 1e-7), "Vg_at_Id1em7")
  assert.equal(pointName(id, "value_at", -0.5), "Id_at_Vgm0p5")
  assert.equal(pointLabel(id, {meas: "Id(Vg)", mode: "index", at: 0, secondary: "sat"}), "Id[0] (highest Vd), Id(Vg)")
  assert.equal(pointLabel({x: "I", y: "V", secondary: null}, {meas: "R", mode: "value_at", at: 1e-4, secondary: null}), "V at I = 0.0001, R")
  assert.deepEqual(defaultCheck("Ioff"), {use: true, parameter: "Ioff", operation: "decades", criterion: 2})
  assert.deepEqual(defaultCheck("Vt_cc"), {use: true, parameter: "Vt_cc", operation: "% variation", criterion: 10})
})
