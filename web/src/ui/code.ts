// Code editor for workflow scripts, the script console and workflow files (CodeMirror 6: no eval,
// styles through constructable style sheets). Python: highlighting, indentation, brackets, search,
// completion of the paillasse API and of the modules a script may import, and the sandbox's
// refusals underlined as you type (the server checks, nothing runs). JSON: highlighting and
// syntax errors. Colours follow the light and dark themes (CSS classes tok-*, style.css).

import {autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext} from "@codemirror/autocomplete"
import {defaultKeymap, history, historyKeymap, indentWithTab} from "@codemirror/commands"
import {json, jsonParseLinter} from "@codemirror/lang-json"
import {python, pythonLanguage} from "@codemirror/lang-python"
import {bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting} from "@codemirror/language"
import {linter, lintGutter, type Diagnostic} from "@codemirror/lint"
import {EditorState, type Extension} from "@codemirror/state"
import {drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, placeholder as placeholderExt} from "@codemirror/view"
import {highlightSelectionMatches, searchKeymap} from "@codemirror/search"
import {classHighlighter} from "@lezer/highlight"
import {api} from "../api.ts"

export interface CodeEditor {
  element: HTMLElement
  view: EditorView
  get value(): string
  set value(v: string)
  focus(): void
}

interface ApiInfo { methods: {name: string; signature: string; doc: string}[]; modules: string[]; curve: {name: string; signature: string; doc: string}[] }
let apiInfo: Promise<ApiInfo | null> | null = null
function scriptApi(): Promise<ApiInfo | null> {
  apiInfo ??= api("scripts/api").catch(() => { apiInfo = null; return null })
  return apiInfo
}

const info = (doc: string) => () => { const d = document.createElement("div"); d.className = "cm-api-doc"; d.textContent = doc; return d }

/** paillasse.<method>, params[...], c.<curve method> and import <module>. */
async function apiCompletions(ctx: CompletionContext) {
  const a = await scriptApi()
  if (!a) return null
  const member = ctx.matchBefore(/\b(paillasse|params|[A-Za-z_]\w*)\.\w*$/)
  if (member) {
    const [obj] = member.text.split(".")
    const from = member.from + obj.length + 1
    if (obj === "paillasse") return {from, validFor: /^\w*$/, options: a.methods.map((m): Completion => ({label: m.name, type: "method", detail: m.signature.slice(m.name.length), info: info(m.doc), apply: m.signature.includes("()") ? `${m.name}()` : m.name}))}
    if (obj !== "params" && obj !== "np" && obj !== "math") return {from, validFor: /^\w*$/, options: a.curve.map((m): Completion => ({label: m.name, type: m.name === "id" ? "property" : "method", detail: m.signature.slice(m.name.length), info: info(m.doc)}))}
  }
  const imp = ctx.matchBefore(/\b(import|from)\s+\w*$/)
  if (imp) {
    const word = /\w*$/.exec(imp.text)![0]
    return {from: imp.to - word.length, validFor: /^\w*$/, options: a.modules.map((m): Completion => ({label: m, type: "namespace", info: info("allowed in scripts")}))}
  }
  const word = ctx.matchBefore(/\w+$/)
  if (!word && !ctx.explicit) return null
  return {from: word ? word.from : ctx.pos, validFor: /^\w*$/, options: [
    {label: "paillasse", type: "variable", info: info("The scripting API: curves, arrays, extract, analyse, set_attr(s), exclude, tag, open_window, table, result.")},
    {label: "params", type: "variable", info: info("The workflow's parameters (the configuration), by name.")},
    {label: "np", type: "namespace", info: info("numpy")}, {label: "math", type: "namespace", info: info("math")},
  ]}
}

/** The sandbox's refusals, underlined on their line (checked by the server after a pause in typing). */
const sandboxLinter = linter(async view => {
  const code = view.state.doc.toString()
  let r: {errors: {line: number; message: string}[]}
  try { r = await api("scripts/check", {code}) } catch { return [] }
  return r.errors.map((e): Diagnostic => {
    const line = view.state.doc.line(Math.min(Math.max(1, e.line), view.state.doc.lines))
    return {from: line.from, to: Math.max(line.from, line.to), severity: "error", message: e.message, source: "sandbox"}
  })
}, {delay: 600})

const theme = EditorView.theme({
  "&": {fontSize: "12px", border: "1px solid var(--line)", borderRadius: "4px", background: "var(--panel)", color: "var(--fg)"},
  "&.cm-focused": {outline: "2px solid var(--accent)", outlineOffset: "-1px"},
  ".cm-content": {fontFamily: "var(--mono)", caretColor: "var(--fg)"},
  ".cm-gutters": {background: "var(--bg)", color: "var(--muted)", borderRight: "1px solid var(--line)"},
  ".cm-activeLine": {background: "var(--hover)"},
  ".cm-activeLineGutter": {background: "var(--hover)"},
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {background: "var(--accent-bg) !important"},
  ".cm-tooltip": {background: "var(--panel)", color: "var(--fg)", border: "1px solid var(--line)"},
  ".cm-scroller": {overflow: "auto"},
})

/** A code editor. lang: python (scripts) or json (workflow files). */
export function codeEditor(o: {value: string; lang: "python" | "json"; onChange?: (v: string) => void; onRun?: () => void;
  minLines?: number; maxHeight?: string; label?: string; cls?: string; placeholder?: string; check?: boolean}): CodeEditor {
  const ext: Extension[] = [
    lineNumbers(), highlightActiveLineGutter(), foldGutter(), highlightSpecialChars(), history(), drawSelection(),
    EditorState.allowMultipleSelections.of(true), indentOnInput(), syntaxHighlighting(classHighlighter), bracketMatching(),
    closeBrackets(), highlightActiveLine(), highlightSelectionMatches(), indentUnit.of("    "), EditorState.tabSize.of(4),
    keymap.of([
      ...(o.onRun ? [{key: "Mod-Enter", run: () => { o.onRun!(); return true }}] : []),
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
    theme, EditorView.lineWrapping, lintGutter(),
    EditorView.contentAttributes.of({"aria-label": o.label ?? (o.lang === "python" ? "script" : "JSON"), spellcheck: "false"}),
    EditorView.updateListener.of(u => { if (u.docChanged) o.onChange?.(u.state.doc.toString()) }),
  ]
  if (o.placeholder) ext.push(placeholderExt(o.placeholder))
  if (o.lang === "python") {
    ext.push(python(), pythonLanguage.data.of({autocomplete: apiCompletions}), autocompletion())
    if (o.check !== false) ext.push(sandboxLinter)
  } else ext.push(json(), linter(jsonParseLinter(), {delay: 300}))
  const element = document.createElement("div")
  element.className = `code-editor ${o.cls ?? ""}`
  element.style.setProperty("--cm-min-lines", String(o.minLines ?? 6))
  if (o.maxHeight) element.style.setProperty("--cm-max-height", o.maxHeight)
  const view = new EditorView({parent: element, state: EditorState.create({doc: o.value, extensions: ext})})
  // keys typed in the editor are the editor's (not the app's shortcuts); Escape still closes a dialog
  element.addEventListener("keydown", e => { if (e.key !== "Escape" && e.key !== "F1") e.stopPropagation() })
  return {
    element, view,
    get value() { return view.state.doc.toString() },
    set value(v: string) { if (v !== view.state.doc.toString()) view.dispatch({changes: {from: 0, to: view.state.doc.length, insert: v}}) },
    focus() { view.focus() },
  }
}
