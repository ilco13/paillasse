// Copy-on-write drafts for document commands. A command used to get a deep copy of the whole
// document (structuredClone), and the undo diff then walked all of it. A draft copies only what
// the command reads or writes: plain objects are copied one level at a time, when first
// reached; arrays are copied whole when first reached (they are small in a document); the rest
// of the document is shared with the previous version. `finish` returns the new document, which
// shares every untouched part with the base, so the undo diff and the freeze skip them by
// reference.
//
// A draft object is a Proxy over a fresh empty object (never over the frozen base, whose
// properties a Proxy could not report differently): reading, writing, deleting, `in`,
// Object.keys/entries, for…in, spread and JSON.stringify all behave as on a plain object.

import {diff, type Patch, type Path} from "./history.ts"

const isPlain = (x: unknown): x is Record<string, unknown> => {
  if (x === null || typeof x !== "object" || Array.isArray(x)) return false
  const p = Object.getPrototypeOf(x)
  return p === Object.prototype || p === null
}

interface State {
  base: Record<string, any>
  /** values read or written through the draft (children drafts, copied arrays, new values) */
  own: Map<string, any>
  deleted: Set<string>
  /** keys the command assigned (the others in `own` were only read) */
  writes: Set<string>
}

const states = new WeakMap<object, State>()

/** A copy of an array taken when a command first reaches it: plain objects inside become drafts
 * too, so an array of windows or layers does not deep-copy what it does not change. */
const copies = new WeakMap<object, unknown[]>() // copied array → the base array

function copyArray(a: unknown[]): unknown[] {
  const c = a.map(v => isPlain(v) ? makeDraft(v) : Array.isArray(v) ? copyArray(v) : v)
  copies.set(c, a)
  return c
}

function wrap(v: unknown): unknown {
  return isPlain(v) ? makeDraft(v) : Array.isArray(v) ? copyArray(v) : v
}

function makeDraft(base: Record<string, any>): Record<string, any> {
  const st: State = {base, own: new Map(), deleted: new Set(), writes: new Set()}
  const has = (k: string) => !st.deleted.has(k) && (st.own.has(k) || Object.prototype.hasOwnProperty.call(base, k))
  const keys = () => {
    const out = Object.keys(base).filter(k => !st.deleted.has(k))
    for (const k of st.own.keys()) if (!st.deleted.has(k) && !Object.prototype.hasOwnProperty.call(base, k)) out.push(k)
    return out
  }
  const proxy: Record<string, any> = new Proxy({}, {
    get(_t, k) {
      if (typeof k === "symbol") return (base as any)[k]
      if (st.deleted.has(k)) return undefined
      if (st.own.has(k)) return st.own.get(k)
      if (!Object.prototype.hasOwnProperty.call(base, k)) return (base as any)[k] // inherited (toString, …)
      const v = base[k]
      if (v === null || typeof v !== "object") return v
      const w = wrap(v)
      st.own.set(k, w)
      return w
    },
    set(_t, k, v) {
      if (typeof k === "symbol") return false
      st.own.set(k, v); st.deleted.delete(k); st.writes.add(k)
      return true
    },
    deleteProperty(_t, k) {
      if (typeof k === "symbol") return false
      if (has(k)) { st.deleted.add(k); st.own.delete(k); st.writes.delete(k) }
      return true
    },
    has(_t, k) { return typeof k === "string" ? has(k) : k in base },
    ownKeys() { return keys() },
    getOwnPropertyDescriptor(_t, k) {
      if (typeof k !== "string" || !has(k)) return undefined
      return {value: proxy[k], writable: true, enumerable: true, configurable: true}
    },
    defineProperty(_t, k, d) {
      if (typeof k === "symbol" || !("value" in d)) return false
      st.own.set(k, d.value); st.deleted.delete(k); st.writes.add(k)
      return true
    },
    getPrototypeOf() { return Object.getPrototypeOf(base) },
  })
  states.set(proxy, st)
  return proxy
}

/** A draft of `doc` for a command to change in place. */
export function draft<T extends object>(doc: T): T {
  return makeDraft(doc as any) as T
}

/** The new document, the undo patches (forward and backward, as history.diff would give them)
 * and the containers created for it (new, not yet frozen). Only what the command reached is
 * compared: the cost follows the change, not the document. */
export function finishWithPatch<T>(x: T): {doc: T; fwd: Patch; back: Patch; fresh: object[]} {
  const fwd: Patch = [], back: Patch = [], fresh: object[] = []
  const doc = fin(x, [], fwd, back, fresh) as T
  return {doc, fwd, back, fresh}
}

/** The plain value of a draft: unchanged parts are the base's own objects. */
export function finish<T>(x: T): T {
  return fin(x, [], [], [], []) as T
}

const present = (x: unknown) => x !== undefined && typeof x !== "function"
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

function sub(a: unknown, b: unknown, path: Path, fwd: Patch, back: Patch) {
  const d = diff(a, b)
  for (const op of d.fwd) fwd.push({...op, p: [...path, ...op.p]} as any)
  for (const op of d.back) back.push({...op, p: [...path, ...op.p]} as any)
}

function fin(x: unknown, path: Path, fwd: Patch, back: Patch, fresh: object[]): unknown {
  if (x === null || typeof x !== "object") return x
  const st = states.get(x)
  if (st) {
    const base = st.base
    const changes = new Map<string, unknown>()
    const removed: string[] = []
    for (const k of st.deleted) if (hasOwn(base, k) && present(base[k])) {
      removed.push(k)
      fwd.push({p: [...path, k], d: 1}); back.push({p: [...path, k], v: base[k]})
    }
    for (const [k, v] of st.own) {
      if (st.deleted.has(k)) continue
      const old = hasOwn(base, k) ? base[k] : undefined
      if (!st.writes.has(k)) { // only read: a child draft or a copied array, compared inside
        const f = fin(v, [...path, k], fwd, back, fresh)
        if (f !== old) changes.set(k, f)
        continue
      }
      const f = fin(v, [], [], [], fresh) // a written value: compared whole with what it replaces
      if (!present(f)) {
        if (present(old)) { removed.push(k); fwd.push({p: [...path, k], d: 1}); back.push({p: [...path, k], v: old}) }
        continue
      }
      if (!present(old)) { fwd.push({p: [...path, k], v: f}); back.push({p: [...path, k], d: 1}); changes.set(k, f); continue }
      const n = fwd.length
      sub(old, f, [...path, k], fwd, back)
      if (fwd.length > n) changes.set(k, f)
    }
    if (!changes.size && !removed.length) return base
    const out: Record<string, any> = {...base}
    for (const k of removed) delete out[k]
    for (const [k, v] of changes) out[k] = v
    fresh.push(out)
    return out
  }
  const orig = copies.get(x)
  if (orig) { // an array copied when first reached: kept as it was unless it changed
    const f = (x as unknown[]).map(v => fin(v, [], [], [], fresh))
    const n = fwd.length
    sub(orig, f, path, fwd, back)
    if (fwd.length === n) return orig
    fresh.push(f)
    return f
  }
  if (Array.isArray(x)) { const f = x.map(v => fin(v, [], [], [], fresh)); fresh.push(f); return f }
  if (isPlain(x)) { // a new object written by the command: it may hold drafts
    const out: Record<string, any> = {}
    for (const [k, v] of Object.entries(x)) out[k] = fin(v, [], [], [], fresh)
    fresh.push(out)
    return out
  }
  return x
}
