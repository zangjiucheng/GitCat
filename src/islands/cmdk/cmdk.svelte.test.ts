// Tests for the ⌘K command palette controller.
//
// Same isolation strategy as the other islands' tests: legacy/bridge is
// mocked so legacy/main.ts (a whole vanilla canvas app that boots on import)
// is never evaluated. cmdk is pure frontend logic over bridge.G/bridge.BACKEND
// (no IPC command of its own), so this file mutates those two mock fields
// directly between cases instead of mocking ipc/bindings.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../legacy/bridge", () => ({
  G: null,
  BACKEND: null,
  CUR_REPO: null,
  state: { scrollTarget: 0, maxScroll: 1000 },
  layout: { rowH: 22 },
  view: { cssH: 400 },
  cv: { focus: vi.fn() },
  bandH: vi.fn(() => 0),
  clampScroll: (v: number) => (v < 0 ? 0 : v > 1000 ? 1000 : v),
  select: vi.fn(),
  goToUncommitted: vi.fn(),
  toggleFocusMode: vi.fn(),
  goToOid: vi.fn(() => true),
  doFetch: vi.fn(),
  doPull: vi.fn(),
  doPush: vi.fn(),
  closeRepo: vi.fn(),
  hhex: (r: number) => "hex" + r,
  msgOf: (r: number) => "demo message " + r,
  AUTHORS: [{ n: "Demo Author", e: "demo@gitcat.dev" }],
  TAMA_IMG: { curious: "curious.png", confident: "confident.png" },
  tama: { set: vi.fn(), say: vi.fn(), warn: vi.fn(), event: vi.fn() },
  updateBranchPill: vi.fn(),
  reloadGraph: vi.fn(async () => {}),
  collapseAllFolds: vi.fn(),
}));

import * as bridge from "../../legacy/bridge";
import { defineScopes } from "../../keymap/scopedefs.ts";
import { cmdkCtrl, CMD_CAP, RECENT_MIN } from "./cmdk.svelte.ts";
import { FoldIndex } from "../../legacy/folds.ts";
import { plumbing } from "../plumbing/plumbing.svelte.ts";
import { repoTabsCtrl } from "../repotabs/repotabs.svelte.ts";
import { projectSwitcherCtrl } from "../projectswitcher/projectswitcher.svelte.ts";
import { sidebarCtrl } from "../sidebar/sidebar.svelte.ts";
import { settingsCtrl } from "../settings/settings.svelte.ts";

function setBackendGraph(rows: any[]) {
  (bridge as any).G = { N: rows.length };
  (bridge as any).BACKEND = { rows };
}

// show() pushes the `palette` keyboard scope (#184), and pushScope throws on a
// scope nothing has defineScope()d. The real app does that at boot; a unit
// test has no boot, so it happens here — ONCE, at module scope, because
// defineScope rejects a duplicate id rather than ignoring it.
defineScopes();

function resetCmdk() {
  // close(), not `open = false`: the flag is the view's business, the SCOPE is
  // the registry's, and leaving one pushed per test would stack activations
  // that outlive the case that made them.
  cmdkCtrl.close();
  cmdkCtrl.open = false;
  cmdkCtrl.query = "";
  cmdkCtrl.results = [];
  cmdkCtrl.toks = [];
  cmdkCtrl.sel = 0;
  (bridge as any).G = null;
  (bridge as any).BACKEND = null;
  repoTabsCtrl.tabs = [];
  projectSwitcherCtrl.trackedRepos = [];
  sidebarCtrl.locals = [];
  sidebarCtrl.remotes = [];
  sidebarCtrl.head = null;
  sidebarCtrl.pinned = [];
  sidebarCtrl.focusPinned = false;
  vi.clearAllMocks();
}

beforeEach(() => {
  resetCmdk();
});

describe("isolation", () => {
  it("never touches the DOM #cv canvas that legacy/main.ts would require", () => {
    expect(document.getElementById("cv")).toBeNull();
    expect(cmdkCtrl).toBeDefined();
  });
});

