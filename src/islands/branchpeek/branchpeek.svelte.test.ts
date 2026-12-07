// Regression coverage for the branch-peek controller's async races. The read
// backend has its own Rust tests (src-tauri/tests/branch_peek.rs) and the UI
// flow is covered by e2e/branch-peek.spec.ts; this file only pins the
// generation guard Bugbot flagged: a slow "Open externally" must not write an
// old file's temp path (or clear a newer request's busy flag) after the user
// has selected another file.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../legacy/bridge", () => ({
  armDanger: vi.fn(),
  CUR_REPO: "/current",
  tama: { set: vi.fn(), say: vi.fn(), warn: vi.fn(), event: vi.fn() },
}));

vi.mock("../../ipc/env", () => ({ IN_TAURI: true }));

vi.mock("../../ipc/bindings", () => ({
  commands: {
    openBranchFileExternally: vi.fn(),
    readBranchFile: vi.fn(),
    openBranchAsProject: vi.fn(),
    listPeekWorktrees: vi.fn(),
    removePeekWorktrees: vi.fn(),
  },
}));

import { commands } from "../../ipc/bindings";
import * as bridge from "../../legacy/bridge";
import { branchPeekCtrl, cleanupPeekWorktrees } from "./branchpeek.svelte.ts";

function resetCtrl() {
  branchPeekCtrl.open = true;
  branchPeekCtrl.repo = "/repo";
  branchPeekCtrl.source = "feature";
  branchPeekCtrl.files = [{ path: "a.txt" }, { path: "b.txt" }];
  branchPeekCtrl.selected = "a.txt";
  branchPeekCtrl.preview = { kind: "none" };
  branchPeekCtrl.tempPath = "";
  branchPeekCtrl.externalBusy = false;
  vi.clearAllMocks();
}

beforeEach(() => {
  resetCtrl();
  vi.mocked(commands.readBranchFile).mockResolvedValue({
    status: "ok",
    data: { text: "b\n", size: 2, truncated: false, binary: false },
  });
});

describe("openExternal generation guard", () => {
  it("does not apply a temp path after the selection moved on", async () => {
    let finishOld!: (value: unknown) => void;
    vi.mocked(commands.openBranchFileExternally).mockReturnValueOnce(
      new Promise((resolve) => {
        finishOld = resolve;
      }) as never,
    );

    const pending = branchPeekCtrl.openExternal();
    // The user clicks another file while the OS opener is still resolving.
    branchPeekCtrl.select("b.txt");

    finishOld({ status: "ok", data: { path: "/tmp/peek/a.txt", size: 2 } });
    await pending;

    expect(branchPeekCtrl.tempPath).toBe("");
    expect(branchPeekCtrl.externalBusy).toBe(false);
    expect(bridge.tama.warn).not.toHaveBeenCalled();
  });

  it("shows the temp path when the request still belongs to the selected file", async () => {
    vi.mocked(commands.openBranchFileExternally).mockResolvedValue({
      status: "ok",
      data: { path: "/tmp/peek/a.txt", size: 2 },
    });

    await branchPeekCtrl.openExternal();

    expect(branchPeekCtrl.tempPath).toBe("/tmp/peek/a.txt");
    expect(branchPeekCtrl.externalBusy).toBe(false);
    expect(bridge.tama.say).toHaveBeenCalled();
  });
});

