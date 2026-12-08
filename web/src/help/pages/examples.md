# Examples and demos

Paillasse ships with **example HDF5 files** (in `examples/hdf5`, shown as **Examples** in [Load data](data-selector#files)). They are ordinary measurement files: Paillasse has no built-in data and reads them like yours. They were written once, from a model with a fixed seed, and the model's true values are in `examples/hdf5/truth.json`: every demo below should recover them within the confidence interval.

## The files {#files}

| folder | files | what they hold |
|---|---|---|
| `T28LP/M28A` | `K2801…K2803_PARAM_MOS_r1/r2` | per die (29 dies, 3 wafers per lot): Id–Vg at Vd = 0.1, 0.55 and 1.1 V for W/L = 1/0.5, 1/0.1, 1/0.06 µm and a matched pair; Id–Vd at three Vg; C(V) at 10 and 100 kHz; Kelvin resistor; diode |
| `T28LP/M28A` | `…_TDDB_CVS`, `…_TDDB_CCS`, `…_RAMP` | gate-oxide breakdown: I(t) at 3.6, 3.8, 4.0 V; V(t) under constant current; voltage ramps |
| `T28LP/M28A` | `…_TDDB_CVS_TA_r1_25C`, `_105C`, `_150C` | gate-oxide breakdown at 3 temperatures × 3 areas × 3 voltages, 3 lots (1215 capacitors, one file per lot and oven temperature) |
| `T28LP/M28A` | `…_EM`, `…_HCI`, `…_BTI`, `K2801_NVM` | R(t) electromigration at three (j, T) conditions; Idsat drift under hot-carrier stress; NBTI ΔVt with recovery; NVM endurance and retention bakes |
| `T28LP/M28A` | `EXT01_LABX_IDVG` | a "foreign lab" file: other dataset names (VGATE, IDRAIN in mA) |
| `T40HV/M40A` | `H4001_PARAM_MOS_r1/r2` | a second technology (5 V devices) |
| `T28LP/M28A` | `K2804_HTS_t0`, `K2804_HTS_t168h_W01/_W02/_retest` | HTS / stress voiding: the same NMOS, MOS capacitors and via chains before and after a 250 °C bake; the via chain of wafer 2 renamed `VIA_M1M2_1k` after (see [HTS / stress voiding](hts)) |

Some sets are **spread over several files**, as test benches often write them: `K2801_PARAM_MOS_r1` (one file per wafer), `K2802_TDDB_CVS` (one per stress voltage), `K2803_EM` (one per temperature), `K2801_BTI` (one per gate bias), `…_TDDB_CVS_TA` (one per oven temperature). Load the parts together; analyses then give the same result as with a single file.

Process splits are in the wafer comments: wafer 1 `split=REF`, wafer 2 `split=HVT` (Vt + 40 mV), wafer 3 `split=REF`. Vt has a radial bowl across the wafer (+4 mV × r² / 9 dies²) and Pelgrom mismatch (A_vt = 3 mV·µm). Lot factors (time scale) are 1.0, 2.23 and 0.55 for K2801, K2802 and K2803 in every mechanism.

## Getting the data

1. **File › New workspace**, then **File › Load data…** ([[Ctrl+O]]).
2. In **Files**, open **Examples** and tick the files named in each demo (the filter box helps: `TDDB_CVS`, `K2802`, `C(V)`), or choose them **By lot**.

## Box plots, wafer maps, distributions {#maps}

From `PARAM_MOS`: extract Vt, Ion or Ioff ([Analysis › Extract](extraction)), then plot the extracted attribute: a **box plot** of `Vt_cc` grouped by `split` shows HVT about 40 mV above REF; a **wafer map** of `Vt_cc` shows the radial bowl; a **distribution** (CDF) of `Ion` per `L`, or of `Vt_cc` per geometry, shows the spread growing as the device gets smaller (Pelgrom).

## Drain voltages and C(V) {#iv}

Plot `meas=Id(Vg)` with **Colour by** `Vd` to see the three drain voltages (DIBL: Vt drops as Vd rises); `meas=Id(Vd)` coloured by `Vg`; `meas=C(V)` coloured by `f` for the two frequencies.

## MOS parameters {#mos}

Test plan `PARAM_MOS`. Select the Id–Vg curves and run [Analysis › Extract parameters](extraction): Vt (constant current and max-gm), SS, Ion, Ioff. Graph Vt vs L per lot with a graph of type *scatter*. Some curves are made bad on purpose (noise, open, short): see [Cleaning](cleaning).

## TDDB {#tddb}

Test plan `TDDB_CVS`. [Analysis › TDDB — constant voltage](tddb). True values: β = 2.0, γ = 7.0 /V, η = 500 s at 3.8 V, area 1e-5 cm², 125 °C. The CCS demo (J = 0.05 A/cm², η = 800 s) and the ramp demo (VBD mean 7.05 V, σ 0.15 V) use the test plans `TDDB_CCS` and `RAMP`.

Test plan `TDDB_CVS_TA` (wafer 2 of K2801, K2802, K2803): every combination of 25, 105 and 150 °C, 1e-5, 1e-4 and 1e-3 cm² and 3.6, 3.8 and 4.0 V, 15 capacitors each. Select `test_plan=TDDB_CVS_TA` and open [Analysis › TDDB — constant voltage](tddb): Ea and the area scaling are fitted with β, γ and the lot offsets. True values: β = 2.0, γ = 7.0 /V, **Ea = 0.6 eV**, η = 500 s at 3.8 V, 105 °C and 1e-4 cm² (Poisson area scaling), lot factors 1, 2.23 and 0.55. About 1 % of the capacitors are broken before the first point (initial), 3 % blow open after breaking down (jump then fuse), and the slow ones at 25 °C are censored at 2e5 s.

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
