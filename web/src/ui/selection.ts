// Selecting, excluding and deleting data (REQ-SEL-001..010). Every action on a selection is one
// command and one undo step, whatever its size, and keeps who, when, the reason and the mode.

import {data, selection, setSelection, clearSelection, visibleIds, curveLabel} from "../data.ts"
import {store} from "../store.ts"
import {confirmDialog, contextMenu, promptDialog, toast} from "./dom.ts"

export function selectedCurves(): string[] { return [...selection.curves] }

export function selectedPoints(): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  for (const [k, v] of selection.points) if (v.size) out[k] = [...v].sort((a, b) => a - b)
  return out
}

function nothing() { toast("Nothing selected: click, lasso or box-select curves or points first", "warning"); return true }

export async function excludeSelection(askReason = false) {
  const pts = selectedPoints()
  const usePoints = selection.mode === "point" && Object.keys(pts).length > 0
  const ids = usePoints ? [] : selectedCurves()
  if (!ids.length && !usePoints) return nothing()
  const reason = askReason ? await promptDialog("Exclude", "Reason (optional)", "") : ""
  if (reason === null) return
  store.dispatch("curves.exclude", {ids, points: usePoints ? pts : undefined, reason, mode: usePoints ? "point" : "curve"})
  const n = usePoints ? Object.values(pts).reduce((a, b) => a + b.length, 0) : ids.length
  toast(`Excluded ${n} ${usePoints ? "points" : "curves"} — Ctrl+Z to undo`)
}

export function restoreSelection() {
  const pts = selectedPoints()
  const ids = selectedCurves().filter(id => store.doc.excluded[id] || store.doc.excludedPoints[id])
  if (!ids.length && !Object.keys(pts).length) {
    // restore everything excluded among visible curves when nothing is selected
    const all = visibleIds().filter(id => store.doc.excluded[id] || store.doc.excludedPoints[id])
    if (!all.length) return toast("Nothing excluded")
    store.dispatch("curves.restore", {ids: all})
    return toast(`Restored ${all.length} curves`)
  }
  store.dispatch("curves.restore", {ids: selection.mode === "point" ? [] : ids, points: selection.mode === "point" ? pts : undefined})
  toast(`Restored ${ids.length || Object.keys(pts).length} item(s)`)
}

export async function deleteSelection() {
  const ids = selectedCurves()
  if (!ids.length) return nothing()
  if (!await confirmDialog("Delete", `Delete ${ids.length} curve${ids.length > 1 ? "s" : ""} from the analysis and every graph? Source files are never changed; Undo brings them back.`, `Delete ${ids.length}`)) return
  store.dispatch("curves.delete", {ids, mode: selection.mode})
  clearSelection()
}

export function keepOnly(among: string[]) {
  const ids = selectedCurves()
  if (!ids.length) return nothing()
  store.dispatch("curves.keep_only", {keep: ids, among, mode: selection.mode})
}

export function selectAll(among: string[]) { setSelection(among, null, "all") }
export function invertSelection(among: string[]) { setSelection(among.filter(i => !selection.curves.has(i)), null, "invert") }

export async function copyValues() {
  const ids = selectedCurves()
  const lines = ["curve\tx\ty"]
  for (const id of ids) {
    const m = data.metas.get(id), a = data.arrays.get(id)
    if (!m || !a) continue
    const x = a[m.x], y = a[m.y]
    for (let i = 0; i < x.length; i++) lines.push(`${curveLabel(id)}\t${x[i]}\t${y[i]}`)
  }
  await navigator.clipboard.writeText(lines.join("\n")).catch(() => {})
  toast(`Copied ${ids.length} curves`)
}

export function selectionMenu(x: number, y: number, among: string[], extra: ({label: string; run: () => void} | "-")[] = []) {
  const n = selection.curves.size
  contextMenu(x, y, [
    {label: `Exclude (${n})`, key: "Del", run: () => excludeSelection(), disabled: !n},
    {label: "Exclude with reason…", run: () => excludeSelection(true), disabled: !n},
    {label: "Restore", run: restoreSelection},
    {label: `Delete (${n})…`, key: "Shift+Del", run: deleteSelection, disabled: !n},
    {label: "Keep only the selection", run: () => keepOnly(among), disabled: !n},
    "-",
    {label: "Hide", run: () => store.dispatch("curves.hide", {ids: selectedCurves(), hide: true}), disabled: !n},
    {label: "Tag…", run: async () => { const t = await promptDialog("Tag", "Tag name"); if (t) store.dispatch("curves.tag", {ids: selectedCurves(), tag: t}) }, disabled: !n},
    {label: "Set attribute…", run: () => store.exec("db.set_attribute"), disabled: !n},
    {label: "Show in the database", run: () => store.exec("db.edit", {level: "device"}), disabled: !n},
    {label: "Copy the values", run: copyValues, disabled: !n},
    {label: "Open in a new graph", run: () => store.exec("graph.new_from_selection"), disabled: !n},
    "-",
    {label: "Select all", key: "Ctrl+A", run: () => selectAll(among)},
    {label: "Invert selection", run: () => invertSelection(among)},
    {label: "Clear selection", key: "Esc", run: clearSelection},
    {label: `Mode: ${selection.mode === "curve" ? "curve → point" : "point → curve"}`, key: "M", run: () => store.exec("selection.toggle_mode")},
    ...extra,
  ])
}