describe("show/close/toggle", () => {
  it("show() opens the palette and seeds an empty-query result set", () => {
    setBackendGraph([{ sha: "aaa1111", subject: "Add feature", an: { n: "Dev" }, refs: [] }]);
    cmdkCtrl.show();
    expect(cmdkCtrl.open).toBe(true);
    expect(cmdkCtrl.query).toBe("");
  });

  it("toggle() flips open state", () => {
    setBackendGraph([]);
    cmdkCtrl.toggle();
    expect(cmdkCtrl.open).toBe(true);
    cmdkCtrl.toggle();
    expect(cmdkCtrl.open).toBe(false);
  });

  it("close() is a no-op when already closed", () => {
    cmdkCtrl.close();
    expect(cmdkCtrl.open).toBe(false);
  });
});

describe("filter", () => {
  it("with no query, always includes the static tool actions plus loaded commits (no refs in this fixture)", () => {
    setBackendGraph([{ sha: "aaa1111", subject: "Add feature", an: { n: "Dev" }, refs: [] }]);
    cmdkCtrl.show();
    const kinds = cmdkCtrl.results.map((r: any) => r.type);
    expect(kinds.filter((t) => t === "action").length).toBe(50);
    expect(kinds.filter((t) => t === "commit").length).toBe(1);
  });

  it("with no query, actions filling the cap still leave room for recent commits", () => {
    setBackendGraph(
      Array.from({ length: 30 }, (_, i) => ({ sha: `c${String(i).padStart(6, "0")}`, subject: `commit ${i}`, an: { n: "Dev" }, refs: [] })),
    );
    cmdkCtrl.show();
    const kinds = cmdkCtrl.results.map((r: any) => r.type);
    expect(kinds.filter((t) => t === "action").length).toBeGreaterThanOrEqual(CMD_CAP);
    expect(kinds.filter((t) => t === "commit").length).toBe(RECENT_MIN);
  });

  it("lists the temp-worktree cleanup action for 'worktree'", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    cmdkCtrl.filter("worktree");
    expect(cmdkCtrl.results.some((r: any) => r.id === "remove-temp-worktrees")).toBe(true);
  });

  it("offers Dashboard and every open repository tab as switch targets", () => {
    setBackendGraph([]);
    repoTabsCtrl.tabs = [
      { path: "/Users/me/alpha", status: null, loading: false, error: null },
      { path: "/Users/me/beta", status: null, loading: false, error: null },
    ];
    // Search-only: an empty palette must not spend its CMD_CAP budget on tabs
    // and push commits out, so nothing switcher-shaped is listed up front.
    cmdkCtrl.show();
    expect(cmdkCtrl.results.some((r: any) => String(r.id).startsWith("switcher:"))).toBe(false);

    cmdkCtrl.filter("switch");
    const labels = cmdkCtrl.results.filter((r: any) => r.type === "action").map((r: any) => r.label);
    expect(labels).toContain("Switch to Dashboard");
    expect(labels).toContain("Switch to alpha");
    expect(labels).toContain("Switch to beta");

    cmdkCtrl.filter("beta");
    expect((cmdkCtrl.results[0] as any).id).toBe("switcher:/Users/me/beta");
    repoTabsCtrl.tabs = [];
  });

  it("includes closed tracked repositories when searching and deduplicates against open tabs", () => {
    setBackendGraph([]);
    repoTabsCtrl.tabs = [{ path: "/Users/me/alpha", status: null, loading: false, error: null }];
    projectSwitcherCtrl.trackedRepos = [
      { path: "/Users/me/alpha/", lastOpenedAt: 200 },
      { path: "/Users/me/gamma-service", lastOpenedAt: 100 },
    ];
    cmdkCtrl.show();
    cmdkCtrl.filter("gamma");
    expect((cmdkCtrl.results[0] as any).id).toBe("switcher:repo:/Users/me/gamma-service");
    expect((cmdkCtrl.results[0] as any).label).toBe("Open gamma-service");

    // Duplicate tracked repo matching an already-open tab is not listed twice.
    cmdkCtrl.filter("alpha");
    const alphaIds = cmdkCtrl.results.filter((r: any) => String(r.id).includes("alpha")).map((r: any) => r.id);
    expect(alphaIds).toEqual(["switcher:/Users/me/alpha"]);
  });

  it("attaches formatted shortcut labels to actions that have registered keybindings", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    const byId = new Map(
      cmdkCtrl.results.filter((r: any) => r.type === "action").map((r: any) => [r.id, r]),
    );
    for (const id of [
      "switch-project",
      "uncommitted-changes",
      "goto-head",
      "focus-mode",
      "shortcuts",
      "pickaxe-search",
      "code-search",
      "settings",
      "pull-ff",
      "fetch",
      "push",
      "new-branch",
      "open-terminal",
    ]) {
      expect(byId.get(id)?.shortcut, `expected ${id} to carry a shortcut badge`).toBeTruthy();
    }
    expect(byId.get("bisect")?.shortcut).toBeUndefined();
  });

  it("does not let a parent folder name hijack commit search", () => {
    setBackendGraph([{ sha: "bbb2222", subject: "Fix code path", an: { n: "Dev" }, refs: [] }]);
    repoTabsCtrl.tabs = [{ path: "/Users/me/Code/GitCat", status: null, loading: false, error: null }];
    cmdkCtrl.show();

    cmdkCtrl.filter("code");
    expect(cmdkCtrl.results.some((r: any) => r.id === "switcher:/Users/me/Code/GitCat")).toBe(false);
    expect(cmdkCtrl.results.some((r: any) => r.type === "commit" && r.subject === "Fix code path")).toBe(true);

    // A slash is an explicit path search, so the full path is fair game then.
    cmdkCtrl.filter("users/me/code");
    expect(cmdkCtrl.results.some((r: any) => r.id === "switcher:/Users/me/Code/GitCat")).toBe(true);
    repoTabsCtrl.tabs = [];
  });

  it("lists the pinned-branch actions for 'pin', 'focus' and 'fold'", () => {
    setBackendGraph([]);
    sidebarCtrl.head = "main";
    cmdkCtrl.show();
    const ids = (q: string) => (cmdkCtrl.filter(q), cmdkCtrl.results.map((r: any) => r.id));
    expect(ids("pin")).toContain("pin-current-branch");
    expect(ids("focus")).toContain("focus-pinned");
    expect(ids("fold")).toContain("collapse-folds");
  });

  it("pin-current-branch pins HEAD's branch by its full ref name", async () => {
    setBackendGraph([]);
    sidebarCtrl.head = "main";
    cmdkCtrl.show();
    const pin = cmdkCtrl.results.find((r: any) => r.id === "pin-current-branch") as any;
    expect(pin.label).toBe("Pin Current Branch");
    await pin.run();
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/main"]);
    cmdkCtrl.filter("pin");
    expect((cmdkCtrl.results.find((r: any) => r.id === "pin-current-branch") as any).label).toBe("Unpin Current Branch");
  });

  it("pin-current-branch on a detached HEAD warns and pins nothing", async () => {
    setBackendGraph([]);
    sidebarCtrl.head = null;
    cmdkCtrl.show();
    await (cmdkCtrl.results.find((r: any) => r.id === "pin-current-branch") as any).run();
    expect(sidebarCtrl.pinned).toEqual([]);
    expect(bridge.tama.warn).toHaveBeenCalled();
  });

  it("focus-pinned toggles focus, and its label says which way", async () => {
    setBackendGraph([]);
    sidebarCtrl.pinned = ["refs/heads/main"];
    cmdkCtrl.show();
    const focus = () => cmdkCtrl.results.find((r: any) => r.id === "focus-pinned") as any;
    expect(focus().label).toBe("Focus on Pinned Branches");
    await focus().run();
    expect(sidebarCtrl.focusPinned).toBe(true);
    cmdkCtrl.filter("focus");
    expect(focus().label).toBe("Stop Focusing on Pinned Branches");
  });

  it("collapse-folds re-folds every expanded run while focused", () => {
    setBackendGraph([]);
    sidebarCtrl.focusPinned = true;
    cmdkCtrl.show();
    (cmdkCtrl.results.find((r: any) => r.id === "collapse-folds") as any).run();
    expect(bridge.collapseAllFolds).toHaveBeenCalledTimes(1);
  });

  it("matches an action by label", () => {
    setBackendGraph([{ sha: "aaa1111", subject: "Add feature", an: { n: "Dev" }, refs: [] }]);
    cmdkCtrl.show();
    cmdkCtrl.filter("bisect");
    expect(cmdkCtrl.results.length).toBe(1);
    expect((cmdkCtrl.results[0] as any).type).toBe("action");
    expect((cmdkCtrl.results[0] as any).id).toBe("bisect");
  });

  it("lists the menu bar's repo actions (#140)", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    const ids = cmdkCtrl.results.map((r: any) => r.id);
    for (const id of ["new-branch", "fetch", "push", "pull-ff", "refresh", "close-repo", "about", "toggle-theme"]) {
      expect(ids).toContain(id);
    }
  });

  it("offers Move Tab to New Window only when the active tab can actually move", () => {
    setBackendGraph([]);
    const tab = (path: string) => ({ path, status: null, loading: false, error: null });
    repoTabsCtrl.tabs = [tab("/r/a"), tab("/r/b")];
    repoTabsCtrl.activePath = "/r/a";
    repoTabsCtrl.dashboardActive = false;
    const can = vi.spyOn(repoTabsCtrl, "canPopOut").mockReturnValue(true);
    const move = vi.spyOn(repoTabsCtrl, "moveToNewWindow").mockResolvedValue(true);
    const ids = () => {
      cmdkCtrl.show();
      cmdkCtrl.filter("");
      return cmdkCtrl.results.map((r: any) => r.id);
    };
    expect(ids()).toContain("move-tab-new-window");
    (cmdkCtrl.results.find((r: any) => r.id === "move-tab-new-window") as any).run();
    expect(move).toHaveBeenCalledWith("/r/a");
    cmdkCtrl.close();

    can.mockReturnValue(false); // e.g. the window's only tab
    expect(ids()).not.toContain("move-tab-new-window");
    cmdkCtrl.close();

    can.mockReturnValue(true);
    repoTabsCtrl.dashboardActive = true; // the Dashboard is not a movable tab
    expect(ids()).not.toContain("move-tab-new-window");
    cmdkCtrl.close();

    can.mockRestore();
    move.mockRestore();
    repoTabsCtrl.dashboardActive = false;
    repoTabsCtrl.activePath = null;
  });

  it("runs the same bridge calls as the menu for fetch / pull / push / close (#140)", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    const run = (id: string) => (cmdkCtrl.results.find((r: any) => r.id === id) as any).run();
    run("fetch");
    run("pull-ff");
    run("push");
    run("close-repo");
    expect(bridge.doFetch).toHaveBeenCalledTimes(1);
    expect(bridge.doPull).toHaveBeenCalledTimes(1);
    expect(bridge.doPush).toHaveBeenCalledTimes(1);
    expect(bridge.closeRepo).toHaveBeenCalledTimes(1);
  });

  it("finds Repositories by the word 'open' (#140)", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    cmdkCtrl.filter("open repo");
    expect((cmdkCtrl.results as any[]).map((r) => r.id)).toContain("repositories");
  });

  it("matches an action by hint text too", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    cmdkCtrl.filter("conflict-resolution");
    expect(cmdkCtrl.results.length).toBe(1);
    expect((cmdkCtrl.results[0] as any).id).toBe("rerere");
  });

  it("matches a commit by subject token", () => {
    setBackendGraph([
      { sha: "aaa1111", subject: "Fix off-by-one bug", an: { n: "Dev" }, refs: [] },
      { sha: "bbb2222", subject: "Add rate limiting", an: { n: "Dev" }, refs: [] },
    ]);
    cmdkCtrl.show();
    cmdkCtrl.filter("rate");
    expect(cmdkCtrl.results.length).toBe(1);
    expect((cmdkCtrl.results[0] as any).sha).toBe("bbb2222");
  });

  it("matches a commit by short sha prefix", () => {
    setBackendGraph([
      { sha: "aaa1111", subject: "Fix off-by-one bug", an: { n: "Dev" }, refs: [] },
      { sha: "bbb2222", subject: "Add rate limiting", an: { n: "Dev" }, refs: [] },
    ]);
    cmdkCtrl.show();
    cmdkCtrl.filter("bbb");
    expect(cmdkCtrl.results.length).toBe(1);
    expect((cmdkCtrl.results[0] as any).subject).toBe("Add rate limiting");
  });

  it("matches a commit by its FULL 40-char hash, not just the short prefix (#43)", () => {
    const full = "bbb2222abcdef0123456789abcdef0123456789a"; // 40 chars; short is bbb2222
    setBackendGraph([
      { sha: "aaa1111", subject: "Fix off-by-one bug", an: { n: "Dev" }, refs: [] },
      { sha: "bbb2222", subject: "Add rate limiting", an: { n: "Dev" }, refs: [] },
    ]);
    (bridge as any).BACKEND.oids = ["aaa1111abcdef0123456789abcdef0123456789a", full]; // full oids parallel to rows
    cmdkCtrl.show();
    cmdkCtrl.filter(full);
    expect(cmdkCtrl.results.length).toBe(1);
    expect((cmdkCtrl.results[0] as any).subject).toBe("Add rate limiting");
  });

  describe("fold rows (focus mode)", () => {
    const members = ["c0ffee1".padEnd(40, "1"), "d00dad2".padEnd(40, "2"), "e1e1e13".padEnd(40, "3")];
    function setFoldGraph() {
      const fold = { count: 3, members, oldest: 1, newest: 2 };
      setBackendGraph([
        { sha: "aaa1111", subject: "zqx tip", an: { n: "Dev" }, refs: [] },
        { sha: "", subject: "", an: { n: "Dev" }, refs: [], fold },
        { sha: "bbb2222", subject: "zqx base", an: { n: "Dev" }, refs: [] },
      ]);
      (bridge as any).BACKEND.oids = ["a".repeat(40), members[0], "b".repeat(40)];
      const idx = new FoldIndex();
      idx.add(1, fold);
      (bridge as any).BACKEND.foldIndex = idx;
    }

    it("never indexes the fold row itself (no commit entry with an empty sha)", () => {
      setFoldGraph();
      cmdkCtrl.show();
      // "dev" is in every row's haystack (the author), the fold row's included.
      cmdkCtrl.filter("dev");
      const commits = cmdkCtrl.results.filter((r: any) => r.type === "commit");
      expect(commits.map((r: any) => r.row)).toEqual([0, 2]);
      expect(commits.some((r: any) => r.sha === "")).toBe(false);
    });

    it("a folded commit's full sha yields one 'folded' result whose run expands it via goToOid", () => {
      setFoldGraph();
      cmdkCtrl.show();
      cmdkCtrl.filter(members[1]);
      const commits = cmdkCtrl.results.filter((r: any) => r.type === "commit") as any[];
      expect(commits).toHaveLength(1);
      expect(commits[0].sha).toBe(members[1]);
      expect(commits[0].subject).toMatch(/folded/i);

      cmdkCtrl.jump(commits[0]);
      expect(bridge.goToOid).toHaveBeenCalledWith(members[1]);
      expect(bridge.select).not.toHaveBeenCalled();
      expect(cmdkCtrl.open).toBe(false);
    });

    it("a 7-char prefix of a folded commit finds it too, resolved to the full oid", () => {
      setFoldGraph();
      cmdkCtrl.show();
      cmdkCtrl.filter("e1e1e13");
      const commits = cmdkCtrl.results.filter((r: any) => r.type === "commit") as any[];
      expect(commits).toHaveLength(1);
      cmdkCtrl.jump(commits[0]);
      expect(bridge.goToOid).toHaveBeenCalledWith(members[2]);
    });

    it("a short or non-hex query never looks into folds", () => {
      setFoldGraph();
      cmdkCtrl.show();
      cmdkCtrl.filter("c0ffe");
      expect(cmdkCtrl.results.filter((r: any) => r.type === "commit")).toEqual([]);
    });
  });

  it("matches a ref by name", () => {
    setBackendGraph([{ sha: "aaa1111", subject: "Add feature", an: { n: "Dev" }, refs: [{ n: "main", t: "head" }] }]);
    cmdkCtrl.show();
    cmdkCtrl.filter("main");
    expect(cmdkCtrl.results.length).toBe(1);
    expect((cmdkCtrl.results[0] as any).type).toBe("ref");
  });

  it("resets sel to 0 on every filter call", () => {
    setBackendGraph([
      { sha: "aaa1111", subject: "one", an: { n: "Dev" }, refs: [] },
      { sha: "bbb2222", subject: "two", an: { n: "Dev" }, refs: [] },
    ]);
    cmdkCtrl.show();
    cmdkCtrl.setSel(1);
    cmdkCtrl.filter("t");
    expect(cmdkCtrl.sel).toBe(0);
  });
});

