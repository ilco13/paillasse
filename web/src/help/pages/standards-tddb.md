# TDDB standards

The [TDDB analysis](tddb) follows JESD263 (detection, Weibull with a common slope, area scaling) and JEP001-2A (sampling plan). Acceleration models are those of JEP122H.

## Stress modes

- **CVS**, constant voltage: time to breakdown, extrapolated to use voltage with the acceleration model.
- **CCS**, constant current: time and **charge to breakdown** Qbd = J·t (C/cm²).
- **Ramp** (voltage ramp): breakdown voltage VBD per device, Weibull of VBD; no voltage extrapolation.

Modes are never mixed in one fit.

## Defaults

{{jedec:tddb}}
