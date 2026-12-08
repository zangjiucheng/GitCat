---
description: How to open, switch, and close repositories in GitCat — the repositories dashboard, the first-run setup wizard, git identity, the gitcat command, submodules, and working on several repos at once.
---

# Opening a repository

## The first time

On first launch a **setup wizard** asks you to pick a repository (browse, or drag a folder onto the window), confirms or sets your **git identity**, and drops you into the graph. It appears once; `Esc` skips it.

## Opening or switching

Open the **Repositories** dashboard with `⌘O`, by clicking the repository name in the top bar, or from **File ▸ Open Repository…**. It lists repositories you've opened before with their branch and status; type to filter by name, path or branch, and `Enter` opens the top hit. **+ Add repository…** opens a folder picker. Opening a repository that's already open selects its tab.

### From the terminal

Run **Install 'gitcat' command** from **Settings ▸ General ▸ Command line** (or `⌘K`), then in a new terminal:

```bash
gitcat .                 # the repo in the current directory
gitcat ~/src/my-project  # a repo by path
gitcat -- -odd-name      # a path starting with '-'
gitcat --version         # (-V); --help (-h) prints usage
```

The launcher goes in `/usr/local/bin` (macOS), `~/.local/bin` (Linux), or `%LOCALAPPDATA%\Microsoft\WindowsApps` (Windows, plus one inside each WSL distro). The `.deb`/`.rpm` packages already put `gitcat` on `PATH`.

## Git identity

The name and email on your commits live in **Settings ▸ Git Identity** (`⌘,`). GitCat writes a per-repository identity only to that repo's `.git/config`; your global identity changes only if you edit the **Global** scope in [Settings ▸ Git Config](/guide/settings).

## Working on several repos at once

- **Tabs** — **+** (`⌘T`) opens another; drag to reorder; close with **×**, middle-click or `⌘⇧W`. Each shows its branch, ahead/behind, and uncommitted changes or conflicts, and they're restored on restart.
- **Dashboard** — the pinned first tab: tracked repositories and their status, with **Open in tab** / **Switch to tab**. **Refresh** updates status without fetching.
- **Switching** — `Ctrl+Tab` / `Ctrl+Shift+Tab` cycle; `⌘⌥0` is Dashboard, `⌘⌥1`–`⌘⌥9` the repository tabs; `⌘⇧[` / `⌘⇧]` work outside text fields and the terminal. Or type a repository name in `⌘K`. Tab shortcuts stand aside while a dialog, palette, menu or the terminal has the keyboard.
- **Windows** — **Window ▸ New Window** (`⌘N`) or a Dashboard row's **New window** puts repositories side by side. `⌘W` closes the window; on macOS that hides GitCat (`⌘Q` quits).
- **Moving tabs between windows** — drag a tab out and let go over empty space to open it in its own window where you dropped it, or over another GitCat window's tab bar to move it there at the marked gap. Letting go elsewhere in the window, or `Esc`, puts it back; right-click a tab or use **Move Tab to New Window** in `⌘K` from the keyboard. A window's only tab stays put, and a window whose last tab moves away closes (unless its terminal is running). A window opened for one repository (a moved tab, or **New window**) starts with just that tab and isn't restored on restart. On Wayland a dragged-out tab always opens a new window.
- Closing the last tab shows the Dashboard. **File ▸ Close Repository** closes the current one.

Press **?** for the full shortcut reference.

## Submodules

A strip under the top bar shows a breadcrumb back to each parent, the current level's sibling submodules as tabs, and a 🌳 button for the whole tree. From it you can init/update (including `--recursive`), add, deinit/remove, and **Open** a submodule like any repository; each shows its status (up to date, needs update, local edits). Opening a submodule folder directly finds its parent and siblings too.

## Staying in sync

GitCat notices changes made outside it — a terminal commit, another tool, a background fetch — and refreshes on its own. **Refresh** in the top bar (or **Repository ▸ Refresh**) forces a full reload.
