---
description: Working with branches and tags in GitCat — create, checkout, rename, delete, check out a remote branch, control which branches show on the graph, pin branches and focus the graph on them, and manage tags.
---

# Branches & tags

Managing branches and tags without a terminal — everything here lives in the sidebar and on the graph's ref labels.

::: info This page is being expanded
The full walkthrough is on its way. Here's the outline of what it covers; the [Features](/features) list has the short version in the meantime.
:::

## What this page will cover

- **Creating a branch** — from `HEAD` or from any local/remote start point you pick (`⌘⇧N`, or **File ▸ New Branch…**).
- **Clicking a branch or tag row** in the sidebar jumps the graph to its tip commit, with no working-tree change — the safe way to see where a ref points.
- **Peeking at a branch's files** — right-click a non-current branch and choose **Peek at files…**. Browse that branch's tree and preview any file without checking it out; **Open externally** writes a temporary copy under the system temp folder and hands it to your default app. Nothing is staged or written into the working tree. **Open as project** (in the viewer, or in the right-click menu of any local or remote branch) checks the branch out into a temporary worktree and opens it in your editor; set the editor under **External Tools → Editor**. Your own working tree and current branch are untouched. When you are done, run **Remove temp worktrees** from the command palette (⌘K); you are asked to confirm only if one has uncommitted edits.
- **Checking out** a local branch, or a remote one directly (double-click a row, right-click it, or use its ⋮ button) — checking out `origin/feature-x` creates and switches to a local tracking branch automatically.
- **Rename / delete** — from the right-click menu on a branch or tag label on the graph, or the sidebar branch menu.
- **Branch visibility** — hide/show individual branches, "Hide all branches", and the **Auto** mode that keeps just the current branch plus anything with unpushed/unmerged work.
- **Tags** — create, delete, and push tags from the sidebar.
- How switching branches interacts with uncommitted changes (the dirty-tree chooser — see [Undo & the Safety Manager](/guide/undo-safety)).

## Pinned branches and Focus

On a busy repository the graph can hold dozens of branches when you only care about two or three. **Pin** those, then turn on **Focus** to see just them.

- **Pinning a branch** — right-click a local or remote branch, in the sidebar or on its label in the graph, and choose **Pin**. It joins the **Pinned** section at the top of the sidebar. **Unpin** is in the same menu, and every pinned row has its own unpin button on hover. Pins are saved per repository, and renaming a pinned branch keeps it pinned.
- **Pinned rows work like any other** — click one to jump to its tip, double-click to check it out, right-click for its menu.
- **A pin that outlives its branch** — if a pinned branch is deleted, or a remote branch is pruned by a fetch, its row stays in the list, greyed out, so you can see what happened. Unpin it when you no longer need it.
- **Focus** — the toggle in the Pinned header narrows the graph to your pinned branches plus `HEAD`. Each straight run of commits with no branch or tag on it folds into one row that shows how many commits it holds and their date range. Click a folded row (or press `Enter` on it) to expand it in place. The toggle is greyed out until you've pinned something.
- **Collapse all** — once you've expanded some runs, a **Collapse all** button appears next to Focus and folds them all back up.
- **Turning Focus off** brings back the graph you had before, with your branch-visibility choices (the checkboxes and **Auto**) untouched — Focus never changes them.

The [command palette](/guide/commit-graph#moving-around) (`⌘K`) has **Pin Current Branch**, **Focus on Pinned Branches** and **Collapse All Folds** too. Searching a commit's hash in `⌘K` still finds it when it's folded away — picking it expands its run and selects it.
