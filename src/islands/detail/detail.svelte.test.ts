// Tests for the commit detail panel controller.
//
// Same isolation strategy as the other islands' tests: legacy/bridge is
// mocked so legacy/main.ts never evaluates. Design-mode (bridge.BACKEND
// null) exercises the demo-data path; "live" tests set bridge.BACKEND to
// drive the real commitMeta()/commands.commitDetail() path.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../legacy/bridge", () => ({
  G: null,
  BACKEND: null,
  CUR_REPO: "/repo",
  AUTHORS: [{ n: "Demo Author", e: "demo@gitcat.dev" }],
  hhex: (r: number) => "0000" + r,
  msgOf: (r: number) => "demo message " + r,
  fakeAgo: (r: number) => r + "m",
  relTime: (t: number) => t + "s ago",
  absTime: (t: number) => t + "-abs",
  highlight: (src: string) => src,
  resolveLang: () => "generic",
  TAMA_IMG: { hero: "hero.png" },
  pickRepo: vi.fn(),
  tama: { warn: vi.fn() },
  goToOid: vi.fn(() => true),
  expandFold: vi.fn(),
}));

vi.mock("../blame/blame.svelte.ts", () => ({
  blameCtrl: { openFor: vi.fn(async () => {}) },
}));

vi.mock("../pluginlanguages/pluginlanguages.svelte.ts", () => ({
  pluginLanguagesCtrl: { ensureLoaded: vi.fn(async () => {}) },
}));

vi.mock("../filehistory/filehistory.svelte.ts", () => ({
  fileHistoryCtrl: { openFor: vi.fn(async () => {}) },
}));

let mockInTauri = false;
vi.mock("../../ipc/env", () => ({
  get IN_TAURI() {
    return mockInTauri;
  },
  DIFF_ONLY_WINDOW: false,
}));

vi.mock("../resolver/resolver.svelte.ts", () => ({
  resolver: {
    openDemo: vi.fn(),
    startRevert: vi.fn(async () => {}),
  },
}));

import * as bridge from "../../legacy/bridge";
import { commands } from "../../ipc/bindings";
import { resolver } from "../resolver/resolver.svelte.ts";
import { blameCtrl } from "../blame/blame.svelte.ts";
import { fileHistoryCtrl } from "../filehistory/filehistory.svelte.ts";
import { detailCtrl } from "./detail.svelte.ts";
import { contextMenuCtrl } from "../contextmenu/contextmenu.svelte.ts";

vi.mock("../../ipc/bindings", () => ({
  commands: {
    commitDetail: vi.fn(),
    commitSignature: vi.fn(async () => ({ status: "ok", data: { sha: "", status: "none", code: "N", signer: "", key: "", fingerprint: "", detail: "" } })),
    commitContainment: vi.fn(async () => ({ status: "ok", data: { onHead: true, head: "main", refs: [], totalRefs: 0, equivalent: null, scanCapped: false, patchSkipped: false } })),
    plumbingInspect: vi.fn(),
    revealPathInFileManager: vi.fn(async () => ({ status: "ok", data: null })),
  },
}));

function ok<T>(data: T): { status: "ok"; data: T } {
  return { status: "ok", data };
}
function err(error: string): { status: "error"; error: string } {
  return { status: "error", error };
}

function setDemoGraph(N = 5) {
  (bridge as any).G = { N, isMerge: new Array(N).fill(0), refs: new Array(N).fill(null), snapRows: [], snapTs: {} };
  (bridge as any).BACKEND = null;
}

// Same shape as setDemoGraph, but marks `mergeRow` as a merge commit
// (G.isMerge[mergeRow] = 1) — for the revertDisabled / merge-commit guard
// tests below.
function setDemoGraphWithMerge(mergeRow: number, N = 5) {
  const isMerge = new Array(N).fill(0);
  isMerge[mergeRow] = 1;
  (bridge as any).G = { N, isMerge, refs: new Array(N).fill(null), snapRows: [], snapTs: {} };
  (bridge as any).BACKEND = null;
}

function setBackendGraph(rows: any[]) {
  (bridge as any).G = { N: rows.length, isMerge: rows.map(() => 0), snapRows: [], snapTs: {} };
  (bridge as any).BACKEND = { rows };
}

function resetDetail() {
  detailCtrl.commit = null;
  detailCtrl.hero = null;
  detailCtrl.bodyText = "";
  detailCtrl.copied = false;
  detailCtrl.diffstat = null;
  detailCtrl.treeLoading = false;
  detailCtrl.diffLoading = false;
  detailCtrl.selectedFile = null;
  detailCtrl.diffHeader = "";
  detailCtrl.diffRows = [];
  detailCtrl.resolvingDeletedFileFor = null;
  detailCtrl.fold = null;
  (bridge as any).G = null;
  (bridge as any).BACKEND = null;
  vi.clearAllMocks();
}

beforeEach(() => {
  resetDetail();
});

describe("isolation", () => {
  it("never touches the DOM #cv canvas that legacy/main.ts would require", () => {
    expect(document.getElementById("cv")).toBeNull();
    expect(detailCtrl).toBeDefined();
  });
});

describe("showHero / showEmpty", () => {
  it("showHero sets the loaded hero when nothing is selected", () => {
    setDemoGraph();
    detailCtrl.showHero(128, 293.4);
    expect(detailCtrl.hero).toEqual({ kind: "loaded", n: 128, ms: 293.4 });
    expect(detailCtrl.commit).toBeNull();
  });

  it("showHero does NOT clear an already-selected commit — regression for the streaming graph load", () => {
    // legacy/main.ts's onGraphBatch calls showHero() on EVERY streamed batch
    // (to live-update the "N commits laid out in M ms" counter), not just
    // once at the end. A commit clicked while later batches are still
    // arriving used to have its detail panel (and any expanded diff) silently
    // closed by the very next batch, since showHero unconditionally cleared
    // `commit` regardless of whether one was actually selected.
    setDemoGraph();
    detailCtrl.select(0);
    expect(detailCtrl.commit).not.toBeNull();
    detailCtrl.expandDiff();
    expect(detailCtrl.diffExpanded).toBe(true);

    detailCtrl.showHero(129, 300.1);

    expect(detailCtrl.commit).not.toBeNull();
    expect(detailCtrl.diffExpanded).toBe(true);
    // The live count is still tracked for whenever the user DOES step away
    // (deselect()'s own "restore whichever hero showHero last set" contract).
    detailCtrl.deselect();
    expect(detailCtrl.hero).toEqual({ kind: "loaded", n: 129, ms: 300.1 });
  });

  it("showEmpty sets the empty hero and clears any selected commit", () => {
    setDemoGraph();
    detailCtrl.select(0);
    detailCtrl.showEmpty();
    expect(detailCtrl.hero).toEqual({ kind: "empty" });
    expect(detailCtrl.commit).toBeNull();
  });
});

