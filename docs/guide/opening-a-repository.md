---
description: How to open, switch, and close repositories in GitCat — the repositories dashboard, the first-run setup wizard, git identity, and working on several repos at once.
---

# Opening a repository

GitCat keeps multiple repositories open as tabs in a single window, with one repository's graph visible at a time. This page covers opening, switching and closing repositories.

## The first time

On first launch, a short **setup wizard** appears. It does three things:

1. **Pick a repository** — click to browse for a folder, or drag a folder straight onto the window.
2. **Check your git identity** — the name and email your commits will be signed with. If the repository (or your global config) already has one, it's shown for confirmation; if not, you can set it here.
3. **Jump into the graph.**

The wizard is shown **once**, not on every launch. You can skip it with `Esc` and reach everything it does from the normal UI afterwards.

## Opening or switching repositories

Any time after the first run, open the **Repositories** dashboard:

- Press `⌘O` (`Ctrl+O`), or
- Click the repository name in the top bar, or
- Choose **File ▸ Open Repository…**, or the **Open a repository…** button on the empty-state screen.

The dashboard lists the repositories you've opened before (searchable), each with its current branch and status at a glance, so switching back to something you were working on is one click. To bring in a new one, use **+ Add repository…**, which opens a native folder picker.

Selecting a repository opens a tab in the current window and takes you to its graph. Opening an already-open repository selects its existing tab.

## Git identity

Your **git identity** (the name and email on your commits) can be set per repository or globally. To view or change it for the repo that's open:

- **Settings ▸ Git Identity** (`⌘,` opens Settings), or the identity step surfaced by the setup wizard.

GitCat writes a per-repository identity only to that repo's `.git/config` — your global identity is never touched unless you explicitly edit the **Global** scope in [Settings ▸ Git Config](/guide/settings).

## Closing and the empty state

Close a tab with its **×** button or a middle-click. Closing the selected tab activates an adjacent repository; closing the final tab shows Dashboard. **File ▸ Close Repository** also closes the current repository and activates a remaining tab when one is available.

## Submodules

If the open repository has submodules, a slim strip appears under the top bar. From there you can init/update them (including `--recursive`), add or remove one, and — most usefully — **Open** a submodule to manage it exactly like a top-level repository, then come back. Submodule status (up to date, needs update, has local edits) is shown so you know what needs attention.

## Working on several repos at once

Use the **+** button in the repository tab bar (`⌘T` / `Ctrl+T`) to open another repository, and drag tabs to reorder them. Each tab shows its branch, ahead/behind counts, and any uncommitted changes or conflicts. Tab order and selection are saved for the next launch.

The pinned **Dashboard** tab shows tracked repositories and their current status. Search by name, path or branch, then choose **Open in tab** or **Switch to tab**. **Refresh** updates repository status without fetching from remotes.

Use `Ctrl+Tab` / `Ctrl+Shift+Tab` to cycle through Dashboard and repository tabs. `⌘⌥0` / `Ctrl+Alt+0` selects Dashboard; digits 1–9 select repository tabs. You can also use `⌘⇧[` / `⌘⇧]` (`Ctrl+Shift+[` / `Ctrl+Shift+]`) when focus is outside text fields and the terminal.

For a keyboard-first jump, open the command palette (`⌘K` / `Ctrl+K`) and type part of a repository name: Dashboard and each open tab appear as switch actions, and Enter jumps straight to it without cycling. The switcher only appears while searching, so the empty palette keeps its usual actions and recent commits.

`⌘⇧W` / `Ctrl+Shift+W` closes the selected repository tab; `⌘W` / `Ctrl+W` keeps its native Close Window behavior; on macOS that hides GitCat instead of quitting it, so the Dock icon or `⌘Tab` brings the window straight back (`⌘Q` quits). Tab shortcuts work while editing ordinary text fields, and stand aside while a dialog, palette, context menu or terminal owns the keyboard. Press **?** for the generated shortcut reference.

To view repositories side by side, use **Window ▸ New Window** (`⌘N`) or a Dashboard row's **New window** action.

Tabs move between windows the way editor tabs do. Drag a tab out of the window and let go over empty space to open it in a window of its own, placed where you dropped it. Let go over another GitCat window's tab bar instead and that window takes the tab at the marked gap. A window whose last tab moves to another window closes, unless its terminal is running, in which case it stays open on Dashboard. Letting go anywhere else inside the window, or pressing `Esc` mid-drag, puts the tab back. From the keyboard, right-click a tab or use **Move Tab to New Window** in the command palette. A window's only tab stays put, since moving it would just reopen the same repository elsewhere.

A window opened for one repository (a moved tab, or **New window**) starts with just that tab and isn't restored on the next launch; your saved tab set belongs to the window you opened normally. Dragging onto another window needs window positions, which Wayland doesn't provide, so on Wayland a tab dragged out always opens a new window.

## Staying in sync with the outside world

Once a repo is open, GitCat keeps up with changes made **outside** the app — a commit from a terminal, a background fetch, another tool — and refreshes the graph and working-directory view on its own. If you ever want to force a resync, the **Refresh** button in the top bar (or **Repository ▸ Refresh**) does a full reload.

---

Next: [Reading the commit graph](/guide/commit-graph).
