// Display decimation: a point less than one pixel away from the last point kept (in both x and y,
// and y2 when the graph has a secondary axis) is not drawn, because it would land on the same
// pixel. Done in drawing order, so a curve keeps its shape to within a pixel; the first and last
// points are always kept. Only the drawing is thinned: data, extraction and statistics use every
// point, and a point selected with the lasso brings the points it stands for with it.
// Pixel scales come from the plot's size and its current view (zoom), so zooming in shows more.

export interface Scale { lo: number; hi: number; log: boolean; px: number }

/** The value → pixel function of a scale (NaN for values a log axis cannot show). */
export function toPixels(s: Scale): (v: number) => number {
  if (s.log) {
    const a = Math.log10(s.lo), k = s.px / (Math.log10(s.hi) - a)
    return v => v > 0 ? (Math.log10(v) - a) * k : NaN
  }
  const k = s.px / (s.hi - s.lo)
  return v => (v - s.lo) * k
}

/** The data extent of values on a scale (positive values only on a log scale), or null. */
export function extent(v: ArrayLike<number>, log: boolean): [number, number] | null {
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < v.length; i++) { const a = v[i]; if (Number.isFinite(a) && (!log || a > 0)) { if (a < lo) lo = a; if (a > hi) hi = a } }
  return lo <= hi ? [lo, hi === lo ? lo + (log ? lo : 1) : hi] : null
}

/** Indices of the points to draw. A dropped point is represented by the last kept point before it. */
export function decimate(x: ArrayLike<number>, y: ArrayLike<number>, sx: Scale, sy: Scale,
  y2?: ArrayLike<number> | null, sy2?: Scale | null): Int32Array {
  const n = x.length
  if (n <= 2 || !(sx.px > 0) || !(sy.px > 0)) return Int32Array.from({length: n}, (_, i) => i)
  const fx = toPixels(sx), fy = toPixels(sy), fy2 = y2 && sy2 ? toPixels(sy2) : null
  const keep = new Int32Array(n)
  let m = 0
  let lx = NaN, ly = NaN, ly2 = NaN
  for (let i = 0; i < n; i++) {
    const px = fx(x[i]), py = fy(y[i]), py2 = fy2 ? fy2(y2![i]) : NaN
    const near = Math.abs(px - lx) < 1 && Math.abs(py - ly) < 1 && (!fy2 || !Number.isFinite(py2) || Math.abs(py2 - ly2) < 1)
    if (i === 0 || i === n - 1 || !near) {
      keep[m++] = i
      lx = px; ly = py; ly2 = py2
    }
  }
  return keep.slice(0, m)
}
