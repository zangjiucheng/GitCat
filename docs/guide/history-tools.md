---
description: GitCat's investigation and recovery tools — bisect, blame, per-file history, author, code and pickaxe search, plumbing, reflog, rerere, dangling-commit recovery, and rewriting history with git-filter-repo.
---

# History & recovery tools

Most of these live under **Tools** and in `⌘K`.

## Finding things

- **Bisect** — mark commits good, bad or skip, and watch the candidate range narrow on the graph until the first bad commit is found.
- **Blame** — who last changed each line, with an ignore-whitespace toggle, following renames.
- **File history** — one file's commits, following renames like `git log --follow`.
- **Author search** — every commit by a person (name or email) across all history (`git log --author`).
- **Search Code** (`⌘F`) and **Search Commit Content** (`⌘⇧F`) — the latter is pickaxe (`git log -S`/`-G`): every commit whose diff touched a string or pattern.
- **Plumbing** — inspect a raw commit, tree, blob or tag.

## Getting things back

- **Reflog rescue** — every position `HEAD` has been in; restore any of them. The restore is itself snapshotted and undoable.
- **Dangling-commit recovery** — `git fsck` finds commits nothing points to any more (including ones no reflog recorded) and recovers one as a new branch, without touching your current branch or `HEAD`.
- **Rerere** — see which conflicts git has recorded a resolution for, and toggle `rerere.enabled`.

These back up the everyday [Safety Manager](/guide/undo-safety).

## Rewriting history

**Tools ▸ Rewrite History (filter-repo)…** runs `git-filter-repo` through a wizard: choose the **scope** (paths and so on), **preview** the result, then **type to confirm**.

::: warning The one thing ⌘Z can't undo
A rewrite changes every affected commit's hash and expires the reflog. Instead of a snapshot, the wizard takes a full, verified `git bundle` backup of every ref first, and offers a **restore** from it.
:::
