// Tests for the sidebar (refs tree + branch context menu) controller.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../legacy/bridge", () => ({
  CUR_REPO: "/repo",
  tama: { set: vi.fn(), say: vi.fn(), warn: vi.fn(), event: vi.fn() },
  reloadGraph: vi.fn(async () => {}),
  armDanger: vi.fn(),
  updateBranchPill: vi.fn(),
  relTime: (t: number) => t + "s ago",
  enterSubmodule: vi.fn(),
  goToOid: vi.fn(() => true),
  // Design-mode-only label fallback (legacy/main.ts's goToRefLabel returns false
  // outright whenever a real repo is loaded) — default false so every test that
  // isn't about it keeps falling through to the message-selection ladder.
  goToRefLabel: vi.fn(() => false),
  collapseAllFolds: vi.fn(),
  get graphStreamComplete() {
    return mockStreamComplete;
  },
  get graphIncomplete() {
    return mockGraphIncomplete;
  },
}));

let mockInTauri = false;
let mockStreamComplete = true;
let mockGraphIncomplete = false;
vi.mock("../../ipc/env", () => ({
  get IN_TAURI() {
    return mockInTauri;
  },
}));

// A "just committed" timestamp for LocalBranch fixtures that don't care about
// staleness (see recomputeAutoVisibility's own STALE_DAYS doc comment) — a
// single shared constant (not a fresh Date.now() at each call site) so two
// fixtures built at slightly different moments still compare equal under
// toEqual.
const NOW = Date.now() / 1000;

vi.mock("../../ipc/bindings", () => ({
  commands: {
    listRefs: vi.fn(),
    checkout: vi.fn(),
    checkoutDiscard: vi.fn(),
    createBranch: vi.fn(),
    deleteBranch: vi.fn(),
    renameBranch: vi.fn(),
    resetBranchToUpstream: vi.fn(),
    createTag: vi.fn(),
    deleteTag: vi.fn(),
    pushTag: vi.fn(),
    pushBranch: vi.fn(),
    deleteRemoteBranch: vi.fn(),
    stashSave: vi.fn(),
    stashList: vi.fn(),
    stashApply: vi.fn(),
    stashPop: vi.fn(),
    submoduleStatus: vi.fn(),
    submoduleInit: vi.fn(),
    submoduleUpdate: vi.fn(),
    submoduleAdd: vi.fn(),
    submoduleSync: vi.fn(),
    submoduleDeinit: vi.fn(),
    submoduleRemove: vi.fn(),
    getVisibleBranches: vi.fn(),
    setVisibleBranches: vi.fn(),
    branchMergeStatus: vi.fn(),
    getPinned: vi.fn(),
    setPinned: vi.fn(),
    setFocusPinned: vi.fn(),
  },
}));

vi.mock("../resolver/resolver.svelte.ts", () => ({
  resolver: {
    openDemo: vi.fn(),
    startRebase: vi.fn(async () => {}),
    startMerge: vi.fn(async () => {}),
    startMergeSquash: vi.fn(async () => {}),
    openStashConflict: vi.fn(async () => {}),
  },
}));

vi.mock("../rangesummary/rangesummary.svelte.ts", () => ({
  rangeSummaryCtrl: { openAt: vi.fn(async () => {}) },
}));

import * as bridge from "../../legacy/bridge";
import { commands } from "../../ipc/bindings";
import { t } from "@/i18n/i18n.svelte.ts";
import { resolver } from "../resolver/resolver.svelte.ts";
import { rangeSummaryCtrl } from "../rangesummary/rangesummary.svelte.ts";
import { addExpanded, clearExpanded, expandedFor } from "@/legacy/folds";
import {
  pinnedRows,
  sidebarCtrl,
  submoduleAction,
  submoduleNeedsForceConfirm,
  submoduleCanOpen,
  SUBMODULES_ALL,
  SUBMODULES_SYNC_ALL,
  buildRefRows,
  refFolderPaths,
  remoteHead,
} from "./sidebar.svelte.ts";

function ok<T>(data: T): { status: "ok"; data: T } {
  return { status: "ok", data };
}
function err(error: string): { status: "error"; error: string } {
  return { status: "error", error };
}

function resetAll() {
  sidebarCtrl.folderOpen = {};
  sidebarCtrl.locals = [];
  sidebarCtrl.remotes = [];
  sidebarCtrl.tags = [];
  sidebarCtrl.submodules = [];
  sidebarCtrl.head = null;
  sidebarCtrl.visibleLocal = null;
  sidebarCtrl.visibleRemote = null;
  sidebarCtrl.autoMode = false;
  sidebarCtrl.snapshots = [];
  sidebarCtrl.filter = "";
  sidebarCtrl.busy = false;
  sidebarCtrl.menu = null;
  sidebarCtrl.tagMenu = null;
  sidebarCtrl.mergeMenu = null;
  sidebarCtrl.dirtyCheckoutMenu = null;
  sidebarCtrl.checkoutConfirm = null;
  sidebarCtrl.pushMenu = null;
  sidebarCtrl.pushBranchInput = "";
  sidebarCtrl.newTagOpen = false;
  sidebarCtrl.newTagName = "";
  sidebarCtrl.newTagMessage = "";
  sidebarCtrl.newTagFrom = "";
  sidebarCtrl.hasRepo = false;
  sidebarCtrl.copiedSnapshotSha = "";
  sidebarCtrl.copiedBranch = "";
  sidebarCtrl.submodulesRecursive = false;
  sidebarCtrl.newSubmoduleOpen = false;
  sidebarCtrl.newSubmoduleUrl = "";
  sidebarCtrl.newSubmodulePath = "";
  sidebarCtrl.newSubmoduleBranch = "";
  sidebarCtrl.pinned = [];
  sidebarCtrl.focusPinned = false;
  sidebarCtrl.expandedCount = 0;
  clearExpanded("/repo");
  mockInTauri = false;
  mockStreamComplete = true;
  mockGraphIncomplete = false;
  // A jump warning held from a previous test (see warnJumpFailed's hold) must
  // not fire into the next one's mocks.
  sidebarCtrl.cancelJumpWarning();
  vi.clearAllMocks();
  // Default: no submodules, so the many pre-existing "refresh"/checkout/etc.
  // tests below that never touch submodule_status at all don't have to care
  // that refresh() now also fires it in parallel — only the "submodules"
  // describe block overrides this per-test.
  vi.mocked(commands.submoduleStatus).mockResolvedValue(ok([]));
  // Default: no branch-visibility filter, same "don't make every other test
  // care about this" reasoning as submoduleStatus above — only the
  // "branch visibility" describe block overrides this per-test.
  vi.mocked(commands.getVisibleBranches).mockResolvedValue(ok({ local: null, remote: null, auto: false }));
  // Default: persisting succeeds. persistVisibleBranches checks this Result and
  // skips the graph reload when it failed, so without a default every test that
  // changes visibility would take the failure path instead.
  vi.mocked(commands.setVisibleBranches).mockResolvedValue(ok(null));
  // Default: nothing pinned, focus off, and every pin/focus write succeeds.
  vi.mocked(commands.getPinned).mockResolvedValue(ok({ refs: [], focus: false }));
  vi.mocked(commands.setPinned).mockResolvedValue(ok(null));
  vi.mocked(commands.setFocusPinned).mockResolvedValue(ok(null));
}

beforeEach(() => {
  resetAll();
});

describe("isolation", () => {
  it("never touches the DOM #cv canvas that legacy/main.ts would require", () => {
    expect(document.getElementById("cv")).toBeNull();
    expect(sidebarCtrl).toBeDefined();
  });
});

describe("refresh", () => {
  it("design mode: seeds demo refs and updates the branch pill", async () => {
    mockInTauri = false;
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.locals.length).toBeGreaterThan(0);
    expect(sidebarCtrl.head).toBe("main");
    expect(sidebarCtrl.hasRepo).toBe(true);
    expect(commands.listRefs).not.toHaveBeenCalled();
    expect(bridge.updateBranchPill).toHaveBeenCalled();
  });

  it("real mode: populates from commands.listRefs", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValueOnce(
      ok({
        head: "main",
        locals: [{ name: "main", sha: "abc1234", ahead: 1, behind: 0, upstream: "origin/main", lastCommitTime: NOW }],
        remotes: [{ name: "origin/main", sha: "abc1234" }],
        tags: [{ name: "v1.0.0", sha: "abc1234" }],
      }),
    );
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.locals).toEqual([{ name: "main", sha: "abc1234", ahead: 1, behind: 0, upstream: "origin/main", lastCommitTime: NOW }]);
    expect(sidebarCtrl.head).toBe("main");
    expect(sidebarCtrl.hasRepo).toBe(true);
    expect(bridge.updateBranchPill).toHaveBeenCalledWith("main", sidebarCtrl.locals);
  });

  it("real mode: logs and leaves ref state untouched on error, but hasRepo still flips (a repo IS open, listing just failed)", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValueOnce(err("repo not found"));
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.locals).toEqual([]);
    expect(sidebarCtrl.hasRepo).toBe(true);
  });

  it("real mode: no-ops without a repo path, hasRepo stays false", async () => {
    mockInTauri = true;
    await sidebarCtrl.refresh("");
    expect(commands.listRefs).not.toHaveBeenCalled();
    expect(commands.submoduleStatus).not.toHaveBeenCalled();
    expect(sidebarCtrl.hasRepo).toBe(false);
  });

  it("real mode: also populates the branch-visibility filter from commands.getVisibleBranches", async () => {
    mockInTauri = true;
    vi.mocked(commands.getVisibleBranches).mockResolvedValueOnce(ok({ local: ["main"], remote: [], auto: false }));
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.visibleLocal).toEqual(["main"]);
    expect(sidebarCtrl.visibleRemote).toEqual([]);
    expect(sidebarCtrl.autoMode).toBe(false);
  });

  it("real mode: auto mode recomputes the filter after refs are loaded, using fresh ahead/behind + merge data", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValueOnce(
      ok({
        head: "main",
        locals: [
          { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: NOW },
          { name: "feature", sha: "b", ahead: 2, behind: 0, upstream: "origin/feature", lastCommitTime: NOW },
          { name: "merged-done", sha: "c", ahead: 0, behind: 0, upstream: "origin/merged-done", lastCommitTime: NOW },
        ],
        remotes: [],
        tags: [],
      }),
    );
    vi.mocked(commands.getVisibleBranches).mockResolvedValueOnce(ok({ local: null, remote: null, auto: true }));
    vi.mocked(commands.branchMergeStatus).mockResolvedValueOnce(ok({ defaultBranch: "main", merged: ["merged-done"] }));
    vi.mocked(commands.setVisibleBranches).mockResolvedValueOnce(ok(null));

    await sidebarCtrl.refresh("/repo");

    expect(sidebarCtrl.autoMode).toBe(true);
    // main (current) and feature (unpushed) are kept; merged-done is merged
    // into main AND has nothing unpushed, so auto mode hides it.
    expect(sidebarCtrl.visibleLocal).toEqual(["main", "feature"]);
    expect(sidebarCtrl.visibleRemote).toBeNull();
    expect(commands.setVisibleBranches).toHaveBeenCalledWith("/repo", true, ["main", "feature"], null);
  });
});

