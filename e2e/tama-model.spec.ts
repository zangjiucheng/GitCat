import { expect, test } from "@playwright/test";

test("Tama shares the colour and outline passes and reuses them for status hints", async ({ page }) => {
  // Isolate the two explicit draws from random blinks and breath samples.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const w = window as any;
    w.draws = [];
    const original = WebGL2RenderingContext.prototype.drawElements;
    WebGL2RenderingContext.prototype.drawElements = function (...args) {
      w.draws.push({ indices: args[1], hull: this.isEnabled(this.CULL_FACE) && this.getParameter(this.CULL_FACE_MODE) === this.FRONT });
      return original.apply(this, args);
    };
  });
  await page.goto("/");
  const figure = page.locator("#tamaNook");
  await expect(figure).toHaveAttribute("data-ready", "true");
  await expect(page.locator("#toastLine")).toContainText("Safety Manager armed");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  const start = await figure.evaluate(el => (el as HTMLCanvasElement).toDataURL());
  await expect(page.locator("#sprite")).toBeHidden();
  const draws = () => page.evaluate(() => (window as any).draws.length);
  const before = await draws();
  expect(before).toBe(2);
  const [colour, outline] = await page.evaluate(() => (window as any).draws);
  expect(colour.hull).toBe(false);
  expect(outline.hull).toBe(true);
  expect(outline.indices).toBeGreaterThan(0);
  expect(outline.indices).toBeLessThan(colour.indices);
  await page.evaluate(async () => {
    const bridge = await import(/* @vite-ignore */ "/src/legacy/bridge.ts");
    bridge.tama.set("hint");
    bridge.tama.say("Saved");
  });
  await expect(page.locator("#toastLine")).toContainText("Saved");
  await page.mouse.move(250, 240);
  await page.waitForTimeout(300);
  expect(await draws()).toBe(before);
  await figure.press("ArrowRight");
  await expect(figure).toHaveAttribute("aria-valuenow", "2");
  expect(await draws()).toBe(before + 2);
  expect(await figure.evaluate(el => (el as HTMLCanvasElement).toDataURL())).not.toBe(start);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.down("Shift");
  await figure.hover();
  await page.mouse.down();
  await page.mouse.move(260, 300);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(figure).not.toHaveAttribute("aria-valuenow", "2");

  await figure.press("Home");
  await expect(figure).toHaveAttribute("aria-valuenow", "-8");
});

test("the gallery shares the sidebar mesh and preserves rotation across expressions", async ({ page }) => {
  // Check the eight rendered poses without competing with intermediate
  // animation frames on software WebGL. Motion is exercised separately.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const meshes: string[] = [];
  page.on("request", r => { if (r.url().endsWith("Tama.glb")) meshes.push(r.url()); });
  await page.goto("/");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  const figure = page.locator("#tamaNook");
  await expect(figure).toHaveAttribute("data-ready", "true");
  await figure.click({ clickCount: 7 });
  const gallery = page.locator(".model-preview canvas");
  await expect(gallery).toHaveAttribute("data-ready", "true");

  await expect(gallery).toHaveAttribute("data-reaction", "rest");
  await gallery.press("ArrowRight");
  await expect(gallery).toHaveAttribute("aria-valuenow", "2");
  const controls = page.locator(".model-preview .expressions");
  for (const [label, pose] of [["Hello","greeting"],["Thinking","thinking"],["Working","working"],
    ["Success","cheer"],["Warning","concern"],["Sleep","sleep"],["Detective","inspect"],["Idle","rest"]]) {
    await controls.getByRole("button", { name: label, exact: true }).click();
    await expect(gallery).toHaveAttribute("data-reaction", pose);
    await expect(gallery).toHaveAttribute("aria-valuenow", "2");
  }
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

test("window-wide gaze settles after movement and respects reduced motion", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#toastLine")).toContainText("Safety Manager armed");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  const figure = page.locator("#tamaNook");
  await expect(figure).toHaveAttribute("data-ready", "true");
  await page.mouse.move(1050, 130);
  await expect(figure).toHaveAttribute("data-reaction", "watch");
  await page.mouse.move(850, 570, { steps: 8 });
  await expect(figure).toHaveAttribute("aria-valuenow", "-8");
  await expect(figure).toHaveAttribute("data-reaction", "rest");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.mouse.move(1000, 120);
  await page.waitForTimeout(150);
  await expect(figure).toHaveAttribute("data-reaction", "rest");
});

test("nearby pointer, pet, wink and git operation priority", async ({ page }) => {
  await page.goto("/");
  // The demo queues a startup hint that resets the portrait to rest.
  // Let it land before injecting the sequence of Git operations.
  await expect(page.locator("#toastLine")).toContainText("Safety Manager armed");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  const figure = page.locator("#tamaNook");
  await expect(figure).toHaveAttribute("data-ready", "true");
  await figure.hover({ position: { x: 22, y: 24 } });
  await expect(figure).toHaveAttribute("data-reaction", "watch");
  await figure.click({ position: { x: 30, y: 14 } });
  await expect(figure).toHaveAttribute("data-reaction", "pet");
  await figure.click({ position: { x: 40, y: 54 } });
  await expect(figure).toHaveAttribute("data-reaction", "wink");
  await figure.click({ position: { x: 33, y: 78 } });
  await expect(figure).toHaveAttribute("data-reaction", "inspect");
  for (const [status, expected] of [["thinking","thinking"],["syncing","working"],["danger","concern"],["celebrate","cheer"],["sleep","sleep"],["greeting","greeting"],["idle","rest"]]) {
    await page.evaluate(async state => {
      const bridge = await import(/* @vite-ignore */ "/src/legacy/bridge.ts");
      bridge.tama.set(state);
    }, status);
    await expect(figure).toHaveAttribute("data-reaction", expected);
  }
});

test("Tama visits a visible commit without intercepting graph input", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.locator("#tamaNook")).toHaveAttribute("data-ready", "true");
  // The click can take longer than a whole walk on software WebGL.
  // Hold each phase until its assertions have run, then skip to arrival.
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  const walkMs = 4000; // walk() caps the longest trip at 3800 ms.
  const visit = page.locator("#tamaVisit");
  await visit.click();
  const trip = page.locator(".tama-trip");
  await expect(trip).toHaveAttribute("data-phase","approach");
  await page.clock.fastForward(walkMs);
  await expect(trip).toHaveAttribute("data-phase","inspect");
  await expect(trip).toHaveCSS("pointer-events","none");
  await expect(trip.locator("strong")).not.toBeEmpty();
  await expect(trip.locator("span")).toHaveText(/[a-f0-9]+ · .+/i);
  await page.mouse.move(520, 250);
  await page.mouse.wheel(0, 180);
  await expect(trip).toHaveCount(1);
  await page.clock.fastForward(3000);
  await expect(trip).toHaveAttribute("data-phase", "rest");
  await expect(visit).toHaveAccessibleName("Call Tama home");
  await visit.click();
  await expect(trip).toHaveAttribute("data-phase","return");
  await page.clock.fastForward(walkMs);
  await expect(trip).toHaveCount(0);
});

