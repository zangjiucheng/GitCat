import { test, expect } from "@playwright/test";

// The Settings recorder for the system-wide summon hotkey, in design mode (no
// backend: the controller keeps the chord locally). What only a real browser
// can show is the keyboard routing: the keymap dispatcher sees every key at
// window CAPTURE, before the recorder, so Escape while recording must cancel
// the recording and leave Settings open — not close the dialog under it.
test("the global-hotkey recorder records a chord, and Escape cancels recording without closing Settings", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("/");
  await page.waitForTimeout(300);
  await page.keyboard.press("Control+,");
  const scrim = page.locator(".scrim:has(.modal.settings)");
  await expect(scrim).toHaveClass(/\bon\b/);

  const field = page.getByTestId("summon-hotkey-recorder");
  await expect(field).toBeVisible();
  // Headless Chromium reports Linux or macOS depending on the runner.
  await expect(field).toHaveValue(/^(⌃⌥G|Ctrl\+Alt\+G)$/);

  // Escape while recording: recording stops, Settings stays.
  await field.click();
  await expect(field).not.toHaveValue(/G$/);
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue(/^(⌃⌥G|Ctrl\+Alt\+G)$/);
  await expect(scrim).toHaveClass(/\bon\b/);

  // A bare key is refused with a reason, and recording carries on.
  await field.click();
  await page.keyboard.press("KeyK");
  await expect(page.getByTestId("summon-hotkey-error")).toBeVisible();

  // A real chord is taken.
  await page.keyboard.press("Control+Shift+KeyK");
  await expect(field).toHaveValue(/^(⌃⇧K|Ctrl\+Shift\+K)$/);
  await expect(page.getByTestId("summon-hotkey-error")).toHaveCount(0);

  // Escape when NOT recording closes Settings as before.
  await page.keyboard.press("Escape");
  await expect(scrim).not.toHaveClass(/\bon\b/);
  expect(errors).toEqual([]);
});
