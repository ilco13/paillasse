// A small Excel (.xlsx) writer: sheets of numbers, texts and booleans, a bold frozen header row,
// column widths from the content. An .xlsx file is a zip of XML parts; the zip is written here
// (deflated with the browser's CompressionStream when it has one, stored otherwise), so no
// library is needed. Excel's limits are kept: 1 048 576 rows and 16 384 columns per sheet,
// 31 characters per sheet name.

export type Cell = number | string | boolean | null | undefined
export interface Sheet { name: string; columns: string[]; rows: Cell[][]; note?: string }

export const MAX_ROWS = 1_048_576
export const MAX_COLS = 16_384

const enc = new TextEncoder()

function esc(s: string): string {
  // XML 1.0 forbids most control characters, even escaped
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function colName(i: number): string {
  let s = ""
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s
  return s
}

/** Sheet names: unique, at most 31 characters, none of []:*?/\ . */
export function sheetNames(names: string[]): string[] {
  const used = new Set<string>()
  return names.map(n => {
    let base = (n.replace(/[[\]:*?/\\]/g, " ").trim() || "Sheet").slice(0, 31)
    let name = base, k = 2
    while (used.has(name.toLowerCase())) { const suf = ` (${k++})`; name = base.slice(0, 31 - suf.length) + suf }
    used.add(name.toLowerCase())
    return name
  })
}

function cellXml(ref: string, v: Cell, style = 0): string {
  const s = style ? ` s="${style}"` : ""
  if (v === null || v === undefined) return ""
  if (typeof v === "number") return Number.isFinite(v) ? `<c r="${ref}"${s}><v>${v}</v></c>` : ""
  if (typeof v === "boolean") return `<c r="${ref}" t="b"${s}><v>${v ? 1 : 0}</v></c>`
  const t = String(v)
  if (!t) return ""
  return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${esc(t.slice(0, 32767))}</t></is></c>`
}

function sheetXml(sh: Sheet): string {
  const cols = sh.columns.slice(0, MAX_COLS)
  const letters = cols.map((_, i) => colName(i))
  const width = cols.map(c => Math.min(60, Math.max(8, String(c).length + 2)))
  for (const r of sh.rows.slice(0, 200)) r.forEach((v, i) => {
    if (i < width.length) width[i] = Math.min(60, Math.max(width[i], typeof v === "number" ? 12 : String(v ?? "").length + 2))
  })
  const parts: string[] = [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`]
  if (cols.length) parts.push(`<cols>${width.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`)
  parts.push("<sheetData>")
  parts.push(`<row r="1">${cols.map((c, i) => cellXml(`${letters[i]}1`, c, 1)).join("")}</row>`)
  const n = Math.min(sh.rows.length, MAX_ROWS - 1)
  for (let r = 0; r < n; r++) {
    const row = sh.rows[r]
    let x = ""
    for (let i = 0; i < Math.min(row.length, cols.length); i++) x += cellXml(`${letters[i]}${r + 2}`, row[i])
    parts.push(`<row r="${r + 2}">${x}</row>`)
  }
  parts.push("</sheetData></worksheet>")
  return parts.join("")
}

/** The workbook's bytes. */
export async function xlsx(sheets: Sheet[]): Promise<Uint8Array> {
  if (!sheets.length) sheets = [{name: "Sheet", columns: [], rows: []}]
  const names = sheetNames(sheets.map(s => s.name))
  const files: [string, string][] = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)] as [string, string]),
  ]
  return zip(files.map(([n, t]) => [n, enc.encode(t)]))
}

// ------------------------------------------------------------------ zip

let crcTable: Uint32Array | null = null
export function crc32(b: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0 }
  }
  let c = 0xffffffff
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

async function deflate(b: Uint8Array): Promise<Uint8Array | null> {
  const CS = (globalThis as any).CompressionStream
  if (!CS) return null
  try {
    const out = new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CS("deflate-raw")))
    return new Uint8Array(await out.arrayBuffer())
  } catch { return null }
}

/** A zip archive of the files (deflated when the browser can, stored otherwise). */
export async function zip(files: [string, Uint8Array][]): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const [name, data] of files) {
    const nm = enc.encode(name)
    const crc = crc32(data)
    const z = await deflate(data)
    const method = z && z.length < data.length ? 8 : 0
    const body = method ? z! : data
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true) // UTF-8 names
    local.setUint16(8, method, true); local.setUint16(10, 0, true); local.setUint16(12, 0x21, true) // 1980-01-01
    local.setUint32(14, crc, true); local.setUint32(18, body.length, true); local.setUint32(22, data.length, true)
    local.setUint16(26, nm.length, true); local.setUint16(28, 0, true)
    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true)
    cen.setUint16(10, method, true); cen.setUint16(12, 0, true); cen.setUint16(14, 0x21, true)
    cen.setUint32(16, crc, true); cen.setUint32(20, body.length, true); cen.setUint32(24, data.length, true)
    cen.setUint16(28, nm.length, true); cen.setUint32(42, offset, true)
    chunks.push(new Uint8Array(local.buffer), nm, body)
    central.push(new Uint8Array(cen.buffer), nm)
    offset += 30 + nm.length + body.length
  }
  const cdSize = central.reduce((t, c) => t + c.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true)
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true)
  const all = [...chunks, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((t, c) => t + c.length, 0))
  let o = 0
  for (const c of all) { out.set(c, o); o += c.length }
  return out
}

/** A CSV cell. A text that Excel would read as a formula (=, +, -, @ first, and not a number) gets a
 * leading quote, so a value typed in the database never runs when the file is opened. */
export const csvCell = (v: any) => {
  let s = v === null || v === undefined ? "" : String(v)
  if (/^[=+\-@\t\r]/.test(s) && !(typeof v === "number" || /^[+-]?(\d|\.\d)/.test(s) && Number.isFinite(Number(s)))) s = "'" + s
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
