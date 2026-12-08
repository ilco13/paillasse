// Expression and filter language (REQ-LANG-001..012). Parsed by Paillasse, never evaluated as
// JavaScript. One language for X, Y, Y2, Filter, Secondary parameter, Group by and Style fields.

import {interpAt, prepareCurve} from "./interp.ts"

export type Node =
  | {k: "num"; v: number; at: number}
  | {k: "str"; v: string; at: number}
  | {k: "name"; v: string; at: number}
  | {k: "neg"; a: Node; at: number}
  | {k: "bin"; op: string; a: Node; b: Node; at: number}
  | {k: "call"; f: string; args: Node[]; at: number}
  | {k: "deriv"; y: Node; x: Node; at: number}
  | {k: "index"; a: Node; idx: Index; at: number}

export type Index =
  | {k: "first" | "last" | "max" | "min"}
  | {k: "n"; n: number}
  | {k: "at"; field: string; value: Node} // Id[@Vg=1.2]
  | {k: "ref"; field: string; value: string | number} // Id[t=0]
  | {k: "arg"; f: "argmax" | "argmin"; e: Node} // Vg[argmax(gm)]

export class LangError extends Error {
  at: number
  len: number
  constructor(msg: string, at: number, len = 1) {
    super(msg)
    this.at = at
    this.len = len
  }
}

export const FUNCTIONS: Record<string, {n: [number, number]; doc: string}> = {
  abs: {n: [1, 1], doc: "absolute value"},
  log10: {n: [1, 1], doc: "base-10 logarithm"},
  ln: {n: [1, 1], doc: "natural logarithm"},
  exp: {n: [1, 1], doc: "exponential"},
  sqrt: {n: [1, 1], doc: "square root"},
  min: {n: [1, 2], doc: "minimum of a curve, or of two values"},
  max: {n: [1, 2], doc: "maximum of a curve, or of two values"},
  mean: {n: [1, 1], doc: "mean of a curve"},
  smooth: {n: [1, 2], doc: "moving average, smooth(y, n)"},
  sg: {n: [1, 2], doc: "Savitzky–Golay smoothing, sg(y, n): a quadratic fitted to the n points around each point (any x spacing)"},
}

type Tok = {t: "num" | "name" | "op" | "str" | "end"; v: string; at: number}

const NAME_RE = /[A-Za-z_µ][A-Za-z0-9_µ.]*/y
const NUM_RE = /(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/y

export function tokenize(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === " " || c === "\t") { i++; continue }
    NUM_RE.lastIndex = i
    let m = NUM_RE.exec(src)
    if (m && m.index === i) { out.push({t: "num", v: m[0], at: i}); i += m[0].length; continue }
    NAME_RE.lastIndex = i
    m = NAME_RE.exec(src)
    if (m && m.index === i) {
      // names may end with a dot only inside (e.g. L0.1 is a value, not a name) — trim a trailing dot
      let v = m[0]
      while (v.endsWith(".")) v = v.slice(0, -1)
      out.push({t: "name", v, at: i}); i += v.length; continue
    }
    if (c === '"' || c === "'") {
      const j = src.indexOf(c, i + 1)
      if (j < 0) throw new LangError("unterminated string", i)
      out.push({t: "str", v: src.slice(i + 1, j), at: i}); i = j + 1; continue
    }
    const two = src.slice(i, i + 2)
    if (["<=", ">=", "!=", "=="].includes(two)) { out.push({t: "op", v: two, at: i}); i += 2; continue }
    if ("+-*/^()[],=<>@×÷−".includes(c)) {
      const v = c === "×" ? "*" : c === "÷" ? "/" : c === "−" ? "-" : c
      out.push({t: "op", v, at: i}); i++; continue
    }
    throw new LangError(`unexpected character '${c}'`, i)
  }
  out.push({t: "end", v: "", at: src.length})
  return out
}

