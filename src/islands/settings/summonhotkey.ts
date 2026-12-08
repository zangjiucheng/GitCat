// The system-wide summon hotkey's chord grammar, as the Settings recorder sees
// it. The BACKEND is the authority (summon_hotkey.rs's canonical_chord rejects
// anything this lets through by mistake); this file mirrors its rules so the
// recorder can say what is wrong before a round trip, and spells a chord for
// display.
//
// A chord is `Ctrl+Alt+Shift+Super+<code>` with only the modifiers present, in
// that order, and the key as a KeyboardEvent.code name ("KeyG", "Digit1",
// "F5", "Space", "Slash"…). Physical keys, not glyphs: the OS hotkey APIs bind
// a key position, so a code is what will actually fire.
//
// Deliberately separate from src/keymap/chord.ts: that grammar describes
// in-page bindings (Mod = ⌘-or-Ctrl, glyph-matched letters, Shift-optional
// punctuation), none of which an OS-level registration can express.
import type { Platform } from "@/keymap/chord.ts";

export const DEFAULT_SUMMON_CHORD = "Ctrl+Alt+KeyG";

const PUNCT: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};
const NAMED: Record<string, string> = { Space: "Space", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" };

// Own keys only: `"toString" in PUNCT` is true.
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Keys that are only modifiers: pressing one alone keeps the recorder listening. */
const MODIFIER_CODES = new Set([
  "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight",
  "MetaLeft", "MetaRight", "OSLeft", "OSRight", "CapsLock", "Fn", "FnLock",
]);

export function isAllowedKey(code: string): boolean {
  if (/^Key[A-Z]$/.test(code) || /^Digit[0-9]$/.test(code)) return true;
  if (/^F([1-9]|1[0-9])$/.test(code)) return true;
  return own(PUNCT, code) || own(NAMED, code);
}

export type ChordProblem = "needs_modifier" | "unsupported_key";

export type RecordResult =
  /** Only a modifier so far — keep listening. */
  | { kind: "pending" }
  | { kind: "chord"; spec: string }
  | { kind: "invalid"; problem: ChordProblem };

type KeyLike = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

/** Turn one recorder keydown into a chord, a reason it can't be one, or "pending". */
export function chordFromEvent(e: KeyLike): RecordResult {
  if (MODIFIER_CODES.has(e.code) || !e.code) return { kind: "pending" };
  if (!isAllowedKey(e.code)) return { kind: "invalid", problem: "unsupported_key" };
  // Shift alone, or nothing, would take over ordinary typing in every app.
  if (!(e.ctrlKey || e.altKey || e.metaKey)) return { kind: "invalid", problem: "needs_modifier" };
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");
  parts.push(e.code);
  return { kind: "chord", spec: parts.join("+") };
}

function keyLabel(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  return own(PUNCT, code) ? PUNCT[code] : own(NAMED, code) ? NAMED[code] : code;
}

/**
 * Display a canonical chord: "⌃⌥G" on macOS (Apple's ⌃⌥⇧⌘ order), "Ctrl+Alt+G"
 * on Windows (Super is the Windows key), "Ctrl+Alt+G" / "Super+…" on Linux.
 */
export function formatSummonChord(spec: string, p: Platform): string {
  const tokens = spec.split("+");
  const key = tokens.pop() ?? "";
  const has = (m: string) => tokens.includes(m);
  const mac = p === "macos";
  const parts: string[] = [];
  if (has("Ctrl")) parts.push(mac ? "⌃" : "Ctrl");
  if (has("Alt")) parts.push(mac ? "⌥" : "Alt");
  if (has("Shift")) parts.push(mac ? "⇧" : "Shift");
  if (has("Super")) parts.push(mac ? "⌘" : p === "win" ? "Win" : "Super");
  parts.push(keyLabel(key));
  return mac ? parts.join("") : parts.join("+");
}
