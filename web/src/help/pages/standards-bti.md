# BTI standards

NBTI (PMOS, negative gate bias) and PBTI (NMOS, positive gate bias) follow JESD241.

- Monitored quantity: the threshold voltage shift ΔVt, absolute (mV).
- Acceleration: exponential in |Vg| (γ), Arrhenius in temperature (Ea).
- **Recovery**: BTI relaxes as soon as stress stops. Paillasse fits the recovered fraction per decade from the recovery phase and corrects the measured drift for the **measurement delay** (default on). Without correction the lifetime is optimistic.
- Verdicts: time to criterion and ΔVt after the mission.

## Profiles

{{profiles}}

## Defaults

{{jedec:degradation}}
