// Server access: REST for catalogue, data and analyses; WebSocket for command sync.
import {diff} from "./history.ts"

export class ApiError extends Error {
  status: number
  constructor(msg: string, status: number) { super(msg); this.status = status }
}

export const jobs = {running: 0, listeners: new Set<() => void>(), names: new Map<number, string>()}
let jobSeq = 0

function jobStart(name: string): number {
  const id = ++jobSeq
  jobs.running++; jobs.names.set(id, name)
  jobs.listeners.forEach(f => f())
  return id
}
function jobEnd(id: number) {
  jobs.running--; jobs.names.delete(id)
  jobs.listeners.forEach(f => f())
}

export async function api<T = any>(path: string, body?: unknown, opts: {method?: string; job?: string} = {}): Promise<T> {
  const id = opts.job ? jobStart(opts.job) : 0
  try {
    const r = await fetch("api/" + path, {
      method: opts.method ?? (body === undefined ? "GET" : "POST"),
      headers: body === undefined || body instanceof FormData ? {} : {"Content-Type": "application/json"},
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    })
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`
      try { const j = await r.json(); msg = j.error || j.detail || msg } catch { /* not json */ }
      throw new ApiError(msg, r.status)
    }
    const ct = r.headers.get("content-type") || ""
    if (ct.includes("json")) return await r.json()
    return (await r.blob()) as unknown as T
  } finally {
    if (id) jobEnd(id)
  }
}

/** Arrays: uint32 header length, JSON index [[curve, name, offset, n]], then float64 values. */
export async function fetchArrays(session: string, ids: string[]): Promise<Map<string, Record<string, Float64Array>>> {
  const out = new Map<string, Record<string, Float64Array>>()
  for (let i = 0; i < ids.length; i += 2000) {
    const id = jobStart("arrays")
    try {
      const r = await fetch(`api/ws/${session}/arrays`, {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({ids: ids.slice(i, i + 2000)})})
      if (!r.ok) throw new ApiError(`arrays: ${r.status}`, r.status)
      const buf = await r.arrayBuffer()
      const hl = new DataView(buf).getUint32(0, true)
      const index = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl))) as [string, string, number, number][]
      const base = 4 + hl
      const all = new Float64Array(buf, base, (buf.byteLength - base) / 8)
      for (const [cid, name, off, n] of index) {
        const rec = out.get(cid) ?? {}
        rec[name] = all.slice(off, off + n)
        out.set(cid, rec)
      }
    } finally { jobEnd(id) }
  }
  return out
}

// ------------------------------------------------------------------ command sync over WebSocket

export type SyncState = "saved" | "syncing" | "offline" | "readonly" | "none"

export interface SyncDeps {
  session: () => string | null
  key: () => string | null // owner/name, for the local pending queue
  state: () => unknown // doc, layout
  history?: {
    delta: () => unknown | null // the part of the undo history not stored yet
    saved: (delta: any, stored: boolean) => void // the server stored it (or refused it: resend all)
    unsaved: () => void // the server may have lost it: resend all
  }
  reopen: () => Promise<void> // server restarted: reopen the workspace with the same session id
  onState: (s: SyncState, pending: number, msg?: string) => void
}

interface Pending { seq: number; commands: any[] }

interface Sent { ref: unknown; ver: number }

export class Sync {
  ws: WebSocket | null = null
  deps: SyncDeps
  seq = 0
  acked = 0
  queue: any[] = []
  timer: number | null = null
  retry = 1000
  readonly = false
  connected = false
  stateDirty = false
  private inflight: {history: unknown | null}[] = [] // syncs sent, waiting for their ack (in order)

  constructor(deps: SyncDeps) {
    this.deps = deps
    this.connect()
    setInterval(() => this.send({type: "ping", session: this.deps.session()}), 20000)
  }

  private storeKey() { const k = this.deps.key(); return k ? `paillasse:pending:${k}` : null }

  /** Restore commands the browser still holds (e.g. the server crashed before writing them back). */
  restore(serverSeq: number) {
    this.seq = serverSeq
    this.acked = serverSeq
    this.queue = []
    this.sent.clear()  // another workspace (or the same, reopened): its state is sent whole
    const k = this.storeKey()
    if (!k) return
    const raw = localStorage.getItem(k)
    if (!raw) return
    try {
      const p = JSON.parse(raw) as Pending
      this.queue = p.commands.filter(c => c.seq > serverSeq)
      if (this.queue.length) this.seq = Math.max(serverSeq, ...this.queue.map(c => c.seq))
    } catch { /* ignore */ }
    if (this.queue.length) this.schedule(10)
  }

  push(cmd: any) {
    if (this.readonly) return
    cmd.seq = ++this.seq
    this.queue.push(cmd)
    this.persist()
    this.schedule()
  }

  /** Layout or view change: saved with the workspace, never an undo step. */
  touchState() {
    if (this.readonly) return
    this.stateDirty = true
    this.schedule(800)
  }

  private persist() {
    const k = this.storeKey()
    if (k) localStorage.setItem(k, JSON.stringify({seq: this.seq, commands: this.queue}))
  }

  schedule(ms = 250) {
    if (this.timer) return
    this.timer = window.setTimeout(() => { this.timer = null; this.flush() }, ms)
  }

  flush() {
    const session = this.deps.session()
    if (!session || this.readonly) return
    if (!this.queue.length && !this.stateDirty) { this.report(); return }
    if (!this.connected) { this.report(); return }
    this.stateDirty = false
    const history = this.deps.history?.delta() ?? null
    const m: any = {type: "sync", session, seq: this.seq, commands: this.queue}
    if (history) m.history = history
    // only the parts of the state that changed since the last sync (the document is replaced, never
    // mutated, on every change: an unchanged part is the same object). A part the server already
    // holds goes as a patch on the version it has (the diff skips shared parts by reference, so
    // its cost follows the change); a new part, or a large change, goes whole.
    const parts: string[] = []
    const patches: string[] = []
    const versions: Record<string, number> = {}
    const sentNow: [string, Sent][] = []
    for (const [k, v] of Object.entries(this.deps.state() as Record<string, unknown>)) {
      const last = this.sent.get(k)
      if (last && last.ref === v) continue
      if (last && typeof v === "object" && v !== null && typeof last.ref === "object" && last.ref !== null) {
        const ops = diff(last.ref, v).fwd
        if (!ops.length) { sentNow.push([k, {ref: v, ver: last.ver}]); continue }
        const pj = JSON.stringify(ops)
        if (ops.length <= 2000 && pj.length <= 200_000) {
          patches.push(`${JSON.stringify(k)}:{"from":${last.ver},"ops":${pj}}`)
          this.patchBytes += pj.length
          sentNow.push([k, {ref: v, ver: last.ver + 1}])
          continue
        }
      }
      const ver = (last?.ver ?? 0) + 1
      parts.push(`${JSON.stringify(k)}:${JSON.stringify(v)}`)
      versions[k] = ver
      sentNow.push([k, {ref: v, ver}])
    }
    if (parts.length) m.versions = versions
    const raw = JSON.stringify(m)
    const extra = [parts.length ? `"state":{${parts.join(",")}}` : "", patches.length ? `"patch":{${patches.join(",")}}` : ""].filter(Boolean)
    const msg = extra.length ? `${raw.slice(0, -1)},${extra.join(",")}}` : raw
    if (!this.sendRaw(msg)) { if (history) this.deps.history?.unsaved(); this.stateDirty = true; return }
    for (const [k, v] of sentNow) this.sent.set(k, v)
    this.stateBytes += msg.length
    this.inflight.push({history})
    this.report()
  }

  /** State parts as last sent, with the version the server holds; cleared when a sync may be
   * lost or a patch was refused, so the next one sends everything whole. */
  private sent = new Map<string, Sent>()
  /** Bytes of state patches sent (for tests). */
  patchBytes = 0
  /** Bytes of sync messages sent (for tests and the status bar's tooltip). */
  stateBytes = 0
  resendState() { this.sent.clear(); this.stateDirty = true }

  private sendRaw(msg: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    this.ws.send(msg)
    return true
  }

  private report(msg?: string) {
    if (this.readonly) return this.deps.onState("readonly", 0)
    if (!this.deps.session()) return this.deps.onState("none", 0)
    if (!this.connected) return this.deps.onState("offline", this.queue.length, msg ?? `retrying in ${Math.round(this.retry / 1000)} s`)
    this.deps.onState(this.queue.length || this.stateDirty ? "syncing" : "saved", this.queue.length)
  }

  private send(m: any): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(m))
    return true
  }

  /** Syncs that will get no ack: their history is sent again. */
  private lost() {
    if (this.inflight.some(f => f.history)) this.deps.history?.unsaved()
    this.inflight = []
    this.sent.clear()
  }

  private connect() {
    const url = location.href.replace(/^http/, "ws").replace(/[#?].*$/, "").replace(/\/[^/]*$/, "/") + "ws"
    const ws = new WebSocket(url)
    this.ws = ws
    ws.onopen = () => { this.connected = true; this.retry = 1000; this.report(); this.schedule(10) }
    ws.onclose = () => {
      this.connected = false
      if (this.inflight.length) { this.lost(); this.stateDirty = true }
      this.report()
      setTimeout(() => this.connect(), this.retry)
      this.retry = Math.min(this.retry * 2, 10000)
    }
    ws.onmessage = async ev => {
      const m = JSON.parse(ev.data)
      if (m.type === "ack") {
        const f = this.inflight.shift()
        if (f?.history) this.deps.history?.saved(f.history, m.history !== false)
        if (m.history === false || m.state === false) { this.resendState(); this.schedule(10) }
        this.acked = m.seq
        this.queue = this.queue.filter(c => c.seq > m.seq)
        this.persist()
        this.report()
        if (this.queue.length) this.schedule()
      } else if (m.type === "error" && m.code === "bad-sync") {
        this.lost()
        this.deps.onState("offline", this.queue.length, `the workspace refused a change: ${m.message ?? ""}`)
      } else if (m.type === "error" && m.code === "no-session") {
        this.lost()
        this.deps.onState("offline", this.queue.length, "server restarted: reopening the workspace")
        try { await this.deps.reopen(); this.resendState(); this.schedule(10) } catch (e) { this.report(String(e)) }
      } else if (m.type === "error" && m.code === "readonly") {
        this.inflight = []
        this.readonly = true
        this.report()
      }
    }
  }
}
