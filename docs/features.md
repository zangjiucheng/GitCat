# Features

Everything that touches your history is reversible. Each item links to the [guide](/guide/) page with the details.

## Safety

- **Snapshot-first Undo** — everyday history-changing operations pin `HEAD` and every local branch first; `⌘Z` rewinds, and Undo is itself undoable. → [Undo & the Safety Manager](/guide/undo-safety)
- **Backups for the rest** — discarded changes, deleted branches and tags, and dropped stashes are kept recoverable; a dirty-tree Undo offers stash → undo → re-apply.
- **Typed confirmation for the irreversible** — hard reset, force-switching away from changes, and force push (with-lease or override).
- **Dirty checkout chooser** — stash and reapply, stash and leave, or discard.
- **Reflog rescue** and **dangling-commit recovery** (`git fsck`) for what git itself has given up on. → [History & recovery tools](/guide/history-tools)
- **`git-filter-repo` wizard** — scope, preview, typed confirm, and a full `git bundle` backup. → [Rewriting history](/guide/history-tools#rewriting-history)

## Graph & history

- **Fast commit graph** — git2 reads, a Rust swimlane layout and a virtualized canvas; no depth cap, newest commits first, smooth and readable on 150k+ commits. Checkouts and ref changes update in place instead of reloading. → [Reading the commit graph](/guide/commit-graph)
- **Orientation** — a "you are here" HEAD marker, dimmed already-merged commits, a ref-label column, and `⌘⇧H` to recentre.
- **Commit detail** — author/committer split, signature status (GPG, SSH, X.509), file tree, diffstat, syntax-highlighted diff; expand it full-page or pop it into its own window.
- **Image & PDF diffs** — side-by-side before/after with zoom and download; PDFs rendered natively in Rust.
- **Blame** and **per-file history**, both rename-following. **Author search** and **pickaxe** (`-S`/`-G`) across all history.
- **Bisect** with the candidate range narrowing live on the canvas, and **Plumbing** to inspect a raw commit, tree, blob or tag.
- **Branch visibility** — hide/show, "Hide all", or **Auto**; **Pin** branches and **Focus** the graph on them. → [Branches & tags](/guide/branches)

## Everyday git

- **Hunk- and line-level staging**, discard, commit, and **stash**. → [Committing & staging](/guide/committing)
- **Branches & tags** — create from any ref, check out remote branches as tracking branches, rename, delete, push tags, and **peek at a branch's files** without checking it out.
- **Fetch / Pull / Push** — Pull asks merge or rebase; push any branch to any remote branch; **Manage Remotes**; optional auto-fetch. → [Syncing with remotes](/guide/remotes)
- **Cherry-pick, merge, revert** — drag-and-drop or right-click; squash / no-ff / ff-only; a 3-way conflict resolver, rerere, and optional AI conflict suggestions. → [Cherry-pick, merge, revert & rebase](/guide/combining)
- **Rebase** — linear, or a drag-to-reorder interactive planner. → [Rebasing](/guide/combining#rebasing)
- **Submodules** — init/update (recursive), add, remove, and open one like its own repo.
- **Patches** — `format-patch` / `am` with the same conflict resolver.
- **Partial clones** — diffs, previews, blame and file history fetch missing blobs on demand; offline you get a clear message, not "object not found".

## Getting around

- **⌘K palette** — commits, refs (even hidden ones), repositories and every tool. **Vim keys** on the graph. → [Command palette & keyboard](/guide/keyboard)
- **Repository tabs** and a **Dashboard** with branch, sync and working-tree status; `⌘O` to open or switch. → [Opening a repository](/guide/opening-a-repository)
- **A real native menu** (File / Repository / Edit / View / Tools / Window / Help).
- **Built-in terminal** and **external diff/merge tools**. → [Terminal & external tools](/guide/terminal-tools)
- **`gitcat .`** opens a repo from your shell.
- **`.gitignore` / `.mailmap` editors.**
- **WSL repos** — fetch/pull/push and submodules use the distro's own git, so credentials resolve as they would inside WSL.
- **Live refresh** when something outside GitCat changes the repo.

## Make it yours

- **Light and dark themes**, plus a Christmas one in season; English, 中文 and 한국어, switchable live. → [Settings](/guide/settings)
- **Tama** — eight expressions wired to real moments, with skins, sounds and motion presets. → [Tama](/guide/tama)
- **Plugins** — ⌘K commands, hooks, panels, languages and skins, in shell or sandboxed Luau. → [Plugins](/guide/plugins) · [Writing a plugin](/plugins)
