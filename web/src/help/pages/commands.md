# Commands

Everything you do in Paillasse is a **named command**: menus, buttons, keys, the command palette ([[Ctrl+K]]), workflows and tests all call the same commands. **Document commands** change the workspace: they are undoable ([[Ctrl+Z]]), saved and synced (a command copies only what it changes, and the sync sends only that change); **actions** open dialogs, windows or run jobs, and then call document commands.

Each command below says where to find it. **Try it** runs a menu command now.

## All commands

{{commands}}

## Edit and history

Undo and redo are in the title bar (↶ ↷); every document command is one undo step, whatever its size. There is no limit on the number of steps, and the history is saved with the workspace: close it, reopen it next week, and you can still undo. Each step keeps only what it changed, so a long history stays small.

{{command:edit.undo}}
{{command:edit.redo}}

## Data

{{command:data.add_load}}
{{command:data.remove_load}}
{{command:workspace.download}}
{{command:expr.save}}
{{command:selection.save}}
{{command:selection.remove}}

## Curves (from the selection's right-click menu)

{{command:curves.exclude}}
{{command:curves.restore}}
{{command:curves.delete}}
{{command:curves.keep_only}}
{{command:curves.hide}}
{{command:curves.tag}}
{{command:curves.untag}}

## Analyses

Extraction commands, one per recipe:

{{commands:analysis.extract.}}

{{command:analysis.override}}
{{command:tddb.override}}
{{command:report.set}}

## Graphs

{{commands:graph.new.}}

{{command:graph.set_type}}

## Windows

{{command:window.open}}
{{command:window.set}}
{{command:window.close}}
{{command:window.close_active}}
{{command:window.close_all}}
{{command:window.float}}
{{command:window.dock}}
{{command:window.mdi}}
{{command:window.cascade}}
{{command:window.restore_minimised}}
{{command:window.tile}}
{{command:window.fit}}

## View

{{command:view.sidebar}}
{{command:view.sidebar_side}}
{{command:view.inspector_side}}
{{command:view.theme}}
{{command:view.palette}}
{{command:view.notifications}}
{{command:view.search}}

## Help

{{command:help.manual}}
{{command:help.getting_started}}
{{command:help.standards}}
{{command:help.examples}}
{{command:help.shortcuts}}
{{command:help.about}}