describe("deselect", () => {
  it("after showHero + select, restores the same loaded hero (clicking empty canvas space)", () => {
    setDemoGraph();
    detailCtrl.showHero(128, 293.4);
    detailCtrl.select(0);
    expect(detailCtrl.commit).not.toBeNull();
    detailCtrl.deselect();
    expect(detailCtrl.hero).toEqual({ kind: "loaded", n: 128, ms: 293.4 });
    expect(detailCtrl.commit).toBeNull();
  });

  it("after showEmpty + select, restores the empty hero", () => {
    setDemoGraph();
    detailCtrl.showEmpty();
    detailCtrl.select(0);
    detailCtrl.deselect();
    expect(detailCtrl.hero).toEqual({ kind: "empty" });
    expect(detailCtrl.commit).toBeNull();
  });
});

describe("select (design mode / demo data)", () => {
  it("populates commit + demo diffstat/tree synchronously (no backend)", () => {
    setDemoGraph();
    detailCtrl.select(2);
    expect(detailCtrl.hero).toBeNull();
    expect(detailCtrl.commit?.row).toBe(2);
    expect(detailCtrl.commit?.subject).toBe("demo message 2");
    expect(detailCtrl.diffstat).not.toBeNull();
    expect(detailCtrl.tree.files.length + Object.keys(detailCtrl.tree.dirs).length).toBeGreaterThan(0);
    expect(commands.commitDetail).not.toHaveBeenCalled();
  });

  it("selects the first file's diff by default", async () => {
    setDemoGraph();
    detailCtrl.select(0);
    expect(detailCtrl.selectedFile).toBe("src/auth/session.ts"); // set synchronously
    expect(detailCtrl.diffLoading).toBe(true); // rows themselves are deferred a tick — see selectFile()'s own doc comment
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(detailCtrl.diffRows.length).toBeGreaterThan(0);
    expect(detailCtrl.diffLoading).toBe(false);
  });

  it("selectFile switches to an explicit path", () => {
    setDemoGraph();
    detailCtrl.select(0);
    detailCtrl.selectFile("src/auth/token.ts");
    expect(detailCtrl.selectedFile).toBe("src/auth/token.ts");
    expect(detailCtrl.diffHeader).toBe("src/auth/token.ts");
  });
});

describe("re-selecting the same commit (the reload flicker)", () => {
  // Every git operation — commit, pull, push, a bisect step, or just the file
  // watcher noticing something — runs reloadGraph(), which empties BACKEND,
  // re-streams it, and then restores the selection by sha via pendingReselect.
  // That lands in select() with the SAME commit, and select() unconditionally
  // tore the whole panel down: body -> "loading…", file tree -> [], diff -> [],
  // spinners on, then a round trip to rebuild byte-identical content.
  //
  // A commit is immutable. Nothing about aaa1111's message, file tree or diff
  // can change while aaa1111 is still aaa1111, so the teardown buys nothing
  // and costs a full-panel flash plus three pieces of the user's own state.
  const DETAIL = {
    sha: "aaa1111", shortSha: "aaa1111", subject: "Fix bug",
    body: "Full message body.", message: "Fix bug\n\nFull message body.",
    additions: 5, deletions: 2, filesChanged: 2, truncated: false,
    fileTree: [
      { path: "a.ts", oldPath: null, status: "M", additions: 5, deletions: 2, binary: false, truncated: false, lang: "ts",
        hunks: [{ header: "@@ -1,2 +1,2 @@", lines: [{ kind: "+", oldNo: null, newNo: 1, text: "hi" }] }] },
      { path: "b.ts", oldPath: null, status: "M", additions: 1, deletions: 0, binary: false, truncated: false, lang: "ts",
        hunks: [{ header: "@@ -1,1 +1,1 @@", lines: [{ kind: "+", oldNo: null, newNo: 1, text: "yo" }] }] },
    ],
  };
  const ROW = (sha: string, subject: string) => ({
    sha, subject, an: { n: "Dev", e: "d@x.dev", t: 100 }, cm: { n: "Dev", e: "d@x.dev", t: 100 }, refs: [],
  });

  async function settle() {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  }

  it("does not tear the panel down, and does not refetch", async () => {
    setBackendGraph([ROW("aaa1111", "Fix bug")]);
    vi.mocked(commands.commitDetail).mockResolvedValue(ok(DETAIL) as any);
    detailCtrl.select(0);
    await settle();
    expect(detailCtrl.tree.files.length).toBe(2);
    const callsAfterFirstLoad = vi.mocked(commands.commitDetail).mock.calls.length;

    detailCtrl.select(0); // reloadGraph -> pendingReselect, same sha

    expect(detailCtrl.bodyText, "the body flashed back to loading").toBe("Full message body.");
    expect(detailCtrl.treeLoading, "the file tree flashed a spinner").toBe(false);
    expect(detailCtrl.diffLoading, "the diff flashed a spinner").toBe(false);
    // `tree` is the getter the view actually renders from, so this is the
    // same question the screen asks.
    expect(detailCtrl.tree.files.length, "the file tree was emptied").toBe(2);
    expect(detailCtrl.diffRows.length, "the diff was emptied").toBeGreaterThan(0);
    expect(detailCtrl.diffstat?.add, "the stats were blanked").toBe(5);
    expect(
      vi.mocked(commands.commitDetail).mock.calls.length,
      "an immutable commit was fetched again",
    ).toBe(callsAfterFirstLoad);
  });

  it("keeps the file you were reading, and the state you put the panel in", async () => {
    // The flash is the visible half. The other half is that a reload threw
    // away which file was open, whether the long message was expanded, and
    // which folders were collapsed — so a commit in the background would
    // reset your place every time the watcher fired.
    setBackendGraph([ROW("aaa1111", "Fix bug")]);
    vi.mocked(commands.commitDetail).mockResolvedValue(ok(DETAIL) as any);
    detailCtrl.select(0);
    await settle();

    detailCtrl.selectFile("b.ts");
    detailCtrl.toggleBody();
    detailCtrl.collapsedDirs = new Set(["src"]);
    await settle();
    expect(detailCtrl.selectedFile).toBe("b.ts");
    expect(detailCtrl.bodyExpanded).toBe(true);

    detailCtrl.select(0);

    expect(detailCtrl.selectedFile, "jumped back to the first file").toBe("b.ts");
    expect(detailCtrl.bodyExpanded, "the expanded message collapsed").toBe(true);
    expect([...detailCtrl.collapsedDirs], "collapsed folders re-expanded").toEqual(["src"]);
  });

  it("still reloads fully when the row now holds a DIFFERENT commit", async () => {
    // reloadGraph rebuilds the rows, so row 0 after a reload is not
    // necessarily row 0 before it — matching on the row index would show one
    // commit's message over another's diff. The guard has to be the sha.
    setBackendGraph([ROW("aaa1111", "Fix bug")]);
    vi.mocked(commands.commitDetail).mockResolvedValue(ok(DETAIL) as any);
    detailCtrl.select(0);
    await settle();

    setBackendGraph([ROW("bbb2222", "Something else")]);
    vi.mocked(commands.commitDetail).mockResolvedValue(
      ok({ ...DETAIL, sha: "bbb2222", body: "Other body.", fileTree: [DETAIL.fileTree[0]] }) as any,
    );
    detailCtrl.select(0);

    expect(detailCtrl.bodyText).toBe("loading…");
    expect(detailCtrl.treeLoading).toBe(true);
    await settle();
    expect(detailCtrl.bodyText).toBe("Other body.");
    expect(detailCtrl.tree.files.length).toBe(1);
  });

  it("picks up refs that moved onto the commit while it stayed selected", async () => {
    // A commit is immutable, but what POINTS at it is not: committing on top,
    // or a branch being moved, changes the ref chips on the row. Those come
    // from commitMeta, which is cheap and has to stay live even though the
    // body and diff are left alone.
    setBackendGraph([ROW("aaa1111", "Fix bug")]);
    vi.mocked(commands.commitDetail).mockResolvedValue(ok(DETAIL) as any);
    detailCtrl.select(0);
    await settle();
    expect(detailCtrl.commit?.refs).toEqual([]);

    setBackendGraph([{ ...ROW("aaa1111", "Fix bug"), refs: [{ n: "main", t: "head" }] }]);
    detailCtrl.select(0);

    expect(detailCtrl.commit?.refs?.length, "ref chips went stale").toBe(1);
    expect(detailCtrl.bodyText, "refreshing the chips should not touch the body").toBe("Full message body.");
  });
});

