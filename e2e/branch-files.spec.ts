// "Check out files from another branch" — the partial-checkout picker.
//
// The backend is covered by src-tauri/tests/branch_files.rs; this spec proves
// the UI is reachable from the sidebar's branch menu, renders the real
// HEAD→branch delta, filters/selects correctly, and applies the selection
// against the fixture repo without switching branches. The mock handlers in
// fixtures/tauriMock.ts deliberately shell out to git for the read AND the
// mutation, so the working-tree assertions below are real file-system checks,
// not recorded-call theatre.
import { test, expect, type Page } from "./fixtures/tauriMock";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TempRepo } from "./fixtures/tempRepo";

function seed(repo: TempRepo): void {
  repo.writeFile("keep.txt", "keep\n");
  repo.writeFile("mod.txt", "before\n");
  repo.writeFile("gone.txt", "gone\n");
  repo.commit("base");

  repo.git("checkout", "-q", "-b", "feature/files");
  repo.writeFile("mod.txt", "after\n");
  repo.writeFile("new.txt", "brand new\n");
  repo.git("rm", "-q", "gone.txt");
  repo.commit("feature work");

  repo.checkout("main");
}

async function openRepo(page: Page, repo: TempRepo): Promise<void> {
  const name = repo.dir.replace(/[/\\]+$/, "").split(/[/\\]/).pop()!;
  await page.goto("/");
  await page.locator(".repo-pick").click();
  await page.locator(".db-add").click();
  await expect(page.locator(".repo-pick .repo-name")).toHaveText(name);
}

async function openPicker(page: Page): Promise<void> {
  const featureFolder = page
    .locator("#refLocal .ref-folder")
    .filter({ has: page.locator(".rname", { hasText: /^feature$/ }) });
  await expect(featureFolder).toBeVisible();
  await featureFolder.click();

  const branch = page.locator('#refLocal [data-branch="feature/files"]');
  await expect(branch).toBeVisible();
  await branch.click({ button: "right" });

  const menu = page.locator(".ref-pop").first();
  await expect(menu).toBeVisible();
  await menu.getByRole("button", { name: /Check out files from this branch/ }).click();

  await expect(page.locator(".modal.branchfiles")).toBeVisible();
}

test("lists the real delta, filters it, and restores only the selected files", async ({ page, repo, calls }) => {
  seed(repo);
  await openRepo(page, repo);
  await openPicker(page);

  const modal = page.locator(".modal.branchfiles");
  await expect(modal.locator(".bf-chip.source")).toHaveText("feature/files");
  await expect(modal.locator(".bf-chip").nth(1)).toHaveText("main");
  await expect(modal.locator(".bf-row")).toHaveCount(3);

  // Status letters come from the backend's A/M/D mapping.
  await expect(modal.locator('.bf-row:has-text("gone.txt") .bf-badge')).toHaveText("D");
  await expect(modal.locator('.bf-row:has-text("mod.txt") .bf-badge')).toHaveText("M");
  await expect(modal.locator('.bf-row:has-text("new.txt") .bf-badge')).toHaveText("A");

  // Filtering narrows the rows without changing the selection.
  await modal.locator(".bf-search input").fill("new");
  await expect(modal.locator(".bf-row")).toHaveCount(1);
  await modal.locator(".bf-search input").fill("");
  await expect(modal.locator(".bf-row")).toHaveCount(3);

  // Leave the D row alone: deleting a file should require selecting it
  // explicitly, not be a side effect of "check out everything that differs".
  await modal.locator('.bf-row:has-text("mod.txt")').click();
  await modal.locator('.bf-row:has-text("new.txt")').click();
  await expect(modal.locator(".bf-foot-count")).toContainText("2");

  await modal.getByRole("button", { name: /Check out 2 file/ }).click();
  await expect(modal).not.toBeVisible();

  expect(readFileSync(join(repo.dir, "mod.txt"), "utf8")).toBe("after\n");
  expect(readFileSync(join(repo.dir, "new.txt"), "utf8")).toBe("brand new\n");
  expect(existsSync(join(repo.dir, "gone.txt"))).toBe(true);
  expect(existsSync(join(repo.dir, "keep.txt"))).toBe(true);

  // The whole point: the branch did not switch, and the command carried the
  // exact source branch + selected paths.
  expect(repo.git("symbolic-ref", "--short", "HEAD")).toBe("main");
  const applyCall = calls.find((c) => c.cmd === "checkout_files_from_branch");
  expect(applyCall?.args).toMatchObject({
    branch: "feature/files",
    files: expect.arrayContaining(["mod.txt", "new.txt"]),
  });
});

test("selecting a deleted path removes it from the working tree", async ({ page, repo }) => {
  seed(repo);
  await openRepo(page, repo);
  await openPicker(page);

  const modal = page.locator(".modal.branchfiles");
  await modal.locator('.bf-row:has-text("gone.txt")').click();
  await modal.getByRole("button", { name: /Check out 1 file/ }).click();
  await expect(modal).not.toBeVisible();

  expect(existsSync(join(repo.dir, "gone.txt"))).toBe(false);
  expect(repo.git("symbolic-ref", "--short", "HEAD")).toBe("main");
});

test("Escape closes without touching the working tree", async ({ page, repo }) => {
  seed(repo);
  await openRepo(page, repo);
  await openPicker(page);

  await page.keyboard.press("Escape");
  await expect(page.locator(".modal.branchfiles")).not.toBeVisible();

  expect(readFileSync(join(repo.dir, "mod.txt"), "utf8")).toBe("before\n");
  expect(existsSync(join(repo.dir, "gone.txt"))).toBe(true);
  expect(repo.git("symbolic-ref", "--short", "HEAD")).toBe("main");
});
