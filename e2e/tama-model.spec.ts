import { expect, test } from "@playwright/test";

test("Tama renders once, turns on demand and stays still through status changes", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.draws = 0;
    const original = WebGL2RenderingContext.prototype.drawElements;
    WebGL2RenderingContext.prototype.drawElements = function (...args) {
      w.draws++;
      return original.apply(this, args);
    };
  });
  const meshes: string[] = [];
  page.on("request", r => { if (r.url().endsWith("Tama.glb")) meshes.push(r.url()); });
  await page.goto("/");
  const figure = page.locator("#tamaNook");
  await expect(figure).toHaveAttribute("data-ready", "true");
  await expect(page.locator("#toastLine")).toContainText("Safety Manager armed");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  const start = await figure.evaluate(el => (el as HTMLCanvasElement).toDataURL());
  await expect(page.locator("#sprite")).toBeHidden();
  const draws = () => page.evaluate(() => (window as any).draws);
  const before = await draws();
  expect(before).toBe(1);
  await page.evaluate(async () => {
    const bridge = await import(/* @vite-ignore */ "/src/legacy/bridge.ts");
    bridge.tama.set("celebrate");
    bridge.tama.say("Saved");
  });
  await expect(page.locator("#toastLine")).toContainText("Saved");
  await page.mouse.move(250, 240);
  await page.waitForTimeout(300);
  expect(await draws()).toBe(before);
  await figure.press("ArrowRight");
  await expect(figure).toHaveAttribute("aria-valuenow", "2");
  expect(await draws()).toBe(before + 1);
  expect(await figure.evaluate(el => (el as HTMLCanvasElement).toDataURL())).not.toBe(start);
  await figure.hover();
  await page.mouse.down();
  await page.mouse.move(260, 300);
  await page.mouse.up();
  await expect(figure).not.toHaveAttribute("aria-valuenow", "2");
  const afterDrag = await draws();
  await figure.press("Home");
  await expect(figure).toHaveAttribute("aria-valuenow", "-8");
  await figure.click({ clickCount: 7 });
  const gallery = page.locator(".model-preview canvas");
  await expect(gallery).toHaveAttribute("data-ready", "true");

  expect(await draws()).toBe(afterDrag);
  await gallery.press("ArrowRight");
  await expect(gallery).toHaveAttribute("aria-valuenow", "2");
  await page.keyboard.press("Escape");
  await expect(gallery).toBeHidden();
  expect(meshes).toHaveLength(1);
});

for (const settings of [{ tamaEnabled: false }, { tamaSkinPluginId: "builtin:classic" }]) {
  test(`hidden and classic modes skip model loading: ${JSON.stringify(settings)}`, async ({ page }) => {
    await page.addInitScript(s => localStorage.setItem("gitcat.settings", JSON.stringify(s)), settings);
    const requests: string[] = [];
    page.on("request", r => { if (r.url().endsWith("Tama.glb")) requests.push(r.url()); });
    await page.goto("/");
    await expect(page.locator("#tamaNook")).toBeHidden();
    await expect(page.locator("#sprite")).toBeVisible({ visible: !!settings.tamaSkinPluginId });
    await expect(page.locator("#telemetry")).toBeVisible();
    expect(requests).toEqual([]);
  });
}

test("WebGL unavailable leaves the static 3D render in place", async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind: string, options?: any) {
      if (kind === "webgl2") return null;
      return original.call(this, kind, options);
    } as typeof original;
  });
  await page.goto("/");
  const figure = page.locator("#tamaNook");
  await expect(figure).toBeVisible();
  await expect(figure).toHaveAttribute("role", "img");
  await expect(figure).toHaveCSS("background-image", /portrait.webp/);
  await expect(figure).not.toHaveAttribute("data-ready", "true");
});

test("Settings can switch 3D, classic portraits and hidden mode without a restart", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Control+,");
  await page.getByRole("tab", { name: "Tama" }).click();
  const skin = page.locator(".settings select").filter({ has: page.locator('option[value="builtin:classic"]') });
  await skin.selectOption("builtin:classic");
  await expect(page.locator("#tamaNook")).toBeHidden();
  await expect(page.locator("#sprite")).toBeVisible();
  await skin.selectOption("");
  await expect(page.locator("#tamaNook")).toBeVisible();
  await expect(page.locator("#sprite")).toBeHidden();
  await page.getByRole("checkbox", { name: "Show Tama" }).uncheck();
  await expect(page.locator("#tamaNook")).toBeHidden();
  await expect(page.locator("#telemetry")).toBeVisible();
});