describe("branch visibility", () => {
  it("isBranchVisible: everything is visible when no filter is set (null)", () => {
    sidebarCtrl.visibleLocal = null;
    sidebarCtrl.visibleRemote = null;
    expect(sidebarCtrl.isBranchVisible("local", "anything")).toBe(true);
    expect(sidebarCtrl.isBranchVisible("remote", "origin/anything")).toBe(true);
  });

  it("isBranchVisible: only names in the set are visible once filtering", () => {
    sidebarCtrl.visibleLocal = ["main"];
    expect(sidebarCtrl.isBranchVisible("local", "main")).toBe(true);
    expect(sidebarCtrl.isBranchVisible("local", "other")).toBe(false);
  });

  it("isFiltering reflects whether either set is non-null", () => {
    sidebarCtrl.visibleLocal = null;
    sidebarCtrl.visibleRemote = null;
    expect(sidebarCtrl.isFiltering).toBe(false);
    sidebarCtrl.visibleLocal = ["main"];
    expect(sidebarCtrl.isFiltering).toBe(true);
  });

  it("toggleBranchVisible: first toggle (hiding one) seeds from the full current list, not empty", async () => {
    mockInTauri = true;
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
      { name: "dev", sha: "b", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
    ];
    sidebarCtrl.visibleLocal = null; // unfiltered
    await sidebarCtrl.toggleBranchVisible("/repo", "local", "dev");
    expect(sidebarCtrl.visibleLocal).toEqual(["main"]);
    expect(commands.setVisibleBranches).toHaveBeenCalledWith("/repo", false, ["main"], null);
    // forceFull — see persistVisibleBranches' own doc comment.
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true, true);
  });

  it("toggleBranchVisible: a manual toggle turns auto mode off (grabbing the wheel exits autopilot)", async () => {
    mockInTauri = true;
    sidebarCtrl.autoMode = true;
    sidebarCtrl.locals = [{ name: "main", sha: "a", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    sidebarCtrl.visibleLocal = ["main"];
    await sidebarCtrl.toggleBranchVisible("/repo", "local", "main");
    expect(sidebarCtrl.autoMode).toBe(false);
    expect(commands.setVisibleBranches).toHaveBeenCalledWith("/repo", false, [], null);
  });

  it("toggleBranchVisible: toggling an already-hidden name back on re-adds just that name", async () => {
    mockInTauri = true;
    sidebarCtrl.visibleLocal = ["main"];
    await sidebarCtrl.toggleBranchVisible("/repo", "local", "dev");
    expect(sidebarCtrl.visibleLocal).toEqual(["main", "dev"]);
  });

  it("toggleBranchVisible: works independently for remote branches", async () => {
    mockInTauri = true;
    sidebarCtrl.remotes = [{ name: "origin/main", sha: "a" }, { name: "origin/dev", sha: "b" }];
    sidebarCtrl.visibleRemote = null;
    await sidebarCtrl.toggleBranchVisible("/repo", "remote", "origin/dev");
    expect(sidebarCtrl.visibleRemote).toEqual(["origin/main"]);
    // toggling a remote must not touch the local filter
    expect(sidebarCtrl.visibleLocal).toBeNull();
  });

  it("showAllBranches resets both sets AND auto mode to null/off, and persists", async () => {
    mockInTauri = true;
    sidebarCtrl.autoMode = true;
    sidebarCtrl.visibleLocal = ["main"];
    sidebarCtrl.visibleRemote = [];
    await sidebarCtrl.showAllBranches("/repo");
    expect(sidebarCtrl.autoMode).toBe(false);
    expect(sidebarCtrl.visibleLocal).toBeNull();
    expect(sidebarCtrl.visibleRemote).toBeNull();
    expect(commands.setVisibleBranches).toHaveBeenCalledWith("/repo", false, null, null);
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true, true);
  });

  it("hideAllBranches sets both sets to [] (not null) AND turns off auto mode, and persists", async () => {
    mockInTauri = true;
    sidebarCtrl.autoMode = true;
    sidebarCtrl.visibleLocal = null;
    sidebarCtrl.visibleRemote = ["origin/main"];
    await sidebarCtrl.hideAllBranches("/repo");
    expect(sidebarCtrl.autoMode).toBe(false);
    // [] (not null) is load-bearing — isBranchVisible treats null as "no
    // filter, show everything" and only an empty array as "show nothing".
    expect(sidebarCtrl.visibleLocal).toEqual([]);
    expect(sidebarCtrl.visibleRemote).toEqual([]);
    expect(commands.setVisibleBranches).toHaveBeenCalledWith("/repo", false, [], []);
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true, true);
  });

  // REGRESSION: every visibility change must force a FULL graph reload.
  //
  // A visibility change decides which commits the graph walks from, so it adds
  // or removes rows — something reloadGraph's fast path cannot express, since
  // all it does is remap ref chips over rows that are already loaded. Omitting
  // forceFull once left the filter persisted and applied while the graph kept
  // every commit, because a visibility toggle moves no ref and does not move
  // HEAD, so that path classified it as a pure working-tree change and returned
  // successfully having done nothing.
  //
  // Asserted per entry point rather than once, since each reaches
  // persistVisibleBranches by its own route.
  it.each([
    ["toggleBranchVisible", () => sidebarCtrl.toggleBranchVisible("/repo", "local", "dev")],
    ["showAllBranches", () => sidebarCtrl.showAllBranches("/repo")],
    ["hideAllBranches", () => sidebarCtrl.hideAllBranches("/repo")],
    ["toggleAutoMode", () => sidebarCtrl.toggleAutoMode("/repo")],
  ])("%s forces a full graph reload, never the fast path", async (_name, act) => {
    mockInTauri = true;
    vi.mocked(commands.branchMergeStatus).mockResolvedValue(ok({ defaultBranch: "main", merged: [] }));
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
      { name: "dev", sha: "b", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
    ];
    await act();
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true, true);
    // Never the fast-path-eligible single-argument form.
    expect(bridge.reloadGraph).not.toHaveBeenCalledWith(true);
  });

  // The flip side of forcing a full reload: a full reload is expensive, and it
  // ends by re-reading the persisted filter. If persisting failed there is
  // nothing new to walk to, so paying for the walk would only put the old
  // picture back on screen — with the checkbox silently snapping back and no
  // word to the user about why.
  it.each([
    ["a rejected Result", () => vi.mocked(commands.setVisibleBranches).mockResolvedValue({ status: "error", error: "read-only registry" })],
    ["a thrown error", () => vi.mocked(commands.setVisibleBranches).mockRejectedValue(new Error("ipc down"))],
  ])("a visibility change that fails to persist (%s) warns instead of reloading the graph", async (_name, failPersist) => {
    mockInTauri = true;
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
      { name: "dev", sha: "b", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
    ];
    failPersist();
    // What the backend still has: the unfiltered state the toggle tried to leave.
    vi.mocked(commands.getVisibleBranches).mockResolvedValue(ok({ local: null, remote: null, auto: false }));

    await sidebarCtrl.toggleBranchVisible("/repo", "local", "dev");

    expect(bridge.reloadGraph).not.toHaveBeenCalled();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("Couldn't save"));
    // Re-read from the backend, so the sidebar shows the filter that's really
    // stored rather than the one it failed to store.
    expect(commands.getVisibleBranches).toHaveBeenCalledWith("/repo");
    expect(sidebarCtrl.visibleLocal).toBeNull();
  });

  it("hideAllBranches makes isBranchVisible false for every branch", async () => {
    mockInTauri = true;
    sidebarCtrl.locals = [{ name: "main", sha: "a", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    await sidebarCtrl.hideAllBranches("/repo");
    expect(sidebarCtrl.isBranchVisible("local", "main")).toBe(false);
  });

  it("toggleAutoMode: turning it on recomputes+persists immediately (current branch + unpushed + unmerged kept)", async () => {
    mockInTauri = true;
    sidebarCtrl.head = "main";
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: NOW },
      { name: "no-upstream", sha: "b", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
      { name: "merged-and-pushed", sha: "c", ahead: 0, behind: 0, upstream: "origin/merged-and-pushed", lastCommitTime: NOW },
    ];
    vi.mocked(commands.branchMergeStatus).mockResolvedValueOnce(ok({ defaultBranch: "main", merged: ["merged-and-pushed"] }));

    await sidebarCtrl.toggleAutoMode("/repo");

    expect(sidebarCtrl.autoMode).toBe(true);
    expect(sidebarCtrl.visibleLocal).toEqual(["main", "no-upstream"]);
    expect(commands.setVisibleBranches).toHaveBeenCalledWith("/repo", true, ["main", "no-upstream"], null);
  });

  it("recomputeAutoVisibility: a branch merged into default but with NO upstream is still hidden (regression — used to stay visible forever)", async () => {
    mockInTauri = true;
    sidebarCtrl.head = "main";
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: NOW },
      // Never pushed at all (e.g. a local-only topic branch, or its remote
      // counterpart was deleted after a squash-merge) — upstream: null, but
      // it IS fully merged into main. Must be hidden just like a merged
      // branch that happens to have upstream tracking.
      { name: "merged-no-upstream", sha: "b", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
      { name: "unmerged-no-upstream", sha: "c", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
    ];
    vi.mocked(commands.branchMergeStatus).mockResolvedValueOnce(ok({ defaultBranch: "main", merged: ["merged-no-upstream"] }));

    await sidebarCtrl.recomputeAutoVisibility("/repo");

    expect(sidebarCtrl.visibleLocal).toEqual(["main", "unmerged-no-upstream"]);
  });

  it("recomputeAutoVisibility: recomputing to the SAME set a second time skips persist/reload entirely (regression — this used to loop forever, since reloadGraph's own tail re-triggers this exact method in auto mode)", async () => {
    mockInTauri = true;
    sidebarCtrl.head = "main";
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: NOW },
      { name: "topic", sha: "b", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
    ];
    vi.mocked(commands.branchMergeStatus).mockResolvedValue(ok({ defaultBranch: "main", merged: [] }));

    await sidebarCtrl.recomputeAutoVisibility("/repo");
    expect(sidebarCtrl.visibleLocal).toEqual(["main", "topic"]);
    expect(commands.setVisibleBranches).toHaveBeenCalledTimes(1);
    expect(bridge.reloadGraph).toHaveBeenCalledTimes(1);

    // Nothing about the repo changed — this is exactly what happens when
    // reloadGraph's own tail calls sidebarCtrl.refresh() -> recomputeAutoVisibility
    // again right after the call above. Must be a no-op, not another
    // persist+reload (which would itself trigger another refresh, forever).
    await sidebarCtrl.recomputeAutoVisibility("/repo");
    expect(sidebarCtrl.visibleLocal).toEqual(["main", "topic"]);
    expect(commands.setVisibleBranches).toHaveBeenCalledTimes(1);
    expect(bridge.reloadGraph).toHaveBeenCalledTimes(1);
  });

  it("toggleAutoMode: turning it off is a full reset, same as showAllBranches", async () => {
    mockInTauri = true;
    sidebarCtrl.autoMode = true;
    sidebarCtrl.visibleLocal = ["main"];
    await sidebarCtrl.toggleAutoMode("/repo");
    expect(sidebarCtrl.autoMode).toBe(false);
    expect(sidebarCtrl.visibleLocal).toBeNull();
    expect(commands.branchMergeStatus).not.toHaveBeenCalled();
  });

  it("recomputeAutoVisibility: when branch_merge_status can't resolve a default branch, nothing is hidden purely from merge status", async () => {
    mockInTauri = true;
    sidebarCtrl.head = "main";
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: NOW },
      { name: "old-but-unresolved", sha: "b", ahead: 0, behind: 0, upstream: "origin/old-but-unresolved", lastCommitTime: NOW },
    ];
    vi.mocked(commands.branchMergeStatus).mockResolvedValueOnce(ok({ defaultBranch: null, merged: [] }));

    await sidebarCtrl.recomputeAutoVisibility("/repo");

    expect(sidebarCtrl.visibleLocal).toEqual(["main", "old-but-unresolved"]);
  });

  it("recomputeAutoVisibility: design mode still filters from local ahead/upstream data, just skipping the merge-status term (no backend to ask)", async () => {
    mockInTauri = false;
    sidebarCtrl.head = "main";
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 2, behind: null, upstream: "origin/main", lastCommitTime: NOW },
      { name: "feat/inline-diff", sha: "b", ahead: null, behind: 3, upstream: "origin/feat/inline-diff", lastCommitTime: NOW },
      { name: "fix/lane-cull", sha: "c", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
    ];
    await sidebarCtrl.recomputeAutoVisibility("/repo");
    // main (current + ahead) and fix/lane-cull (no upstream) are kept;
    // feat/inline-diff has nothing ahead and a real upstream, so with no
    // merge data to fall back on it's the one case design mode can't tell
    // apart from "already merged" — dropped, same as toggling Auto used to
    // silently do nothing at all (this at least narrows the list visibly).
    expect(sidebarCtrl.visibleLocal).toEqual(["main", "fix/lane-cull"]);
    expect(commands.branchMergeStatus).not.toHaveBeenCalled();
  });

  it("recomputeAutoVisibility: a STALE unmerged branch is hidden (regression — a repo whose local branches are permanently-parallel release lines, e.g. cpython's 3.10/3.11/3.13 alongside main, never becomes 'merged into default' for ANY of them, so the merge-status check alone left almost everything visible forever)", async () => {
    mockInTauri = true;
    sidebarCtrl.head = "main";
    const STALE_DAYS = 90;
    const old = NOW - (STALE_DAYS + 1) * 86400;
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: NOW },
      // Neither merged nor pushed-ahead, and hasn't been touched in over 90
      // days — exactly the "old release/maintenance branch nobody's actively
      // working on" case this fix targets.
      { name: "release/3.10", sha: "b", ahead: null, behind: null, upstream: null, lastCommitTime: old },
      // Same unmerged/no-upstream shape, but recently touched — an actively
      // maintained branch must NOT disappear just for having no upstream.
      { name: "release/3.13", sha: "c", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
    ];
    vi.mocked(commands.branchMergeStatus).mockResolvedValue(ok({ defaultBranch: "main", merged: [] }));

    await sidebarCtrl.recomputeAutoVisibility("/repo");

    expect(sidebarCtrl.visibleLocal).toEqual(["main", "release/3.13"]);
  });

  it("recomputeAutoVisibility: staleness never hides the current branch or one with unpushed commits", async () => {
    mockInTauri = true;
    sidebarCtrl.head = "main";
    const old = NOW - 365 * 86400; // a year old
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: old },
      { name: "ancient-but-unpushed", sha: "b", ahead: 1, behind: 0, upstream: "origin/ancient-but-unpushed", lastCommitTime: old },
    ];
    vi.mocked(commands.branchMergeStatus).mockResolvedValue(ok({ defaultBranch: "main", merged: [] }));

    await sidebarCtrl.recomputeAutoVisibility("/repo");

    expect(sidebarCtrl.visibleLocal).toEqual(["main", "ancient-but-unpushed"]);
  });

  it("recomputeAutoVisibility: more unmerged-but-recent branches than MAX_AUTO_CANDIDATES are capped, keeping the MOST recently active ones", async () => {
    // Regression test for "Auto still isn't smart enough" — the old filter
    // had no upper bound at all, so a repo with a dozen+ branches that were
    // all individually "recent enough and technically unmerged" just showed
    // every single one. 12 candidate branches here, one every 5 days apart —
    // only the 10 most recent (MAX_AUTO_CANDIDATES) should survive; the two
    // oldest (branch-10, branch-11) must be dropped even though they're well
    // within the old 90-day STALE_DAYS window on their own.
    mockInTauri = true;
    sidebarCtrl.head = "main";
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: NOW },
      ...Array.from({ length: 12 }, (_, i) => ({
        name: `branch-${i}`,
        sha: `s${i}`,
        ahead: null,
        behind: null,
        upstream: null,
        lastCommitTime: NOW - i * 5 * 86400,
      })),
    ];
    vi.mocked(commands.branchMergeStatus).mockResolvedValue(ok({ defaultBranch: "main", merged: [] }));

    await sidebarCtrl.recomputeAutoVisibility("/repo");

    expect(sidebarCtrl.visibleLocal).toEqual([
      "main",
      "branch-0",
      "branch-1",
      "branch-2",
      "branch-3",
      "branch-4",
      "branch-5",
      "branch-6",
      "branch-7",
      "branch-8",
      "branch-9",
    ]);
    expect(sidebarCtrl.visibleLocal).not.toContain("branch-10");
    expect(sidebarCtrl.visibleLocal).not.toContain("branch-11");
  });

  it("recomputeAutoVisibility: a branch with unpushed commits is never subject to the recent-candidates cap", async () => {
    // The `always` tier (current branch + anything ahead of its upstream)
    // bypasses ranking/capping entirely — 11 unpushed branches (one more
    // than MAX_AUTO_CANDIDATES) must ALL stay visible, unlike the capped
    // "unmerged but not ahead" tier covered by the test above.
    mockInTauri = true;
    sidebarCtrl.head = "main";
    sidebarCtrl.locals = [
      { name: "main", sha: "a", ahead: 0, behind: 0, upstream: "origin/main", lastCommitTime: NOW },
      ...Array.from({ length: 11 }, (_, i) => ({
        name: `wip-${i}`,
        sha: `s${i}`,
        ahead: 1,
        behind: 0,
        upstream: `origin/wip-${i}`,
        lastCommitTime: NOW - 400 * 86400, // ancient, but ahead>0 must still win
      })),
    ];
    vi.mocked(commands.branchMergeStatus).mockResolvedValue(ok({ defaultBranch: "main", merged: [] }));

    await sidebarCtrl.recomputeAutoVisibility("/repo");

    expect(sidebarCtrl.visibleLocal).toHaveLength(12); // main + all 11 wip-* branches
    for (let i = 0; i < 11; i++) expect(sidebarCtrl.visibleLocal).toContain(`wip-${i}`);
  });

  it("design mode: toggling updates local state only, no IPC call, no graph reload", async () => {
    mockInTauri = false;
    sidebarCtrl.locals = [{ name: "main", sha: "a", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    sidebarCtrl.visibleLocal = null;
    await sidebarCtrl.toggleBranchVisible("/repo", "local", "main");
    expect(sidebarCtrl.visibleLocal).toEqual([]);
    expect(commands.setVisibleBranches).not.toHaveBeenCalled();
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
  });
});

describe("submodules", () => {
  it("design mode: seeds demo submodules covering all 5 statuses", async () => {
    mockInTauri = false;
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.submodules.length).toBeGreaterThan(0);
    expect(commands.submoduleStatus).not.toHaveBeenCalled();
    expect(new Set(sidebarCtrl.submodules.map((s) => s.status))).toEqual(new Set(["clean", "dirty", "out-of-date", "not-initialized", "conflicted"]));
  });

  it("real mode: populates from commands.submoduleStatus, in parallel with list_refs", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValueOnce(ok({ head: "main", locals: [], remotes: [], tags: [] }));
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(
      ok([
        { name: "vendor/a", path: "vendor/a", absolutePath: "/repo/vendor/a", url: "https://example.com/a.git", status: "clean", headSha: "aaa1111", workdirSha: "aaa1111" },
        { name: "vendor/b", path: "vendor/b", absolutePath: "/repo/vendor/b", url: "https://example.com/b.git", status: "dirty", headSha: "bbb2222", workdirSha: "bbb2222" },
      ]),
    );
    await sidebarCtrl.refresh("/repo");
    expect(commands.submoduleStatus).toHaveBeenCalledWith("/repo");
    expect(sidebarCtrl.submodules).toEqual([
      { name: "vendor/a", path: "vendor/a", absolutePath: "/repo/vendor/a", url: "https://example.com/a.git", status: "clean", headSha: "aaa1111", workdirSha: "aaa1111" },
      { name: "vendor/b", path: "vendor/b", absolutePath: "/repo/vendor/b", url: "https://example.com/b.git", status: "dirty", headSha: "bbb2222", workdirSha: "bbb2222" },
    ]);
  });

  it("real mode: each of the 5 backend statuses passes through to state unchanged (the view keys its status chip color off this exact string)", async () => {
    mockInTauri = true;
    const fixture = [
      { name: "a", path: "a", absolutePath: "/repo/a", url: null, status: "not-initialized", headSha: "sha1", workdirSha: null },
      { name: "b", path: "b", absolutePath: "/repo/b", url: null, status: "out-of-date", headSha: "sha2", workdirSha: "sha3" },
      { name: "c", path: "c", absolutePath: "/repo/c", url: null, status: "dirty", headSha: "sha4", workdirSha: "sha4" },
      { name: "d", path: "d", absolutePath: "/repo/d", url: null, status: "clean", headSha: "sha5", workdirSha: "sha5" },
      { name: "e", path: "e", absolutePath: "/repo/e", url: null, status: "conflicted", headSha: "sha6", workdirSha: "sha7" },
    ];
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok(fixture));
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.submodules.map((s) => s.status)).toEqual(["not-initialized", "out-of-date", "dirty", "clean", "conflicted"]);
  });

  it("real mode: a conflicted submodule (Bug 3 — merge-conflicted gitlink) reports differing head/workdir shas, never 'clean'", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(
      ok([{ name: "sub", path: "sub", absolutePath: "/repo/sub", url: null, status: "conflicted", headSha: "c1c1c1c", workdirSha: "c0c0c0c" }]),
    );
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.submodules).toEqual([{ name: "sub", path: "sub", absolutePath: "/repo/sub", url: null, status: "conflicted", headSha: "c1c1c1c", workdirSha: "c0c0c0c" }]);
    expect(sidebarCtrl.submodules[0].status).not.toBe("clean");
  });

  it("real mode: an unreadable submodule (CRASH FIX — cyclic nested-submodule reference) passes through unchanged, never 'clean'", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(
      ok([{ name: "sub", path: "sub", absolutePath: "/repo/sub", url: null, status: "unreadable", headSha: "c1c1c1c", workdirSha: "c0c0c0c" }]),
    );
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.submodules).toEqual([{ name: "sub", path: "sub", absolutePath: "/repo/sub", url: null, status: "unreadable", headSha: "c1c1c1c", workdirSha: "c0c0c0c" }]);
    expect(sidebarCtrl.submodules[0].status).not.toBe("clean");
  });

  it("real mode: empty list clears submodules", async () => {
    mockInTauri = true;
    sidebarCtrl.submodules = [{ name: "old", path: "old", absolutePath: "/repo/old", url: null, status: "clean", headSha: "x", workdirSha: "x" }];
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.submodules).toEqual([]);
  });

  it("real mode: logs and leaves submodule state untouched on error", async () => {
    mockInTauri = true;
    const prior = [{ name: "old", path: "old", absolutePath: "/repo/old", url: null, status: "clean", headSha: "x", workdirSha: "x" }];
    sidebarCtrl.submodules = prior;
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(err("not a repo"));
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.submodules).toEqual(prior);
  });

  it("real mode: a list_refs failure doesn't block submodule_status from firing (independent, parallel reads)", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValueOnce(err("repo not found"));
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(
      ok([{ name: "vendor/a", path: "vendor/a", absolutePath: "/repo/vendor/a", url: null, status: "clean", headSha: "aaa", workdirSha: "aaa" }]),
    );
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.submodules).toEqual([{ name: "vendor/a", path: "vendor/a", absolutePath: "/repo/vendor/a", url: null, status: "clean", headSha: "aaa", workdirSha: "aaa" }]);
  });
});

describe("submoduleAction (row action gate)", () => {
  it("not-initialized -> init", () => {
    expect(submoduleAction("not-initialized")).toBe("init");
  });

  it("out-of-date -> update", () => {
    expect(submoduleAction("out-of-date")).toBe("update");
  });

  it("dirty -> blocked (a disabled button is shown, not absent)", () => {
    expect(submoduleAction("dirty")).toBe("blocked");
  });

  it("conflicted -> blocked", () => {
    expect(submoduleAction("conflicted")).toBe("blocked");
  });

  it("clean -> null (no action button at all)", () => {
    expect(submoduleAction("clean")).toBeNull();
  });

  it("removed -> null (Bug 6 fix: already staged for removal, nothing left to Init/Update)", () => {
    expect(submoduleAction("removed")).toBeNull();
  });

  it("unreadable -> null (CRASH FIX: cyclic/unreadable submodule, nothing left to Init/Update)", () => {
    expect(submoduleAction("unreadable")).toBeNull();
  });
});

describe("submoduleNeedsForceConfirm (Deinit's confirm gate)", () => {
  it("dirty -> true (a confirm is shown)", () => {
    expect(submoduleNeedsForceConfirm("dirty")).toBe(true);
  });

  it("conflicted -> true", () => {
    expect(submoduleNeedsForceConfirm("conflicted")).toBe(true);
  });

  it("clean -> false (no confirm — Deinit calls straight through)", () => {
    expect(submoduleNeedsForceConfirm("clean")).toBe(false);
  });

  it("out-of-date -> false", () => {
    expect(submoduleNeedsForceConfirm("out-of-date")).toBe(false);
  });

  it("removed -> false (nothing left to deinit — the row offers no Deinit button at all)", () => {
    expect(submoduleNeedsForceConfirm("removed")).toBe(false);
  });

  it("not-initialized -> false", () => {
    expect(submoduleNeedsForceConfirm("not-initialized")).toBe(false);
  });

  it("unreadable -> false (nothing left to deinit — the row offers no Deinit button at all)", () => {
    expect(submoduleNeedsForceConfirm("unreadable")).toBe(false);
  });
});

