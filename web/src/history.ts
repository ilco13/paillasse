// Undo history as differences: each step keeps what its command changed (a forward and a
// backward patch), never a copy of the document. Patches are plain JSON, so the history is
// saved to the workspace a step at a time and has no length limit.
//
// A patch is a list of operations on paths into the document:
//   {p: path, v: value}  set (creating missing parents)
//   {p: path, d: 1}      delete an object key
//   {p: path, t: n}      truncate an array to n items
// Applying a patch never changes the document it is given: the containers on each path are
// copied and the rest is shared, so documents held by the UI or by other history entries stay
// valid.

export type Path = (string | number)[]
export type Op = {p: Path; v: unknown} | {p: Path; d: 1} | {p: Path; t: number}
export type Patch = Op[]
export interface Step { label: string; fwd: Patch; back: Patch }

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x)

/** Present in JSON: undefined values and functions are absent, like after a save and reload. */
const present = (x: unknown) => x !== undefined && typeof x !== "function"

/** The forward (a → b) and backward (b → a) patches between two documents. */
export function diff(a: unknown, b: unknown): {fwd: Patch; back: Patch} {
  const fwd: Patch = [], back: Patch = []
  walk(a, b, [], fwd, back)
  return {fwd, back}
}

function walk(a: unknown, b: unknown, p: Path, fwd: Patch, back: Patch) {
  if (a === b) return
  if (isObj(a) && isObj(b)) {
    for (const k of Object.keys(a)) {
      if (!present(a[k])) continue
      if (!present(b[k])) { fwd.push({p: [...p, k], d: 1}); back.push({p: [...p, k], v: a[k]}) }
      else walk(a[k], b[k], [...p, k], fwd, back)
    }
    for (const k of Object.keys(b)) {
      if (present(b[k]) && !present(a[k])) { fwd.push({p: [...p, k], v: b[k]}); back.push({p: [...p, k], d: 1}) }
    }
    return
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.min(a.length, b.length)
    // items common to both lengths are compared one by one (appends and removals at the end
    // stay small); an array whose common items mostly changed is replaced whole
    const f: Patch = [], k: Patch = []
    for (let i = 0; i < n; i++) walk(a[i], b[i], [...p, i], f, k)
    if (f.length > 1 && f.length >= n / 2) { fwd.push({p, v: b}); back.push({p, v: a}); return }
    fwd.push(...f); back.push(...k)
    if (b.length > n) { for (let i = n; i < b.length; i++) fwd.push({p: [...p, i], v: b[i]}); back.push({p, t: n}) }
    if (a.length > n) { fwd.push({p, t: n}); for (let i = n; i < a.length; i++) back.push({p: [...p, i], v: a[i]}) }
    return
  }
  if (typeof a === "number" && typeof b === "number" && Object.is(a, b)) return
  fwd.push({p, v: b}); back.push({p, v: a})
}

/** A new document with the patch applied; `doc` is not changed. Values are copied in, so the
 * document never shares objects with the history. */
export function apply<T>(doc: T, patch: Patch): T {
  if (!patch.length) return doc
  const copied = new Set<unknown>()
  const own = (x: any) => {
    if (copied.has(x)) return x
    const c = Array.isArray(x) ? x.slice() : {...x}
    copied.add(c)
    return c
  }
  const holder: any = {r: own(doc)} // the root is a key like any other
  for (const op of patch) {
    const path = ["r", ...op.p]
    let node = holder
    for (let i = 0; i < path.length - 1; i++) {
      const k = path[i] as any
      const next = node[k]
      const child = next === null || typeof next !== "object" ? (typeof path[i + 1] === "number" ? [] : {}) : own(next)
      node[k] = child
      node = child
    }
    const last = path[path.length - 1] as any
    if ("v" in op) node[last] = structuredClone(op.v)
    else if ("d" in op) { if (Array.isArray(node)) throw new Error("bad patch: delete in an array"); delete node[last] }
    else {
      const arr = node[last]
      if (!Array.isArray(arr)) throw new Error("bad patch: truncate on something that is not an array")
      node[last] = own(arr); node[last].length = op.t
    }
  }
  return holder.r
}

/** A step from the document before a command and the one after; null when nothing changed. */
export function step(label: string, before: unknown, after: unknown): Step | null {
  const {fwd, back} = diff(before, after)
  return fwd.length ? {label, fwd: structuredClone(fwd), back: structuredClone(back)} : null
}

/** Is this a well-formed step (as read back from a workspace)? */
export function isStep(s: any): s is Step {
  const ok = (p: any) => Array.isArray(p) && p.every((o: any) => o && Array.isArray(o.p)
    && o.p.every((k: any) => typeof k === "string" || typeof k === "number")
    && (("v" in o) || o.d === 1 || (Number.isInteger(o.t) && o.t >= 0)))
  return !!s && typeof s.label === "string" && ok(s.fwd) && ok(s.back)
}
