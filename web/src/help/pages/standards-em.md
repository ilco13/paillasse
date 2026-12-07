# Electromigration standards

The [EM analysis](em) follows JESD61A.01 (test procedure, sample sizes, maximum test temperature), JESD63 and JESD202 (resistance criterion and opens), JESD37A (lognormal life data with censoring) and JEP122H (Black's law and parameter ranges).

- Failure: relative resistance increase ≥ the criterion, or an open (R/R0 ≥ open ratio).
- Distribution: lognormal with a **common σ** across conditions; survivors right-censored.
- Model: Black's law `t50 = A·j^(−n)·exp(Ea/kT)`, n and Ea fitted or fixed.
- Lifetime: for N lines at a ppm target, each line must reach `1 − (1 − ppm)^(1/N)`.
- Jcrit (Blech): optional; currents below it are reported "immortal" and excluded.

## Defaults

{{jedec:em}}