describe("submoduleCanOpen (Open row-action gate)", () => {
  it("clean -> true", () => {
    expect(submoduleCanOpen("clean")).toBe(true);
  });

  it("dirty -> true (a working tree exists, even though Update is separately blocked)", () => {
    expect(submoduleCanOpen("dirty")).toBe(true);
  });

  it("out-of-date -> true", () => {
    expect(submoduleCanOpen("out-of-date")).toBe(true);
  });

  it("conflicted -> true", () => {
    expect(submoduleCanOpen("conflicted")).toBe(true);
  });

  it("not-initialized -> false (never cloned — nothing on disk to open)", () => {
    expect(submoduleCanOpen("not-initialized")).toBe(false);
  });

  it("removed -> false (Bug 6 fix: already staged for removal, nothing left to open)", () => {
    expect(submoduleCanOpen("removed")).toBe(false);
  });

  it("unreadable -> false (CRASH FIX: cyclic/unreadable submodule, nothing safe to open)", () => {
    expect(submoduleCanOpen("unreadable")).toBe(false);
  });
});

describe("openSubmodule (per-row 'Open')", () => {
  it("design mode is a cosmetic no-op with a toast — never touches bridge.enterSubmodule", () => {
    mockInTauri = false;
    sidebarCtrl.openSubmodule("vendor/lib-a", "/repo/vendor/lib-a");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(bridge.enterSubmodule).not.toHaveBeenCalled();
  });

  it("real mode: calls bridge.enterSubmodule with the submodule's own absolute path", () => {
    mockInTauri = true;
    sidebarCtrl.openSubmodule("vendor/lib-a", "/repo/vendor/lib-a");
    expect(bridge.enterSubmodule).toHaveBeenCalledWith("/repo/vendor/lib-a");
  });

  it("sets busy/busyTarget (the RELATIVE path, matching Sidebar.svelte's `busyTarget === s.path` spinner check) while enterSubmodule (openRepo) is in flight, clears both once it settles", async () => {
    mockInTauri = true;
    let resolveEnter!: (ok: boolean) => void;
    vi.mocked(bridge.enterSubmodule).mockReturnValueOnce(new Promise((r) => (resolveEnter = r)));

    const p = sidebarCtrl.openSubmodule("vendor/lib-a", "/repo/vendor/lib-a");
    expect(sidebarCtrl.busy).toBe(true);
    expect(sidebarCtrl.busyTarget).toBe("vendor/lib-a");

    resolveEnter(true);
    await p;
    expect(sidebarCtrl.busy).toBe(false);
    expect(sidebarCtrl.busyTarget).toBeNull();
  });

  it("is a no-op re-entrancy guard while a switch is already in flight", () => {
    mockInTauri = true;
    vi.mocked(bridge.enterSubmodule).mockReturnValueOnce(new Promise(() => {})); // never settles
    sidebarCtrl.openSubmodule("vendor/lib-a", "/repo/vendor/lib-a");
    expect(bridge.enterSubmodule).toHaveBeenCalledTimes(1);

    sidebarCtrl.openSubmodule("vendor/lib-b", "/repo/vendor/lib-b");
    expect(bridge.enterSubmodule).toHaveBeenCalledTimes(1); // second click ignored
  });

  it("clears busy/busyTarget even if enterSubmodule rejects, so the row is clickable again", async () => {
    mockInTauri = true;
    vi.mocked(bridge.enterSubmodule).mockRejectedValueOnce(new Error("boom"));

    await sidebarCtrl.openSubmodule("vendor/lib-a", "/repo/vendor/lib-a").catch(() => {});

    expect(sidebarCtrl.busy).toBe(false);
    expect(sidebarCtrl.busyTarget).toBeNull();
  });
});

describe("deinitSubmodule (per-row 'Deinit')", () => {
  it("clean/out-of-date/not-initialized rows call submodule_deinit(force:false) directly, with no armDanger scrim", async () => {
    mockInTauri = true;
    for (const status of ["clean", "out-of-date", "not-initialized"]) {
      vi.mocked(commands.submoduleDeinit).mockResolvedValueOnce({ ok: true, message: "deinitialized", backupRef: null, backupPatch: null });
      vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
      await sidebarCtrl.deinitSubmodule("vendor/a", status);
    }
    expect(bridge.armDanger).not.toHaveBeenCalled();
    expect(commands.submoduleDeinit).toHaveBeenCalledTimes(3);
    expect(commands.submoduleDeinit).toHaveBeenCalledWith("/repo", "vendor/a", false);
  });

  it("dirty/conflicted rows arm the shared danger scrim with submodule-specific copy instead of calling straight through", () => {
    for (const status of ["dirty", "conflicted"]) {
      vi.clearAllMocks();
      sidebarCtrl.deinitSubmodule("vendor/a", status);
      expect(commands.submoduleDeinit).not.toHaveBeenCalled();
      expect(bridge.armDanger).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "vendor/a",
          confirmLabel: "Deinit submodule",
          title: "Deinit submodule — vendor/a",
          onConfirm: expect.any(Function),
        }),
      );
      const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
      expect(ctx.lose).toContain("vendor/a");
      expect(ctx.lose).toContain("gitgui/submodule-backup");
      expect(ctx.desc).toContain(".git/modules");
    }
  });

  it("onConfirm (from the dirty/conflicted scrim) calls submodule_deinit with force:true and refreshes on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleDeinit).mockResolvedValueOnce({ ok: true, message: "Deinitialized vendor/a (backup: gitgui/submodule-backup/1-2-0-vendor_a).", backupRef: null, backupPatch: "gitgui/submodule-backup/1-2-0-vendor_a" });
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    sidebarCtrl.deinitSubmodule("vendor/a", "dirty");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.submoduleDeinit).toHaveBeenCalledWith("/repo", "vendor/a", true);
    expect(commands.submoduleStatus).toHaveBeenCalledWith("/repo");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("backup: gitgui/submodule-backup"), expect.anything());
  });

  it("stale-status race: a force:false call refused with git's own 'local modifications ... use -f' message retries with force:true after window.confirm", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleDeinit)
      .mockResolvedValueOnce({
        ok: false,
        message: "fatal: Submodule work tree 'vendor/a' contains local modifications; use '-f' to discard them",
        backupRef: null,
        backupPatch: null,
      })
      .mockResolvedValueOnce({ ok: true, message: "Deinitialized vendor/a (backup: gitgui/submodule-backup/x).", backupRef: null, backupPatch: "gitgui/submodule-backup/x" });
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    vi.spyOn(window, "confirm").mockReturnValueOnce(true);
    // Row looked "clean" at the time of the click -> straight-through call
    // (no scrim shown), but git itself still refuses.
    await sidebarCtrl.deinitSubmodule("vendor/a", "clean");
    expect(commands.submoduleDeinit).toHaveBeenNthCalledWith(1, "/repo", "vendor/a", false);
    expect(commands.submoduleDeinit).toHaveBeenNthCalledWith(2, "/repo", "vendor/a", true);
    expect(commands.submoduleStatus).toHaveBeenCalledWith("/repo");
  });

  it("stale-status race: declining the window.confirm keeps the submodule and does not retry", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleDeinit).mockResolvedValueOnce({
      ok: false,
      message: "fatal: Submodule work tree 'vendor/a' contains local modifications; use '-f' to discard them",
      backupRef: null,
      backupPatch: null,
    });
    vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await sidebarCtrl.deinitSubmodule("vendor/a", "clean");
    expect(commands.submoduleDeinit).toHaveBeenCalledTimes(1);
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("cancelled"));
  });

  it("real mode: a refusal surfaces via tama.warn and does not refresh (not a silent no-op)", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleDeinit).mockResolvedValueOnce({ ok: false, message: "Cannot open repository: not found", backupRef: null, backupPatch: null });
    await sidebarCtrl.deinitSubmodule("vendor/a", "clean");
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("Cannot open repository"));
    expect(commands.submoduleStatus).not.toHaveBeenCalled();
  });

  it("is re-entrancy locked while busy (direct, non-scrim path)", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.deinitSubmodule("vendor/a", "clean");
    expect(commands.submoduleDeinit).not.toHaveBeenCalled();
  });

  it("scopes busy/busyTarget to just the acted-on row while in flight", async () => {
    mockInTauri = true;
    let resolveFn!: (v: { ok: boolean; message: string; backupRef: string | null; backupPatch: string | null }) => void;
    vi.mocked(commands.submoduleDeinit).mockImplementationOnce(() => new Promise((resolve) => (resolveFn = resolve)));
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    const pending = sidebarCtrl.deinitSubmodule("vendor/a", "clean");
    expect(sidebarCtrl.busy).toBe(true);
    expect(sidebarCtrl.busyTarget).toBe("vendor/a");
    resolveFn({ ok: true, message: "deinitialized", backupRef: null, backupPatch: null });
    await pending;
    expect(sidebarCtrl.busy).toBe(false);
    expect(sidebarCtrl.busyTarget).toBeNull();
  });

  it("design mode is a cosmetic no-op with a toast (direct path)", async () => {
    mockInTauri = false;
    await sidebarCtrl.deinitSubmodule("vendor/a", "clean");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.submoduleDeinit).not.toHaveBeenCalled();
  });
});

describe("removeSubmodule (per-row 'Remove', always confirmed)", () => {
  it("arms the shared danger scrim regardless of status — clean row", () => {
    sidebarCtrl.removeSubmodule("vendor/a");
    expect(commands.submoduleRemove).not.toHaveBeenCalled();
    expect(bridge.armDanger).toHaveBeenCalledWith(
      expect.objectContaining({ name: "vendor/a", confirmLabel: "Remove submodule", title: "Remove submodule — vendor/a", onConfirm: expect.any(Function) }),
    );
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    expect(ctx.lose).toContain(".gitmodules");
    expect(ctx.desc).toContain("staged");
  });

  it("arms the shared danger scrim regardless of status — dirty row", () => {
    sidebarCtrl.removeSubmodule("vendor/b");
    expect(commands.submoduleRemove).not.toHaveBeenCalled();
    expect(bridge.armDanger).toHaveBeenCalledWith(expect.objectContaining({ name: "vendor/b", confirmLabel: "Remove submodule" }));
  });

  it("onConfirm calls submodule_remove (no force param) and refreshes on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleRemove).mockResolvedValueOnce({ ok: true, message: "Removed vendor/a.", backupRef: null, backupPatch: null });
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    sidebarCtrl.removeSubmodule("vendor/a");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.submoduleRemove).toHaveBeenCalledWith("/repo", "vendor/a");
    expect(commands.submoduleStatus).toHaveBeenCalledWith("/repo");
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("onConfirm surfaces a failure via tama.warn without refreshing", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleRemove).mockResolvedValueOnce({ ok: false, message: "fatal: pathspec did not match any files", backupRef: null, backupPatch: null });
    sidebarCtrl.removeSubmodule("vendor/a");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("pathspec did not match"));
    expect(commands.submoduleStatus).not.toHaveBeenCalled();
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    sidebarCtrl.removeSubmodule("vendor/a");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.submoduleRemove).not.toHaveBeenCalled();
  });

  it("scopes busy/busyTarget to just the acted-on row while in flight", async () => {
    mockInTauri = true;
    let resolveFn!: (v: { ok: boolean; message: string; backupRef: string | null; backupPatch: string | null }) => void;
    vi.mocked(commands.submoduleRemove).mockImplementationOnce(() => new Promise((resolve) => (resolveFn = resolve)));
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    sidebarCtrl.removeSubmodule("vendor/a");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    const pending = ctx.onConfirm();
    expect(sidebarCtrl.busy).toBe(true);
    expect(sidebarCtrl.busyTarget).toBe("vendor/a");
    resolveFn({ ok: true, message: "removed", backupRef: null, backupPatch: null });
    await pending;
    expect(sidebarCtrl.busy).toBe(false);
    expect(sidebarCtrl.busyTarget).toBeNull();
  });

  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    sidebarCtrl.removeSubmodule("vendor/a");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.submoduleRemove).not.toHaveBeenCalled();
  });
});

describe("initAndUpdateSubmodule (per-row 'Init + update', not-initialized rows)", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.initAndUpdateSubmodule("docs/theme");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.submoduleUpdate).not.toHaveBeenCalled();
  });

  it("real mode: calls submodule_update with init:true, recursive:false and refreshes on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleUpdate).mockResolvedValueOnce({ ok: true, message: "initialized", backupRef: null, conflictingFiles: [], cancelled: false });
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(
      ok([{ name: "docs/theme", path: "docs/theme", absolutePath: "/repo/docs/theme", url: "https://example.com/theme.git", status: "clean", headSha: "a", workdirSha: "a" }]),
    );
    await sidebarCtrl.initAndUpdateSubmodule("docs/theme");
    expect(commands.submoduleUpdate).toHaveBeenCalledWith("/repo", "docs/theme", false, true);
    expect(commands.submoduleStatus).toHaveBeenCalledWith("/repo");
    expect(sidebarCtrl.submodules[0].status).toBe("clean");
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("real mode: a refusal surfaces via tama.warn and does not refresh (not a silent no-op)", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleUpdate).mockResolvedValueOnce({ ok: false, message: "submodule has local changes, update refused", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.initAndUpdateSubmodule("docs/theme");
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("update refused"));
    expect(commands.submoduleStatus).not.toHaveBeenCalled();
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.initAndUpdateSubmodule("docs/theme");
    expect(commands.submoduleUpdate).not.toHaveBeenCalled();
  });

  it("scopes busy/busyTarget to just the acted-on row (not the whole Submodules section) while in flight", async () => {
    mockInTauri = true;
    let resolveFn!: (v: { ok: boolean; message: string; backupRef: string | null; conflictingFiles: string[]; cancelled: boolean }) => void;
    vi.mocked(commands.submoduleUpdate).mockImplementationOnce(() => new Promise((resolve) => (resolveFn = resolve)));
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    const pending = sidebarCtrl.initAndUpdateSubmodule("docs/theme");
    expect(sidebarCtrl.busy).toBe(true);
    expect(sidebarCtrl.busyTarget).toBe("docs/theme");
    resolveFn({ ok: true, message: "initialized", backupRef: null, conflictingFiles: [], cancelled: false });
    await pending;
    expect(sidebarCtrl.busy).toBe(false);
    expect(sidebarCtrl.busyTarget).toBeNull();
  });
});

describe("updateSubmodule (per-row 'Update', out-of-date rows)", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.updateSubmodule("third_party/tool");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.submoduleUpdate).not.toHaveBeenCalled();
  });

  it("real mode: calls submodule_update with init:false (already registered+cloned) and refreshes on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleUpdate).mockResolvedValueOnce({ ok: true, message: "updated", backupRef: null, conflictingFiles: [], cancelled: false });
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(
      ok([{ name: "third_party/tool", path: "third_party/tool", absolutePath: "/repo/third_party/tool", url: null, status: "clean", headSha: "a", workdirSha: "a" }]),
    );
    await sidebarCtrl.updateSubmodule("third_party/tool");
    expect(commands.submoduleUpdate).toHaveBeenCalledWith("/repo", "third_party/tool", false, false);
    expect(commands.submoduleStatus).toHaveBeenCalledWith("/repo");
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("real mode: a refusal (dirty submodule) surfaces via tama.warn and does not refresh", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleUpdate).mockResolvedValueOnce({ ok: false, message: "submodule has local changes, update refused", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.updateSubmodule("third_party/tool");
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("update refused"));
    expect(commands.submoduleStatus).not.toHaveBeenCalled();
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.updateSubmodule("third_party/tool");
    expect(commands.submoduleUpdate).not.toHaveBeenCalled();
  });
});

describe("updateAllSubmodules (bulk 'Update all')", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.updateAllSubmodules(false);
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.submoduleUpdate).not.toHaveBeenCalled();
  });

  it("real mode: calls submodule_update with submodulePath:null and init:true, passing the recursive flag through", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleUpdate).mockResolvedValueOnce({ ok: true, message: "updated", backupRef: null, conflictingFiles: [], cancelled: false });
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    await sidebarCtrl.updateAllSubmodules(true);
    expect(commands.submoduleUpdate).toHaveBeenCalledWith("/repo", null, true, true);
  });

  it("real mode: recursive:false is passed through unchanged when the toggle is off", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleUpdate).mockResolvedValueOnce({ ok: true, message: "updated", backupRef: null, conflictingFiles: [], cancelled: false });
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    await sidebarCtrl.updateAllSubmodules(false);
    expect(commands.submoduleUpdate).toHaveBeenCalledWith("/repo", null, false, true);
  });

  it("real mode: a refusal surfaces via tama.warn and does not refresh", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleUpdate).mockResolvedValueOnce({ ok: false, message: "submodule has local changes, update refused", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.updateAllSubmodules(false);
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("update refused"));
    expect(commands.submoduleStatus).not.toHaveBeenCalled();
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.updateAllSubmodules(true);
    expect(commands.submoduleUpdate).not.toHaveBeenCalled();
  });

  it("uses the SUBMODULES_ALL sentinel as busyTarget while in flight (distinct from any row's path)", async () => {
    mockInTauri = true;
    let resolveFn!: (v: { ok: boolean; message: string; backupRef: string | null; conflictingFiles: string[]; cancelled: boolean }) => void;
    vi.mocked(commands.submoduleUpdate).mockImplementationOnce(() => new Promise((resolve) => (resolveFn = resolve)));
    vi.mocked(commands.submoduleStatus).mockResolvedValueOnce(ok([]));
    const pending = sidebarCtrl.updateAllSubmodules(false);
    expect(sidebarCtrl.busy).toBe(true);
    expect(sidebarCtrl.busyTarget).toBe(SUBMODULES_ALL);
    resolveFn({ ok: true, message: "updated", backupRef: null, conflictingFiles: [], cancelled: false });
    await pending;
    expect(sidebarCtrl.busyTarget).toBeNull();
  });
});