class Parser {
  toks: Tok[]
  p = 0
  constructor(src: string) { this.toks = tokenize(src) }
  peek(o = 0) { return this.toks[this.p + o] }
  next() { return this.toks[this.p++] }
  isOp(v: string) { const t = this.peek(); return t.t === "op" && t.v === v }
  expect(v: string) {
    const t = this.next()
    if (t.t !== "op" || t.v !== v) throw new LangError(`expected '${v}'`, t.at)
  }
  expr(): Node { return this.add() }
  add(): Node {
    let a = this.mul()
    while (this.isOp("+") || this.isOp("-")) {
      const t = this.next()
      a = {k: "bin", op: t.v, a, b: this.mul(), at: t.at}
    }
    return a
  }
  mul(): Node {
    let a = this.unary()
    while (this.isOp("*") || this.isOp("/")) {
      const t = this.next()
      a = {k: "bin", op: t.v, a, b: this.unary(), at: t.at}
    }
    return a
  }
  unary(): Node {
    if (this.isOp("-")) { const t = this.next(); return {k: "neg", a: this.unary(), at: t.at} }
    if (this.isOp("+")) { this.next(); return this.unary() }
    return this.pow()
  }
  pow(): Node {
    const a = this.postfix()
    if (this.isOp("^")) { const t = this.next(); return {k: "bin", op: "^", a, b: this.unary(), at: t.at} }
    return a
  }
  postfix(): Node {
    let a = this.primary()
    while (this.isOp("[")) {
      const t = this.next()
      a = {k: "index", a, idx: this.index(), at: t.at}
      this.expect("]")
    }
    return a
  }
  index(): Index {
    const t = this.peek()
    if (t.t === "name" && ["first", "last", "max", "min"].includes(t.v) && this.peek(1).v === "]") {
      this.next(); return {k: t.v as "first"}
    }
    if (t.t === "name" && (t.v === "argmax" || t.v === "argmin") && this.peek(1).v === "(") {
      this.next(); this.expect("(")
      const e = this.expr(); this.expect(")")
      return {k: "arg", f: t.v, e}
    }
    if (this.isOp("@")) {
      this.next()
      const f = this.next()
      if (f.t !== "name") throw new LangError("expected a field name after @", f.at)
      this.expect("=")
      return {k: "at", field: f.v, value: this.expr()}
    }
    if (t.t === "name" && this.peek(1).v === "=") {
      this.next(); this.next()
      const v = this.next()
      if (v.t === "num") return {k: "ref", field: t.v, value: Number(v.v)}
      if (v.t === "op" && v.v === "-" && this.peek().t === "num") return {k: "ref", field: t.v, value: -Number(this.next().v)}
      if (v.t === "name" || v.t === "str") return {k: "ref", field: t.v, value: v.v}
      throw new LangError("expected a value", v.at)
    }
    let sign = 1
    if (this.isOp("-")) { this.next(); sign = -1 }
    const n = this.next()
    if (n.t !== "num" || !Number.isInteger(Number(n.v))) throw new LangError("expected first, last, max, min, an integer, @x=value or attr=value", n.at)
    return {k: "n", n: sign * Number(n.v)}
  }
  primary(): Node {
    const t = this.next()
    if (t.t === "num") return {k: "num", v: Number(t.v), at: t.at}
    if (t.t === "str") return {k: "str", v: t.v, at: t.at}
    if (t.t === "op" && t.v === "(") { const e = this.expr(); this.expect(")"); return e }
    if (t.t === "name") {
      if (t.v === "d" && this.isOp("(")) {
        // d(y)/d(x)
        this.next(); const y = this.expr(); this.expect(")")
        this.expect("/")
        const d2 = this.next()
        if (d2.v !== "d") throw new LangError("expected d(x) after d(y)/", d2.at)
        this.expect("("); const x = this.expr(); this.expect(")")
        return {k: "deriv", y, x, at: t.at}
      }
      if (this.isOp("(")) {
        const f = FUNCTIONS[t.v]
        if (!f) throw new LangError(`unknown function '${t.v}'`, t.at, t.v.length)
        this.next()
        const args: Node[] = []
        if (!this.isOp(")")) {
          args.push(this.expr())
          while (this.isOp(",")) { this.next(); args.push(this.expr()) }
        }
        this.expect(")")
        if (args.length < f.n[0] || args.length > f.n[1]) throw new LangError(`${t.v} takes ${f.n[0]}${f.n[1] > f.n[0] ? "–" + f.n[1] : ""} argument(s)`, t.at, t.v.length)
        return {k: "call", f: t.v, args, at: t.at}
      }
      return {k: "name", v: t.v, at: t.at}
    }
    if (t.t === "end") throw new LangError("incomplete expression", t.at)
    throw new LangError(`unexpected '${t.v}'`, t.at)
  }
}

