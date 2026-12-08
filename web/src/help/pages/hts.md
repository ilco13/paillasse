# HTS / stress voiding

High-temperature storage (HTS) and stress-voiding tests measure the **same devices** before and after a bake (for example 168 h at 250 °C) and look at how much each parameter moved. The reference workflow **HTS / Stress Voiding (before and after bake)** does the comparison device by device.

## Running it

1. **Workflow › Run a workflow…**, then **Run…** on *HTS / Stress Voiding*.
2. The [configuration window](workflows#configuration) lists the parameters, one row each:

| column | what |
|---|---|
| Use | the row is compared (untick to skip it) |
| Parameter | an extraction recipe: `Vt_cc`, `Vt_maxgm`, `SS`, `Ion`, `Ioff`, `Cmax` (capacitance), `R` (resistance, via chains) |
| Before (t0) | the HDF5 file(s) measured before the bake |
| After (stress) | the HDF5 file(s) measured after |
| Difference | `% variation`: 100 × (after − before) / \|before\|; `decades`: log10(\|after\| / \|before\|) |
| Criterion (±) | a device fails when \|change\| is above it: typically 10 % for Vt, C and R, 2 decades for a leakage |

   The defaults are Vt_cc 10 %, Ioff 2 decades, Cmax 10 % and R 10 % on the example files. Pick the files of every row at once with the **Every row** lists above the rows. **Box plots: one box per** device (or wafer, die, type), and **Plots of the changes**: box plot and distribution, or one of them.
3. **Next: check and run ›**, **Validate**, **Run**. The chosen files are loaded if they are not already.

## How devices are matched

A device is its lot, wafer, die and device name (its key in [Edit database](database)): the same in the before and the after files, whatever the files are called. Each side can be **several files** — a measurement written as one file per wafer, or a **retest** file with a few devices measured again: when a device is in several files of one side, its **latest** measurement (the `date` attribute, then the order of the list) is used. The recipe takes one curve per device and file (for Vt the lowest-Vd curve, for Ioff the highest), as in an [extraction window](extraction).

A device that cannot be compared — not measured on one side, an extraction that failed (an open device), a zero value — is **missing**: never counted as passing, and listed with the reason.

## What it gives

- **Edit database**, device level, per parameter `P`: `HTS_P` (the change, in % or decades), `HTS_P_before`, `HTS_P_after`, `HTS_P_status` (pass, fail or missing), and `HTS_status` per device (fail if any of its parameters fails). Graphs, filters and the report can use them (`HTS_status=fail`).
- One **box plot** and one **distribution** of the changes per parameter, with the ±criterion drawn; each plots the after curve of each device, tagged `HTS_P`, so each device counts once. Exclude an outlier (an open via chain gives a huge change) to zoom on the others.
- Two tables in the run's review and report: a summary per parameter (devices, pass, fail, missing, median and largest change, devices measured again) and the devices out of criterion or not compared.

Everything is undoable, and **Rerun exactly** (Workflow › Runs and reports…) runs it again with the same configuration.

## Example files

`T28LP/M28A/K2804_HTS_t0.h5` (before), `K2804_HTS_t168h_W01.h5` and `_W02.h5` (after, one file per wafer) and `K2804_HTS_t168h_retest.h5` (one device whose t168h Id–Vg was measured open, measured again): NMOS Id–Vg at Vd = 0.1 and 1.1 V, MOS capacitor C(V), via chain M1–M2 (1000 vias), 29 dies on 2 wafers. Two devices fail on Vt, two on Ioff, one on Cmax and four via chains on R (one of them open). See [Examples](examples#files).
