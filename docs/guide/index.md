---
description: The GitCat user manual — how to use the app day to day, from opening a repository to undoing a rebase. Start here for a map of the window and how to get around.
---

# User manual

How to actually do things in GitCat: where they live, which key does what, and how to get out of trouble. New here? Read the **Getting started** pages in order. Otherwise, jump in from the sidebar.

## The one idea

**Every operation that touches your history is reversible.** GitCat pins a snapshot of `HEAD` and every local branch before history-changing operations, and `⌘Z` (`Ctrl+Z`) puts them back — so try things you're unsure about. Nothing to turn on. See [Undo & the Safety Manager](/guide/undo-safety).

## A map of the window

- **Repository tabs** — several repositories in one window, plus a pinned **Dashboard**. See [Opening a repository](/guide/opening-a-repository#working-on-several-repos-at-once).
- **Top bar** — the repository name (click to switch), your branch, **Fetch / Pull / Push / Refresh**, the crosshair that recentres on `HEAD` (`⌘⇧H`), and the light/dark toggle.
- **Sidebar** (left) — branches, remotes, tags and **Snapshots**. Right-click a branch for its actions; drag the edge to resize.
- **Commit graph** (centre) — your history. The top row, **Uncommitted changes**, is your working directory. See [Reading the commit graph](/guide/commit-graph).
- **Detail panel** (right, or bottom via Settings) — a selected commit's **Commit** and **Changes** tabs, or, for Uncommitted changes, the working-directory view where you [stage and commit](/guide/committing).
- **Tama** — the cat in the corner, reacting to what's happening. See [Tama](/guide/tama).

## Four ways to reach anything

1. **Mouse** — top-bar buttons, right-click menus, and drag-and-drop (shift-drag a commit onto `HEAD` to cherry-pick or merge).
2. **Command palette** — `⌘K` (`Ctrl+K`) fuzzy-searches commits, branches and every tool. See [Command palette & keyboard](/guide/keyboard).
3. **Menu bar** — **File / Repository / Edit / View / Tools / Window / Help**, with shortcuts shown. Most tools are under **Tools**.
4. **Keyboard** — vim-style graph keys (`j`/`k`, `gg`/`G`, `Ctrl-D`/`Ctrl-U`, `/`) and shortcuts for common operations.

On Windows and Linux, read `⌘` as `Ctrl` throughout this guide.
