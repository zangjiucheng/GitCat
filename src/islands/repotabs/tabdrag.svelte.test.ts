import { beforeEach, expect, it, vi } from "vitest";

let mockCurRepo: string | null = null;
let mockInTauri = true;
let escape: (() => void) | undefined;
const { release, listeners } = vi.hoisted(() => ({
  release: vi.fn(),
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
}));

vi.mock("../../ipc/env", () => ({ get IN_TAURI() { return mockInTauri; } }));
vi.mock("../../legacy/bridge", () => ({
  get CUR_REPO() { return mockCurRepo; },
  openRepo: vi.fn(async (path: string) => { mockCurRepo = path; return true; }),
  closeRepo: vi.fn(async () => { mockCurRepo = null; }),
  pickRepo: vi.fn(),
  tama: { say: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../ipc/bindings", () => ({
  commands: {
    dashboardRepoStatus: vi.fn(async () => ({ status: "error", error: "x" })),
    popOutRepo: vi.fn(async () => {}),
    tabDragProbe: vi.fn(async () => ({ target: null, origin: null })),
    tabDragEnd: vi.fn(async () => {}),
    tabAdoptInto: vi.fn(async () => true),
    setTabBarRect: vi.fn(async () => {}),
  },
}));
vi.mock("../dashboard/dashboard.svelte.ts", () => ({
  dashboardCtrl: { query: "", refresh: vi.fn(async () => {}) },
  repoBasename: (path: string) => path.split("/").pop(),
}));
vi.mock("@/keymap/registry.ts", () => ({
  keymap: {
    pushScope: vi.fn((_id: string, opts: { onEscape?: () => void }) => {
      escape = opts.onEscape;
      return { release };
    }),
  },
}));
const terminal = vi.hoisted(() => ({ sessionId: null as string | null }));
vi.mock("../terminal/terminal.svelte.ts", () => ({ terminalCtrl: terminal }));
vi.mock("@tauri-apps/plugin-process", () => ({ exit: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    return () => listeners.delete(name);
  }),
}));

import * as bridge from "../../legacy/bridge";
import { commands } from "../../ipc/bindings";
import { keymap } from "@/keymap/registry.ts";
import { exit } from "@tauri-apps/plugin-process";
import { repoTabsCtrl as ctrl } from "./repotabs.svelte.ts";
import { tabDrag, type DragGeometry } from "./tabdrag.svelte.ts";

// Dashboard tab 0..90, then three 100px repo tabs; a 1440x900 window.
const GEOMETRY: DragGeometry = {
  bar: { left: 0, top: 0, right: 1440, bottom: 34 },
  tabs: [
    { left: 90, right: 190 },
    { left: 190, right: 290 },
    { left: 290, right: 390 },
  ],
  viewport: { width: 1440, height: 900 },
};

const el = {
  setPointerCapture: vi.fn(),
  releasePointerCapture: vi.fn(),
  hasPointerCapture: vi.fn(() => true),
} as unknown as HTMLElement;

function ev(clientX: number, clientY: number, extra: Partial<PointerEvent> = {}): PointerEvent {
  return { button: 0, pointerId: 1, clientX, clientY, target: null, ...extra } as unknown as PointerEvent;
}

/** Press on `path`'s tab at x, drag through `points`, release at the last. */
async function drag(path: string, x: number, points: Array<[number, number]>): Promise<void> {
  tabDrag.down(ev(x, 17), path, el);
  for (const [px, py] of points) tabDrag.move(ev(px, py));
  const [ux, uy] = points[points.length - 1];
  await tabDrag.up(ev(ux, uy));
}

const paths = () => ctrl.tabs.map((t) => t.path);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(commands.tabDragProbe).mockResolvedValue({ target: null, origin: null });
  vi.mocked(commands.tabAdoptInto).mockResolvedValue(true);
  mockInTauri = true;
  terminal.sessionId = null;
  escape = undefined;
  localStorage.clear();
  ctrl.solo = false;
  ctrl.switching = false;
  ctrl.dashboardActive = false;
  ctrl.tabs = ["/repo/a", "/repo/b", "/repo/c"].map((path) => ({ path, status: null, loading: false, error: null }));
  ctrl.activePath = mockCurRepo = "/repo/b";
  tabDrag.geometry = () => GEOMETRY;
  tabDrag.consumeClick();
});

it("a press without movement is a plain click, not a drag", async () => {
  await drag("/repo/a", 140, [[142, 18]]);
  expect(keymap.pushScope).not.toHaveBeenCalled();
  expect(tabDrag.consumeClick()).toBe(false);
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c"]);
  expect(el.setPointerCapture).toHaveBeenCalledWith(1);
});

it("drags along the bar, shows the gap marker, and reorders on release", async () => {
  tabDrag.down(ev(140, 17), "/repo/a", el);
  tabDrag.move(ev(150, 17));
  expect(tabDrag.path).toBe("/repo/a");
  expect(tabDrag.slot).toBeNull(); // still beside its own place: no marker
  tabDrag.move(ev(345, 17));
  expect(tabDrag.slot).toBe(3);
  expect(tabDrag.dx).toBe(205);
  await tabDrag.up(ev(345, 17));
  expect(paths()).toEqual(["/repo/b", "/repo/c", "/repo/a"]);
  expect(release).toHaveBeenCalled();
  expect(tabDrag.path).toBeNull();
  // The click that follows the drag's pointerup must not select the tab.
  expect(tabDrag.consumeClick()).toBe(true);
  expect(tabDrag.consumeClick()).toBe(false);
});