describe("select (live / real repo)", () => {
  it("shows a loading state, then loads the real diff via commands.commitDetail", async () => {
    setBackendGraph([{ sha: "aaa1111", subject: "Fix bug", an: { n: "Dev", e: "d@x.dev", t: 100 }, cm: { n: "Dev", e: "d@x.dev", t: 100 }, refs: [] }]);
    let resolveDetail: (v: any) => void;
    vi.mocked(commands.commitDetail).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDetail = resolve;
      }) as any,
    );

    detailCtrl.select(0);
    expect(detailCtrl.treeLoading).toBe(true);
    expect(detailCtrl.diffLoading).toBe(true);
    expect(detailCtrl.bodyText).toBe("loading…");

    resolveDetail!(
      ok({
        sha: "aaa1111",
        shortSha: "aaa1111",
        subject: "Fix bug",
        body: "Full message body.",
        message: "Fix bug\n\nFull message body.",
        additions: 5,
        deletions: 2,
        filesChanged: 1,
        truncated: false,
        fileTree: [
          {
            path: "a.ts",
            oldPath: null,
            status: "M",
            additions: 5,
            deletions: 2,
            binary: false,
            truncated: false,
            lang: "ts",
            hunks: [{ header: "@@ -1,2 +1,2 @@", lines: [{ kind: "+", oldNo: null, newNo: 1, text: "hi" }] }],
          },
        ],
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(detailCtrl.bodyText).toBe("Full message body.");
    expect(detailCtrl.treeLoading).toBe(false);
    expect(detailCtrl.diffstat?.add).toBe(5);
    expect(detailCtrl.selectedFile).toBe("a.ts"); // set synchronously by selectFile() before its deferred work runs
    expect(detailCtrl.diffLoading).toBe(true); // rows themselves are still deferred a tick

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(detailCtrl.diffLoading).toBe(false);
  });

  it("a stale in-flight response is ignored once a newer selection supersedes it", async () => {
    setBackendGraph([
      { sha: "aaa1111", subject: "one", an: { n: "Dev", e: "d@x.dev", t: 100 }, cm: { n: "Dev", e: "d@x.dev", t: 100 }, refs: [] },
      { sha: "bbb2222", subject: "two", an: { n: "Dev", e: "d@x.dev", t: 100 }, cm: { n: "Dev", e: "d@x.dev", t: 100 }, refs: [] },
    ]);
    let resolveFirst: (v: any) => void;
    vi.mocked(commands.commitDetail).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }) as any,
    );
    vi.mocked(commands.commitDetail).mockResolvedValueOnce(
      ok({
        sha: "bbb2222",
        shortSha: "bbb2222",
        subject: "two",
        body: "second",
        message: "two",
        additions: 1,
        deletions: 1,
        filesChanged: 1,
        truncated: false,
        fileTree: [],
      }),
    );

    detailCtrl.select(0); // in-flight, never resolved yet
    detailCtrl.select(1); // supersedes it
    await Promise.resolve();
    await Promise.resolve();
    expect(detailCtrl.bodyText).toBe("second");

    // Now the stale first response arrives — must be a no-op.
    resolveFirst!(ok({ sha: "aaa1111", shortSha: "aaa1111", subject: "one", body: "first (stale)", message: "one", additions: 0, deletions: 0, filesChanged: 0, truncated: false, fileTree: [] }));
    await Promise.resolve();
    await Promise.resolve();
    expect(detailCtrl.bodyText).toBe("second");
  });

  it("shows an error note in the diff view when commit_detail fails", async () => {
    setBackendGraph([{ sha: "aaa1111", subject: "one", an: { n: "Dev", e: "d@x.dev", t: 100 }, cm: { n: "Dev", e: "d@x.dev", t: 100 }, refs: [] }]);
    vi.mocked(commands.commitDetail).mockResolvedValueOnce(err("repo not found"));

    detailCtrl.select(0);
    await Promise.resolve();
    await Promise.resolve();

    expect(detailCtrl.diffRows).toEqual([{ kind: "note", text: expect.stringContaining("repo not found") }]);
    expect(detailCtrl.treeLoading).toBe(false);
    expect(detailCtrl.diffLoading).toBe(false);
  });
});

