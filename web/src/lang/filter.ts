// Filters (Filter field, data browser search, Secondary parameter) and Group by.
//   lot=A wafer=1-3 L<0.1 Vd=0.1 Id(Vg)      terms separated by spaces: AND
//   attr!=v, attr<v, attr>=v, ranges wafer=1-3, lists Vd in (0.1, 5), or / not / parentheses
//   free words match measurement names, devices and other text attributes

import {LangError} from "./expr.ts"

export type Filter =
  | {k: "all"}
  | {k: "and" | "or"; items: Filter[]}
  | {k: "not"; a: Filter}
  | {k: "cmp"; field: string; op: string; value: string | number}
  | {k: "range"; field: string; lo: number; hi: number}
  | {k: "in"; field: string; values: (string | number)[]}
  | {k: "word"; v: string}

type Tok = {v: string; at: number; kind: "word" | "op" | "paren"}

function lex(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === "(" || c === ")" || c === ",") { out.push({v: c, at: i, kind: "paren"}); i++; continue }
    const two = src.slice(i, i + 2)
    if (["<=", ">=", "!=", "=="].includes(two)) { out.push({v: two, at: i, kind: "op"}); i += 2; continue }
    if ("=<>".includes(c)) { out.push({v: c, at: i, kind: "op"}); i++; continue }
    if (c === '"' || c === "'") {
      const j = src.indexOf(c, i + 1)
      if (j < 0) throw new LangError("unterminated string", i)
      out.push({v: src.slice(i + 1, j), at: i, kind: "word"}); i = j + 1; continue
    }
    // a word: anything up to a space, operator or comma; parentheses are kept inside words
    // like Id(Vg) when they directly follow letters
    let j = i, depth = 0
    while (j < src.length) {
      const d = src[j]
      if (/\s/.test(d) || d === ",") break
      if ("=<>!".includes(d) && depth === 0) break
      if (d === "(") { if (j === i) break; depth++ }
      if (d === ")") { if (depth === 0) break; depth-- }
      j++
    }
    if (j === i) throw new LangError(`unexpected '${c}'`, i)
    out.push({v: src.slice(i, j), at: i, kind: "word"})
    i = j
  }
  return out
}

function lit(s: string): string | number {
  const n = Number(s)
  return s.trim() !== "" && Number.isFinite(n) ? n : s
}

export function parseFilter(src: string): Filter {
  const toks = lex(src)
  let p = 0
  const peek = () => toks[p]
  function orExpr(): Filter {
    const items = [andExpr()]
    while (peek() && peek().kind === "word" && peek().v.toLowerCase() === "or") { p++; items.push(andExpr()) }
    return items.length === 1 ? items[0] : {k: "or", items}
  }
  function andExpr(): Filter {
    const items: Filter[] = []
    while (peek() && !(peek().kind === "paren" && peek().v === ")") && !(peek().kind === "word" && peek().v.toLowerCase() === "or")) {
      if (peek().kind === "word" && peek().v.toLowerCase() === "and") { p++; continue }
      items.push(term())
    }
    return items.length === 1 ? items[0] : items.length === 0 ? {k: "all"} : {k: "and", items}
  }
  function term(): Filter {
    const t = toks[p++]
    if (t.kind === "word" && t.v.toLowerCase() === "not") return {k: "not", a: term()}
    if (t.kind === "paren" && t.v === "(") {
      const f = orExpr()
      if (!peek() || peek().v !== ")") throw new LangError("missing ')'", t.at)
      p++
      return f
    }
    if (t.kind !== "word") throw new LangError(`unexpected '${t.v}'`, t.at)
    const nx = peek()
    if (nx && nx.kind === "op") {
      p++
      const v = toks[p++]
      if (!v || v.kind !== "word") throw new LangError(`expected a value after ${t.v}${nx.v}`, nx.at + nx.v.length)
      const op = nx.v === "==" ? "=" : nx.v
      // range a-b (numbers, with optional negative ends)
      const rm = v.v.match(/^(-?\d*\.?\d+(?:e[-+]?\d+)?)-(-?\d*\.?\d+(?:e[-+]?\d+)?)$/i)
      if (op === "=" && rm) return {k: "range", field: t.v, lo: Number(rm[1]), hi: Number(rm[2])}
      if (op === "=" && v.v.includes(",")) return {k: "in", field: t.v, values: v.v.split(",").map(lit)}
      // a=b,c via commas lexed separately
      if (op === "=" && peek() && peek().v === ",") {
        const values = [lit(v.v)]
        while (peek() && peek().v === ",") { p++; values.push(lit(toks[p++].v)) }
        return {k: "in", field: t.v, values}
      }
      return {k: "cmp", field: t.v, op, value: lit(v.v)}
    }
    if (nx && nx.kind === "word" && nx.v.toLowerCase() === "in") {
      p++
      const o = toks[p++]
      if (!o || o.v !== "(") throw new LangError("expected '(' after in", nx.at)
      const values: (string | number)[] = []
      while (peek() && peek().v !== ")") {
        if (peek().v === ",") { p++; continue }
        values.push(lit(toks[p++].v))
      }
      if (!peek()) throw new LangError("missing ')'", o.at)
      p++
      return {k: "in", field: t.v, values}
    }
    return {k: "word", v: t.v}
  }
  const f = orExpr()
  if (p < toks.length) throw new LangError(`unexpected '${toks[p].v}'`, toks[p].at)
  return f
}

