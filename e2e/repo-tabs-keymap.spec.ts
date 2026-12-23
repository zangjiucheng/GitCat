import { test, expect } from "./fixtures/tauriMock";

test.beforeEach(async ({ page, repo }) => {
  repo.writeFile("README.md", "# keymap\n");
  repo.commit("Initial commit");
  await page.goto("/");
  await page.locator(".rt-dash").click();
  await page.locator(".rt-db-add").click();
  // The Dashboard tab stays up (search focused) until the repo has loaded.
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  await expect(page.locator(".rt-tab:not(.rt-dash)")).toHaveAttribute("aria-selected", "true");
});

test("tab shortcuts work from text fields, are claimed once, and close only the selected repo", async ({ page }) => {
  await page.locator("#refFilter").focus();
  await page.keyboard.press("Control+Alt+Digit0");
  await expect(page.locator(".rt-dash-pane")).toBeVisible();
  await page.keyboard.press("Control+Alt+Digit1");
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  await page.locator("#refFilter").focus();
  await page.keyboard.press("Control+Tab");
  await expect(page.locator(".rt-dash-pane")).toBeVisible();
  await page.keyboard.press("Control+Shift+Tab");
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  const count = await page.evaluate(() => (window as any).__keymap.dump().fires["tabs.next"]);
  expect(count).toBe(1);
  await page.keyboard.press("Control+Shift+w");
  await expect(page.locator(".rt-tab:not(.rt-dash)")).toHaveCount(0);
  await expect(page.locator(".rt-dash-pane")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__keymapDoubleFire)).toEqual([]);
});

test("dialogs and palette keep tab switching out of the covered repository", async ({ page }) => {
  await page.locator("#gotoHeadBtn").focus();
  await page.keyboard.press("Control+,");
  await expect(page.locator(".modal.settings")).toBeVisible();
  await page.keyboard.press("Control+Tab");
  await page.keyboard.press("Control+Shift+w");
  await expect(page.locator(".rt-tab:not(.rt-dash)")).toHaveCount(1);
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await expect(page.locator("#cmdkInput")).toBeFocused();
  await page.keyboard.press("Control+Tab");
  await expect(page.locator("#cmdkInput")).toBeFocused();
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
});

test("an open context menu keeps tab switching out of the covered repository", async ({ page }) => {
  await page.locator(".rt-tab:not(.rt-dash)").click({ button: "right" });
  await expect(page.locator(".ctxmenu")).toBeVisible();

  // The shared context menu is a click catcher, not a scrim, and pushes no
  // keymap scope. The noPopoverOpen guard has to cover .ctxmenu-backdrop or
  // these chords both switch the repository behind the menu and leave it up.
  await page.keyboard.press("Control+Tab");
  await page.keyboard.press("Control+Shift+w");
  await expect(page.locator(".rt-tab:not(.rt-dash)")).toHaveCount(1);
  await expect(page.locator(".rt-tab:not(.rt-dash)")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  await expect(page.locator(".ctxmenu")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.locator(".ctxmenu")).toHaveCount(0);
});

test("tab bindings stand aside in a terminal scope and in diff-only windows", async ({ page }) => {
  const result = await page.evaluate(() => {
    const keymap = (window as any).__keymap;
    const press = () => keymap.handle(new KeyboardEvent("keydown", { key: "Tab", code: "Tab", ctrlKey: true }));
    const terminal = keymap.pushScope("terminal", { restoreFocus: false });
    const inTerminal = press();
    terminal.release();
    document.body.classList.add("diff-only");
    const inDiff = press();
    document.body.classList.remove("diff-only");
    const mixed = keymap.handle(new KeyboardEvent("keydown", { key: "Tab", code: "Tab", ctrlKey: true, metaKey: true }));
    return { inTerminal, inDiff, mixed };
  });
  expect(result).toEqual({ inTerminal: false, inDiff: false, mixed: false });
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
});

test("the generated help and tooltips expose repository shortcuts", async ({ page }) => {
  await expect(page.locator(".rt-add")).toHaveAttribute("title", /(?:⌘T|Ctrl\+T)/);
  await expect(page.locator(".rt-close")).toHaveAttribute("title", /(?:⌘⇧W|Ctrl\+Shift\+W)/);
  await page.locator("#cv").focus();
  await page.keyboard.press("?");
  const help = page.locator("#vimNavHelpScrim");
  await expect(help).toHaveClass(/\bon\b/);
  await expect(help).toContainText("Next repository tab");
  await expect(help).toContainText("Close repository tab");
});
