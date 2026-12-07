# Inspector

The inspector (right panel, [[Ctrl+J]]) shows the data with its context.

| what is selected | what you see |
|---|---|
| nothing | the cursor position (x, y, y2) |
| one curve | its attributes, extracted values (⟨Vt_maxgm⟩…), cleaning flags, exclusion (who, why) and excluded points |
| two curves | side by side, with the differences highlighted and Δy at the cursor |
| several | the attributes they share, then statistics on those that differ |

Manual values from [Edit database](database) are shown as such, with the source value next to them when they override it ("HVT (manual; source: REF)").

{{command:view.inspector}}
