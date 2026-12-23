import { expect, test, type Page } from "@playwright/test";

// This spec is about the invitation, so it starts without the shared answer
// from playwright.config.ts and sets its own date.
test.use({ storageState: { cookies: [], origins: [] } });

async function open(page: Page, date: string, settings: object = {}) {
  await page.clock.setFixedTime(new Date(date));
  await page.addInitScript(s => {
    if (!localStorage.getItem("gitcat.settings")) localStorage.setItem("gitcat.settings", s);
  }, JSON.stringify(settings));
  await page.goto("/");
  await skipSetup(page);
}
// Browser mode shows the first-run wizard on every load.
const skipSetup = (page: Page) => page.getByRole("button", { name: "Skip", exact: true }).click();
const theme = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));

test("Tama offers Christmas once, and Settings switches Appearance cleanly without a topbar theme button", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "2026-12-20T12:00:00", { themeMode: "light" });
  await expect(page.locator("#themeBtn")).toHaveCount(0);
  const invite = page.locator("#winterInvite"), figure = page.locator("#tamaNook");
  await expect(invite).toBeVisible();
  expect(await theme(page)).toBe("light");
  await expect(figure).toHaveAttribute("data-ready", "true");
  const pixels = () => figure.evaluate(el => (el as HTMLCanvasElement).toDataURL());
  const plain = await pixels();

  await page.locator("#winterYes").click();
  expect(await theme(page)).toBe("winter");
  await expect(invite).toBeHidden();
  await expect(page.locator("#winterSnow")).toBeAttached();
  await expect.poll(pixels).not.toBe(plain);

  await page.reload();
  await skipSetup(page);
  expect(await theme(page)).toBe("winter");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator("#cmdkInput")).toBeFocused();
  await page.locator("#cmdkInput").fill("Change Appearance");
  await page.keyboard.press("Enter");
  const appearance = page.locator("#appearanceSelect");
  await expect(appearance).toBeVisible();
  await expect(appearance).toBeFocused();
  await expect(appearance).toHaveValue("winter");
  await appearance.selectOption("light");
  expect(await theme(page)).toBe("light");
  await expect(page.locator("#winterSnow")).toHaveCount(0);
  await appearance.selectOption("winter");
  expect(await theme(page)).toBe("winter");
  await expect(page.locator("#winterSnow")).toBeAttached();
  await appearance.selectOption("light");
  await page.reload();
  await skipSetup(page);
  await expect(invite).toBeHidden();
  expect(await theme(page)).toBe("light");
});

test("declining keeps the theme and is remembered", async ({ page }) => {
  await open(page, "2027-01-05T12:00:00");
  await page.locator("#winterNo").click();
  await page.reload();
  await skipSetup(page);
  await expect(page.locator("#winterInvite")).toBeHidden();
  expect(await theme(page)).toBe("dark");
});

test("the season ends in a window left open, and nothing offers it afterwards", async ({ page }) => {
  await open(page, "2027-01-15T12:00:00", { themeMode: "winter" });
  expect(await theme(page)).toBe("winter");
  await page.clock.setFixedTime(new Date("2027-01-16T12:00:00"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect(await theme(page)).toBe("dark");
  await expect(page.locator("#winterSnow")).toHaveCount(0);
  await expect(page.locator("#winterInvite")).toBeHidden();
  await page.locator("#settingsBtn").click();
  await expect(page.locator('option[value="dark"]')).toBeAttached();
  await expect(page.locator('option[value="winter"]')).toHaveCount(0);
});
