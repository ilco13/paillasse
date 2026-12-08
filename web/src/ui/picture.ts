// Pictures of a window (Edit › Copy graph, File › Export graph as SVG / PNG): one SVG with every
// plot of the window at its place on screen (panels side by side), drawn by BokehJS's SVG backend.
// The PNG is that SVG rasterised at the resolution set in Edit › Preferences, so it stays sharp at
// any dpi, and it carries its dpi (pHYs chunk) so Office pastes it at its true size.

import type {Plot} from "../graphs/adapter.ts"
import type {Scene} from "../graphs/adapter.ts"
import {prefs} from "../prefs.ts"

export interface PicturePart { plot: Plot; label?: string; /** every point, built for the picture's theme */ scene?: Scene }

const NS = "http://www.w3.org/2000/svg"

/** One SVG document for the parts, laid out as on screen. Null when nothing is visible. */
export async function composeSvg(parts: PicturePart[]): Promise<{svg: string; width: number; height: number} | null> {
  const light = prefs.export.theme === "light", transparent = prefs.export.background === "transparent"
  const placed: {x: number; y: number; w: number; h: number; inner: string; label?: string}[] = []
  for (const p of parts) {
    const r = p.plot.el.getBoundingClientRect()
    const s = await p.plot.svg({light, transparent, scene: p.scene})
    if (!s) continue
    placed.push({x: r.left, y: r.top, w: s.width || r.width, h: s.height || r.height, inner: s.svg, label: p.label})
  }
  if (!placed.length) return null
  const LABEL = 18
  const x0 = Math.min(...placed.map(p => p.x)), y0 = Math.min(...placed.map(p => p.y - (p.label ? LABEL : 0)))
  const W = Math.ceil(Math.max(...placed.map(p => p.x + p.w)) - x0), H = Math.ceil(Math.max(...placed.map(p => p.y + p.h)) - y0)
  const outW = prefs.export.width > 0 ? prefs.export.width : W
  const outH = Math.round(H * outW / W)
  const doc = document.implementation.createDocument(NS, "svg", null)
  const root = doc.documentElement
  root.setAttribute("xmlns", NS)
  root.setAttribute("width", String(outW))
  root.setAttribute("height", String(outH))
  root.setAttribute("viewBox", `0 0 ${W} ${H}`)
  if (!transparent) {
    const bg = doc.createElementNS(NS, "rect")
    for (const [k, v] of Object.entries({x: "0", y: "0", width: String(W), height: String(H), fill: light || !document.documentElement.classList.contains("dark") ? "#ffffff" : "#1e2127"})) bg.setAttribute(k, v)
    root.append(bg)
  }
  const parser = new DOMParser()
  for (const p of placed) {
    const inner = parser.parseFromString(p.inner, "image/svg+xml").documentElement
    if (inner.nodeName !== "svg") continue
    const g = doc.importNode(inner, true) as Element
    g.setAttribute("x", String(Math.round(p.x - x0)))
    g.setAttribute("y", String(Math.round(p.y - y0)))
    g.setAttribute("width", String(Math.round(p.w)))
    g.setAttribute("height", String(Math.round(p.h)))
    if (p.label) {
      const t = doc.createElementNS(NS, "text")
      t.setAttribute("x", String(Math.round(p.x - x0 + p.w / 2)))
      t.setAttribute("y", String(Math.round(p.y - y0 - 5)))
      t.setAttribute("text-anchor", "middle")
      t.setAttribute("font-family", "Segoe UI, Arial, sans-serif")
      t.setAttribute("font-size", "12")
      t.setAttribute("fill", light || !document.documentElement.classList.contains("dark") ? "#1d2330" : "#d7dae0")
      t.textContent = p.label
      root.append(t)
    }
    root.append(g)
  }
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}`
  return {svg, width: outW, height: outH}
}

/** The SVG rasterised at the preferences' dpi (96 dpi = one pixel per screen pixel). */
export async function svgToPng(pic: {svg: string; width: number; height: number}): Promise<Blob> {
  const scale = prefs.export.dpi / 96
  const url = URL.createObjectURL(new Blob([pic.svg], {type: "image/svg+xml"}))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const c = document.createElement("canvas")
    c.width = Math.max(1, Math.round(pic.width * scale))
    c.height = Math.max(1, Math.round(pic.height * scale))
    const ctx = c.getContext("2d")!
    ctx.drawImage(img, 0, 0, c.width, c.height)
    const png = await new Promise<Blob>((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error("no PNG")), "image/png"))
    return withDpi(png, prefs.export.dpi)
  } finally { URL.revokeObjectURL(url) }
}

// ------------------------------------------------------------------ PNG pHYs chunk (dpi)

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 }
  return t
})()
function crc32(b: Uint8Array) { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }

/** Insert (or replace) the pHYs chunk so that the PNG says its resolution. */
export async function withDpi(png: Blob, dpi: number): Promise<Blob> {
  const b = new Uint8Array(await png.arrayBuffer())
  if (b.length < 33 || b[12] !== 0x49 || b[13] !== 0x48) return png // not IHDR first: leave it
  const ppm = Math.round(dpi / 0.0254)
  const chunk = new Uint8Array(21)
  const dv = new DataView(chunk.buffer)
  dv.setUint32(0, 9)
  chunk.set([0x70, 0x48, 0x59, 0x73], 4) // "pHYs"
  dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1 // metre
  dv.setUint32(17, crc32(chunk.subarray(4, 17)))
  // drop an existing pHYs, then put ours right after IHDR (8 + 25 bytes)
  const parts: Uint8Array[] = [b.subarray(0, 33), chunk]
  let i = 33
  while (i + 8 <= b.length) {
    const len = new DataView(b.buffer, b.byteOffset + i).getUint32(0)
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8))
    if (type !== "pHYs") parts.push(b.subarray(i, i + 12 + len))
    i += 12 + len
  }
  return new Blob(parts as BlobPart[], {type: "image/png"})
}

/** Read back the dpi of a PNG (tests, and the e2e check). */
export function pngDpi(b: Uint8Array): number | null {
  let i = 8
  while (i + 8 <= b.length) {
    const dv = new DataView(b.buffer, b.byteOffset + i)
    const len = dv.getUint32(0)
    if (String.fromCharCode(...b.subarray(i + 4, i + 8)) === "pHYs") return Math.round(new DataView(b.buffer, b.byteOffset + i + 8).getUint32(0) * 0.0254)
    i += 12 + len
  }
  return null
}

/** Copy the picture: PNG and/or SVG, as the preferences say. The clipboard write starts at once
 * (inside the click or key press that asked for it); the picture is drawn while it waits. */
export async function copyPicture(make: () => Promise<{svg: string; width: number; height: number} | null>): Promise<void> {
  const mode = prefs.export.clipboard
  const pic = make().then(p => { if (!p) throw new Error("nothing to copy: the window shows no plot"); return p })
  const CI: any = (globalThis as any).ClipboardItem
  const svgOk = !!CI?.supports?.("image/svg+xml")
  const items: Record<string, Promise<Blob>> = {}
  if (mode !== "svg" || !svgOk) items["image/png"] = pic.then(svgToPng)
  if (mode !== "png" && svgOk) items["image/svg+xml"] = pic.then(p => new Blob([p.svg], {type: "image/svg+xml"}))
  if (mode === "svg") items["text/plain"] = pic.then(p => new Blob([p.svg], {type: "text/plain"}))
  await navigator.clipboard.write([new CI(items)])
}

