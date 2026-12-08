# Extraction

An extraction window runs one **recipe** on every curve of its selection and shows the values in a table linked to the curves, with a box plot and a distribution.

Open one from **Analysis › Extract …**; change the recipe and the selection in the side bar's **Settings** tab.

## Recipes

{{recipes}}

To add a method from the literature, write it as a recipe in **Analysis › Recipe editor**: see [Recipes: new extraction methods](recipes).

A recipe can name the sub-curve it needs: Vt is taken on the linear-region curve (the lowest Vd), Ion and Ioff on the saturation curve (the highest Vd); the curves at the other drain voltages are left for graphs (for example Id–Vg coloured by `Vd`). With two releases, each release gets its own value, and a device measured in two files (before and after a bake, see [HTS / stress voiding](hts)) gets one value per file. `Cmax` is the largest |C| of a C(V) curve at its lowest frequency; `R` the slope of V against I (resistors, via chains).

## Parameters

The side bar's **Settings** tab lists the recipe's parameters; a changed value is kept with the window and shows its default.

- `SS`: the slope is the steepest straight-line fit of log|Id| against Vg over a window spanning `decades` of current (default 1) and at least `min_points` points (default 4), between the noise floor and 100 nA·W/L. The window follows the current, not the sweep step: fine steps put more points in it (less noise), coarse steps still cover a decade.
- `Vt_maxgm`: `smooth` = 0 takes gm from point-to-point differences. Set it to 5–9 on noisy curves: gm and Id then come from a quadratic fitted to that many points around each point (Savitzky–Golay, any step), so noise does not move the maximum. On the example data with 1 % noise added, raw gm gives no value for 69 devices (the maximum lands on noise at the end of the sweep), and smoothing over 7 points gives every value within 10 mV.
- `Vt_cc`, `SS`: `i_ref` is the current per square (100 nA by default), scaled by W/L.

## Value at / x at

**Analysis › Extract › Value at / x at…** reads one number per curve from its points, with the settings in the side bar's **Settings** tab:

- `meas` and `secondary`: the curves it runs on (`lin`: lowest secondary value per device, `sat`: highest, `all`: every curve).
- `mode`: `value_at` gives y at x = `target` (Id at Vg = 1.2 V); `x_at` gives x where y = `target` (Vg at Id = 1 µA). `abs` = 1 works on |y|.
- `xmode`, `ymode`: `auto` interpolates in log where the curve spans more than 2 decades (per pair of points: log only where both are positive); `lin` or `log` forces it.
- `which`: with several crossings, the `first` in sweep order, the `last`, or the one `nearest` x = `near`.
- `extrapolate`: 0 never extrapolates (out of range is missing). N ≥ 2 follows the straight line through the N end points, in the same lin/log scales, at most `limit` × the measured range away. The **how** column then says "extrapolated", how far beyond the data and from which points; the curve shows the extrapolated segment.
- `name`: the attribute the values are kept as (by default `y_at_1p2` or `x_at_1em06`), so two windows with different targets keep separate columns.

## Event / breakdown

**Analysis › Extract › Event / breakdown…** finds an event on |y| by combining criteria: any one firing makes the event, and the earliest wins (`which` = `last`: the latest).

- Criteria (add, remove and set them in **Settings**): `jump_up` and `jump_down` (a step by `ratio` held for `persistence` points), `compliance` (0.99 × `level`), `hbd_level`, `max` and `min` (a level), `slope` (|d log I / d log x| above `min_slope`) and `noise` (JESD263 sliding spread of log I, `window` points, `ratio` × the trailing baseline).
- `direction`: `up` for a rising signal (CVS, ramps, EM resistance), `down` for a falling one (CCS voltage).
- `timing`: the event point, its `onset` (the previous point), or `interp`: where the level is crossed between the two points (the middle of the interval for a jump).
- `output`: the event's `x` (time or voltage to breakdown) or |y| there.
- The curve shows the detector trace: each criterion's own event, labelled with its value, the levels, and the chosen event.

Each device gets a status in the **how** column:

- **initial failure**: already broken at the first point. TDDB leaves these out of the fit by default and reports them.
- **jump**: the current rose (breakdown).
- **drop (fuse)**: the current fell: the device opened.
- **jump, then fuse**: it broke, then fused open later (the fuse time is shown).
- **censored**: no event before the end of the record. The value is the last x, a lower bound (`censored` = `missing` leaves it out instead).

The TDDB window uses the same detector and statuses and fits censored devices as censored (right-censoring), not as failures.

{{command:analysis.extract.Interp}}
{{command:analysis.extract.Event}}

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
