// ⌘⇧U is the "review uncommitted changes" entry: one chord from the graph
// straight into the Changes tab with the first changed file focused and its
// diff already open. j/k then walks the staged + unstaged rows (vimnav's DOM
// focus path), and each focus previews that file — no Uncommitted → Changes →
// file clicks.
import { test, expect, type Page } from "./fixtures/tauriMock";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TempRepo } from "./fixtures/tempRepo";

function seed(repo: TempRepo): void {
  repo.writeFile("README.md", "before\n");
  repo.writeFile("staged.txt", "staged before\n");
  repo.commit("base");

  // One staged change, one unstaged tracked edit, one untracked file — enough
  // rows to prove j/k crosses the staged/unstaged section boundary.
  writeFileSync(join(repo.dir, "staged.txt"), "staged after\n");
  repo.git("add", "staged.txt");
  writeFileSync(join(repo.dir, "README.md"), "after\n");
  writeFileSync(join(repo.dir, "new.txt"), "new\n");
}

async function openRepo(page: Page, repo: TempRepo): Promise<void> {
  const name = repo.dir.replace(/[/\\]+$/, "").split(/[/\\]/).pop()!;
  await page.goto("/");
  await page.locator(".repo-pick").click();
  await page.locator(".db-add").click();
  await expect(page.locator(".repo-pick .repo-name")).toHaveText(name);
}

test("one chord opens Changes with the first file focused and previewed", async ({ page, repo }) => {
  seed(repo);
  await openRepo(page, repo);

  await page.keyboard.press("Control+Shift+U");

  // Landed on the Changes tab, not the commit form.
  await expect(page.locator("#detail .d-tabs .d-tab.on")).toHaveText(/Changes/);
  await expect(page.locator("#detail .wd-msg")).toHaveCount(0);

  const rows = page.locator(".d-split-files .wd-file");
  await expect(rows).toHaveCount(3);
  const first = rows.first();
  await expect(first).toBeFocused();

  // Focus (not a click) opened the diff for that row.
  const firstPath = await first.getAttribute("data-wd-path");
  expect(firstPath).toBe("staged.txt");
  await expect(page.locator(".d-split-diff .diff-file-h")).toContainText(firstPath!);
  await expect(page.locator(".d-split-diff .diffview")).toBeVisible();
});

test("j and k move across the staged/unstaged lists previewing each diff", async ({ page, repo }) => {
  seed(repo);
  await openRepo(page, repo);
  await page.keyboard.press("Control+Shift+U");

  const rows = page.locator(".d-split-files .wd-file");
  await expect(rows.first()).toBeFocused();

  // j crosses from the staged section into the unstaged one — the outer
  // .d-split-files is the vimnav list, not the two inner trees.
  await page.keyboard.press("j");
  const second = rows.nth(1);
  await expect(second).toBeFocused();
  const secondPath = await second.getAttribute("data-wd-path");
  await expect(page.locator(".d-split-diff .diff-file-h")).toContainText(secondPath!);

  await page.keyboard.press("j");
  await expect(rows.nth(2)).toBeFocused();
  await expect(page.locator(".d-split-diff .diff-file-h")).toContainText("new.txt");

  // k walks back and previews the previous file again.
  await page.keyboard.press("k");
  await expect(second).toBeFocused();
  await expect(page.locator(".d-split-diff .diff-file-h")).toContainText(secondPath!);
});
