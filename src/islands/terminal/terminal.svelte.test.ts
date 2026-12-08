// Tests for the built-in terminal controller.
//
// Same isolation strategy as bisect.svelte.test.ts: legacy/bridge is mocked
// so legacy/main.ts never evaluates, and window.__TAURI__.event.listen is
// hand-mocked (no typed/generated event helper exists in this codebase for
// backend-push events — see terminal.svelte.ts's own header doc).
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("../../legacy/bridge", () => ({
  CUR_REPO: "/repo",
  tama: { warn: vi.fn(), say: vi.fn() },
}));

vi.mock("../../ipc/bindings", () => ({
  commands: {
    terminalSpawn: vi.fn(),
    terminalWrite: vi.fn(),
    terminalResize: vi.fn(),
    terminalKill: vi.fn(),
    listWslDistros: vi.fn(),
  },
}));

let mockInTauri = false;
vi.mock("../../ipc/env", () => ({
  get IN_TAURI() {
    return mockInTauri;
  },
}));

import { commands } from "../../ipc/bindings";
import * as bridge from "../../legacy/bridge";
import { terminalCtrl } from "./terminal.svelte.ts";

function ok<T>(data: T): { status: "ok"; data: T } {
  return { status: "ok", data };
}
function err(error: string): { status: "error"; error: string } {
  return { status: "error", error };
}

type TauriWindow = Window & { __TAURI__?: { event: { listen: ReturnType<typeof vi.fn> } } };

let mockListen: ReturnType<typeof vi.fn>;
let handlers: Record<string, (e: { payload: any }) => void>;
let unlistenMocks: Record<string, Mock<() => void>>;

function resetTerminal() {
  terminalCtrl.open = false;
  terminalCtrl.repo = "";
  terminalCtrl.sessionId = null;
  terminalCtrl.busy = false;
  terminalCtrl.shell = null;
  terminalCtrl.distros = [];
  terminalCtrl.detachOutput();
  (terminalCtrl as unknown as { pendingOutput: Uint8Array[] }).pendingOutput = [];
  (terminalCtrl as unknown as { distrosRequested: boolean }).distrosRequested = false;
  mockInTauri = false;
  vi.clearAllMocks();
  handlers = {};
  unlistenMocks = { "terminal-output": vi.fn(), "terminal-exit": vi.fn() };
  mockListen = vi.fn((name: string, handler: (e: { payload: any }) => void) => {
    handlers[name] = handler;
    return Promise.resolve(unlistenMocks[name]);
  });
  (window as unknown as TauriWindow).__TAURI__ = { event: { listen: mockListen } };
}

beforeEach(() => {
  resetTerminal();
});

describe("isolation", () => {
  it("never touches the DOM #cv canvas that legacy/main.ts would require", () => {
    expect(document.getElementById("cv")).toBeNull();
    expect(terminalCtrl).toBeDefined();
  });
});