describe("setSel", () => {
  it("wraps forward past the last result", () => {
    setBackendGraph([
      { sha: "aaa1111", subject: "one", an: { n: "Dev" }, refs: [] },
      { sha: "bbb2222", subject: "two", an: { n: "Dev" }, refs: [] },
    ]);
    cmdkCtrl.show();
    cmdkCtrl.filter("");
    cmdkCtrl.setSel(cmdkCtrl.results.length); // one past the end
    expect(cmdkCtrl.sel).toBe(0);
  });

  it("wraps backward before the first result", () => {
    setBackendGraph([{ sha: "aaa1111", subject: "one", an: { n: "Dev" }, refs: [{ n: "main", t: "head" }] }]);
    cmdkCtrl.show();
    cmdkCtrl.filter("");
    cmdkCtrl.setSel(-1);
    expect(cmdkCtrl.sel).toBe(cmdkCtrl.results.length - 1);
  });

  it("is a no-op (sel stays 0) when there are truly no results (the 7 static actions don't match either)", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    cmdkCtrl.filter("zzz-nothing-matches-this-xyz");
    expect(cmdkCtrl.results.length).toBe(0);
    cmdkCtrl.setSel(3);
    expect(cmdkCtrl.sel).toBe(0);
  });
});

describe("jump", () => {
  it("closes the palette, scrolls, and selects the row", () => {
    setBackendGraph([{ sha: "aaa1111", subject: "one", an: { n: "Dev" }, refs: [] }]);
    cmdkCtrl.show();
    cmdkCtrl.jump({ type: "commit", row: 0, subject: "one", sha: "aaa1111", author: "Dev", hay: "" });
    expect(cmdkCtrl.open).toBe(false);
    expect(bridge.select).toHaveBeenCalledWith(0);
    expect((bridge as any).cv.focus).toHaveBeenCalled();
  });

  it("does nothing for an undefined item", () => {
    cmdkCtrl.jump(undefined);
    expect(bridge.select).not.toHaveBeenCalled();
  });

  it("runs an action item's run() and closes, without touching row-based select/scroll", () => {
    plumbing.open = false;
    cmdkCtrl.jump({ type: "action", id: "plumbing", label: "Plumbing", hint: "", run: () => plumbing.show() });
    expect(cmdkCtrl.open).toBe(false);
    expect(plumbing.open).toBe(true);
    expect(bridge.select).not.toHaveBeenCalled();
  });

  it("closes but does not select when the row is out of range (stale index after a reload)", () => {
    setBackendGraph([{ sha: "aaa1111", subject: "one", an: { n: "Dev" }, refs: [] }]);
    cmdkCtrl.show();
    cmdkCtrl.jump({ type: "commit", row: 99, subject: "gone", sha: "zzz", author: "Dev", hay: "" });
    expect(cmdkCtrl.open).toBe(false);
    expect(bridge.select).not.toHaveBeenCalled();
  });

  it("the Uncommitted Changes action calls bridge.goToUncommitted()", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    cmdkCtrl.filter("uncommitted");
    expect(cmdkCtrl.results.length).toBe(1);
    cmdkCtrl.jump(cmdkCtrl.results[0]);
    expect(bridge.goToUncommitted).toHaveBeenCalled();
  });

  it("the Toggle Focus Mode action calls bridge.toggleFocusMode()", () => {
    setBackendGraph([]);
    cmdkCtrl.show();
    // "focus" alone also finds Focus on Pinned Branches.
    cmdkCtrl.filter("focus mode");
    expect(cmdkCtrl.results.length).toBe(1);
    cmdkCtrl.jump(cmdkCtrl.results[0]);
    expect(bridge.toggleFocusMode).toHaveBeenCalled();
  });
});