describe("syncSubmodule (per-row 'Sync', any status)", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.syncSubmodule("vendor/a");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.submoduleSync).not.toHaveBeenCalled();
  });

  it("real mode: calls submodule_sync with recursive:false and cheers on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleSync).mockResolvedValueOnce({ ok: true, message: "synced", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.syncSubmodule("vendor/a");
    expect(commands.submoduleSync).toHaveBeenCalledWith("/repo", "vendor/a", false);
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("real mode: a failure surfaces via tama.warn", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleSync).mockResolvedValueOnce({ ok: false, message: "no url found for submodule path", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.syncSubmodule("vendor/a");
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("no url found"));
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.syncSubmodule("vendor/a");
    expect(commands.submoduleSync).not.toHaveBeenCalled();
  });

  it("scopes busy/busyTarget to just the acted-on row (not the whole Submodules section) while in flight", async () => {
    mockInTauri = true;
    let resolveFn!: (v: { ok: boolean; message: string; backupRef: string | null; conflictingFiles: string[]; cancelled: boolean }) => void;
    vi.mocked(commands.submoduleSync).mockImplementationOnce(() => new Promise((resolve) => (resolveFn = resolve)));
    const pending = sidebarCtrl.syncSubmodule("vendor/a");
    expect(sidebarCtrl.busy).toBe(true);
    expect(sidebarCtrl.busyTarget).toBe("vendor/a");
    resolveFn({ ok: true, message: "synced", backupRef: null, conflictingFiles: [], cancelled: false });
    await pending;
    expect(sidebarCtrl.busy).toBe(false);
    expect(sidebarCtrl.busyTarget).toBeNull();
  });
});

describe("syncAllSubmodules (bulk 'Sync all')", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.syncAllSubmodules(false);
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.submoduleSync).not.toHaveBeenCalled();
  });

  it("real mode: calls submodule_sync with submodulePath:null, passing the recursive flag through", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleSync).mockResolvedValueOnce({ ok: true, message: "synced", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.syncAllSubmodules(true);
    expect(commands.submoduleSync).toHaveBeenCalledWith("/repo", null, true);
  });

  it("real mode: recursive:false is passed through unchanged when the toggle is off", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleSync).mockResolvedValueOnce({ ok: true, message: "synced", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.syncAllSubmodules(false);
    expect(commands.submoduleSync).toHaveBeenCalledWith("/repo", null, false);
  });

  it("real mode: a failure surfaces via tama.warn", async () => {
    mockInTauri = true;
    vi.mocked(commands.submoduleSync).mockResolvedValueOnce({ ok: false, message: "no url found for submodule path", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.syncAllSubmodules(false);
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("no url found"));
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.syncAllSubmodules(true);
    expect(commands.submoduleSync).not.toHaveBeenCalled();
  });

  it("uses the SUBMODULES_SYNC_ALL sentinel as busyTarget while in flight (distinct from SUBMODULES_ALL and any row's path)", async () => {
    mockInTauri = true;
    let resolveFn!: (v: { ok: boolean; message: string; backupRef: string | null; conflictingFiles: string[]; cancelled: boolean }) => void;
    vi.mocked(commands.submoduleSync).mockImplementationOnce(() => new Promise((resolve) => (resolveFn = resolve)));
    const pending = sidebarCtrl.syncAllSubmodules(false);
    expect(sidebarCtrl.busy).toBe(true);
    expect(sidebarCtrl.busyTarget).toBe(SUBMODULES_SYNC_ALL);
    expect(sidebarCtrl.busyTarget).not.toBe(SUBMODULES_ALL);
    resolveFn({ ok: true, message: "synced", backupRef: null, conflictingFiles: [], cancelled: false });
    await pending;
    expect(sidebarCtrl.busyTarget).toBeNull();
  });
});

describe("checkout", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.checkout("feature");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.checkout).not.toHaveBeenCalled();
  });

  it("real mode: reloads the graph and cheers on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: true, message: "", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.checkout("feature");
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("real mode: warns on failure without reloading", async () => {
    mockInTauri = true;
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: false, message: "dirty tree", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.checkout("feature");
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("dirty tree"));
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.checkout("feature");
    expect(commands.checkout).not.toHaveBeenCalled();
  });

  // Backlog #34: a dirty-tree collision (conflictingFiles non-empty) opens
  // the resolution chooser INSTEAD of the plain toast above — every other
  // kind of refusal (bad ref, name collision, …) must still hit that same
  // plain toast unchanged (regression-checked in its own test below).
  it("a dirty-tree collision opens the resolution chooser (not a toast), carrying the colliding files and position", async () => {
    mockInTauri = true;
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: false, message: "would be overwritten", backupRef: null, conflictingFiles: ["a.txt", "b.txt"], cancelled: false });
    await sidebarCtrl.checkout("feature", { x: 10, y: 40 });
    expect(sidebarCtrl.dirtyCheckoutMenu).toEqual({ name: "feature", startPoint: null, files: ["a.txt", "b.txt"], x: 10, y: 40 });
    expect(bridge.tama.warn).not.toHaveBeenCalled();
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
  });

  it("a dirty-tree collision with no position given falls back to a default", async () => {
    mockInTauri = true;
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: false, message: "would be overwritten", backupRef: null, conflictingFiles: ["a.txt"], cancelled: false });
    await sidebarCtrl.checkout("feature");
    expect(sidebarCtrl.dirtyCheckoutMenu).toEqual({ name: "feature", startPoint: null, files: ["a.txt"], x: 24, y: 80 });
  });

  // Regression check: the plain non-dirty checkout path (including every
  // OTHER kind of refusal) must stay completely unaffected by this feature.
  it("a failure with no conflictingFiles still just toasts the plain error, unaffected by this feature", async () => {
    mockInTauri = true;
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: false, message: "not a valid branch name", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.checkout("feature");
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("not a valid branch name"));
    expect(sidebarCtrl.dirtyCheckoutMenu).toBeNull();
  });
});

describe("checkoutRemote", () => {
  it("with no matching local branch: creates one tracking the remote ref", async () => {
    mockInTauri = true;
    vi.mocked(commands.createBranch).mockResolvedValueOnce({ ok: true, message: "", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.checkoutRemote("origin/feature-x");
    expect(commands.createBranch).toHaveBeenCalledWith("/repo", "feature-x", "origin/feature-x", true);
    expect(commands.checkout).not.toHaveBeenCalled();
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
  });

  it("with an existing local branch of the same short name: switches to it instead of creating a duplicate", async () => {
    mockInTauri = true;
    sidebarCtrl.locals = [{ name: "feature-x", sha: "a1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: true, message: "", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.checkoutRemote("origin/feature-x");
    expect(commands.checkout).toHaveBeenCalledWith("/repo", "feature-x");
    expect(commands.createBranch).not.toHaveBeenCalled();
  });

  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.checkoutRemote("origin/feature-x");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.createBranch).not.toHaveBeenCalled();
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.checkoutRemote("origin/feature-x");
    expect(commands.createBranch).not.toHaveBeenCalled();
  });

  // Backlog #34: create_branch(checkout:true)'s own dirty-tree collision
  // (byte-identical wording to plain checkout's — see git_write.rs's shared
  // classify_switch_failure) opens the SAME chooser, with startPoint set to
  // the remote ref so its 3 modes know to re-create-and-checkout rather than
  // switch to an already-existing local branch.
  it("a dirty-tree collision creating the new branch opens the chooser with startPoint = the remote ref", async () => {
    mockInTauri = true;
    vi.mocked(commands.createBranch).mockResolvedValueOnce({ ok: false, message: "would be overwritten", backupRef: null, conflictingFiles: ["a.txt"], cancelled: false });
    await sidebarCtrl.checkoutRemote("origin/feature-x", { x: 5, y: 6 });
    expect(sidebarCtrl.dirtyCheckoutMenu).toEqual({ name: "feature-x", startPoint: "origin/feature-x", files: ["a.txt"], x: 5, y: 6 });
    expect(bridge.tama.warn).not.toHaveBeenCalled();
  });

  it("forwards the position through to checkout() when delegating to an existing local branch of the same short name", async () => {
    mockInTauri = true;
    sidebarCtrl.locals = [{ name: "feature-x", sha: "a1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: false, message: "would be overwritten", backupRef: null, conflictingFiles: ["a.txt"], cancelled: false });
    await sidebarCtrl.checkoutRemote("origin/feature-x", { x: 5, y: 6 });
    expect(sidebarCtrl.dirtyCheckoutMenu).toEqual({ name: "feature-x", startPoint: null, files: ["a.txt"], x: 5, y: 6 });
  });
});

// Backlog #34: dirty-tree resolution chooser — the popover itself (position/
// open-closes-other-popovers-and-vice-versa), then its 3 modes' orchestration.
describe("openDirtyCheckoutMenu / closeDirtyCheckoutMenu (#34)", () => {
  it("positions the chooser clamped to the viewport width", () => {
    sidebarCtrl.openDirtyCheckoutMenu("feature", null, ["a.txt"], window.innerWidth, 40);
    expect(sidebarCtrl.dirtyCheckoutMenu?.x).toBe(window.innerWidth - 260);
    expect(sidebarCtrl.dirtyCheckoutMenu?.y).toBe(40);
  });

  it("closeDirtyCheckoutMenu clears it", () => {
    sidebarCtrl.dirtyCheckoutMenu = { name: "x", startPoint: null, files: [], x: 0, y: 0 };
    sidebarCtrl.closeDirtyCheckoutMenu();
    expect(sidebarCtrl.dirtyCheckoutMenu).toBeNull();
  });

  it("opening it closes an open branch menu, tag menu, submodule menu, and merge menu", () => {
    sidebarCtrl.menu = { name: "main", isCurrent: true, upstream: null, x: 0, y: 0 };
    sidebarCtrl.tagMenu = { name: "v1.0.0", x: 0, y: 0 };
    sidebarCtrl.submoduleMenu = { path: "sub", status: "clean", absolutePath: "/repo/sub", x: 0, y: 0 };
    sidebarCtrl.mergeMenu = { name: "feature", x: 0, y: 0 };
    sidebarCtrl.openDirtyCheckoutMenu("feature", null, ["a.txt"], 10, 40);
    expect(sidebarCtrl.menu).toBeNull();
    expect(sidebarCtrl.tagMenu).toBeNull();
    expect(sidebarCtrl.submoduleMenu).toBeNull();
    expect(sidebarCtrl.mergeMenu).toBeNull();
  });

  it("opening the branch/tag/submodule/merge menu each close an open dirty-checkout chooser", () => {
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;

    sidebarCtrl.dirtyCheckoutMenu = { name: "feature", startPoint: null, files: [], x: 0, y: 0 };
    sidebarCtrl.openMenu("feature", false, anchor);
    expect(sidebarCtrl.dirtyCheckoutMenu).toBeNull();

    sidebarCtrl.dirtyCheckoutMenu = { name: "feature", startPoint: null, files: [], x: 0, y: 0 };
    sidebarCtrl.openTagMenu("v1.0.0", anchor);
    expect(sidebarCtrl.dirtyCheckoutMenu).toBeNull();

    sidebarCtrl.dirtyCheckoutMenu = { name: "feature", startPoint: null, files: [], x: 0, y: 0 };
    sidebarCtrl.openSubmoduleMenu("sub", "clean", "/repo/sub", anchor);
    expect(sidebarCtrl.dirtyCheckoutMenu).toBeNull();

    sidebarCtrl.dirtyCheckoutMenu = { name: "feature", startPoint: null, files: [], x: 0, y: 0 };
    sidebarCtrl.openMergeMenu("feature", 10, 40);
    expect(sidebarCtrl.dirtyCheckoutMenu).toBeNull();
  });
});

// A branch row's own click/Enter jumps the graph to that ref's tip rather
// than checking out — checkout instead opens this confirm popover, via
// double-click on any branch row (local or remote), or a remote row's
// right-click/⋮ (a local row's right-click/⋮ open the branch menu instead;
// see CheckoutConfirm's own doc comment).
describe("openCheckoutConfirm / closeCheckoutConfirm", () => {
  it("positions the popover clamped to the viewport width", () => {
    sidebarCtrl.openCheckoutConfirm("feature", false, window.innerWidth, 40);
    expect(sidebarCtrl.checkoutConfirm?.x).toBe(window.innerWidth - 200);
    expect(sidebarCtrl.checkoutConfirm?.y).toBe(40);
  });

  it("records whether the target is a local branch or a remote ref", () => {
    sidebarCtrl.openCheckoutConfirm("feature", false, 10, 40);
    expect(sidebarCtrl.checkoutConfirm?.remote).toBe(false);
    sidebarCtrl.openCheckoutConfirm("origin/feature", true, 10, 40);
    expect(sidebarCtrl.checkoutConfirm?.remote).toBe(true);
  });

  it("closeCheckoutConfirm clears it", () => {
    sidebarCtrl.checkoutConfirm = { name: "feature", remote: false, x: 0, y: 0 };
    sidebarCtrl.closeCheckoutConfirm();
    expect(sidebarCtrl.checkoutConfirm).toBeNull();
  });

  it("opening it closes an open branch menu, tag menu, submodule menu, merge menu, and dirty-checkout chooser", () => {
    sidebarCtrl.menu = { name: "main", isCurrent: true, upstream: null, x: 0, y: 0 };
    sidebarCtrl.tagMenu = { name: "v1.0.0", x: 0, y: 0 };
    sidebarCtrl.submoduleMenu = { path: "sub", status: "clean", absolutePath: "/repo/sub", x: 0, y: 0 };
    sidebarCtrl.mergeMenu = { name: "feature", x: 0, y: 0 };
    sidebarCtrl.dirtyCheckoutMenu = { name: "feature", startPoint: null, files: [], x: 0, y: 0 };
    sidebarCtrl.openCheckoutConfirm("feature", false, 10, 40);
    expect(sidebarCtrl.menu).toBeNull();
    expect(sidebarCtrl.tagMenu).toBeNull();
    expect(sidebarCtrl.submoduleMenu).toBeNull();
    expect(sidebarCtrl.mergeMenu).toBeNull();
    expect(sidebarCtrl.dirtyCheckoutMenu).toBeNull();
  });

  it("opening the branch/tag/submodule/merge menu or the dirty-checkout chooser each close an open checkout confirm", () => {
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;

    sidebarCtrl.checkoutConfirm = { name: "feature", remote: false, x: 0, y: 0 };
    sidebarCtrl.openMenu("feature", false, anchor);
    expect(sidebarCtrl.checkoutConfirm).toBeNull();

    sidebarCtrl.checkoutConfirm = { name: "feature", remote: false, x: 0, y: 0 };
    sidebarCtrl.openTagMenu("v1.0.0", anchor);
    expect(sidebarCtrl.checkoutConfirm).toBeNull();

    sidebarCtrl.checkoutConfirm = { name: "feature", remote: false, x: 0, y: 0 };
    sidebarCtrl.openSubmoduleMenu("sub", "clean", "/repo/sub", anchor);
    expect(sidebarCtrl.checkoutConfirm).toBeNull();

    sidebarCtrl.checkoutConfirm = { name: "feature", remote: false, x: 0, y: 0 };
    sidebarCtrl.openMergeMenu("feature", 10, 40);
    expect(sidebarCtrl.checkoutConfirm).toBeNull();

    sidebarCtrl.checkoutConfirm = { name: "feature", remote: false, x: 0, y: 0 };
    sidebarCtrl.openDirtyCheckoutMenu("feature", null, ["a.txt"], 10, 40);
    expect(sidebarCtrl.checkoutConfirm).toBeNull();
  });
});

describe("stashSwitchReapply / stashSwitchLeaveStashed (#34 modes 1 & 2)", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.stashSwitchLeaveStashed("feature", null);
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.stashSave).not.toHaveBeenCalled();
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.stashSwitchReapply("feature", null);
    expect(commands.stashSave).not.toHaveBeenCalled();
  });

  it("stashSwitchLeaveStashed: stashes everything (incl. untracked), switches, and never reapplies", async () => {
    mockInTauri = true;
    vi.mocked(commands.stashSave).mockResolvedValueOnce({ ok: true, message: "stashed", backupRef: null, conflictedFiles: [], backupPatch: null, droppedStashRef: null, cancelled: false });
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: true, message: "", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.stashSwitchLeaveStashed("feature", null);
    expect(commands.stashSave).toHaveBeenCalledWith("/repo", expect.stringContaining("feature"), true);
    expect(commands.checkout).toHaveBeenCalledWith("/repo", "feature");
    expect(commands.stashPop).not.toHaveBeenCalled();
    expect(commands.stashApply).not.toHaveBeenCalled();
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("with a startPoint, switches via create_branch (not plain checkout) — the checkoutRemote 'new branch' shape", async () => {
    mockInTauri = true;
    vi.mocked(commands.stashSave).mockResolvedValueOnce({ ok: true, message: "stashed", backupRef: null, conflictedFiles: [], backupPatch: null, droppedStashRef: null, cancelled: false });
    vi.mocked(commands.createBranch).mockResolvedValueOnce({ ok: true, message: "", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.stashSwitchLeaveStashed("feature-x", "origin/feature-x");
    expect(commands.createBranch).toHaveBeenCalledWith("/repo", "feature-x", "origin/feature-x", true);
    expect(commands.checkout).not.toHaveBeenCalled();
  });

  it("stashSwitchReapply: pops stash@{0} back after a clean switch, using the freshly-stashed entry's own sha", async () => {
    mockInTauri = true;
    vi.mocked(commands.stashSave).mockResolvedValueOnce({ ok: true, message: "stashed", backupRef: null, conflictedFiles: [], backupPatch: null, droppedStashRef: null, cancelled: false });
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: true, message: "", backupRef: null, conflictingFiles: [], cancelled: false });
    vi.mocked(commands.stashList).mockResolvedValueOnce(ok([{ index: 0, sha: "abc1234", branch: null, message: "auto" }]));
    vi.mocked(commands.stashPop).mockResolvedValueOnce({ ok: true, message: "popped", conflictedFiles: [], backupRef: null, backupPatch: null, droppedStashRef: null, cancelled: false });
    await sidebarCtrl.stashSwitchReapply("feature", null);
    expect(commands.stashPop).toHaveBeenCalledWith("/repo", 0, "abc1234");
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("stashSwitchReapply: a reapply conflict opens the SAME shared Resolver a stash-pop conflict already uses, not a new flow", async () => {
    mockInTauri = true;
    vi.mocked(commands.stashSave).mockResolvedValueOnce({ ok: true, message: "stashed", backupRef: null, conflictedFiles: [], backupPatch: null, droppedStashRef: null, cancelled: false });
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: true, message: "", backupRef: null, conflictingFiles: [], cancelled: false });
    vi.mocked(commands.stashList).mockResolvedValueOnce(ok([{ index: 0, sha: "abc1234", branch: null, message: "auto" }]));
    const conflictRes = { ok: false, message: "conflict", conflictedFiles: ["a.txt"], backupRef: "refs/gitgui/backup/1", backupPatch: null, droppedStashRef: null, cancelled: false };
    vi.mocked(commands.stashPop).mockResolvedValueOnce(conflictRes);
    await sidebarCtrl.stashSwitchReapply("feature", null);
    expect(resolver.openStashConflict).toHaveBeenCalledWith("/repo", conflictRes);
    expect(bridge.tama.set).not.toHaveBeenCalledWith("celebrate");
  });

  it("aborts without switching if stash_save itself fails", async () => {
    mockInTauri = true;
    vi.mocked(commands.stashSave).mockResolvedValueOnce({ ok: false, message: "nothing to stash", backupRef: null, conflictedFiles: [], backupPatch: null, droppedStashRef: null, cancelled: false });
    await sidebarCtrl.stashSwitchReapply("feature", null);
    expect(commands.checkout).not.toHaveBeenCalled();
    expect(commands.createBranch).not.toHaveBeenCalled();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("nothing to stash"));
  });

  it("if the switch fails after a successful stash, warns that the changes are safely stashed and never attempts to reapply", async () => {
    mockInTauri = true;
    vi.mocked(commands.stashSave).mockResolvedValueOnce({ ok: true, message: "stashed", backupRef: null, conflictedFiles: [], backupPatch: null, droppedStashRef: null, cancelled: false });
    vi.mocked(commands.checkout).mockResolvedValueOnce({ ok: false, message: "not a valid branch name", backupRef: null, conflictingFiles: [], cancelled: false });
    await sidebarCtrl.stashSwitchReapply("bad name", null);
    expect(commands.stashPop).not.toHaveBeenCalled();
    expect(commands.stashApply).not.toHaveBeenCalled();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("safely stashed"));
  });
});

