// Analysis › Recipe editor: write a new extraction method as data (steps of small expressions over
// the curve's arrays), try it on the curves in view, and save it in your folder (or, as an
// administrator, in the shared folder). Saved recipes appear in every extraction window's recipe
// list and in scripts (paillasse.extract). The language and its functions: Help › Recipes.

import {api} from "../api.ts"
import {attrOverrides, curveLabel, data, filterIds, selection, visibleIds} from "../data.ts"
import {store} from "../store.ts"
import {app} from "./app.ts"
import {codeEditor} from "./code.ts"
import {confirmDialog, dialog, h, toast} from "./dom.ts"
import {fmt} from "../data.ts"
import {loadRecipes, newExtractionWin, RECIPES} from "./extraction.ts"
import {browser} from "./sidebar.ts"

const TEMPLATE = {
  name: "Vt_new",
  label: "Vt by my method",
  unit: "V",
  reference: "Author, title, journal, year",
  description: "What the method does and when to use it.",
  needs: {meas: "Id(Vg)", secondary: "lin"},
  params: {i_ref: 1e-7},
  steps: [
    {name: "i", expr: "abs(y)"},
    {name: "icc", expr: "i_ref * attr('W', 1) / attr('L', 1)"},
    {name: "vt", expr: "x_at(x, i, icc)"},
  ],
  result: "vt",
  construction: [{type: "hline", y: "icc", label: "Icc"}, {type: "point", x: "vt", y: "icc", label: "Vt"}],
}

/** The fields the server keeps for itself (folder) are not part of the recipe's file. */
function fileOf(r: any) {
  const {folder: _f, ...rest} = r
  return rest
}

/** Curves to try a recipe on: the selection, else the curves of the browser's search, else all. */
function tryIds(): string[] {
  if (selection.curves.size) return [...selection.curves]
  return filterIds(visibleIds().filter(id => !store.doc.hidden[id]), browser.text)
}

