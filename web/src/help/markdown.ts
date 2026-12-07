// The manual's Markdown subset, parsed to a small tree (no HTML is ever injected: help.ts builds
// DOM nodes from this tree). Blocks: # ## ### headings, paragraphs, "- " and "1. " lists, tables
// (| a | b | with a |---| line), "> " notes, ``` code blocks, and {{name:arg}} generated blocks.
// Inline: `code`, **bold**, *italic*, [[Ctrl+K]] keys, [text](target) where target is a page id,
// "page#anchor", "#anchor" or "cmd:command.name" (a button that runs the command).

export type Inline =
  | {k: "text"; v: string}
  | {k: "code"; v: string}
  | {k: "b" | "i"; c: Inline[]}
  | {k: "kbd"; v: string}
  | {k: "link"; target: string; c: Inline[]}

export type Block =
  | {k: "h"; level: number; id: string; c: Inline[]}
  | {k: "p"; c: Inline[]}
  | {k: "ul" | "ol"; items: Inline[][]}
  | {k: "table"; head: Inline[][]; rows: Inline[][][]}
  | {k: "note"; c: Inline[]}
  | {k: "code"; v: string}
  | {k: "gen"; name: string; arg: string}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[`*[\]()]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
}

export function inline(src: string): Inline[] {
  const out: Inline[] = []
  let i = 0, buf = ""
  const flush = () => { if (buf) { out.push({k: "text", v: buf}); buf = "" } }
  while (i < src.length) {
    const c = src[i]
    if (c === "`") {
      const j = src.indexOf("`", i + 1)
      if (j > i) { flush(); out.push({k: "code", v: src.slice(i + 1, j)}); i = j + 1; continue }
    }
    if (src.startsWith("[[", i)) {
      const j = src.indexOf("]]", i + 2)
      if (j > i) { flush(); out.push({k: "kbd", v: src.slice(i + 2, j)}); i = j + 2; continue }
    }
    if (src.startsWith("**", i)) {
      const j = src.indexOf("**", i + 2)
      if (j > i) { flush(); out.push({k: "b", c: inline(src.slice(i + 2, j))}); i = j + 2; continue }
    }
    if (c === "*" && src[i + 1] !== " ") {
      const j = src.indexOf("*", i + 1)
      if (j > i + 1) { flush(); out.push({k: "i", c: inline(src.slice(i + 1, j))}); i = j + 1; continue }
    }
    if (c === "[") {
      const j = src.indexOf("](", i)
      const k = j > 0 ? src.indexOf(")", j) : -1
      if (j > i && k > j) { flush(); out.push({k: "link", target: src.slice(j + 2, k), c: inline(src.slice(i + 1, j))}); i = k + 1; continue }
    }
    buf += c
    i++
  }
  flush()
  return out
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(s => s.trim())
}

export function parse(src: string): Block[] {
  const lines = src.replace(/\r/g, "").split("\n")
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    if (!l.trim() || l.trim().startsWith("<!--")) { i++; continue }
    const hm = /^(#{1,3})\s+(.*)$/.exec(l)
    if (hm) {
      const am = /^(.*?)\s*\{#([\w-]+)\}\s*$/.exec(hm[2])
      const text = am ? am[1] : hm[2]
      out.push({k: "h", level: hm[1].length, id: am ? am[2] : slug(text), c: inline(text)}); i++; continue
    }
    const gm = /^\{\{(\w+)(?::(.*))?\}\}\s*$/.exec(l.trim())
    if (gm) { out.push({k: "gen", name: gm[1], arg: gm[2] ?? ""}); i++; continue }
    if (l.startsWith("```")) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith("```")) body.push(lines[i++])
      i++
      out.push({k: "code", v: body.join("\n")})
      continue
    }
    if (l.trim().startsWith("|")) {
      const rows: string[] = []
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(lines[i++])
      const head = cells(rows[0]).map(inline)
      const body = rows.slice(rows[1] && /^\s*\|[\s:|-]+\|\s*$/.test(rows[1]) ? 2 : 1).map(r => cells(r).map(inline))
      out.push({k: "table", head, rows: body})
      continue
    }
    if (/^\s*[-*]\s+/.test(l) || /^\s*\d+\.\s+/.test(l)) {
      const ordered = /^\s*\d+\.\s+/.test(l)
      const items: string[] = []
      while (i < lines.length && lines[i].trim()) {
        const m = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(lines[i])
        if (m) items.push(m[1])
        else items[items.length - 1] += " " + lines[i].trim()
        i++
      }
      out.push({k: ordered ? "ol" : "ul", items: items.map(inline)})
      continue
    }
    if (l.startsWith(">")) {
      const body: string[] = []
      while (i < lines.length && lines[i].startsWith(">")) body.push(lines[i++].replace(/^>\s?/, ""))
      out.push({k: "note", c: inline(body.join(" "))})
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|\||>|\{\{|\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])) para.push(lines[i++].trim())
    if (para.length) out.push({k: "p", c: inline(para.join(" "))})
    else i++
  }
  return out
}

export function title(src: string): string {
  const m = /^#\s+(.*)$/m.exec(src)
  return m ? m[1].replace(/[`*]/g, "") : "Untitled"
}

/** Plain text of a page, for search. */
export function plain(blocks: Block[]): string {
  const t = (c: Inline[]): string => c.map(x => "v" in x ? x.v : t(x.c)).join("")
  return blocks.map(b => b.k === "h" || b.k === "p" || b.k === "note" ? t(b.c) : b.k === "ul" || b.k === "ol" ? b.items.map(t).join(" ")
    : b.k === "table" ? [...b.head, ...b.rows.flat()].map(t).join(" ") : b.k === "code" ? b.v : "").join("\n")
}
