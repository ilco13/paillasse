// Workspaces: open, create, read-only, download, upload, close; Find analyses (team index).

import {api, ApiError} from "../api.ts"
import {data} from "../data.ts"
import {store} from "../store.ts"
import {app} from "./app.ts"
import {dialog, download, h, promptDialog, toast} from "./dom.ts"

export type OpenFn = (owner: string, name: string, readonly: boolean) => Promise<void>

export async function workspaceDialog(open: OpenFn, required = false) {
  let list: any[] = await api("workspaces")
  const body = h("div", {style: {minWidth: "640px"}})
  const render = () => {
    body.innerHTML = ""
    const mine = list.filter(w => w.owner === app.user), others = list.filter(w => w.owner !== app.user)
    const table = (rows: any[], title: string) => {
      body.append(h("div", {class: "section"}, title))
      if (!rows.length) { body.append(h("p", {class: "muted"}, "none")); return }
      const t = h("table", {class: "grid", "data-list": title})
      t.append(h("tr", {}, ...["name", "owner", "modified", "status", ""].map(c => h("th", {}, c))))
      for (const w of rows) {
        const busy = w.lease && w.lease.user !== app.user
        const ro = w.owner !== app.user || busy
        t.append(h("tr", {"data-ws": `${w.owner}/${w.name}`},
          h("td", {}, w.name, w.private ? h("span", {class: "muted"}, " (private)") : ""), h("td", {}, w.owner), h("td", {}, w.modified),
          h("td", {class: "muted"}, busy ? `open by ${w.lease.user} — read-only` : ro ? "read-only (not yours)" : w.lease ? "open in another tab" : ""),
          h("td", {}, h("button", {class: "primary", "data-open": `${w.owner}/${w.name}`, onclick: () => go(w.owner, w.name, ro)}, ro ? "Open read-only" : "Open"),
            " ", h("button", {title: "Download a copy (.paillasse)", onclick: async () => {
              const r = await fetch(`api/workspaces/download?owner=${encodeURIComponent(w.owner)}&name=${encodeURIComponent(w.name)}`)
              if (!r.ok) return toast(await r.text(), "error")
              download(await r.blob(), `${w.name}.paillasse`)
            }}, "Download"))))
      }
      body.append(t)
    }
    table(mine, "My workspaces")
    table(others, "Team workspaces (read-only)")
  }
  let closeFn: (v: any) => void = () => {}
  const go = async (owner: string, name: string, ro: boolean) => {
    try { await open(owner, name, ro); closeFn(true) } catch (e) { toast(String((e as Error).message ?? e), "error") }
  }
  const create = async () => {
    const name = await promptDialog("New workspace", "Name")
    if (!name) return
    try { await api("workspaces", {name}); await go(app.user, name, false) } catch (e) { toast((e as ApiError).message, "error") }
  }
  const upload = h("input", {type: "file", accept: ".paillasse", style: {display: "none"}, onchange: async () => {
    const f = (upload as HTMLInputElement).files?.[0]
    if (!f) return
    const fd = new FormData()
    fd.append("file", f)
    fd.append("name", f.name.replace(/\.paillasse$/, ""))
    const r = await fetch("api/workspaces/upload", {method: "POST", body: fd})
    if (!r.ok) return toast((await r.json().catch(() => ({detail: r.statusText}))).detail, "error")
    list = await api("workspaces"); render(); toast("Workspace uploaded")
  }}) as HTMLInputElement
  render()
  await dialog("Workspaces", close => {
    closeFn = close
    return {body, foot: [upload, h("button", {onclick: () => upload.click()}, "Upload…"),
      h("button", {class: "primary", "data-action": "new-workspace", onclick: create}, "New workspace…"),
      ...(required && !app.ws ? [] : [h("button", {onclick: () => close(null)}, "Cancel")])]}
  })
}

export async function findAnalyses(open: OpenFn) {
  const q = h("input", {type: "search", placeholder: "lot, maskset, test plan, parameter, owner…", style: {width: "100%"}}) as HTMLInputElement
  const out = h("div", {style: {minWidth: "640px", maxHeight: "55vh", overflow: "auto"}})
  const run = async () => {
    const hits: any[] = await api(`index/search?q=${encodeURIComponent(q.value)}`)
    out.innerHTML = ""
    if (!hits.length) { out.append(h("p", {class: "muted"}, "No workspace or published result matches.")); return }
    const t = h("table", {class: "grid"}, h("tr", {}, ...["workspace / result", "owner", "lots", "test plans", "analyses", "updated", ""].map(c => h("th", {}, c))))
    for (const x of hits) {
      const [owner, name] = String(x.key).split("/")
      t.append(h("tr", {}, h("td", {}, x.key), h("td", {}, x.owner), h("td", {}, (x.lots ?? []).join(", ")), h("td", {}, (x.test_plans ?? []).join(", ")),
        h("td", {}, [...(x.analyses ?? []), ...(x.parameters ?? [])].join(", ")), h("td", {}, x.updated ?? ""),
        h("td", {}, x.kind === "result" ? "" : h("button", {onclick: async () => { await open(owner, name, owner !== app.user); closer(true) }}, "Open"))))
    }
    out.append(t)
  }
  q.onkeydown = e => { if (e.key === "Enter") run() }
  let closer: (v: any) => void = () => {}
  run()
  await dialog("Find analyses", close => { closer = close; return {body: h("div", {}, q, out), foot: [h("button", {onclick: () => close(null)}, "Close")], focus: q} })
}

export function wsMetaSet(patch: Record<string, string>) {
  if (!data.session || store.readonly) return
  return api(`ws/${data.session}/meta`, patch)
}
