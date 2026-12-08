# PowerPoint report

**File › Export PowerPoint report…** ([[Ctrl+P]]) writes a .pptx from the workspace.

In the dialog, give a title and a conclusion, and tick the windows to include. The report contains:

- a title slide with the context: technology, maskset, lots, wafers, test plans, releases;
- one slide per graph (with its axes and grouping as caption) and per analysis plot;
- tables: extraction statistics per lot and group (N, mean, median, σ, min, max, failed), TDDB, EM, degradation and NVM models and per-lot lifetimes;
- the JEDEC checks of the analyses, with their clauses;
- the cleaning summary: curves excluded per rule, manual exclusions, deletions;
- the workflow runs recorded in the workspace, with their provenance.

Graphs are drawn at the size of their window: enlarge a window before exporting for a sharper picture. A company template can be dropped as `config/template.pptx`.

## Graphs only {#graphs}

**File › Export graphs to PowerPoint…** writes a .pptx with **one slide per graph** and nothing else: the slide's title is the graph's title (rename a window to change it), the graph fills the slide, and its axes and grouping are a small caption. Every window that draws plots can be ticked — graphs, extraction, TDDB, EM, degradation, NVM — in the order they were opened; **All** / **None** tick or untick them all. A window with several panels (wafer maps, one per wafer; *panels by*) has them side by side on its slide.

With **Draw each graph at full size** (on by default), each docked window is maximised while its picture is taken, then put back, so every slide gets a large, sharp graph whatever the layout; floating windows keep their size. Windows in hidden tabs and minimised windows are drawn too. The file is downloaded and also kept in your reports folder.

{{command:report.export}}
{{command:report.export_graphs}}

## One graph: copy, SVG, PNG {#pictures}

**Edit › Copy graph** ([[Ctrl+Shift+C]]) puts the active window's graph on the clipboard, ready to paste in PowerPoint, Word or an e-mail. **File › Export graph as SVG…** saves it as a vector file (sharp at any size, editable in Inkscape or PowerPoint: *Convert to shape*), and **File › Export graph as PNG…** as a picture.

The picture holds every plot of the window as on screen: panels side by side with their titles, the extraction window's curve, box plot and distribution, the Weibull plot and the detector trace. A minimised window, or one in a hidden tab, is drawn too. Its resolution, width, colours (light theme by default), background and what Copy puts on the clipboard are set in [Preferences](preferences#pictures).

{{command:graph.copy}}
{{command:graph.export_svg}}
{{command:graph.export_png}}

## Graph data to Excel {#excel}

**File › Export graph data to Excel…** writes what the active window shows as an .xlsx workbook, in a form that fits the window:

- **XY graph**: a **Points** sheet, one row per point as drawn (the x and y expressions evaluated, excluded points left out, only positive values on a log axis), with the curve's lot, wafer, die, device and release and the fields that colour, style, panel or group it. A **Curves** sheet has one row per curve. When every curve has the same x values (a sweep), a **Wide** sheet also gives x and then one column per curve.
- **Box plot and distribution**: a **Values** sheet, one value per unit (per curve, or per the unit fields of *Group by*, with the unit statistic), its group and whether it is excluded. For a distribution it adds the rank, the plotting position (Bernard) and the value on the probability scale. A **Statistics** sheet gives N, mean, median, σ, min, quartiles and max per group.
- **Wafer map**: one row per die, with its coordinates and value.
- **Extraction window**: the table (value, how it was obtained, reason) and the statistics per group.
- **TDDB, EM, degradation, NVM**: the devices (time, failed or censored, status, criterion, in fit) and the result tables.

When curves or points are selected in a graph, you choose between **the selection** (the selected curves, or for an XY graph the selected points) and **everything**. An **About** sheet records the window, its axes, filter and grouping, and when it was exported. Sheets are cut at Excel's limit of 1 048 575 rows, with a warning.

{{command:graph.export_data}}
