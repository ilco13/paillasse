# Data selector

**File › Load data…** ([[Ctrl+O]]) chooses what to load. Paillasse has no built-in data: it reads **HDF5 files**. There are two ways to choose them, in two tabs.

## Files {#files}

The **Files** tab lists every HDF5 file Paillasse can read, by folder:

| source | what it holds |
|---|---|
| Examples | the example files that ship with Paillasse (read-only): MOS parameters, C(V), TDDB, EM, HCI, BTI, NVM, ramps — see [Examples](examples) |
| Data folder | your files: put them in `paillasse-data/hdf5` (any sub-folders), or use **Upload HDF5 files…** |

Tick one file or several, from any folders; a folder's box ticks all of its files. Each row shows the lot, test plan, release, wafers, the measurements it holds and how many. The filter box finds files by name, lot, test plan, measurement or wafer comment (`HVT`, `C(V)`, `K2802`).

Test benches often write one set (a lot, a test plan, a release) as several files: one per wafer, stress voltage, temperature or gate bias. Such a file is marked **part … · 1 of N files**; click the mark to tick every file of the set. The summary warns when only part of a set is ticked. Several files load as one load and one undo step.

**Upload HDF5 files…** copies files from this computer into the data folder (`hdf5/uploads/<you>/`), up to the portal's size limit. Each file is checked first: a file that is not HDF5, or that holds no wafer group with measurements, is refused with the reason. **Rescan** reads the folders again after you add or change files there. A file that cannot be read is listed greyed out, with the reason.

## By lot {#by-lot}

The **By lot** tab chooses top-down in four columns. Each column filters the next, and counts are shown before anything loads.

| column | what you pick |
|---|---|
| Technology | e.g. T28LP |
| Maskset | e.g. M28A |
| Wafers | grouped by lot; ticking a lot ticks all its wafers |
| Test plans | e.g. PARAM_MOS, TDDB_CVS, EM, HCI, BTI, NVM, RAMP; with their releases |

Every file of a chosen set is read, however the set is split into files.

## Releases

A test plan can have several releases. By default Paillasse loads the **latest release per wafer**; you can tick one or several releases instead. The release is kept as an attribute on every curve (`release=r2`), and parameters are never mapped between releases.

## Existing analyses

When other workspaces already analyse the same lots, the selector says so, so you can open them instead of starting again (see [Find analyses](workspaces#find-analyses)).

## What loading does

Loading reads the HDF5 files in place on the server. Each measurement group becomes one or more curves (one per value of its [secondary parameter](glossary), for example one Id–Vg curve per drain voltage), with every attribute of the file, the wafer (including attributes parsed from the wafer comment, such as `split=HVT`) and the die, and the file it came from (`source_file`). The workspace keeps each file's path and hash, and says when a file has changed or gone since it was loaded. Loading is one undo step.

## The file layout

```
<anything>.h5
  root attributes: technology, maskset, lot, test_plan, release (optional: part)
  /W01                 attributes: wafer, comment ("split=HVT dose=2e13")
    /X+1Y-2            attributes: die_x, die_y
      /<device>        attributes: meas ("Id(Vg)"), device, type, W, L, T, …
        datasets       Vg, Vd, Id, Ig … each with a "unit" attribute
```

How each measurement type is read (its X and Y datasets, and how a secondary sweep such as Vd is split) is set in `config/hdf5_mapping.json`; other dataset names (`VGATE`, `IDRAIN` in mA) are mapped in `config/aliases.json`. Missing root attributes are taken from the file name.

{{command:data.selector}}
