<div align="center">

# 🐱 GitCat

**Git you can take back.**

A cozy, safety-first desktop Git client — Tauri 2 + Rust + Svelte 5. Everyday history-changing operations snapshot your branches first, so ⌘Z can put them back.

[![CI](https://github.com/zangjiucheng/GitCat/actions/workflows/ci.yml/badge.svg)](https://github.com/zangjiucheng/GitCat/actions/workflows/ci.yml)
[![Docs](https://github.com/zangjiucheng/GitCat/actions/workflows/docs.yml/badge.svg)](https://github.com/zangjiucheng/GitCat/actions/workflows/docs.yml)
[![Release](https://github.com/zangjiucheng/GitCat/actions/workflows/release.yml/badge.svg)](https://github.com/zangjiucheng/GitCat/actions/workflows/release.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

**[Website & docs](https://zangjiucheng.github.io/GitCat/)** · **[Download](https://github.com/zangjiucheng/GitCat/releases)** · **[User guide](https://zangjiucheng.github.io/GitCat/guide/)**

![GitCat — the commit graph](docs/public/screenshots/graph.png)

</div>

## Why

Every Git GUI makes it easy to run a dangerous command. GitCat is built so you can take it back: before everyday history-changing operations (commit, merge, rebase, reset, cherry-pick, revert, …) the **Safety Manager** pins a snapshot of `HEAD` and every local branch tip, so a global Undo (⌘Z) rewinds them in one keystroke — and Undo is itself undoable. Uncommitted work isn't in that snapshot, but some of it has its own safety nets: discarded changes are backed up under `.git/gitgui/discard-backup/` first, deleted branches, tags and dropped stashes are pinned under `refs/gitgui/` so they stay recoverable, and if Undo finds a dirty working tree it offers to stash, undo and re-apply rather than overwrite it. A hard reset discards uncommitted changes for good, so it asks for a typed confirmation, and `git-filter-repo` sits outside ⌘Z with its own full `git bundle` backup instead.

## Features

- **Fast commit graph** — git2 reads and a Rust swimlane layout on a virtualized canvas, no depth cap. 150k commits scroll smoothly with the text still readable.
- **Everyday git, made safe** — stage by file, hunk or line; commit, stash, branch, tag, checkout; fetch / pull / push; merge, cherry-pick, revert, and rebase (linear plus a drag-to-reorder planner), behind a real 3-way conflict resolver.
- **Diffs that aren't just text** — syntax highlighting, plus side-by-side before/after previews for images and PDFs, rendered natively and zoomable. Pop any commit's diff out into **its own window** to read it next to your work.
- **Signatures Git actually verified** — GPG, SSH and X.509 commit signatures checked by Git itself, so the badge reads good, untrusted, expired, bad or not verified, never a guess.
- **The deep cuts** — submodules, patch export/apply, `git bisect`, `git blame` with rename-following, per-file history, author and pickaxe search, a `git-filter-repo` wizard, external diff/merge tools, reflog rescue and dangling-object recovery. Partial clones (`--filter=blob:none`) work too, fetching file contents on demand.
- **⌘K everything** (Ctrl+K on Windows/Linux) — fuzzy search across commits, refs and actions, vim-style keys, and a real native menu.
- **Plugins** — ⌘K commands, hooks, side panels, syntax grammars, named tools, and Tama skins and reactions. Commands can lint exactly what you've staged on every platform, and Luau plugins run in a sandbox with an allowlisted `git()`. Browse and install ready-made ones from inside the app (**Tools ▸ Plugins… → Browse**), backed by the community [**plugin index**](https://github.com/zangjiucheng/gitcat-plugins).
- **English, 中文 & 한국어** — the whole interface, switchable live with no reload.
- **`gitcat .`** — open a repo from your terminal the way `code .` does (`gitcat --help` for the rest). WSL-aware.

Full list: **[Features](https://zangjiucheng.github.io/GitCat/features)**.

## Screenshots

| | |
| --- | --- |
| <img src="docs/public/screenshots/commit-detail.png" alt="Commit detail panel with a syntax-highlighted diff" /><br>**Commit detail & diff** | <img src="docs/public/screenshots/command-palette.png" alt="The command palette" /><br>**⌘K command palette** |
| <img src="docs/public/screenshots/settings.png" alt="Settings, with the language and graph-layout options" /><br>**Settings** | <img src="docs/public/screenshots/chinese.png" alt="The whole UI in Simplified Chinese" /><br>**Chinese (中文) interface** |
| <img src="docs/public/screenshots/korean.png" alt="The whole UI in Korean" /><br>**Korean (한국어) interface** | <img src="docs/public/screenshots/graph-light.png" alt="The commit graph in the light theme" /><br>**Light theme** |

## Meet Tama

<p align="center">
  <img src="docs/public/screenshots/tama-desk.jpg" width="880" alt="Tama at her desk, with GitCat open on the monitors" />
</p>

<p align="center">
  <img src="design/assets/optimized/tama_hero.webp" width="96" alt="Tama waving hello" />
  <img src="design/assets/optimized/tama_curious.webp" width="96" alt="Tama curious" />
  <img src="design/assets/optimized/tama_thinking.webp" width="96" alt="Tama thinking" />
  <img src="design/assets/optimized/tama_confident.webp" width="96" alt="Tama confident" />
  <img src="design/assets/optimized/tama_happy.webp" width="96" alt="Tama celebrating" />
  <img src="design/assets/optimized/tama_alarm.webp" width="96" alt="Tama alarmed" />
  <img src="design/assets/optimized/tama_shocked.webp" width="96" alt="Tama shocked" />
  <img src="design/assets/optimized/tama_sleep.webp" width="96" alt="Tama napping" />
</p>

Tama is the Safety Manager, not a mascot bolted on for cuteness — she's the one pinning the snapshot. Eight expressions wired to real moments: curious while you search, thinking hard mid-rebase, genuinely alarmed right before something irreversible, celebrating once it's safely done.

## Install

Grab an installer from the **[Releases page](https://github.com/zangjiucheng/GitCat/releases)** — macOS (Apple Silicon + Intel), Windows (x86_64 + arm64) and Linux (x86_64 + arm64; `.deb`/`.rpm`/`.AppImage`), all built from the same tag.

> Builds are **unsigned** for now. macOS: right-click → **Open** the first time. Windows: **More info → Run anyway**. Full per-platform steps, including macOS Sequoia, are in the [install guide](https://zangjiucheng.github.io/GitCat/install).

### `gitcat` on your PATH

Run **Install 'gitcat' command** from Settings → Command line (or ⌘K), then open a new terminal:

```bash
gitcat .                 # open the repo in the current directory
gitcat ~/src/my-project  # open a repo by path
gitcat -- -odd-name      # a path that starts with '-'
gitcat --version         # print the version (-V); --help (-h) prints usage
```

It writes a launcher to `/usr/local/bin` (macOS), `~/.local/bin` (Linux), or `%LOCALAPPDATA%\Microsoft\WindowsApps` (Windows, plus one inside each WSL distro). The `.deb`/`.rpm` packages already put `gitcat` on `PATH`.

## Development

Needs [Rust](https://www.rust-lang.org/tools/install), [Node](https://nodejs.org) 22+ and [pnpm](https://pnpm.io) 10 (`corepack enable pnpm` if you don't have it — the exact version is pinned in `package.json`'s `packageManager`). On Linux, Tauri also wants WebKitGTK/GTK3 dev headers; on NixOS, `nix develop` has everything.

```bash
pnpm install
pnpm tauri dev      # launch the app
pnpm demo           # build a rich throwaway repo at ~/gitcat-demo to poke at
```

| Command | What it does |
| --- | --- |
| `pnpm check` | svelte-check (type-check the frontend) |
| `pnpm test` | vitest (frontend unit tests) |
| `pnpm test:e2e` | playwright (real browser, mocked IPC) |
| `pnpm screenshots` | regenerate `docs/public/screenshots/` |
| `pnpm docs:dev` | run the docs site locally |
| `cargo test` | the Rust suite (from `src-tauri/`) |

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR.

## Tech stack

- **Rust core** (`src-tauri/`) — [git2](https://github.com/rust-lang/git2-rs) for reads, the `git` CLI for writes (everyday history-changing writes snapshot first), [tauri-specta](https://github.com/specta-rs/tauri-specta) for a typed IPC boundary generated into `src/ipc/bindings.ts`
- **Frontend** — Svelte 5 islands (one per feature) over a hand-tuned vanilla canvas for the graph itself
- **CI/CD** — `cargo test` + `pnpm test` on every push, a 6-platform release matrix on tags, and a [VitePress](https://vitepress.dev) site auto-deployed to [GitHub Pages](https://zangjiucheng.github.io/GitCat/)

## License

GitCat is free software: you can redistribute it and/or modify it under the
terms of the [GNU General Public License](LICENSE) as published by the Free
Software Foundation, either version 3 of the License, or (at your option) any
later version.

It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY;
without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR
PURPOSE. See the [GNU General Public License](LICENSE) for more details, or
<https://www.gnu.org/licenses/>.

Copyright © 2026 Jiucheng Zang <git.jiucheng@gmail.com>
