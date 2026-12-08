# The screen

The screen has four zones. Every window is a dockable panel you can tile, float, maximise or move.

## Title bar

One bar at the top holds everything that is not inside a window:

- the menus **File**, **Edit**, **Analysis**, **Graph**, **Window**, **View**, **Workflow**, **Help**;
- **↶ Undo** and **↷ Redo** ([[Ctrl+Z]], [[Ctrl+Y]]). The tooltip names the step;
- on the right, the open workspace (owner/name, "read-only" when it is) and your user name, with an **admin** badge for administrators.

Each function has **one** place in the interface. Actions on selected data are in the right-click menu of the window that shows the data; window actions are on the window's tab bar; everything is also reachable from the command palette ([[Ctrl+K]]), which is a search, not a second menu.

## Side bar (left)

Tabs:

- **Data**: the [data browser](data-browser) — search, facets, named selections, the Plot button;
- **Settings**: the settings of the active window ([graph](graph) fields, analysis selection);
- **Layers**: the layers of the active graph;
- **Workflow**: the session's command log, and [workflows](workflows).

Show or hide it with [[Ctrl+B]]. Its tab bar has a **⇄** button that moves it to the other side.

## Desktop (centre)

Windows (graphs, extraction tables, analyses, Edit database) open here. Each window's tab bar has:

| button | what it does |
|---|---|
| ⧉ | float the window over the desktop |
| ⊟ | dock a floating window back into the grid |
| □ | maximise / restore (a floating window fills the desktop, then goes back to where it was) |
| ▁ | minimise a floating window: it leaves a button in the bar at the bottom of the desktop; click it to restore the window |
| × (on the tab) | close the window (one undo step) |

**Window › Floating windows (MDI mode)** makes every new window float, like classic MDI applications; **Cascade** and **Tile** arrange them. Minimised windows come back with their button, with **Window › Restore minimised windows**, with Cascade, or when a link brings them forward (a run's review, Edit database); they stay minimised when the workspace is reopened. Reports draw them too. The layout is saved with the workspace but is never an undo step.

## Inspector (right)

The [inspector](inspector) shows what is under the cursor and what is selected: attributes, extracted values, flags, and differences between two selected items. [[Ctrl+J]] shows or hides it.

## Status bar

Read-only indicators: cursor position, selection count and mode, number of curves and excluded curves, flagged curves, running jobs (⏳), the save state (**✓ saved**, **⟳ saving**, **⚠ offline** with pending changes), and a 🔔 count when there are notifications (open them with **View › Notifications…**).
