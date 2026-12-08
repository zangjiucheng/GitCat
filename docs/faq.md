# FAQ

### What is the "Safety Manager"?

The part of GitCat that snapshots `HEAD` and every local branch before everyday history-changing operations — commit, merge, rebase, reset, cherry-pick, revert — so `⌘Z` can put them back, and Undo is itself undoable. Uncommitted work has separate nets (discard backups, pinned deleted branches/tags/stashes), the few truly irreversible actions need a typed confirmation, and `git-filter-repo` takes its own full backup. [Undo & the Safety Manager](/guide/undo-safety) has the details.

### Does GitCat do anything to my repository without asking?

No. Every mutating action is one you clicked, dragged or typed. GitCat watches `.git` so the graph stays live when you commit from a terminal — a read, not a write. (Auto-fetch, which updates remote-tracking refs, is off unless you turn it on.)

### Why are the installers unsigned?

There's no code-signing certificate yet. [Install](/install) shows the one-time step past Gatekeeper/SmartScreen.

### What platforms does GitCat run on?

macOS (Apple Silicon, Intel), Windows (x86_64, arm64) and Linux (x86_64, arm64; `.deb`, `.rpm`, `.AppImage`), all built from the same tag.

### Is GitCat free?

Yes — free software under the [GNU GPL v3.0 or later](https://github.com/zangjiucheng/GitCat/blob/main/LICENSE).

### Does it support submodules, bisect, interactive rebase, stash?

Yes. See [Submodules](/guide/opening-a-repository#submodules), [History & recovery tools](/guide/history-tools), [Rebasing](/guide/combining#rebasing) and [Stashing](/guide/committing#stashing).

### Can it handle very large repositories?

Yes — it's developed against CPython (150k+ commits). The graph streams in newest-first, draws only visible rows, and updates in place on checkout instead of re-walking history.

### How does push/pull authentication work?

GitCat runs your system `git` for every write, so it uses the credential helper, SSH agent and `.gitconfig` you already have. There's no separate credential store.

### How is this different from other Git GUIs?

The Safety Manager: an everyday history mistake is one Undo away, not a `git reflog` session. It's also free and open source, with a graph built to stay smooth on large repos.

### Where do I report a bug or request a feature?

[Open an issue on GitHub](https://github.com/zangjiucheng/GitCat/issues/new).