describe("selectBySha (DIFF_ONLY_WINDOW boot path)", () => {
  it("loads a commit directly off (repo, sha) with no graph row at all", async () => {
    // No setBackendGraph/setDemoGraph here on purpose — a diff-only window
    // never streams the graph (see windows.rs's own module doc), so this
    // must work with BACKEND/G both still null.
    vi.mocked(commands.commitDetail).mockResolvedValueOnce(
      ok({
        sha: "aaa1111deadbeef",
        shortSha: "aaa1111",
        subject: "Fix bug",
        body: "Full message body.",
        message: "Fix bug\n\nFull message body.",
        additions: 5,
        deletions: 2,
        filesChanged: 1,
        truncated: false,
        fileTree: [
          { path: "a.ts", oldPath: null, status: "M", additions: 5, deletions: 2, binary: false, truncated: false, lang: "ts",
            hunks: [{ header: "@@ -1,2 +1,2 @@", lines: [{ kind: "+", oldNo: null, newNo: 1, text: "hi" }] }] },
        ],
      }),
    );

    const p = detailCtrl.selectBySha("/repo", "aaa1111");
    // Synchronous, before the first await — same contract select()/expandDiff()
    // rely on (main.ts calls expandDiff() right after, with no await between).
    expect(detailCtrl.commit?.sha).toBe("aaa1111");
    expect(detailCtrl.treeLoading).toBe(true);
    expect(detailCtrl.diffLoading).toBe(true);
    expect(commands.commitDetail).toHaveBeenCalledWith("/repo", "aaa1111");

    await p;
    await new Promise((resolve) => setTimeout(resolve, 0)); // selectFile's own deferred tick

    expect(detailCtrl.commit?.subject).toBe("Fix bug");
    expect(detailCtrl.commit?.sha).toBe("aaa1111"); // shortSha, not the full oid
    expect(detailCtrl.bodyText).toBe("Full message body.");
    expect(detailCtrl.diffstat).toEqual({ add: 5, del: 2, files: 1, truncated: false });
    expect(detailCtrl.treeLoading).toBe(false);
    expect(detailCtrl.diffLoading).toBe(false);
    expect(detailCtrl.tree.files.length).toBe(1);
  });

  it("shows an error note when commit_detail fails, same as the row-based path", async () => {
    vi.mocked(commands.commitDetail).mockResolvedValueOnce(err("not found"));

    await detailCtrl.selectBySha("/repo", "deadbee");

    expect(detailCtrl.diffRows).toEqual([{ kind: "note", text: expect.stringContaining("not found") }]);
    expect(detailCtrl.treeLoading).toBe(false);
    expect(detailCtrl.diffLoading).toBe(false);
  });
});

describe("copySha", () => {
  it("flips copied on then off after a delay", () => {
    vi.useFakeTimers();
    Object.assign(navigator, { clipboard: { writeText: vi.fn() } });
    setDemoGraph();
    detailCtrl.select(0);
    detailCtrl.copySha();
    expect(detailCtrl.copied).toBe(true);
    vi.advanceTimersByTime(900);
    expect(detailCtrl.copied).toBe(false);
    vi.useRealTimers();
  });

  it("copies the FULL oid, not the short display sha (#43)", () => {
    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });
    const full = "a8080adf0123456789abcdef0123456789abcdef"; // 40-char oid
    setBackendGraph([{ sha: "a8080ad", subject: "Extract swimlane module", an: { n: "Mao", e: "m@nyan.cat", t: 100 }, cm: { n: "Mao", e: "m@nyan.cat", t: 100 }, refs: [] }]);
    (bridge as any).BACKEND.oids = [full]; // parallel to rows; carries the full hash
    vi.mocked(commands.commitDetail).mockResolvedValueOnce(
      ok({ sha: full, shortSha: "a8080ad", subject: "Extract swimlane module", body: "", message: "Extract swimlane module", additions: 0, deletions: 0, filesChanged: 0, truncated: false, fileTree: [] }) as any,
    );
    detailCtrl.select(0);
    detailCtrl.copySha();
    expect(writeText).toHaveBeenCalledWith(full);
  });
});

describe("coverage", () => {
  it("is null when no snapshot covers the selected row", () => {
    setDemoGraph();
    detailCtrl.select(0);
    expect(detailCtrl.coverage).toBeNull();
  });

  it("reports the nearest snapshot at or before the selected row", () => {
    (bridge as any).G = { N: 10, isMerge: new Array(10).fill(0), refs: new Array(10).fill(null), snapRows: [2, 6], snapTs: { 2: "5m", 6: "1m" } };
    detailCtrl.select(7);
    expect(detailCtrl.coverage).toEqual({ ago: "1m" });
  });
});

// The "Revert commit" button — the app's entry point for git revert (see
// Detail.svelte / detail.svelte.ts's revertCommit() doc comment for why: no
// per-commit-row context menu exists anywhere, and revert always applies onto
// HEAD given only the source commit, so the drag gestures cherry-pick/merge
// use don't fit). Detail.svelte only ever renders this button inside its
// `{:else if detailCtrl.commit}` branch (the hero card and the working tree's
// own panel — DetailPanel.svelte swapping in Workdir.svelte — are mutually
// exclusive with it), and, since the panel became tabbed, additionally only while
// detailPanelCtrl.commitTab === "commit" (the OTHER tab, "changes", shows the
// diffstat/tree/diff instead). So "not shown for the hero/empty state, the
// working tree, or the changes tab" is structurally guaranteed by that
// markup (there's no separate .svelte-component render harness in this repo
// — every other island's test suite is controller-only, same as this file);
// what IS unit-testable here is the controller-level guard this button's
// handler relies on: revertCommit() is a no-op without a selected commit
// (covers hero/empty), and calls the right backend entry point with the
// right repo+sha when one is selected.
describe("revertCommit", () => {
  it("is a no-op when there is no selected commit (hero/empty state)", async () => {
    setDemoGraph();
    detailCtrl.showEmpty();
    expect(detailCtrl.commit).toBeNull();

    await detailCtrl.revertCommit();

    expect(resolver.startRevert).not.toHaveBeenCalled();
    expect(resolver.openDemo).not.toHaveBeenCalled();
  });

  it("design mode (not IN_TAURI) opens the resolver's revert demo, not startRevert", async () => {
    mockInTauri = false;
    setDemoGraph();
    detailCtrl.select(0);

    await detailCtrl.revertCommit();

    expect(resolver.openDemo).toHaveBeenCalledWith(detailCtrl.commit!.sha, "revert");
    expect(resolver.startRevert).not.toHaveBeenCalled();
  });

  it("real mode calls resolver.startRevert with the repo and the selected commit's sha", async () => {
    mockInTauri = true;
    setBackendGraph([{ sha: "aaa1111", subject: "one", an: { n: "Dev", e: "d@x.dev", t: 100 }, cm: { n: "Dev", e: "d@x.dev", t: 100 }, refs: [] }]);
    vi.mocked(commands.commitDetail).mockResolvedValueOnce(
      ok({
        sha: "aaa1111",
        shortSha: "aaa1111",
        subject: "one",
        body: "",
        message: "one",
        additions: 0,
        deletions: 0,
        filesChanged: 0,
        truncated: false,
        fileTree: [],
      }),
    );
    detailCtrl.select(0);
    await Promise.resolve();
    await Promise.resolve();

    await detailCtrl.revertCommit();

    expect(resolver.startRevert).toHaveBeenCalledWith("/repo", "aaa1111");
    expect(resolver.openDemo).not.toHaveBeenCalled();
  });

  it("is a no-op for a merge commit even if somehow invoked (belt-and-braces alongside the disabled button)", async () => {
    mockInTauri = true;
    setDemoGraphWithMerge(2);
    detailCtrl.select(2);
    expect(detailCtrl.commit?.merge).toBe(true);

    await detailCtrl.revertCommit();

    expect(resolver.startRevert).not.toHaveBeenCalled();
    expect(resolver.openDemo).not.toHaveBeenCalled();
  });
});

