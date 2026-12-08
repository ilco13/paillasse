# Script console

**Workflow › Script console** ([[Ctrl+Shift+E]]) runs Python on the server, on the workspace's visible curves. Type the script, then **Run** ([[Ctrl+Enter]]). The output, tables, result and changes appear below. **Examples…** inserts ready-made scripts. **Save as workflow…** opens the editor with the script as a workflow step.


## The code editor {#editor}

Scripts are written in a code editor, in the console and in the [workflow editor](workflows#editor) (each script step, and the whole file as JSON):

- Python colours (keywords, strings, numbers, comments), line numbers, folding, matching brackets, automatic indentation (4 spaces; [[Tab]] indents, [[Shift+Tab]] unindents);
- completion as you type: `paillasse.` lists the API with each call's arguments and help, `c.` a curve's `id`, `arrays()` and `get()`, `import ` the modules a script may use; [[Ctrl+Space]] asks for it;
- what the sandbox would refuse (an import that is not allowed, a private attribute, `open`, `eval`…) is **underlined on its line** a moment after you stop typing, with the reason — nothing is run to check;
- [[Ctrl+F]] searches and replaces, [[Ctrl+Z]] / [[Ctrl+Y]] undo and redo the typing (not the workspace), [[Ctrl+Enter]] runs the console's script;
- in the JSON of a workflow file, syntax errors are underlined, and the steps on the left follow your edits once the file parses.

## The sandbox

Scripts run in a separate process with limits: CPU time and wall-clock time (60 s by default), 2 GB of memory, no file writes, an empty folder and no environment. Imports are limited to `math`, `statistics`, `numpy` (also as `np`), `json`, `re`, `itertools`, `collections`, `functools` and `random`. Private attributes (`._…`), `open`, `eval`, `exec`, `getattr`, `globals` and numpy's file readers are refused before the script runs, with the line number. A script reaches the data only through `paillasse`.

## The paillasse API

| call | gives |
|---|---|
| `paillasse.curves(**match)` | the visible curves (each a dict of attributes with `.id` and `.arrays()`), optionally those whose attributes equal the values given: `paillasse.curves(meas="Id(Vg)", lot="K2801")` |
| `paillasse.arrays(id)` | the measured arrays of a curve as numpy arrays, excluded points removed |
| `paillasse.extract(recipe, ids=None, **params)` | `{curve id: value}` for an extraction recipe (see below), on the curves the extraction window would use |
| `paillasse.analyse(kind, ids=None, **options)` | the result of `tddb`, `em`, `degradation` or `nvm`, as the window computes it |
| `paillasse.table(title, rows)` | shows a table (a list of dicts) here and in the run report |
| `paillasse.result(value)` | the script's result |
| `params` | the workflow parameters when the script is a step |

Changes are **commands**, applied when the script ends (each one undoable, untick *apply changes* to only see them):

| call | command |
|---|---|
| `paillasse.set_attr(level, key, column, value)` | a manual value in [Edit database](database); `key` as in the database tab, e.g. `"K2801/W1"` for a wafer |
| `paillasse.set_attrs(level, {key: {column: value}})` | many values in one step |
| `paillasse.exclude(ids, reason)` | excludes curves |
| `paillasse.tag(ids, tag)`, `paillasse.untag(ids, tag)` | adds or removes a tag; a selection `tag=<tag>` then picks the curves |
| `paillasse.open_window(kind, selection, **options)` | opens a window: `graph`, `extraction`, `tddb`, `em`, `degradation`, `nvm`, `database` |

Manual values from Edit database are part of the attributes the script sees. Errors in API calls are Python exceptions at the line of the call.

## Recipes

{{recipes}}

## Example

```
import statistics
vt = paillasse.extract("Vt_cc")
by = {}
for c in paillasse.curves(meas="Id(Vg)"):
    if vt.get(c.id) is not None:
        by.setdefault((c["lot"], c["L"]), []).append(vt[c.id])
paillasse.table("Vt per lot and L", [{"lot": k[0], "L": k[1], "Vt": statistics.median(v)} for k, v in sorted(by.items())])
```

{{command:workflow.console}}
