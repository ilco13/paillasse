# TDDB analysis

Time-dependent dielectric breakdown, per JESD263. One window covers the three stress modes; the mode is read from the data.

| menu | stress | data | result |
|---|---|---|---|
| TDDB — constant voltage (CVS) | constant voltage | I(t) | time to breakdown, voltage acceleration, lifetime at use V, T, area and ppm |
| TDDB — constant current (CCS, Qbd) | constant current | V(t) | time and charge to breakdown (Qbd = J·t) |
| TDDB — voltage ramps (VBD) | V ramp | I(V) ramp | breakdown voltage distribution |

A selection that mixes modes is refused: analyse each mode in its own window.

## Detection

Each curve is scanned with the JESD263 criteria: a current jump (×5), noise (the spread of log I over the last 5 steps above 4 times the robust spread, 1.4826 × MAD, of the 10 steps before them: the reference follows the record, so a noisy start does not hide later noise), the hard-breakdown level (1 µA), and the compliance. Under constant current the voltage falls instead. Detection is the same code on any signal, in either direction.

The lower plot is the **detector trace** of the selected device: its signal, the detected time and which criteria fired. Click a point in the Weibull plot to see it. Every detection can be overridden by hand: **mark censored**, **set time…**, or back to **automatic** (each one undo step).

Each device gets a status, counted under **Status** in the results:

- **jump**: breakdown by a current rise.
- **drop (fuse)**: the current fell. Under constant current, this is the voltage drop that marks breakdown.
- **jump then fuse**: the device broke, then fused open. The fuse is marked on the trace; the breakdown time is the jump.
- **censored**: not broken before the end of the record. The fit counts it as surviving to its last time (right-censored maximum likelihood), never as a failure.
- **initial**: already broken at the first point. This is not wear-out: these devices are counted and left out of the fit, unless **initial failures in fit** is ticked.

## Model

- Weibull distribution with a **common β** (shape) for all voltages and lots. β is given with a Wald and a likelihood-ratio interval; when they disagree (few failures) a warning says to use the LR interval.
- The common β is **checked** with a likelihood-ratio test against one β per voltage; a contradiction is a warning citing JESD263 A.9.
- **Voltage acceleration**: exponential (γ), power law (n) and 1/V (G) are fitted side by side and ranked by AIC; the window uses the one you pick (exponential by default) and shows the best and the runner-up.
- **Per-lot offsets** (on by default): one model for all lots, one offset per lot, so each lot gets its own lifetime with a confidence interval. The worst lot is highlighted. The lifetime has two intervals: **Wald** (from the curvature of the likelihood at its maximum) and **likelihood ratio** (the lifetimes the data do not reject, found by re-fitting the model with the lifetime held fixed). With few failures the Wald interval is too narrow: in a simulation with 4 failures of 12 devices, the 95 % Wald interval on a 0.1 % lifetime covered the true value 74 % of the time, the likelihood-ratio interval 90 %. When the two disagree a warning says to use the likelihood-ratio one, and the worst lot is chosen on the lower of the two lower bounds. The fit uses the exact derivatives of the likelihood; when the data cannot separate the parameters (for instance one voltage per lot) a warning says the Wald intervals are unreliable.
- **Area scaling**: Poisson, from the tested area to the use area.

## Options (window bar)

acceleration model · per-lot offsets · use V · use area (cm²) · ppm · confidence level · **JEDEC preset** (restores exponential, per-lot, 95 %).

## Results

Model and data summary, the acceleration models side by side, per-lot factors and lifetimes at use (η at V ref, t at the ppm target, CI; for CCS, Qbd63 in C/cm²), and the [JEDEC checks](jedec) with their clauses. The standards page: [TDDB standards](standards-tddb).

{{command:analysis.tddb}}
{{command:analysis.tddb_ccs}}
{{command:analysis.tddb_ramp}}
