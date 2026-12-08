---
description: GitCat's command palette and keyboard shortcuts — the ⌘K palette, vim-style graph navigation, and the shortcuts for everyday operations.
---

# Command palette & keyboard

**`⌘K`** fuzzy-searches commits, refs (including branches hidden from the sidebar), open repositories and every tool, and has an in-app **Help** page. On the graph, **vim keys** move you around: `j`/`k`, `gg`/`G`, `Ctrl-D`/`Ctrl-U`, `/` to search. Press **?** for the full, generated shortcut reference.

| Shortcut | Action |
| --- | --- |
| `⌘K` | Command palette |
| `⌘O` | Open / switch repository |
| `⌘,` | Settings |
| `⌘⇧H` | Recentre the graph on `HEAD` |
| `⌘Z` | [Undo](/guide/undo-safety) the last history-changing operation |
| `⌘⇧N` | New branch |
| `⌘⇧U` | Review uncommitted changes |
| `⌘T` / `⌘⇧W` | New / close repository tab |
| `⌘N` | New window |
| `⌘F` | Search Code |
| `⌘⇧F` | Search Commit Content (pickaxe) |
| `` ⌃` `` | Toggle the built-in terminal — Control on every platform, not `⌘` |

On Windows and Linux, use `Ctrl` for `⌘`. More: [working-directory keys](/guide/committing), [tab keys](/guide/opening-a-repository#working-on-several-repos-at-once).

## Global hotkey

**`⌃⌥G`** (`Ctrl+Alt+G` on Windows and Linux) works from any app. With GitCat in front it hides every GitCat window; anywhere else it brings them all back, the one you used last on top. On Windows and Linux "hide" means minimize. Change or turn it off in [Settings](/guide/settings#general). Not available in Wayland sessions.

## What isn't on the keyboard

Everything is meant to be reachable by keyboard, through a shortcut or `⌘K`, with one deliberate exception: the **Tama Gallery**, an easter egg that opens only with the mouse. It does nothing you need for working with a repository.

Found anything else the keyboard can't reach? [Open an issue](https://github.com/zangjiucheng/GitCat/issues) — that's a bug.
