// Display decimation: points closer than a pixel to the last drawn point are not drawn
import {test} from "node:test"
import assert from "node:assert/strict"
import {decimate, extent, toPixels} from "../src/graphs/decimate.ts"

const S = (lo: number, hi: number, px: number, log = false) => ({lo, hi, log, px})

test("a dense curve keeps about one point per pixel, its ends, and its shape within a pixel", () => {
  const n = 100000
  const x = Float64Array.from({length: n}, (_, i) => i / (n - 1))
  const y = x.map(v => Math.sin(6 * v))
  const sx = S(0, 1, 800), sy = S(-1, 1, 400)
  const k = decimate(x, y, sx, sy)
  assert.ok(k.length < 3000 && k.length > 800, `kept ${k.length}`)
  assert.equal(k[0], 0); assert.equal(k[k.length - 1], n - 1)
  // every dropped point is within a pixel of the drawn point before it
  const fx = toPixels(sx), fy = toPixels(sy)
  let j = 0
  for (let i = 0; i < n; i++) {
    while (j + 1 < k.length && k[j + 1] <= i) j++
    assert.ok(Math.abs(fx(x[i]) - fx(x[k[j]])) < 1 + 1e-9 && Math.abs(fy(y[i]) - fy(y[k[j]])) < 1 + 1e-9 || i === n - 1)
  }
})

test("zooming in draws more of the same curve", () => {
  const n = 20000
  const x = Float64Array.from({length: n}, (_, i) => i)
  const y = x.map(v => Math.sqrt(v))
  const whole = decimate(x, y, S(0, n, 600), S(0, 150, 400)).length
  const zoom = decimate(x, y, S(0, n / 50, 600), S(0, 30, 400)).length
  assert.ok(zoom > whole, `${zoom} > ${whole}`)
})

test("a jump or a spike is never merged away", () => {
  const y = [1, 1, 1, 1, 50, 1, 1, 1, 1, 1]
  const x = y.map((_, i) => i / 1000) // all within one pixel in x
  const k = Array.from(decimate(x, y, S(0, 1, 500), S(0, 50, 300)))
  assert.ok(k.includes(4) && k.includes(5), JSON.stringify(k))
})

test("log axes: pixels are decades; the secondary axis counts too", () => {
  const x = [1, 1.001, 1.002, 1000]
  const y = [1e-12, 1.0001e-12, 1e-6, 1e-3]
  assert.deepEqual(Array.from(decimate(x, y, S(1, 1000, 300, true), S(1e-12, 1e-3, 300, true))), [0, 2, 3])
  const y2 = [0, 0, 0, 0], y2b = [0, 10, 10, 0]
  assert.deepEqual(Array.from(decimate([0, 0, 0, 1], y2, S(0, 1, 100), S(-1, 1, 100))), [0, 3])
  assert.deepEqual(Array.from(decimate([0, 0, 0, 1], y2, S(0, 1, 100), S(-1, 1, 100), y2b, S(0, 10, 100))), [0, 1, 3])
  assert.deepEqual(extent([0, -1, 1e-3, 10], true), [1e-3, 10])
})
