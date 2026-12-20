---
description: Working with branches and tags in GitCat — create, checkout, rename, delete, check out a remote branch, control which branches show on the graph, pin branches and focus the graph on them, and manage tags.
---

# Branches & tags

Everything here lives in the sidebar and on the graph's ref labels.

- **Create** — `⌘⇧N` or **File ▸ New Branch…**, starting from `HEAD` or any local or remote ref.
- **Jump** — click a branch or tag in the sidebar to scroll the graph to its tip. Nothing in your working tree changes.
- **Check out** — double-click a branch, right-click it, or use its ⋮ button. Checking out `origin/feature-x` creates and switches to a local tracking branch. If you have uncommitted changes, GitCat [asks what to do with them](/guide/undo-safety#when-an-action-is-genuinely-risky).
- **Rename / delete** — right-click a label on the graph or a branch in the sidebar. Deleted branches and tags stay [recoverable](/guide/undo-safety#what-else-is-protected).
- **Tags** — create, delete and push from the sidebar.
- **Visibility** — hide or show branches, **Hide all branches**, or **Auto** to show just the current branch plus anything with unpushed or unmerged work.

## Peeking at another branch

Right-click a non-current branch ▸ **Peek at files…** to browse and preview its files without checking it out. **Open externally** hands a temporary copy to your default app; your working tree and index are untouched.

**Open as project** (in the viewer, or any branch's menu) checks the branch out into a temporary worktree and opens it in your editor (**External Tools ▸ Editor**). **Remove temp worktrees** in `⌘K` cleans up, asking first only if one has uncommitted edits.

## Pinned branches and Focus

On a busy repository, **pin** the few branches you care about and **Focus** the graph on them.

- **Pin** — right-click a local or remote branch (sidebar or graph label) ▸ **Pin** to add it to the sidebar's **Pinned** section; unpin from the same menu or the row's hover button. Pins are per repository, survive renames, and behave like any branch row.
- A pinned branch that's deleted or pruned stays listed, greyed out, until you unpin it.
- **Focus** (in the Pinned header) narrows the graph to pinned branches plus `HEAD`. The latest five commits on each stay visible, counting from the tip and following the first parent at merges. Older straight runs of three or more commits without refs fold into a row with a count and date range. Click it or press `Enter` to expand. **Collapse all** folds older runs again. Focus is greyed out until something is pinned.
- Turning Focus off restores your previous graph; it never changes your visibility choices.

`⌘K` has **Pin Current Branch**, **Focus on Pinned Branches** and **Collapse All Folds**. Searching a hash in `⌘K` finds a folded commit and expands its run.