it("a drag that produced no trailing click does not swallow the next real click", async () => {
  tabDrag.down(ev(140, 17), "/repo/a", el);
  tabDrag.move(ev(345, 17));
  escape!(); // cancelled; the pointer then comes up off the tab, so no click
  await tabDrag.up(ev(345, 400));
  tabDrag.down(ev(240, 17), "/repo/b", el); // a fresh press...
  await tabDrag.up(ev(240, 17));
  expect(tabDrag.consumeClick()).toBe(false); // ...whose click goes through
});

it("overshooting into the title bar still reorders", async () => {
  await drag("/repo/c", 340, [[330, -20], [100, -20]]);
  expect(paths()).toEqual(["/repo/c", "/repo/a", "/repo/b"]);
});

it("releasing elsewhere in the window cancels and the tab snaps back", async () => {
  await drag("/repo/a", 140, [[300, 17], [300, 400]]);
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c"]);
  expect(commands.tabDragProbe).not.toHaveBeenCalled();
  expect(commands.popOutRepo).not.toHaveBeenCalled();
});

it("Escape cancels mid-drag; the later pointerup does nothing", async () => {
  tabDrag.down(ev(140, 17), "/repo/a", el);
  tabDrag.move(ev(345, 17));
  expect(escape).toBeTypeOf("function");
  escape!();
  expect(tabDrag.path).toBeNull();
  expect(release).toHaveBeenCalled();
  await tabDrag.up(ev(345, 17));
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c"]);
});

it("hovering outside the window asks the other windows to show a marker, and clears it on return", async () => {
  tabDrag.down(ev(140, 17), "/repo/a", el);
  tabDrag.move(ev(140, -200));
  expect(tabDrag.zone).toBe("outside");
  expect(commands.tabDragProbe).toHaveBeenCalledWith(true);
  await Promise.resolve();
  tabDrag.move(ev(140, 17));
  expect(commands.tabDragEnd).toHaveBeenCalled();
  tabDrag.cancel();
});

it("dropped outside onto another window's tab bar: hands it over and drops it here", async () => {
  vi.mocked(commands.tabDragProbe).mockResolvedValue({ target: { port: 4242, clientX: 300 }, origin: { x: 1, y: 2 } });
  await drag("/repo/a", 140, [[140, -200]]);
  expect(commands.tabAdoptInto).toHaveBeenCalledWith(4242, "/repo/a", 300);
  expect(paths()).toEqual(["/repo/b", "/repo/c"]);
  expect(commands.popOutRepo).not.toHaveBeenCalled();
  expect(exit).not.toHaveBeenCalled();
});

it("keeps the tab when the other window does not accept it", async () => {
  vi.mocked(commands.tabDragProbe).mockResolvedValue({ target: { port: 4242, clientX: 300 }, origin: null });
  vi.mocked(commands.tabAdoptInto).mockResolvedValue(false);
  await drag("/repo/a", 140, [[140, -200]]);
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c"]);
  expect(bridge.tama.warn).toHaveBeenCalled();
});

it("handing over the window's last tab closes the window", async () => {
  ctrl.tabs = [{ path: "/repo/b", status: null, loading: false, error: null }];
  vi.mocked(commands.tabDragProbe).mockResolvedValue({ target: { port: 1, clientX: 0 }, origin: null });
  await drag("/repo/b", 140, [[140, -200]]);
  expect(exit).toHaveBeenCalledWith(0);
});

it("...unless a terminal is running here, which closing would kill: then it stays on the Dashboard", async () => {
  terminal.sessionId = "pty-1";
  ctrl.tabs = [{ path: "/repo/b", status: null, loading: false, error: null }];
  vi.mocked(commands.tabDragProbe).mockResolvedValue({ target: { port: 1, clientX: 0 }, origin: null });
  await drag("/repo/b", 140, [[140, -200]]);
  expect(exit).not.toHaveBeenCalled();
  expect(paths()).toEqual([]);
  expect(ctrl.dashboardActive).toBe(true);
});

it("dropped outside with no window underneath: pops out into a new window at the drop point", async () => {
  vi.mocked(commands.tabDragProbe).mockResolvedValue({ target: null, origin: { x: 500, y: 300 } });
  await drag("/repo/c", 340, [[340, 950]]);
  expect(commands.popOutRepo).toHaveBeenCalledWith("/repo/c", { x: 500, y: 300 });
  expect(paths()).toEqual(["/repo/a", "/repo/b"]);
});

it("the window's only tab is not popped out", async () => {
  ctrl.tabs = [{ path: "/repo/b", status: null, loading: false, error: null }];
  await drag("/repo/b", 140, [[140, 950]]);
  expect(commands.popOutRepo).not.toHaveBeenCalled();
  expect(paths()).toEqual(["/repo/b"]);
  expect(bridge.tama.say).toHaveBeenCalled();
});

it("as a drop TARGET: shows another window's hover marker and adopts its tab at the drop gap", async () => {
  const disconnect = tabDrag.connectWindow();
  await Promise.resolve();
  listeners.get("tab-drop-hint")!({ payload: 200 });
  expect(tabDrag.remoteSlot).toBe(1);
  listeners.get("tab-drop-hint")!({ payload: null });
  expect(tabDrag.remoteSlot).toBeNull();
  listeners.get("tab-adopt")!({ payload: { path: "/repo/z", clientX: 200 } });
  await vi.waitFor(() => expect(ctrl.activePath).toBe("/repo/z"));
  expect(paths()).toEqual(["/repo/a", "/repo/z", "/repo/b", "/repo/c"]);
  disconnect();
  expect(commands.setTabBarRect).toHaveBeenLastCalledWith(null);
});

it("outside Tauri (design mode) a drop outside the window is just a cancel", async () => {
  mockInTauri = false;
  await drag("/repo/a", 140, [[140, -200]]);
  expect(commands.tabDragProbe).not.toHaveBeenCalled();
  expect(paths()).toEqual(["/repo/a", "/repo/b", "/repo/c"]);
});