describe("toggle", () => {
  it("warns and does nothing when no repo is open", async () => {
    await terminalCtrl.toggle("");
    expect(bridge.tama.warn).toHaveBeenCalled();
    expect(terminalCtrl.open).toBe(false);
    expect(commands.terminalSpawn).not.toHaveBeenCalled();
  });

  it("design mode (not IN_TAURI) opens the drawer with a static preview, spawning nothing", async () => {
    mockInTauri = false;
    await terminalCtrl.toggle("/repo");
    expect(terminalCtrl.open).toBe(true);
    expect(terminalCtrl.repo).toBe("/repo");
    expect(terminalCtrl.sessionId).toBeNull();
    expect(terminalCtrl.busy).toBe(false);
    expect(commands.terminalSpawn).not.toHaveBeenCalled();
  });

  it("real mode spawns a session, subscribes to its events, and opens the drawer", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));

    await terminalCtrl.toggle("/repo");

    expect(commands.terminalSpawn).toHaveBeenCalledWith("/repo", null);
    expect(terminalCtrl.sessionId).toBe("term-1");
    expect(terminalCtrl.open).toBe(true);
    expect(terminalCtrl.busy).toBe(false);
    expect(mockListen).toHaveBeenCalledWith("terminal-output", expect.any(Function));
    expect(mockListen).toHaveBeenCalledWith("terminal-exit", expect.any(Function));
  });

  it("sets busy true for the duration of a slow spawn", async () => {
    mockInTauri = true;
    let resolveSpawn: (v: any) => void;
    vi.mocked(commands.terminalSpawn).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSpawn = resolve;
      }) as any,
    );

    const p = terminalCtrl.toggle("/repo");
    await Promise.resolve();
    expect(terminalCtrl.busy).toBe(true);

    resolveSpawn!(ok("term-1"));
    await p;
    expect(terminalCtrl.busy).toBe(false);
  });

  it("an error status warns and closes the drawer back up without a session", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(err("no shell available"));

    await terminalCtrl.toggle("/repo");

    expect(bridge.tama.warn).toHaveBeenCalled();
    expect(terminalCtrl.open).toBe(false);
    expect(terminalCtrl.sessionId).toBeNull();
  });

  it("a thrown/rejected spawn warns and closes the drawer back up", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockRejectedValueOnce(new Error("invoke failed"));

    await terminalCtrl.toggle("/repo");

    expect(bridge.tama.warn).toHaveBeenCalled();
    expect(terminalCtrl.open).toBe(false);
  });

  it("toggling again for the SAME repo with a live session just shows/hides the drawer — no new spawn", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    await terminalCtrl.toggle("/repo");
    expect(terminalCtrl.open).toBe(true);

    await terminalCtrl.toggle("/repo");
    expect(terminalCtrl.open).toBe(false);
    expect(terminalCtrl.sessionId).toBe("term-1");
    expect(commands.terminalSpawn).toHaveBeenCalledTimes(1);
    expect(commands.terminalKill).not.toHaveBeenCalled();

    await terminalCtrl.toggle("/repo");
    expect(terminalCtrl.open).toBe(true);
    expect(commands.terminalSpawn).toHaveBeenCalledTimes(1);
  });

  it("toggling for a DIFFERENT repo kills the old session before spawning a new one", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    vi.mocked(commands.terminalKill).mockResolvedValueOnce(ok(null));
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-2"));
    await terminalCtrl.toggle("/repo-a");
    expect(terminalCtrl.sessionId).toBe("term-1");

    await terminalCtrl.toggle("/repo-b");

    expect(commands.terminalKill).toHaveBeenCalledWith("term-1");
    expect(commands.terminalSpawn).toHaveBeenCalledWith("/repo-b", null);
    expect(terminalCtrl.sessionId).toBe("term-2");
    expect(terminalCtrl.repo).toBe("/repo-b");
  });
});

describe("hide / closeSession", () => {
  it("hide() only tucks the drawer away — the session survives", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    await terminalCtrl.toggle("/repo");

    terminalCtrl.hide();

    expect(terminalCtrl.open).toBe(false);
    expect(terminalCtrl.sessionId).toBe("term-1");
    expect(commands.terminalKill).not.toHaveBeenCalled();
  });

  it("closeSession() kills the session and closes the drawer", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    vi.mocked(commands.terminalKill).mockResolvedValueOnce(ok(null));
    await terminalCtrl.toggle("/repo");

    await terminalCtrl.closeSession();

    expect(commands.terminalKill).toHaveBeenCalledWith("term-1");
    expect(terminalCtrl.sessionId).toBeNull();
    expect(terminalCtrl.open).toBe(false);
    expect(unlistenMocks["terminal-output"]).toHaveBeenCalledTimes(1);
    expect(unlistenMocks["terminal-exit"]).toHaveBeenCalledTimes(1);
  });
});

