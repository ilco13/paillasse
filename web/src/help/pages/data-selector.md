# Data selector

**File › Load data…** ([[Ctrl+O]]) chooses what to load, top-down in four columns. Each column filters the next, and counts are shown before anything loads.

| column | what you pick |
|---|---|
| Technology | e.g. T28LP |
| Maskset | e.g. M28A |
| Wafers | grouped by lot; ticking a lot ticks all its wafers |
| Test plans | e.g. PARAM_MOS, TDDB_CVS, EM, HCI, BTI, NVM, RAMP; with their releases |

## Releases

A test plan can have several releases. By default Paillasse loads the **latest release per wafer**; you can tick one or several releases instead. The release is kept as an attribute on every curve (`release=r2`), and parameters are never mapped between releases.

## Existing analyses

When other workspaces already analyse the same lots, the selector says so, so you can open them instead of starting again (see [Find analyses](workspaces#find-analyses)).

## What loading does

Loading reads the HDF5 files in place on the server. Each measurement group becomes one or more curves (one per value of its [secondary parameter](glossary)), with every attribute of the file, the wafer (including attributes parsed from the wafer comment, such as `split=HVT`) and the die. The workspace keeps each file's path and hash. Loading is one undo step.

{{command:data.selector}}