describe("openAsProject", () => {
  it("calls the backend once and ignores a second click while busy", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(commands.openBranchAsProject).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }) as never,
    );
    const first = branchPeekCtrl.openAsProject();
    expect(branchPeekCtrl.projectBusy).toBe(true);
    void branchPeekCtrl.openAsProject();
    finish({ status: "ok", data: { path: "/tmp/wt", stale: false, openedWith: "editor" } });
    await first;
    expect(commands.openBranchAsProject).toHaveBeenCalledTimes(1);
    expect(commands.openBranchAsProject).toHaveBeenCalledWith("/repo", "feature");
    expect(branchPeekCtrl.projectBusy).toBe(false);
  });

  it("defaults to the source but accepts an explicit branch", async () => {
    vi.mocked(commands.openBranchAsProject).mockResolvedValue({
      status: "ok",
      data: { path: "/tmp/wt", stale: false, openedWith: "code" },
    });
    await branchPeekCtrl.openAsProject("other");
    expect(commands.openBranchAsProject).toHaveBeenCalledWith("/current", "other");
  });

  it("uses the current repo, not a stale one, when called from a menu with the modal closed", async () => {
    vi.mocked(commands.openBranchAsProject).mockResolvedValue({
      status: "ok",
      data: { path: "/tmp/wt", stale: false, openedWith: "editor" },
    });
    branchPeekCtrl.open = false;
    branchPeekCtrl.repo = "/stale";
    await branchPeekCtrl.openAsProject("feature");
    expect(commands.openBranchAsProject).toHaveBeenCalledWith("/current", "feature");
  });

  it("uses the modal's repo when open and no branch is passed", async () => {
    vi.mocked(commands.openBranchAsProject).mockResolvedValue({
      status: "ok",
      data: { path: "/tmp/wt", stale: false, openedWith: "editor" },
    });
    branchPeekCtrl.open = true;
    branchPeekCtrl.repo = "/x";
    await branchPeekCtrl.openAsProject();
    expect(commands.openBranchAsProject).toHaveBeenCalledWith("/x", "feature");
  });

  it("explains a stale copy", async () => {
    vi.mocked(commands.openBranchAsProject).mockResolvedValue({
      status: "ok",
      data: { path: "/tmp/wt", stale: true, openedWith: "editor" },
    });
    await branchPeekCtrl.openAsProject();
    expect(bridge.tama.say).toHaveBeenLastCalledWith(expect.stringContaining("local edits"));
  });

  it("tells the user to set an Editor when the folder was opened by the system", async () => {
    vi.mocked(commands.openBranchAsProject).mockResolvedValue({
      status: "ok",
      data: { path: "/tmp/wt", stale: false, openedWith: "system" },
    });
    await branchPeekCtrl.openAsProject();
    expect(bridge.tama.say).toHaveBeenLastCalledWith(expect.stringContaining("External Tools"));
  });

  it("warns with the backend error", async () => {
    vi.mocked(commands.openBranchAsProject).mockResolvedValue({ status: "error", error: "boom" });
    await branchPeekCtrl.openAsProject();
    expect(bridge.tama.warn).toHaveBeenCalled();
    expect(branchPeekCtrl.projectBusy).toBe(false);
  });
});

describe("cleanupPeekWorktrees", () => {
  it("reports when there is nothing to remove", async () => {
    vi.mocked(commands.listPeekWorktrees).mockResolvedValue({ status: "ok", data: [] });
    await cleanupPeekWorktrees("/repo");
    expect(commands.removePeekWorktrees).not.toHaveBeenCalled();
    expect(bridge.tama.say).toHaveBeenCalled();
  });

  it("asks for confirmation before removing dirty worktrees", async () => {
    vi.mocked(commands.listPeekWorktrees).mockResolvedValue({
      status: "ok",
      data: [{ path: "/tmp/a", dirty: true }, { path: "/tmp/b", dirty: false }],
    });
    vi.mocked(commands.removePeekWorktrees).mockResolvedValue({ status: "ok", data: 2 });
    await cleanupPeekWorktrees("/repo");
    expect(bridge.armDanger).toHaveBeenCalledTimes(1);
    expect(commands.removePeekWorktrees).not.toHaveBeenCalled();
    const opts = vi.mocked(bridge.armDanger).mock.calls[0][0] as { phrase: string; onConfirm: () => Promise<void> };
    expect(opts.phrase).toBe("repo");
    await opts.onConfirm();
    expect(commands.removePeekWorktrees).toHaveBeenCalledWith("/repo");
  });

  it("removes clean worktrees directly", async () => {
    vi.mocked(commands.listPeekWorktrees).mockResolvedValue({
      status: "ok",
      data: [{ path: "/tmp/a", dirty: false }],
    });
    vi.mocked(commands.removePeekWorktrees).mockResolvedValue({ status: "ok", data: 1 });
    await cleanupPeekWorktrees("/repo");
    expect(bridge.armDanger).not.toHaveBeenCalled();
    expect(commands.removePeekWorktrees).toHaveBeenCalledWith("/repo");
  });
});