export type AttrGet = (field: string) => unknown

function eqv(a: unknown, b: string | number): boolean {
  if (a === undefined || a === null) return false
  if (typeof b === "number") {
    const n = typeof a === "number" ? a : Number(a)
    return Number.isFinite(n) && Math.abs(n - b) <= 1e-9 * Math.max(1, Math.abs(b))
  }
  const s = String(a).toLowerCase(), t = b.toLowerCase()
  if (t.includes("*")) {
    const re = new RegExp("^" + t.split("*").map(x => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$")
    return re.test(s)
  }
  return s === t
}

export const WORD_FIELDS = ["meas", "device", "test_plan", "lot", "type", "release"]

/** Equality, where a curve's tags (a comma-separated list) match any one of them. */
function eqf(field: string, a: any, v: string | number): boolean {
  if (field.toLowerCase() === "tag" && typeof a === "string" && a.includes(",")) return a.split(",").some(t => eqv(t, v))
  return eqv(a, v)
}

export function matches(f: Filter, get: AttrGet): boolean {
  switch (f.k) {
    case "all": return true
    case "and": return f.items.every(x => matches(x, get))
    case "or": return f.items.some(x => matches(x, get))
    case "not": return !matches(f.a, get)
    case "word": {
      const w = f.v.toLowerCase()
      return WORD_FIELDS.some(k => { const v = get(k); return v !== undefined && String(v).toLowerCase().includes(w) })
    }
    case "in": return f.values.some(v => eqf(f.field, get(f.field), v))
    case "range": {
      const v = Number(get(f.field))
      return Number.isFinite(v) && v >= f.lo - 1e-12 && v <= f.hi + 1e-12
    }
    case "cmp": {
      const a = get(f.field)
      if (f.op === "=") return eqf(f.field, a, f.value)
      if (f.op === "!=") return !eqf(f.field, a, f.value)
      const x = Number(a), y = Number(f.value)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false
      return f.op === "<" ? x < y : f.op === "<=" ? x <= y : f.op === ">" ? x > y : x >= y
    }
  }
}

export function filterFields(f: Filter, out = new Set<string>()): Set<string> {
  if (f.k === "and" || f.k === "or") f.items.forEach(x => filterFields(x, out))
  else if (f.k === "not") filterFields(f.a, out)
  else if (f.k === "cmp" || f.k === "range" || f.k === "in") out.add(f.field)
  return out
}

export function safeFilter(src: string): {f: Filter; error?: LangError} {
  try { return {f: src.trim() ? parseFilter(src) : {k: "all"}} } catch (e) {
    return {f: {k: "all"}, error: e instanceof LangError ? e : new LangError(String(e), 0)}
  }
}

// ------------------------------------------------------------------ Group by

export interface GroupBy { unit: string[]; groups: string[]; show: string[] }

export const STATS = ["all", "median", "mean", "mean±sd", "min-max"]

export function parseGroupBy(src: string): GroupBy {
  const out: GroupBy = {unit: [], groups: [], show: []}
  let s = src.trim()
  const si = s.search(/\bshow\b/)
  if (si >= 0) {
    out.show = s.slice(si + 4).split(",").map(x => x.trim()).filter(Boolean)
    for (const st of out.show) {
      if (!STATS.includes(st) && !/^p\d{1,2}-p\d{1,2}$/.test(st) && st !== "mean+-sd")
        throw new LangError(`unknown statistic '${st}' (all, median, mean, mean±sd, min-max, pNN-pNN)`, si + 5)
    }
    s = s.slice(0, si).trim()
  }
  const m = s.match(/^\(([^)]*)\)\s*,?\s*(.*)$/)
  if (m) {
    out.unit = m[1].split(",").map(x => x.trim()).filter(Boolean)
    s = m[2]
  } else if (s.includes("(")) throw new LangError("units go in one pair of parentheses at the start, e.g. (device, Vd), lot", s.indexOf("("))
  out.groups = s.split(",").map(x => x.trim()).filter(Boolean)
  for (const g of [...out.unit, ...out.groups]) if (!/^[A-Za-z_µ][\w.µ]*$/.test(g)) throw new LangError(`'${g}' is not a field name`, src.indexOf(g))
  return out
}

export function formatGroupBy(g: GroupBy): string {
  const parts: string[] = []
  if (g.unit.length) parts.push(`(${g.unit.join(", ")})`)
  parts.push(...g.groups)
  let s = parts.join(", ")
  if (g.show.length) s += ` show ${g.show.join(", ")}`
  return s
}