// The "Revert commit" button's disabled state (Detail.svelte:
// `disabled={detailCtrl.revertDisabled}`). Like `revertCommit()` above, there
// is no .svelte-component render harness in this repo, so what's tested here
// is the controller-level getter the template's `disabled` attribute reads —
// same rationale as the `revertCommit` suite's doc comment. Covers: disabled
// for a merge commit (git revert, like cherry-pick, needs `-m`/`--mainline`
// for a merge commit and revert_start deliberately doesn't support it — see
// legacy/main.ts's `legalPick`'s equivalent `G.isMerge[src]` guard for
// cherry-pick's drag gesture), enabled for a normal commit, and disabled
// while `resolver.busy` (the pre-existing re-entrancy guard, now folded into
// the same getter).
describe("revertDisabled (merge-commit guard)", () => {
  it("is disabled when the selected commit is a merge", () => {
    setDemoGraphWithMerge(2);
    detailCtrl.select(2);
    expect(detailCtrl.commit?.merge).toBe(true);
    expect(detailCtrl.revertDisabled).toBe(true);
  });

  it("is enabled for a normal (non-merge) commit", () => {
    setDemoGraph();
    detailCtrl.select(0);
    expect(detailCtrl.commit?.merge).toBe(false);
    expect(detailCtrl.revertDisabled).toBe(false);
  });

  it("is disabled while resolver.busy, regardless of merge state", () => {
    setDemoGraph();
    detailCtrl.select(0);
    expect(detailCtrl.commit?.merge).toBe(false);
    (resolver as any).busy = true;
    try {
      expect(detailCtrl.revertDisabled).toBe(true);
    } finally {
      (resolver as any).busy = false;
    }
  });
});

function plumbingCommit(sha: string) {
  return ok({
    kind: "commit" as const,
    sha,
    shortSha: sha.slice(0, 7),
    author: { name: "Dev", email: "d@x.dev", time: 0 },
    committer: { name: "Dev", email: "d@x.dev", time: 0 },
    parents: [],
    tree: "t",
    message: "m",
  });
}

// A deleted-file row has nothing at f.p in the selected commit's own tree, so
// blameFile()/historyFile() must resolve the first-parent sha via a real
// plumbingInspect() await before opening Blame/History — the loading-
// indicator bug fix added resolvingDeletedFileFor so the row's buttons swap
// to a spinner for exactly that await, rather than sitting inert with no
// feedback. Non-deleted rows and design-mode never await anything, so they
// must never touch the flag at all.
describe("blameFile / historyFile (deleted-file parent resolution)", () => {
  it("blameFile: sets resolvingDeletedFileFor for the duration of the parent lookup, then opens blame at the resolved sha", async () => {
    mockInTauri = true;
    setDemoGraph();
    detailCtrl.select(0);
    const sha = detailCtrl.commit!.sha;

    let resolveInspect: (v: any) => void;
    vi.mocked(commands.plumbingInspect).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveInspect = resolve;
      }) as any,
    );

    const pending = detailCtrl.blameFile({ p: "gone.ts", st: "D", oldPath: null });
    expect(detailCtrl.resolvingDeletedFileFor).toBe("gone.ts");
    expect(blameCtrl.openFor).not.toHaveBeenCalled();

    resolveInspect!(plumbingCommit(sha + "-parent"));
    await pending;

    expect(detailCtrl.resolvingDeletedFileFor).toBeNull();
    expect(commands.plumbingInspect).toHaveBeenCalledWith("/repo", sha + "^");
    expect(blameCtrl.openFor).toHaveBeenCalledWith("/repo", sha + "-parent", "gone.ts", null);
  });

  it("blameFile: clears resolvingDeletedFileFor and warns instead of opening blame when the parent can't be resolved", async () => {
    mockInTauri = true;
    setDemoGraph();
    detailCtrl.select(0);
    vi.mocked(commands.plumbingInspect).mockResolvedValueOnce(err("bad revision"));

    await detailCtrl.blameFile({ p: "gone.ts", st: "D", oldPath: null });

    expect(detailCtrl.resolvingDeletedFileFor).toBeNull();
    expect(blameCtrl.openFor).not.toHaveBeenCalled();
    expect(bridge.tama.warn).toHaveBeenCalled();
  });

  it("blameFile: design mode (not IN_TAURI) skips the parent lookup for a deleted file, never touching resolvingDeletedFileFor", async () => {
    mockInTauri = false;
    setDemoGraph();
    detailCtrl.select(0);
    const sha = detailCtrl.commit!.sha;

    await detailCtrl.blameFile({ p: "gone.ts", st: "D", oldPath: null });

    expect(detailCtrl.resolvingDeletedFileFor).toBeNull();
    expect(commands.plumbingInspect).not.toHaveBeenCalled();
    expect(blameCtrl.openFor).toHaveBeenCalledWith("/repo", sha, "gone.ts", null);
  });

  it("blameFile: a non-deleted file opens blame immediately, never touching resolvingDeletedFileFor", async () => {
    mockInTauri = true;
    setDemoGraph();
    detailCtrl.select(0);
    const sha = detailCtrl.commit!.sha;

    await detailCtrl.blameFile({ p: "kept.ts", st: "M", oldPath: null });

    expect(detailCtrl.resolvingDeletedFileFor).toBeNull();
    expect(commands.plumbingInspect).not.toHaveBeenCalled();
    expect(blameCtrl.openFor).toHaveBeenCalledWith("/repo", sha, "kept.ts", null);
  });

  it("historyFile: sets resolvingDeletedFileFor for the duration of the parent lookup, then opens history at the resolved sha", async () => {
    mockInTauri = true;
    setDemoGraph();
    detailCtrl.select(0);
    const sha = detailCtrl.commit!.sha;

    let resolveInspect: (v: any) => void;
    vi.mocked(commands.plumbingInspect).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveInspect = resolve;
      }) as any,
    );

    const pending = detailCtrl.historyFile({ p: "gone.ts", st: "D", oldPath: null });
    expect(detailCtrl.resolvingDeletedFileFor).toBe("gone.ts");
    expect(fileHistoryCtrl.openFor).not.toHaveBeenCalled();

    resolveInspect!(plumbingCommit(sha + "-parent"));
    await pending;

    expect(detailCtrl.resolvingDeletedFileFor).toBeNull();
    expect(fileHistoryCtrl.openFor).toHaveBeenCalledWith("/repo", sha + "-parent", "gone.ts", null);
  });

  it("historyFile: clears resolvingDeletedFileFor and warns instead of opening history when the parent can't be resolved", async () => {
    mockInTauri = true;
    setDemoGraph();
    detailCtrl.select(0);
    vi.mocked(commands.plumbingInspect).mockResolvedValueOnce(err("bad revision"));

    await detailCtrl.historyFile({ p: "gone.ts", st: "D", oldPath: null });

    expect(detailCtrl.resolvingDeletedFileFor).toBeNull();
    expect(fileHistoryCtrl.openFor).not.toHaveBeenCalled();
    expect(bridge.tama.warn).toHaveBeenCalled();
  });
});

