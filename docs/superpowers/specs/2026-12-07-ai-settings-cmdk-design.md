# ⌘K entry for AI conflict suggestions — design (small change)

## Intent
The LLM Resolver (PR #251) is configured in **Settings → AI**, but nothing
leads there. ⌘K only has a generic "Settings" entry whose hint never mentions
AI, so searching "AI" / "LLM" finds nothing. The user went looking in ⌘K and
concluded there was no setup. Make it findable from ⌘K.

## Goals
- A ⌘K command "AI conflict suggestions…" that opens Settings directly on the
  AI tab.
- It matches "AI", "LLM", "Claude", "Ollama", "conflict", "resolve" (en; zh/ko
  get their own label + hint words).

## Non-goals
- No change to the resolver itself, the provider list, or how the key is stored.
- The "Set up AI suggestions" link inside the resolver was offered and not
  chosen; leave it out.

## Approaches
Only one sensible way: a new ⌘K entry next to the existing `settings` entry in
`src/islands/cmdk/cmdk.svelte.ts` that calls `settingsCtrl.show(repo)` then
`settingsCtrl.setActiveTab("ai")` (`show()` resets the tab to "general", so
order matters). Chosen by the user.

## Details
- Label/hint keys in `src/i18n/locales/{en,zh,ko}/cmdk.ts`; the hint carries the
  search words (en: "Provider, model and API key for the resolver's Suggest
  button — Claude, Ollama, LM Studio"). en is the source of truth per the i18n
  policy; zh/ko translated.
- No keyboard shortcut (none requested). If the keymap registry requires every
  ⌘K command id to be declared, declare it without an accelerator.
- Test: a cmdk unit test that the entry exists, matches "llm"/"ai", and running
  it leaves `settingsCtrl.open === true && activeTab === "ai"`.
