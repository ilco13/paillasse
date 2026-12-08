# Extraction

An extraction window runs one **recipe** on every curve of its selection and shows the values in a table linked to the curves, with a box plot and a distribution.

Open one from **Analysis › Extract …**; change the recipe and the selection in the side bar's **Settings** tab.

## Recipes

{{recipes}}

To add a method from the literature, write it as a recipe in **Analysis › Recipe editor**: see [Recipes: new extraction methods](recipes).

A recipe can name the sub-curve it needs: Vt is taken on the linear-region curve (the lowest Vd), Ion and Ioff on the saturation curve (the highest Vd); the curves at the other drain voltages are left for graphs (for example Id–Vg coloured by `Vd`). With two releases, each release gets its own value, and a device measured in two files (before and after a bake, see [HTS / stress voiding](hts)) gets one value per file. `Cmax` is the largest |C| of a C(V) curve at its lowest frequency; `R` the slope of V against I (resistors, via chains).

## The window

- **Table**: one row per curve (lot, wafer, die, device, release, value, and the reason when the recipe fails, e.g. "no gm maximum"). Click a row: the curve is selected in every window and the inspector. Excluded curves are struck through and left out of the statistics.
- **Construction**: for the selected curve, the plot shows how the value was obtained (the tangent at max gm, the constant-current level…).
- **Box plot** (grouped by the window's Group by, by default `wafer`) and **distribution**: click a point to select its curve; lasso outliers and press [[Del]].

## Using the values

Extracted values become attributes of the curves: use `Vt_maxgm` in any graph (Y of a box plot, Colour by, Filter `Vt_maxgm>0.35`), in the inspector and in reports. The report exports statistics per lot and group (N, mean, median, σ, min, max, failed), not every row.

{{command:analysis.extract.Vt_maxgm}}
{{command:analysis.extract.Vt_cc}}
{{command:analysis.extract.SS}}
{{command:analysis.extract.Ion}}
{{command:analysis.extract.Ioff}}
{{command:analysis.extract.Cmax}}
{{command:analysis.extract.R}}
{{command:analysis.extract.VBD}}