describe("hasData", () => {
  it("is false with no graph loaded", () => {
    expect(cmdkCtrl.hasData).toBe(false);
  });

  it("is true once a graph is loaded", () => {
    setBackendGraph([{ sha: "aaa1111", subject: "one", an: { n: "Dev" }, refs: [] }]);
    expect(cmdkCtrl.hasData).toBe(true);
  });
});

describe("hl", () => {
  it("escapes HTML with no active tokens", () => {
    cmdkCtrl.toks = [];
    expect(cmdkCtrl.hl("<script>")).toBe("&lt;script&gt;");
  });

  it("wraps the matched token in <mark>", () => {
    cmdkCtrl.toks = ["rate"];
    expect(cmdkCtrl.hl("Add rate limiting")).toBe("Add <mark>rate</mark> limiting");
  });
});

// ── action ranking ────────────────────────────────────────────────────────
//
// Actions used to be pushed in declaration order with no scoring at all —
// only commits were scored (cmdScore). So an action that matched in its HINT
// outranked one that matched in its LABEL purely by sitting earlier in the
// table. The reported case: "check update" put Settings first, because
// settings_h reads "Theme, cherry-pick defaults, update checks, and this
// repo's git identity" and contains both tokens.
describe("action ranking", () => {
  beforeEach(() => resetCmdk());

  const labels = () =>
    cmdkCtrl.results.filter((r) => r.type === "action").map((r) => (r as { label: string }).label);

  it("puts a label match above an action that only matches in its hint", () => {
    cmdkCtrl.filter("check update");
    const out = labels();
    expect(out.length, "both actions should still MATCH — this is about order, not filtering").toBeGreaterThan(1);
    expect(out[0]).toBe("Check for Updates…");
    expect(out, "Settings still matches, via its hint — it just should not be first").toContain("Settings");
    expect(out.indexOf("Check for Updates…")).toBeLessThan(out.indexOf("Settings"));
  });

  it("puts an exact label above every partial match of it", () => {
    cmdkCtrl.filter("settings");
    expect(labels()[0]).toBe("Settings");
  });

  it("ranks a single token found in a label over the same token in a hint", () => {
    cmdkCtrl.filter("update");
    const out = labels();
    expect(out.indexOf("Check for Updates…")).toBeLessThan(out.indexOf("Settings"));
  });

  it("leaves the curated order alone when there is no query", () => {
    // The empty-query list is a hand-ordered menu, not a search result. Sorting
    // it would be a different feature and a worse one.
    cmdkCtrl.filter("");
    const first = labels();
    cmdkCtrl.filter("");
    expect(labels()).toEqual(first);
    expect(first[0], "the table's own first entry should stay first").not.toBe("Check for Updates…");
  });
});

