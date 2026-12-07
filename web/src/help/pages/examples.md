# Examples and demos

The mockup's data are generated with a fixed seed, and the true values are stored in `hdf5/truth.json`. Every demo below should recover them within the confidence interval.

## Getting the data

1. **File › New workspace**, then **File › Load data…** ([[Ctrl+O]]).
2. Pick the technology `T28LP`, maskset, lots `K2801`–`K2803`, and the test plan named in each demo.

Lot factors (time scale) are 1.0, 2.23 and 0.55 for K2801, K2802 and K2803 in every mechanism.

## MOS parameters {#mos}

Test plan `PARAM_MOS`. Select the Id–Vg curves and run [Analysis › Extract parameters](extraction): Vt (constant current and max-gm), SS, Ion. Graph Vt vs L per lot with a graph of type *scatter*. Some curves are made bad on purpose (noise, open, short): see [Cleaning](cleaning).

## TDDB {#tddb}

Test plan `TDDB_CVS`. [Analysis › TDDB — constant voltage](tddb). True values: β = 2.0, γ = 7.0 /V, η = 500 s at 3.8 V, area 1e-5 cm², 125 °C. The CCS demo (J = 0.05 A/cm², η = 800 s) and the ramp demo (VBD mean 7.05 V, σ 0.15 V) use the test plans `TDDB_CCS` and `RAMP`.

## Electromigration {#em}

Test plan `EM`. [Analysis › Electromigration](em). True values: σ = 0.3, n = 2.0, Ea = 0.85 eV, t50 = 200 h at 2 MA/cm² and 300 °C. Try fixing Ea to 0.7 eV and see the "not per JEDEC" check.

## Hot carriers {#hci}

Test plan `HCI`. [Analysis › Degradation — HCI NMOS](degradation). True values: Takeda B = 55.3 V, n = 0.45, τ = 10⁴ s at 2.0 V for a 10 % Idsat drift.

## BTI {#bti}

Test plan `BTI`. [Analysis › Degradation — NBTI](degradation). True values: n = 0.17, γ = 3.0 /V, Ea = 0.12 eV, 6 % recovered per decade. Set the measurement delay to 0 and compare.

## NVM {#nvm}

Test plan `NVM`. [Analysis › NVM](nvm). True values: retention Ea = 1.1 eV, window closure 0.08 V per decade of cycles.

## Workflows {#workflows}

**Workflow › Library** holds two reference workflows: *MOS Vt, SS, Ion per geometry* and *HCI qualification (JEDEC)*. Run them on the demo data (see [Workflows](workflows)).
