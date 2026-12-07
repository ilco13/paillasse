# Cleaning

Cleaning rules flag suspicious curves. Flags are only proposals: nothing is excluded until you confirm, and each rule you apply is one undo step.

**Analysis › Check cleaning flags…** lists, per rule, the curves it flagged, with the value that triggered it. Tick the rules to apply and confirm. Excluded curves keep the rule name as their reason (`rule: noise`), so the report and workflows can tell rule-based cleaning from your manual decisions.

| rule | flags a curve when |
|---|---|
| open | the current never exceeds 10 pA (open contact) |
| short | the current at the first point is already above 1 µA |
| compliance | the curve reaches the instrument's compliance |
| noise | the point-to-point scatter is above 0.02 decade rms |
| non-monotonic | the sweep axis goes back and forth |
| outlier | the curve is more than 5 σ from its group |

Stress measurements (I(t), V(t), I(V) ramps, R(t)) are not checked for compliance: reaching it is the expected result there.

Flags are recomputed when a workspace is opened. The data browser has a `cleaning` facet (`cleaning=ok`, `cleaning=noise`…).

{{command:analysis.clean}}