describe("checkout branch via ⌘K", () => {
  beforeEach(() => {
    resetCmdk();
    sidebarCtrl.head = "main";
    sidebarCtrl.locals = [
      { name: "main", upstream: "origin/main", ahead: 0, behind: 0, sha: "1111111", lastCommitTime: 0 },
      { name: "dev", upstream: "origin/dev", ahead: 1, behind: 0, sha: "2222222", lastCommitTime: 0 },
      { name: "feat/login", upstream: null, ahead: 0, behind: 0, sha: "3333333", lastCommitTime: 0 },
    ];
    sidebarCtrl.remotes = [
      { name: "origin/HEAD", sha: "1111111" } as any,
      { name: "origin/dev", sha: "2222222" } as any,
      { name: "origin/release-v2", sha: "4444444" } as any,
    ];
  });

  it("lists non-HEAD local branches and remote-only branches when typing 'checkout' or 'co '", () => {
    cmdkCtrl.show();
    cmdkCtrl.filter("checkout");
    expect(cmdkCtrl.checkoutMode).toBe(true);
    expect(cmdkCtrl.results.map((r: any) => r.id)).toEqual([
      "checkout:local:dev",
      "checkout:local:feat/login",
      "checkout:remote:origin/release-v2",
    ]);

    // Bare "co" does not hijack normal search ("code", "commit"), while "co " enters checkout mode.
    cmdkCtrl.filter("co");
    expect(cmdkCtrl.checkoutMode).toBe(false);

    cmdkCtrl.filter("co login");
    expect(cmdkCtrl.checkoutMode).toBe(true);
    expect(cmdkCtrl.results.map((r: any) => r.id)).toEqual(["checkout:local:feat/login"]);
  });

  it("selecting the Checkout Branch… action keeps the palette open and enters checkout mode", () => {
    cmdkCtrl.show();
    const action = cmdkCtrl.results.find((r: any) => r.id === "checkout-branch");
    expect(action).toBeDefined();
    cmdkCtrl.jump(action);
    expect(cmdkCtrl.open).toBe(true);
    expect(cmdkCtrl.checkoutMode).toBe(true);
    expect(cmdkCtrl.query).toBe("checkout ");
    expect(cmdkCtrl.results.length).toBe(3);
  });

  it("executes sidebarCtrl.checkout / checkoutRemote when choosing a checkout target", () => {
    const localSpy = vi.spyOn(sidebarCtrl, "checkout").mockResolvedValue(undefined);
    const remoteSpy = vi.spyOn(sidebarCtrl, "checkoutRemote").mockResolvedValue(undefined);

    cmdkCtrl.show();
    cmdkCtrl.filter("checkout dev");
    cmdkCtrl.jump(cmdkCtrl.results[0]);
    expect(cmdkCtrl.open).toBe(false);
    expect(localSpy).toHaveBeenCalledWith("dev");

    cmdkCtrl.show();
    cmdkCtrl.filter("checkout release");
    cmdkCtrl.jump(cmdkCtrl.results[0]);
    expect(cmdkCtrl.open).toBe(false);
    expect(remoteSpy).toHaveBeenCalledWith("origin/release-v2");

    localSpy.mockRestore();
    remoteSpy.mockRestore();
  });

  it("checkoutRef() checks out a branch/remote ref directly (⌘↵ shortcut path)", () => {
    const localSpy = vi.spyOn(sidebarCtrl, "checkout").mockResolvedValue(undefined);
    const remoteSpy = vi.spyOn(sidebarCtrl, "checkoutRemote").mockResolvedValue(undefined);

    cmdkCtrl.show();
    cmdkCtrl.checkoutRef({ type: "ref", name: "dev", kind: "branch", row: 0, sha: "2222222" });
    expect(cmdkCtrl.open).toBe(false);
    expect(localSpy).toHaveBeenCalledWith("dev");

    cmdkCtrl.show();
    cmdkCtrl.checkoutRef({ type: "ref", name: "origin/release-v2", kind: "remote", row: 1, sha: "4444444" });
    expect(cmdkCtrl.open).toBe(false);
    expect(remoteSpy).toHaveBeenCalledWith("origin/release-v2");

    localSpy.mockRestore();
    remoteSpy.mockRestore();
  });
});

