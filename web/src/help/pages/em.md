# EM analysis

Electromigration failure-time analysis (JESD63, JESD61A.01, JESD202, JESD37A; JEP122H for parameter ranges). Open it with **Analysis › EM — failure times, Black's law**; by default it takes the `R(t)` curves.

## Failure

A line fails when its resistance rises by the **criterion** (ΔR/R0, 10 % by default) or when it **opens** (R/R0 above the open ratio, 10 by default). R0 is the pre-stress resistance when the data give it (attribute `R0`), otherwise the median of the first three points. The failure time is interpolated between samples, on a log time scale when the readouts are log-spaced; when the line jumps (void or open) between two samples, the drift trend before the jump is extrapolated to the criterion, inside that interval. Lines that never fail are **survivors**, right-censored at the end of the test. A line already failed at its first readout is a failure, never a survivor; a single high first readout that the next one does not confirm is treated as a glitch. Lines failed at t = 0 have no failure time: they are listed and left out of the fit, with a warning.

The lower plot shows ΔR/R0 of the selected line with the criterion and the detected time. Every detection can be overridden: **mark survivor**, **set time…**, **automatic**.

## Model

Lognormal with a **common σ**, and Black's law:

`ln t50 = a(lot) − n·ln(j − jcrit) + Ea/(k·T)`

- **n** and **Ea** are each fitted, or fixed (untick *fit n* / *fit Ea* and type the value). With a single current density n must be fixed; with a single temperature Ea must be fixed (the window says so).
- **jcrit** (optional, MA/cm²) is the critical current density below which no failure occurs.
- **Per-lot offsets**: one model, one offset per lot; each lot gets its t50 and lifetime with a confidence interval; the worst lot is highlighted.
- **Early failures**: failures more than 3σ below the model are flagged. Keep them (default) or exclude them from the fit; the window says how many.

The fitted n and Ea are checked against the JEP122H range of the line's material (Cu: n 1–2, Ea 0.7–1.0 eV).

## Lifetime at use

At use current density and temperature, for **N lines** and a **ppm** target: each line may fail with probability p so that N lines together reach the target, `1 − (1 − p)^N = ppm`. The lifetime is the p-quantile, with its confidence interval.

## Plots

The lognormal probability plot shows each lot and condition (j, T) with the fitted lines; click a point to see its resistance trace. Lasso and exclude like in any graph.

Standards page: [EM standards](standards-em). Demo with true values: [Examples](examples#em).

{{command:analysis.em}}
