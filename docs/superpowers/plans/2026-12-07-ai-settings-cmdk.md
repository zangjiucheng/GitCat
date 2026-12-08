# ⌘K entry for AI conflict suggestions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ⌘K action "AI conflict suggestions…" that opens Settings on the AI tab.

**Architecture:** One new entry in the ⌘K action table next to `settings`; it calls the existing `settingsCtrl.show()` then `settingsCtrl.setActiveTab("ai")`.

**Tech Stack:** Svelte 5 runes, vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-ai-settings-cmdk-design.md`

## Global Constraints
- Branch `feat/cmdk-ai-settings` off `dev`; PR into `dev`.
- en is the source of truth for copy; zh and ko get translations in the same commit.
- No keyboard shortcut for this entry.

## Review Focus
- Typing "llm", "ai", "claude" or "ollama" in ⌘K → this entry is listed (it must not lose to an unrelated hint match on "ai" inside some other word; check the ranking test).
- Running it while Settings is already open on another tab → it switches to AI (show() resets to "general", so setActiveTab must come after).

---

### Task 1: ⌘K "AI conflict suggestions…" entry

**Files:**
- Modify: `src/islands/cmdk/cmdk.svelte.ts` (action table, right after the `settings` entry, ~line 318)
- Modify: `src/i18n/locales/{en,zh,ko}/cmdk.ts`
- Test: `src/islands/cmdk/cmdk.svelte.test.ts`

**Interfaces:**
- Consumes: `settingsCtrl.show(repo: string | null)`, `settingsCtrl.setActiveTab(tab: SettingsTab)` from `src/islands/settings/settings.svelte.ts`.
- Produces: action id `"ai-settings"`; i18n keys `cmdk.ai_settings`, `cmdk.ai_settings_h`.

- [ ] **Step 1: Write the failing tests** in `cmdk.svelte.test.ts` (new `describe("ai settings entry")`, using the file's existing `resetCmdk()` / `labels()` helpers):

```ts
it.each(["llm", "ai", "claude", "ollama"])("lists the AI settings entry for %s", (q) => {
  cmdkCtrl.filter(q);
  expect(cmdkCtrl.results.some((r: any) => r.id === "ai-settings")).toBe(true);
});
it("opens Settings on the AI tab", () => {
  settingsCtrl.activeTab = "tama";
  const entry = cmdkCtrl.results.find((r: any) => r.id === "ai-settings") as any;
  entry.run();
  expect(settingsCtrl.open).toBe(true);
  expect(settingsCtrl.activeTab).toBe("ai");
});
it("has no shortcut badge", () => { /* byId.get("ai-settings")?.shortcut toBeUndefined */ });
```

- [ ] **Step 2: Run** `pnpm vitest run src/islands/cmdk/cmdk.svelte.test.ts` — expect the new tests to FAIL (no such id).

- [ ] **Step 3: Implement.** Add `{ type: "action", id: "ai-settings", label: t("cmdk.ai_settings"), hint: t("cmdk.ai_settings_h"), run: () => { settingsCtrl.show(bridge.CUR_REPO as unknown as string); settingsCtrl.setActiveTab("ai"); } }`. If `settingsCtrl.show` doesn't set `open = true` itself, check how the existing `settings` entry opens the modal and do the same.
  Copy (en): `ai_settings: "AI conflict suggestions…"`, `ai_settings_h: "LLM provider, model and API key for the resolver's Suggest button — Claude, Ollama, LM Studio"`. zh: `"AI 冲突建议…"` / `"冲突解决器「建议」按钮用的 LLM 提供方、模型和 API key — Claude、Ollama、LM Studio"`. ko: translate the same.

- [ ] **Step 4: Run** the cmdk test file and the whole suite `pnpm test` — all PASS (the "action ranking" and shortcut-badge tests must still pass).

- [ ] **Step 5: Commit** `feat(cmdk): open Settings → AI from ⌘K ("AI conflict suggestions…")`.
