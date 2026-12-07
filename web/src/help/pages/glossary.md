# Glossary

| term | meaning |
|---|---|
| attribute | A named value attached to a curve: lot, wafer, die, W, L, Vd, split, cycles… From the source file, from [Edit database](database), or from extraction. |
| curve | One measured array (one sub-sweep): for example Id(Vg) of one device at one Vd. |
| secondary parameter | The parameter that splits one measured array into several curves, e.g. Vd for Id(Vg) at 0.1 V then 1.1 V. It becomes an ordinary attribute. |
| facet | One attribute in the data browser, with its values and counts. |
| named selection | A saved search (a filter), reusable in graphs, analyses and workflows. |
| exclusion | A curve or points left out of statistics, extractions and fits, but still visible (grey). Keeps who, when, why and the selection mode. |
| deletion | A curve removed from the analysis and from every graph; the source file is never changed and the deletion can be undone. |
| cleaning rule | An automatic check (open, short, compliance, noise, non-monotonic, outlier) that flags curves; flags are only proposals. |
| recipe | An extraction method (e.g. Vt at max gm) applied per curve. |
| workspace | Your analysis: loaded data, windows, decisions, manual values, undo history. Saved continuously. |
| lease | The lock that lets one browser tab write a workspace at a time; others open it read-only. |
| per-lot offsets | One model shared by all lots (same shape, same acceleration) with an offset per lot, so each lot gets its own lifetime. |
| censored | A device that did not fail before the end of the test: it counts as "survived at least until then". |
| master curve | Degradation fitting where all devices share the kinetics and are shifted in time by the stress; devices that never reach the criterion still contribute. |
| JEDEC preset | One click that restores the JEDEC settings of an analysis. |
| workflow | An analysis recorded once and rerun by anyone on their own data. |
