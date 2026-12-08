# Graph windows

A graph shows curves or values from the workspace. Four types share one window: **XY**, **box plot**, **cumulative distribution** and **wafer map**. Open one with the side bar's **Plot** button (XY) or the **Graph** menu (the other types); change the type of the active graph in **Settings › Type**.

{{command:graph.new.box}}
{{command:graph.new.cdf}}
{{command:graph.new.wafer}}

## Settings

Click a graph, then the side bar's **Settings** tab. Each setting is one text field (see [the language](language)) with a helper button:

| field | XY | box / CDF / wafer |
|---|---|---|
| X | expression on the x axis | — |
| Y (Value) | expression on the y axis | the value per unit (e.g. `Vt_maxgm` or `Id[max]`) |
| Y2 | expression on a second y axis | — |
| Filter | which curves (on top of the layers) | same |
| Secondary | keep some values of the secondary parameter (e.g. `Vd=0.1`) | same |
| Group by | units and groups, with a statistic | groups (one box or one line per group) |
| Colour by, Line style, Marker by, Panels by | style fields: any attribute or expression | Colour by |

Scales: log x / log y / log y2; the probability scale of a CDF (normal, Weibull, linear); the unit statistic (median, mean, first) for box, CDF and wafer map. **Excluded** shows excluded curves greyed or hides them. **Legend** sets its corner.

**Limit lines and annotations**: horizontal or vertical lines with a label (e.g. a criterion).

## Layers

A graph can show several selections at once, each a layer (the **Layers** tab): reorder, duplicate, hide or remove them; drag a search from the data browser onto the graph to add one.

## Working on the graph

- Mouse wheel zooms; the tool bar on the right of the graph has pan, box zoom, lasso, box select, hover, reset and save.
- Points closer than a pixel to the previous point of their curve (in X, Y and Y2) are not drawn, because
  they would land on the same pixel. The header then says "· N of M points drawn". Zoom in or pan and the
  graph is thinned again for the new view, so more points appear. Only the drawing is thinned: selections,
  extractions, statistics, copied and exported pictures use every point, and a point picked with the lasso
  brings along the points hidden behind it.
- Lasso is the default drag gesture: see [Selecting and excluding](selection).
- Right-click opens the selection menu (exclude, restore, delete, keep only, hide, tag, copy, open in a new graph…).
- Click a legend entry to hide or show that group.

## Box plots, distributions and wafer maps

Each point is one unit (by default one device): its value is the statistic of the Y expression over the unit's curves. Points can be lassoed and excluded like curves: in a box plot of Vt, lasso the outliers and press [[Del]].

A wafer map uses the die coordinates and the maskset's geometry (wafer size, die size, notch) when known; otherwise it falls back to the die coordinates in the data and says so.
