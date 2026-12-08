---
description: How to read and navigate GitCat's commit graph — the HEAD marker, dimmed merged commits, ref labels, selecting commits, and moving around by mouse or keyboard.
---

# Reading the commit graph

Your history as a **swimlane graph** — one dot per commit on coloured lanes. Only on-screen rows are drawn, so it stays smooth and readable on hundreds of thousands of commits.

## What you're looking at

- **The top row is your working directory** — **Uncommitted changes**, with a badge when you have any. Select it to [stage and commit](/guide/committing).
- **The HEAD marker** — an accent ring and a bar mark the commit you have checked out. `⌘⇧H` (or the crosshair in the top bar) scrolls back to it.
- **Dimmed commits are already merged** into your current branch, so unmerged work stands out.
- **Ref labels** sit in their own left column. Hover a truncated one for its full name.

## Selecting a commit

Click a row (or move to it with the keyboard). The detail panel shows two tabs:

- **Commit** — message, refs, **author** and **committer** separately (telling a rebased or cherry-picked copy from the original), and the **signature** as verified by git (GPG, SSH or X.509): good, untrusted key, expired, bad, unverifiable or unsigned. Hover for signer and key.
- **Changes** — diffstat, file tree and a syntax-highlighted diff you can expand full-page or pop out into its own window. Images and PDFs get a before/after preview with zoom and download.

## Acting on a commit

- **Right-click** a commit to cherry-pick, merge, revert and more — see [Cherry-pick, merge, revert & rebase](/guide/combining).
- **Shift-drag** a commit onto `HEAD` to cherry-pick, or drag a branch to merge. Conflicts open the 3-way resolver.
- **Right-click a branch or tag label** to check it out, rename or delete it — see [Branches & tags](/guide/branches).

## Moving around

| Key | Action |
| --- | --- |
| `j` / `k` | Down / up one commit |
| `gg` / `G` | Top / bottom |
| `Ctrl-D` / `Ctrl-U` | Page down / up |
| `/` | Search the graph |
| `⌘⇧H` | Recentre on `HEAD` |
| `⌘K` | Command palette |

`⌘K` also finds branches hidden from the sidebar — pick one and it appears on the graph.

## When the graph is busy

- **Branch visibility** — hide or show branches, **Hide all branches**, or **Auto** (current branch plus anything unpushed or unmerged). Or [pin branches and Focus](/guide/branches#pinned-branches-and-focus) on them.
- **Ref label priority** — in Settings, choose whether tags or branches show first when labels don't fit; click a row's **+N** chip to cycle through the rest.
- **Show all tags** — a Settings toggle; by default a commit shows its first tag.

Switching branches, creating or deleting refs, and staging update the graph in place instead of re-walking history; only operations that add or remove commits do a full reload.
