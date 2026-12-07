# Hot-carrier standards

The [degradation analysis](degradation) with the HCI profiles follows JESD28-A (NMOS) and JESD60A (PMOS).

- At least three stress voltages, three devices each (JEP001-2A); at least three decades of stress time.
- Lifetime: time for the monitored parameter (Idsat, Gm, Vt…) to drift by the criterion (10 % by default).
- Acceleration: Takeda (1/Vd) by default; power law and exponential available.
- Extrapolation more than two decades beyond the longest stress is flagged.

## Profiles

{{profiles}}

## Defaults

{{jedec:degradation}}
