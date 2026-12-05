---
description: GitCat's built-in terminal and pluggable external diff/merge tools — drop into a real shell at the repo root, or hand a diff or conflict to your own tool.
---

# Terminal & external tools

For the moments you want a raw shell, or your own diff/merge tool instead of the built-in view.

::: info This page is being expanded
The full walkthrough is on its way. Here's the outline of what it covers.
:::

## What this page will cover

- **The built-in terminal** — a real PTY-backed shell embedded in GitCat, rooted at the open repository. Toggle it with `` ⌘` `` or **Tools ▸ Open Terminal**; its scrollback stays alive across hide/show.
- **External diff/merge tools** — configure your own tool (VS Code, Beyond Compare, or anything else) and hand a file's diff or a conflict off to it instead of GitCat's built-in view. Set up under **Tools ▸ External Tools**.
- Where the per-file "Open in external diff" / "Resolve with external tool" actions appear (the working-directory and detail file rows, and the conflict resolver).

## Shell startup hooks that attach a multiplexer

GitCat's terminal is an *embedded* shell, not a new top-level terminal window, so it sets `TERM_PROGRAM=gitcat`, `GITCAT_TERMINAL=1`, and `NO_TMUX=1` for the spawned shell. If your shell startup files auto-attach every interactive shell to tmux/herdr (`tmux new-session -A`, `tmux attach`, ...), add `GITCAT_TERMINAL` (or the `NO_TMUX` convention) to that hook's opt-out list. Without it the drawer hands your shell to the existing multiplexer session and shows that session instead of the repository you opened.

```zsh
# The same list that already opts out VS Code / Zed / opencode / ...
[[ -n "${GITCAT_TERMINAL-}" ]] && return 0
```
