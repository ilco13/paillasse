# NVM endurance and retention

Non-volatile memory analysis (JESD22-A117, JESD47). **These two standards are reviewed before this part ships**: every check is marked provisional.

Open it with **Analysis › NVM — endurance and retention**. By default it takes the `NVM` test plan: endurance curves (a cycles axis, one dataset per state) and bake curves (Vt vs bake time).

## Read mode

- **Voltage read** (Vt-type metrics): the window is a **difference**, high state − low state.
- **Current or resistance read**: the window is a **ratio on a log scale**, log10(high/low).

## Endurance

- each state vs cycles, and the window vs cycles, with its **closure per decade** (fitted on log10 cycles) and a confidence interval; the closure per state too;
- **odd vs even** cells (from the `parity` attribute): Welch tests on the final window and on the closure rate;
- a table per checkpoint: mean of each state, window mean and minimum, **fail bits** (cells whose window is below the window limit);
- **distributions** per checkpoint and an **array map** of the final window per cell (green at the fresh window, red at the limit, outlined below the limit; click a cell to select it);
- the **endurance limit**: where the fitted window reaches the limit. A limit beyond the tested cycle count is labelled **"not per JEDEC"** (extrapolated).

## Retention

The bake curves are fitted globally:

`Vt = V0(cell) − a·log10(1 + k(T)·t)`, with `k(T) = k_ref·exp(−Ea/k·(1/T − 1/T_ref))`

giving a and Ea with confidence intervals, the time to the **retention shift** criterion (a limit line you set) at each bake temperature (an Arrhenius table), and at **use temperature** against the **target** (10 years by default). Cycled and fresh cells (the `history` attribute) are fitted separately when both exist.

## Plots

Main: each state vs cycles (log x). Second: the shift vs bake time per temperature, with the model at each bake temperature and at use temperature, the criterion and the target.

Standards page: [NVM standards](standards-nvm). Demo: [Examples](examples#nvm).

{{command:analysis.nvm}}