describe("folder collapse state (Changes tree: Collapse all / Expand all)", () => {
  it("each dir node carries its full path, and treeHasDirs reflects nesting", () => {
    setDemoGraph();
    detailCtrl.select(0); // demo tree includes src/auth/session.ts
    expect(detailCtrl.treeHasDirs).toBe(true);
    expect(detailCtrl.tree.path).toBe("");
    expect(detailCtrl.tree.dirs.src.path).toBe("src");
    expect(detailCtrl.tree.dirs.src.dirs.auth.path).toBe("src/auth");
  });

  it("folders default expanded; collapseAllDirs collapses every folder, expandAllDirs clears", () => {
    setDemoGraph();
    detailCtrl.select(0);
    expect(detailCtrl.isDirCollapsed("src")).toBe(false);
    detailCtrl.collapseAllDirs();
    expect(detailCtrl.isDirCollapsed("src")).toBe(true);
    expect(detailCtrl.isDirCollapsed("src/auth")).toBe(true);
    detailCtrl.expandAllDirs();
    expect(detailCtrl.isDirCollapsed("src")).toBe(false);
    expect(detailCtrl.isDirCollapsed("src/auth")).toBe(false);
  });

  it("setDirOpen toggles one folder", () => {
    setDemoGraph();
    detailCtrl.select(0);
    detailCtrl.setDirOpen("src", false);
    expect(detailCtrl.isDirCollapsed("src")).toBe(true);
    detailCtrl.setDirOpen("src", true);
    expect(detailCtrl.isDirCollapsed("src")).toBe(false);
  });

  it("selecting another commit resets the folds (each commit opens fully expanded)", () => {
    setDemoGraph();
    detailCtrl.select(0);
    detailCtrl.collapseAllDirs();
    expect(detailCtrl.isDirCollapsed("src")).toBe(true);
    detailCtrl.select(1); // different commit
    expect(detailCtrl.isDirCollapsed("src")).toBe(false);
  });
});

describe("long commit-message body toggle", () => {
  it("bodyLong is false for a short message, true past the line/char threshold", () => {
    detailCtrl.bodyText = "short and sweet";
    expect(detailCtrl.bodyLong).toBe(false);
    detailCtrl.bodyText = "x".repeat(400); // >360 chars
    expect(detailCtrl.bodyLong).toBe(true);
    detailCtrl.bodyText = Array(8).fill("line").join("\n"); // 7 newlines (>=6)
    expect(detailCtrl.bodyLong).toBe(true);
  });

  it("bodyLong ignores the loading placeholder", () => {
    detailCtrl.bodyText = "loading…";
    expect(detailCtrl.bodyLong).toBe(false);
  });

  it("toggleBody flips bodyExpanded", () => {
    detailCtrl.bodyExpanded = false;
    detailCtrl.toggleBody();
    expect(detailCtrl.bodyExpanded).toBe(true);
    detailCtrl.toggleBody();
    expect(detailCtrl.bodyExpanded).toBe(false);
  });

  it("selecting another commit collapses the body again", () => {
    setDemoGraph();
    detailCtrl.select(0);
    detailCtrl.toggleBody();
    expect(detailCtrl.bodyExpanded).toBe(true);
    detailCtrl.select(1);
    expect(detailCtrl.bodyExpanded).toBe(false);
  });
});

