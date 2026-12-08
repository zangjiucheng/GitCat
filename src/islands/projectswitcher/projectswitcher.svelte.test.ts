import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  inTauri: true,
  listTrackedRepos: vi.fn(),
  openRepo: vi.fn(),
  openRepoInNewWindow: vi.fn(),
  pickRepo: vi.fn(),
  tamaSay: vi.fn(),
  tamaWarn: vi.fn(),
}));

vi.mock("../../ipc/env", () => ({
  get IN_TAURI() {
    return hoisted.inTauri;
  },
}));

vi.mock("../../ipc/bindings", () => ({
  commands: {
    listTrackedRepos: hoisted.listTrackedRepos,
    openRepoInNewWindow: hoisted.openRepoInNewWindow,
    dashboardRepoStatus: vi.fn(),
  },
}));

vi.mock("../../legacy/bridge", () => ({
  CUR_REPO: null,
  openRepo: hoisted.openRepo,
  pickRepo: hoisted.pickRepo,
  closeRepo: vi.fn(),
  tama: { say: hoisted.tamaSay, warn: hoisted.tamaWarn },
}));

import { projectSwitcherCtrl } from "./projectswitcher.svelte.ts";
import { repoTabsCtrl } from "../repotabs/repotabs.svelte.ts";
import { dashboardCtrl } from "../dashboard/dashboard.svelte.ts";

function reset() {
  hoisted.inTauri = true;
  projectSwitcherCtrl.close();
  projectSwitcherCtrl.query = "";
  projectSwitcherCtrl.sel = 0;
  projectSwitcherCtrl.loading = false;
  projectSwitcherCtrl.trackedRepos = [];
  repoTabsCtrl.tabs = [];
  repoTabsCtrl.activePath = null;
  repoTabsCtrl.dashboardActive = false;
  repoTabsCtrl.switching = false;
  dashboardCtrl.rows = [];
  vi.clearAllMocks();
}

beforeEach(() => {
  reset();
});

describe("ProjectSwitcherState", () => {
  it("merges open tabs and closed tracked repos without duplicates (trailing-slash normalized)", async () => {
    repoTabsCtrl.tabs = [
      {
        path: "/Users/me/Dev/GitCat",
        status: {
          headSha: null,
          branch: "dev",
          detached: false,
          ahead: 1,
          behind: null,
          dirty: true,
          conflicted: 0,
          lastSubject: "wip",
          lastCommitTime: 100,
        },
        loading: false,
        error: null,
      },
    ];
    repoTabsCtrl.activePath = "/Users/me/Dev/GitCat";

    hoisted.listTrackedRepos.mockResolvedValue({
      status: "ok",
      data: [
        { path: "/Users/me/Dev/GitCat/", lastOpenedAt: 1000 },
        { path: "/Users/me/Dev/older-api", lastOpenedAt: 500 },
        { path: "/Users/me/Dev/newer-web", lastOpenedAt: 900 },
      ],
    });

    projectSwitcherCtrl.show();
    expect(projectSwitcherCtrl.open).toBe(true);
    // Open tab is available immediately before IPC resolves.
    expect(projectSwitcherCtrl.items.map((i) => i.name)).toEqual(["GitCat"]);

    await vi.waitFor(() => expect(projectSwitcherCtrl.items.length).toBe(3));
    expect(projectSwitcherCtrl.items.map((i) => ({ name: i.name, openTab: i.openTab, active: i.active, tabIndex: i.tabIndex }))).toEqual([
      { name: "GitCat", openTab: true, active: true, tabIndex: 1 },
      { name: "newer-web", openTab: false, active: false, tabIndex: null },
      { name: "older-api", openTab: false, active: false, tabIndex: null },
    ]);
    expect(projectSwitcherCtrl.items[0].branch).toBe("dev");
    expect(projectSwitcherCtrl.items[0].dirty).toBe(true);
  });

  it("supports multi-token fuzzy search across name, path, and branch and ranks basename matches highest", () => {
    repoTabsCtrl.tabs = [
      {
        path: "/Users/me/Work/portal/admin",
        status: {
          headSha: null,
          branch: "feat/billing",
          detached: false,
          ahead: null,
          behind: null,
          dirty: false,
          conflicted: 0,
          lastSubject: null,
          lastCommitTime: null,
        },
        loading: false,
        error: null,
      },
    ];
    projectSwitcherCtrl.trackedRepos = [
      { path: "/Users/me/Side/portal", lastOpenedAt: 200 },
      { path: "/Users/me/Side/billing-service", lastOpenedAt: 300 },
    ];

    // Exact basename "portal" beats path-only match "/Users/me/Work/portal/admin".
    projectSwitcherCtrl.setQuery("portal");
    expect(projectSwitcherCtrl.items.map((i) => i.name)).toEqual(["portal", "admin"]);

    // Multi-token across name + branch matches the admin tab.
    projectSwitcherCtrl.setQuery("admin billing");
    expect(projectSwitcherCtrl.items.map((i) => i.name)).toEqual(["admin"]);
  });

  it("switches to a tab on select() and opens a new window when newWindow is true", async () => {
    hoisted.openRepo.mockResolvedValue(true);
    hoisted.openRepoInNewWindow.mockResolvedValue(undefined);
    projectSwitcherCtrl.trackedRepos = [{ path: "/Users/me/Dev/alpha", lastOpenedAt: 100 }];
    projectSwitcherCtrl.open = true;

    const item = projectSwitcherCtrl.items[0];
    projectSwitcherCtrl.select(item);
    expect(projectSwitcherCtrl.open).toBe(false);
    expect(hoisted.openRepo).toHaveBeenCalledWith("/Users/me/Dev/alpha");

    projectSwitcherCtrl.open = true;
    projectSwitcherCtrl.select(item, { newWindow: true });
    expect(projectSwitcherCtrl.open).toBe(false);
    expect(hoisted.openRepoInNewWindow).toHaveBeenCalledWith("/Users/me/Dev/alpha");
  });

  it("wraps selection index with setSel()", () => {
    projectSwitcherCtrl.trackedRepos = [
      { path: "/a", lastOpenedAt: 2 },
      { path: "/b", lastOpenedAt: 1 },
    ];
    projectSwitcherCtrl.setSel(-1);
    expect(projectSwitcherCtrl.sel).toBe(1);
    projectSwitcherCtrl.setSel(2);
    expect(projectSwitcherCtrl.sel).toBe(0);
  });

  it("stays usable with open tabs when listTrackedRepos fails", async () => {
    repoTabsCtrl.tabs = [{ path: "/Users/me/Dev/keep", status: null, loading: false, error: null }];
    hoisted.listTrackedRepos.mockRejectedValue(new Error("disk error"));

    projectSwitcherCtrl.show();
    await vi.waitFor(() => expect(projectSwitcherCtrl.loading).toBe(false));
    expect(projectSwitcherCtrl.items.map((i) => i.name)).toEqual(["keep"]);
  });

  it("seeds demo repos when running outside Tauri", async () => {
    hoisted.inTauri = false;
    projectSwitcherCtrl.show();
    await vi.waitFor(() => expect(projectSwitcherCtrl.trackedRepos.length).toBeGreaterThan(0));
    expect(projectSwitcherCtrl.items.some((i) => i.name === "acme-web")).toBe(true);
  });

  it("escapes HTML and highlights matched tokens in hl()", () => {
    projectSwitcherCtrl.setQuery("cat");
    expect(projectSwitcherCtrl.hl("<GitCat>")).toBe("&lt;Git<mark>Cat</mark>&gt;");
  });
});