describe("forceDiscardCheckout (#34 mode 3 — armDanger-gated, never fires without confirmation)", () => {
  it("arms the shared danger scrim with a force-discard context and does NOT call checkout_discard before confirm", () => {
    sidebarCtrl.forceDiscardCheckout("feature", null, 3);
    expect(bridge.armDanger).toHaveBeenCalledWith(
      expect.objectContaining({ name: "feature", confirmLabel: "Discard & switch", onConfirm: expect.any(Function) }),
    );
    expect(commands.checkoutDiscard).not.toHaveBeenCalled();
  });

  it("onConfirm calls checkout_discard with the branch name + startPoint and reloads on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.checkoutDiscard).mockResolvedValueOnce({ ok: true, message: "force-switched", backupRef: "refs/gitgui/backup/1", conflictingFiles: [], cancelled: false });
    sidebarCtrl.forceDiscardCheckout("feature-x", "origin/feature-x", 2);
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.checkoutDiscard).toHaveBeenCalledWith("/repo", "feature-x", "origin/feature-x");
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("onConfirm warns and does not reload on failure", async () => {
    mockInTauri = true;
    vi.mocked(commands.checkoutDiscard).mockResolvedValueOnce({ ok: false, message: "bad ref", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.forceDiscardCheckout("feature", null, 1);
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("bad ref"));
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
  });
});

describe("newBranch", () => {
  it("startNewBranch opens the inline input, cancelNewBranch closes it", () => {
    sidebarCtrl.startNewBranch();
    expect(sidebarCtrl.newBranchOpen).toBe(true);
    sidebarCtrl.newBranchInput = "wip";
    sidebarCtrl.cancelNewBranch();
    expect(sidebarCtrl.newBranchOpen).toBe(false);
    expect(sidebarCtrl.newBranchInput).toBe("");
  });

  it("confirmNewBranch does nothing (just closes) on an empty/blank name", async () => {
    sidebarCtrl.startNewBranch();
    sidebarCtrl.newBranchInput = "   ";
    await sidebarCtrl.confirmNewBranch();
    expect(sidebarCtrl.newBranchOpen).toBe(false);
    expect(commands.createBranch).not.toHaveBeenCalled();
  });

  it("real mode: creates the branch from HEAD (no from selected) and reloads on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.createBranch).mockResolvedValueOnce({ ok: true, message: "created", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.startNewBranch();
    sidebarCtrl.newBranchInput = "feature/new";
    await sidebarCtrl.confirmNewBranch();
    expect(commands.createBranch).toHaveBeenCalledWith("/repo", "feature/new", null, true);
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
    expect(sidebarCtrl.newBranchOpen).toBe(false);
  });

  it("real mode: passes the selected start point through as create_branch's start_point", async () => {
    mockInTauri = true;
    vi.mocked(commands.createBranch).mockResolvedValueOnce({ ok: true, message: "created", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.startNewBranch();
    sidebarCtrl.newBranchInput = "feature/new";
    sidebarCtrl.newBranchFrom = "origin/main";
    await sidebarCtrl.confirmNewBranch();
    expect(commands.createBranch).toHaveBeenCalledWith("/repo", "feature/new", "origin/main", true);
    expect(sidebarCtrl.newBranchFrom).toBe("");
  });

  it("while a local branch filter is active, a newly created branch is auto-added to it (not left mysteriously hidden)", async () => {
    mockInTauri = true;
    sidebarCtrl.visibleLocal = ["main"];
    sidebarCtrl.visibleRemote = [];
    vi.mocked(commands.createBranch).mockResolvedValueOnce({ ok: true, message: "created", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.startNewBranch();
    sidebarCtrl.newBranchInput = "feature/new";
    await sidebarCtrl.confirmNewBranch();
    expect(sidebarCtrl.visibleLocal).toEqual(["main", "feature/new"]);
    expect(commands.setVisibleBranches).toHaveBeenCalledWith("/repo", false, ["main", "feature/new"], []);
  });

  it("with no filter active, creating a branch never touches setVisibleBranches", async () => {
    mockInTauri = true;
    vi.mocked(commands.createBranch).mockResolvedValueOnce({ ok: true, message: "created", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.startNewBranch();
    sidebarCtrl.newBranchInput = "feature/new";
    await sidebarCtrl.confirmNewBranch();
    expect(commands.setVisibleBranches).not.toHaveBeenCalled();
    expect(sidebarCtrl.visibleLocal).toBeNull();
  });
});

describe("rename branch (openRenameMenu / confirmRenameMenu)", () => {
  it("openRenameMenu pre-fills the current name and replaces the branch menu", () => {
    sidebarCtrl.openMenuAt("old-name", false, null, 10, 20);
    expect(sidebarCtrl.menu).not.toBeNull();
    sidebarCtrl.openRenameMenu("old-name", 10, 20);
    expect(sidebarCtrl.menu).toBeNull();
    expect(sidebarCtrl.renameMenu?.name).toBe("old-name");
    expect(sidebarCtrl.renameInput).toBe("old-name");
  });

  it("real mode: renames from -> to and reloads on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.renameBranch).mockResolvedValueOnce({ ok: true, message: "renamed", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.openRenameMenu("old-name", 0, 0);
    sidebarCtrl.renameInput = "new-name";
    await sidebarCtrl.confirmRenameMenu();
    expect(commands.renameBranch).toHaveBeenCalledWith("/repo", "old-name", "new-name");
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
    expect(sidebarCtrl.renameMenu).toBeNull();
  });

  it("an empty or unchanged name cancels without a request", async () => {
    mockInTauri = true;
    sidebarCtrl.openRenameMenu("old-name", 0, 0);
    sidebarCtrl.renameInput = "  old-name  "; // trims back to the same name
    await sidebarCtrl.confirmRenameMenu();
    expect(commands.renameBranch).not.toHaveBeenCalled();
    expect(sidebarCtrl.renameMenu).toBeNull();

    sidebarCtrl.openRenameMenu("old-name", 0, 0);
    sidebarCtrl.renameInput = "   ";
    await sidebarCtrl.confirmRenameMenu();
    expect(commands.renameBranch).not.toHaveBeenCalled();
  });

  it("carries the branch's visibility-filter entry across the rename", async () => {
    mockInTauri = true;
    sidebarCtrl.visibleLocal = ["main", "old-name"];
    sidebarCtrl.visibleRemote = [];
    vi.mocked(commands.renameBranch).mockResolvedValueOnce({ ok: true, message: "renamed", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.openRenameMenu("old-name", 0, 0);
    sidebarCtrl.renameInput = "new-name";
    await sidebarCtrl.confirmRenameMenu();
    expect(sidebarCtrl.visibleLocal).toEqual(["main", "new-name"]);
    expect(commands.setVisibleBranches).toHaveBeenCalledWith("/repo", false, ["main", "new-name"], []);
  });

  it("keeps the popover open on failure so it can be retried", async () => {
    mockInTauri = true;
    vi.mocked(commands.renameBranch).mockResolvedValueOnce({ ok: false, message: "already exists", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.openRenameMenu("old-name", 0, 0);
    sidebarCtrl.renameInput = "taken";
    await sidebarCtrl.confirmRenameMenu();
    expect(sidebarCtrl.renameMenu).not.toBeNull();
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
  });
});

describe("deleteBranch", () => {
  it("arms the shared danger scrim with a delete-branch context", () => {
    sidebarCtrl.deleteBranch("old-feature");
    expect(bridge.armDanger).toHaveBeenCalledWith(
      expect.objectContaining({ name: "old-feature", confirmLabel: "Delete branch", onConfirm: expect.any(Function) }),
    );
  });

  it("onConfirm calls delete_branch and reloads on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.deleteBranch).mockResolvedValueOnce({ ok: true, message: "deleted", backupRef: "refs/gitgui/deleted/x", conflictingFiles: [], cancelled: false });
    sidebarCtrl.deleteBranch("old-feature");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.deleteBranch).toHaveBeenCalledWith("/repo", "old-feature", false);
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
  });

  it("onConfirm retries with force when not-fully-merged and the user confirms", async () => {
    mockInTauri = true;
    vi.mocked(commands.deleteBranch)
      .mockResolvedValueOnce({ ok: false, message: "branch is not fully merged", backupRef: null, conflictingFiles: [], cancelled: false })
      .mockResolvedValueOnce({ ok: true, message: "force deleted", backupRef: null, conflictingFiles: [], cancelled: false });
    vi.spyOn(window, "confirm").mockReturnValueOnce(true);
    sidebarCtrl.deleteBranch("old-feature");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.deleteBranch).toHaveBeenNthCalledWith(2, "/repo", "old-feature", true);
  });

  it("onConfirm keeps the branch when the user declines the force-delete confirm", async () => {
    mockInTauri = true;
    vi.mocked(commands.deleteBranch).mockResolvedValueOnce({ ok: false, message: "branch is not fully merged", backupRef: null, conflictingFiles: [], cancelled: false });
    vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    sidebarCtrl.deleteBranch("old-feature");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.deleteBranch).toHaveBeenCalledTimes(1);
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("cancelled"));
  });
});

describe("deleteRemoteBranch", () => {
  it("arms the shared danger scrim with the remote branch name", () => {
    sidebarCtrl.deleteRemoteBranch("origin", "feat/old");
    expect(bridge.armDanger).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "origin/feat/old",
        phrase: "origin/feat/old",
        confirmLabel: "Delete remote branch",
        onConfirm: expect.any(Function),
      }),
    );
  });

  it("onConfirm calls delete_remote_branch and reloads the graph on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.deleteRemoteBranch).mockResolvedValueOnce({
      ok: true,
      message: "Deleted origin/feat/old.",
      backupRef: null,
      cancelled: false,
    });
    sidebarCtrl.deleteRemoteBranch("origin", "feat/old");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.deleteRemoteBranch).toHaveBeenCalledWith("/repo", "origin", "feat/old");
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("onConfirm warns via Tama when remote deletion fails", async () => {
    mockInTauri = true;
    vi.mocked(commands.deleteRemoteBranch).mockResolvedValueOnce({
      ok: false,
      message: "remote rejected (protected branch)",
      backupRef: null,
      cancelled: false,
    });
    sidebarCtrl.deleteRemoteBranch("origin", "main");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
    expect(bridge.tama.warn).toHaveBeenCalledWith("remote rejected (protected branch)");
  });
});

describe("resetToUpstream", () => {
  it("arms the shared danger scrim with a reset-to-upstream context", () => {
    sidebarCtrl.resetToUpstream("feature", "origin/feature");
    expect(bridge.armDanger).toHaveBeenCalledWith(
      expect.objectContaining({ name: "feature", confirmLabel: "Reset branch", onConfirm: expect.any(Function) }),
    );
  });

  it("takes the dialog copy from the sidebar locale strings, with the checked-out variant for HEAD (#90)", () => {
    sidebarCtrl.head = "feature";
    sidebarCtrl.resetToUpstream("feature", "origin/feature");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    expect(ctx.title).toBe(t("sidebar.reset_title", { name: "feature", upstream: "origin/feature" }));
    expect(ctx.lose).toBe(t("sidebar.reset_lose_head", { name: "feature", upstream: "origin/feature" }));
    expect(ctx.lose).toContain("uncommitted working-tree changes");
    expect(ctx.confirmLabel).toBe(t("sidebar.reset_confirm"));
  });

  it("onConfirm calls reset_branch_to_upstream and reloads on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.resetBranchToUpstream).mockResolvedValueOnce({ ok: true, message: "reset", backupRef: "refs/gitgui/backup/x", cancelled: false });
    sidebarCtrl.resetToUpstream("feature", "origin/feature");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.resetBranchToUpstream).toHaveBeenCalledWith("/repo", "feature");
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("onConfirm warns and does not reload when the backend refuses", async () => {
    mockInTauri = true;
    vi.mocked(commands.resetBranchToUpstream).mockResolvedValueOnce({ ok: false, message: "feature has no configured upstream to reset to.", backupRef: null, cancelled: false });
    sidebarCtrl.resetToUpstream("feature", "origin/feature");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
    expect(bridge.tama.warn).toHaveBeenCalledWith("feature has no configured upstream to reset to.");
  });

  it("demo mode: onConfirm never calls the backend", async () => {
    mockInTauri = false;
    sidebarCtrl.resetToUpstream("feature", "origin/feature");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.resetBranchToUpstream).not.toHaveBeenCalled();
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("(demo)"));
  });
});

describe("openMenu / closeMenu", () => {
  it("positions the menu clamped to the viewport width, from the anchor's rect", () => {
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openMenu("feature", false, anchor);
    expect(sidebarCtrl.menu).toEqual({ name: "feature", isCurrent: false, upstream: null, x: 10, y: 44 });
  });

  it("captures the upstream shorthand passed in, at open-time", () => {
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openMenu("feature", false, anchor, "origin/feature");
    expect(sidebarCtrl.menu).toEqual({ name: "feature", isCurrent: false, upstream: "origin/feature", x: 10, y: 44 });
  });

  it("closeMenu clears it", () => {
    sidebarCtrl.menu = { name: "x", isCurrent: false, upstream: null, x: 0, y: 0 };
    sidebarCtrl.closeMenu();
    expect(sidebarCtrl.menu).toBeNull();
  });

  it("opening the branch menu closes an open tag menu", () => {
    sidebarCtrl.tagMenu = { name: "v1.0.0", x: 0, y: 0 };
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openMenu("feature", false, anchor);
    expect(sidebarCtrl.tagMenu).toBeNull();
  });

  it("opening the branch menu closes an open merge-strategy menu", () => {
    sidebarCtrl.mergeMenu = { name: "feature", x: 0, y: 0 };
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openMenu("main", true, anchor);
    expect(sidebarCtrl.mergeMenu).toBeNull();
  });
});

describe("openTagMenu / closeTagMenu", () => {
  it("positions the tag menu clamped to the viewport width, from the anchor's rect", () => {
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openTagMenu("v1.0.0", anchor);
    expect(sidebarCtrl.tagMenu).toEqual({ name: "v1.0.0", x: 10, y: 44 });
  });

  it("closeTagMenu clears it", () => {
    sidebarCtrl.tagMenu = { name: "v1.0.0", x: 0, y: 0 };
    sidebarCtrl.closeTagMenu();
    expect(sidebarCtrl.tagMenu).toBeNull();
  });

  it("opening the tag menu closes an open branch menu", () => {
    sidebarCtrl.menu = { name: "main", isCurrent: true, upstream: null, x: 0, y: 0 };
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openTagMenu("v1.0.0", anchor);
    expect(sidebarCtrl.menu).toBeNull();
  });

  it("opening the tag menu closes an open submodule menu", () => {
    sidebarCtrl.submoduleMenu = { path: "sub", status: "clean", absolutePath: "/repo/sub", x: 0, y: 0 };
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openTagMenu("v1.0.0", anchor);
    expect(sidebarCtrl.submoduleMenu).toBeNull();
  });
});

describe("openSubmoduleMenu / closeSubmoduleMenu", () => {
  it("positions the submodule menu clamped to the viewport width, from the anchor's rect, capturing status/absolutePath", () => {
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openSubmoduleMenu("vendor/lib", "dirty", "/repo/vendor/lib", anchor);
    expect(sidebarCtrl.submoduleMenu).toEqual({ path: "vendor/lib", status: "dirty", absolutePath: "/repo/vendor/lib", x: 10, y: 44 });
  });

  it("closeSubmoduleMenu clears it", () => {
    sidebarCtrl.submoduleMenu = { path: "sub", status: "clean", absolutePath: "/repo/sub", x: 0, y: 0 };
    sidebarCtrl.closeSubmoduleMenu();
    expect(sidebarCtrl.submoduleMenu).toBeNull();
  });

  it("opening the submodule menu closes an open branch menu and an open tag menu", () => {
    sidebarCtrl.menu = { name: "main", isCurrent: true, upstream: null, x: 0, y: 0 };
    sidebarCtrl.tagMenu = { name: "v1.0.0", x: 0, y: 0 };
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openSubmoduleMenu("sub", "clean", "/repo/sub", anchor);
    expect(sidebarCtrl.menu).toBeNull();
    expect(sidebarCtrl.tagMenu).toBeNull();
  });

  it("opening the branch menu closes an open submodule menu", () => {
    sidebarCtrl.submoduleMenu = { path: "sub", status: "clean", absolutePath: "/repo/sub", x: 0, y: 0 };
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;
    sidebarCtrl.openMenu("feature", false, anchor);
    expect(sidebarCtrl.submoduleMenu).toBeNull();
  });
});

