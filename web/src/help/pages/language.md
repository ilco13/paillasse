# Expressions and filters

One small language is used by every text field: X, Y, Y2, Filter, Secondary, Group by, Colour by and the other style fields, the data browser search and the selection fields of analyses. It is parsed by Paillasse — never run as code — and errors are underlined in the field.

The text in a field is the source of truth: it is what is plotted, saved in the workspace and recorded in workflows. The helper button next to each field writes the text for you; you can mix typing and clicking.

## Expressions (X, Y, Y2)

| you write | meaning |
|---|---|
| `Id` | a measured array |
| `abs(Id)`, `log10(Id)` | functions applied point by point |
| `Id/W` | arithmetic with attributes; units follow (A/µm) |
| `d(Id)/d(Vg)` | derivative (this is the saved transformation `gm`) |
| `Id[first]`, `Id[last]`, `Id[max]` | one value of the curve |
| `Id[@Vg=1.2]` | the value at Vg = 1.2 (interpolated) |
| `Vg[argmax(gm)]` | Vg where gm is largest |
| `100*(Id-Id[first])/Id[first]` | drift in % (saved as `Drift %`) |
| `Vt_maxgm` | an extracted value (one per curve) |

Functions:

{{functions}}

Saved transformations (like `gm`) are listed in the helper and can be used by name.

## Filters

| you write | meaning |
|---|---|
| `lot=K2801` | attribute equals |
| `wafer=1-3` | range |
| `Vd in (0.1, 1.1)` | list |
| `L<0.1`, `W>=1`, `split!=REF` | comparisons |
| `Id(Vg)` | a free word: matches measurement names, devices and other text |
| `lot=K2801 or lot=K2802`, `not cleaning=ok`, `( … )` | combinations |
| `meas="I(V) ramp"` | quotes for values with spaces |

Terms separated by spaces are combined with AND.

## Group by

`(device, Vd), lot show median, p10-p90` reads: one curve per device and Vd (the unit), grouped by lot, showing the median and the 10–90 % band per group. The Group by helper has two pickers (unit and groups) and the statistic list.
