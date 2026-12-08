// The sidebar's Pinned section: Pin/Unpin from a branch's menu, the row's own
// Unpin button, a pin whose branch has gone, and the Focus toggle. Against a
// real fixture repo through the mock backend (fixtures/tauriMock.ts), which
// keeps the PinnedState across refreshes like the registry would. The mock
// graph never folds, so what Focus does to the canvas is the real-app
// checklist's job; here it's the toggle and the command it sends.
import { test, expect } from "./fixtures/tauriMock";
import type { Page } from "@playwright/test";
import type { RecordedCall } from "./fixtures/tauriMock";
import type { TempRepo } from "./fixtures/tempRepo";

function fixture(repo: TempRepo) {
  repo.writeFile("README.md", "# fixture\n");
  repo.commit("Initial commit");
  repo.branch("feature");
}

async function open(page: Page) {
  await page.goto("/");
  await page.locator(".rt-dash").click();
  await page.locator(".rt-db-add").click();
  // The Dashboard tab stays up (search focused) until the repo has loaded.
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  await expect(page.locator("#cntLocal")).toHaveText("2");
}

const pinnedRow = (page: Page, ref: string) => page.locator(`#refPinned [data-pinned="${ref}"]`);
const focusToggle = (page: Page) => page.locator(".pinned-group .focus-toggle");
const lastCall = (calls: RecordedCall[], cmd: string) => calls.filter((c) => c.cmd === cmd).at(-1)?.args;

async function menuAction(page: Page, branch: string, action: string) {
  await page.locator(`#refLocal [data-branch="${branch}"]`).click({ button: "right" });
  await page.locator(".ref-pop").getByRole("button", { name: action, exact: true }).click();
}

test("Pin from a branch's menu lists it under Pinned; Unpin takes it away", async ({ page, repo, calls }) => {
  fixture(repo);
  await open(page);
  await expect(page.locator("#cntPinned")).toHaveText("0");

  await menuAction(page, "feature", "Pin");
  await expect(pinnedRow(page, "refs/heads/feature")).toBeVisible();
  await expect(page.locator("#cntPinned")).toHaveText("1");
  expect(lastCall(calls, "set_pinned")).toMatchObject({ refs: ["refs/heads/feature"] });

  // The same menu now offers the opposite.
  await menuAction(page, "feature", "Unpin");
  await expect(pinnedRow(page, "refs/heads/feature")).toHaveCount(0);
  expect(lastCall(calls, "set_pinned")).toMatchObject({ refs: [] });
});

test("a pinned row's own Unpin button removes it", async ({ page, repo, calls }) => {
  fixture(repo);
  await open(page);
  await menuAction(page, "main", "Pin");
  const row = pinnedRow(page, "refs/heads/main");
  await expect(row).toBeVisible();

  await row.hover();
  await row.getByRole("button", { name: "Unpin main" }).click();
  await expect(row).toHaveCount(0);
  expect(lastCall(calls, "set_pinned")).toMatchObject({ refs: [] });
});

test("Focus is disabled with nothing pinned, and toggles once a branch is", async ({ page, repo, calls }) => {
  fixture(repo);
  await open(page);
  await expect(focusToggle(page)).toBeDisabled();

  await menuAction(page, "feature", "Pin");
  await expect(focusToggle(page)).toBeEnabled();
  await focusToggle(page).click();
  await expect(focusToggle(page)).toHaveAttribute("aria-pressed", "true");
  expect(lastCall(calls, "set_focus_pinned")).toMatchObject({ on: true });

  await focusToggle(page).click();
  await expect(focusToggle(page)).toHaveAttribute("aria-pressed", "false");
  expect(lastCall(calls, "set_focus_pinned")).toMatchObject({ on: false });
});

test("a pin whose branch was deleted stays listed, greyed, with Unpin", async ({ page, repo }) => {
  fixture(repo);
  await open(page);
  await menuAction(page, "feature", "Pin");
  await expect(pinnedRow(page, "refs/heads/feature")).toBeVisible();

  repo.git("branch", "-D", "feature");
  await page.locator("#refreshBtn").click();
  await expect(page.locator("#cntLocal")).toHaveText("1");

  const row = pinnedRow(page, "refs/heads/feature");
  await expect(row).toHaveClass(/\bgone\b/);
  await row.getByRole("button", { name: "Unpin feature" }).click();
  await expect(row).toHaveCount(0);
});
