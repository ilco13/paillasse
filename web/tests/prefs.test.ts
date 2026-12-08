// User preferences (View › Preferences) and picture export helpers
import {test} from "node:test"
import assert from "node:assert/strict"
import {applyPrefs, defaultPrefs, PALETTES, prefs, sanitise} from "../src/prefs.ts"
import {pngDpi, withDpi} from "../src/ui/picture.ts"

test("missing or invalid preferences fall back to the defaults", () => {
  assert.deepEqual(sanitise({}), defaultPrefs())
  assert.deepEqual(sanitise(null), defaultPrefs())
  assert.deepEqual(sanitise([1, 2]), defaultPrefs())
  const p = sanitise({theme: "pink", digits: 99, palette: ["#000000", "red", "#E69F00"], lineWidth: -3,
    export: {dpi: 5, clipboard: "gif", width: 1200}, fixedColours: {K2801: "#000000", bad: "blue", " ": "#111111"}, sequential: "rainbow"})
  assert.equal(p.theme, "light")
  assert.equal(p.digits, 10) // clamped
  assert.deepEqual(p.palette, ["#000000", "#E69F00"]) // invalid colours dropped
  assert.equal(p.lineWidth, 0.3)
  assert.equal(p.export.dpi, 72)
  assert.equal(p.export.clipboard, "both")
  assert.equal(p.export.width, 1200)
  assert.deepEqual(p.fixedColours, {K2801: "#000000"})
  assert.equal(p.sequential, "viridis")
  assert.deepEqual(sanitise({palette: ["#000000"]}).palette, PALETTES["Okabe–Ito + Tol (colour-blind safe)"]) // one colour is not a palette
})

test("the colour order follows the preferences everywhere", async () => {
  const {CATEGORICAL, catColour} = await import("../src/data.ts")
  applyPrefs({palette: ["#111111", "#222222", "#333333"], fixedColours: {REF: "#ABCDEF"}})
  assert.deepEqual(CATEGORICAL, ["#111111", "#222222", "#333333"])
  assert.equal(catColour(0), "#111111")
  assert.equal(catColour(4), "#222222")
  assert.equal(catColour(1, "REF"), "#ABCDEF")
  assert.equal(prefs.palette.length, 3)
  applyPrefs({})
  assert.equal(CATEGORICAL[0], "#0072B2")
})

test("exported PNGs carry their dpi", async () => {
  const one = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), c => c.charCodeAt(0))
  assert.equal(pngDpi(one), null)
  const b = new Uint8Array(await (await withDpi(new Blob([one], {type: "image/png"}), 300)).arrayBuffer())
  assert.equal(pngDpi(b), 300)
  const again = new Uint8Array(await (await withDpi(new Blob([b], {type: "image/png"}), 600)).arrayBuffer())
  assert.equal(pngDpi(again), 600)
  assert.equal(again.length, b.length) // the old pHYs is replaced, not added
})