// Backlog #7: the "Merge into current…" strategy chooser, a SECOND-level
// popover opened from inside the branch popover's own button (reusing its
// already-computed x/y — see sidebarCtrl.openMergeMenu's own doc comment).
describe("openMergeMenu / closeMergeMenu (#7)", () => {
  it("positions the merge menu clamped to the viewport width, from the passed-in coordinates", () => {
    sidebarCtrl.openMergeMenu("feature", 10, 44);
    expect(sidebarCtrl.mergeMenu).toEqual({ name: "feature", x: 10, y: 44 });
  });

  it("closeMergeMenu clears it", () => {
    sidebarCtrl.mergeMenu = { name: "feature", x: 0, y: 0 };
    sidebarCtrl.closeMergeMenu();
    expect(sidebarCtrl.mergeMenu).toBeNull();
  });

  it("opening the merge menu closes an open branch menu, tag menu, and submodule menu", () => {
    sidebarCtrl.menu = { name: "feature", isCurrent: false, upstream: null, x: 0, y: 0 };
    sidebarCtrl.tagMenu = { name: "v1.0.0", x: 0, y: 0 };
    sidebarCtrl.submoduleMenu = { path: "sub", status: "clean", absolutePath: "/repo/sub", x: 0, y: 0 };
    sidebarCtrl.openMergeMenu("feature", 10, 44);
    expect(sidebarCtrl.menu).toBeNull();
    expect(sidebarCtrl.tagMenu).toBeNull();
    expect(sidebarCtrl.submoduleMenu).toBeNull();
  });

  it("opening the branch/tag/submodule menu each close an open merge menu", () => {
    const anchor = { getBoundingClientRect: () => ({ left: 10, bottom: 40 }) } as unknown as HTMLElement;

    sidebarCtrl.mergeMenu = { name: "feature", x: 0, y: 0 };
    sidebarCtrl.openTagMenu("v1.0.0", anchor);
    expect(sidebarCtrl.mergeMenu).toBeNull();

    sidebarCtrl.mergeMenu = { name: "feature", x: 0, y: 0 };
    sidebarCtrl.openSubmoduleMenu("sub", "clean", "/repo/sub", anchor);
    expect(sidebarCtrl.mergeMenu).toBeNull();
  });
});

// Backlog #7: the three ff/no-ff choices funnel through resolver.startMerge's
// now-optional `strategy` param; Squash goes through the NEW startMergeSquash
// entry point instead (see resolver.svelte.test.ts for its clean/conflict
// handling — this file only checks that sidebarCtrl calls the right resolver
// method with the right args).
describe("mergeInto (#7)", () => {
  it("design mode opens the resolver's merge demo (strategy-agnostic, same convention as rebaseOnto's demo)", async () => {
    mockInTauri = false;
    await sidebarCtrl.mergeInto("feature", "no-ff");
    expect(resolver.openDemo).toHaveBeenCalledWith("feature", "merge");
    expect(resolver.startMerge).not.toHaveBeenCalled();
  });

  it("real mode: \"auto\" forwards straight through to resolver.startMerge", async () => {
    mockInTauri = true;
    await sidebarCtrl.mergeInto("feature", "auto");
    expect(resolver.startMerge).toHaveBeenCalledWith("/repo", "feature", "auto");
  });

  it("real mode: \"no-ff\" forwards straight through to resolver.startMerge", async () => {
    mockInTauri = true;
    await sidebarCtrl.mergeInto("feature", "no-ff");
    expect(resolver.startMerge).toHaveBeenCalledWith("/repo", "feature", "no-ff");
  });

  it("real mode: \"ff-only\" forwards straight through to resolver.startMerge", async () => {
    mockInTauri = true;
    await sidebarCtrl.mergeInto("feature", "ff-only");
    expect(resolver.startMerge).toHaveBeenCalledWith("/repo", "feature", "ff-only");
  });
});

describe("squashInto (#7)", () => {
  it("design mode opens the resolver's merge-squash demo", async () => {
    mockInTauri = false;
    await sidebarCtrl.squashInto("feature");
    expect(resolver.openDemo).toHaveBeenCalledWith("feature", "merge-squash");
    expect(resolver.startMergeSquash).not.toHaveBeenCalled();
  });

  it("real mode calls resolver.startMergeSquash with the repo + target branch", async () => {
    mockInTauri = true;
    await sidebarCtrl.squashInto("feature");
    expect(resolver.startMergeSquash).toHaveBeenCalledWith("/repo", "feature");
  });
});

describe("newTag", () => {
  it("startNewTag opens the inline form, cancelNewTag closes it", () => {
    sidebarCtrl.startNewTag();
    expect(sidebarCtrl.newTagOpen).toBe(true);
    sidebarCtrl.newTagName = "v1.0.0";
    sidebarCtrl.newTagMessage = "release";
    sidebarCtrl.cancelNewTag();
    expect(sidebarCtrl.newTagOpen).toBe(false);
    expect(sidebarCtrl.newTagName).toBe("");
    expect(sidebarCtrl.newTagMessage).toBe("");
  });

  it("confirmNewTag does nothing (just closes) on an empty/blank name", async () => {
    sidebarCtrl.startNewTag();
    sidebarCtrl.newTagName = "   ";
    await sidebarCtrl.confirmNewTag();
    expect(sidebarCtrl.newTagOpen).toBe(false);
    expect(commands.createTag).not.toHaveBeenCalled();
  });

  it("real mode: creates a lightweight tag at HEAD (no message, no from) and reloads on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.createTag).mockResolvedValueOnce({ ok: true, message: "created", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.startNewTag();
    sidebarCtrl.newTagName = "v1.0.0";
    await sidebarCtrl.confirmNewTag();
    expect(commands.createTag).toHaveBeenCalledWith("/repo", "v1.0.0", null, null);
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
    expect(sidebarCtrl.newTagOpen).toBe(false);
  });

  it("real mode: passes a non-empty message through as an annotated tag, and the selected target", async () => {
    mockInTauri = true;
    vi.mocked(commands.createTag).mockResolvedValueOnce({ ok: true, message: "created", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.startNewTag();
    sidebarCtrl.newTagName = "v1.0.0";
    sidebarCtrl.newTagMessage = "release notes";
    sidebarCtrl.newTagFrom = "origin/main";
    await sidebarCtrl.confirmNewTag();
    expect(commands.createTag).toHaveBeenCalledWith("/repo", "v1.0.0", "origin/main", "release notes");
    expect(sidebarCtrl.newTagFrom).toBe("");
  });

  it("real mode: warns and does not reload on failure", async () => {
    mockInTauri = true;
    vi.mocked(commands.createTag).mockResolvedValueOnce({ ok: false, message: "tag already exists", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.startNewTag();
    sidebarCtrl.newTagName = "v1.0.0";
    await sidebarCtrl.confirmNewTag();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("tag already exists"));
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
    expect(sidebarCtrl.newTagOpen).toBe(true);
  });
});

describe("deleteTag", () => {
  it("arms the shared danger scrim with a delete-tag context", () => {
    sidebarCtrl.deleteTag("v1.0.0");
    expect(bridge.armDanger).toHaveBeenCalledWith(
      expect.objectContaining({ name: "v1.0.0", confirmLabel: "Delete tag", onConfirm: expect.any(Function) }),
    );
  });

  it("onConfirm calls delete_tag and reloads on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.deleteTag).mockResolvedValueOnce({ ok: true, message: "deleted", backupRef: "refs/gitgui/deleted-tag/x", conflictingFiles: [], cancelled: false });
    sidebarCtrl.deleteTag("v1.0.0");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(commands.deleteTag).toHaveBeenCalledWith("/repo", "v1.0.0");
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
  });

  it("onConfirm warns and does not reload on failure", async () => {
    mockInTauri = true;
    vi.mocked(commands.deleteTag).mockResolvedValueOnce({ ok: false, message: "tag does not exist", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.deleteTag("v1.0.0");
    const ctx = vi.mocked(bridge.armDanger).mock.calls[0][0] as any;
    await ctx.onConfirm();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("tag does not exist"));
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
  });
});

describe("pushTag", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    await sidebarCtrl.pushTag("v1.0.0");
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.pushTag).not.toHaveBeenCalled();
  });

  it("real mode: pushes the tag to origin (default remote) and cheers on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.pushTag).mockResolvedValueOnce({ ok: true, message: "pushed", backupRef: null, cancelled: false });
    await sidebarCtrl.pushTag("v1.0.0");
    expect(commands.pushTag).toHaveBeenCalledWith("/repo", null, "v1.0.0");
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
  });

  it("real mode: warns on failure", async () => {
    mockInTauri = true;
    vi.mocked(commands.pushTag).mockResolvedValueOnce({ ok: false, message: "rejected", backupRef: null, cancelled: false });
    await sidebarCtrl.pushTag("v1.0.0");
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("rejected"));
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    await sidebarCtrl.pushTag("v1.0.0");
    expect(commands.pushTag).not.toHaveBeenCalled();
  });
});

describe("pushBranch", () => {
  it("design mode is a cosmetic no-op with a toast", async () => {
    mockInTauri = false;
    const ok = await sidebarCtrl.pushBranch("feature", null);
    expect(ok).toBe(true);
    expect(bridge.tama.say).toHaveBeenCalledWith(expect.stringContaining("demo"));
    expect(commands.pushBranch).not.toHaveBeenCalled();
  });

  it("real mode: pushes the named branch (not necessarily current) and cheers on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.pushBranch).mockResolvedValueOnce({ ok: true, message: "pushed", backupRef: null, cancelled: false });
    const ok = await sidebarCtrl.pushBranch("feature", null);
    expect(ok).toBe(true);
    expect(commands.pushBranch).toHaveBeenCalledWith("/repo", "feature", null, null);
    expect(bridge.tama.set).toHaveBeenCalledWith("celebrate");
    // Refreshes so the moved origin/* label + ahead/behind update live.
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true);
  });

  it("real mode: passes a differently-named remote branch through", async () => {
    mockInTauri = true;
    vi.mocked(commands.pushBranch).mockResolvedValueOnce({ ok: true, message: "pushed", backupRef: null, cancelled: false });
    await sidebarCtrl.pushBranch("feature", "feature-review");
    expect(commands.pushBranch).toHaveBeenCalledWith("/repo", "feature", null, "feature-review");
  });

  it("real mode: warns and returns false on failure", async () => {
    mockInTauri = true;
    vi.mocked(commands.pushBranch).mockResolvedValueOnce({ ok: false, message: "rejected", backupRef: null, cancelled: false });
    const ok = await sidebarCtrl.pushBranch("feature", null);
    expect(ok).toBe(false);
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("rejected"));
  });

  it("is re-entrancy locked while busy", async () => {
    mockInTauri = true;
    sidebarCtrl.busy = true;
    const ok = await sidebarCtrl.pushBranch("feature", null);
    expect(ok).toBe(false);
    expect(commands.pushBranch).not.toHaveBeenCalled();
  });
});

describe("push-to popover (openPushMenu / confirmPushMenu / cancelPushMenu)", () => {
  it("openPushMenu closes every other popover and seeds an empty input", () => {
    sidebarCtrl.menu = { name: "main", isCurrent: true, upstream: null, x: 0, y: 0 };
    sidebarCtrl.pushBranchInput = "stale";
    sidebarCtrl.openPushMenu("feature", 10, 20);
    expect(sidebarCtrl.menu).toBeNull();
    expect(sidebarCtrl.pushMenu).toEqual({ name: "feature", x: 10, y: 20 });
    expect(sidebarCtrl.pushBranchInput).toBe("");
  });

  it("cancelPushMenu closes the popover without pushing", () => {
    sidebarCtrl.openPushMenu("feature", 10, 20);
    sidebarCtrl.pushBranchInput = "renamed";
    sidebarCtrl.cancelPushMenu();
    expect(sidebarCtrl.pushMenu).toBeNull();
    expect(sidebarCtrl.pushBranchInput).toBe("");
    expect(commands.pushBranch).not.toHaveBeenCalled();
  });

  it("confirmPushMenu with an empty input pushes under the SAME name and closes on success", async () => {
    mockInTauri = true;
    vi.mocked(commands.pushBranch).mockResolvedValueOnce({ ok: true, message: "pushed", backupRef: null, cancelled: false });
    sidebarCtrl.openPushMenu("feature", 10, 20);
    await sidebarCtrl.confirmPushMenu();
    expect(commands.pushBranch).toHaveBeenCalledWith("/repo", "feature", null, null);
    expect(sidebarCtrl.pushMenu).toBeNull();
  });

  it("confirmPushMenu with typed text pushes under that remote branch name", async () => {
    mockInTauri = true;
    vi.mocked(commands.pushBranch).mockResolvedValueOnce({ ok: true, message: "pushed", backupRef: null, cancelled: false });
    sidebarCtrl.openPushMenu("feature", 10, 20);
    sidebarCtrl.pushBranchInput = "  feature-review  ";
    await sidebarCtrl.confirmPushMenu();
    expect(commands.pushBranch).toHaveBeenCalledWith("/repo", "feature", null, "feature-review");
  });

  it("confirmPushMenu keeps the popover OPEN on failure so it can be retried", async () => {
    mockInTauri = true;
    vi.mocked(commands.pushBranch).mockResolvedValueOnce({ ok: false, message: "rejected", backupRef: null, cancelled: false });
    sidebarCtrl.openPushMenu("feature", 10, 20);
    sidebarCtrl.pushBranchInput = "feature-review";
    await sidebarCtrl.confirmPushMenu();
    expect(sidebarCtrl.pushMenu).toEqual({ name: "feature", x: 10, y: 20 });
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("rejected"));
  });

  it("confirmPushMenu passes the selected remote to commands.pushBranch", async () => {
    mockInTauri = true;
    sidebarCtrl.remotes = [
      { name: "origin/main", sha: "aaa" },
      { name: "gitea/main", sha: "bbb" },
    ];
    vi.mocked(commands.pushBranch).mockResolvedValueOnce({ ok: true, message: "pushed", backupRef: null, cancelled: false });
    sidebarCtrl.openPushMenu("feature", 10, 20);
    expect(sidebarCtrl.pushRemotes).toEqual(["gitea", "origin"]);
    expect(sidebarCtrl.pushRemote).toBe("origin");
    sidebarCtrl.pushRemote = "gitea";
    sidebarCtrl.pushBranchInput = "release";
    await sidebarCtrl.confirmPushMenu();
    expect(commands.pushBranch).toHaveBeenCalledWith("/repo", "feature", "gitea", "release");
    expect(sidebarCtrl.pushMenu).toBeNull();
  });

  it("confirmPushMenu is a no-op with nothing open", async () => {
    sidebarCtrl.pushMenu = null;
    await sidebarCtrl.confirmPushMenu();
    expect(commands.pushBranch).not.toHaveBeenCalled();
  });
});

describe("compareWithHead", () => {
  it("compares HEAD with the fully qualified ref, labelled by name", () => {
    sidebarCtrl.head = "main";
    sidebarCtrl.compareWithHead("branch", "feat/x", 10, 20);
    expect(rangeSummaryCtrl.openAt).toHaveBeenLastCalledWith("/repo", "HEAD", "refs/heads/feat/x", 10, 20, { a: "main", b: "feat/x" });
    sidebarCtrl.compareWithHead("tag", "v1.0", 1, 2);
    expect(rangeSummaryCtrl.openAt).toHaveBeenLastCalledWith("/repo", "HEAD", "refs/tags/v1.0", 1, 2, { a: "main", b: "v1.0" });
  });

  it("labels a detached HEAD as HEAD", () => {
    sidebarCtrl.head = null;
    sidebarCtrl.compareWithHead("tag", "v1.0", 0, 0);
    expect(rangeSummaryCtrl.openAt).toHaveBeenLastCalledWith("/repo", "HEAD", "refs/tags/v1.0", 0, 0, { a: "HEAD", b: "v1.0" });
  });
});

describe("rebaseOnto", () => {
  it("design mode opens the resolver's rebase demo", async () => {
    mockInTauri = false;
    await sidebarCtrl.rebaseOnto("main");
    expect(resolver.openDemo).toHaveBeenCalledWith("main", "rebase");
    expect(resolver.startRebase).not.toHaveBeenCalled();
  });

  it("real mode calls resolver.startRebase with the repo + target branch", async () => {
    mockInTauri = true;
    await sidebarCtrl.rebaseOnto("main");
    expect(resolver.startRebase).toHaveBeenCalledWith("/repo", "main");
  });
});

describe("setSnapshots / reset", () => {
  it("setSnapshots copies the array", () => {
    const snaps = [{ ref: "refs/gitgui/backup/1", ts: 100, sha: "abc1234", subject: "x" }];
    sidebarCtrl.setSnapshots(snaps);
    expect(sidebarCtrl.snapshots).toEqual(snaps);
    expect(sidebarCtrl.snapshots).not.toBe(snaps);
  });

  it("reset clears everything including an open menu, tag menu, submodule menu, merge menu, hasRepo, and submodules", () => {
    sidebarCtrl.locals = [{ name: "main", sha: "x", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    sidebarCtrl.head = "main";
    sidebarCtrl.menu = { name: "main", isCurrent: true, upstream: null, x: 0, y: 0 };
    sidebarCtrl.tagMenu = { name: "v1.0.0", x: 0, y: 0 };
    sidebarCtrl.submoduleMenu = { path: "sub", status: "clean", absolutePath: "/repo/sub", x: 0, y: 0 };
    sidebarCtrl.mergeMenu = { name: "feature", x: 0, y: 0 };
    sidebarCtrl.dirtyCheckoutMenu = { name: "feature", startPoint: null, files: ["a.txt"], x: 0, y: 0 };
    sidebarCtrl.hasRepo = true;
    sidebarCtrl.submodules = [{ name: "vendor/a", path: "vendor/a", absolutePath: "/repo/vendor/a", url: null, status: "clean", headSha: "x", workdirSha: "x" }];
    sidebarCtrl.reset();
    expect(sidebarCtrl.locals).toEqual([]);
    expect(sidebarCtrl.head).toBeNull();
    expect(sidebarCtrl.menu).toBeNull();
    expect(sidebarCtrl.tagMenu).toBeNull();
    expect(sidebarCtrl.submoduleMenu).toBeNull();
    expect(sidebarCtrl.mergeMenu).toBeNull();
    expect(sidebarCtrl.dirtyCheckoutMenu).toBeNull();
    expect(sidebarCtrl.hasRepo).toBe(false);
    expect(sidebarCtrl.submodules).toEqual([]);
  });
});

describe("copySnapshotSha", () => {
  it("writes to the clipboard and clears the copied flag after a delay", () => {
    vi.useFakeTimers();
    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });

    sidebarCtrl.copySnapshotSha("abc1234");
    expect(writeText).toHaveBeenCalledWith("abc1234");
    expect(sidebarCtrl.copiedSnapshotSha).toBe("abc1234");

    vi.advanceTimersByTime(900);
    expect(sidebarCtrl.copiedSnapshotSha).toBe("");
    vi.useRealTimers();
  });
});