describe("file row context menu", () => {
  const modified = { p: "src/main.rs", st: "M", oldPath: null, name: "main.rs", add: 1, del: 0, i: 0 };
  const deleted = { p: "old/gone.rs", st: "D", oldPath: null, name: "gone.rs", add: 0, del: 9, i: 1 };

  // Addressed by id, not label: the labels are translated, and one of them
  // is platform-dependent (see legacy/platform.ts), so asserting on text
  // would make this test depend on the locale and the user agent.
  function ids() {
    return (contextMenuCtrl.menu?.items ?? []).map((i) => i.id);
  }
  function item(id: string) {
    const found = (contextMenuCtrl.menu?.items ?? []).find((i) => i.id === id);
    if (!found) throw new Error(`no menu item ${id}; got ${ids().join(", ")}`);
    return found;
  }

  beforeEach(() => {
    contextMenuCtrl.close();
    setDemoGraph();
    detailCtrl.select(0);
  });

  // The three actions the row already had as icon buttons come first, then a
  // divider, then the three this menu adds. Right-clicking should show
  // everything that can be done to the file, not a second, smaller set.
  it("offers the row's existing actions and the new ones, in that order", () => {
    detailCtrl.openFileMenu(modified, 10, 20);
    expect(ids()).toEqual(["blame", "history", "external-diff", "reveal", "copy-path", "copy-full-path"]);
    expect(contextMenuCtrl.menu?.x).toBe(10);
    expect(contextMenuCtrl.menu?.y).toBe(20);
    expect(item("reveal").separatorBefore).toBe(true);
  });

  it("copy path puts git's own repo-relative spelling on the clipboard", () => {
    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });
    detailCtrl.openFileMenu(modified, 0, 0);
    contextMenuCtrl.run(item("copy-path"));
    expect(writeText).toHaveBeenCalledWith("src/main.rs");
  });

  it("copy full path joins it onto the repo", () => {
    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });
    detailCtrl.openFileMenu(modified, 0, 0);
    contextMenuCtrl.run(item("copy-full-path"));
    expect(writeText).toHaveBeenCalledWith("/repo/src/main.rs");
  });

  it("reveal asks the backend for the repo plus the relative path", () => {
    detailCtrl.openFileMenu(modified, 0, 0);
    contextMenuCtrl.run(item("reveal"));
    expect(commands.revealPathInFileManager).toHaveBeenCalledWith("/repo", "src/main.rs");
  });

  // A commit's file list includes what that commit DELETED. There is nothing
  // on disk to show, so the item is disabled rather than left to fail — but
  // it stays visible so the menu keeps the same shape from row to row.
  it("disables reveal for a file the commit deleted, without hiding it", () => {
    vi.mocked(commands.revealPathInFileManager).mockClear();
    detailCtrl.openFileMenu(deleted, 0, 0);
    expect(ids()).toContain("reveal");
    expect(item("reveal").disabled).toBe(true);
    contextMenuCtrl.run(item("reveal"));
    expect(commands.revealPathInFileManager).not.toHaveBeenCalled();
  });

  // Copying a path is still meaningful for a deleted file — you often want
  // it precisely to go looking for what happened to it.
  it("still offers both copies for a deleted file", () => {
    detailCtrl.openFileMenu(deleted, 0, 0);
    expect(item("copy-path").disabled).toBeFalsy();
    expect(item("copy-full-path").disabled).toBeFalsy();
  });
});

describe("signature badge", () => {
  const LIVE_ROW = (sha: string) => ({ sha, subject: "s", an: { n: "Dev", e: "d@x.dev", t: 100 }, cm: { n: "Dev", e: "d@x.dev", t: 100 }, refs: [] });
  const SIG = (status: string, extra: Record<string, string> = {}) =>
    ok({ sha: "full", status, code: "?", signer: "", key: "", fingerprint: "", detail: "", ...extra }) as any;

  beforeEach(() => {
    detailCtrl.sig = null;
    vi.mocked(commands.commitDetail).mockReturnValue(new Promise(() => {}) as any); // diff never lands — the badge must not need it
  });

  it("is 'checking' until git answers, then shows the real verdict with signer + key in the tooltip", async () => {
    setBackendGraph([LIVE_ROW("aaa1111")]);
    let resolveSig: (v: any) => void;
    vi.mocked(commands.commitSignature).mockReturnValueOnce(new Promise((r) => (resolveSig = r)) as any);
    detailCtrl.select(0);
    expect(detailCtrl.gpgBadge[0]).toBe("checking");
    await vi.waitFor(() => expect(commands.commitSignature).toHaveBeenCalledWith("/repo", "aaa1111"));

    resolveSig!(SIG("good", { signer: "Jane <j@x.dev>", fingerprint: "SHA256:abc" }));
    await vi.waitFor(() => expect(detailCtrl.gpgBadge[0]).toBe("good"));
    expect(detailCtrl.gpgBadge[2]).toContain("Jane <j@x.dev>");
    expect(detailCtrl.gpgBadge[2]).toContain("SHA256:abc");
  });

  it("'unverified' (git couldn't check) is its own badge, not bad, and carries git's reason", async () => {
    setBackendGraph([LIVE_ROW("aaa1111")]);
    vi.mocked(commands.commitSignature).mockResolvedValueOnce(SIG("unverified", { detail: "error: allowedSignersFile needs to be configured" }));
    detailCtrl.select(0);
    await vi.waitFor(() => expect(detailCtrl.gpgBadge[0]).toBe("unverified"));
    expect(detailCtrl.gpgBadge[2]).toContain("allowedSignersFile");
  });

  it("a failed check (timeout / no git) shows as unverified, never as unsigned or bad", async () => {
    setBackendGraph([LIVE_ROW("aaa1111")]);
    vi.mocked(commands.commitSignature).mockResolvedValueOnce(err("i18n:err_history.signature_timed_out\u001fsecs\u001f8") as any);
    detailCtrl.select(0);
    await vi.waitFor(() => expect(detailCtrl.gpgBadge[0]).toBe("unverified"));
    expect(detailCtrl.gpgBadge[2]).toContain("8");
  });

  it("a slow answer for a previously selected commit never lands on the current one", async () => {
    setBackendGraph([LIVE_ROW("aaa1111"), LIVE_ROW("bbb2222")]);
    let resolveFirst: (v: any) => void;
    vi.mocked(commands.commitSignature)
      .mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as any)
      .mockResolvedValueOnce(SIG("none"));
    detailCtrl.select(0);
    await vi.waitFor(() => expect(commands.commitSignature).toHaveBeenCalledTimes(1)); // first request in flight
    detailCtrl.select(1);
    await vi.waitFor(() => expect(detailCtrl.gpgBadge[0]).toBe("none"));
    resolveFirst!(SIG("bad"));
    await new Promise((r) => setTimeout(r, 0));
    expect(detailCtrl.gpgBadge[0]).toBe("none");
  });

  it("debounces: skimming through commits verifies only the one the selection settles on", async () => {
    setBackendGraph([LIVE_ROW("aaa1111"), LIVE_ROW("bbb2222"), LIVE_ROW("ccc3333")]);
    vi.mocked(commands.commitSignature).mockClear();
    vi.mocked(commands.commitSignature).mockResolvedValueOnce(SIG("good"));
    detailCtrl.select(0);
    detailCtrl.select(1);
    detailCtrl.select(2);
    await vi.waitFor(() => expect(detailCtrl.gpgBadge[0]).toBe("good"));
    expect(commands.commitSignature).toHaveBeenCalledTimes(1);
    expect(commands.commitSignature).toHaveBeenCalledWith("/repo", "ccc3333");
  });

  it("design mode never calls git and labels its verdict as demo data", () => {
    setDemoGraph();
    detailCtrl.select(1);
    expect(commands.commitSignature).not.toHaveBeenCalled();
    expect(["good", "bad", "none"]).toContain(detailCtrl.gpgBadge[0]);
    expect(detailCtrl.gpgBadge[2]).toMatch(/demo/i);
  });
});

