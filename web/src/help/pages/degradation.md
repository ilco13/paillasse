# Degradation analysis (HCI, BTI and any drift)

One analysis for every parameter that drifts under stress: hot-carrier injection (HCI, JESD28-A, JESD60A), bias temperature instability (NBTI, PBTI, JESD241), and custom drifts. It is configured by a **profile**, which is data, not code.

Open it from **Analysis › Degradation — …** (one entry per profile); change the profile in the window bar.

## Profiles

{{profiles}}

A profile sets the monitored parameter (relative drift in %, or absolute, or a quantity that is already a shift such as ΔVt), the stress attribute (Vd_stress, Vg_stress…), the acceleration model, the criterion and the use conditions. Administrators can edit `degradation_profiles.json` in the data root's config folder to add profiles.

## Kinetics

The drift of each device follows one of four forms, picked by AIC or fixed:

| kinetics | D(t) |
|---|---|
| power law | Dc·(t/s)^n |
| saturating power | Dsat·x^n/(1 + x^n), x = t/s |
| stretched exponential | Dsat·(1 − exp(−(t/s)^β)) |
| log | A·ln(1 + t/s) |

A saturation far above the data cannot be told apart from a power law; such fits are marked "same as power law" and the simpler model is kept.

## Acceleration and the master curve

The stress acts on the time scale s: `ln s = a(lot) + g(V) + (Ea/k)(1/T − 1/T_ref)`, with g = B/V (Takeda), −p·ln|V| (power law) or −γ·|V| (exponential). For a power law with exponential acceleration, the window also gives γ on the drift itself (D ∝ exp(γ|V|)·tⁿ).

**Global master curve** (default): all devices are fitted together, each with its own small time shift (device-to-device scatter, a random effect), so devices that never reach the criterion still contribute. **Classic per device**: one power law per device, its time to criterion (extrapolated if needed), then ln TTF regressed on the stress; shown for comparison either way.

Weights come from the measurement noise, estimated from the data, so drift values near the noise floor do not bias the kinetics.

## Recovery (BTI)

Stress and recovery phases come as two curves per device (`phase` 0 and 1); Paillasse pairs them. The recovered fraction per decade of recovery time is fitted (`D/D_end = 1 − r·log10(1 + t_r/1 ms)`). **Measurement-delay correction** is the default: give the delay between the end of stress and the measurement (meas. delay, s) and the drift is corrected by `1/(1 − r·log10(1 + delay/1 ms))`.

## Verdict

Two verdicts at use voltage and temperature, per lot: the **time to criterion** with its confidence interval, and the **drift after the mission time** (10 years by default). Extrapolation beyond the longest stress is reported in decades; more than two decades is flagged "not per JEDEC". AC duty factors are a special case of mission profiles (planned).

## Plots

- Main plot: the drift of every device vs stress time (log–log), coloured by stress, with the fitted master curves (dashed) and the criterion. Lasso points to select devices.
- Second plot: time to criterion vs stress — one point per device (hollow when extrapolated) and the master-curve line per lot, with the use voltage marked.

Standards pages: [HCI](standards-hci), [BTI](standards-bti). Demos: [Examples](examples#hci).

{{command:analysis.degradation.HCI_NMOS}}
{{command:analysis.degradation.HCI_PMOS}}
{{command:analysis.degradation.NBTI}}
{{command:analysis.degradation.PBTI}}
{{command:analysis.degradation.custom}}
