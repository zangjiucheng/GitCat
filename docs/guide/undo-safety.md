---
description: GitCat's Safety Manager — how the snapshot-before-history-changes system works, what it covers, how to undo (and undo the undo), snapshot retention, and the recovery tools that back it up.
---

# Undo & the Safety Manager

## How it works

Before a commit, merge, rebase, reset, cherry-pick, revert, checkout, pull, starting a bisect, or a [plugin action marked as mutating](/plugins#mutating-actions-undo), GitCat automatically pins a **snapshot**: where `HEAD` and **every local branch** point. It's a record of committed history, not of your files — uncommitted changes, tags, remotes, stashes and config aren't in it ([they have other nets](#what-else-is-protected)). Creating a tag isn't snapshotted (just delete it), and `filter-repo` takes its own backup.

- **Undo** — `⌘Z` (`Ctrl+Z`) moves `HEAD` and your local branches back to just before the last history-changing operation, recreating any branch deleted or renamed since.
- **It needs a clean working tree.** With uncommitted changes, GitCat offers to **stash → undo → re-apply** rather than overwrite them.
- **Undo is undoable.** Restoring is itself snapshotted, so `⌘Z` again comes back. There's no separate Redo.

## Snapshots in the sidebar

The **Snapshots** section of the sidebar (and a ribbon on the graph) lists every snapshot; click one to preview its commit. `⌘Z` rewinds to the most recent; to go further back, use [Reflog rescue](/guide/history-tools#getting-things-back). Snapshots are backup refs inside your repository, so they survive restarts.

## Keeping snapshots tidy

**Settings ▸ General ▸ Snapshots** sets automatic cleanup, run whenever a repository opens:

- **Keep everything** (default),
- **Keep the newest N**,
- **Keep the last N days**, or
- **Hybrid** — newest N *or* last N days.

The most recent snapshot is always kept.

## What else is protected

Right before the risky step, GitCat backs up what a snapshot doesn't cover:

- **Discarding changes** (file, hunk or lines) saves a patch, or a copy of an untracked file, under `.git/gitgui/discard-backup/`.
- **Deleting a branch** pins its tip under `refs/gitgui/deleted/`, **deleting a tag** under `refs/gitgui/deleted-tag/`, and **dropping a stash** under `refs/gitgui/dropped-stash/` — recoverable by hash, though not `⌘Z` targets.
- **`filter-repo`** takes a full, verified `git bundle` of every ref.

Not backed up: remote settings, remote-tracking refs (the next fetch rebuilds them) and git config edits.

## When an action is genuinely risky

The few operations that can lose work beyond a snapshot's reach ask you to **type to confirm**:

- **Switching branches with uncommitted changes** offers, in increasing risk: **stash → switch → reapply**; **stash → switch → leave stashed** (find it in the [Stash tab](/guide/committing#stashing)); or **force-switch and discard**, which is irreversible and needs typed confirmation.
- **Hard reset** (including resetting to upstream) — `⌘Z` restores the branch, but the discarded uncommitted changes are gone.
- **Force push** — [with-lease or override](/guide/remotes).
- **`filter-repo`** — its own wizard and backup; see [Rewriting history](/guide/history-tools#rewriting-history).
