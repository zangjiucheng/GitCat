import { beforeEach, describe, expect, it, vi } from "vitest";

const { bridgeMock, sidebarMock, remotesMock } = vi.hoisted(() => ({
  bridgeMock: {
    CUR_REPO: "/repo" as string | null,
    doPull: vi.fn(),
    doPullFrom: vi.fn(),
    tama: { set: vi.fn(), say: vi.fn(), warn: vi.fn(), event: vi.fn() },
    reloadGraph: vi.fn(async () => {}),
    cheer: vi.fn(),
    highlight: vi.fn(),
    TAMA_IMG: { alarm: "alarm.png", happy: "happy.png" },
    requestRedraw: vi.fn(),
    updateBranchPill: vi.fn(),
  },
  sidebarMock: {
    head: "main" as string | null,
    locals: [
      { name: "main", sha: "aaa", ahead: null, behind: null, upstream: "origin/main", lastCommitTime: 0 },
    ],
    remotes: [
      { name: "origin/main", sha: "aaa" },
      { name: "origin/feat/ui", sha: "bbb" },
      { name: "gitea/main", sha: "ccc" },
      { name: "gitea/release/v2", sha: "ddd" },
    ],
  },
  remotesMock: { show: vi.fn() },
}));

vi.mock("../../legacy/bridge", () => bridgeMock);

vi.mock("../../ipc/bindings", () => ({
  commands: {
    listRemotes: vi.fn(),
  },
}));

vi.mock("../../ipc/env", () => ({ IN_TAURI: true }));

vi.mock("../sidebar/sidebar.svelte.ts", () => ({
  sidebarCtrl: sidebarMock,
}));

vi.mock("../remotes/remotes.svelte.ts", () => ({
  remotesCtrl: remotesMock,
}));

import { commands } from "../../ipc/bindings";
import { pullFromCtrl, splitRemoteRef } from "./pullfrom.svelte.ts";

describe("splitRemoteRef", () => {
  it("splits standard remote/branch and preserves slashes in branch names", () => {
    expect(splitRemoteRef("origin/main", ["origin"])).toEqual({ remote: "origin", branch: "main" });
    expect(splitRemoteRef("gitea/feat/nested/branch", ["origin", "gitea"])).toEqual({
      remote: "gitea",
      branch: "feat/nested/branch",
    });
  });

  it("matches the longest configured remote name when a remote contains a slash", () => {
    expect(splitRemoteRef("corp/gitea/main", ["corp", "corp/gitea"])).toEqual({
      remote: "corp/gitea",
      branch: "main",
    });
  });

  it("falls back to splitting on the first slash when configured remotes are empty", () => {
    expect(splitRemoteRef("upstream/dev/one", [])).toEqual({ remote: "upstream", branch: "dev/one" });
  });

  it("returns null for malformed refs without both sides", () => {
    expect(splitRemoteRef("main", ["origin"])).toBeNull();
    expect(splitRemoteRef("origin/", ["origin"])).toBeNull();
    expect(splitRemoteRef("/main", [])).toBeNull();
  });
});

describe("pullFromCtrl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bridgeMock.CUR_REPO = "/repo";
    sidebarMock.head = "main";
    sidebarMock.locals = [
      { name: "main", sha: "aaa", ahead: null, behind: null, upstream: "origin/main", lastCommitTime: 0 },
    ];
    sidebarMock.remotes = [
      { name: "origin/main", sha: "aaa" },
      { name: "origin/feat/ui", sha: "bbb" },
      { name: "gitea/main", sha: "ccc" },
      { name: "gitea/release/v2", sha: "ddd" },
    ];
    pullFromCtrl.close();
    pullFromCtrl.query = "";
    pullFromCtrl.configuredRemotes = [];
    pullFromCtrl.customRemote = "";
    pullFromCtrl.customBranch = "";
    vi.mocked(commands.listRemotes).mockResolvedValue({
      status: "ok",
      data: [
        { name: "origin", url: "https://github.com/u/r.git", pushUrl: null },
        { name: "gitea", url: "https://gitea.example/u/r.git", pushUrl: null },
        { name: "mirror", url: "https://mirror.example/u/r.git", pushUrl: null },
      ],
    });
  });

  it("groups remote branches by remote, marks upstream, and filters by query", () => {
    expect(pullFromCtrl.groups.map((g) => g.remote)).toEqual(["gitea", "origin"]);
    const originGroup = pullFromCtrl.groups.find((g) => g.remote === "origin")!;
    expect(originGroup.items.find((i) => i.branch === "main")?.isUpstream).toBe(true);
    expect(originGroup.items.find((i) => i.branch === "feat/ui")?.isUpstream).toBe(false);

    pullFromCtrl.query = "gitea/rel";
    expect(pullFromCtrl.groups).toEqual([
      {
        remote: "gitea",
        items: [{ fullName: "gitea/release/v2", remote: "gitea", branch: "release/v2", isUpstream: false }],
      },
    ]);
    expect(pullFromCtrl.firstMatch?.fullName).toBe("gitea/release/v2");
  });

  it("loads configured remotes including unfetched ones and prefers a non-upstream default", async () => {
    pullFromCtrl.show();
    await vi.waitFor(() => {
      expect(pullFromCtrl.configuredRemotes).toEqual(["origin", "gitea", "mirror"]);
    });
    expect(pullFromCtrl.open).toBe(true);
    expect(pullFromCtrl.remoteNames).toEqual(["gitea", "mirror", "origin"]);
    expect(pullFromCtrl.customRemote).toBe("gitea");
  });

  it("pullSource and pullUpstream close the popover and delegate to bridge", () => {
    pullFromCtrl.show();
    pullFromCtrl.pullSource("gitea", "main");
    expect(pullFromCtrl.open).toBe(false);
    expect(bridgeMock.doPullFrom).toHaveBeenCalledWith("gitea", "main");

    pullFromCtrl.show();
    pullFromCtrl.pullUpstream();
    expect(pullFromCtrl.open).toBe(false);
    expect(bridgeMock.doPull).toHaveBeenCalledTimes(1);
  });

  it("submitCustom trims inputs and ignores blank branch", () => {
    pullFromCtrl.show();
    pullFromCtrl.customRemote = "mirror";
    pullFromCtrl.customBranch = "   ";
    pullFromCtrl.submitCustom();
    expect(bridgeMock.doPullFrom).not.toHaveBeenCalled();
    expect(pullFromCtrl.open).toBe(true);

    pullFromCtrl.customBranch = "  dev  ";
    pullFromCtrl.submitCustom();
    expect(bridgeMock.doPullFrom).toHaveBeenCalledWith("mirror", "dev");
    expect(pullFromCtrl.open).toBe(false);
  });

  it("warns and stays closed when no repo is open in Tauri mode", () => {
    bridgeMock.CUR_REPO = null;
    pullFromCtrl.show();
    expect(pullFromCtrl.open).toBe(false);
    expect(bridgeMock.tama.warn).toHaveBeenCalled();
  });
});
