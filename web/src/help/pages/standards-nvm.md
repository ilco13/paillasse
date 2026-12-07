# NVM standards

The [NVM analysis](nvm) refers to JESD22-A117 (endurance cycling and data retention) and JESD47 (qualification). **Both are reviewed before this part ships**; all checks are provisional.

- Endurance: window and states vs cycles at checkpoints; the limit is not extrapolated beyond the tested cycles in a JEDEC verdict ("not per JEDEC" otherwise).
- Retention: bakes at three or more temperatures, Arrhenius extrapolation to use temperature against a target (10 years by default), cycled and fresh cells.

## Defaults

{{jedec:nvm}}
