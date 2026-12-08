---
description: Syncing with remotes in GitCat — fetch, pull (merge or rebase), push, managing remotes, and the two safe kinds of force push.
---

# Syncing with remotes

Fetching, pulling, and pushing — and doing the risky remote operations safely.

::: info This page is being expanded
The full walkthrough is on its way. Here's the outline of what it covers; the [Features](/features) list has the short version in the meantime.
:::

## What this page will cover

- **Fetch / Pull / Push** from the top bar or the native **Repository** menu.
- **Pull asks merge or rebase explicitly** — it never silently picks a strategy behind your back, and follows your configured upstream automatically.
- **Pushing a non-current branch**, or pushing to a differently-named remote branch, right from the sidebar.
- **Manage Remotes** — add, edit, rename, and remove remotes from a dialog instead of hand-editing `.git/config` (**Tools ▸ Manage Remotes**).
- **Force push, made safe** — the explicit choice between **force-with-lease** (refuses if the remote moved since your last fetch) and a raw **override**, both behind a typed danger-confirm.
- **Auto-fetch** — an optional background `git fetch --all --prune` on a timer, so ahead/behind counts stay current (opt-in, in [Settings](/guide/settings)).

## Choosing a push destination

Open **Push to…** from the arrow beside the topbar Push button, or from a branch's sidebar menu. Select the remote and leave the branch field blank to push under the local branch's name. For example, pushing local `main` to `gitea` with a blank field updates `gitea/main`. Enter a branch name only to use a different destination. An existing upstream remains unchanged.

## A local SSH remote works in Terminal but fails in GitCat

On macOS, check **System Settings ▸ Privacy & Security ▸ Local Network** for GitCat. Enable access if it is disabled, then reopen the app. Also check that the remote's network or VPN is reachable. A “No route to host” error occurs before SSH authentication, so replacing SSH keys does not resolve that connection failure.

GitCat's macOS bundle includes a Local Network permission description. If an older build never appears in the permission list, update to a build containing that description before retrying. The app uses your existing SSH configuration and keys.