export function parseExpr(src: string): Node {
  const p = new Parser(src)
  const e = p.expr()
  const t = p.peek()
  if (t.t !== "end") throw new LangError(`unexpected '${t.v}'`, t.at)
  return e
}

export function names(n: Node, out = new Set<string>()): Set<string> {
  switch (n.k) {
    case "name": out.add(n.v); break
    case "neg": names(n.a, out); break
    case "bin": names(n.a, out); names(n.b, out); break
    case "call": n.args.forEach(a => names(a, out)); break
    case "deriv": names(n.y, out); names(n.x, out); break
    case "index":
      names(n.a, out)
      if (n.idx.k === "at") { out.add(n.idx.field); names(n.idx.value, out) }
      if (n.idx.k === "arg") names(n.idx.e, out)
      break
  }
  return out
}

// ------------------------------------------------------------------ evaluation

export type Val = number | string | Float64Array | null

export interface EvalCtx {
  array(name: string): Float64Array | undefined // arrays of the current (sub-)curve
  attr(name: string): number | string | undefined // attributes and extracted values
  unit(name: string): string
  xname: string // the curve's x array (for in-curve references and smooth)
  other?(field: string, value: string | number): EvalCtx | undefined // same device, other curve
  saved?: Record<string, string> // saved expressions
  depth?: number
}

export class Missing extends Error {}

function isArr(v: Val): v is Float64Array { return v instanceof Float64Array }

function map1(v: Val, f: (x: number) => number): Val {
  if (isArr(v)) { const o = new Float64Array(v.length); for (let i = 0; i < v.length; i++) o[i] = f(v[i]); return o }
  if (typeof v === "number") return f(v)
  throw new Missing("numeric value expected")
}

function map2(a: Val, b: Val, f: (x: number, y: number) => number): Val {
  if (typeof a === "string" || typeof b === "string" || a === null || b === null) throw new Missing("numeric value expected")
  if (isArr(a) && isArr(b)) {
    if (a.length !== b.length) throw new Missing(`arrays of different lengths (${a.length}, ${b.length})`)
    const o = new Float64Array(a.length); for (let i = 0; i < a.length; i++) o[i] = f(a[i], b[i]); return o
  }
  if (isArr(a)) { const o = new Float64Array(a.length); for (let i = 0; i < a.length; i++) o[i] = f(a[i], b as number); return o }
  if (isArr(b)) { const o = new Float64Array(b.length); for (let i = 0; i < b.length; i++) o[i] = f(a as number, b[i]); return o }
  return f(a as number, b as number)
}

export function gradient(y: Float64Array, x: Float64Array): Float64Array {
  const n = y.length, g = new Float64Array(n)
  if (n < 2) { g.fill(NaN); return g }
  g[0] = (y[1] - y[0]) / (x[1] - x[0])
  g[n - 1] = (y[n - 1] - y[n - 2]) / (x[n - 1] - x[n - 2])
  for (let i = 1; i < n - 1; i++) {
    // non-uniform central difference (same as numpy.gradient)
    const h1 = x[i] - x[i - 1], h2 = x[i + 1] - x[i]
    g[i] = (h1 * h1 * y[i + 1] - h2 * h2 * y[i - 1] + (h2 * h2 - h1 * h1) * y[i]) / (h1 * h2 * (h1 + h2))
  }
  return g
}

function smooth(y: Float64Array, n: number): Float64Array {
  // moving average over finite points, with running sums: O(points), whatever the window
  const N = y.length, o = new Float64Array(N), h = Math.max(1, Math.floor(n / 2))
  const s = new Float64Array(N + 1), c = new Float64Array(N + 1)
  for (let i = 0; i < N; i++) { const f = Number.isFinite(y[i]); s[i + 1] = s[i] + (f ? y[i] : 0); c[i + 1] = c[i] + (f ? 1 : 0) }
  for (let i = 0; i < N; i++) {
    const a = Math.max(0, i - h), b = Math.min(N - 1, i + h) + 1
    const k = c[b] - c[a]
    o[i] = k ? (s[b] - s[a]) / k : NaN
  }
  return o
}

/** Savitzky–Golay on any spacing: the value at each point of the quadratic fitted (least
 * squares) to the n points around it, the window shifted inside the curve at the ends; points
 * with a missing value are left out of the fits (same as the server's local_poly). */
