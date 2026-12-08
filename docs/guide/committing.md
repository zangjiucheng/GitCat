---
description: How to stage and commit in GitCat — the working-directory view, hunk- and line-level staging, discarding changes, writing a commit, and stashing.
---

# Committing & staging

Select the **Uncommitted changes** row at the top of the graph (or **Tools ▸ Uncommitted Changes**) to open the working-directory view. Its **Changes** tab holds **Staged** and **Unstaged** file trees, a diff of the selected file, and the commit composer underneath. A **Stash** tab sits beside it.

**⌘⇧U** jumps straight to review: it opens Changes, focuses the first file and shows its diff. Then:

| Key | Action |
| --- | --- |
| `j` / `k` | Next / previous file (the diff follows) |
| `s` / `u` | Stage / unstage |
| `d` | Discard |
| `[` / `]` | Previous / next hunk |
| `⌘↵` | Commit |

Whether the trees sit above or beside the diff follows the detail panel's placement in [Settings](/guide/settings).

## Staging

- **Whole files** — stage, unstage or discard each file.
- **Hunks** — each hunk's toolbar stages, unstages or discards just that hunk.
- **Lines** — tick lines (shift-click for a range), then stage, unstage or discard exactly those. Handy for splitting one messy file into focused commits.

**Discarding** isn't part of ⌘Z Undo, but GitCat first saves what you throw away — a patch, or a copy of an untracked file — under `.git/gitgui/discard-backup/`.

## Committing

Write the message in the composer and commit. It uses the repository's [git identity](/guide/opening-a-repository#git-identity), and like other history changes it's [snapshotted and undoable](/guide/undo-safety).

## Stashing

The **Stash** tab saves your working changes, **applies** a stash (keeping it) or **pops** it (applying and removing), and **drops** ones you no longer need. Dropped stashes stay [recoverable](/guide/undo-safety#what-else-is-protected).

## A file's past

A file row (here or in a commit's file tree) opens **Blame** and per-file **History**, both rename-following — see [History & recovery tools](/guide/history-tools). It can also hand the diff to your own [external diff tool](/guide/terminal-tools).