describe("loadDistros / setShell (WSL distro picker)", () => {
  it("loadDistros populates the list once, and is a no-op on a later call", async () => {
    mockInTauri = true;
    vi.mocked(commands.listWslDistros).mockResolvedValueOnce(["Ubuntu", "Debian"]);

    await terminalCtrl.loadDistros();
    expect(terminalCtrl.distros).toEqual(["Ubuntu", "Debian"]);

    await terminalCtrl.loadDistros();
    expect(commands.listWslDistros).toHaveBeenCalledTimes(1);
  });

  it("loadDistros is a no-op in design mode (not IN_TAURI)", async () => {
    mockInTauri = false;
    await terminalCtrl.loadDistros();
    expect(commands.listWslDistros).not.toHaveBeenCalled();
    expect(terminalCtrl.distros).toEqual([]);
  });

  it("setShell with no live session just records the choice — nothing to restart", async () => {
    await terminalCtrl.setShell("Ubuntu");
    expect(terminalCtrl.shell).toBe("Ubuntu");
    expect(commands.terminalSpawn).not.toHaveBeenCalled();
  });

  it("setShell with a live session kills it and respawns the SAME repo under the new choice", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    vi.mocked(commands.terminalKill).mockResolvedValueOnce(ok(null));
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-2"));
    await terminalCtrl.toggle("/repo");

    await terminalCtrl.setShell("Debian");

    expect(commands.terminalKill).toHaveBeenCalledWith("term-1");
    expect(commands.terminalSpawn).toHaveBeenLastCalledWith("/repo", "Debian");
    expect(terminalCtrl.sessionId).toBe("term-2");
    expect(terminalCtrl.repo).toBe("/repo");
    expect(terminalCtrl.open).toBe(true);
  });
});

describe("write / resize", () => {
  it("write is a no-op without a live session", async () => {
    await terminalCtrl.write("ls\n");
    expect(commands.terminalWrite).not.toHaveBeenCalled();
  });

  it("write is a no-op in design mode even with a session id set", async () => {
    mockInTauri = false;
    terminalCtrl.sessionId = "term-1";
    await terminalCtrl.write("ls\n");
    expect(commands.terminalWrite).not.toHaveBeenCalled();
  });

  it("write forwards to commands.terminalWrite for a real live session", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    await terminalCtrl.toggle("/repo");
    vi.mocked(commands.terminalWrite).mockResolvedValueOnce(ok(null));

    await terminalCtrl.write("echo hi\n");

    expect(commands.terminalWrite).toHaveBeenCalledWith("term-1", "echo hi\n");
  });

  it("resize forwards cols/rows to commands.terminalResize for a real live session", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    await terminalCtrl.toggle("/repo");
    vi.mocked(commands.terminalResize).mockResolvedValueOnce(ok(null));

    await terminalCtrl.resize(120, 40);

    expect(commands.terminalResize).toHaveBeenCalledWith("term-1", 120, 40);
  });

  it("resize is a no-op without a live session", async () => {
    await terminalCtrl.resize(80, 24);
    expect(commands.terminalResize).not.toHaveBeenCalled();
  });
});