// The LLM Resolver's setup lives on Settings → AI, but the only ⌘K route there
// was the generic "Settings" entry, whose hint never says AI — so searching
// "ai"/"llm" found nothing and the feature looked like it had no setup at all.
describe("ai settings entry", () => {
  beforeEach(() => resetCmdk());

  it("ranks first for \"ai\"", () => {
    cmdkCtrl.filter("ai");
    expect((cmdkCtrl.results[0] as any).id).toBe("ai-settings");
  });

  it.each(["llm", "ai", "claude", "ollama"])("lists the AI settings entry for %s", (q) => {
    cmdkCtrl.filter(q);
    expect(cmdkCtrl.results.some((r: any) => r.id === "ai-settings")).toBe(true);
  });

  it("opens Settings on the AI tab, even when Settings was left on another tab", () => {
    settingsCtrl.activeTab = "tama";
    cmdkCtrl.filter("ai conflict");
    const entry = cmdkCtrl.results.find((r: any) => r.id === "ai-settings") as any;
    expect(entry).toBeTruthy();
    entry.run();
    expect(settingsCtrl.open).toBe(true);
    expect(settingsCtrl.activeTab).toBe("ai");
  });

  it("carries no shortcut badge", () => {
    cmdkCtrl.filter("llm");
    const entry = cmdkCtrl.results.find((r: any) => r.id === "ai-settings") as any;
    expect(entry).toBeTruthy();
    expect(entry.shortcut).toBeUndefined();
  });
});

