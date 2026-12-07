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

  step(2, "load two releases of one test plan and a TDDB test plan")
  await p.keyboard.press("Control+o")
  await p.click("[data-col=technology] [data-item=T28LP]")
  await p.click("[data-col=maskset] [data-item=M28A]")
  for (const l of ["K2801", "K2802", "K2803"]) await p.check(`[data-lot=${l}]`)
  await p.check("[data-plan=PARAM_MOS]")
  await p.check('[data-release="PARAM_MOS/r1"]')  // both releases explicitly (radio "latest" is the default)
  await p.check('[data-release="PARAM_MOS/r2"]')
  await p.check("[data-plan=TDDB_CVS]")
  await p.click("[data-action=load]")
  await idle()
  await p.waitForFunction(() => /curves/.test(document.getElementById("statusbar").innerText) && !/⏳/.test(document.getElementById("statusbar").innerText), null, {timeout: 60000})
  const d1 = await doc()
  assert(d1.loads.length === 1, "one load")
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

  step(7, "TDDB in CVS with per-lot offsets and JEDEC checks")
  await search("meas=I(t)")
  await p.click("[data-menu=Analysis]"); await p.click("[data-cmd='analysis.tddb']")
  await p.waitForSelector("text=JEDEC compliance", {timeout: 90000})
  await p.screenshot({path: `${OUT}/3-tddb.png`})

  step(8, "report, close, reopen on a smaller screen")
  await p.click("[data-menu=File]"); await p.click("[data-cmd='report.export']")
  const dl = p.waitForEvent("download", {timeout: 90000})
  await p.click("[data-action=export]")
  const file = await dl
  await file.saveAs(`${OUT}/report.pptx`)
  const before = (await doc()).order.length
  await p.waitForFunction(() => /saved/.test(document.querySelector("[data-status=sync]")?.textContent ?? ""), null, {timeout: 15000})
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
  // undo history survives the reopen: undo the report settings, then the TDDB window
  assert(await p.evaluate(() => window.__paillasse.undoStack.length) >= 5, "undo history restored")
  await p.keyboard.press("Control+z"); await p.keyboard.press("Control+z")
  assert((await doc()).order.length === before - 1, "undo after reopening closes the last window opened")
  await p.keyboard.press("Control+y"); await p.keyboard.press("Control+y")
  assert((await doc()).order.length === before, "redo")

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