describe("copyBranchName", () => {
  it("writes to the clipboard and clears the copied flag after a delay", () => {
    vi.useFakeTimers();
    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });

    sidebarCtrl.copyBranchName("feature/inline-diff");
    expect(writeText).toHaveBeenCalledWith("feature/inline-diff");
    expect(sidebarCtrl.copiedBranch).toBe("feature/inline-diff");

    vi.advanceTimersByTime(900);
    expect(sidebarCtrl.copiedBranch).toBe("");
    vi.useRealTimers();
  });

  it("a later copy's own timeout doesn't clear feedback for an even-later copy of a DIFFERENT name", () => {
    vi.useFakeTimers();
    Object.assign(navigator, { clipboard: { writeText: vi.fn() } });

    sidebarCtrl.copyBranchName("main");
    vi.advanceTimersByTime(500);
    sidebarCtrl.copyBranchName("dev"); // a second copy before the first's timeout fires
    expect(sidebarCtrl.copiedBranch).toBe("dev");

    vi.advanceTimersByTime(500); // main's original 900ms timeout fires here — must be a no-op now
    expect(sidebarCtrl.copiedBranch).toBe("dev");

    vi.advanceTimersByTime(400); // dev's own 900ms timeout
    expect(sidebarCtrl.copiedBranch).toBe("");
    vi.useRealTimers();
  });
});

// ── ref folder tree (Git-Fork-style "/"-segmented hierarchy) ────────────────
// buildRefRows/refFolderPaths/remoteHead are pure module-level functions, so
// these drive them directly with plain string fixtures — no controller state,
// no DOM, no mocked commands.

describe("remoteHead", () => {
  it("takes the remote name off the front", () => {
    expect(remoteHead("origin/feature/x")).toBe("origin");
    expect(remoteHead("upstream/main")).toBe("upstream");
  });

  it("returns null for a name with no remote prefix, rather than guessing one", () => {
    expect(remoteHead("main")).toBeNull();
  });
});

describe("buildRefRows", () => {
  const never = () => false;
  const id = (s: string) => s;

  it("renders a flat ref list as plain depth-0 leaves, sorted by name", () => {
    const rows = buildRefRows(["main", "dev"], id, never);
    expect(rows).toEqual([
      { kind: "leaf", path: "dev", label: "dev", depth: 0, item: "dev" },
      { kind: "leaf", path: "main", label: "main", depth: 0, item: "main" },
    ]);
  });

  it("groups a shared prefix into a folder and shows only the last segment on the leaf", () => {
    const rows = buildRefRows(["feature/a", "feature/b"], id, never);
    expect(rows).toEqual([
      { kind: "folder", path: "feature", label: "feature", depth: 0, count: 2, collapsed: false },
      { kind: "leaf", path: "feature/a", label: "a", depth: 1, item: "feature/a" },
      { kind: "leaf", path: "feature/b", label: "b", depth: 1, item: "feature/b" },
    ]);
  });

  it("keeps the leaf's FULL name in path so row hooks (data-branch, checkout) still address the real ref", () => {
    const rows = buildRefRows(["feature/some-work"], id, never);
    const leaf = rows.find((r) => r.kind === "leaf")!;
    expect(leaf.path).toBe("feature/some-work");
    expect(leaf.label).toBe("some-work");
  });

  it("nests arbitrarily deep, one folder per segment", () => {
    const rows = buildRefRows(["fix/win/askpass"], id, never);
    expect(rows).toEqual([
      { kind: "folder", path: "fix", label: "fix", depth: 0, count: 1, collapsed: false },
      { kind: "folder", path: "fix/win", label: "win", depth: 1, count: 1, collapsed: false },
      { kind: "leaf", path: "fix/win/askpass", label: "askpass", depth: 2, item: "fix/win/askpass" },
    ]);
  });

  it("puts every folder before every plain branch at the same level", () => {
    // `alpha` sorts before `zeta` alphabetically, but it's a LEAF — folders
    // come first regardless, so the structure of a level is all at its top.
    const rows = buildRefRows(["zeta/b", "alpha", "zeta/a"], id, never);
    expect(rows.map((r) => `${r.kind}:${r.label}`)).toEqual(["folder:zeta", "leaf:a", "leaf:b", "leaf:alpha"]);
  });

  it("sorts folders A-Z and leaves A-Z independently, at every level", () => {
    const rows = buildRefRows(["z/9", "z/1", "b/x", "m", "a"], id, never);
    expect(rows.map((r) => `${r.kind}:${r.label}`)).toEqual([
      "folder:b",
      "leaf:x",
      "folder:z",
      "leaf:1",
      "leaf:9",
      "leaf:a",
      "leaf:m",
    ]);
  });

  it("re-sorts regardless of the order items arrive in", () => {
    const forwards = buildRefRows(["a/1", "a/2", "b"], id, never).map((r) => r.label);
    const backwards = buildRefRows(["b", "a/2", "a/1"], id, never).map((r) => r.label);
    expect(backwards).toEqual(forwards);
  });

  it("sorts numerically, so release/10 comes after release/2 rather than before it", () => {
    // Plain lexicographic ordering puts "10" before "2", which is actively
    // wrong for the version-like names this grouping exists to tidy up.
    const rows = buildRefRows(["release/10", "release/2", "release/1"], id, never);
    expect(rows.filter((r) => r.kind === "leaf").map((r) => r.label)).toEqual(["1", "2", "10"]);
  });

  it("sorts case-insensitively, so Fix/ and fix/ don't land far apart", () => {
    const rows = buildRefRows(["beta", "Alpha", "gamma"], id, never);
    expect(rows.map((r) => r.label)).toEqual(["Alpha", "beta", "gamma"]);
  });

  it("counts every leaf at or below a folder, including nested ones", () => {
    const rows = buildRefRows(["r/1/a", "r/1/b", "r/2/c"], id, never);
    const byPath = Object.fromEntries(rows.filter((r) => r.kind === "folder").map((r) => [r.path, r.count]));
    expect(byPath).toEqual({ r: 3, "r/1": 2, "r/2": 1 });
  });

  it("a collapsed folder still reports its count but emits none of its descendants", () => {
    const rows = buildRefRows(["feature/a", "feature/b", "main"], id, (p) => p === "feature");
    expect(rows).toEqual([
      { kind: "folder", path: "feature", label: "feature", depth: 0, count: 2, collapsed: true },
      { kind: "leaf", path: "main", label: "main", depth: 0, item: "main" },
    ]);
  });

  it("collapses nested folders independently of their parent", () => {
    const rows = buildRefRows(["a/b/c", "a/d"], id, (p) => p === "a/b");
    expect(rows.map((r) => r.kind + ":" + r.path)).toEqual(["folder:a", "folder:a/b", "leaf:a/d"]);
  });

  it("forceExpand overrides collapsed state without clearing it (filter-active behavior)", () => {
    const collapsed = (p: string) => p === "feature";
    const folded = buildRefRows(["feature/a"], id, collapsed);
    expect(folded).toHaveLength(1); // just the folder row

    const forced = buildRefRows(["feature/a"], id, collapsed, true);
    expect(forced.map((r) => r.kind)).toEqual(["folder", "leaf"]);
    // The folder still reports itself as expanded while forced, so the view's
    // twisty doesn't render "closed" over visible children.
    expect(forced[0]).toMatchObject({ kind: "folder", collapsed: false });
  });

  it("works on objects via getName, exposing the original item on the leaf", () => {
    const items = [{ name: "feature/x", sha: "abc" }];
    const rows = buildRefRows(items, (b) => b.name, never);
    const leaf = rows.find((r) => r.kind === "leaf")!;
    expect(leaf.item).toBe(items[0]);
  });

  it("drops empty segments instead of rendering a blank folder row", () => {
    // git rejects these ref names; pure defensiveness for a hand-typed fixture.
    const rows = buildRefRows(["a//b", "trailing/"], id, never);
    expect(rows).toEqual([
      { kind: "folder", path: "a", label: "a", depth: 0, count: 1, collapsed: false },
      { kind: "leaf", path: "a//b", label: "b", depth: 1, item: "a//b" },
      { kind: "leaf", path: "trailing/", label: "trailing", depth: 0, item: "trailing/" },
    ]);
  });

  it("ignores a name that is nothing but separators", () => {
    expect(buildRefRows(["//"], id, never)).toEqual([]);
  });

  it("returns an empty list for no items", () => {
    expect(buildRefRows([], id, never)).toEqual([]);
  });

  it("a folder and a leaf can share a name without colliding", () => {
    const rows = buildRefRows(["release", "release/1.0"], id, never);
    // The folder wins the ordering (folders always precede leaves); the
    // same-named leaf still renders, it just follows.
    expect(rows.map((r) => r.kind + ":" + r.path)).toEqual(["folder:release", "leaf:release/1.0", "leaf:release"]);
  });
});

describe("refFolderPaths", () => {
  it("lists every folder at every nesting level, deduplicated, in first-appearance order", () => {
    expect(refFolderPaths(["a/b/c", "a/d", "z/e"], (s) => s)).toEqual(["a", "a/b", "z"]);
  });

  it("returns nothing for a flat list (so the collapse-all control can hide itself)", () => {
    expect(refFolderPaths(["main", "dev"], (s) => s)).toEqual([]);
  });
});

