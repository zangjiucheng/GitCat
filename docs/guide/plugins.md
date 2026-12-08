---
description: Using plugins in GitCat — find them in the community catalogue, install, review, enable, disable and remove them. For writing your own, see the plugin authoring guide.
---

# Plugins

Plugins add `⌘K` commands, lifecycle hooks, panels, diff-highlighting languages and Tama skins. This page is about **using** them; to **write** one, see [Writing a plugin](/plugins).

Open the manager from **Tools ▸ Plugins…** or `⌘K` → "Plugins". Installed plugins are on the left; the selected one's details — what it contributes, its toggle and **Remove** — on the right.

## Finding plugins

The **Browse** tab reads the community index [**gitcat-plugins**](https://github.com/zangjiucheng/gitcat-plugins) (its machine-readable form is [`index.json`](https://github.com/zangjiucheng/gitcat-plugins/blob/main/index.json)). Two kinds of entry:

- **Official** — small reference plugins kept in that repo under `official/`, including the [examples](/plugins#example-plugins).
- **Community** — a pointer (id, repository, path to its `plugin.json`) to a plugin maintained elsewhere. The index never hosts community code.

Installing from Browse downloads the plugin's files (`plugin.json` and anything beside it, like `main.lua`) into a folder GitCat owns, then shows the [same review](#installing) as a file install. Listing implies no trust — entries are submitted pointers, not audited code.

- **GitHub only** — everything comes from `raw.githubusercontent.com` / `api.github.com`, even after redirects, and the index URL is fixed.
- **Plugins get no network of their own** — the fetching happens in GitCat's Rust core, out of their reach.

To list your own plugin, see that repo's `CONTRIBUTING.md` — a community entry is a small PR pointing at your repo.

## Installing

1. Click **Install from file…** and pick the plugin's `plugin.json` (not its folder) — or install from Browse.
2. GitCat validates the manifest and shows **what it runs**: every command's `run` template, every hook and its event, anything marked `mutates`, and the folder it loads from. Nothing is installed until you confirm.
3. The plugin is enabled and its commands appear in `⌘K` immediately.

Selecting an installed plugin shows the same view, so you can check later what you agreed to.

## Enabling, disabling, removing

- **Toggle** a plugin off to stop its commands and hooks at once — even in another open window, which may still *show* them until it reloads but reports the plugin disabled if you run one.
- **Remove** drops it from GitCat's registry; your `plugin.json` on disk is untouched.

Installed manifests are copied into `plugins.json` in GitCat's config directory. Don't hand-edit it; if it's ever corrupt, GitCat moves it aside and starts fresh.

| Platform | Path |
| --- | --- |
| macOS | `~/Library/Application Support/com.jiucheng.gitcat/plugins.json` |
| Linux | `~/.config/com.jiucheng.gitcat/plugins.json` (or `$XDG_CONFIG_HOME/…`) |
| Windows | `%APPDATA%\com.jiucheng.gitcat\plugins.json` |

## Trust

Shell commands run with your privileges; Luau handlers are sandboxed but still run git in your repo. Install only plugins you trust — see [Security & trust](/plugins#security-trust).
