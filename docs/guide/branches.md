---
description: Working with branches and tags in GitCat — create, checkout, rename, delete, check out a remote branch, control which branches show on the graph, and manage tags.
---

# Branches & tags

Managing branches and tags without a terminal — everything here lives in the sidebar and on the graph's ref labels.

::: info This page is being expanded
The full walkthrough is on its way. Here's the outline of what it covers; the [Features](/features) list has the short version in the meantime.
:::

## What this page will cover

- **Creating a branch** — from `HEAD` or from any local/remote start point you pick (`⌘⇧N`, or **File ▸ New Branch…**).
- **Clicking a branch or tag row** in the sidebar jumps the graph to its tip commit, with no working-tree change — the safe way to see where a ref points.
- **Checking out** a local branch, or a remote one directly (double-click a row, right-click it, or use its ⋮ button) — checking out `origin/feature-x` creates and switches to a local tracking branch automatically.
- **Checking out only some files** — the sidebar branch menu's **Check out files from this branch…** opens a picker of every added/modified/deleted path between `HEAD` and that branch. Select the paths you want; GitCat copies them into the working tree with `git restore --worktree` (and removes paths deleted in the source branch) without switching branches or staging anything. Selected paths are overwritten, so commit or stash local edits first.
- **Rename / delete** — from the right-click menu on a branch or tag label on the graph, or the sidebar branch menu.
- **Branch visibility** — hide/show individual branches, "Hide all branches", and the **Auto** mode that keeps just the current branch plus anything with unpushed/unmerged work.
- **Tags** — create, delete, and push tags from the sidebar.
- How switching branches interacts with uncommitted changes (the dirty-tree chooser — see [Undo & the Safety Manager](/guide/undo-safety)).