describe("containment", () => {
  const LIVE_ROW = (sha: string) => ({ sha, subject: "s", an: { n: "Dev", e: "d@x.dev", t: 100 }, cm: { n: "Dev", e: "d@x.dev", t: 100 }, refs: [] });
  const ANSWER = (extra: Record<string, unknown> = {}) =>
    ok({ onHead: false, head: "main", refs: [{ name: "feature", kind: "local" }], totalRefs: 1, equivalent: null, scanCapped: false, patchSkipped: false, ...extra }) as any;

  beforeEach(() => {
    detailCtrl.contain = null;
    vi.mocked(commands.commitDetail).mockReturnValue(new Promise(() => {}) as any); // the section must not need the diff
  });

  it("is pending until git answers, then shows the answer for the selected commit", async () => {
    setBackendGraph([LIVE_ROW("aaa1111")]);
    let resolve: (v: any) => void;
    vi.mocked(commands.commitContainment).mockReturnValueOnce(new Promise((r) => (resolve = r)) as any);
    detailCtrl.select(0);
    expect(detailCtrl.containment).toBeNull();
    await vi.waitFor(() => expect(commands.commitContainment).toHaveBeenCalledWith("/repo", "aaa1111"));
    resolve!(ANSWER());
    await vi.waitFor(() => expect(detailCtrl.containment?.data?.onHead).toBe(false));
    expect(detailCtrl.containment?.data?.refs).toEqual([{ name: "feature", kind: "local" }]);
  });

  it("a slow answer for a previously selected commit never lands on the current one", async () => {
    setBackendGraph([LIVE_ROW("aaa1111"), LIVE_ROW("bbb2222")]);
    let resolveFirst: (v: any) => void;
    vi.mocked(commands.commitContainment)
      .mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as any)
      .mockResolvedValueOnce(ANSWER({ onHead: true }));
    detailCtrl.select(0);
    await vi.waitFor(() => expect(commands.commitContainment).toHaveBeenCalledTimes(1));
    detailCtrl.select(1);
    await vi.waitFor(() => expect(detailCtrl.containment?.data?.onHead).toBe(true));
    resolveFirst!(ANSWER({ onHead: false }));
    await new Promise((r) => setTimeout(r, 0));
    expect(detailCtrl.containment?.data?.onHead).toBe(true);
  });

  it("an error is shown, not mistaken for an answer", async () => {
    setBackendGraph([LIVE_ROW("aaa1111")]);
    vi.mocked(commands.commitContainment).mockResolvedValueOnce(err("boom") as any);
    detailCtrl.select(0);
    await vi.waitFor(() => expect(detailCtrl.containment?.error).toBe("boom"));
    expect(detailCtrl.containment?.data).toBeNull();
  });

  it("jumps to the copy on HEAD, and says so when it isn't loaded", async () => {
    setBackendGraph([LIVE_ROW("aaa1111")]);
    const sha = "c".repeat(40);
    vi.mocked(commands.commitContainment).mockResolvedValueOnce(ANSWER({ equivalent: { sha, subject: "x", how: "patch" } }));
    detailCtrl.select(0);
    await vi.waitFor(() => expect(detailCtrl.containment?.data?.equivalent?.sha).toBe(sha));

    detailCtrl.goToEquivalent();
    expect(bridge.goToOid).toHaveBeenCalledWith(sha);
    expect(bridge.tama.warn).not.toHaveBeenCalled();

    vi.mocked(bridge.goToOid).mockReturnValueOnce(false);
    detailCtrl.goToEquivalent();
    expect(bridge.tama.warn).toHaveBeenCalledWith(expect.stringContaining("ccccccc"));
  });
});

// Focus mode folds a linear run of commits into ONE graph row (sha === "",
// row oid === members[0]). It is not a commit: the panel shows a summary of
// the run and never asks git about it.
describe("fold rows", () => {
  const FOLD = {
    count: 3,
    members: ["c".repeat(40), "d".repeat(40), "e".repeat(40)],
    oldest: 1_700_000_000,
    newest: 1_700_500_000,
  };
  const who = { n: "Dev", e: "dev@x.com", t: 0 };
  function setFoldGraph() {
    setBackendGraph([
      { sha: "aaa1111", subject: "tip", an: who, cm: who, refs: [], fold: null },
      { sha: "", subject: "", an: who, cm: who, refs: [], fold: FOLD },
    ]);
    (bridge as any).BACKEND.foldIndex = { rowOfMember: (oid: string) => (FOLD.members.includes(oid) ? 1 : undefined) };
  }

  it("showFold sets fold and clears commit", () => {
    setDemoGraph();
    detailCtrl.select(1);
    expect(detailCtrl.commit).not.toBeNull();

    detailCtrl.showFold(FOLD);

    expect(detailCtrl.fold).toEqual(FOLD);
    expect(detailCtrl.commit).toBeNull();
    expect(detailCtrl.hero).toBeNull();
  });

  it("selecting a fold row (keyboard move onto it) shows the fold without loading commit detail", () => {
    mockInTauri = true;
    setFoldGraph();

    detailCtrl.select(1);

    expect(detailCtrl.fold).toEqual(FOLD);
    expect(detailCtrl.commit).toBeNull();
    expect(commands.commitDetail).not.toHaveBeenCalled();
    expect(commands.commitSignature).not.toHaveBeenCalled();
    expect(commands.commitContainment).not.toHaveBeenCalled();
    mockInTauri = false;
  });

  it("selecting a commit after a fold clears the fold", () => {
    setFoldGraph();
    vi.mocked(commands.commitDetail).mockResolvedValue(ok({ fileTree: [], body: "", additions: 0, deletions: 0, filesChanged: 0, truncated: false } as any));
    detailCtrl.select(1);

    detailCtrl.select(0);

    expect(detailCtrl.fold).toBeNull();
    expect(detailCtrl.commit?.sha).toBe("aaa1111");
  });

  it("a streamed batch's showHero does not replace a fold summary", () => {
    detailCtrl.showFold(FOLD);
    detailCtrl.showHero(10, 5);
    expect(detailCtrl.fold).toEqual(FOLD);
    expect(detailCtrl.hero).toBeNull();
  });

  it("deselect and showEmpty clear the fold", () => {
    detailCtrl.showFold(FOLD);
    detailCtrl.deselect();
    expect(detailCtrl.fold).toBeNull();
    detailCtrl.showFold(FOLD);
    detailCtrl.showEmpty();
    expect(detailCtrl.fold).toBeNull();
  });

  it("Expand expands the fold's own row", () => {
    setFoldGraph();
    detailCtrl.showFold(FOLD);
    detailCtrl.expandShownFold();
    expect(bridge.expandFold).toHaveBeenCalledWith(1);
  });
});
