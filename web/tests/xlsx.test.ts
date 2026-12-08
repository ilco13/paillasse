// The Excel writer: a valid zip of the workbook parts, numbers as numbers, texts escaped,
// unique sheet names, the header frozen; checked by reading the archive back.
import {test} from "node:test"
import assert from "node:assert/strict"
import {writeFileSync, mkdtempSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {inflateRawSync} from "node:zlib"
import {crc32, sheetNames, xlsx} from "../src/xlsx.ts"

/** The files of a zip archive (reading the central directory). */
function unzip(b: Uint8Array): Map<string, string> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const end = b.length - 22
  assert.equal(dv.getUint32(end, true), 0x06054b50)
  const n = dv.getUint16(end + 10, true)
  let o = dv.getUint32(end + 16, true)
  const out = new Map<string, string>()
  for (let i = 0; i < n; i++) {
    assert.equal(dv.getUint32(o, true), 0x02014b50)
    const method = dv.getUint16(o + 10, true), crc = dv.getUint32(o + 16, true), csize = dv.getUint32(o + 20, true)
    const nlen = dv.getUint16(o + 28, true), off = dv.getUint32(o + 42, true)
    const name = new TextDecoder().decode(b.subarray(o + 46, o + 46 + nlen))
    const lnlen = dv.getUint16(off + 26, true)
    const body = b.subarray(off + 30 + lnlen, off + 30 + lnlen + csize)
    const raw = method === 8 ? new Uint8Array(inflateRawSync(body)) : body
    assert.equal(crc32(raw), crc, `crc of ${name}`)
    out.set(name, new TextDecoder().decode(raw))
    o += 46 + nlen
  }
  return out
}

test("a workbook with two sheets reads back", async () => {
  const bytes = await xlsx([
    {name: "Points", columns: ["curve", "Vg (V)", "Id (A)", "ok"], rows: [["K1 <W1> & co", 0.1, 1e-9, true], ["K1", NaN, -2.5e-12, false], [null, 3, undefined, null]]},
    {name: "Points", columns: ["a"], rows: [[1]]},
  ])
  const files = unzip(bytes)
  for (const f of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"])
    assert.ok(files.has(f), f)
  const s1 = files.get("xl/worksheets/sheet1.xml")!
  assert.match(s1, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">K1 &lt;W1&gt; &amp; co<\/t><\/is><\/c>/)
  assert.match(s1, /<c r="C2"><v>1e-9<\/v><\/c>/)
  assert.match(s1, /<c r="D2" t="b"><v>1<\/v><\/c>/)
  assert.ok(!s1.includes('r="B3"'), "NaN is an empty cell")
  assert.match(s1, /state="frozen"/)
  assert.match(files.get("xl/workbook.xml")!, /name="Points".*name="Points \(2\)"/)
  const dir = mkdtempSync(join(tmpdir(), "xlsx-"))
  writeFileSync(join(dir, "t.xlsx"), bytes)
  if (process.env.XLSX_OUT) writeFileSync(process.env.XLSX_OUT, bytes)
})

test("sheet names follow Excel's rules", () => {
  assert.deepEqual(sheetNames(["a/b", "A/B", "x".repeat(40), ""]), ["a b", "A B (2)", "x".repeat(31), "Sheet"])
})

test("database CSV cells never start a formula", async () => {
  const {csvCell} = await import("../src/xlsx.ts")
  assert.equal(csvCell("=HYPERLINK(\"x\")"), `"'=HYPERLINK(""x"")"`)
  assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)")
  assert.equal(csvCell("-1.5"), "-1.5")
  assert.equal(csvCell(-2), "-2")
  assert.equal(csvCell("-cmd"), "'-cmd")
  assert.equal(csvCell("K2801"), "K2801")
})
