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
  await p.fill("[data-field=file-filter]", "TDDB_CVS")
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

  step(7, "TDDB in CVS with per-lot offsets and JEDEC checks")
  await search("meas=I(t)")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.tddb']")
  await p.waitForSelector("text=JEDEC compliance", {timeout: 90000})
  await p.screenshot({path: `${OUT}/3-tddb.png`})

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
  await p.waitForSelector(".console-code")
  await p.locator(".console-code").fill("r = paillasse.analyse('em')\npaillasse.result(round(r['params']['n']['value'], 2))\n")
  await p.click("[data-action=console-run]")
  await p.waitForSelector("[data-status=console] >> text=result:", {timeout: 60000})
  assert(/result: 2(\.0)?\b/.test(await p.locator("[data-status=console]").innerText()), "console: EM n = 2")
  await p.click("[data-menu=Workflow]"); await p.click("[data-cmd='workflow.run']")
  await p.click("button[data-action=wf-run][data-wf=mos-vt-ss-ion]")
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
  // undo back to the last window opened, then redo everything: the document is as it was
  let undone = 0
  while ((await doc()).order.length === before) {
    assert(await p.evaluate(() => window.__paillasse.canUndo), "a window was opened in this session")
    await p.keyboard.press("Control+z"); undone++
  }
  assert((await doc()).order.length === before - 1, "undo after reopening closes the last window opened")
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

  if (errors.length) throw new Error("console errors:\n" + errors.join("\n"))
  console.log("e2e scenario passed")
  await browser.close()
})().catch(e => { console.error(e.message); process.exit(1) })
