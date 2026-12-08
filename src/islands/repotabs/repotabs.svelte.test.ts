import { beforeEach, expect, it, vi } from "vitest";
import type { DashboardRepoStatus } from "../../ipc/bindings";

let mockCurRepo: string | null = null;
let mockInTauri = true;
vi.mock("../../ipc/env", () => ({ get IN_TAURI() { return mockInTauri; } }));
vi.mock("../../legacy/bridge", () => ({
  get CUR_REPO() { return mockCurRepo; },
  openRepo: vi.fn(async (path: string) => { mockCurRepo = path; return true; }),
  closeRepo: vi.fn(async () => { mockCurRepo = null; }),
  pickRepo: vi.fn(),
}));
vi.mock("../../ipc/bindings", () => ({ commands: { dashboardRepoStatus: vi.fn() } }));
vi.mock("../dashboard/dashboard.svelte.ts", () => ({
  dashboardCtrl: { query: "", refresh: vi.fn(async () => {}) },
  repoBasename: (path: string) => path.split("/").pop(),
}));

import * as bridge from "../../legacy/bridge";
import { commands } from "../../ipc/bindings";
import { repoTabsCtrl as ctrl, STORAGE_KEY } from "./repotabs.svelte.ts";

const status: DashboardRepoStatus = {
  branch: "main", headSha: "abc123", detached: false, ahead: 1, behind: 0,
  dirty: true, conflicted: 0, lastSubject: "change", lastCommitTime: 100,
};

beforeEach(async () => {
  vi.clearAllMocks();
  mockInTauri = true;
  mockCurRepo = null;
  localStorage.clear();
  ctrl.tabs = [];
  ctrl.activePath = null;
  ctrl.dashboardActive = false;
  ctrl.switching = false;
  vi.mocked(bridge.openRepo).mockImplementation(async (path) => { mockCurRepo = path; return true; });
  vi.mocked(commands.dashboardRepoStatus).mockResolvedValue({ status: "ok", data: status });
  await ctrl.refreshStatuses();
});

function seed() {
  ctrl.tabs = ["/repo/a", "/repo/b", "/repo/c"].map((path) => ({ path, status: null, loading: false, error: null }));
  ctrl.activePath = mockCurRepo = "/repo/b";
}

it("restores, validates and deduplicates saved paths, retaining their order", () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    tabs: ["/repo/a", null, "/repo/b/", "/repo/a/", ""], activePath: "/repo/b", dashboardActive: true,
  }));
  expect(ctrl.restoreFromStorage()).toEqual({ tabs: ["/repo/a", "/repo/b/"], activePath: "/repo/b/", dashboardActive: true });
});

it("retains an empty Dashboard across restart and tolerates malformed storage", () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ tabs: [], dashboardActive: true }));
  expect(ctrl.restoreFromStorage().dashboardActive).toBe(true);
  localStorage.setItem(STORAGE_KEY, "null");
  expect(() => ctrl.restoreFromStorage()).not.toThrow();
});

it("adds successful opens once and persists active selection", async () => {
  await ctrl.selectTab("/repo/a");
  await ctrl.selectTab("/repo/a/");
  expect(ctrl.tabs.map((t) => t.path)).toEqual(["/repo/a"]);
  expect(bridge.openRepo).toHaveBeenCalledTimes(1);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ activePath: "/repo/a", dashboardActive: false });
});

it("keeps current selection and existing tabs when another repo cannot open", async () => {
  seed();
  vi.mocked(bridge.openRepo).mockResolvedValue(false);
  await ctrl.selectTab("/repo/a");
  expect(ctrl.activePath).toBe("/repo/b");
  expect(ctrl.tabs).toHaveLength(3);
  await ctrl.selectTab("/missing");
  expect(ctrl.tabs).toHaveLength(3);
});

it("does not race another switch or close while a repository is opening", async () => {
  seed();
  let finish!: (ok: boolean) => void;
  vi.mocked(bridge.openRepo).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = ctrl.selectTab("/repo/a");
  expect(ctrl.activePath).toBe("/repo/b");
  await ctrl.selectTab("/repo/c");
  await ctrl.closeTab("/repo/b");
  ctrl.selectDashboard();
  expect(bridge.openRepo).toHaveBeenCalledTimes(1);
  expect(ctrl.tabs).toHaveLength(3);
  finish(true);
  await pending;
  expect(ctrl.activePath).toBe("/repo/a");
  expect(ctrl.switching).toBe(false);
});