describe("output that arrives before the view exists (#82)", () => {
  // Terminal.svelte is mounted on FIRST OPEN now, so there is a real window
  // between the shell being spawned and there being an xterm to write into.
  // Before attachOutput() the listener's `this.onData?.()` swallowed anything
  // that landed in it — which is the shell's own prompt, every first open.
  const b64 = (s: string) => btoa(s);
  const decode = (b: Uint8Array) => new TextDecoder().decode(b);

  async function spawnSession() {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    await terminalCtrl.toggle("/repo");
  }

  it("queues it and flushes in order once the view attaches", async () => {
    await spawnSession();

    // The shell talks first. Nothing is attached yet.
    handlers["terminal-output"]({ payload: { id: "term-1", data: b64("$ ") } });
    handlers["terminal-output"]({ payload: { id: "term-1", data: b64("echo hi\r\n") } });

    const received: Uint8Array[] = [];
    terminalCtrl.attachOutput((bytes) => received.push(bytes));

    expect(received.map(decode)).toEqual(["$ ", "echo hi\r\n"]);
  });

  it("goes straight through once attached, with nothing left queued", async () => {
    await spawnSession();
    const received: Uint8Array[] = [];
    terminalCtrl.attachOutput((bytes) => received.push(bytes));

    handlers["terminal-output"]({ payload: { id: "term-1", data: b64("live") } });

    expect(received.map(decode)).toEqual(["live"]);
    expect((terminalCtrl as unknown as { pendingOutput: Uint8Array[] }).pendingOutput).toHaveLength(0);
  });

  it("caps the queue and keeps the newest, since the tail is what gets read", async () => {
    await spawnSession();
    // 300 chunks against a 256 cap: the first 44 fall off the front.
    for (let i = 0; i < 300; i++) {
      handlers["terminal-output"]({ payload: { id: "term-1", data: b64(`${i}|`) } });
    }
    const received: Uint8Array[] = [];
    terminalCtrl.attachOutput((bytes) => received.push(bytes));

    expect(received).toHaveLength(256);
    expect(decode(received[0])).toBe("44|");
    expect(decode(received[255])).toBe("299|");
  });

  it("still ignores a superseded session's output rather than queueing it", async () => {
    await spawnSession();
    handlers["terminal-output"]({ payload: { id: "term-0-stale", data: b64("ghost") } });

    const received: Uint8Array[] = [];
    terminalCtrl.attachOutput((bytes) => received.push(bytes));
    expect(received).toHaveLength(0);
  });
});

describe("terminal-output / terminal-exit events", () => {
  it("decodes base64 output and hands the raw bytes to onData, ignoring events for a superseded session", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    await terminalCtrl.toggle("/repo");

    const received: Uint8Array[] = [];
    terminalCtrl.onData = (bytes) => received.push(bytes);

    // "hi" base64-encoded, matching the live session's own id.
    handlers["terminal-output"]({ payload: { id: "term-1", data: "aGk=" } });
    expect(received).toHaveLength(1);
    expect(new TextDecoder().decode(received[0])).toBe("hi");

    // A stale id (e.g. a slow in-flight event from an already-superseded
    // session) must never reach onData.
    handlers["terminal-output"]({ payload: { id: "term-0-stale", data: "aGk=" } });
    expect(received).toHaveLength(1);
  });

  it("terminal-exit for the live session's id closes the drawer and clears the session; a mismatched id is ignored", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    await terminalCtrl.toggle("/repo");

    handlers["terminal-exit"]({ payload: { id: "term-0-stale" } });
    expect(terminalCtrl.open).toBe(true);
    expect(terminalCtrl.sessionId).toBe("term-1");

    handlers["terminal-exit"]({ payload: { id: "term-1" } });
    expect(terminalCtrl.open).toBe(false);
    expect(terminalCtrl.sessionId).toBeNull();
    // The process is already dead — terminal.rs's own reader thread already
    // removed it from the registry, so there is nothing left to kill here.
    expect(commands.terminalKill).not.toHaveBeenCalled();
  });
});

