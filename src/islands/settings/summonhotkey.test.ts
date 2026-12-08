import { describe, expect, it } from "vitest";
import { chordFromEvent, DEFAULT_SUMMON_CHORD, formatSummonChord, isAllowedKey } from "./summonhotkey.ts";

const key = (code: string, mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }> = {}) => ({
  code,
  ctrlKey: !!mods.ctrl,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
  metaKey: !!mods.meta,
});

describe("summon hotkey chords", () => {
  it("the default is Control+Option+G, spelled per platform", () => {
    expect(DEFAULT_SUMMON_CHORD).toBe("Ctrl+Alt+KeyG");
    expect(formatSummonChord(DEFAULT_SUMMON_CHORD, "macos")).toBe("⌃⌥G");
    expect(formatSummonChord(DEFAULT_SUMMON_CHORD, "win")).toBe("Ctrl+Alt+G");
    expect(formatSummonChord(DEFAULT_SUMMON_CHORD, "linux")).toBe("Ctrl+Alt+G");
  });

  it("formats every modifier in Apple's order and names Super per platform", () => {
    const all = "Ctrl+Alt+Shift+Super+Slash";
    expect(formatSummonChord(all, "macos")).toBe("⌃⌥⇧⌘/");
    expect(formatSummonChord(all, "win")).toBe("Ctrl+Alt+Shift+Win+/");
    expect(formatSummonChord(all, "linux")).toBe("Ctrl+Alt+Shift+Super+/");
    expect(formatSummonChord("Super+Space", "macos")).toBe("⌘Space");
    expect(formatSummonChord("Alt+Digit1", "win")).toBe("Alt+1");
    expect(formatSummonChord("Ctrl+ArrowUp", "linux")).toBe("Ctrl+↑");
    expect(formatSummonChord("Ctrl+F12", "macos")).toBe("⌃F12");
  });

  it("records a chord in canonical modifier order from the physical key", () => {
    expect(chordFromEvent(key("KeyG", { ctrl: true, alt: true }))).toEqual({ kind: "chord", spec: "Ctrl+Alt+KeyG" });
    expect(chordFromEvent(key("KeyK", { meta: true, shift: true, alt: true, ctrl: true }))).toEqual({
      kind: "chord",
      spec: "Ctrl+Alt+Shift+Super+KeyK",
    });
    expect(chordFromEvent(key("Space", { meta: true }))).toEqual({ kind: "chord", spec: "Super+Space" });
  });

  it("keeps listening while only modifiers are down", () => {
    for (const code of ["ControlLeft", "AltRight", "ShiftLeft", "MetaLeft", "OSRight", ""]) {
      expect(chordFromEvent(key(code, { ctrl: true }))).toEqual({ kind: "pending" });
    }
  });

  it("refuses a key with no Ctrl/Alt/Super, which would steal typing", () => {
    expect(chordFromEvent(key("KeyG"))).toEqual({ kind: "invalid", problem: "needs_modifier" });
    expect(chordFromEvent(key("KeyG", { shift: true }))).toEqual({ kind: "invalid", problem: "needs_modifier" });
  });

  it("refuses keys the OS backends cannot bind", () => {
    for (const code of ["Escape", "Enter", "Tab", "Backspace", "F20", "Numpad1", "IntlBackslash", "MediaPlayPause"]) {
      expect(chordFromEvent(key(code, { ctrl: true }))).toEqual({ kind: "invalid", problem: "unsupported_key" });
    }
  });

  it("allows the same key set as the backend's canonical_chord", () => {
    // Mirrors summon_hotkey.rs's is_allowed_key; the Rust test
    // every_key_we_accept_is_one_the_plugin_can_register pins the other side.
    const ok = [
      ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => `Key${c}`),
      ..."0123456789".split("").map((d) => `Digit${d}`),
      ...Array.from({ length: 19 }, (_, i) => `F${i + 1}`),
      "Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Comma", "Period", "Slash",
      "Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    ];
    for (const c of ok) expect(isAllowedKey(c), c).toBe(true);
    for (const c of ["KeyAB", "Digit10", "F0", "F05", "F20", "Escape", "toString", "constructor"]) expect(isAllowedKey(c), c).toBe(false);
  });
});
