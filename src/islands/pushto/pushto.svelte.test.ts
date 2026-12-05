import { beforeEach, describe, expect, it, vi } from "vitest";

const { bridgeMock, sidebarMock, remotesMock } = vi.hoisted(() => ({
  bridgeMock: {
    CUR_REPO: "/repo" as string | null,
    doPushTo: vi.fn(),
    tama: { set: vi.fn(), say: vi.fn(), warn: vi.fn(), event: vi.fn() },
  },
  sidebarMock: {
    head: "main" as string | null,
    locals: [
      { name: "main", sha: "aaa", ahead: null, behind: null, upstream: "origin/main", lastCommitTime: 0 },
    ],
    remotes: [
      { name: "origin/main", sha: "aaa" },
      { name: "gitea/main", sha: "bbb" },
    ],
  },
  remotesMock: { show: vi.fn() },
}));

vi.mock("../../legacy/bridge", () => bridgeMock);
vi.mock("../../ipc/bindings", () => ({
  commands: { listRemotes: vi.fn() },
}));
vi.mock("../../ipc/env", () => ({ IN_TAURI: true }));
vi.mock("../sidebar/sidebar.svelte.ts", () => ({ sidebarCtrl: sidebarMock }));
vi.mock("../remotes/remotes.svelte.ts", () => ({ remotesCtrl: remotesMock }));

import { commands } from "../../ipc/bindings";
import { pushToCtrl } from "./pushto.svelte.ts";

describe("pushToCtrl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bridgeMock.CUR_REPO = "/repo";
    sidebarMock.head = "main";
    sidebarMock.locals = [
      { name: "main", sha: "aaa", ahead: null, behind: null, upstream: "origin/main", lastCommitTime: 0 },
    ];
    sidebarMock.remotes = [
      { name: "origin/main", sha: "aaa" },
      { name: "gitea/main", sha: "bbb" },
    ];
    pushToCtrl.close();
    pushToCtrl.configuredRemotes = [];
    pushToCtrl.customRemote = "";
    pushToCtrl.customBranch = "";
    vi.mocked(commands.listRemotes).mockResolvedValue({
      status: "ok",
      data: [
        { name: "origin", url: "https://github.com/u/r.git", pushUrl: null },
        { name: "gitea", url: "https://gitea.example/u/r.git", pushUrl: null },
        { name: "mirror", url: "https://mirror.example/u/r.git", pushUrl: null },
      ],
    });
  });

  it("loads configured remotes including unfetched ones and marks upstream remote", async () => {
    pushToCtrl.show();
    await vi.waitFor(() => {
      expect(pushToCtrl.configuredRemotes).toEqual(["origin", "gitea", "mirror"]);
    });
    expect(pushToCtrl.remotes).toEqual([
      { name: "gitea", isUpstream: false },
      { name: "mirror", isUpstream: false },
      { name: "origin", isUpstream: true },
    ]);
    expect(pushToCtrl.customRemote).toBe("origin");
  });

  it("pushTo closes the popover and delegates to bridge.doPushTo", () => {
    pushToCtrl.show();
    pushToCtrl.pushTo("gitea", null);
    expect(pushToCtrl.open).toBe(false);
    expect(bridgeMock.doPushTo).toHaveBeenCalledWith("gitea", null);
  });

  it("submitCustom allows pushing same name (empty input) or custom branch name", () => {
    pushToCtrl.show();
    pushToCtrl.customRemote = "mirror";
    pushToCtrl.customBranch = "";
    pushToCtrl.submitCustom();
    expect(bridgeMock.doPushTo).toHaveBeenCalledWith("mirror", null);

    pushToCtrl.show();
    pushToCtrl.customRemote = "gitea";
    pushToCtrl.customBranch = "  release/v2  ";
    pushToCtrl.submitCustom();
    expect(bridgeMock.doPushTo).toHaveBeenCalledWith("gitea", "release/v2");
  });

  it("does nothing when HEAD is detached", () => {
    sidebarMock.head = null;
    pushToCtrl.show();
    pushToCtrl.pushTo("gitea", null);
    expect(bridgeMock.doPushTo).not.toHaveBeenCalled();
  });

  it("warns and stays closed when no repo is open", () => {
    bridgeMock.CUR_REPO = null;
    pushToCtrl.show();
    expect(pushToCtrl.open).toBe(false);
    expect(bridgeMock.tama.warn).toHaveBeenCalled();
  });
});
