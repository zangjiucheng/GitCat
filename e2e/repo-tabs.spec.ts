import { test, expect } from "./fixtures/tauriMock";

test("opening, Dashboard navigation and closing the final repository tab", async ({ page, repo }) => {
  repo.writeFile("README.md", "# tabs\n");
  repo.commit("Initial commit");
  await page.goto("/");
  await page.locator(".rt-dash").click();
  await page.locator(".rt-db-add").click();
  // The Dashboard tab stays up (search focused) until the repo has loaded.
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);

  const tabs = page.getByRole("tablist", { name: "Open repositories" });
  const repository = tabs.locator(".rt-tab:not(.rt-dash)");
  await expect(repository).toHaveCount(1);
  await expect(repository).toHaveAttribute("aria-selected", "true");
  await expect(repository.locator(".rt-branch")).toHaveText("main");

  await tabs.locator(".rt-dash").click();
  const dashboard = page.locator(".rt-dash-pane");
  await expect(dashboard).toBeVisible();
  await expect(dashboard.locator(".rt-open-chip")).toHaveText("Open");
  await page.keyboard.press("Control+Digit1");
  await expect(page.locator("#cv")).not.toBeFocused();
  await dashboard.getByRole("button", { name: "Switch to tab" }).click();
  await expect(dashboard).toHaveCount(0);
  await expect(repository).toHaveAttribute("aria-selected", "true");
  await expect(repository).toHaveCount(1);

  await repository.getByRole("button", { name: /^Close / }).click();
  await expect(repository).toHaveCount(0);
  await expect(dashboard).toBeVisible();
  await page.reload();
  await expect(dashboard).toBeVisible();
  await expect(repository).toHaveCount(0);
});

test("restores the repository tab after reload and cycles via Ctrl+Tab", async ({ page, repo }) => {
  repo.writeFile("README.md", "# restore\n");
  repo.commit("Initial commit");
  await page.goto("/");
  await page.locator(".rt-dash").click();
  await page.locator(".rt-db-add").click();
  // The Dashboard tab stays up (search focused) until the repo has loaded.
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  const repository = page.locator(".rt-tab:not(.rt-dash)");
  await expect(repository).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(repository).toHaveCount(1);
  await expect(repository).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#cntLocal")).toHaveText("1");
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Control+Tab");
  await expect(page.locator(".rt-dash-pane")).toBeVisible();
  await page.keyboard.press("Control+Shift+Tab");
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  await expect(repository).toHaveAttribute("aria-selected", "true");
});

test("the tab menu offers Move Tab to New Window, but not for the window's only tab", async ({ page, repo }) => {
  repo.writeFile("README.md", "# move\n");
  repo.commit("Initial commit");
  await page.goto("/");
  await page.locator(".rt-dash").click();
  await page.locator(".rt-db-add").click();
  // The Dashboard tab stays up (search focused) until the repo has loaded.
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  const tab = page.locator(".rt-tab:not(.rt-dash)");
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await tab.click({ button: "right" });
  const item = page.locator(".ctxmenu .ctxmenu-item", { hasText: "Move Tab to New Window" });
  await expect(item).toBeVisible();
  // One repository: popping it out would only reopen it elsewhere and leave
  // this window empty.
  await expect(item).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ctxmenu")).toHaveCount(0);
});