// The entry exists so people can FIND the AI setup; it should use the same
// words as the screen it opens, in every locale.
describe("ai settings entry copy", () => {
  it.each(["en", "zh", "ko"])("%s: label and hint use the Settings → AI wording", async (loc) => {
    const cmdk = (await import(`../../i18n/locales/${loc}/cmdk.ts`)).default;
    const ai = (await import(`../../i18n/locales/${loc}/aisettings.ts`)).default;
    expect(cmdk.ai_settings).toBe(ai.heading + "…");
    expect(cmdk.ai_settings_h.toLowerCase()).toContain(ai.provider.toLowerCase());
  });
});

describe("appearance settings entry", () => {
  beforeEach(() => resetCmdk());

  it.each(["appearance", "theme", "dark", "light"])("lists Change Appearance for %s", (q) => {
    cmdkCtrl.filter(q);
    expect(cmdkCtrl.results.some((r: any) => r.id === "toggle-theme")).toBe(true);
  });

  it("opens Settings on General and targets the Appearance picker", () => {
    settingsCtrl.activeTab = "tama";
    cmdkCtrl.filter("appearance");
    const entry = cmdkCtrl.results.find((r: any) => r.id === "toggle-theme") as any;
    expect(entry).toBeTruthy();
    entry.run();
    expect(settingsCtrl.open).toBe(true);
    expect(settingsCtrl.activeTab).toBe("general");
    expect(settingsCtrl.focusTarget).toBe("appearance");
  });
});
