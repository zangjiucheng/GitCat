---
description: Cherry-pick, merge, revert and rebase in GitCat — drag-and-drop and right-click, merge strategies, the interactive rebase planner, and the 3-way conflict resolver.
---

# Cherry-pick, merge, revert & rebase

All of these are [snapshotted first](/guide/undo-safety), so `⌘Z` undoes the whole operation.

- **Cherry-pick** — shift-drag a commit onto `HEAD`, or right-click ▸ **Cherry-pick**. Optionally record the origin (`-x`; the default is in [Settings](/guide/settings)).
- **Merge** — drag a branch onto yours, or right-click ▸ **Merge**. Choose **squash**, or a fast-forward mode: **auto**, **no-ff** (always a merge commit) or **ff-only** (refuses unless it can fast-forward).
- **Revert** — right-click ▸ **Revert**.
- **Merge commits** — cherry-picking or reverting one asks which parent is the mainline.

## Rebasing

- **Linear rebase** onto any branch, working through conflicts commit by commit, with the option to skip one.
- **Interactive rebase** — a drag-to-reorder planner (pick / edit / squash / fixup / drop) you arrange *before* anything touches your history.

## Resolving conflicts

Whenever a cherry-pick, merge, revert, rebase or patch apply doesn't apply cleanly, the same **3-way resolver** opens, with hunk-level resolution, so you're never left half-way. **Rerere** remembers resolutions (see [History & recovery tools](/guide/history-tools)), and you can hand a conflict to your own [merge tool](/guide/terminal-tools).

### AI suggestions (optional)

The resolver can ask a language model how to merge one conflict. It's **off until you enable it** in **Settings ▸ AI**.

- **Providers** — **Anthropic (Claude)**, with an API key; default model `claude-opus-5-5`. Or **OpenAI-compatible**, including local runners like Ollama or LM Studio so code never leaves your machine; default endpoint `http://localhost:11434/v1`.
- **What's sent** — pressing ✨ **Suggest** sends only that conflict: the file path, both sides, the common ancestor, and about 40 unchanged lines either side.
- **What you get** — a draft in the conflict's text box with a one-line explanation, just like **Use ours** / **Use theirs**: edit it, or **Undo suggestion**. Nothing is written until **Save resolution**.
- **The key** is stored in GitCat's settings folder and never shown again. It belongs to one provider; switching provider removes it. Without a saved key, GitCat uses `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` — but only for `api.anthropic.com` or `api.openai.com` itself. A key is never sent over plain `http://` except to `localhost`.