describe("sidebar folder collapse state", () => {
  beforeEach(() => {
    sidebarCtrl.folderOpen = {};
    sidebarCtrl.locals = [];
    sidebarCtrl.remotes = [];
    sidebarCtrl.tags = [];
    sidebarCtrl.head = null;
  });

  it("starts every folder CLOSED with no interaction at all", () => {
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(true);
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin/feature")).toBe(true);
    expect(sidebarCtrl.isFolderCollapsed("tag", "v1")).toBe(true);
  });

  it("but a REMOTE's own node starts OPEN, so opening the section shows branches", () => {
    // The Remotes section is a <details> that's already shut until clicked;
    // leaving the remotes shut too would mean two clicks before one branch
    // appears. Only the remote itself — folders nested inside it stay closed.
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin")).toBe(false);
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin/feature")).toBe(true);
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin/feature/win")).toBe(true);
  });

  it("an explicit collapse of a remote sticks, overriding its open-by-default", () => {
    sidebarCtrl.toggleFolder("remote", "origin");
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin")).toBe(true);
  });

  it("toggles a folder open then closed again", () => {
    sidebarCtrl.toggleFolder("local", "feature");
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(false);
    sidebarCtrl.toggleFolder("local", "feature");
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(true);
  });

  it("keys by section, so the same folder name under Local/Remotes/Tags folds independently", () => {
    sidebarCtrl.toggleFolder("local", "feature");
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(false);
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin/feature")).toBe(true);
    expect(sidebarCtrl.isFolderCollapsed("tag", "feature")).toBe(true);
  });

  it("keeps the folders leading to the CURRENT branch open by default", () => {
    // Collapsing everything by default is the point, but the "you are here"
    // marker on HEAD is a headline orientation feature — burying it on every
    // launch would trade clutter for disorientation.
    sidebarCtrl.head = "feature/win/mine";
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(false);
    expect(sidebarCtrl.isFolderCollapsed("local", "feature/win")).toBe(false);
    expect(sidebarCtrl.isFolderCollapsed("local", "other")).toBe(true);
  });

  it("does not treat a folder whose name merely PREFIXES the current branch as on its path", () => {
    sidebarCtrl.head = "featureful";
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(true);
  });

  it("applies the HEAD exception only to Local — remotes and tags have no current of their own", () => {
    sidebarCtrl.head = "feature/x";
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(false);
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin/feature")).toBe(true);
    expect(sidebarCtrl.isFolderCollapsed("tag", "feature")).toBe(true);
  });

  it("lets an explicit collapse of the HEAD folder stick, overriding the default", () => {
    sidebarCtrl.head = "feature/x";
    sidebarCtrl.toggleFolder("local", "feature");
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(true);
  });

  // The two halves of refreshRefs' repo-change guard, exercised THROUGH
  // refresh() — poking folderOpen directly would keep passing with the guard
  // deleted, which is exactly the regression these exist to catch. Paths like
  // `local:feature` recur in every repo, so a fold carried across a switch
  // would silently apply one repo's folds to the next.
  it("switching repos through refresh() clears folder state left by the previous repo", async () => {
    mockInTauri = true;
    const refs = ok({
      head: "main",
      locals: [{ name: "feature/x", sha: "1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }],
      remotes: [],
      tags: [],
    });
    vi.mocked(commands.listRefs).mockResolvedValue(refs);

    await sidebarCtrl.refresh("/repo-a");
    sidebarCtrl.toggleFolder("local", "feature"); // explicitly OPENED in repo-a
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(false);

    await sidebarCtrl.refresh("/repo-b");
    expect(sidebarCtrl.folderOpen).toEqual({});
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(true); // back to the default
  });

  it("re-refreshing the SAME repo preserves the user's folds (the guard clears on change only)", async () => {
    mockInTauri = true;
    const refs = ok({
      head: "main",
      locals: [{ name: "feature/x", sha: "1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }],
      remotes: [],
      tags: [],
    });
    vi.mocked(commands.listRefs).mockResolvedValue(refs);

    await sidebarCtrl.refresh("/repo-a");
    sidebarCtrl.toggleFolder("local", "feature");

    // Every mutation path ends in another refresh of the same repo — a
    // checkout or commit must not snap the tree shut.
    await sidebarCtrl.refresh("/repo-a");
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(false);
  });

  it("collapse-all folds every nested folder of one section, leaving other sections untouched", () => {
    sidebarCtrl.locals = [
      { name: "feature/win/a", sha: "1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
      { name: "main", sha: "2", ahead: null, behind: null, upstream: null, lastCommitTime: NOW },
    ];
    sidebarCtrl.toggleFolder("remote", "origin/keepme"); // explicitly OPENED

    sidebarCtrl.setAllFoldersCollapsed("local", true);
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(true);
    expect(sidebarCtrl.isFolderCollapsed("local", "feature/win")).toBe(true);
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin/keepme")).toBe(false); // other section survives
  });

  it("collapse-all also overrides the HEAD default, rather than leaving that one folder open", () => {
    sidebarCtrl.head = "feature/x";
    sidebarCtrl.locals = [{ name: "feature/x", sha: "1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    sidebarCtrl.setAllFoldersCollapsed("local", true);
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(true);
  });

  it("expand-all opens every folder of this section only", () => {
    sidebarCtrl.locals = [{ name: "feature/win/a", sha: "1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    sidebarCtrl.remotes = [{ name: "origin/other/y", sha: "1" }];
    sidebarCtrl.setAllFoldersCollapsed("local", false);
    expect(sidebarCtrl.isFolderCollapsed("local", "feature")).toBe(false);
    expect(sidebarCtrl.isFolderCollapsed("local", "feature/win")).toBe(false);
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin/other")).toBe(true); // untouched
  });

  it("makes each remote its own outermost folder, so two remotes' same-named folders fold apart", () => {
    // REGRESSION: remote rows once grouped on the ref with its remote stripped,
    // which gave both of these a folder path of just `feature` — folding either
    // one silently folded the other.
    sidebarCtrl.remotes = [
      { name: "origin/feature/x", sha: "1" },
      { name: "upstream/feature/y", sha: "2" },
    ];
    expect(sidebarCtrl.folderPaths("remote")).toEqual(["origin", "origin/feature", "upstream", "upstream/feature"]);

    sidebarCtrl.toggleFolder("remote", "origin/feature");
    expect(sidebarCtrl.isFolderCollapsed("remote", "origin/feature")).toBe(false);
    expect(sidebarCtrl.isFolderCollapsed("remote", "upstream/feature")).toBe(true);
  });

  it("remote collapse-all reaches every remote and every folder inside it", () => {
    sidebarCtrl.remotes = [
      { name: "origin/feature/x", sha: "1" },
      { name: "upstream/feature/y", sha: "2" },
    ];
    sidebarCtrl.setAllFoldersCollapsed("remote", false);
    for (const p of ["origin", "origin/feature", "upstream", "upstream/feature"]) {
      expect(sidebarCtrl.isFolderCollapsed("remote", p)).toBe(false);
    }
  });

  it("a remote ref with no remote prefix at all yields no folder", () => {
    sidebarCtrl.remotes = [{ name: "weird", sha: "1" }];
    expect(sidebarCtrl.folderPaths("remote")).toEqual([]);
  });

  it("folderPaths is empty until a ref actually has a folder — the collapse-all control hides on that", () => {
    expect(sidebarCtrl.folderPaths("local")).toEqual([]);
    sidebarCtrl.locals = [{ name: "main", sha: "1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    expect(sidebarCtrl.folderPaths("local")).toEqual([]);
    sidebarCtrl.locals = [{ name: "feature/a", sha: "1", ahead: null, behind: null, upstream: null, lastCommitTime: NOW }];
    expect(sidebarCtrl.folderPaths("local")).toEqual(["feature"]);
  });

  it("folderPaths covers Tags too", () => {
    expect(sidebarCtrl.folderPaths("tag")).toEqual([]);
    sidebarCtrl.tags = [{ name: "v1.0", sha: "1" }];
    expect(sidebarCtrl.folderPaths("tag")).toEqual([]);
    sidebarCtrl.tags = [{ name: "v1/rc1", sha: "1" }];
    expect(sidebarCtrl.folderPaths("tag")).toEqual(["v1"]);
  });
});

describe("jumpToRef (click a sidebar ref -> select its tip commit)", () => {
  // Failure warnings are held for JUMP_WARN_HOLD_MS so a double-click can cancel
  // them (see warnJumpFailed) — fake timers let each test assert the message
  // WITHOUT the hold turning every warn assertion into a race. Success is still
  // synchronous, so the happy-path tests need no flush at all.
  beforeEach(() => {
    vi.useFakeTimers();
    mockStreamComplete = true;
    vi.mocked(bridge.goToOid).mockReturnValue(true);
    // vi.clearAllMocks() (resetAll) clears CALLS but keeps an implementation set
    // by mockReturnValue, so the one test that makes the label fallback succeed
    // would otherwise leak "true" into every test after it.
    vi.mocked(bridge.goToRefLabel).mockReturnValue(false);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  // Long enough to clear the hold, whatever it's tuned to.
  const flushWarning = () => vi.advanceTimersByTime(2000);

  it("hands the ref's full 40-char sha to the graph, untouched", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    sidebarCtrl.jumpToRef("local", "feature/x", sha);
    expect(bridge.goToOid).toHaveBeenCalledWith(sha);
    flushWarning();
    expect(bridge.tama.warn).not.toHaveBeenCalled();
  });

  it("says the graph is still loading when the stream hasn't finished", () => {
    // graphStreamComplete only ever flips true from the real app's IN_TAURI-gated
    // stream handling — this scenario is specifically the real app mid-stream, not
    // design mode (which never takes this branch; see the next test).
    mockInTauri = true;
    mockStreamComplete = false;
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "main", "a".repeat(40));
    flushWarning();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("Still loading"));
  });

  it("design mode never claims the graph is still loading (there's no real stream) — falls through to the unreachable-commit hint", () => {
    mockInTauri = false;
    mockStreamComplete = false;
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "main", "a".repeat(40));
    flushWarning();
    const msg = vi.mocked(bridge.tama.warn).mock.calls[0][0] as string;
    expect(msg).not.toContain("Still loading");
    expect(msg).toContain("main");
  });

  it("points an unticked branch at its checkbox", () => {
    sidebarCtrl.visibleLocal = ["main"]; // feature/x is filtered out
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "feature/x", "b".repeat(40));
    flushWarning();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("checkbox"));
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("feature/x"));
  });

  it("never tells a TAG to tick a checkbox — tags have none, and never seed the walk", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("tag", "v1.0.0", "c".repeat(40));
    flushWarning();
    const msg = vi.mocked(bridge.tama.warn).mock.calls[0][0] as string;
    expect(msg).toContain("v1.0.0");
    expect(msg).not.toContain("checkbox");
  });

  it("a TICKED branch that still isn't there is reported as unreachable, not as hidden", () => {
    sidebarCtrl.visibleLocal = null; // no filter: everything is ticked
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "main", "d".repeat(40));
    flushWarning();
    const msg = vi.mocked(bridge.tama.warn).mock.calls[0][0] as string;
    expect(msg).not.toContain("checkbox");
    expect(msg).toContain("main");
  });

  it("warns without calling the graph at all when the ref carries no sha", () => {
    sidebarCtrl.jumpToRef("local", "main", "");
    expect(bridge.goToOid).not.toHaveBeenCalled();
    flushWarning();
    expect(bridge.tama.warn).toHaveBeenCalled();
  });

  // ── the graph itself stopped short (PR review #2) ────────────────────────
  it("blames the truncated/errored graph, not the branch, when a SHOWN branch's commit is missing", () => {
    // The self-contradiction this replaces: execution only gets past the
    // isBranchVisible check because the branch IS shown, so "no branch currently
    // shown reaches its commit" argued with itself.
    sidebarCtrl.visibleLocal = null; // no filter: `main` is shown
    mockGraphIncomplete = true;
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "main", "e".repeat(40));
    flushWarning();
    const msg = vi.mocked(bridge.tama.warn).mock.calls[0][0] as string;
    expect(msg).toContain("main");
    expect(msg).toContain("Only part of the history is loaded");
    expect(msg).not.toContain("no branch currently shown");
  });

  it("still points an UNTICKED branch at its checkbox even when the graph is incomplete — that fix is actionable", () => {
    sidebarCtrl.visibleLocal = ["main"]; // feature/x is filtered out
    mockGraphIncomplete = true;
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "feature/x", "f".repeat(40));
    flushWarning();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("checkbox"));
  });

  it("a complete graph never reaches the incomplete message", () => {
    sidebarCtrl.visibleLocal = null;
    mockGraphIncomplete = false;
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "main", "e".repeat(40));
    flushWarning();
    const msg = vi.mocked(bridge.tama.warn).mock.calls[0][0] as string;
    expect(msg).not.toContain("Only part of the history is loaded");
    expect(msg).toContain("no branch currently shown");
  });

  // ── design-mode label fallback (PR review #1) ────────────────────────────
  it("falls back to a label match when the oid join fails, and says nothing on success", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    vi.mocked(bridge.goToRefLabel).mockReturnValue(true);
    sidebarCtrl.jumpToRef("local", "main", "a".repeat(40));
    expect(bridge.goToRefLabel).toHaveBeenCalledWith("main");
    flushWarning();
    expect(bridge.tama.warn).not.toHaveBeenCalled();
  });

  it("never consults the label fallback when the oid join already landed", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(true);
    sidebarCtrl.jumpToRef("local", "main", "a".repeat(40));
    expect(bridge.goToRefLabel).not.toHaveBeenCalled();
  });

  // ── the failure warning is held, so a double-click can cancel it (#3) ────
  it("holds a failure warning back rather than firing it synchronously", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "main", "a".repeat(40));
    expect(bridge.tama.warn).not.toHaveBeenCalled(); // still pending
    flushWarning();
    expect(bridge.tama.warn).toHaveBeenCalled();
  });

  it("cancelJumpWarning drops the pending warning — the double-click-to-checkout case", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "main", "a".repeat(40)); // first click of a double-click
    sidebarCtrl.cancelJumpWarning(); // what every ondblclick handler does
    flushWarning();
    expect(bridge.tama.warn).not.toHaveBeenCalled();
  });

  it("closing the repo drops a held warning — Tama must not scold about a ref of a repo that's gone", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("local", "main", "a".repeat(40));
    sidebarCtrl.reset(); // what closing the repo does
    flushWarning();
    expect(bridge.tama.warn).not.toHaveBeenCalled();
  });

  it("a later SUCCESSFUL jump supersedes an armed warning — no scolding about the ref you left", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("tag", "v0.9.0", "a".repeat(40)); // not loaded -> warning armed
    vi.advanceTimersByTime(100); // still inside the hold
    vi.mocked(bridge.goToOid).mockReturnValue(true);
    sidebarCtrl.jumpToRef("tag", "v1.0.0", "b".repeat(40)); // lands fine
    flushWarning();
    expect(bridge.tama.warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a later FAILING jump replaces the armed warning rather than adding to it", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(false);
    sidebarCtrl.jumpToRef("tag", "v0.9.0", "a".repeat(40));
    vi.advanceTimersByTime(100);
    sidebarCtrl.jumpToRef("tag", "v1.0.0", "b".repeat(40));
    flushWarning();
    expect(bridge.tama.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(bridge.tama.warn).mock.calls[0][0]).toContain("v1.0.0");
  });

  it("a SUCCESSFUL jump is never delayed — no timer on the common case", () => {
    vi.mocked(bridge.goToOid).mockReturnValue(true);
    sidebarCtrl.jumpToRef("local", "main", "a".repeat(40));
    expect(bridge.goToOid).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("pinned branches + focus", () => {
  it("refresh loads the pinned refs, the focus flag and the expanded-fold count", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValueOnce(ok({ head: "main", locals: [], remotes: [], tags: [] }));
    vi.mocked(commands.getPinned).mockResolvedValueOnce(ok({ refs: ["refs/heads/main"], focus: true }));
    addExpanded("/repo", ["a1", "a2"]);
    await sidebarCtrl.refresh("/repo");
    expect(commands.getPinned).toHaveBeenCalledWith("/repo");
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/main"]);
    expect(sidebarCtrl.focusPinned).toBe(true);
    expect(sidebarCtrl.expandedCount).toBe(2);
  });

  it("a repo switch whose pin read fails never writes the old repo's pins into the new one", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValue(ok({ head: "main", locals: [], remotes: [], tags: [] }));
    vi.mocked(commands.getPinned).mockResolvedValueOnce(ok({ refs: ["refs/heads/old-only"], focus: true }));
    await sidebarCtrl.refresh("/old");
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/old-only"]);

    vi.mocked(commands.getPinned).mockResolvedValueOnce(err("registry unreadable"));
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.pinned).toEqual([]);
    expect(sidebarCtrl.focusPinned).toBe(false);

    await sidebarCtrl.togglePin("refs/heads/new");
    expect(commands.setPinned).toHaveBeenLastCalledWith("/repo", ["refs/heads/new"]);
  });

  it("a repo switch clears the old repo's pins before the new read lands", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValue(ok({ head: "main", locals: [], remotes: [], tags: [] }));
    vi.mocked(commands.getPinned).mockResolvedValueOnce(ok({ refs: ["refs/heads/old-only"], focus: true }));
    await sidebarCtrl.refresh("/old");
    let land!: (v: Awaited<ReturnType<typeof commands.getPinned>>) => void;
    vi.mocked(commands.getPinned).mockReturnValueOnce(new Promise((r) => (land = r)));
    const pending = sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.pinned).toEqual([]);
    expect(sidebarCtrl.focusPinned).toBe(false);
    land(ok({ refs: ["refs/heads/main"], focus: false }));
    await pending;
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/main"]);
  });

  it("a pin read that throws clears too", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValue(ok({ head: "main", locals: [], remotes: [], tags: [] }));
    vi.mocked(commands.getPinned).mockResolvedValueOnce(ok({ refs: ["refs/heads/old-only"], focus: true }));
    await sidebarCtrl.refresh("/old");
    vi.mocked(commands.getPinned).mockRejectedValueOnce(new Error("ipc down"));
    await sidebarCtrl.refresh("/repo");
    expect(sidebarCtrl.pinned).toEqual([]);
    expect(sidebarCtrl.focusPinned).toBe(false);
  });

  it("a slow pin read for the previous repo can't land on the new one", async () => {
    mockInTauri = true;
    vi.mocked(commands.listRefs).mockResolvedValue(ok({ head: "main", locals: [], remotes: [], tags: [] }));
    let landOld!: (v: Awaited<ReturnType<typeof commands.getPinned>>) => void;
    vi.mocked(commands.getPinned).mockReturnValueOnce(new Promise((r) => (landOld = r)));
    const old = sidebarCtrl.refresh("/old");
    vi.mocked(commands.getPinned).mockResolvedValueOnce(ok({ refs: ["refs/heads/main"], focus: false }));
    await sidebarCtrl.refresh("/repo");
    landOld(ok({ refs: ["refs/heads/old-only"], focus: true }));
    await old;
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/main"]);
    expect(sidebarCtrl.focusPinned).toBe(false);
  });

  it("reset() forgets the pins, the focus flag and the expanded count", () => {
    sidebarCtrl.pinned = ["refs/heads/main"];
    sidebarCtrl.focusPinned = true;
    sidebarCtrl.expandedCount = 4;
    sidebarCtrl.reset();
    expect(sidebarCtrl.pinned).toEqual([]);
    expect(sidebarCtrl.focusPinned).toBe(false);
    expect(sidebarCtrl.expandedCount).toBe(0);
  });

  it("togglePin adds then removes a ref, persisting full ref names via setPinned", async () => {
    mockInTauri = true;
    await sidebarCtrl.togglePin("refs/heads/feature");
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/feature"]);
    expect(commands.setPinned).toHaveBeenLastCalledWith("/repo", ["refs/heads/feature"]);
    expect(sidebarCtrl.isPinned("refs/heads/feature")).toBe(true);

    await sidebarCtrl.togglePin("refs/remotes/origin/main");
    expect(commands.setPinned).toHaveBeenLastCalledWith("/repo", ["refs/heads/feature", "refs/remotes/origin/main"]);

    await sidebarCtrl.togglePin("refs/heads/feature");
    expect(sidebarCtrl.pinned).toEqual(["refs/remotes/origin/main"]);
    expect(commands.setPinned).toHaveBeenLastCalledWith("/repo", ["refs/remotes/origin/main"]);
    expect(sidebarCtrl.isPinned("refs/heads/feature")).toBe(false);
  });

  it("togglePin outside focus leaves the graph alone; inside focus it reloads in full", async () => {
    mockInTauri = true;
    await sidebarCtrl.togglePin("refs/heads/feature");
    expect(bridge.reloadGraph).not.toHaveBeenCalled();

    sidebarCtrl.focusPinned = true;
    await sidebarCtrl.togglePin("refs/heads/other");
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true, true);
  });

  it("a rejected setPinned keeps the old pins and warns with the backend's message", async () => {
    mockInTauri = true;
    sidebarCtrl.pinned = ["refs/heads/main"];
    vi.mocked(commands.setPinned).mockResolvedValueOnce(err("i18n:err_repo.pin_not_a_branch\u001fref\u001frefs/tags/v1"));
    await sidebarCtrl.togglePin("refs/tags/v1");
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/main"]);
    expect(bridge.tama.warn).toHaveBeenCalledWith("Only branches can be pinned: refs/tags/v1");
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
  });

  it("setFocus(true) persists, then reloads in full — never touching branch visibility", async () => {
    mockInTauri = true;
    sidebarCtrl.pinned = ["refs/heads/main"];
    const order: string[] = [];
    vi.mocked(commands.setFocusPinned).mockImplementationOnce(async () => (order.push("persist"), ok(null)));
    vi.mocked(bridge.reloadGraph).mockImplementationOnce(async () => void order.push("reload"));
    await sidebarCtrl.setFocus(true);
    expect(commands.setFocusPinned).toHaveBeenCalledWith("/repo", true);
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true, true);
    expect(order).toEqual(["persist", "reload"]);
    expect(sidebarCtrl.focusPinned).toBe(true);
    expect(commands.setVisibleBranches).not.toHaveBeenCalled();
  });

  it("leaving focus clears this repo's expanded folds", async () => {
    mockInTauri = true;
    sidebarCtrl.pinned = ["refs/heads/main"];
    sidebarCtrl.focusPinned = true;
    addExpanded("/repo", ["a1"]);
    await sidebarCtrl.setFocus(false);
    expect(commands.setFocusPinned).toHaveBeenCalledWith("/repo", false);
    expect(expandedFor("/repo")).toEqual([]);
    expect(sidebarCtrl.expandedCount).toBe(0);
    expect(bridge.reloadGraph).toHaveBeenCalledWith(true, true);
    expect(commands.setVisibleBranches).not.toHaveBeenCalled();
  });

  it("setFocus(true) with nothing pinned warns and changes nothing", async () => {
    mockInTauri = true;
    await sidebarCtrl.setFocus(true);
    expect(commands.setFocusPinned).not.toHaveBeenCalled();
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
    expect(sidebarCtrl.focusPinned).toBe(false);
    expect(bridge.tama.warn).toHaveBeenCalled();
  });

  it("a failed focus write leaves the graph and the flag as they were", async () => {
    mockInTauri = true;
    sidebarCtrl.pinned = ["refs/heads/main"];
    vi.mocked(commands.setFocusPinned).mockResolvedValueOnce(err("disk full"));
    await sidebarCtrl.setFocus(true);
    expect(sidebarCtrl.focusPinned).toBe(false);
    expect(bridge.reloadGraph).not.toHaveBeenCalled();
    expect(bridge.tama.warn).toHaveBeenCalled();
  });

  it("collapseFolds re-folds through the canvas and hides Collapse all at once", () => {
    sidebarCtrl.focusPinned = true;
    sidebarCtrl.expandedCount = 3;
    sidebarCtrl.collapseFolds();
    expect(bridge.collapseAllFolds).toHaveBeenCalledTimes(1);
    expect(sidebarCtrl.expandedCount).toBe(0);
  });

  it("a successful rename moves the pin to the new name and persists it before the reload", async () => {
    mockInTauri = true;
    sidebarCtrl.pinned = ["refs/heads/old-name", "refs/remotes/origin/x"];
    const order: string[] = [];
    vi.mocked(commands.setPinned).mockImplementationOnce(async () => (order.push("persist"), ok(null)));
    vi.mocked(bridge.reloadGraph).mockImplementationOnce(async () => void order.push("reload"));
    vi.mocked(commands.renameBranch).mockResolvedValueOnce({ ok: true, message: "renamed", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.openRenameMenu("old-name", 0, 0);
    sidebarCtrl.renameInput = "new-name";
    await sidebarCtrl.confirmRenameMenu();
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/new-name", "refs/remotes/origin/x"]);
    expect(commands.setPinned).toHaveBeenCalledWith("/repo", ["refs/heads/new-name", "refs/remotes/origin/x"]);
    expect(order).toEqual(["persist", "reload"]);
  });

  it("a rename of an unpinned branch writes no pins", async () => {
    mockInTauri = true;
    sidebarCtrl.pinned = ["refs/heads/main"];
    vi.mocked(commands.renameBranch).mockResolvedValueOnce({ ok: true, message: "renamed", backupRef: null, conflictingFiles: [], cancelled: false });
    sidebarCtrl.openRenameMenu("old-name", 0, 0);
    sidebarCtrl.renameInput = "new-name";
    await sidebarCtrl.confirmRenameMenu();
    expect(commands.setPinned).not.toHaveBeenCalled();
    expect(sidebarCtrl.pinned).toEqual(["refs/heads/main"]);
  });

  it("pinnedRows resolves each pin against the ref lists and reports a missing one as gone", () => {
    const locals = [{ name: "main", sha: "aaa", ahead: 0, behind: 0, upstream: null, lastCommitTime: NOW }];
    const remotes = [{ name: "origin/feat", sha: "bbb" }];
    expect(pinnedRows(["refs/heads/main", "refs/remotes/origin/feat", "refs/heads/deleted"], locals, remotes)).toEqual([
      { ref: "refs/heads/main", name: "main", section: "local", sha: "aaa", gone: false },
      { ref: "refs/remotes/origin/feat", name: "origin/feat", section: "remote", sha: "bbb", gone: false },
      { ref: "refs/heads/deleted", name: "deleted", section: "local", sha: "", gone: true },
    ]);
  });
});
