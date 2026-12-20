import { painted } from "../../tama/painted";

// The original portraits remain available alongside installed plugin skins.
// The 8 painted poses every Tama look provides — the same keys as legacy/main.ts's
// TAMA_IMG. A skin maps each to an image URL; any pose it omits falls back to the
// built-in painted art (see tamaPose).
export type TamaPoseKey = "hero" | "curious" | "confident" | "thinking" | "happy" | "alarm" | "shocked" | "sleep";

export interface BuiltinSkin {
  // The "builtin:*" prefix keeps a built-in id distinct from any plugin id in the
  // shared tamaSkinPluginId persistence (a plugin id can never start with
  // "builtin:" — plugin ids match ^[a-z0-9][a-z0-9-]*$, no colon), so the picker
  // and the boot-apply path can tell the two sources apart from the id alone.
  id: `builtin:${string}`;
  name: string;
  poses: Record<TamaPoseKey, string>;
  // Multiplier fed to sound.ts's setVoicePitch (clamped there to [0.5, 2.0]).
  voicePitch: number;
  // Optional greeting line, surfaced once when the character is applied.
  copy?: Record<string, string>;
}

export const BUILTIN_SKINS: BuiltinSkin[] = [
  { id: "builtin:classic", name: "Tama 2D", poses: painted, voicePitch: 1 },
];

// Fast lookup by id for the picker's setTamaSkin / the boot-apply path. A built-in
// id that isn't found returns undefined and the caller falls back to Default — the
// same silent fail-safe the plugin path uses for a removed plugin.
export function builtinSkinById(id: string | null | undefined): BuiltinSkin | undefined {
  if (!id) return undefined;
  return BUILTIN_SKINS.find((s) => s.id === id);
}

// Whether a persisted/selected id names a built-in character (vs a plugin id or
// Default). Cheap prefix check — see BuiltinSkin.id's own note on why the prefix
// is unambiguous.
export function isBuiltinSkinId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith("builtin:");
}
