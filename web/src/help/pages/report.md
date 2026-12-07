# PowerPoint report

**File › Export PowerPoint report…** ([[Ctrl+P]]) writes a .pptx from the workspace.

In the dialog, give a title and a conclusion, and tick the windows to include. The report contains:

- a title slide with the context: technology, maskset, lots, wafers, test plans, releases;
- one slide per graph (with its axes and grouping as caption) and per analysis plot;
- tables: extraction statistics per lot and group (N, mean, median, σ, min, max, failed), TDDB, EM, degradation and NVM models and per-lot lifetimes;
- the JEDEC checks of the analyses, with their clauses;
- the cleaning summary: curves excluded per rule, manual exclusions, deletions;
- the workflow runs recorded in the workspace, with their provenance.

{{command:report.export}}
