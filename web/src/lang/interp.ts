// The interpolation rule shared with the server (server/paillasse/analysis/interp.py; full spec,
// "Interpolation, extrapolation and breakdown"): the two measured points that bracket the target,
// never a fit. Log y when the curve's positive values span more than 2 decades, log x for
// log-spaced positive sweeps; either applies only between two positive points, so one zero or
// negative reading elsewhere on the curve does not change the rule. No extrapolation.

export interface Prepared { xs: number[]; ys: number[]; xlog: boolean; ylog: boolean }

function logSpaced(xs: number[]): boolean {
  const r: number[] = []
  for (let i = 1; i < xs.length; i++) if (xs[i] > xs[i - 1]) r.push(Math.log10(xs[i]) - Math.log10(xs[i - 1]))
  if (r.length < 2) return false
  const m = r.reduce((a, b) => a + b, 0) / r.length
  const s = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length)
  return s < 0.25 * m + 1e-12
}

function span(v: number[]): number {
  let lo = Infinity, hi = -Infinity
  for (const a of v) if (a > 0) { if (a < lo) lo = a; if (a > hi) hi = a }
  return hi > 0 && lo < Infinity ? hi / lo : 0
}

/** The finite points of a curve sorted by x, with the curve-level lin/log candidates. */
export function prepareCurve(x: ArrayLike<number>, y: ArrayLike<number>): Prepared {
  const idx: number[] = []
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (Number.isFinite(x[i]) && Number.isFinite(y[i])) idx.push(i)
  idx.sort((a, b) => x[a] - x[b])
  const xs = idx.map(i => x[i]), ys = idx.map(i => y[i])
  const pos = xs.filter(v => v > 0)
  return {xs, ys, ylog: span(ys) > 100, xlog: pos.length >= 3 && span(pos) > 100 && logSpaced(pos)}
}

/** y at x0, or NaN outside the measured range. */
export function interpAt(p: Prepared, x0: number): number {
  const {xs, ys} = p
  const n = xs.length
  if (n === 0 || !(x0 >= xs[0] && x0 <= xs[n - 1])) return NaN
  let lo = 0, hi = n - 1
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x0) lo = m; else hi = m }
  if (xs[lo] === x0) return ys[lo]
  if (xs[hi] === x0) return ys[hi]
  const xa = xs[lo], xb = xs[hi], ya = ys[lo], yb = ys[hi]
  const lx = p.xlog && xa > 0 && xb > 0, ly = p.ylog && ya > 0 && yb > 0
  const tx = (v: number) => lx ? Math.log10(v) : v
  const t = xb === xa ? 0 : (tx(x0) - tx(xa)) / (tx(xb) - tx(xa))
  return ly ? 10 ** (Math.log10(ya) + t * (Math.log10(yb) - Math.log10(ya))) : ya + t * (yb - ya)
}

/** Aggregate curves on a common x grid (full spec, "Aggregating curves"): exact when the curves
 * share their x, otherwise each curve is interpolated with the rule above. A grid point is kept
 * only where enough curves cover it (half of them, at least 2); `n` gives the count at each x. */
export function aggregate(cs: {x: number[]; y: number[]}[], xlog: boolean) {
  let grid: number[]
  let cols: number[][]
  const same = cs.length > 0 && cs.every(c => c.x.length === cs[0].x.length && c.x.every((v, i) => Math.abs(v - cs[0].x[i]) < 1e-12 * Math.max(1, Math.abs(v))))
  const need = cs.length <= 2 ? Math.max(1, cs.length) : Math.max(2, Math.ceil(cs.length / 2))
  if (same) {
    grid = cs[0].x
    cols = grid.map((_, gi) => cs.map(c => c.y[gi]).filter(Number.isFinite))
  } else {
    const ps = cs.map(c => prepareCurve(c.x, c.y))
    let lo = Infinity, hi = -Infinity
    for (const p of ps) if (p.xs.length) { lo = Math.min(lo, p.xs[0]); hi = Math.max(hi, p.xs[p.xs.length - 1]) }
    const xsAll = Array.from(new Set(ps.flatMap(p => p.xs))).sort((a, b) => a - b)
    if (!(hi > lo)) grid = xsAll
    else if (xsAll.length <= 400) grid = xsAll // the measured x values themselves
    else {
      const lg = xlog && lo > 0
      grid = []
      for (let i = 0; i <= 200; i++) grid.push(lg ? 10 ** (Math.log10(lo) + (Math.log10(hi) - Math.log10(lo)) * i / 200) : lo + (hi - lo) * i / 200)
    }
    cols = grid.map(gx => ps.map(p => interpAt(p, gx)).filter(Number.isFinite))
  }
  const n = cols.map(v => v.length)
  cols = cols.map(v => v.length >= need ? v.sort((a, b) => a - b) : [])
  const q = (p: number) => cols.map(v => { if (v.length < 1) return NaN; const x = (v.length - 1) * p, i = Math.floor(x), f = x - i; return i + 1 < v.length ? v[i] + f * (v[i + 1] - v[i]) : v[i] })
  const mean = cols.map(v => v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN)
  const sd = cols.map((v, i) => v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean[i]) ** 2, 0) / (v.length - 1)) : 0)
  return {x: grid, q, mean, sd, n, need}
}
