# Edit database

**Edit › Edit database…** opens a spreadsheet of the loaded data, one tab per level: **Maskset, Lot, Wafer, Die, Device, Test plan**. Use it to add what the source files do not know (split, anneal, comment, position on the wafer…) or to correct a wrong attribute.

The source files are never changed. A value typed here is a **manual value**, stored in the workspace; it **overrides** the source value everywhere: graphs (axes, grouping, filters), the data browser, the inspector, every analysis and the report. A manual value on a device wins over one on its die, which wins over the wafer, the lot, the test plan and the maskset.

## Rows and columns

Each row is one item of the level (a lot, a wafer…) among the loaded curves. Columns, left to right:

| group | what | editable |
|---|---|---|
| identity (grey, frozen) | the attributes that name the item, e.g. lot and wafer | no |
| source | attributes from the files, constant within the item | yes (overrides) |
| extracted (green header) | mean of the extracted values of the item's curves | no |
| manual (orange header) | columns you added | yes |

Manual cells are shown in italics on an amber background; hover one to see the source value it replaces. Tick or untick **source**, **extracted** and **manual** in the bar to show the groups, and filter rows by typing in **Filter rows**. The detail pane on the right shows the item under the cursor: its curves, its values, and the rules that set them.

## Editing

- **Double-click** a cell, or press [[Enter]] or [[F2]], to edit it; [[Enter]] saves and moves down, [[Esc]] cancels.
- Arrow keys move the active cell; [[Shift]] extends the row selection.
- [[Del]] clears the manual values of the selected rows in the active column: the source values come back.
- **Fill down** ([[Ctrl+D]]): the active cell's value goes to the selected rows below it.
- **Set value…**: one value on all selected rows, in any column (a new name adds a column).
- **Paste** ([[Ctrl+V]]): a block copied from a spreadsheet lands from the active cell, right and down. Identity and extracted columns are skipped.
- **Add column…**: name, type (text, number, category, date) and unit. Column names are used in expressions, so they are letters, digits, `_` and `.`.
- Right-click a column header to set values, assign with a rule, clear the column's manual values, or remove a manual column.

Every change, a single cell or a thousand pasted values, is **one command and one undo step** ([[Ctrl+Z]]).

## CSV

**Export CSV** writes the visible tab (identity, source, extracted and manual columns). **Import CSV…** reads a CSV or tab-separated file whose header holds the level's identity columns (for wafers: `lot` and `wafer`); every other column becomes manual values, new names become new columns. Rows that match no loaded item are counted and ignored; unchanged values are skipped. The import is one undo step and is listed with the rules.

## Rules

**Rules…** fills a column for many items at once, with a **preview** of the current and new value of every item (changes in bold) before anything is applied:

| rule | gives | example |
|---|---|---|
| Expression | the expression language, on the item's first curve | `W/L`, `if(L<0.1, "short", "long")` |
| Name pattern | groups of a regular expression on a field | field `device`, `_W([\d.]+)_L`, value `$1` |
| Lookup table | a value per key, pasted as lines | `K2801, split A` |
| Wafer position | edge/center, ring, radius or quadrant from the die name (`X+1Y-2`) | edge from radius 3 |
| Numbering | 1, 2, 3… ordered by a field, optionally restarting per group | sample number per wafer |

Tick **selected rows only** to restrict the rule. Applied rules are kept in the workspace with who, when and how many values they changed.

## Linked selection

Selecting rows selects their curves in every graph and analysis; selecting curves elsewhere highlights their rows. In any graph, right-click the selection and choose **Set attribute…** to set a value on the items (device, die, wafer…) holding the selected curves, or **Show in the database**.

{{command:db.edit}}
{{command:db.set_attribute}}
{{command:db.set}}
{{command:db.add_column}}
{{command:db.remove_column}}
