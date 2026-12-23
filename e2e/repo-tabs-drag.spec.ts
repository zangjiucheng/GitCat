import { test, expect, type Page } from "@playwright/test";

// Design mode (plain browser, no Tauri mock): repotabs.svelte.ts seeds three
// demo tabs — gitcat, realm-ui, realm-pms. This drives the REAL pointer path
// (tabdrag.svelte.ts) with real mouse events, the thing the old HTML5
// drag-and-drop could never do inside Tauri. Dragging between windows needs
// the backend and several processes, so it is a manual check (see the PR).

const names = (page: Page) => page.locator(".rt-scroll > .rt-tab .rt-name").allTextContents();

async function centerOf(page: Page, name: string) {
  const box = await page.locator(".rt-scroll > .rt-tab", { hasText: name }).boundingBox();
  if (!box) throw new Error(`no tab ${name}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  // Design mode opens the setup wizard at boot unconditionally; Escape is its
  // "Skip" (same as sidebar-jump-design.spec.ts).
  const wizard = page.locator("#setupWizardScrim");
  await expect(wizard).toHaveClass(/\bon\b/);
  await page.keyboard.press("Escape");
  await expect(wizard).not.toHaveClass(/\bon\b/);
  // ...and wait out its fade: a closing scrim still takes pointer events.
  await expect(wizard).toBeHidden();
  await expect(page.locator(".rt-scroll > .rt-tab")).toHaveCount(3);
  expect(await names(page)).toEqual(["gitcat", "realm-ui", "realm-pms"]);
});

test("dragging a tab past its neighbours reorders it, with a gap marker while dragging", async ({ page }) => {
  const from = await centerOf(page, "gitcat");
  const last = await centerOf(page, "realm-pms");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y, { steps: 2 });
  await expect(page.locator(".rt-tab.dragging")).toHaveText(/gitcat/);
  await page.mouse.move(last.box.x + last.box.width - 4, from.y, { steps: 8 });
  // Marker after the last tab.
  await expect(page.locator(".rt-tab.drop-after")).toHaveText(/realm-pms/);
  await page.mouse.up();
  expect(await names(page)).toEqual(["realm-ui", "realm-pms", "gitcat"]);
  await expect(page.locator(".rt-tab.dragging, .rt-tab.drop-before, .rt-tab.drop-after")).toHaveCount(0);
});

test("a drag does not also select the tab, but a plain click still does", async ({ page }) => {
  const active = page.locator(".rt-scroll > .rt-tab.active .rt-name");
  await expect(active).toHaveText("gitcat");
  const ui = await centerOf(page, "realm-ui");
  const first = await centerOf(page, "gitcat");
  await page.mouse.move(ui.x, ui.y);
  await page.mouse.down();
  await page.mouse.move(first.box.x + 4, ui.y, { steps: 8 });
  await page.mouse.up();
  expect(await names(page)).toEqual(["realm-ui", "gitcat", "realm-pms"]);
  await expect(active).toHaveText("gitcat");

  await page.locator(".rt-scroll > .rt-tab", { hasText: "realm-pms" }).click();
  await expect(active).toHaveText("realm-pms");
});

test("releasing away from the tab bar, or pressing Escape, cancels", async ({ page }) => {
  const from = await centerOf(page, "gitcat");
  const last = await centerOf(page, "realm-pms");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(last.x + 20, from.y, { steps: 6 });
  await page.mouse.move(last.x + 20, 400, { steps: 4 });
  await expect(page.locator(".rt-tab.detached")).toHaveCount(1);
  await page.mouse.up();
  expect(await names(page)).toEqual(["gitcat", "realm-ui", "realm-pms"]);

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(last.x + 20, from.y, { steps: 6 });
  await expect(page.locator(".rt-tab.drop-after")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".rt-tab.dragging")).toHaveCount(0);
  await page.mouse.up();
  expect(await names(page)).toEqual(["gitcat", "realm-ui", "realm-pms"]);
});

test("the close button and the pinned Dashboard tab do not start a drag", async ({ page }) => {
  const dash = page.locator(".rt-dash");
  const box = (await dash.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + box.height / 2, { steps: 6 });
  await expect(page.locator(".rt-tab.dragging")).toHaveCount(0);
  await page.mouse.up();
  expect(await names(page)).toEqual(["gitcat", "realm-ui", "realm-pms"]);

  const close = (await page.locator(".rt-tab.active .rt-close").boundingBox())!;
  await page.mouse.move(close.x + close.width / 2, close.y + close.height / 2);
  await page.mouse.down();
  await page.mouse.move(close.x + 300, close.y + close.height / 2, { steps: 6 });
  await expect(page.locator(".rt-tab.dragging")).toHaveCount(0);
  await page.mouse.up();
  expect(await names(page)).toEqual(["gitcat", "realm-ui", "realm-pms"]);
});
