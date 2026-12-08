# Paillasse manual

Paillasse is a workbench for device and reliability engineers: find measurement data, plot it, clean it, extract parameters, run reliability analyses (TDDB, EM, HCI, BTI, NVM) and write the report, in one workspace that keeps every decision.

This manual has one page per window and per command. Press [[F1]] anywhere to open the page for the window you are working in. Dialogs have a **?** button that opens their page.

## Where to start

- New to Paillasse: follow [Getting started](getting-started), a ten-minute tour on the demo data.
- Looking for a button: see [The screen](screen), or press [[Ctrl+K]] and type what you want to do (the [command palette](commands#view)).
- Looking for a shortcut: [Keyboard shortcuts](shortcuts).
- Checking what an analysis does against JEDEC: the [standards pages](standards).

## How Paillasse works, in five sentences

1. Everything you do is a named **command**; every change to your analysis is one undo step (no limit on the number of steps) and is saved to your workspace as you go.
2. A **workspace** keeps the data you loaded (each source file's path and hash), every window, every exclusion with who, when and why, and every manual value. Closing the browser loses nothing.
3. Data is found by **facets**, not folders: technology, maskset, lot, wafer, test plan, then any attribute.
4. Every text field (axes, filters, group by, styles) uses one small [language](language); the helper buttons write the text for you.
5. Every default follows JEDEC. When you change one, the analysis says so ("not per JEDEC") in its compliance checks, with the clause it refers to.

## Contents

The list on the left is the full contents. Type in the search box above it to search every page.
