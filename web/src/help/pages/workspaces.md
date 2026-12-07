# Workspaces

A workspace is one analysis: the data you loaded, your windows and their settings, every exclusion and deletion (who, when, why), manual values from [Edit database](database), workflow runs, and the undo history. It is stored as a single SQLite file in an xarray-compatible layout, in your user folder.

## The workspace list

**File › Workspaces…** ([[Ctrl+Shift+O]]) lists **My workspaces** and the **Team** workspaces you can read.

- **Open** opens one for writing (or read-only if someone else has it open, or if it is not yours).
- **New workspace** asks for a name and opens an empty workspace.
- **Download** saves a copy of the workspace file on your PC; **Upload…** brings one back (under a new name if it exists).

{{command:workspace.open}}

## Saving

There is no Save button to remember: every change is sent to the server over the WebSocket as you work, and written back to your folder within a second. The status bar shows **✓ saved**, **⟳ saving** or **⚠ offline · n pending** (changes are kept in the browser and sent when the connection returns).

**File › Save now** ([[Ctrl+S]]) forces the write-back, for example before copying the file.

{{command:workspace.save}}

## One writer at a time

A workspace can be written from one browser tab at a time (a 60-second lease, renewed while the tab is open). If you open it in a second tab, Paillasse offers to **take it over**; the first tab then becomes read-only. Other users always open it read-only.

## Reopening

Reopening restores every window and the undo history, on any screen size: windows that no longer fit are tabbed together, floating windows are moved into view. If a source file changed since it was loaded (its hash differs), a warning names the file.

## Private workspaces

**File › Private workspace** hides the workspace from the team index, so it does not appear in [Find analyses](#find-analyses).

{{command:workspace.private}}

## Find analyses

**File › Find analyses…** searches the team index: workspaces by lot, maskset, owner, or analysis type (e.g. "TDDB on K2803"), and opens a result read-only.

{{command:workspace.find}}

## Closing and quitting

**File › Close workspace** writes it back and returns to the workspace list. **File › Quit Paillasse** writes back every open workspace and stops the local server.

{{command:workspace.close}}
{{command:app.quit}}
