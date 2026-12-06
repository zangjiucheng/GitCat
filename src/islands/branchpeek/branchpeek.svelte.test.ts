// Regression coverage for the branch-peek controller's async races. The read
// backend has its own Rust tests (src-tauri/tests/branch_peek.rs) and the UI
// flow is covered by e2e/branch-peek.spec.ts; this file only pins the
// generation guard Bugbot flagged: a slow "Open externally" must not write an
// old file's temp path (or clear a newer request's busy flag) after the user
// has selected another file.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../legacy/bridge", () => ({
  tama: { set: vi.fn(), say: vi.fn(), warn: vi.fn(), event: vi.fn() },
}));

vi.mock("../../ipc/env", () => ({ IN_TAURI: true }));

vi.mock("../../ipc/bindings", () => ({
  commands: {
    openBranchFileExternally: vi.fn(),
    readBranchFile: vi.fn(),
  },
}));

import { commands } from "../../ipc/bindings";
import * as bridge from "../../legacy/bridge";
import { branchPeekCtrl } from "./branchpeek.svelte.ts";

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
