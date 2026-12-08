# Preferences

**Edit › Preferences…** ([[Ctrl+,]]) holds your personal settings. They are saved on the server in **one JSON file per user**, `users/<your name>/preferences.json`, and follow you on every workspace and every PC. They are not part of a workspace, and changing them is not an undo step.

{{command:edit.preferences}}

Changes apply when you press **Save**; **Cancel** drops them. **Reset to defaults** fills the window with the defaults (Save to keep them). **Download…** saves the file to your PC and **Import…** loads one, for example a colleague's colours; Save to keep it.

## Appearance

| Setting | Effect |
|---|---|
| Theme | light or dark; **View › Dark / light theme** changes it too, and saves it |
| Floating windows (MDI) | windows open floating over the desktop; **Window › Floating windows** changes it too |
| Significant digits | numbers in tables, the inspector and labels |
| Field history | how many recent entries each text field (X, Y, Filter…) remembers |

## Colours

| Setting | Effect |
|---|---|
| Category colours, in order | the colours lots, wafers, splits and other categories take, first value first. Reorder with ◀ ▶, change a colour by clicking it, add or remove colours, or start from a palette (colour-blind safe by default; *Black first* for printing) |
| Fixed colours | a value always drawn in its colour, whatever its place: e.g. `K2801` in black, or the reference split `POR` in grey. The value is matched exactly (lot, wafer, split, Vd…) |
| Numeric colour scale | the scale used when a style field is numeric (viridis, cividis, magma, greys) |

## Graphs

Line width and marker size apply to every graph. *Legend of new graphs* and *Excluded curves in new graphs* are the starting settings of graphs you open from now on; each graph keeps its own settings in the side bar.

## Pictures: copy, SVG and PNG {#pictures}

These settings are used by **Edit › Copy graph**, **File › Export graph as SVG…** and **File › Export graph as PNG…** (see [Reports and exports](report#pictures)).

| Setting | Effect |
|---|---|
| PNG resolution (dpi) | 96 is one pixel per screen pixel; 300 (default) is print quality. The PNG is drawn from the vector picture at that resolution, so it stays sharp. A PNG **file** records its dpi, so Word and PowerPoint insert it at its real size; the browser does not keep that note on the clipboard, so a pasted high-resolution PNG can come in larger: resize it, or paste the SVG, which keeps its size |
| Picture width | 0 keeps the window's size on screen; another value scales the picture to that width (the height follows) |
| Colours | the light theme (default, for slides and documents) or as on screen |
| Background | white, or transparent |
| Copy graph puts | PNG and SVG on the clipboard (the program you paste into picks the one it knows; Office takes the vector picture), PNG only, or SVG only |
