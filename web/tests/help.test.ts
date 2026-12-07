// The manual: every command is documented, every link and generated block resolves, and the
// Markdown subset parses as the Help panel expects.
import {test} from "node:test"
import assert from "node:assert/strict"
import {readFileSync, readdirSync} from "node:fs"
import {parse, slug, title, type Block, type Inline} from "../src/help/markdown.ts"

const dir = new URL("../src/help/pages/", import.meta.url)
const pages = Object.fromEntries(readdirSync(dir).filter(f => f.endsWith(".md")).map(f => [f.slice(0, -3), readFileSync(new URL(f, dir), "utf8")]))
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")
const code = ["store.ts", "ui/commands.ts", "workflows/engine.ts"].map(src).join("\n")

function blocks(page: string): Block[] { return parse(pages[page]) }
function inlines(b: Block[]): Inline[] {
  const out: Inline[] = []
  const walk = (xs: Inline[]) => { for (const x of xs) { out.push(x); if ("c" in x && Array.isArray((x as any).c)) walk((x as any).c) } }
  for (const x of b) {
    if (x.k === "p" || x.k === "h" || x.k === "note") walk(x.c)
    if (x.k === "ul" || x.k === "ol") x.items.forEach(walk)
    if (x.k === "table") { x.head.forEach(walk); x.rows.flat().forEach(walk) }
  }
  return out
}

test("every command is documented on some page", () => {
  const literal = [...code.matchAll(/name: "([\w.]+)"/g)].map(m => m[1])
  const templated = [...code.matchAll(/name: `([\w.]+)\$\{/g)].map(m => m[1])
  const all = Object.values(pages).join("\n")
  const documented = new Set([...all.matchAll(/\{\{command:([\w.]+)\}\}/g)].map(m => m[1]))
  const prefixes = [...all.matchAll(/\{\{commands:([\w.]+)\}\}/g)].map(m => m[1])
  const missing = literal.filter(n => !documented.has(n) && !n.startsWith("selection.set"))
  assert.deepEqual(missing, [], `undocumented commands: ${missing.join(", ")}`)
  for (const p of templated) assert.ok(prefixes.includes(p) || [...documented].some(d => d.startsWith(p)), `no page documents ${p}*`)
  assert.ok(literal.length > 80)
})

test("every page is in the contents and every link resolves", () => {
  const help = src("help/help.ts")
  const start = help.indexOf("CONTENTS")
  const contents = [...help.slice(start, help.indexOf("\n]", start)).matchAll(/"([a-z][a-z-]*)"/g)].map(m => m[1])
  for (const p of Object.keys(pages)) assert.ok(contents.includes(p), `page ${p} is not in the contents`)
  for (const p of contents) assert.ok(pages[p] !== undefined, `the contents name a missing page ${p}`)
  for (const [id, text] of Object.entries(pages)) {
    const b = blocks(id)
    assert.equal(b[0].k, "h", `${id} starts with a title`)
    assert.ok(title(text).length > 3)
    for (const l of inlines(b).filter(x => x.k === "link") as any[]) {
      const t: string = l.target
      if (/^(https?:|cmd:)/.test(t)) continue
      const [page, anchor] = t.split("#")
      const target = page || id
      assert.ok(pages[target] !== undefined, `${id}: link to missing page ${target}`)
      if (anchor) {
        const ids = blocks(target).filter(x => x.k === "h").map(x => (x as any).id)
        assert.ok(ids.includes(anchor), `${id}: link to missing anchor ${target}#${anchor} (has ${ids.join(", ")})`)
      }
    }
    for (const g of b.filter(x => x.k === "gen") as any[])
      assert.ok(["command", "commands", "shortcuts", "functions", "jedec", "profiles", "recipes", "version"].includes(g.name), `${id}: unknown block {{${g.name}}}`)
  }
})

test("markdown subset", () => {
  const b = parse("# Title\n\nText with `code`, **bold**, [[Ctrl+K]] and [a link](graph#axes).\n\n## Custom {#anchor}\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> a note\n\n```\nx = 1\n```\n\n{{command:edit.undo}}\n")
  assert.deepEqual(b.map(x => x.k), ["h", "p", "h", "ul", "table", "note", "code", "gen"])
  assert.equal((b[2] as any).id, "anchor")
  assert.equal(slug("Rerun exactly — provenance"), "rerun-exactly-provenance")
  const kinds = inlines(b).map(x => x.k)
  assert.ok(kinds.includes("code") && kinds.includes("b") && kinds.includes("kbd") && kinds.includes("link"))
  assert.equal((b[7] as any).arg, "edit.undo")
})