export function savgol(x: Float64Array, y: Float64Array, n: number): Float64Array {
  const N = y.length, o = new Float64Array(N)
  n = Math.max(3, Math.floor(n) | 1)
  if (N < n) return Float64Array.from(y)
  const h = n >> 1
  for (let i = 0; i < N; i++) {
    const a = Math.min(Math.max(0, i - h), N - n)
    // normal equations of y = c0 + c1 dx + c2 dx², dx = x - x[i]
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0
    for (let j = a; j < a + n; j++) {
      if (!Number.isFinite(y[j]) || !Number.isFinite(x[j])) continue
      const d = x[j] - x[i], d2 = d * d
      s0 += 1; s1 += d; s2 += d2; s3 += d2 * d; s4 += d2 * d2
      t0 += y[j]; t1 += y[j] * d; t2 += y[j] * d2
    }
    // c0 by Cramer's rule on the 3 x 3 system
    const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2)
    o[i] = s0 < 3 || !det ? y[i] : (t0 * (s2 * s4 - s3 * s3) - s1 * (t1 * s4 - s3 * t2) + s2 * (t1 * s3 - s2 * t2)) / det
  }
  return o
}

/** Interpolation rule shared with the server (REQ-EXT-010), see interp.ts. */
export function valueAt(x: Float64Array, y: Float64Array, x0: number): number {
  const p = prepareCurve(x, y)
  if (p.xs.length === 0) throw new Missing("no points")
  const v = interpAt(p, x0)
  if (Number.isNaN(v)) throw new Missing("out of range")
  return v
}

function reduceArr(v: Val, kind: "first" | "last" | "max" | "min" | "mean"): number {
  if (!isArr(v)) { if (typeof v === "number") return v; throw new Missing("numeric value expected") }
  const f = Array.from(v).filter(Number.isFinite)
  if (!f.length) throw new Missing("no finite points")
  switch (kind) {
    case "first": return f[0]
    case "last": return f[f.length - 1]
    case "max": return Math.max(...f)
    case "min": return Math.min(...f)
    case "mean": return f.reduce((a, b) => a + b, 0) / f.length
  }
}

