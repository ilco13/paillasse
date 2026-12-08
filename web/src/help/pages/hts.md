# HTS / stress voiding

High-temperature storage (HTS) and stress-voiding tests measure the **same devices** before and after a bake (for example 168 h at 250 °C) and look at how much each parameter moved. The reference workflow **HTS / Stress Voiding (before and after bake)** does the comparison device by device.

## Running it

1. **Workflow › Run a workflow…**, then **Run…** on *HTS / Stress Voiding*.
2. The [configuration window](workflows#configuration) guides the comparison in three parts:

   **1. Files** — **Before (t0)** and **After (stress)**: the HDF5 file(s) of each side, picked from the data folders (filter by lot, test plan or name). A side can be several files: a measurement written as one file per wafer, or a **retest** file. The files are not loaded yet: their devices are read from the attributes.

   **2. Wafers and devices** — how many devices are common to both sides, and two tables:

   | table | one row per | columns |
   |---|---|---|
   | Wafers | wafer (scribe), `lot/W<n>` | Use, devices before, after, common |
   | Devices | device name (structure) and its measurement | Use, devices before, after, common |

   Untick **Use** to leave a wafer or a device out of the comparison. A wafer or a device name with devices on **one side only** has its own row, shaded (hover it for where they are): *before only*, or *after only* with an **association** list — the name it has on the other side, when it was renamed by mistake (a scribe read wrong, a structure written under another name). Paillasse **suggests** an association when the devices alone under one name sit where the devices alone under the other are (same wafer and die, the same measurement), the most alike names first: **Associate the suggestions**, or choose in the list. An association is shown on the row of the before name (*after: …*, ✕ removes it). Devices still on one side only are compared as **missing**.

   **3. Parameters** — what the common devices give, one row each, with **Use**, the measurement, the number of devices, the **Difference** and the **Criterion (±)**:
   - the extractions of their measurements: `Vt_cc`, `Vt_maxgm`, `SS`, `Ion`, `Ioff` (Id–Vg), `Cmax` (C–V), `R` (via chains), and your own [recipes](recipes);
   - **a point of a curve**: **Add a point of a curve** with the measurement, then `Id[i]` (point i of the curve in the order of x: 0 the first, -1 the last), `Id at Vg =` (the value at a given x, interpolated) or `Vg at Id =` (the x where the curve crosses a value), and the sub-curve (the lowest or highest Vd, the frequency of a C–V). It is named after what it takes: `Id_0_hi` is Id[0] of the highest-Vd curve.

   | Difference | |
   |---|---|
   | `% variation` | 100 × (after − before) / \|before\| |
   | `decades` | log10(\|after\| / \|before\|), for a leakage current |

   A device fails when \|change\| is above the criterion: typically 10 % for Vt, C and R, 2 decades for a leakage. The defaults are Vt_cc 10 %, Ioff 2 decades, Cmax 10 % and R 10 % on the example files. **Box plots: one box per** device (or wafer, die, type), and **Plots of the changes**: box plot and distribution, or one of them.
3. **Next: check and run ›**, **Validate**, **Run**. The chosen files are loaded if they are not already.

## How devices are matched

A device is its lot, wafer, die and device name (its key in [Edit database](database)): the same in the before and the after files, whatever the files are called, once the associations are applied (an after name is replaced by the before name it is associated with; the results are kept under the before names). When a device is in several files of one side, its **latest** measurement (the `date` attribute, then the order of the list) is used. A recipe takes one curve per device and file (for Vt the lowest-Vd curve, for Ioff the highest), as in an [extraction window](extraction).

A device that cannot be compared — not measured on one side, an extraction that failed (an open device), a zero value — is **missing**: never counted as passing, and listed with the reason.

## What it gives

- **Edit database**, device level, per parameter `P`: `HTS_P` (the change, in % or decades), `HTS_P_before`, `HTS_P_after`, `HTS_P_status` (pass, fail or missing), and `HTS_status` per device (fail if any of its parameters fails). Graphs, filters and the report can use them (`HTS_status=fail`).
- One **box plot** and one **distribution** of the changes per parameter, with the ±criterion drawn; each plots the after curve of each device, tagged `HTS_P`, so each device counts once. Exclude an outlier (an open via chain gives a huge change) to zoom on the others.
- Tables in the run's review and report: a summary per parameter (devices, pass, fail, missing, median and largest change, devices measured again), the devices out of criterion or not compared, and the associations used (with how many curves each matched).

Everything is undoable, and **Rerun exactly** (Workflow › Runs and reports…) runs it again with the same configuration.

## Example files

`T28LP/M28A/K2804_HTS_t0.h5` (before), `K2804_HTS_t168h_W01.h5` and `_W02.h5` (after, one file per wafer) and `K2804_HTS_t168h_retest.h5` (one device whose t168h Id–Vg was measured open, measured again): NMOS Id–Vg at Vd = 0.1 and 1.1 V, MOS capacitor C(V), via chain M1–M2 (1000 vias), 29 dies on 2 wafers. In the after file of wafer 2 the via chain is written `VIA_M1M2_1k` (a rename): associate it with `VIA_M1M2_1000`, as suggested. Two devices fail on Vt, two on Ioff, one on Cmax and four via chains on R (one of them open). See [Examples](examples#files).
