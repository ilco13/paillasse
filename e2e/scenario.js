// End-to-end GUI test of the engineer scenario, in Chrome through the local proxy.
// Usage: node e2e/scenario.js https://localhost:8443/ [screenshot dir]
// Fails on any console error, page error or security-policy violation.
const {chromium} = require("playwright")
const URL = process.argv[2] ?? "https://localhost:8443/"
const OUT = process.argv[3] ?? "test-results"
require("fs").mkdirSync(OUT, {recursive: true})

const step = (n, s) => console.log(`step ${n}: ${s}`)
function assert(c, msg) { if (!c) throw new Error("assertion failed: " + msg) }

;(async () => {
  const browser = await chromium.launch()
  const ctx = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: 1600, height: 950}, acceptDownloads: true})
  const p = await ctx.newPage()
  const errors = []
  p.on("console", m => { if (m.type() === "error") errors.push(m.text()) })
  p.on("pageerror", e => errors.push("pageerror: " + e.message))
  const syncFrames = []
  p.on("websocket", ws => ws.on("framesent", f => { if (typeof f.payload === "string" && f.payload.startsWith('{"type":"sync"')) syncFrames.push(f.payload) }))
  await p.addInitScript(() => document.addEventListener("securitypolicyviolation", e => console.error(`CSP violation ${e.violatedDirective} ${e.sourceFile}:${e.lineNumber}`)))
  const doc = () => p.evaluate(() => window.__paillasse.doc)
  const idle = () => p.waitForFunction(() => !document.querySelector("#overlay .dialog"))
  const status = () => p.evaluate(() => document.getElementById("statusbar").innerText.replace(/\s+/g, " "))
  const search = async t => { await p.fill("#browser-search", t); await p.waitForTimeout(450) }

  step(1, "create a workspace")
  await p.goto(URL)
  await p.click("[data-action=new-workspace]")
  const name = "e2e" + Date.now() % 1000000
  await p.locator(".dialog input").last().fill(name)
  await p.locator(".dialog input").last().press("Enter")
  await p.waitForSelector("text=Nothing loaded yet"); await idle()
  // one title bar, and each command reachable from one place only
  assert(await p.locator("#toolbar").count() === 0, "no separate toolbar row")
  const seen = await p.$$eval("#titletools [data-cmd]", bs => bs.map(b => b.dataset.cmd))
  for (const m of await p.$$eval("[data-menu]", bs => bs.map(b => b.dataset.menu))) {
    await p.click(`[data-menu="${m}"]`)
    seen.push(...await p.$$eval(".menu-items.open [data-cmd]", bs => bs.map(b => b.dataset.cmd)))
    await p.click(`[data-menu="${m}"]`)
  }
  const dup = seen.filter((c, i) => seen.indexOf(c) !== i)
  assert(dup.length === 0 && seen.includes("edit.undo"), `no command twice in the title bar (${dup.join(", ")})`)

  step(2, "load HDF5 files: both releases of PARAM_MOS and the TDDB files, some sets spread over several files")
  await p.keyboard.press("Control+o")
  await p.waitForSelector("[data-tab=files].on")
  const folder = '[data-folder="examples/T28LP/M28A"] input'
  await p.fill("[data-field=file-filter]", "PARAM_MOS")
  await p.check(folder)  // the folder's box ticks the files the filter shows
  assert(await p.locator('[data-file$="K2801_PARAM_MOS_r1_W01.h5"] [data-action=select-set]').count() === 1, "a set in several files is marked")
  await p.fill("[data-field=file-filter]", "TDDB_CVS_r1")  // not TDDB_CVS_TA (step 10)
  await p.check(folder)
  await p.fill("[data-field=file-filter]", "")
  const sum = await p.locator("[data-status=load-summary]").innerText()
  assert(/^12 file\(s\)/.test(sum) && !/only part of/.test(sum), "12 files, whole sets: " + sum)
  await p.screenshot({path: `${OUT}/0-load-files.png`})
  await p.click("[data-action=load]")
  await idle()
  await p.waitForFunction(() => /curves/.test(document.getElementById("statusbar").innerText) && !/⏳/.test(document.getElementById("statusbar").innerText), null, {timeout: 60000})
  const d1 = await doc()
  assert(d1.loads.length === 1 && d1.loads[0].query.files.length === 12, "one load of 12 files")
  console.log("  ", await status())

  step(3, "browse with facets, save a named selection, plot it")
  await search("meas=Id(Vg) L=0.1")
  await p.click('[data-facet=Vd][data-value="0.1"]')
  await p.waitForTimeout(300)
  const text = await p.inputValue("#browser-search")
  assert(/Vd/.test(text), "facet adds a term: " + text)
  p.once("dialog", d => d.accept())
  await p.click("button:has-text('Save selection')")
  await p.locator(".dialog input").last().fill("lin short")
  await p.locator(".dialog input").last().press("Enter")
  await idle()
  assert((await doc()).selections["lin short"], "named selection saved")
  await p.press("#browser-search", "Enter")
  await p.waitForSelector("[data-window] .plot canvas, [data-window] .plot", {timeout: 20000})
  await p.waitForTimeout(4000)
  await p.click("[data-tab=Settings]")
  for (const [f, v] of [["Y2", "gm"], ["Colour by", "wafer"]]) {
    const el = p.locator(`[data-field="${f}"]`)
    await el.click(); await el.fill(v); await p.waitForTimeout(300); await el.press("Enter"); await p.waitForTimeout(800)
  }
  await p.waitForTimeout(2000)
  const gw = Object.values((await doc()).windows).find(w => w.kind === "graph")
  assert(gw.y2 === "gm" && gw.colourBy === "wafer", `gm on Y2, coloured by wafer (y2=${gw.y2} colour=${gw.colourBy})`)
  await p.click("[data-tab=Data]")
  await p.screenshot({path: `${OUT}/1-graph.png`})

  step(4, "lasso curves, exclude, restore, undo/redo")
  const plot = await p.locator("[data-window] .plot").first().boundingBox()
  // a tall strip in the middle of the graph: every curve crosses it
  const x0 = plot.x + plot.width * 0.42, x1 = plot.x + plot.width * 0.52, y0 = plot.y + plot.height * 0.04, y1 = plot.y + plot.height * 0.9
  await p.mouse.move(x0, y0); await p.mouse.down()
  for (const [x, y] of [[x1, y0], [x1, y1], [x0, y1], [x0, y0]]) await p.mouse.move(x, y, {steps: 8})
  await p.mouse.up()
  await p.waitForTimeout(500)
  const nSel = await p.evaluate(() => window.__paillasseData.selection.curves.size)
  assert(nSel > 0, "lasso selected curves")
  await p.keyboard.press("Delete")
  const nEx = Object.keys((await doc()).excluded).length
  assert(nEx === nSel, `excluded ${nEx} = selected ${nSel}`)
  await p.keyboard.press("Control+z")
  assert(Object.keys((await doc()).excluded).length === 0, "undo restores")
  await p.click("#titletools [data-cmd='edit.redo']")
  assert(Object.keys((await doc()).excluded).length === nSel, "title-bar redo excludes again")
  await p.click("#titletools [data-cmd='edit.undo']")
  assert(Object.keys((await doc()).excluded).length === 0, "title-bar undo")
  await p.keyboard.press("Control+y")
  assert(Object.keys((await doc()).excluded).length === nSel, "redo excludes again")
  await p.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5, {button: "right"})
  await p.click(".ctxmenu button:has-text('Restore')")
  assert(Object.keys((await doc()).excluded).length === 0, "restore")
  // display decimation: zooming out puts more points on the same pixel, so fewer are drawn; the
  // header says how many; every point is still in the data
  const drawnNow = () => p.evaluate(() => {
    const v = [...window.__paillasseData.app.views.values()].find(v => v.built?.pick)
    let pts = 0
    for (const s of v.plots[0].sources.values()) pts += s.data.x?.length ?? 0
    const f = v.plots[0].fig
    return {pts, drawn: v.built.drawn ?? null, views: v.views.filter(Boolean).length, xr: [f.x_range.start, f.x_range.end],
      head: v.head.querySelector("[data-drawn]")?.getAttribute("data-drawn") ?? null}
  })
  const drawn0 = await drawnNow()
  await p.mouse.move(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5)
  for (let i = 0; i < 4; i++) { await p.mouse.wheel(0, 300); await p.waitForTimeout(40) }
  await p.waitForTimeout(1500)
  assert((await drawnNow()).views === 1, "a wheel zoom records the view")
  // the 57-point curves are 2.5 px apart: widen x (as a strong zoom out would) so they fall within a pixel
  await p.evaluate(() => {
    const v = [...window.__paillasseData.app.views.values()].find(v => v.built?.pick)
    const f = v.plots[0].fig
    f.x_range.setv({start: -60, end: 60})
    v.plots[0].view.trigger_ranges_update_event()
  })
  await p.waitForTimeout(1500)
  const drawn1 = await drawnNow()
  assert(drawn1.views > 0 && drawn1.pts < drawn0.pts && drawn1.drawn && drawn1.head === `${drawn1.drawn.shown}/${drawn1.drawn.total}`,
    `zoomed out: ${JSON.stringify(drawn0)} -> ${JSON.stringify(drawn1)}`)
  const [shown, total] = drawn1.head.split("/").map(Number)
  console.log(`   decimation: ${drawn0.pts} points drawn, ${shown} of ${total} once zoomed out`)
  await p.click("[data-window] .bk-tool-icon-reset, [data-window] [title='Reset']").catch(() => {})

  step(5, "cleaning flags")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.clean']")
  await p.click(".dialog button.primary"); await idle()
  const byRule = Object.values((await doc()).excluded).filter(e => e.rule).length
  assert(byRule > 0, "excluded by rule")

  step(6, "extraction: Vt with linked table, curve and box plot")
  await search("meas=Id(Vg) L=0.1")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.extract.Vt_maxgm']")
  await p.waitForFunction(() => document.querySelectorAll("[data-window] table tr").length > 50, null, {timeout: 60000})
  await p.locator("[data-window] table tr").nth(5).click()
  await p.waitForTimeout(500)
  assert(await p.evaluate(() => window.__paillasseData.selection.curves.size) === 1, "a table row selects its curve")
  // a click on a point of the box plot selects that device's curve (linked views)
  const boxPlot = p.locator("[data-window] .split .plot").nth(1)
  const bb = await boxPlot.boundingBox()
  let picked = 0
  for (let i = 0; i < 400 && !picked; i++) {
    const fx = 0.08 + (i % 10) * 0.03, fy = 0.05 + Math.floor(i / 10) * 0.022
    await p.mouse.click(bb.x + bb.width * fx, bb.y + bb.height * fy)
    await p.waitForTimeout(40)
    picked = await p.evaluate(() => window.__paillasseData.selection.curves.size)
  }
  assert(picked >= 1, "box plot point → curve")
  await p.screenshot({path: `${OUT}/2-extraction.png`})

  step("6a", "recipe editor: a literature method as data, tried, saved, then extracted")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.recipes']")
  await p.waitForSelector(".recipe-editor [data-recipe=Vt_Y]")
  // a built-in (Python code) is shown written as a recipe, as an example, and can be tried like one
  await p.click(".recipe-editor [data-recipe=Vt_cc]")
  await p.waitForFunction(() => /built-in Vt_cc \(Python code\) written as a recipe/.test(document.querySelector("[data-status=recipe]")?.textContent ?? ""))
  const vtccCode = await p.locator(".recipe-json .cm-content").innerText()
  assert(/"name": "Vt_cc_recipe"/.test(vtccCode) && /x_at\(x, i, icc\)/.test(vtccCode), "the built-in's code: " + vtccCode.slice(0, 200))
  await p.click("[data-action=recipe-try]")
  await p.waitForSelector("[data-table=recipe-steps]", {timeout: 30000})
  assert(/1 values?/.test(await p.locator("[data-status=recipe]").innerText()), "the built-in's recipe tried")
  await p.click(".recipe-editor [data-recipe=Vt_Y]")
  const setJson = async obj => {
    await p.click(".recipe-json .cm-content"); await p.keyboard.press("Control+a")
    await p.keyboard.insertText(JSON.stringify(obj, null, 1))
  }
  const vtY = await p.evaluate(() => fetch("api/recipes").then(r => r.json()).then(r => r.Vt_Y))
  delete vtY.folder
  await setJson({...vtY, name: "Vt_Y_mine", result: "v0 - zz"})
  await p.click("[data-action=recipe-validate]")
  await p.waitForFunction(() => /result: unknown name zz/.test(document.querySelector("[data-status=recipe]")?.textContent ?? ""))
  await setJson({...vtY, name: "Vt_Y_mine"})
  await p.click("[data-action=recipe-try]")
  await p.waitForSelector("[data-table=recipe-steps]", {timeout: 30000})
  const tried = await p.evaluate(() => ({steps: document.querySelectorAll("[data-table=recipe-steps] tr").length,
    status: document.querySelector("[data-status=recipe]").textContent}))
  assert(tried.steps === 9 && /1 values?/.test(tried.status), `tried: ${JSON.stringify(tried)}`)
  await p.click("[data-action=recipe-save]")
  await p.waitForSelector(".recipe-editor [data-recipe=Vt_Y_mine]")
  await p.click("[data-action=recipe-extract]")
  await p.waitForFunction(() => {
    const v = [...window.__paillasseData.data.extracted.values()].filter(r => r.Vt_Y_mine !== undefined)
    return v.length > 50
  }, null, {timeout: 60000})
  const medians = await p.evaluate(() => {
    const m = k => { const v = [...window.__paillasseData.data.extracted.values()].map(r => r[k]).filter(x => x !== undefined).sort((a, b) => a - b); return v[v.length >> 1] }
    return {y: m("Vt_Y_mine"), gm: m("Vt_maxgm")}
  })
  assert(Math.abs(medians.y - medians.gm) < 0.1, `Vt_Y and Vt_maxgm agree within 0.1 V: ${JSON.stringify(medians)}`)
  console.log(`   recipe Vt_Y_mine: median ${medians.y.toFixed(3)} V (Vt_maxgm ${medians.gm.toFixed(3)} V)`)
  for (const w of Object.values((await doc()).windows).filter(w => w.recipe === "Vt_Y_mine")) await p.evaluate(id => window.__paillasse.dispatch("window.close", {id}), w.id)

  step("6b", "graphs: Id–Vg at three drain voltages, C(V) at two frequencies, box plot by split, wafer maps, distribution")
  const openWin = a => p.evaluate(a => window.__paillasse.exec("window.new", a), a)
  const drawn = async id => {
    await p.waitForFunction(id => /\d+ curves/.test(document.querySelector(`[data-window="${id}"] .graph-head`)?.textContent ?? "")
      && document.querySelector(`[data-window="${id}"] .plotbox .plot`), id, {timeout: 30000})
      .catch(async e => { throw new Error(`graph ${id} not drawn: ${await p.evaluate(id => document.querySelector(`[data-window="${id}"]`)?.innerText ?? "no window", id)}`) })
    await p.waitForTimeout(800)
    return p.evaluate(id => {
      const el = document.querySelector(`[data-window="${id}"]`)
      const n = Number((el.querySelector(".graph-head").textContent.match(/(\d+) curves/) ?? [])[1])
      const rows = [...el.querySelectorAll(".graph-foot tr")].slice(1).map(tr => [...tr.children].map(td => td.textContent))
      return {n, errors: [...el.querySelectorAll(".err-text, .warn-text")].map(e => e.textContent), maps: el.querySelectorAll(".plotbox").length,
        titles: [...el.querySelectorAll(".ptitle")].map(e => e.textContent), rows}
    }, id)
  }
  let g = await drawn(await openWin({kind: "graph", title: "Id–Vg by Vd", selection: "meas=Id(Vg) L=0.1 die_x=0 die_y=0", graph: {x: "Vg", y: "abs(Id)", ylog: true, colourBy: "Vd"}}))
  assert(g.n > 0 && g.n % 3 === 0 && !g.errors.length, `Id–Vg: three drain voltages per device (${g.n} curves) ${g.errors}`)
  await p.screenshot({path: `${OUT}/2b-idvg-vd.png`})
  g = await drawn(await openWin({kind: "graph", title: "C(V)", selection: "meas=C(V) die_x=0 die_y=0", graph: {x: "V", y: "C", colourBy: "f"}}))
  assert(g.n > 0 && g.n % 2 === 0 && !g.errors.length, `C(V): two frequencies (${g.n} curves) ${g.errors}`)
  await p.screenshot({path: `${OUT}/2c-cv.png`})
  const sel = "meas=Id(Vg) L=0.1 Vd=0.1"
  g = await drawn(await openWin({kind: "graph", title: "Vt by split", selection: sel, graph: {type: "box", y: "Vt_maxgm", groupBy: "split"}}))
  const med = Object.fromEntries(g.rows.map(r => [r[0], Number(r[3])]))
  assert(!g.errors.length && Math.abs(med.HVT - med.REF - 0.040) < 0.008, `box plot: HVT 40 mV above REF (${JSON.stringify(med)}) ${g.errors}`)
  await p.screenshot({path: `${OUT}/2d-box.png`})
  g = await drawn(await openWin({kind: "graph", title: "Vt wafer maps", selection: sel, graph: {type: "wafer", y: "Vt_maxgm"}}))
  assert(g.maps === 9 && !g.errors.length, `wafer maps: one per lot and wafer (${g.maps}: ${g.titles}) ${g.errors}`)
  await p.screenshot({path: `${OUT}/2e-wafer.png`})
  g = await drawn(await openWin({kind: "graph", title: "Vt distribution", selection: sel, graph: {type: "cdf", y: "Vt_maxgm", groupBy: "lot"}}))
  assert(g.rows.length === 3 && g.rows.every(r => Number(r[1]) > 50) && !g.errors.length, `distribution per lot (${JSON.stringify(g.rows)}) ${g.errors}`)
  await p.screenshot({path: `${OUT}/2f-cdf.png`})
  for (const w of Object.values((await doc()).windows).filter(w => ["Id–Vg by Vd", "C(V)", "Vt by split", "Vt wafer maps", "Vt distribution"].includes(w.title)))
    await p.evaluate(id => window.__paillasse.dispatch("window.close", {id}), w.id)

  // sync: only the parts of the state that changed are sent (no change: no state at all)
  await p.waitForTimeout(1500)
  let n0 = syncFrames.length
  await p.evaluate(() => window.__paillasse.exec("workspace.save"))
  await p.waitForTimeout(800)
  const quiet = syncFrames.slice(n0).map(f => JSON.parse(f))
  assert(quiet.every(m => !m.state || !("doc" in m.state)), `an unchanged document is not sent again: ${quiet.map(m => Object.keys(m.state ?? {})).join(";")}`)
  n0 = syncFrames.length
  await p.evaluate(() => window.__paillasse.dispatch("selection.save", {name: "e2e_sync", filter: "lot=K2801"}))
  await p.waitForTimeout(1200)
  const changed = syncFrames.slice(n0).map(f => JSON.parse(f))
  // a change goes as a patch on the version the server holds, not as the whole document
  const patched = changed.filter(m => m.patch?.doc?.ops?.some(op => op.p.join("/") === "selections/e2e_sync"))
  assert(patched.length && changed.every(m => !m.state?.doc), `a change sends a patch: ${changed.map(f => Object.keys(f)).join(";")}`)
  const docBytes = await p.evaluate(() => JSON.stringify(window.__paillasse.doc).length)
  await p.evaluate(() => window.__paillasse.dispatch("selection.remove", {name: "e2e_sync"}))
  console.log(`   sync: ${quiet.length} frame(s) after a save without change (no document), a change sends ${JSON.stringify(patched[0].patch).length} bytes of patch instead of a ${docBytes}-byte document`)

  step(7, "TDDB in CVS with per-lot offsets and JEDEC checks")
  await search("meas=I(t)")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.tddb']")
  await p.waitForSelector("text=JEDEC compliance", {timeout: 90000})
  await p.screenshot({path: `${OUT}/3-tddb.png`})
  const tddbStatus = await p.locator("[data-status]").first().textContent()
  assert(/censored/.test(tddbStatus) && /jump/.test(tddbStatus), `TDDB statuses: ${tddbStatus}`)

  step("7a", "Extract › Event / breakdown on I(t) and Value at / x at with extrapolation")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.extract.Event']")
  const evWin = (await p.evaluate(() => Object.values(window.__paillasse.doc.windows).find(w => w.recipe === "Event")))?.id
  assert(evWin, "Event window opened")
  await p.evaluate(id => window.__paillasse.dispatch("window.set", {id, patch: {params: {meas: "I(t)", secondary: "all"}}}), evWin)
  await p.waitForFunction(() => [...window.__paillasseData.data.extracted.values()].filter(r => r.Event !== undefined).length > 20, null, {timeout: 60000})
  const how = await p.evaluate(id => [...document.querySelectorAll(`[data-window="${id}"] table tr td:nth-child(7)`)].map(t => t.textContent), evWin)
  assert(how.some(t => /^jump/.test(t)) && how.some(t => /censored/.test(t)), `event statuses: ${[...new Set(how)].join(" | ")}`)
  await p.click("[data-tab=Settings]")
  await p.waitForSelector("[data-param=criteria] select", {timeout: 5000}).catch(() => {})
  assert(await p.locator("[data-param=criteria] select").count() >= 2, "criteria editor in Settings")
  console.log(`   Event: ${how.filter(t => /^jump/.test(t)).length} breakdowns, ${how.filter(t => /censored/.test(t)).length} censored`)
  await p.evaluate(id => window.__paillasse.dispatch("window.close", {id}), evWin)
  await p.click("[data-tab=Data]")
  await search("meas=Id(Vg) L=0.1")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.extract.Interp']")
  const inWin = (await p.evaluate(() => Object.values(window.__paillasse.doc.windows).find(w => w.recipe === "Interp")))?.id
  await p.evaluate(id => window.__paillasse.dispatch("window.set", {id, patch: {params: {mode: "value_at", target: 1.2, extrapolate: 3, abs: 1}}}), inWin)
  await p.click("[data-tab=Settings]")
  await p.waitForFunction(() => [...window.__paillasseData.data.extracted.values()].filter(r => r.y_at_1p2 !== undefined).length > 20, null, {timeout: 60000})
  const how2 = await p.evaluate(id => [...document.querySelectorAll(`[data-window="${id}"] table tr td:nth-child(7)`)].map(t => t.textContent), inWin)
  console.log(`   Interp y at Vg = 1.2 V: ${how2.length} rows, ${how2.filter(t => /extrapolated/.test(t)).length} extrapolated`)
  await p.waitForSelector("select[data-param=mode]", {timeout: 5000}).catch(() => {})
  assert(await p.locator("select[data-param=mode]").count() === 1, "mode choice in Settings")
  await p.evaluate(id => window.__paillasse.dispatch("window.close", {id}), inWin)
  await p.click("[data-tab=Data]")

  step("7b", "Edit database: a rule on the wafer tab, a manual value, undo")
  await p.click("[data-menu=Edit]"); await p.click("[data-cmd='db.edit']")
  await p.waitForSelector("[data-level=wafer]")
  await p.click("[data-level=wafer]"); await p.waitForTimeout(400)
  await p.click("[data-action=db-rules]")
  await p.locator(".dialog [aria-label=column]").fill("anneal")
  await p.selectOption(".dialog [aria-label='rule kind']", "lookup")
  await p.locator(".dialog [aria-label=field]").fill("wafer")
  await p.locator(".dialog [aria-label=table]").fill("1, 950\n2, 1000\n3, 1050")
  await p.waitForFunction(() => /9 of 9 items get a value/.test(document.querySelector("[data-status=rule]")?.textContent ?? ""))
  await p.click("[data-action=apply-rule]")
  const dbv = (await doc()).db
  assert(dbv.values.wafer["K2801/W1"].anneal === 950 && dbv.rules.length === 1 && dbv.rules[0].changed === 9, "rule sets a typed value per wafer")
  await p.locator(".db-grid tr[data-key='K2802/W2'] td[data-col=anneal]").dblclick()
  await p.keyboard.type("999"); await p.keyboard.press("Enter")
  assert((await doc()).db.values.wafer["K2802/W2"].anneal === 999, "cell edit")
  await p.keyboard.press("Control+z")
  assert((await doc()).db.values.wafer["K2802/W2"].anneal === 1000, "undo the cell edit")
  // the manual attribute is a field everywhere: a facet in the data browser
  await p.waitForSelector("[data-facet=anneal]")
  await p.screenshot({path: `${OUT}/3b-database.png`})

  step("7c", "load EM and HCI data by lot (EM of K2803 is in two files); EM and HCI analyses; F1 opens the window's manual page")
  await p.keyboard.press("Control+o")
  await p.click("[data-tab=lots]")
  await p.click("[data-col=technology] [data-item=T28LP]")
  await p.click("[data-col=maskset] [data-item=M28A]")
  for (const l of ["K2801", "K2802", "K2803"]) await p.check(`[data-lot=${l}]`)
  await p.check("[data-plan=EM]"); await p.check("[data-plan=HCI]")
  await p.click("[data-action=load]"); await idle()
  await p.waitForFunction(() => !/⏳/.test(document.getElementById("statusbar").innerText), null, {timeout: 60000})
  await search("")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.em']")
  await p.waitForFunction(() => [...document.querySelectorAll("[data-status=analysis]")].some(e => /lines, \d+ failures/.test(e.textContent)), null, {timeout: 90000})
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.degradation.HCI_NMOS']")
  await p.waitForFunction(() => [...document.querySelectorAll("[data-status=analysis]")].some(e => /master|n =|devices/.test(e.textContent)), null, {timeout: 90000})
  await p.screenshot({path: `${OUT}/3c-hci.png`})
  await p.keyboard.press("F1")
  await p.waitForSelector(".help-page h1:has-text('Degradation analysis')")
  await p.click(".help-page [data-cmd='analysis.nvm']").catch(() => {})  // a "Try it" button is optional here
  await p.evaluate(() => window.dispatchEvent(new CustomEvent("paillasse:help", {detail: "standards-em"})))
  await p.waitForSelector(".help-page >> text=criterion_dR_pct", {timeout: 10000})
  // the NVM window the "Try it" button may have opened is closed again
  for (const w of Object.values((await doc()).windows).filter(w => w.kind === "nvm")) await p.evaluate(id => window.__paillasse.dispatch("window.close", {id}), w.id)

  step("7d", "script console and a reference workflow: bind, validate, run, review")
  await p.click("[data-menu=Workflow]"); await p.click("[data-cmd='workflow.console']")
  await p.waitForSelector(".console-code .cm-content")
  // the code editor: a refused import is underlined before anything runs, keywords are coloured,
  // the paillasse API is completed
  const code = p.locator(".console-code .cm-content")
  await code.fill("import os\n")
  await p.waitForSelector(".console-code .cm-lintRange-error", {timeout: 10000})
  await code.fill("for c in paillasse.cur")
  await p.waitForSelector(".cm-tooltip-autocomplete >> text=curves", {timeout: 10000})
  await p.keyboard.press("Escape")
  assert(await p.locator(".console-code .tok-keyword").count() > 0, "keywords highlighted")
  await code.fill("r = paillasse.analyse('em')\npaillasse.result(round(r['params']['n']['value'], 2))\n")
  await p.waitForSelector(".console-code .cm-lintRange-error", {state: "detached", timeout: 10000})
  await p.click("[data-action=console-run]")
  await p.waitForSelector("[data-status=console] >> text=result:", {timeout: 60000})
  assert(/result: 2(\.0)?\b/.test(await p.locator("[data-status=console]").innerText()), "console: EM n = 2")
  await p.click("[data-menu=Workflow]"); await p.click("[data-cmd='workflow.run']")
  await p.click("button[data-action=wf-run][data-wf=mos-vt-ss-ion]")
  // every workflow with parameters starts with its configuration window
  await p.waitForSelector("[data-status=wf-config] [data-param=group] select")
  await p.click("[data-action=wf-config-ok]")
  await p.waitForSelector("[data-status=wf-config-summary]")
  await p.click("[data-action=wf-validate]")
  await p.waitForSelector("[data-status=wf-ok]")
  await p.click("[data-action=wf-go]")
  await p.waitForSelector("[data-status=wf-review]", {timeout: 180000})
  const review = await p.locator("[data-status=wf-review]").innerText()
  assert(/7 done, 0 skipped, 0 failed/.test(review) && /geometries/.test(review), "workflow ran all steps: " + review.slice(0, 200))
  await p.screenshot({path: `${OUT}/3d-workflow.png`})
  await p.keyboard.press("Escape"); await idle()
  const runs = (await doc()).runs
  assert(runs.length === 1 && runs[0].workflow === "reference/mos-vt-ss-ion" && runs[0].data_hash, "the run and its provenance are in the workspace")
  await p.waitForTimeout(3000)

  step("7e", "HTS / stress voiding: configuration window (before and after files, common devices, a rename associated, parameters and a point of a curve), run, changes per device")
  await p.click("[data-menu=Workflow]"); await p.click("[data-cmd='workflow.run']")
  await p.click("button[data-action=wf-run][data-wf=hts-stress-voiding]")
  await p.waitForSelector("[data-status=wf-config] [data-status=cmp-devices]")
  const files7 = await p.$$eval("[data-status=wf-config] .cmp-files button", bs => bs.map(b => b.textContent))
  assert(files7[0] === "K2804_HTS_t0.h5" && /^3 files: K2804_HTS_t168h_W01.h5, K2804_HTS_t168h_W02.h5, K2804_HTS_t168h_retest.h5/.test(files7[1]), "before and after files: " + files7)
  // the via chain of wafer 2 is named VIA_M1M2_1k in the after file: 29 devices on each side alone, a rename suggested
  const count7 = () => p.locator("[data-status=cmp-count]").innerText()
  assert(/^145 devices common to both sides · 29 before only · 29 after only/.test(await count7()), "common devices: " + await count7())
  const opts7 = await p.$$eval("tr[data-orphan='device:after:VIA_M1M2_1k'] select option", os => os.map(o => o.textContent))
  assert(opts7.join("|") === "— not associated —|VIA_M1M2_1000  (suggested)", "the renamed device and its suggestion: " + opts7)
  assert(await p.locator("tr[data-orphan='device:before:VIA_M1M2_1000']").count() === 1, "the old name has devices before only")
  await p.click("[data-action=cmp-suggest]")
  assert(/^174 devices common to both sides · none on one side only/.test(await count7()), "after the association: " + await count7())
  assert(/after: VIA_M1M2_1k/.test(await p.locator("[data-table=cmp-devices] tr[data-row=VIA_M1M2_1000]").innerText()), "the association is shown on the device")
  // the parameters: the extractions of the measurements the devices have, the reference ones ticked
  const checks7 = await p.$$eval("[data-table=cmp-checks] tr[data-check]", trs => trs.map(tr => [tr.dataset.check, tr.querySelector("input[type=checkbox]").checked,
    tr.querySelector("select").value, tr.querySelector("input.num").value, tr.children[3].textContent]))
  const ticked7 = checks7.filter(c => c[1])
  assert(ticked7.map(c => c[0]).join() === "Vt_cc,Ioff,Cmax,R" && ticked7[1][2] === "decades" && ticked7[1][3] === "2" && ticked7.every(c => c[4] === "58")
    && ["Vt_maxgm", "SS", "Ion"].every(n => checks7.some(c => c[0] === n && !c[1])), "parameters offered: " + JSON.stringify(checks7))
  // a point of a curve: Id[0] of the highest-Vd curve (the leakage at Vg = -0.2 V), compared in decades
  await p.selectOption("[data-field=pt-meas]", "Id(Vg)")
  await p.selectOption("[data-field=pt-mode]", "index")
  await p.fill("[data-field=pt-at]", "0")
  await p.selectOption("[data-field=pt-sec]", "sat")
  await p.click("[data-action=cmp-add-point]")
  await p.waitForSelector("tr[data-check=Id_0_hi]")
  await p.selectOption("tr[data-check=Id_0_hi] select", "decades")
  await p.fill("tr[data-check=Id_0_hi] input.num", "2"); await p.press("tr[data-check=Id_0_hi] input.num", "Tab")
  assert(/Id\[0\] \(highest Vd\), Id\(Vg\)/.test(await p.locator("tr[data-check=Id_0_hi]").innerText()), "the point's label")
  await p.screenshot({path: `${OUT}/3e-hts-config.png`})
  await p.click("[data-action=wf-config-ok]")
  await p.waitForSelector("[data-status=wf-config-summary]")
  await p.click("[data-action=wf-validate]")
  await p.waitForSelector("[data-status=wf-ok]")
  assert(/4 file\(s\) chosen in the configuration, 4 to load/.test(await p.locator(".wf-plan").innerText()), "the plan loads the four files")
  await p.click("[data-action=wf-go]")
  await p.waitForSelector("[data-status=wf-review]", {timeout: 180000})
  const htsReview = await p.locator("[data-status=wf-review]").innerText()
  assert(/1 done, 0 skipped, 0 failed/.test(htsReview) && /Devices out of criterion/i.test(htsReview), "HTS run: " + htsReview.slice(0, 300))
  await p.screenshot({path: `${OUT}/3f-hts-review.png`})
  await p.keyboard.press("Escape"); await idle()
  const d7 = await doc()
  const hstat = Object.values(d7.db.values.device ?? {}).flatMap(v => Object.entries(v).filter(([k]) => /^HTS_.+_status$/.test(k)).map(([k, x]) => `${k}=${x}`))
  const fails = hstat.filter(x => x.endsWith("=fail"))
  const fails4 = fails.filter(x => !x.startsWith("HTS_Id_0_hi_"))
  assert(hstat.length === 5 * 58 && fails4.length === 9 && fails.filter(x => x.startsWith("HTS_R_")).length === 4, `pass or fail per device and parameter (${hstat.length}, ${fails})`)
  // the point of a curve: Id[0] (Vg = -0.2 V, Vd = 1.1 V) before and after for each NMOS: the leakage the bake
  // adds is far above the initial current there, about +2.5 decades, more for the devices failing on Ioff
  const pts = Object.values(d7.db.values.device ?? {}).filter(v => "HTS_Id_0_hi" in v)
  const ch = pts.map(v => v.HTS_Id_0_hi).filter(x => x !== null).sort((a, b) => a - b)
  assert(pts.length === 58 && pts.every(v => v.HTS_Id_0_hi_before > 0 && v.HTS_Id_0_hi_after > 0) && ch.length === 58
    && Math.abs(ch[29] - 2.5) < 0.5, `Id[0] per device (${pts.length}, median change ${ch[29]} decades)`)
  const htsWins = Object.values(d7.windows).filter(w => w.title.startsWith("HTS "))
  assert(htsWins.length === 10, "a box plot and a distribution per parameter: " + htsWins.map(w => w.title))
  g = await drawn(htsWins.find(w => w.title.startsWith("HTS Vt_cc") && w.type === "box").id)
  assert(g.n === 58 && !g.errors.length && Math.abs(Number(g.rows[0][3]) - 1.06) < 0.3, `ΔVt box plot: 58 devices, median about +1 % (${g.n}, ${JSON.stringify(g.rows)}) ${g.errors}`)
  // the graph window alone, without the floating windows above it
  const shot = async (id, file) => {
    await p.evaluate(id => { const pa = window.__paillasseData.app.dv.getPanel(id); pa?.api.setActive(); pa?.api.maximize() }, id)
    await p.evaluate(() => document.querySelectorAll(".dv-resize-container").forEach(e => e.style.visibility = "hidden"))
    await p.waitForTimeout(1500)
    await p.screenshot({path: `${OUT}/${file}`})
    await p.evaluate(id => { document.querySelectorAll(".dv-resize-container").forEach(e => e.style.visibility = ""); window.__paillasseData.app.dv.getPanel(id)?.api.exitMaximized() }, id)
  }
  await shot(htsWins.find(w => w.title.startsWith("HTS Vt_cc") && w.type === "box").id, "3g-hts-box.png")
  g = await drawn(htsWins.find(w => w.title.startsWith("HTS Ioff") && w.type === "cdf").id)
  assert(g.n === 58 && !g.errors.length, `ΔIoff distribution (${g.n}) ${g.errors}`)
  await shot(htsWins.find(w => w.title.startsWith("HTS Ioff") && w.type === "cdf").id, "3h-hts-cdf.png")
  for (const w of htsWins) await p.evaluate(id => window.__paillasse.dispatch("window.close", {id}), w.id)

  step("7f", "graphs to PowerPoint, one slide per graph titled with the graph's title; a floating window minimised, exported, restored")
  const gA = await openWin({kind: "graph", title: "Slide A: Id–Vg", selection: "meas=Id(Vg) L=0.1 die_x=0 die_y=0 lot=K2801", graph: {x: "Vg", y: "abs(Id)", ylog: true}})
  assert((await drawn(gA)).n > 0, "graph A drawn")
  const gB = await openWin({kind: "graph", title: "Slide B: Vt wafer maps", selection: "meas=Id(Vg) L=0.1 Vd=0.1 lot=K2801", graph: {type: "wafer", y: "Vt_maxgm"}})
  assert((await drawn(gB)).maps === 3, "graph B: three wafer maps")
  const groupButton = (id, sel) => p.evaluate(([id, sel]) => window.__paillasseData.app.dv.getPanel(id).group.element.querySelector(sel).click(), [id, sel])
  await groupButton(gA, "[aria-label=float]")
  await p.waitForTimeout(500)
  await groupButton(gA, "[data-action=win-minimise]")
  await p.waitForSelector(`.mdi-bar [data-minimised="${gA}"]`)
  assert(!await p.locator(`[data-window="${gA}"]`).isVisible(), "the minimised window is hidden")
  await p.click("[data-menu=File]"); await p.click("[data-cmd='report.export_graphs']")
  await p.click(".dialog button:has-text('None')")
  await p.check(`.dialog [data-win="${gA}"]`); await p.check(`.dialog [data-win="${gB}"]`)
  const dlg = p.waitForEvent("download", {timeout: 120000})
  await p.click("[data-action=export-graphs]")
  const deck = await dlg
  assert(/-graphs-.*\.pptx$/.test(deck.suggestedFilename()), "graphs file name " + deck.suggestedFilename())
  await deck.saveAs(`${OUT}/graphs.pptx`)
  const slides = JSON.parse(require("child_process").execFileSync(process.env.PAILLASSE_PYTHON || "python3", ["-c",
    "import sys, json\nfrom pptx import Presentation\np = Presentation(sys.argv[1])\n" +
    "import io\nfrom PIL import Image\n" +
    "def ink(x):\n    im = Image.open(io.BytesIO(x.image.blob)).convert('L')\n    return round(sum(1 for v in im.getdata() if v < 200) / (im.width * im.height), 3)\n" +
    "print(json.dumps([[s.shapes.title.text, [[round(x.width / p.slide_width, 2), ink(x)] for x in s.shapes if x.shape_type == 13]] for s in p.slides]))",
    `${OUT}/graphs.pptx`]).toString())
  assert(JSON.stringify(slides.map(s => s[0])) === JSON.stringify(["Slide A: Id–Vg", "Slide B: Vt wafer maps"]), "one slide per graph, titled: " + JSON.stringify(slides))
  // [width / slide width, share of drawn (dark) pixels]: no blank picture, the minimised graph included
  assert(slides[0][1].length === 1 && slides[0][1][0][0] > 0.4 && slides[1][1].length === 3 && slides.every(s => s[1].every(([, ink]) => ink > 0.01)),
    "pictures: the minimised graph drawn, three wafer maps: " + JSON.stringify(slides))
  await p.waitForSelector(`.mdi-bar [data-minimised="${gA}"]`)  // still minimised after the export
  await p.click(`.mdi-bar [data-minimised="${gA}"]`)
  await p.waitForSelector(".mdi-bar", {state: "detached"})
  assert(await p.locator(`[data-window="${gA}"]`).isVisible(), "restored from the bar")

  step("7g", "Edit › Preferences saved as JSON (colour order, resolution); Copy graph to the clipboard; export as SVG and PNG")
  await p.click("[data-menu=Edit]"); await p.click("[data-cmd='edit.preferences']")
  await p.selectOption(".dialog [data-pref=palette-preset]", "Black first (print)")
  await p.fill(".dialog [data-pref='export.dpi']", "192"); await p.press(".dialog [data-pref='export.dpi']", "Tab")
  await p.selectOption(".dialog [data-pref='export.clipboard']", "both")
  await p.click(".dialog [data-pref=save]"); await idle()
  const saved = await p.evaluate(() => fetch("api/preferences").then(r => r.json()))
  assert(saved.palette[0] === "#000000" && saved.export.dpi === 192 && saved.version === 1, "preferences.json: " + JSON.stringify(saved).slice(0, 200))
  // the new colour order is used at once: graph A's first lot... its curves are now black
  await p.waitForFunction(id => {
    const v = window.__paillasseData.app.views.get(id)
    const ss = [...v.plots[0].sources.values()].map(s => s.data.color).filter(Boolean).flat()
    return ss.includes("#000000")
  }, gA)
  await p.evaluate(id => window.__paillasseData.app.dv.getPanel(id).api.setActive(), gA)
  await p.waitForFunction(id => window.__paillasseData.app.activeWin === id, gA)
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"])
  await p.click("[data-menu=Edit]"); await p.click("[data-cmd='graph.copy']")
  await p.waitForFunction(() => /Graph copied|Not copied/.test(document.body.innerText), null, {timeout: 30000})
  const copied = await p.evaluate(async () => {
    if (/Not copied/.test(document.body.innerText)) return {error: document.body.innerText.match(/Not copied[^\n]*/)[0]}
    const out = {}
    for (const it of await navigator.clipboard.read()) for (const t of it.types) {
      const b = await it.getType(t)
      if (t === "image/png") { const u = new Uint8Array(await b.arrayBuffer()); const dv = new DataView(u.buffer); out[t] = [dv.getUint32(16), dv.getUint32(20)] }
      else out[t] = (await b.text()).slice(0, 80)
    }
    return out
  })
  assert(copied["image/png"] && copied["image/png"][0] > 1000, "clipboard PNG at 192 dpi (twice the screen size): " + JSON.stringify(copied))
  assert(!copied["image/svg+xml"] || /<svg|<\?xml/.test(copied["image/svg+xml"]), "clipboard SVG: " + JSON.stringify(copied))
  const svgDl = p.waitForEvent("download")
  await p.click("[data-menu=File]"); await p.click("[data-cmd='graph.export_svg']")
  const svgFile = await svgDl
  assert(svgFile.suggestedFilename() === "Slide A_ Id–Vg.svg", "SVG file name " + svgFile.suggestedFilename())
  await svgFile.saveAs(`${OUT}/graph.svg`)
  const svgText = require("fs").readFileSync(`${OUT}/graph.svg`, "utf8")
  const svgW = +svgText.match(/<svg[^>]*\swidth="(\d+)"/)[1]
  assert(/<path|<line|<polyline/.test(svgText) && svgText.includes("Vg") && svgW > 300, "a vector picture with its axis labels, " + svgW + " px wide")
  const pngDl = p.waitForEvent("download")
  await p.click("[data-menu=File]"); await p.click("[data-cmd='graph.export_png']")
  const pngFile = await pngDl
  await pngFile.saveAs(`${OUT}/graph.png`)
  const png = require("fs").readFileSync(`${OUT}/graph.png`)
  const pngW = png.readUInt32BE(16), phys = png.indexOf("pHYs")
  assert(pngW === svgW * 2, `PNG at 192 dpi is twice the SVG width: ${pngW} vs ${svgW}`)
  assert(phys > 0 && Math.round(png.readUInt32BE(phys + 4) * 0.0254) === 192, "the PNG records 192 dpi")
  // the same graph's data to Excel: points, one row per curve, a wide table on a shared x
  const xlDl = p.waitForEvent("download")
  await p.click("[data-menu=File]"); await p.click("[data-cmd='graph.export_data']")
  await p.waitForSelector(".dialog [data-action=export-all]", {timeout: 1500}).then(b => b.click()).catch(() => {})
  const xlFile = await xlDl
  assert(/\.xlsx$/.test(xlFile.suggestedFilename()), "Excel file name " + xlFile.suggestedFilename())
  await xlFile.saveAs(`${OUT}/graph.xlsx`)
  const book = require("child_process").execFileSync("python3", ["-c",
    "import zipfile,sys,re; z=zipfile.ZipFile(sys.argv[1]); w=z.read('xl/workbook.xml').decode(); s=z.read('xl/worksheets/sheet1.xml').decode(); print(','.join(re.findall(r'sheet name=\"([^\"]+)\"', w)), s.count('<row '))",
    `${OUT}/graph.xlsx`]).toString().trim()
  const [sheetList, nRows] = book.split(" ")
  assert(/^Points,(Wide,)?Curves,About$/.test(sheetList) && +nRows > 100, `Excel sheets: ${book}`)
  console.log(`   Excel: sheets ${sheetList}, ${+nRows - 1} points`)
  // back to the defaults for the rest of the scenario
  await p.evaluate(() => fetch("api/preferences", {method: "POST", headers: {"Content-Type": "application/json"}, body: "{}"}))
  await p.click("[data-menu=Edit]"); await p.click("[data-cmd='edit.preferences']")
  await p.click(".dialog [data-pref=reset]"); await p.click(".dialog [data-pref=save]"); await idle()

  for (const id of [gA, gB]) await p.evaluate(id => window.__paillasse.dispatch("window.close", {id}), id)

  step(8, "report, close, reopen on a smaller screen")
  await p.click("[data-menu=File]"); await p.click("[data-cmd='report.export']")
  const dl = p.waitForEvent("download", {timeout: 90000})
  await p.click("[data-action=export]")
  const file = await dl
  await file.saveAs(`${OUT}/report.pptx`)
  const before = (await doc()).order.length
  await p.waitForFunction(() => /saved/.test(document.querySelector("[data-status=sync]")?.textContent ?? ""), null, {timeout: 15000})
  const hist = () => p.evaluate(() => JSON.stringify({steps: window.__paillasse.steps, pos: window.__paillasse.pos}))
  const histBefore = await hist()
  const docBefore = JSON.stringify(await doc())
  await p.click("[data-menu=File]"); await p.click("[data-cmd='workspace.close']")
  await p.waitForSelector("text=no workspace")
  await p.setViewportSize({width: 1100, height: 700})
  await p.click("[data-menu=File]"); await p.click("[data-cmd='workspace.open']")
  await p.click(`[data-open="alice/${name}"]`)
  await idle()
  await p.waitForTimeout(3000)
  const after = await doc()
  assert(after.order.length === before && Object.keys(after.excluded).length === byRule, "windows and exclusions restored")
  await p.screenshot({path: `${OUT}/4-reopened-small.png`})
  // the whole undo history survives the reopen, step for step
  assert(await hist() === histBefore, "undo history restored identical")
  assert(await p.evaluate(() => window.__paillasse.pos) >= 5, "undo history restored")
  // undo back to the last window opened or closed, then redo everything: the document is as it was
  let undone = 0
  while ((await doc()).order.length === before) {
    assert(await p.evaluate(() => window.__paillasse.canUndo), "a window was opened or closed in this session")
    await p.keyboard.press("Control+z"); undone++
  }
  assert(Math.abs((await doc()).order.length - before) === 1, "undo after reopening opens or closes one window")
  for (let i = 0; i < undone; i++) await p.keyboard.press("Control+y")
  assert(JSON.stringify(await doc()) === docBefore, "redo gives the document back exactly")

  step(9, "a second user finds the workspace and opens it read-only")
  const bob = await ctx.newPage()
  bob.on("pageerror", e => errors.push("bob pageerror: " + e.message))
  await bob.goto(URL.replace(/:(\d+)\//, (m, port) => `:${Number(port) + 1}/`))
  await bob.waitForSelector("[data-action=new-workspace]")
  await bob.keyboard.press("Escape").catch(() => {})
  await bob.click("button:has-text('Cancel')").catch(() => {})
  await bob.click("[data-menu=File]"); await bob.click("[data-cmd='workspace.find']")
  await bob.fill(".dialog input[type=search]", "K2801"); await bob.press(".dialog input[type=search]", "Enter")
  await bob.waitForSelector(`text=alice/${name}`)
  await bob.locator("tr", {hasText: `alice/${name}`}).locator("button:has-text('Open')").click()
  await bob.waitForFunction(() => /read-only/.test(document.getElementById("titletools").innerText))
  const bobWs = await bob.evaluate(() => window.__paillasseData.app.ws)
  assert(bobWs.readonly && bobWs.owner === "alice", "bob: read-only")
  await bob.close()

  step(10, "TDDB at three temperatures and three areas, three lots: Ea and area scaling fitted with β, γ and the lot offsets")
  await p.bringToFront()
  // the menu, not Ctrl+O: after the second user's page closes, the keyboard focus may not be back here
  await p.click("[data-menu=File]"); await p.click("[data-cmd='data.selector']")
  await p.waitForSelector("[data-tab=files].on")
  await p.fill("[data-field=file-filter]", "TDDB_CVS_TA")
  await p.check(folder)
  await p.fill("[data-field=file-filter]", "")
  const sumTA = await p.locator("[data-status=load-summary]").innerText()
  assert(/^9 file\(s\)/.test(sumTA) && !/only part of/.test(sumTA), "9 files, whole sets: " + sumTA)
  await p.click("[data-action=load]")
  await idle()
  await p.waitForFunction(() => !/⏳/.test(document.getElementById("statusbar").innerText), null, {timeout: 90000})
  await search("test_plan=TDDB_CVS_TA")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.tddb']")
  // the new window (selection test_plan=TDDB_CVS_TA); step 7's window (meas=I(t)) now also holds these devices
  const ours = t => /Arrhenius/.test(t) && /\(25, 105, 150 °C\)/.test(t)
  await p.waitForFunction(() => [...document.querySelectorAll("[data-ea]")].some(e => /Arrhenius/.test(e.textContent) && /\(25, 105, 150 °C\)/.test(e.textContent)),
    null, {timeout: 90000}).catch(() => {})
  const eaText = await p.evaluate(() => [...document.querySelectorAll("[data-ea]")].map(e => e.textContent).join(" | "))
  const mine = eaText.split(" | ").find(ours)
  assert(mine, "a TDDB window fitted on the three temperatures: " + eaText)
  const ea = Number(/Ea = ([\d.]+)/.exec(mine)[1])
  assert(Math.abs(ea - 0.6) < 0.02, "Ea from the three temperatures: " + mine)
  await p.screenshot({path: `${OUT}/10-tddb-temperature-area.png`})
  console.log("  ", eaText)

  if (errors.length) throw new Error("console errors:\n" + errors.join("\n"))
  console.log("e2e scenario passed")
  await browser.close()
})().catch(e => { console.error(e.message); process.exit(1) })
