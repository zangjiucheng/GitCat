// "Peek at files" — the read-only branch browser.
//
// src-tauri/tests/branch_peek.rs covers the backend; this spec proves the UI
// is reachable from the sidebar's branch menu, lists the branch's tree (not
// the checked-out working tree), previews a blob, and asks the backend to
// materialize a temp copy for an external app. The mock shells out to real
// git for the reads, so the list/preview assertions are not canned data.
import { test, expect, type Page } from "./fixtures/tauriMock";
import { readFileSync } from "node:fs";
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
  await page.locator(".rt-dash").click();
  await page.locator(".rt-db-add").click();
  // The Dashboard tab stays up (search focused) until the repo has loaded.
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  await expect(page.locator(".rt-tab.active .rt-name")).toHaveText(name);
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
  await menu.getByRole("button", { name: /Peek at files/ }).click();

  await expect(page.locator(".modal.branchpeek")).toBeVisible();
}

test("lists the branch tree and previews a blob without touching the worktree", async ({ page, repo }) => {
  seed(repo);
  await openRepo(page, repo);
  await openPicker(page);

  const modal = page.locator(".modal.branchpeek");
  await expect(modal.locator(".bp-branch")).toHaveText("feature/files");
  await expect(modal.locator(".modal-head p")).toContainText("feature/files");
  await expect(modal.locator(".bp-item")).toHaveCount(3);

  // feature/files deleted gone.txt and added new.txt — this is its tree, not
  // main's checkout.
  await expect(modal.locator('.bp-item:has-text("gone.txt")')).toHaveCount(0);
  await expect(modal.locator('.bp-item:has-text("new.txt")')).toHaveCount(1);
  await expect(modal.locator('.bp-item:has-text("keep.txt")')).toHaveCount(1);

  // Clicking a row previews the blob's content, not the working-tree file.
  await modal.locator('.bp-item:has-text("mod.txt")').click();
  await expect(modal.locator(".bp-pv-title")).toHaveText("mod.txt");
  await expect(modal.locator(".bp-code")).toContainText("after");
  expect(readFileSync(join(repo.dir, "mod.txt"), "utf8")).toBe("before\n");

  // Filtering narrows the list; selecting the new file previews its content.
  await modal.locator(".bp-search input").fill("new");
  await expect(modal.locator(".bp-item")).toHaveCount(1);
  await modal.locator('.bp-item:has-text("new.txt")').click();
  await expect(modal.locator(".bp-code")).toContainText("brand new");

  // The branch never switched.
  expect(repo.git("symbolic-ref", "--short", "HEAD")).toBe("main");
});

test("asks the backend for a temp copy when opening externally", async ({ page, repo, calls }) => {
  seed(repo);
  await openRepo(page, repo);
  await openPicker(page);

  const modal = page.locator(".modal.branchpeek");
  await modal.locator('.bp-item:has-text("mod.txt")').click();
  await modal.getByRole("button", { name: /Open externally/ }).click();

  const call = calls.find((c) => c.cmd === "open_branch_file_externally");
  expect(call?.args).toMatchObject({ branch: "feature/files", file: "mod.txt" });

  const temp = modal.locator(".bp-temp");
  await expect(temp).toBeVisible();
  await expect(temp).toContainText("mod.txt");

  // Still read-only: previewing + opening never edits or switches anything.
  expect(readFileSync(join(repo.dir, "mod.txt"), "utf8")).toBe("before\n");
  expect(repo.git("symbolic-ref", "--short", "HEAD")).toBe("main");
});

test("Open as project asks the backend for a temp worktree of the peeked branch", async ({ page, repo, calls }) => {
  seed(repo);
  await openRepo(page, repo);
  await openPicker(page);

  const modal = page.locator(".modal.branchpeek");
  await modal.getByRole("button", { name: /Open as project/ }).click();

  await expect.poll(() => calls.find((c) => c.cmd === "open_branch_as_project")?.args).toMatchObject({
    branch: "feature/files",
  });
  // Opening a project never moves the user's own checkout.
  expect(repo.git("symbolic-ref", "--short", "HEAD")).toBe("main");
});

test("Escape closes the viewer without touching the worktree", async ({ page, repo }) => {
  seed(repo);
  await openRepo(page, repo);
  await openPicker(page);

  await page.keyboard.press("Escape");
  await expect(page.locator(".modal.branchpeek")).not.toBeVisible();

  expect(readFileSync(join(repo.dir, "mod.txt"), "utf8")).toBe("before\n");
  expect(repo.git("symbolic-ref", "--short", "HEAD")).toBe("main");
});
