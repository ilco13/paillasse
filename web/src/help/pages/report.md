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