export function evaluate(n: Node, ctx: EvalCtx): Val {
  switch (n.k) {
    case "num": return n.v
    case "str": return n.v
    case "name": {
      // own names only: "constructor" or "__proto__" are not Object's members here
      const a = ctx.array(n.v)
      if (a instanceof Float64Array) return a
      const v = ctx.attr(n.v)
      if (v === null || (v !== undefined && typeof v !== "object" && typeof v !== "function")) return v
      const s = ctx.saved && Object.hasOwn(ctx.saved, n.v) ? ctx.saved[n.v] : undefined
      if (s && (ctx.depth ?? 0) < 8) return evaluate(parseExpr(s), {...ctx, depth: (ctx.depth ?? 0) + 1})
      throw new Missing(`'${n.v}' missing on this curve`)
    }
    case "neg": return map1(evaluate(n.a, ctx), v => -v)
    case "bin": {
      const a = evaluate(n.a, ctx), b = evaluate(n.b, ctx)
      switch (n.op) {
        case "+": return map2(a, b, (x, y) => x + y)
        case "-": return map2(a, b, (x, y) => x - y)
        case "*": return map2(a, b, (x, y) => x * y)
        case "/": return map2(a, b, (x, y) => x / y)
        case "^": return map2(a, b, (x, y) => x ** y)
      }
      throw new Missing("bad operator")
    }
    case "call": {
      const a = n.args.map(x => evaluate(x, ctx))
      switch (n.f) {
        case "abs": return map1(a[0], Math.abs)
        case "log10": return map1(a[0], v => v > 0 ? Math.log10(v) : NaN)
        case "ln": return map1(a[0], v => v > 0 ? Math.log(v) : NaN)
        case "exp": return map1(a[0], Math.exp)
        case "sqrt": return map1(a[0], v => v >= 0 ? Math.sqrt(v) : NaN)
        case "min": return a.length === 2 ? map2(a[0], a[1], Math.min) : reduceArr(a[0], "min")
        case "max": return a.length === 2 ? map2(a[0], a[1], Math.max) : reduceArr(a[0], "max")
        case "mean": return reduceArr(a[0], "mean")
        case "smooth": {
          if (!isArr(a[0])) throw new Missing("smooth needs a curve")
          return smooth(a[0], typeof a[1] === "number" ? a[1] : 5)
        }
        case "sg": {
          const x = ctx.array(ctx.xname)
          if (!isArr(a[0]) || !x || x.length !== a[0].length) throw new Missing("sg needs a curve")
          return savgol(x, a[0], typeof a[1] === "number" ? a[1] : 7)
        }
      }
      throw new Missing(`unknown function ${n.f}`)
    }
    case "deriv": {
      const y = evaluate(n.y, ctx), x = evaluate(n.x, ctx)
      if (!isArr(y) || !isArr(x)) throw new Missing("d(y)/d(x) needs curves")
      return gradient(y, x)
    }
    case "index": {
      const idx = n.idx
      if (idx.k === "ref") {
        const o = ctx.other?.(idx.field, idx.value)
        if (!o) throw new Missing(`no reference curve with ${idx.field}=${idx.value}`)
        const ref = evaluate(n.a, o)
        const here = evaluate(n.a, ctx)
        if (isArr(ref) && isArr(here)) {
          if (ref.length === here.length) return ref
          // align on x
          const xr = o.array(o.xname), xh = ctx.array(ctx.xname)
          if (!xr || !xh) throw new Missing("reference curve has no x")
          const pr = prepareCurve(xr, ref) // sorted once, not once per point
          return map1(xh, xv => interpAt(pr, xv))
        }
        return ref
      }
      const a = evaluate(n.a, ctx)
      if (!isArr(a)) return a
      switch (idx.k) {
        case "first": case "last": case "max": case "min": return reduceArr(a, idx.k)
        case "n": {
          const i = idx.n < 0 ? a.length + idx.n : idx.n
          if (i < 0 || i >= a.length) throw new Missing(`point ${idx.n} out of range`)
          return a[i]
        }
        case "at": {
          const xa = ctx.array(idx.field)
          if (!xa) throw new Missing(`'${idx.field}' missing on this curve`)
          const v = evaluate(idx.value, ctx)
          if (typeof v !== "number") throw new Missing("@x=value needs a number")
          return valueAt(xa, a, v)
        }
        case "arg": {
          const e = evaluate(idx.e, ctx)
          if (!isArr(e)) throw new Missing("argmax needs a curve")
          let best = -1
          for (let i = 0; i < e.length; i++) {
            if (!Number.isFinite(e[i])) continue
            if (best < 0 || (idx.f === "argmax" ? e[i] > e[best] : e[i] < e[best])) best = i
          }
          if (best < 0) throw new Missing("no finite points")
          return a[best]
        }
      }
    }
  }
  return null
}

// ------------------------------------------------------------------ units

export function unitOf(n: Node, unit: (name: string) => string): string {
  switch (n.k) {
    case "num": case "str": return ""
    case "name": return unit(n.v)
    case "neg": return unitOf(n.a, unit)
    case "index": return unitOf(n.a, unit)
    case "deriv": { const a = unitOf(n.y, unit), b = unitOf(n.x, unit); return a && b ? `${a}/${b}` : a || (b ? `1/${b}` : "") }
    case "call":
      if (["log10", "ln", "exp"].includes(n.f)) return ""
      if (n.f === "sqrt") { const u = unitOf(n.args[0], unit); return u ? `√${u}` : "" }
      return unitOf(n.args[0], unit)
    case "bin": {
      const a = unitOf(n.a, unit), b = unitOf(n.b, unit)
      if (n.op === "+" || n.op === "-") {
        if (a && b && a !== b) throw new LangError(`unit mismatch: ${a} and ${b}`, n.at)
        return a || b
      }
      if (n.op === "*") return a && b ? `${a}·${b}` : a || b
      if (n.op === "/") {
        if (a === b) return ""
        return a && b ? `${a}/${b}` : a || (b ? `1/${b}` : "")
      }
      return ""
    }
  }
}

/** Expression → readable label, e.g. 100*(Id-Id[first])/Id[first] → "Id drift (%)". */
export function label(src: string, unit: string): string {
  const s = src.replace(/\s+/g, "")
  const m = s.match(/^100\*\((\w+)-\1\[(first|0)\]\)\/\1\[(first|0)\]$/)
  if (m) return `${m[1]} drift (%)`
  const d = s.match(/^d\((\w+)\)\/d\((\w+)\)$/)
  if (d) return `d${d[1]}/d${d[2]}${unit ? ` (${unit})` : ""}`
  return unit ? `${src} (${unit})` : src
}