it("closes an inactive tab without touching the displayed repository", async () => {
  seed();
  await ctrl.closeTab("/repo/a");
  expect(bridge.openRepo).not.toHaveBeenCalled();
  expect(bridge.closeRepo).not.toHaveBeenCalled();
  expect(ctrl.activePath).toBe("/repo/b");
});

it("switches to the adjacent repository before removing the active tab", async () => {
  seed();
  await ctrl.closeTab("/repo/b");
  expect(bridge.openRepo).toHaveBeenCalledWith("/repo/c");
  expect(ctrl.activePath).toBe("/repo/c");
  expect(ctrl.tabs.map((t) => t.path)).toEqual(["/repo/a", "/repo/c"]);
});

it("keeps the current repository available when its replacement fails", async () => {
  seed();
  vi.mocked(bridge.openRepo).mockResolvedValue(false);
  await ctrl.closeTab("/repo/b");
  expect(ctrl.tabs).toHaveLength(3);
  expect(ctrl.activePath).toBe("/repo/b");
});

it("closing the final tab from Dashboard also releases the hidden repository", async () => {
  ctrl.onRepoOpened("/repo/a");
  mockCurRepo = "/repo/a";
  ctrl.selectDashboard();
  await ctrl.closeTab("/repo/a");
  expect(bridge.closeRepo).toHaveBeenCalledTimes(1);
  expect(ctrl.tabs).toEqual([]);
  expect(ctrl.activePath).toBeNull();
  expect(ctrl.dashboardActive).toBe(true);
});

it("closing via the native File menu activates a remaining tab", async () => {
  seed();
  mockCurRepo = null;
  await ctrl.onRepoClosed("/repo/b");
  expect(bridge.openRepo).toHaveBeenCalledWith("/repo/c");
  expect(ctrl.activePath).toBe("/repo/c");
});

it("reorders and cycles through the pinned Dashboard and repo tabs", async () => {
  seed();
  ctrl.moveTab("/repo/c", "/repo/a");
  expect(ctrl.tabs.map((t) => t.path)).toEqual(["/repo/c", "/repo/a", "/repo/b"]);
  ctrl.cycleTab(1);
  expect(ctrl.dashboardActive).toBe(true);
  ctrl.cycleTab(-1);
  await Promise.resolve();
  expect(ctrl.activePath).toBe("/repo/b");
  expect(ctrl.dashboardActive).toBe(false);
});

it("cycles directly between open project tabs via cycleProjectTab without trapping on Dashboard", async () => {
  seed(); // ["/repo/a", "/repo/b", "/repo/c"], active = "/repo/b"
  ctrl.cycleProjectTab(1);
  await Promise.resolve();
  expect(ctrl.activePath).toBe("/repo/c");
  expect(ctrl.dashboardActive).toBe(false);

  // Wraps directly from last project tab back to first project tab.
  ctrl.cycleProjectTab(1);
  await Promise.resolve();
  expect(ctrl.activePath).toBe("/repo/a");
  expect(ctrl.dashboardActive).toBe(false);

  // Backward wraps directly from first project tab to last project tab.
  ctrl.cycleProjectTab(-1);
  await Promise.resolve();
  expect(ctrl.activePath).toBe("/repo/c");

  // From Dashboard, forward enters the first tab and backward enters the last tab.
  ctrl.selectDashboard();
  ctrl.cycleProjectTab(1);
  await Promise.resolve();
  expect(ctrl.activePath).toBe("/repo/a");
  expect(ctrl.dashboardActive).toBe(false);
});

it("refreshes status independently and does not fail all tabs for one unavailable repo", async () => {
  seed();
  vi.mocked(commands.dashboardRepoStatus).mockImplementation(async (path) => {
    if (path === "/repo/b") throw new Error("unavailable");
    return { status: "ok", data: status };
  });
  await ctrl.refreshStatuses();
  expect(ctrl.tabs[0].status?.branch).toBe("main");
  expect(ctrl.tabs[1].error).toContain("unavailable");
  expect(ctrl.tabs.every((t) => !t.loading)).toBe(true);
  expect(ctrl.dirtyCount).toBe(2);
});
