# Selecting, excluding and deleting

Selecting points or curves with the mouse, then excluding them in one step, works the same in every graph, table and analysis window. The selection is shared: what you select in one window is selected in all of them, and in the inspector.

## What is selected

**Curve mode** (default): the lasso selects every curve with a point inside it. **Point mode**: only the points inside it (noisy points on one curve, outliers in a box plot, dies on a wafer map). Toggle with [[M]]; the status bar shows the mode.

## Gestures

| gesture | effect |
|---|---|
| drag (lasso) | select what is inside |
| box select tool | select inside a rectangle |
| click | select one item |
| Shift + gesture | add to the selection |
| Ctrl + click / gesture | toggle |
| Alt + gesture | remove from the selection |
| [[Ctrl+A]] / [[Ctrl+I]] / [[Esc]] | select all / invert / clear |

## Actions: the right-click menu

Right-click on the graph, table or analysis window that shows the data:

| action | shortcut | what it does |
|---|---|---|
| Exclude | [[Del]] | left out of extractions, fits, statistics and aggregates, which update at once; still visible (greyed) |
| Exclude with reason… | | the same, with a reason kept in the workspace and the report |
| Restore | [[Ctrl+R]] | brings excluded items back |
| Delete… | [[Shift+Del]] | after a confirmation naming the count, removes the items from the analysis and every graph (the source file is never changed; undo brings them back) |
| Keep only the selection | | excludes everything else in the window |
| Hide | | hides the curves from graphs without excluding them from analyses |
| Tag… | | adds a tag (usable in filters: `tag=suspect`) |
| Copy the values | [[Ctrl+C]] | copies the selected values as a table |
| Open in a new graph | | saves the selection and plots it |

Each action is one undo step, whatever its size. Every exclusion and deletion keeps who, when, the reason and the selection mode; the report counts them, and workflows record them as manual decisions, separate from rule-based [cleaning](cleaning).

## Commands

{{command:selection.exclude}}
{{command:selection.exclude_reason}}
{{command:selection.restore}}
{{command:selection.delete}}
{{command:selection.keep_only}}
{{command:selection.all}}
{{command:selection.invert}}
{{command:selection.clear}}
{{command:selection.toggle_mode}}
{{command:selection.copy}}
{{command:graph.new_from_selection}}