test("carry from home, re-grab, resize and recall across the window", async ({page}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  const home = page.locator("#tamaNook"), trip = page.locator(".tama-trip");
  await expect(home).toHaveAttribute("data-ready", "true");
  await home.hover();
  await page.mouse.down();
  await page.mouse.move(970, 290, {steps: 6});
  await expect(trip).toHaveAttribute("data-phase","carry");
  await page.mouse.up();
  await expect(trip).toHaveAttribute("data-phase","rest");
  await expect(home).toHaveAttribute("aria-valuenow","-8");
  const cat = trip.locator("canvas");
  expect((await cat.boundingBox())!.x).toBeGreaterThan(870);
  await cat.hover();
  await page.mouse.down();
  await page.mouse.move(1279, 719);
  await page.mouse.up();
  await page.setViewportSize({width:960,height:640});
  await expect.poll(async () => (await cat.boundingBox())!.x).toBeLessThanOrEqual(873);
  await cat.click();
  await expect(trip).toHaveAttribute("data-phase","pet");
  await expect(page.locator("#tamaVisit .tama-house")).toBeVisible();
  await cat.dblclick();
  await expect(trip).toHaveAttribute("data-phase","return");
  await expect(trip).toHaveCount(0);
  await expect(home).toHaveCSS("opacity","1");
});

test("reduced motion keeps manual inspection stationary and idle visits can be disabled", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await page.keyboard.press("Control+,");
  await page.getByRole("tab", { name: "Tama" }).click();
  await page.getByRole("checkbox", { name: /Let Tama explore/ }).uncheck();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("gitcat.settings")!).tamaVisits)).toBe(false);
  await page.keyboard.press("Escape");
  await page.locator("#tamaVisit").click();
  const trip = page.locator(".tama-trip");
  await expect(trip).toHaveAttribute("data-phase", "inspect");
  await page.keyboard.press("Escape");
  await expect(trip).toHaveCount(0);
});

test("Tama explores even with recent pointer activity, and can be caught mid-walk", async ({ page }) => {
  const start = new Date("2026-01-01T12:00:00Z");
  await page.clock.install({ time: start });
  await page.goto("/");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.locator("#tamaNook")).toHaveAttribute("data-ready", "true");
  await page.mouse.move(500, 200);
  // Freeze between strides so the model cannot walk out from under the test pointer.
  await page.clock.pauseAt(new Date(start.getTime()+20100));
  await page.clock.runFor(300);
  const trip = page.locator(".tama-trip");
  await expect(trip).toHaveAttribute("data-phase", "approach");
  await page.mouse.move(490, 190);
  const bounds = (await trip.locator("canvas").boundingBox())!;
  await page.mouse.move(bounds.x+43, bounds.y+55);
  await page.mouse.down();
  await page.mouse.move(630, 310);
  await expect(trip).toHaveAttribute("data-phase", "carry");
  await page.mouse.up();
  await expect(trip).toHaveAttribute("data-phase", "rest");
  await page.mouse.move(310, 200);
  await page.clock.fastForward(6000);
  await expect(trip).toHaveAttribute("data-phase", "rest");
});

test("thinking moves, releases the 3D pose and cannot resurrect after completion", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#toastLine")).toContainText("Safety Manager armed");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  const figure = page.locator("#tamaNook");
  const state = (name: string) => page.evaluate(async s => {
    const bridge = await import(/* @vite-ignore */ "/src/legacy/bridge.ts");
    bridge.tama.set(s);
  }, name);
  await state("thinking");
  await expect(figure).toHaveAttribute("data-reaction", "thinking");
  const pixels = () => figure.evaluate(c => (c as HTMLCanvasElement).toDataURL());
  await page.waitForTimeout(600);
  const first = await pixels();
  await expect.poll(pixels).not.toBe(first);
  await expect(figure).toHaveAttribute("data-reaction", "rest", { timeout: 6000 });
  await expect(page.locator("#nook")).toHaveAttribute("data-state", "thinking");
  await state("thinking");
  await state("curious");
  await expect(page.locator("#nook")).toHaveAttribute("data-state", "idle", { timeout: 6500 });
  await expect(figure).toHaveAttribute("data-reaction", "rest");
});
