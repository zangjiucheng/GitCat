// The Settings "Global hotkey" controller. Commands are mocked per case; the
// backend's own behaviour (ownership, re-registration) is tested in Rust.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/ipc/bindings", () => ({
  commands: {
    summonHotkeyGet: vi.fn(),
    summonHotkeySet: vi.fn(),
    summonHotkeyPause: vi.fn(),
  },
}));
let mockInTauri = true;
vi.mock("@/ipc/env", () => ({
  get IN_TAURI() {
    return mockInTauri;
  },
}));

import { commands } from "@/ipc/bindings";
import type { HotkeyStatus, SummonHotkeyConfig } from "@/ipc/bindings";
import { summonHotkeyCtrl as ctrl } from "./summonhotkey.svelte.ts";

const get = vi.mocked(commands.summonHotkeyGet);
const set = vi.mocked(commands.summonHotkeySet);
const pause = vi.mocked(commands.summonHotkeyPause);

const cfg = (c: Partial<SummonHotkeyConfig> = {}): SummonHotkeyConfig => ({ enabled: true, chord: "Ctrl+Alt+KeyG", ...c });
const st = (s: Partial<HotkeyStatus> = {}): HotkeyStatus => ({ state: "registered", chord: "Ctrl+Alt+KeyG", detail: null, ...s });

function keydown(code: string, mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }> = {}) {
  return {
    code,
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    shiftKey: !!mods.shift,
    metaKey: !!mods.meta,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockInTauri = true;
  pause.mockResolvedValue(st({ state: "paused" }));
  get.mockResolvedValue({ config: cfg(), status: st() });
  ctrl.cancelRecording();
  await ctrl.refresh();
  vi.clearAllMocks();
  pause.mockResolvedValue(st({ state: "paused" }));
});

describe("summon hotkey settings", () => {
  it("refresh shows the stored setting and the owner's status", async () => {
    get.mockResolvedValue({ config: cfg({ chord: "Ctrl+Shift+KeyH" }), status: st({ state: "conflict", detail: "taken" }) });
    await ctrl.refresh();
    expect(ctrl.config).toEqual(cfg({ chord: "Ctrl+Shift+KeyH" }));
    expect(ctrl.status?.state).toBe("conflict");
  });

  it("recording pauses the hotkey, and Escape-style cancel resumes it without saving", () => {
    ctrl.startRecording();
    expect(ctrl.recording).toBe(true);
    expect(pause).toHaveBeenCalledWith(true);
    ctrl.cancelRecording();
    expect(ctrl.recording).toBe(false);
    expect(pause).toHaveBeenLastCalledWith(false);
    expect(set).not.toHaveBeenCalled();
  });

  it("a recorded chord is saved enabled and the owner's result shown", async () => {
    set.mockResolvedValue({ status: "ok", data: { config: cfg({ chord: "Ctrl+Alt+KeyK" }), status: st({ chord: "Ctrl+Alt+KeyK" }) } });
    ctrl.startRecording();
    const e = keydown("KeyK", { ctrl: true, alt: true });
    await ctrl.onRecordKey(e);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith({ enabled: true, chord: "Ctrl+Alt+KeyK" });
    expect(ctrl.recording).toBe(false);
    expect(ctrl.config?.chord).toBe("Ctrl+Alt+KeyK");
    expect(ctrl.status?.state).toBe("registered");
  });

  it("modifier-only presses keep listening; a bare key explains itself and keeps listening", async () => {
    ctrl.startRecording();
    await ctrl.onRecordKey(keydown("ControlLeft", { ctrl: true }));
    expect(ctrl.recording).toBe(true);
    expect(ctrl.error).toBe("");
    await ctrl.onRecordKey(keydown("KeyG"));
    expect(ctrl.recording).toBe(true);
    expect(ctrl.error).not.toBe("");
    await ctrl.onRecordKey(keydown("Escape", { ctrl: true }));
    expect(ctrl.recording).toBe(true);
    expect(set).not.toHaveBeenCalled();
  });

  it("a conflict reported by the owner is surfaced, not swallowed", async () => {
    set.mockResolvedValue({
      status: "ok",
      data: { config: cfg({ chord: "Super+Space" }), status: st({ state: "conflict", chord: "Super+Space", detail: "already registered" }) },
    });
    ctrl.startRecording();
    await ctrl.onRecordKey(keydown("Space", { meta: true }));
    expect(ctrl.status).toEqual(st({ state: "conflict", chord: "Super+Space", detail: "already registered" }));
  });

  it("a refused save shows the backend's message and lifts the pause", async () => {
    set.mockResolvedValue({ status: "error", error: "i18n:err_misc.hotkey_invalid\u001fchord\u001fShift+KeyQ" });
    ctrl.startRecording();
    await ctrl.onRecordKey(keydown("KeyQ", { ctrl: true }));
    expect(ctrl.error).not.toBe("");
    expect(pause).toHaveBeenLastCalledWith(false);
    expect(ctrl.config?.chord).toBe("Ctrl+Alt+KeyG");
  });

  it("turning it off saves enabled:false with the chord kept", async () => {
    set.mockResolvedValue({ status: "ok", data: { config: cfg({ enabled: false }), status: st({ state: "off" }) } });
    await ctrl.setEnabled(false);
    expect(set).toHaveBeenCalledWith(cfg({ enabled: false }));
    expect(ctrl.status?.state).toBe("off");
  });

  it("reset puts the default chord back", async () => {
    get.mockResolvedValue({ config: cfg({ chord: "Ctrl+KeyJ" }), status: st({ chord: "Ctrl+KeyJ" }) });
    await ctrl.refresh();
    set.mockResolvedValue({ status: "ok", data: { config: cfg(), status: st() } });
    await ctrl.resetToDefault();
    expect(set).toHaveBeenCalledWith(cfg());
  });

  it("design mode never calls the backend", async () => {
    mockInTauri = false;
    await ctrl.refresh();
    ctrl.startRecording();
    await ctrl.onRecordKey(keydown("KeyM", { alt: true }));
    expect(ctrl.config?.chord).toBe("Alt+KeyM");
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
  });
});
