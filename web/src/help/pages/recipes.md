# Recipes: new extraction methods

When a new extraction method appears in the literature, write it as a **recipe**: a short JSON file of named steps, each a small expression over the curve. No programming and no server change: the recipe appears in every extraction window's recipe list, in workflows and in scripts (`paillasse.extract("Vt_Y")`), and its values become curve attributes like the built-in ones.

{{command:analysis.recipes}}

## The editor

**Analysis › Recipe editor** lists the recipes:

- **Built-in**: the methods written in code (Vt at max gm, SS, Ion…). Opening one shows the same method **written as a recipe**, as an example (see [below](#built-in-recipes-written-as-recipes)): try it, or save a copy in your folder to change it.
- **Reference**: methods from the literature shipped as recipes, with their citation. A good starting point: open one, change the name, save it in your folder.
- **Shared**: published by an administrator for everyone.
- **Mine**: yours, private to you.

Edit the JSON, then:

- **Validate** checks every expression and name and says what is wrong, step by step.
- **Try on curves** runs the recipe on the selected curves (else the curves of the browser's search) without saving it. It shows each step's value on the first curve (a number, or an array's size and range), then the value or the reason for every curve, with the median and σ.
- **Save in my folder** saves it as `users/<you>/libraries/recipes/<name>.json`. Administrators also have **Save to shared**.
- **Extract with it** opens an extraction window with the recipe.

A recipe in your folder is private: someone who opens your workspace sees "not available to you" in an extraction window that uses it. Ask an administrator to publish it.

## The format

```json
{
 "name": "Vt_Y",
 "label": "Vt by the Y-function, Id/sqrt(gm) (Ghibaudo 1988)",
 "unit": "V",
 "reference": "G. Ghibaudo, Electronics Letters 24 (9), 543-545, 1988",
 "needs": {"meas": "Id(Vg)", "secondary": "lin"},
 "params": {"fit_from_peak": 0.1, "fit_span": 0.3},
 "steps": [
  {"name": "i",  "expr": "abs(y)"},
  {"name": "gm", "expr": "d(i, x)"},
  {"name": "k",  "expr": "argmax(gm)"},
  {"name": "Y",  "expr": "where(gm > 0, i / sqrt(gm), nan)"},
  {"name": "v0", "expr": "root(x, Y, x[k] + fit_from_peak, x[k] + fit_from_peak + fit_span)"}
 ],
 "result": "v0 - attr('Vd', 0) / 2",
 "construction": [{"type": "point", "x": "x[k]", "y": "i[k]", "label": "max gm"}]
}
```

- `name`: letters, digits and `_`, starting with a letter; not the name of a built-in recipe.
- `needs.meas`: the measurement it runs on. `needs.secondary`: `"lin"` takes, per device and file, the curve at the lowest secondary value (Vd for Id(Vg)), `"sat"` the highest; leave it out to run on every curve.
- `params`: numbers the steps can use by name; an extraction window or a script can override them.
- `steps`: run in order; each step's name can be used by the later steps.
- `result`: one number. A step that finds nothing (no crossing, an empty fit window) makes the value missing for that curve, with the step's name and reason in the table.
- `construction`: what the curve plot draws for the selected curve: `point` (x, y, label), `segment` (x, y, x2, y2) or `hline` (y).

## Expressions

The curve's points are in sweep order, with the excluded points and missing values removed; `x` is the sweep, `y` the measured values. Arithmetic (`+ - * / ** %`), comparisons (`<`, `>=`…), `&` (and), `|` (or), `~` (not), `a if c else b` for a single condition, indexing `a[k]` and slices `a[i:j]` work on whole arrays at once. A condition can select points: `x[(x > 0.2) & (x < 0.6)]`.

{{recipe-functions}}

`value_at` and `x_at` interpolate like the built-in recipes: in log between two positive points of a curve whose positive values span more than two decades, else linearly (see [Expressions and filters](language#expressions-x-y-y2)).

## Limits

An expression is at most 400 characters, a recipe at most 40 steps and 32 kB. Only the functions above can be called: no files, no network, no Python. Use [scripts](script-console) when a method needs more.

## Reference recipes

| recipe | method | against the true Vt of the example data (lin curves) |
|---|---|---|
| `Vt_Y` | Y-function, Ghibaudo 1988 | +36 mV on average, σ 9 mV |
| `Vt_d2` | maximum of d²Id/dVg², Wong et al. 1987 | +67 mV on average, σ 7 mV |

Each method defines Vt in its own way, so values differ from method to method by an offset; compare devices with one method.

## Built-in recipes written as recipes

Each built-in recipe is also written in the recipe language, to show how a method reads in it and to start your own from. The extractions use the built-in code; these copies are examples, checked against it on every example curve (the tests of Paillasse).

| built-in | as a recipe | gives |
|---|---|---|
| `Vt_cc` | `x_at(x, abs(y), i_ref * W / L)` | the same values |
| `Vt_maxgm` | gm = `d(i, x)`, its maximum refined by the parabola through the three points around it, then the tangent | the same values (without the `smooth` option) |
| `SS` | the steepest 4-point fit of log10\|Id\| (`steepest`, `slope`) below Icc | a simplified form: within 0.5 % for 95 % of the example curves (the built-in widens its window to a decade of current) |
| `Ion`, `Ioff` | `value_at(x, abs(y), Vdd)`, `value_at(x, abs(y), 0)` | the same values |
| `Cmax` | `max(abs(y))` | the same values |
| `R` | `slope(x, y, min(x), max(x))` | the same values |
| `VBD` | the first of two events: `min(event(x, y, 'jump_up', 10, 'first', 'event', nan), event(x, y, 'compliance', 1e-3, 'first', 'event', nan))` | the same values |

`event(…, nan)`: the last argument is the value when there is no event, so that `min` keeps the earliest of several criteria.