describe("startup event ordering", () => {
  it("waits for both event subscriptions before starting a shell", async () => {
    mockInTauri = true;
    const ready: Record<string, () => void> = {};
    mockListen.mockImplementation((name: string, handler: (e: any) => void) => {
      handlers[name] = handler;
      return new Promise<() => void>((resolve) => { ready[name] = () => resolve(() => unlistenMocks[name]()); });
    });
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1"));
    const opening = terminalCtrl.toggle("/repo");
    expect(commands.terminalSpawn).not.toHaveBeenCalled();
    ready["terminal-output"]();
    await Promise.resolve();
    expect(commands.terminalSpawn).not.toHaveBeenCalled();
    ready["terminal-exit"]();
    await opening;
    expect(terminalCtrl.sessionId).toBe("term-1");
  });

  it("keeps the first screen emitted before spawn returns, filtering other windows' sessions", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockImplementationOnce(async () => {
      handlers["terminal-output"]({ payload: { id: "foreign", data: btoa("other window") } });
      handlers["terminal-output"]({ payload: { id: "term-1", data: btoa("first prompt$ ") } });
      return ok("term-1");
    });
    await terminalCtrl.toggle("/repo");
    const actions: string[] = [];
    terminalCtrl.attachOutput((bytes) => actions.push(new TextDecoder().decode(bytes)), () => actions.push("reset"));
    expect(actions).toEqual(["reset", "first prompt$ "]);
  });

  it("resets before live startup output, allowing terminal replies to reach the new session", async () => {
    mockInTauri = true;
    const actions: string[] = [];
    terminalCtrl.attachOutput((bytes) => {
      actions.push(new TextDecoder().decode(bytes));
      void terminalCtrl.write("terminal reply");
    }, () => actions.push("reset"));
    vi.mocked(commands.terminalWrite).mockResolvedValue(ok(null));
    vi.mocked(commands.terminalSpawn).mockImplementationOnce(async () => {
      handlers["terminal-output"]({ payload: { id: "term-1", data: btoa("prompt") } });
      return ok("term-1");
    });
    await terminalCtrl.toggle("/repo");
    expect(actions).toEqual(["reset", "reset", "prompt"]);
    expect(commands.terminalWrite).toHaveBeenCalledWith("term-1", "terminal reply");
  });

  it("handles a shell that exits before the spawn reply without leaving a dead drawer", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockImplementationOnce(async () => {
      handlers["terminal-exit"]({ payload: { id: "term-1" } });
      return ok("term-1");
    });
    await terminalCtrl.toggle("/repo");
    expect(terminalCtrl.sessionId).toBeNull();
    expect(terminalCtrl.open).toBe(false);
    expect(terminalCtrl.busy).toBe(false);
  });

  it("kills a late spawn result when the user already closed the drawer", async () => {
    mockInTauri = true;
    let finish!: (result: ReturnType<typeof ok<string>>) => void;
    vi.mocked(commands.terminalSpawn).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    vi.mocked(commands.terminalKill).mockResolvedValue(ok(null));
    const opening = terminalCtrl.toggle("/repo");
    await vi.waitFor(() => expect(commands.terminalSpawn).toHaveBeenCalled());
    await terminalCtrl.closeSession();
    finish(ok("late-session"));
    await opening;
    expect(commands.terminalKill).toHaveBeenCalledWith("late-session");
    expect(terminalCtrl.sessionId).toBeNull();
    expect(terminalCtrl.open).toBe(false);
  });

  it("does not spawn a shell without listeners and cleans a partially successful subscription", async () => {
    mockInTauri = true;
    mockListen.mockImplementation((name: string) => name === "terminal-output"
      ? Promise.resolve(unlistenMocks[name])
      : Promise.reject(new Error("cannot listen")));
    await terminalCtrl.toggle("/repo");
    expect(commands.terminalSpawn).not.toHaveBeenCalled();
    expect(unlistenMocks["terminal-output"]).toHaveBeenCalledOnce();
    expect(bridge.tama.warn).toHaveBeenCalled();
    expect(terminalCtrl.open).toBe(false);
  });

  it("discards unrendered bytes when a session ends, so the next prompt starts clean", async () => {
    mockInTauri = true;
    vi.mocked(commands.terminalSpawn).mockResolvedValueOnce(ok("term-1")).mockResolvedValueOnce(ok("term-2"));
    vi.mocked(commands.terminalKill).mockResolvedValue(ok(null));
    await terminalCtrl.toggle("/repo-a");
    handlers["terminal-output"]({ payload: { id: "term-1", data: btoa("old prompt") } });
    await terminalCtrl.toggle("/repo-b");
    handlers["terminal-output"]({ payload: { id: "term-2", data: btoa("new prompt") } });
    const received: string[] = [];
    terminalCtrl.attachOutput((b) => received.push(new TextDecoder().decode(b)));
    expect(received).toEqual(["new prompt"]);
  });
});
