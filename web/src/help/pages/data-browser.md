# Data browser

The **Data** tab of the side bar finds curves among everything loaded in the workspace.

## Search

Type a [filter](language#filters) in the search box: `meas=Id(Vg) L=0.1 lot=K2801`. Terms separated by spaces must all match. The summary under the box shows how many curves match, by measurement type, lot, wafer and release.

[[Ctrl+F]] puts the cursor in the search box.

## Facets

Below the search, one facet per attribute lists its values with counts. Click a value to add it to the search; click again to remove it. Facets you use come first, then those with the fewest values; once you search, facets that no longer split the result are hidden. Attributes added in [Edit database](database) appear here at once.

**Tree** switches to a lot › wafer › die › device tree, for when you know exactly what you want.

## Plot

**Plot** (or [[Enter]]) opens a graph of the matching curves with sensible defaults: the main measurement, a log scale for currents, coloured by the secondary parameter. For box plots, cumulative distributions and wafer maps, use the **Graph** menu.

{{command:graph.plot_selection}}

## Named selections

**Save selection…** keeps the search under a name (it is a saved query, not a list of curves: new data that matches is included). Named selections are listed below the buttons; use them in any Filter or Selection field by name. Remove one with ✕ (undoable).

## Drag and drop

Drag the search (or a named selection) onto a graph to add it as a new layer.
