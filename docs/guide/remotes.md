---
description: Syncing with remotes in GitCat — fetch, pull (merge or rebase), push, managing remotes, and the two safe kinds of force push.
---

# Syncing with remotes

- **Fetch / Pull / Push** — from the top bar or the **Repository** menu. Pull follows your upstream and asks **merge or rebase** every time; it never picks for you.
- **Manage Remotes** (**Tools ▸ Manage Remotes**) — add, edit, rename and remove remotes without touching `.git/config`.
- **Force push** — choose **force-with-lease** (refuses if the remote moved since your last fetch) or a raw **override**; both need a typed confirmation.
- **Auto-fetch** — an optional background `git fetch --all --prune` on a timer, so ahead/behind counts stay current. Off by default; turn it on in [Settings](/guide/settings).
- **Authentication** — GitCat runs your system `git`, so your credential helper, SSH agent and config just work.

## Choosing a push destination

**Push to…** — from the arrow beside the Push button, or a branch's sidebar menu — pushes any branch, not just the current one. Pick the remote and leave the branch field blank to push under the local name (local `main` to `gitea` updates `gitea/main`); type a name to push somewhere else. An existing upstream is left unchanged.

## A local SSH remote works in Terminal but fails in GitCat

On macOS, check **System Settings ▸ Privacy & Security ▸ Local Network** and allow GitCat, then reopen it; also check the network or VPN is reachable. "No route to host" happens before SSH authentication, so new keys won't fix it. Builds too old to include the Local Network permission description never appear in that list — update first.
