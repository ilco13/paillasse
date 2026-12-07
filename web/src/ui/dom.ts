// Small DOM helpers, dialogs and notifications.

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v)
    else if (k === "class") el.className = v
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v)
    else if (k in el && k !== "list" && typeof v !== "string") (el as any)[k] = v
    else el.setAttribute(k, v === true ? "" : String(v))
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  return el
}

export const notifications: {at: string; text: string; level: "info" | "warning" | "error"; read: boolean}[] = []
export const notifyListeners = new Set<() => void>()

export function toast(text: string, level: "info" | "warning" | "error" = "info", ms = 4500) {
  notifications.unshift({at: new Date().toLocaleTimeString(), text, level, read: false})
  notifyListeners.forEach(f => f())
  const t = h("div", {class: `toast ${level === "error" ? "error" : ""}`, role: "alert"}, text)
  document.body.append(t)
  setTimeout(() => t.remove(), ms)
  if (level === "error") reportClientError(text)
}

export function reportClientError(text: string) {
  fetch("api/client-error", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({text, url: location.href})}).catch(() => {})
}

let openDialogs = 0
export function dialogOpen() { return openDialogs > 0 }

/** Modal dialog. Resolves with the value given to close(), or null on Escape/Cancel. */
/** Ask the app to open the manual on a page (help.ts listens; dom.ts stays free of imports). */
export function showHelp(page: string) { window.dispatchEvent(new CustomEvent("paillasse:help", {detail: page})) }

export function dialog<T = any>(title: string, build: (close: (v: T | null) => void) => {body: Node; foot?: Node[]; focus?: HTMLElement}, cls = "", help = ""): Promise<T | null> {
  return new Promise(resolve => {
    const overlay = document.getElementById("overlay")!
    const prevFocus = document.activeElement as HTMLElement | null
    let done = false
    const close = (v: T | null) => {
      if (done) return
      done = true
      box.remove()
      openDialogs--
      document.removeEventListener("keydown", onKey, true)
      setTimeout(() => { if (prevFocus?.isConnected) prevFocus.focus?.() }, 0)
      resolve(v)
    }
    const {body, foot, focus} = build(close)
    const box = h("div", {class: `dialog ${cls}`, role: "dialog", "aria-modal": "true", "aria-label": title, "data-help": help || undefined},
      h("h2", {}, title, help ? h("button", {class: "dlg-help", title: "Help on this dialog (F1)", "aria-label": "help", onclick: () => showHelp(help)}, "?") : null),
      h("div", {class: "body"}, body), foot ? h("div", {class: "foot"}, ...foot) : null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && overlay.lastElementChild === box) { e.stopPropagation(); e.preventDefault(); close(null) }
    }
    document.addEventListener("keydown", onKey, true)
    overlay.append(box)
    openDialogs++
    setTimeout(() => (focus ?? box.querySelector<HTMLElement>("input,button,select"))?.focus(), 0)
  })
}

export function confirmDialog(title: string, text: string, ok = "OK"): Promise<boolean> {
  return dialog<boolean>(title, close => {
    const b = h("button", {class: "primary", onclick: () => close(true)}, ok)
    return {body: h("p", {}, text), foot: [h("button", {onclick: () => close(false)}, "Cancel"), b], focus: b}
  }).then(v => !!v)
}

export function promptDialog(title: string, label: string, value = "", multiline = false): Promise<string | null> {
  return dialog<string>(title, close => {
    const inp = multiline ? h("textarea", {rows: 6, cols: 60}) as HTMLTextAreaElement : h("input", {size: 40}) as HTMLInputElement
    inp.value = value
    inp.addEventListener("keydown", (e: Event) => { const k = e as KeyboardEvent; if (k.key === "Enter" && !multiline) { k.preventDefault(); close(inp.value) } })
    return {body: h("label", {}, label, h("br"), inp), foot: [h("button", {onclick: () => close(null)}, "Cancel"), h("button", {class: "primary", onclick: () => close(inp.value)}, "OK")], focus: inp}
  })
}

export function contextMenu(x: number, y: number, items: ({label: string; key?: string; run: () => void; disabled?: boolean} | "-")[]) {
  document.querySelectorAll(".ctxmenu").forEach(e => e.remove())
  const list = h("div", {class: "menu-items", role: "menu"})
  for (const it of items) {
    if (it === "-") { list.append(h("hr")); continue }
    list.append(h("button", {role: "menuitem", disabled: it.disabled, onclick: () => { m.remove(); it.run() }}, h("span", {}, it.label), it.key ? h("span", {class: "key"}, it.key) : null))
  }
  const m = h("div", {class: "ctxmenu", style: {left: `${x}px`, top: `${y}px`}}, list)
  document.body.append(m)
  const r = m.getBoundingClientRect()
  if (r.bottom > innerHeight) m.style.top = `${Math.max(0, innerHeight - r.height - 4)}px`
  if (r.right > innerWidth) m.style.left = `${Math.max(0, innerWidth - r.width - 4)}px`
  setTimeout(() => {
    const off = (e: Event) => { if (!m.contains(e.target as Node)) { m.remove(); document.removeEventListener("pointerdown", off, true) } }
    document.addEventListener("pointerdown", off, true)
  }, 0)
  ;(list.querySelector("button") as HTMLElement | null)?.focus()
}

export function download(blob: Blob, name: string) {
  const a = h("a", {href: URL.createObjectURL(blob), download: name})
  document.body.append(a)
  a.click()
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove() }, 1000)
}
