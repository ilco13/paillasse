# JEDEC checks

Every reliability window ends with a **JEDEC compliance** list. Each line has a status and the clause it refers to:

| status | meaning |
|---|---|
| ok | the analysis follows the standard on this point |
| warning | it does not, or the data do not support it; the text says why and, when a setting was changed from its default, "not per JEDEC" |
| info | context: models chosen, confidence level, censoring |

Paillasse stores only values and clause numbers, never the standards' text. Each default is in the defaults catalogue with its status: **provisional** values are reviewed clause by clause before release (shown as "(provisional)").

The checks cover, depending on the mechanism: the **sampling plan actually achieved** (conditions × lots, devices per condition) against JEP001-2A; the detection criteria; the model form; parameter ranges (JEP122H); extrapolation distance; time span in decades; the confidence level.

The **JEDEC preset** button in each window's bar applies the JEDEC settings in one click (one undo step). The checks are exported in the report.

See the standards pages: [TDDB](standards-tddb), [EM](standards-em), [HCI](standards-hci), [BTI](standards-bti), [NVM](standards-nvm).