export async function recipeEditor(start?: string) {
  let fns: {functions: Record<string, string>; names: Record<string, string>} = {functions: {}, names: {}}
  try { [fns] = await Promise.all([api("recipes/functions"), loadRecipes()]) } catch (e) { return toast(`Recipes: ${(e as Error).message}`, "error") }
  await dialog("Recipe editor", close => {
    let current: string | null = null  // the recipe being edited, by name (null: a new one)
    const list = h("div", {class: "recipe-list", role: "listbox", "aria-label": "recipes"})
    const msg = h("div", {class: "muted", "data-status": "recipe"})
    const out = h("div", {class: "recipe-try"})
    const ed = codeEditor({value: "", lang: "json", label: "recipe JSON", cls: "recipe-json", minLines: 22, maxHeight: "60vh"})
    const say = (text: string, warn = false) => { msg.textContent = text; msg.className = warn ? "warn-text" : "muted" }
    const read = (): any | null => {
      try { return JSON.parse(ed.value) } catch (e) { say(`JSON: ${(e as Error).message}`, true); return null }
    }
    const open = (name: string | null, r: any) => {
      current = name
      ed.value = JSON.stringify(r, null, 1)
      out.innerHTML = ""
      say(name === null ? "New recipe: give it a name, then Validate, Try and Save"
        : RECIPES[name]?.folder === "builtin" ? `The built-in ${name} (Python code) written as a recipe, as an example: Try compares it on your curves; Save keeps a copy in your folder`
        : RECIPES[name]?.folder === "user" ? "Your recipe: Save replaces it" : "Read-only here: Save keeps a copy in your folder (change the name if you like)")
      renderList()
    }
    const renderList = () => {
      list.innerHTML = ""
      const groups: [string, string][] = [["builtin", "Built-in (code; shown written as a recipe)"], ["reference", "Reference (literature examples)"], ["shared", "Shared"], ["user", "Mine"]]
      for (const [folder, title] of groups) {
        const names = Object.keys(RECIPES).filter(k => (RECIPES[k].folder ?? "builtin") === folder)
        if (!names.length && folder !== "user") continue
        list.append(h("div", {class: "section"}, title))
        if (!names.length) list.append(h("div", {class: "muted"}, "none yet"))
        for (const k of names) {
          const r = RECIPES[k]
          list.append(h("button", {class: `recipe-item ${k === current ? "sel" : ""}`, role: "option", "data-recipe": k, title: r.label,
            disabled: folder === "builtin" && !r.as_recipe,
            onclick: () => open(k, folder === "builtin" ? r.as_recipe : fileOf(r))}, h("b", {}, k), " ", h("span", {class: "muted"}, r.label)))
        }
      }
    }
    const validate = async (): Promise<any | null> => {
      const r = read()
      if (!r) return null
      const v = await api("recipes/validate", {recipe: r})
      if (v.errors.length) { say(v.errors.join("\n"), true); return null }
      say("Valid")
      return r
    }
    const tryIt = async () => {
      const r = await validate()
      if (!r) return
      if (!data.session) return say("Open a workspace and load curves to try the recipe", true)
      const ids = tryIds()
      if (!ids.length) return say("No curves: select some, or type a search in the browser", true)
      say("Trying…")
      try {
        const res = await api(`ws/${data.session}/recipes/try`, {recipe: r, ids, excluded_points: Object.fromEntries(ids.filter(i => store.doc.excludedPoints[i]).map(i => [i, store.doc.excludedPoints[i]])), attrs: attrOverrides(ids)}, {job: "try recipe"})
        renderTry(r, res)
      } catch (e) { say((e as Error).message, true) }
    }
    const renderTry = (r: any, res: any) => {
      out.innerHTML = ""
      const ok = res.rows.filter((x: any) => x.value !== null)
      const st = res.stats
      say(`${res.rows.length} curves (${r.needs.meas}${r.needs.secondary ? `, ${r.needs.secondary}` : ""}): ${ok.length} values` +
        (ok.length ? ` · median ${fmt(st.median)} ${r.unit ?? ""} · σ ${fmt(st.std)}` : "") + (res.rows.length - ok.length ? ` · ${res.rows.length - ok.length} missing` : ""))
      const first = res.rows[0]
      if (first?.method?.steps) {
        const t = h("table", {class: "grid", "data-table": "recipe-steps"}, h("tr", {}, h("th", {}, "step"), h("th", {}, `on ${curveLabel(first.id)}`)))
        for (const s of first.method.steps) {
          const v = "value" in s ? (typeof s.value === "number" ? fmt(s.value) : s.value)
            : "true" in s ? `${s.true} of ${s.size} true` : `${s.size} values, ${fmt(s.min)} … ${fmt(s.max)}`
          t.append(h("tr", {}, h("td", {}, h("code", {}, s.name)), h("td", {}, v)))
        }
        t.append(h("tr", {}, h("td", {}, h("b", {}, "result")), h("td", {}, first.value === null ? `— ${first.reason}` : `${fmt(first.value)} ${r.unit ?? ""}`)))
        out.append(t)
      }
      const t = h("table", {class: "grid", "data-table": "recipe-try"}, h("tr", {}, h("th", {}, "curve"), h("th", {}, `${r.name} (${r.unit ?? ""})`), h("th", {}, "reason")))
      for (const x of res.rows.slice(0, 50))
        t.append(h("tr", {class: x.value === null ? "failed" : ""}, h("td", {}, curveLabel(x.id)), h("td", {class: "num"}, x.value === null ? "—" : fmt(x.value, 5)), h("td", {}, x.reason ?? "")))
      out.append(t)
      if (res.rows.length > 50) out.append(h("div", {class: "muted"}, `first 50 of ${res.rows.length}`))
    }
    const save = async (folder: "user" | "shared") => {
      const r = await validate()
      if (!r) return
      try {
        await api("recipes/save", {folder, recipe: r})
        await loadRecipes()
        toast(`Recipe ${r.name} saved in ${folder === "user" ? "your folder" : "the shared folder"}: it is in every extraction window's list`)
        open(r.name, fileOf(RECIPES[r.name]))
      } catch (e) { say((e as Error).message, true) }
    }
    const remove = async () => {
      const r = current && RECIPES[current]
      if (!r || !["user", "shared"].includes(r.folder) || (r.folder === "shared" && !app.admin)) return say("Only your recipes (or, as an administrator, shared ones) can be deleted", true)
      if (!await confirmDialog("Delete recipe", `Delete the recipe ${current}? Extraction windows that use it will show an error.`, "Delete")) return
      try {
        await api("recipes/delete", {folder: r.folder, name: current})
        await loadRecipes()
        open(null, TEMPLATE)
      } catch (e) { say((e as Error).message, true) }
    }
    const extractWith = async () => {
      if (!current || !RECIPES[current]) return say("Save the recipe first", true)
      if (!app.ws || app.ws.readonly) return say("Open a workspace you can edit", true)
      const r = RECIPES[current]
      store.dispatch("window.open", {win: newExtractionWin(current, browser.text || `meas=${JSON.stringify(r.needs.meas)}`)})
      close(null)
    }
    const help = h("details", {class: "recipe-help"}, h("summary", {}, "Functions and names"),
      h("table", {class: "grid"},
        ...Object.entries(fns.names).map(([k, v]) => h("tr", {}, h("td", {}, h("code", {}, k)), h("td", {}, v))),
        ...Object.entries(fns.functions).map(([k, v]) => h("tr", {}, h("td", {}, h("code", {}, k)), h("td", {}, v)))))
    if (start && RECIPES[start] && RECIPES[start].folder !== "builtin") open(start, fileOf(RECIPES[start]))
    else open(null, TEMPLATE)
    return {
      body: h("div", {class: "recipe-editor"},
        h("div", {}, list, h("div", {class: "row"}, h("button", {"data-action": "recipe-new", onclick: () => open(null, TEMPLATE)}, "New"),
          h("button", {"data-action": "recipe-delete", onclick: remove}, "Delete"))),
        h("div", {}, ed.element, msg, help, out)),
      foot: [h("button", {onclick: () => close(null)}, "Close"),
        h("button", {"data-action": "recipe-validate", onclick: validate}, "Validate"),
        h("button", {"data-action": "recipe-try", title: "Run on the selected curves (else the browser's search), showing each step", onclick: tryIt}, "Try on curves"),
        h("button", {"data-action": "recipe-extract", onclick: extractWith}, "Extract with it"),
        ...(app.admin ? [h("button", {"data-action": "recipe-save-shared", onclick: () => save("shared")}, "Save to shared")] : []),
        h("button", {class: "primary", "data-action": "recipe-save", onclick: () => save("user")}, "Save in my folder")],
    }
  }, "wide", "recipes")
}
