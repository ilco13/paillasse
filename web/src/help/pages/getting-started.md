# Getting started

This tour follows the engineer scenario on the demo data. It takes about ten minutes. Each step has a **Try it** button that runs the command for you.

## 1. Create a workspace

When Paillasse opens, the workspace list appears. Click **New workspace**, type a name and press [[Enter]]. Your work is saved continuously from now on; the status bar shows **✓ saved**.

[Open the workspace list](cmd:workspace.open)

## 2. Load data

Open the [data selector](data-selector) with **File › Load data…** ([[Ctrl+O]]). In the **Files** tab, open **Examples › T28LP/M28A** and tick the `PARAM_MOS` files of the three lots (type `PARAM_MOS` in the filter, then tick the folder's box) and the `TDDB_CVS` files. The summary counts what you picked. Click **Load**.

You can also choose **By lot**: technology **T28LP**, maskset **M28A**, the lots **K2801**–**K2803**, then the test plans **PARAM_MOS** (both releases r1 and r2) and **TDDB_CVS**.

[Load data…](cmd:data.selector)

## 3. Find and plot

The side bar's **Data** tab is the [data browser](data-browser). Click facet values (for example `meas = Id(Vg)` and `L = 0.1`) or type in the search box: `meas=Id(Vg) L=0.1`. Click **Plot** (or press [[Enter]]). Paillasse picks sensible axes and a log scale.

Save the search with **Save selection…** so you can reuse it in graphs, analyses and workflows.

## 4. Look at the graph and change it

Click the graph, then the side bar's **Settings** tab. Every setting is a text field with a helper button: type `gm` in **Y2** to add the transconductance on a second axis, or `wafer` in **Colour by**. See [Graph windows](graph).

## 5. Clean

Lasso noisy curves (drag on the graph) and press [[Del]] to exclude them; [[Ctrl+Z]] brings them back. Then run the cleaning rules: **Analysis › Check cleaning flags…** shows what each rule flagged; nothing is excluded until you confirm. See [Selecting and excluding](selection) and [Cleaning](cleaning).

[Check cleaning flags…](cmd:analysis.clean)

## 6. Extract

**Analysis › Extract Vt_maxgm** opens an extraction window: a table of values linked to the curves (click a row, the curve is selected everywhere), with a box plot per wafer. See [Extraction](extraction).

[Extract Vt at max gm](cmd:analysis.extract.Vt_maxgm)

## 7. Reliability

**Analysis › TDDB — constant voltage (CVS)** fits the breakdown times with a Weibull model, compares acceleration models, gives one lifetime per lot with its confidence interval and checks the result against JEDEC. The same pattern holds for [EM](em), [HCI and BTI](degradation) and [NVM](nvm).

[TDDB analysis](cmd:analysis.tddb)

## 8. Report, close, reopen

**File › Export PowerPoint report…** ([[Ctrl+P]]) writes the graphs, tables, JEDEC checks and cleaning summary. Close the workspace, reopen it (even on a smaller screen): every window, exclusion and the undo history come back.

## Next

- The [demos](examples) walk through each reliability mechanism on the demo data, with the true values the analyses should recover.
- [Workflows](workflows) record what you just did, so a colleague can rerun it on their own lots.
