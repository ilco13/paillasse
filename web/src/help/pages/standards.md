# Standards

Paillasse follows the JEDEC documents below. The defaults catalogue keeps only **values and clause numbers**; the standards themselves are not reproduced. Each value has a status: *accepted* or *provisional* (reviewed clause by clause before release). Changing a setting from its JEDEC value is allowed and is reported "not per JEDEC" in the checks and the report.

| mechanism | documents | page |
|---|---|---|
| Time-dependent dielectric breakdown | JESD263, JESD92, JEP001-2A, JEP122H | [TDDB](standards-tddb) |
| Electromigration | JESD61A.01, JESD63, JESD202, JESD37A, JEP122H | [EM](standards-em) |
| Hot-carrier injection | JESD28-A (NMOS), JESD60A (PMOS), JEP001-2A | [HCI](standards-hci) |
| Bias temperature instability | JESD241, JEP001-2A | [BTI](standards-bti) |
| NVM endurance and retention | JESD22-A117, JESD47 | [NVM](standards-nvm) |
| Bipolar degradation | — | deferred |

Common to all mechanisms: a **95 % confidence level**, per-lot offsets on a common acceleration (the worst lot drives the verdict), **mission profiles** (use conditions and duration) and the **JEDEC preset** button.

See also [JEDEC checks](jedec).
