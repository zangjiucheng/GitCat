---
description: GitCat's built-in terminal and pluggable external diff/merge tools — drop into a real shell at the repo root, or hand a diff or conflict to your own tool.
---

# Terminal & external tools

- **Built-in terminal** — a real PTY-backed shell rooted at the open repository. Toggle it with `` ⌃` `` (Control+backtick) or **Tools ▸ Open Terminal**; scrollback survives hiding it.
- **External diff/merge tools** — set up VS Code, Beyond Compare or anything else under **Tools ▸ External Tools**, then use **Open in external diff** on working-directory and commit file rows, or **Resolve with external tool** in the conflict resolver. The same dialog sets the **Editor** used by [Open as project](/guide/branches#peeking-at-another-branch).

## Shell startup hooks that attach a multiplexer

The terminal is embedded, not a new window, so its shell gets `TERM_PROGRAM=gitcat`, `GITCAT_TERMINAL=1` and `NO_TMUX=1`. If your startup files auto-attach every interactive shell to tmux/herdr (`tmux new-session -A`, `tmux attach`, …), add `GITCAT_TERMINAL` (or the `NO_TMUX` convention) to the opt-outs — otherwise the drawer shows your existing multiplexer session instead of the repository.

```zsh
# The same list that already opts out VS Code / Zed / opencode / ...
[[ -n "${GITCAT_TERMINAL-}" ]] && return 0
```
