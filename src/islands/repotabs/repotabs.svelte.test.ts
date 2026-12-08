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
vi.mock("../../ipc/bindings", () => ({ commands: { dashboardRepoStatus: vi.fn(), popOutRepo: vi.fn(async () => {}) } }));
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
  ctrl.solo = false;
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
  ctrl.moveTabTo("/repo/c", 0);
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

// ---- Moving tabs within and between windows ------------------------------

const paths = () => ctrl.tabs.map((t) => t.path);

it("moveTabTo places a tab at its final index and persists the order", () => {
  seed();
  ctrl.moveTabTo("/repo/a", 2);
  expect(paths()).toEqual(["/repo/b", "/repo/c", "/repo/a"]);
  ctrl.moveTabTo("/repo/a", 0);
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c"]);
  ctrl.moveTabTo("/repo/c", 99); // clamped, not appended past the end
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c"]);
  ctrl.moveTabTo("/repo/b/", 0); // trailing-slash spelling of the same repo
  expect(paths()).toEqual(["/repo/b", "/repo/a", "/repo/c"]);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).tabs).toEqual(["/repo/b", "/repo/a", "/repo/c"]);
});

it("a solo window ignores the saved tab set and never overwrites it", async () => {
  const saved = JSON.stringify({ tabs: ["/repo/a", "/repo/b"], activePath: "/repo/a", dashboardActive: false });
  localStorage.setItem(STORAGE_KEY, saved);
  expect(ctrl.restoreFromStorage({ solo: true })).toEqual({ tabs: [], activePath: null, dashboardActive: false });
  expect(ctrl.tabs).toEqual([]);
  // The popped-out repo opens as this window's only tab...
  await ctrl.selectTab("/repo/x");
  expect(paths()).toEqual(["/repo/x"]);
  ctrl.selectDashboard();
  ctrl.moveTabTo("/repo/x", 0);
  // ...and the main window's saved session is left exactly as it was.
  expect(localStorage.getItem(STORAGE_KEY)).toBe(saved);
});

it("adopts a tab dragged in from another window at the drop index and activates it", async () => {
  seed();
  await ctrl.adoptTab("/repo/z", 1);
  expect(paths()).toEqual(["/repo/a", "/repo/z", "/repo/b", "/repo/c"]);
  expect(bridge.openRepo).toHaveBeenCalledWith("/repo/z");
  expect(ctrl.activePath).toBe("/repo/z");
  expect(ctrl.dashboardActive).toBe(false);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).tabs).toEqual(["/repo/a", "/repo/z", "/repo/b", "/repo/c"]);
});

it("adopting a repo this window already has just activates the existing tab", async () => {
  seed();
  await ctrl.adoptTab("/repo/c/", 0);
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c"]);
  expect(ctrl.activePath).toBe("/repo/c");
});

it("adopting while another repo is still opening keeps the tab, inactive", async () => {
  seed();
  ctrl.switching = true;
  await ctrl.adoptTab("/repo/z", 3);
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c", "/repo/z"]);
  expect(ctrl.activePath).toBe("/repo/b");
});

it("pops a tab out into a new window and removes it here", async () => {
  seed();
  expect(ctrl.canPopOut("/repo/b")).toBe(true);
  expect(await ctrl.moveToNewWindow("/repo/b", { x: 10, y: 20 })).toBe(true);
  expect(commands.popOutRepo).toHaveBeenCalledWith("/repo/b", { x: 10, y: 20 });
  expect(paths()).toEqual(["/repo/a", "/repo/c"]);
  expect(ctrl.activePath).toBe("/repo/c");
});

it("never pops out the window's only tab (it would just reopen the same thing)", async () => {
  ctrl.tabs = [{ path: "/repo/a", status: null, loading: false, error: null }];
  ctrl.activePath = mockCurRepo = "/repo/a";
  expect(ctrl.canPopOut("/repo/a")).toBe(false);
  expect(await ctrl.moveToNewWindow("/repo/a")).toBe(false);
  expect(commands.popOutRepo).not.toHaveBeenCalled();
  expect(paths()).toEqual(["/repo/a"]);
});

it("does not pop out while a switch is in flight, or outside Tauri", async () => {
  seed();
  ctrl.switching = true;
  expect(ctrl.canPopOut("/repo/a")).toBe(false);
  ctrl.switching = false;
  mockInTauri = false;
  expect(ctrl.canPopOut("/repo/a")).toBe(false);
});

it("handing off a tab to another window removes it; the last one reports the window emptied", async () => {
  seed();
  expect(await ctrl.handOff("/repo/a")).toBe("removed");
  expect(paths()).toEqual(["/repo/b", "/repo/c"]);
  ctrl.tabs = [{ path: "/repo/b", status: null, loading: false, error: null }];
  const before = localStorage.getItem(STORAGE_KEY);
  expect(await ctrl.handOff("/repo/b")).toBe("emptied");
  // Untouched: the caller decides whether this window closes.
  expect(paths()).toEqual(["/repo/b"]);
  expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
});
