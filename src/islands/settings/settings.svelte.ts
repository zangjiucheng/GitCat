// App Settings — controller (Svelte 5 runes singleton).
//
// Two very different kinds of "setting" live here, each following its own
// existing precedent rather than a made-up new one:
//
//   - Theme mode / cherry-pick record-origin / auto-check-updates / sound
//     effects / Tama visibility — simple client-only preferences nothing on
//     the Rust side ever needs to read or write (theme is pure CSS/DOM;
//     cherry-pick's recordOrigin arg is read straight from here at pick-time
//     by legacy/main.ts's cherryPick() — no live per-pick checkbox anymore,
//     this IS the only control now that it was moved out of the canvas
//     toolbar; auto-check is just a frontend gate around one setTimeout in
//     main.ts; sound effects gates src/legacy/sound.ts's own playTamaSound,
//     read fresh on every play the same way; Tama visibility toggles a CSS
//     class, see setTamaEnabled's own doc comment). These persist
//     to localStorage under one namespaced JSON blob — the same idiom
//     setupwizard.svelte.ts's own `gitcat.setupWizardDismissed` flag already
//     established — NOT a new Rust `tool_settings.rs`-style JSON-file
//     module, which would be pure overhead for three booleans nothing in
//     Rust ever needs. Each setter applies AND persists immediately (no
//     Save button here) — these are simple preferences, not a form needing
//     validation.
//
//   - Git identity — real per-repo `.git/config`, already fully implemented
//     (identity.rs's get_git_identity/set_git_identity) with its only
//     caller being the first-run setup wizard. This section just gives it a
//     second, always-reachable home — same repo-scoped `show(repo)` /
//     explicit-Save shape as setupwizard.svelte.ts's own identity step
//     (refreshIdentity/saveIdentity below are close copies of that file's
//     validate()/saveIdentity()), scoped to whatever repo is currently open
//     instead of a wizard's own one-time repoPath.

import { commands } from "../../ipc/bindings";
import * as bridge from "../../legacy/bridge";
import { IN_TAURI } from "../../ipc/env";
import { t, be } from "@/i18n/i18n.svelte.ts";
import { pluginsCtrl } from "../plugins/plugins.svelte.ts";
import { christmasSeason, themeBeforeWinter } from "../../legacy/season.ts";
import { BUILTIN_SKINS, builtinSkinById, isBuiltinSkinId, type BuiltinSkin } from "./builtinskins.ts";
import type { ConfigEntry, ConfigScope, GitIdentity, Plugin, RawConfigEntry } from "../../ipc/bindings";

export type ThemeMode = "system" | "light" | "dark" | "winter";

// "winter" is a warm Christmas theme with snowfall (see index.html's
// [data-theme="winter"] + legacy/winter.ts), offered only around Christmas
// (legacy/season.ts). Tama suggests it; it is never switched on by date alone.
export const THEME_MODES: ThemeMode[] = ["system", "light", "dark", "winter"];

export function isThemeMode(v: unknown): v is ThemeMode {
  return typeof v === "string" && (THEME_MODES as string[]).includes(v);
}

// ── Git config: curated fields ────────────────────────────────────────────
// A small, deliberately-not-exhaustive set of well-known keys with dedicated
// controls — the "Advanced" section below (any key, typed by hand) covers
// everything else. `core.autocrlf` is the flagship entry: a real,
// production-affecting bug this session (this machine's global
// core.autocrlf=true corrupting real git subprocess output, including
// GitCat's own — see git_config.rs's module doc) is what motivated this
// whole feature; being able to fix it from Settings, at whichever scope it's
// actually wrong at, is the point.
export interface CuratedConfigField {
  key: string;
  label: string;
  kind: "select" | "text";
  options?: { value: string; label: string }[];
  placeholder?: string;
}

export const CURATED_CONFIG_FIELDS: CuratedConfigField[] = [
  {
    key: "core.autocrlf",
    label: "Line endings (core.autocrlf)",
    kind: "select",
    options: [
      { value: "", label: "Not set (git default: false)" },
      { value: "false", label: "false — never convert" },
      { value: "true", label: "true — LF in the repo, CRLF in your working tree" },
      { value: "input", label: "input — CRLF → LF on commit, no conversion on checkout" },
    ],
  },
  {
    key: "pull.rebase",
    label: "Pull strategy (pull.rebase)",
    kind: "select",
    options: [
      { value: "", label: "Not set (git default: merge)" },
      { value: "false", label: "false — merge" },
      { value: "true", label: "true — rebase" },
      { value: "merges", label: "merges — rebase, preserving merge commits" },
    ],
  },
  { key: "core.editor", label: "Editor (core.editor)", kind: "text", placeholder: "e.g. code --wait" },
  { key: "init.defaultBranch", label: "Default branch name for new repos (init.defaultBranch)", kind: "text", placeholder: "e.g. main" },
];

const CURATED_CONFIG_KEYS = CURATED_CONFIG_FIELDS.map((f) => f.key);

// ── tabs ─────────────────────────────────────────────────────────────────
// The modal used to be one long scroll through 8 sections; splitting it into
// tabs groups them by what they actually act on: General (app-level prefs
// with no repo scope at all), Tama (her own visibility + sound controls),
// Git Identity (the one section with its own explicit Save button), and Git
// Config (curated fields + the Advanced raw editor — kept together since
// both read/write the exact same underlying config store via configScope).
export type SettingsTab = "general" | "tama" | "identity" | "gitconfig" | "ai";

export const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "tama", label: "Tama" },
  { id: "identity", label: "Git Identity" },
  { id: "gitconfig", label: "Git Config" },
  // LLM Resolver (ai_resolve.rs): provider, model and key, app-level.
  { id: "ai", label: "AI" },
];

// Safety-Manager snapshot auto-cleanup policy — see PersistedSettings below.
export type SnapshotRetentionMode = "off" | "count" | "age" | "hybrid";
// Which ref chip wins the front of a commit's ref labels when more than one
// can't all be shown (showAllCommitTags off — see that setting). "tag" is the
// backend's own order (a tag beats the branch); "branch" promotes the
// checked-out/local branch ahead of tags.
export type GraphLabelPriority = "tag" | "branch";
// Where ref labels sit relative to a commit's subject: "inline" draws them
// immediately before the subject text (Fork-style, and the default); "column"
// keeps this app's original resizable left column. See legacy/main.ts's
// graphLabelInline for what actually changes at draw time.
export type GraphLabelLayout = "inline" | "column";
// Which edge of the window the detail panel occupies. A layout preference,
// so it lives here rather than in the Rust config: nothing on the backend
// reads it. "right" is the original and stays the default, so an existing
// user's layout only moves if they choose to move it.
export type DetailPanelPlacement = "right" | "bottom";
// What the expand-diff icon (Detail.svelte's Maximize2 button) does by
// default: "modal" opens the existing near-fullscreen overlay IN this
// window (today's only behavior); "window" instead detaches straight into
// its own GitCat process via windows.rs's `open_diff_in_new_window` (see
// detail.svelte.ts's popOutDiff). Read fresh at the moment the button is
// clicked (detail.svelte.ts's expandOrPopOutDiff), not cached — same
// instant-apply, no-live-wiring idiom as autoFetchEnabled below. "modal" is
// the default so an existing user's click keeps doing exactly what it always
// did; the modal itself still carries its own explicit pop-out button
// regardless of this setting, so "window" just changes what the ONE-CLICK
// default is, never removes the other option.
export type DiffOpenMode = "modal" | "window";

// ── Tama customization (PER-54) ────────────────────────────────────────────
// PER-54: how lively Tama's idle animation + state-change timing feel.
// "default" is exactly today's behavior; the runtime (bridge.setTamaMotionPreset,
// in legacy/main.ts) owns what "calm"/"lively" actually change. Persisted +
// re-applied at boot (see applyPersistedTamaMotion).
export type TamaMotionPreset = "default" | "calm" | "lively";

// The motion presets offered in the Tama tab's dropdown.
export const TAMA_MOTION_PRESETS: { value: TamaMotionPreset; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "calm", label: "Calm" },
  { value: "lively", label: "Lively" },
];

// The 8 painted poses (TAMA_IMG's own keys — see legacy/main.ts) a moment can be
// remapped to. "" is the implicit "Default — use the built-in pose" option the
// template prepends per row; it never appears in this list.
export const TAMA_POSE_OPTIONS: { value: string; label: string }[] = [
  { value: "hero", label: "Hero" },
  { value: "curious", label: "Curious" },
  { value: "confident", label: "Confident" },
  { value: "thinking", label: "Thinking" },
  { value: "happy", label: "Happy" },
  { value: "alarm", label: "Alarm" },
  { value: "shocked", label: "Shocked" },
  { value: "sleep", label: "Sleep" },
];

// The curated, human-labelled subset of TamaMascot.STATES (legacy/main.ts) the
// expression remapper exposes — deliberately NOT all 12 raw FSM states (sleep/
// hint/confused/curious are internal-feeling and left out). Each `state` is a
// real key usable in a tamaPoseOverrides map (the mascot resolves
// overrides[state] ?? POSE[state]); `pose` is that state's BUILT-IN default,
// surfaced in the "Default (…)" option so a user sees what they're overriding.
export interface TamaMomentField {
  state: string;
  label: string;
  pose: string;
  hint: string;
}
export const TAMA_MOMENT_FIELDS: TamaMomentField[] = [
  { state: "idle", label: "Idle", pose: "curious", hint: "Resting — nothing is happening" },
  { state: "thinking", label: "Thinking", pose: "thinking", hint: "A long operation is running" },
  { state: "syncing", label: "Working / Sync", pose: "thinking", hint: "Fetching, pulling, or pushing" },
  { state: "warn", label: "Caution", pose: "shocked", hint: "A heads-up before a risky action" },
  { state: "danger", label: "Danger", pose: "alarm", hint: "About to do something destructive" },
  { state: "celebrate", label: "Celebrate", pose: "happy", hint: "An operation just succeeded" },
  { state: "rescue", label: "Rescue", pose: "confident", hint: "An undo or recovery just happened" },
  { state: "greeting", label: "Greeting", pose: "hero", hint: "No repository open" },
];

// The display label for a pose key (used by the "Default (…)" option). Falls
// back to the raw key for an unlisted one. Pure + exported for unit testing.
export function tamaPoseLabel(key: string): string {
  return TAMA_POSE_OPTIONS.find((o) => o.value === key)?.label ?? key;
}

export interface PersistedSettings {
  themeMode: ThemeMode;
  cherryPickRecordOriginDefault: boolean;
  autoCheckUpdates: boolean;
  // Opt into the NIGHTLY update channel (unstable daily builds with verbose
  // logging). Default OFF. When on, updaterCtrl.check() points at the nightly
  // endpoint; turning it back off lets the next check install the latest STABLE
  // even though its version is lower than the running nightly (see updater.rs's
  // version_comparator). Read fresh at check time, not cached.
  useNightlyChannel: boolean;
  // Whether Tama's synthesized sound effects (see src/legacy/sound.ts) play
  // on her more significant state changes (warn/danger/celebrate/hint-ish —
  // see sound.ts's own STATE_SOUND map). Read fresh on every play, not
  // cached, so toggling this mid-session takes effect immediately with no
  // extra wiring — same idiom cherryPickRecordOriginDefault's own read
  // already established.
  soundEffectsEnabled: boolean;
  // 0-1 master volume for the above, applied to sound.ts's own shared
  // GainNode fresh on every play (same "no extra wiring for a mid-session
  // change" idiom). A SEPARATE control from the enabled toggle, not a
  // replacement for it — "on but quieter" and "off" are different states a
  // user reaches for independently (see Settings.svelte's own slider).
  soundEffectsVolume: number;
  // Whether the main graph's canvas draws EVERY ref chip on a commit that
  // has more than one (e.g. two tags pushed to the same sha), or just the
  // first one — legacy/main.ts's original, still-default behavior. Off by
  // default: a commit with several tags growing a correspondingly wider chip
  // row is a real layout change existing users haven't opted into, unlike
  // the other toggles here which don't affect the graph's own rendering.
  showAllCommitTags: boolean;
  // Which kind of ref wins the front of a commit's ref labels when it can't
  // show them all (and thus which one the "+N" cycle starts from). "tag"
  // keeps the app's original tag-first order; "branch" puts the branch first.
  graphLabelPriority: GraphLabelPriority;
  // Where ref labels are drawn: inline before the subject (this app's
  // default) or in the resizable left column (this app's original layout).
  // Inline is the default because the label column reserves roughly 14% of
  // the canvas width that sits empty on most rows, and Fork/GitKraken/Tower
  // all label inline too; existing users who prefer the column can restore it
  // with one Settings select. A deliberate, user-confirmed spec decision —
  // not an unexamined leftover default.
  graphLabelLayout: GraphLabelLayout;
  detailPanelPlacement: DetailPanelPlacement;
  diffOpenMode: DiffOpenMode;
  // Periodically `git fetch --all --prune` while a repo is open, so
  // ahead/behind counts and incoming remote changes stay current without a
  // manual Pull. Off by default — unlike autoCheckUpdates (checking GitHub
  // for a GitCat release, the same lightweight thing every launch), this
  // touches the user's OWN git remotes/credentials on a recurring timer;
  // that's meaningfully more surprising to have silently on by default than
  // an app-update check, so it's opt-in.
  autoFetchEnabled: boolean;
  // Whole minutes between auto-fetch attempts while enabled — see
  // AUTO_FETCH_INTERVAL_OPTIONS below for the exact choices offered.
  autoFetchIntervalMinutes: number;
  // Optional background `git maintenance run --auto` while the app sits IDLE —
  // keeps the object database tidy (commit-graph, gc, incremental-repack) so
  // everyday reads stay fast, without the user running it by hand. Off by
  // default and even lighter-touch than auto-fetch: `--auto` means git only does
  // work that's actually due, it touches no remote/credential, and it never
  // changes history or the working tree. The idle gate + timer live in main.ts.
  autoMaintenanceEnabled: boolean;
  // Safety-Manager snapshot retention. Every history-changing op pins a backup
  // ref under refs/gitgui/backup/*; with no cleanup they accumulate forever.
  // The mode picks the auto-prune policy, run on repo-open:
  //   "off"    — keep everything (default: opt-in cleanup, no existing user
  //              silently loses snapshots on update).
  //   "count"  — keep the newest `snapshotRetentionCount`.
  //   "age"    — keep those newer than `snapshotRetentionDays` days.
  //   "hybrid" — keep a snapshot if it's among the newest count OR newer than
  //              the age cutoff (the safe union; a busy day is never truncated).
  // The single most-recent snapshot is never pruned regardless (backend floor),
  // so "undo my last action" always survives cleanup.
  snapshotRetentionMode: SnapshotRetentionMode;
  snapshotRetentionCount: number;
  snapshotRetentionDays: number;
  // "Serious work" mode: hides Tama's decorative portraits everywhere she
  // appears (the nook's animated sprite, the Detail empty-state hero image,
  // every modal header's small portrait, the undo "cheer" popover's image —
  // see index.html's own `.tama-off` rule) and swaps the Detail hero card's
  // playful greeting for plain, functional text. Deliberately does NOT hide
  // the nook's `.toast-line`/`.telemetry` text — that's the app's only
  // inline status/error-message surface (there's no separate toast system),
  // so turning Tama off must never silently remove messages like "Open a
  // repository first" along with the character. On by default: this is a
  // personality trait of the app, not a bug users need to opt out of a
  // regression for.
  tamaEnabled: boolean;
  tamaVisits: boolean;
  // PER-47/PER-53: id of the Tama look currently active, or null for the default
  // painted portraits. Broadened in PER-53 to hold EITHER a "builtin:*" character
  // id (Momo/Sora — see builtinskins.ts) OR an installed plugin's id; the field
  // name is kept for back-compat (an existing persisted plugin id still round-
  // trips unchanged). Persisted here (not a separate localStorage key) so it
  // round-trips with every other client-only pref and is re-applied at boot (see
  // applyPersistedTamaSkin). A built-in applies synchronously; a plugin id only
  // ever becomes the persisted value AFTER it loads successfully once, so a
  // boot-apply of a stored plugin id can still fail (plugin later removed/
  // disabled) — that path falls back to the default portraits silently.
  tamaSkinPluginId: string | null;
  // PER-54: Tama motion preset — how lively her idle animation + state-change
  // timing feel. "default" is exactly today's behavior; "calm"/"lively" are the
  // runtime's to define (bridge.setTamaMotionPreset). Re-applied at boot (see
  // applyPersistedTamaMotion). Default "default" — no behavior change until a
  // user picks otherwise.
  tamaMotionPreset: TamaMotionPreset;
  // PER-54: per-moment expression remap — a map of FSM-state -> pose key that
  // overlays TamaMascot.POSE (the mascot resolves overrides[state] ?? POSE[state]).
  // An empty map (the default) means "no overrides, use the built-in poses". Only
  // a curated subset of states is user-editable (see TAMA_MOMENT_FIELDS); an
  // unlisted key persisted by a hand-edit still round-trips harmlessly.
  tamaPoseOverrides: Record<string, string>;
}

const STORAGE_KEY = "gitcat.settings";

// Auto-fetch interval choices shown in Settings — a plain array (not
// free-typed) since a background timer firing at an arbitrary user-typed
// value (e.g. "0" or a negative number) needs validating anyway; a fixed
// list sidesteps that entirely. 15 min default: frequent enough to feel
// "current" without fetching so often it'd be indistinguishable from every
// other git client's own background chatter.
export const AUTO_FETCH_INTERVAL_OPTIONS = [5, 10, 15, 30, 60] as const;

// Exactly today's hardcoded behavior (forced dark, unchecked record-origin,
// auto-update-check always on, sounds on at full volume) — existing users
// see no behavior change until they actually open Settings and change
// something. soundEffectsVolume specifically defaults to 1 (not some
// "nicer-sounding" lower number) for that exact reason: every tone in
// sound.ts had no master-gain multiplier at all before this setting
// existed, so anything below 1 here would quietly make every sound quieter
// than it used to be for users who never touch this slider.
export const DEFAULTS: PersistedSettings = {
  themeMode: "dark",
  cherryPickRecordOriginDefault: false,
  autoCheckUpdates: true,
  useNightlyChannel: false,
  soundEffectsEnabled: true,
  soundEffectsVolume: 1,
  showAllCommitTags: false,
  graphLabelPriority: "tag",
  graphLabelLayout: "inline",
  detailPanelPlacement: "right",
  diffOpenMode: "modal",
  autoFetchEnabled: false,
  autoFetchIntervalMinutes: 15,
  autoMaintenanceEnabled: false,
  snapshotRetentionMode: "off",
  snapshotRetentionCount: 25,
  snapshotRetentionDays: 14,
  tamaEnabled: true,
  tamaVisits: true,
  tamaSkinPluginId: null,
  tamaMotionPreset: "default",
  tamaPoseOverrides: {},
};

// Both loadSettings() (below) and setSoundEffectsVolume() need the same 0-1
// clamp — a single private helper instead of two hand-rolled copies of the
// same math, so a future fix only has one call site to find.
function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export function loadSettings(): PersistedSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const merged = raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
    // Defensive clamp at the READ boundary, not just in the setter below: a
    // hand-edited (or otherwise corrupted) localStorage blob could carry a
    // non-numeric or out-of-range soundEffectsVolume straight through to
    // sound.ts's own AudioParam assignment, which THROWS on a non-finite
    // value (assigning NaN to a real GainNode's .value is a spec violation,
    // not a silent no-op) — every consumer of loadSettings() should be able
    // to trust this field is always a valid finite 0-1 number, not just the
    // one call site (the volume slider) that happens to go through the setter.
    if (!isThemeMode(merged.themeMode)) merged.themeMode = DEFAULTS.themeMode;
    // Out of season the easter egg is dormant: go back to the theme it replaced.
    if (merged.themeMode === "winter" && !christmasSeason()) merged.themeMode = themeBeforeWinter();
    merged.soundEffectsVolume = Number.isFinite(merged.soundEffectsVolume) ? clamp01(merged.soundEffectsVolume) : DEFAULTS.soundEffectsVolume;
    // Same read-boundary discipline: a corrupt blob whose tamaPoseOverrides is a
    // non-plain-object (string/array/null) would survive the shallow spread — coerce
    // it back to {} so every consumer can trust the field's shape.
    if (typeof merged.tamaPoseOverrides !== "object" || merged.tamaPoseOverrides === null || Array.isArray(merged.tamaPoseOverrides)) {
      merged.tamaPoseOverrides = { ...DEFAULTS.tamaPoseOverrides };
    }
    return merged;
  } catch {
    return { ...DEFAULTS }; // storage disabled (e.g. private mode) or corrupt JSON — fall back quietly
  }
}

export function saveSettings(partial: Partial<PersistedSettings>): PersistedSettings {
  const next = { ...loadSettings(), ...partial };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore — see loadSettings()
  }
  return next;
}

// ── Backend-owned safety settings ───────────────────────────────────────────
// The settings that decide what the Safety Manager keeps live in the backend's
// safety-settings.json (safety_settings.rs), so a process with no webview —
// 2.0's headless `gitcat --mcp` — applies the same policy. localStorage keeps
// a copy so boot stays synchronous; the backend's file wins once it exists,
// and the first run with this code migrates what localStorage already had.
type SafetyKeys = Pick<PersistedSettings, "snapshotRetentionMode" | "snapshotRetentionCount" | "snapshotRetentionDays">;

function safetyOf(s: PersistedSettings): SafetyKeys {
  return {
    snapshotRetentionMode: s.snapshotRetentionMode,
    snapshotRetentionCount: s.snapshotRetentionCount,
    snapshotRetentionDays: s.snapshotRetentionDays,
  };
}

// Write the current safety keys through to the backend. Fire-and-forget, like
// every other settings write: a failure leaves the local copy, and the next
// change (or the next boot's sync) tries again.
async function pushSafetySettings(): Promise<void> {
  if (!IN_TAURI) return;
  try {
    const r = await commands.safetySettingsSet(safetyOf(loadSettings()));
    if (r?.status === "error") console.error("saving safety settings failed", r.error);
  } catch (e) {
    console.error("saving safety settings failed", e);
  }
}

// Run once at boot (main.ts). Never throws.
export async function syncSafetySettings(): Promise<void> {
  if (!IN_TAURI) return;
  try {
    const state = await commands.safetySettingsGet();
    if (!state.stored) {
      await commands.safetySettingsSet(safetyOf(loadSettings()));
      return;
    }
    const b = state.settings;
    const keys: SafetyKeys = {
      snapshotRetentionMode: b.snapshotRetentionMode as SnapshotRetentionMode,
      snapshotRetentionCount: b.snapshotRetentionCount,
      snapshotRetentionDays: b.snapshotRetentionDays,
    };
    saveSettings(keys);
    Object.assign(settingsCtrl, keys);
  } catch (e) {
    console.error("safety settings sync failed", e);
  }
}

// Prune Safety-Manager snapshots per the user's configured retention policy.
// Called from legacy/main.ts's openRepo (once per repo-open), the same
// "IN_TAURI-gated, fire-and-forget" model main.ts's auto-fetch loop uses — so
// flipping the policy in Settings takes effect on the next repo-open with no
// extra wiring. The backend reads the policy from its own store (see above),
// so it is right even before this window's boot sync has finished, and "off"
// prunes nothing there. Deliberately silent and best-effort: cleaning stale
// backup refs is background upkeep, never worth a toast or blocking the open,
// and a failure just retries next time.
export async function pruneSnapshotsPerPolicy(repo: string): Promise<void> {
  if (!IN_TAURI || !repo) return;
  try {
    await commands.pruneSnapshotsPerPolicy(repo);
  } catch (e) {
    console.error("snapshot prune failed", e);
  }
}

// ── Tama skin picker (PER-47) ───────────────────────────────────────────────
// A plugin MAY ship an alternate look for Tama by declaring a `tama` field in
// its manifest. loadPluginSkin(pluginId) returns a TamaSkin { poses, copy };
// poses overlay the built-in portraits via bridge.applyTamaSkin. Everything the
// picker needs sits here (plus the SettingsState methods below) so the sibling
// plugincommands controller and legacy/main.ts stay untouched.

// A plugin OFFERS a Tama skin when its manifest declares a (truthy) `tama`
// field. Read defensively via a cast — the exact shape of `tama` is the
// backend's business (a manifest-relative path or an inline block); the picker
// only ever needs to know it EXISTS. Pure + exported for unit testing.
export function hasTamaSkin(p: Plugin): boolean {
  return !!(p as { tama?: unknown }).tama;
}

// A skin MAY ship optional copy/voice lines (TamaSkin.copy). The picker surfaces
// ONE as a courtesy confirmation when a skin is applied interactively — this is
// the only use of `copy`, and it never reaches a safety-critical pose (say() is
// just the nook toast, same trust level as PER-46's plugin reactions). Prefers a
// well-known key, else the first line; capped like every other plugin-sourced
// string; null when the skin ships no copy. Pure + exported for unit testing.
export function pickSkinCopyLine(copy: Record<string, string> | null | undefined): string | null {
  if (!copy) return null;
  const line = copy.applied ?? copy.greeting ?? copy.hero ?? Object.values(copy)[0];
  return line ? line.slice(0, 160) : null;
}

// Re-apply the persisted Tama skin at boot — called ONCE from legacy/main.ts's
// startup (see its own `void applyPersistedTamaSkin()`). Silent by contract: a
// skin whose plugin was removed/disabled, or whose load fails for any reason,
// falls back to the built-in poses with no error surfaced. Mirrors
// pruneSnapshotsPerPolicy's own "read settings fresh, IN_TAURI-gated,
// fire-and-forget" boot shape; never rejects.
export async function applyPersistedTamaSkin(): Promise<void> {
  const id = loadSettings().tamaSkinPluginId;
  if (!id) return;
  // A built-in character (Momo/Sora) is pure frontend — its poses are bundled
  // asset URLs and its voice pitch a plain number, so it applies SYNCHRONOUSLY
  // with no backend round-trip, and works even in design mode (!IN_TAURI).
  const builtin = builtinSkinById(id);
  if (builtin) {
    bridge.applyTamaSkin(builtin.poses, builtin.voicePitch);
    return;
  }
  // A "builtin:*" id we don't recognise (persisted by a newer/older build) —
  // stay on the default portraits rather than trying to load it as a plugin.
  // Nothing is applied yet at boot, so returning leaves the default in place.
  if (isBuiltinSkinId(id)) return;
  // Otherwise it's a plugin id: async, backend-gated, silent fail-safe.
  if (!IN_TAURI) return;
  try {
    const res = await commands.loadPluginSkin(id);
    if (res.status === "ok") {
      bridge.applyTamaSkin(res.data.poses ?? {}, res.data.voicePitch ?? undefined);
    } else {
      bridge.clearTamaSkin();
    }
  } catch {
    bridge.clearTamaSkin(); // stays on the default portraits — silent per contract
  }
}

// Re-apply the persisted Tama motion preset + expression overrides at boot —
// called ONCE from legacy/main.ts's startup, right beside applyPersistedTamaSkin.
// Unlike that skin boot path (plugin-backed, backend-gated, async), these are
// pure frontend: a timing preset and a pose-key map, handed straight to the
// mascot via the bridge setters. So this runs UNCONDITIONALLY — design mode
// included (!IN_TAURI) — and synchronously. Calling with the defaults
// ("default" + {}) is a harmless baseline no-op by the setters' own contract
// ("default" restores current behavior; {} = no overrides = the built-in poses).
export function applyPersistedTamaMotion(): void {
  const s = loadSettings();
  bridge.setTamaMotionPreset(s.tamaMotionPreset);
  bridge.setTamaPoseOverrides(s.tamaPoseOverrides ?? {});
}

// Canned identity for design-mode (!IN_TAURI), same spirit as setupwizard's
// own DEMO_IDENTITY. local:false so the browser preview also demos the
// "using your global identity" messaging (see Settings.svelte), not just
// the plain-filled-in-fields case.
const DEMO_IDENTITY: GitIdentity = { name: "Demo User", email: "demo@example.com", configured: true, local: false };

/**
 * The persisted prefs, read ONCE at module init, so the `$state` fields below
 * can start out holding what is actually saved rather than `DEFAULTS`.
 *
 * They used to seed only inside `show()`, which meant that from boot until the
 * user first opened the Settings dialog the store disagreed with the DOM: the
 * boot sequence (legacy/main.ts) reads `loadSettings()` directly and applies
 * the saved values to the document, while anything reading the store got the
 * default. For `detailPanelPlacement` that was visible breakage, not just
 * untidiness — `detailPanelCtrl.changesSplitAxis` derives the "changes" tab's
 * split axis from this field, so a user whose saved placement was "bottom"
 * booted with CSS laying the two panes out in a row while Svelte rendered the
 * stacked-axis splitter for them: a 0px-wide, undraggable divider, a pane
 * given a height where it needed a width, and pane sizes loaded from the wrong
 * storage key. Opening and closing Settings silently repaired it.
 *
 * Seeded for every app-level pref, not just that one field: the desync was a
 * property of *when* the seed ran, not of which field it ran for, and the same
 * shape was already reachable through `tamaEnabled` (Detail.svelte's hero
 * bubble reads it directly). `show()` still re-reads storage on every open —
 * this only fixes the window before the first open.
 *
 * Read at init rather than lazily per field so every field sees ONE consistent
 * snapshot, and so a storage failure is handled once (loadSettings falls back
 * to DEFAULTS internally).
 */
const BOOT = loadSettings();

class SettingsState {
  open = $state(false);
  activeTab = $state<SettingsTab>("general");
  focusTarget = $state<"appearance" | null>(null);

  setActiveTab(tab: SettingsTab): void {
    this.activeTab = tab;
  }

  focusAppearance(): void {
    this.activeTab = "general";
    this.focusTarget = "appearance";
  }

  clearFocusTarget(): void {
    this.focusTarget = null;
  }

  // ── Command line: "Install 'gitcat' command in PATH" (macOS only) ────────
  // Writes a `code`-style launcher via install_cli_shim (see cli_shim.rs). The
  // view gates the whole section on IS_MAC; these fields just carry the
  // button's in-flight + result state so the outcome shows inline right below
  // it (the ⌘K twin of this action toasts via Tama instead).
  cliInstalling = $state(false);
  cliInstallOk = $state("");
  cliInstallError = $state("");

  async installCliCommand(): Promise<void> {
    if (this.cliInstalling) return;
    this.cliInstalling = true;
    this.cliInstallOk = "";
    this.cliInstallError = "";
    try {
      const res = await commands.installCliShim();
      if (res.status === "ok") {
        this.cliInstallOk = t("settings.cli_ok", { path: res.data });
      } else {
        this.cliInstallError = be(res.error) || t("settings.cli_err");
      }
    } catch (e) {
      this.cliInstallError = t("settings.cli_err_e", { e: String(e) });
    } finally {
      this.cliInstalling = false;
    }
  }

  // ── app-level prefs (instant-apply, no Save button) ─────────────────────
  themeMode = $state<ThemeMode>(BOOT.themeMode);
  // Whether the theme picker lists winter — refreshed on every open.
  winterAvailable = $state(christmasSeason() !== null);
  cherryPickRecordOriginDefault = $state(BOOT.cherryPickRecordOriginDefault);
  autoCheckUpdates = $state(BOOT.autoCheckUpdates);
  useNightlyChannel = $state(BOOT.useNightlyChannel);
  soundEffectsEnabled = $state(BOOT.soundEffectsEnabled);
  soundEffectsVolume = $state(BOOT.soundEffectsVolume);
  showAllCommitTags = $state(BOOT.showAllCommitTags);
  graphLabelPriority = $state<GraphLabelPriority>(BOOT.graphLabelPriority);
  graphLabelLayout = $state<GraphLabelLayout>(BOOT.graphLabelLayout);
  detailPanelPlacement = $state<DetailPanelPlacement>(BOOT.detailPanelPlacement);
  diffOpenMode = $state<DiffOpenMode>(BOOT.diffOpenMode);
  autoFetchEnabled = $state(BOOT.autoFetchEnabled);
  autoFetchIntervalMinutes = $state(BOOT.autoFetchIntervalMinutes);
  autoMaintenanceEnabled = $state(BOOT.autoMaintenanceEnabled);
  snapshotRetentionMode = $state<SnapshotRetentionMode>(BOOT.snapshotRetentionMode);
  snapshotRetentionCount = $state(BOOT.snapshotRetentionCount);
  snapshotRetentionDays = $state(BOOT.snapshotRetentionDays);
  tamaEnabled = $state(BOOT.tamaEnabled);
  tamaVisits = $state(BOOT.tamaVisits);

  // ── Tama motion + expression remap (PER-54) — app-level, pure frontend ────
  // The motion preset drives her idle-animation liveliness + state-change timing
  // (bridge.setTamaMotionPreset); the override map remaps which of the 8 poses
  // shows for a given moment (bridge.setTamaPoseOverrides). Both seed from
  // localStorage in show() and re-apply at boot (applyPersistedTamaMotion). The
  // override map is copied on seed/write (never mutated in place) so each $state
  // reassignment is actually observed.
  tamaMotionPreset = $state<TamaMotionPreset>(BOOT.tamaMotionPreset);
  tamaPoseOverrides = $state<Record<string, string>>({ ...BOOT.tamaPoseOverrides });

  // ── Tama skin picker (PER-47) — app-level, NOT repo-scoped ──────────────
  // The active skin's plugin id (null = built-in). Seeded from localStorage in
  // show(); the picker's <select> binds to it. tamaSkinBusy disables the
  // control while a load is in flight; tamaSkinError surfaces an interactive
  // load failure (the boot path stays silent — see applyPersistedTamaSkin).
  tamaSkinPluginId = $state<string | null>(BOOT.tamaSkinPluginId);
  tamaSkinBusy = $state(false);
  tamaSkinError = $state("");

  // The bundled Tama characters (Momo/Sora) the picker always offers, between
  // "Default" and any plugin-provided skins. A plain constant list — no fetch,
  // no gating — surfaced through the controller so the template reads it the same
  // way it reads skinnablePlugins.
  get builtinSkins(): BuiltinSkin[] {
    return BUILTIN_SKINS;
  }

  // Enabled plugins that ship a Tama skin — the plugin entries the picker offers
  // after "Default" and the built-in characters. Reads the plugin registry from
  // pluginsCtrl (its single owner since the Plugins tab became its own view);
  // show() below kicks a pluginsCtrl.refreshPlugins() so this is fresh on open.
  get skinnablePlugins(): Plugin[] {
    return pluginsCtrl.plugins.filter((p) => p.enabled !== false && hasTamaSkin(p));
  }

  // ── git identity section (repo-scoped, explicit Save) ───────────────────
  // Unlike remotes.svelte.ts's own plain (non-$state) `repo` field — which
  // this was originally modeled on — this ONE needs `$state`: Remotes never
  // renders `.repo` in its template (only uses it internally for IPC calls),
  // so its non-reactivity is invisible there. Settings.svelte DOES render
  // `{#if !settingsCtrl.repo}` directly — without `$state` that block's
  // fine-grained reactive effect only ever evaluates once, at this
  // always-mounted component's FIRST-EVER render (repo === "" at boot,
  // before any show() call), and never again — permanently freezing the
  // Git Identity section on "no repository open" even after a real repo
  // opens and show() reassigns this field.
  repo = $state("");
  identity = $state<GitIdentity | null>(null);
  nameInput = $state("");
  emailInput = $state("");
  identityLoading = $state(false);
  identitySaving = $state(false);
  identityError = $state("");

  get canSaveIdentity(): boolean {
    return this.nameInput.trim().length > 0 && this.emailInput.trim().length > 0 && !this.identitySaving;
  }

  // ── git config section (repo-scoped, instant-apply per field) ───────────
  // Unlike Git Identity's paired name+email (one atomic form, one Save
  // button), git config is a bag of independent settings — closer in shape
  // to the app-level prefs above (instant-apply on change/blur, no batched
  // Save) than to Identity's form. `configEntries` holds BOTH local and
  // global for every curated key at once (see git_config.rs's ConfigEntry),
  // so flipping `configScope` between "local"/"global" is a pure re-render —
  // no re-fetch needed, only the Advanced list (which is scope-specific on
  // the backend) re-fetches on a scope change.
  configScope = $state<ConfigScope>("local");
  configEntries = $state<Record<string, ConfigEntry>>({});
  configLoading = $state(false);
  configError = $state("");
  savingConfigKey = $state<string | null>(null);
  configFieldErrors = $state<Record<string, string>>({});

  advancedOpen = $state(false);
  advancedEntries = $state<RawConfigEntry[]>([]);
  advancedLoading = $state(false);
  advancedError = $state("");
  newAdvancedKey = $state("");
  newAdvancedValue = $state("");
  advancedFilter = $state("");

  // Client-side only — advancedEntries is already fully loaded for the
  // current scope (see refreshAdvanced below), so there's no reason to
  // round-trip to Rust just to narrow a list already sitting in memory.
  get filteredAdvancedEntries(): RawConfigEntry[] {
    const q = this.advancedFilter.trim().toLowerCase();
    if (!q) return this.advancedEntries;
    return this.advancedEntries.filter((e) => e.key.toLowerCase().includes(q) || e.value.toLowerCase().includes(q));
  }

  // Copies a listed row into the add/update form below — addAdvancedEntry()
  // already doubles as "add" AND "update" (see its own doc comment), this
  // just removes the "must remember to retype the exact key" gotcha. No IPC
  // call here — nothing is written until the existing Set button is pressed.
  editAdvancedEntry(entry: RawConfigEntry): void {
    this.newAdvancedKey = entry.key;
    this.newAdvancedValue = entry.value;
  }

  // What a curated field's control should show right now: this scope's own
  // raw value if it has one, else "" (both select and text controls use ""
  // as their "not set at this scope" state).
  configFieldValue(key: string): string {
    const e = this.configEntries[key];
    if (!e) return "";
    return (this.configScope === "local" ? e.local : e.global) ?? "";
  }

  // A short caption for when what's actually IN EFFECT differs from what
  // this scope's own control is showing — e.g. editing Global while a Local
  // override shadows it, or editing a blank field while the OTHER scope
  // supplies the real effective value. `null` when there's nothing worth
  // flagging (the editing scope's own value already IS the effective one,
  // or nothing is set anywhere).
  effectiveConfigHint(key: string): string | null {
    const e = this.configEntries[key];
    if (!e || e.effective === null) return null;
    const editing = this.configScope === "local" ? e.local : e.global;
    if (editing === e.effective) return null;
    const source = e.local !== null ? "this repository" : "global";
    return `Currently in effect: ${e.effective} (from ${source})`;
  }

  setConfigScope(scope: ConfigScope): void {
    this.configScope = scope;
    if (this.advancedOpen) void this.refreshAdvanced();
  }

  async refreshConfig(): Promise<void> {
    if (!this.repo) {
      this.configEntries = {};
      return;
    }
    this.configError = "";
    if (!IN_TAURI) {
      // Demo state with a couple of plausible-looking values so the section
      // isn't just a wall of blanks in browser preview — same spirit as
      // DEMO_IDENTITY above, not meant to be realistic beyond "not empty".
      this.configEntries = {
        "core.autocrlf": { key: "core.autocrlf", local: null, global: "true", effective: "true" },
        "pull.rebase": { key: "pull.rebase", local: null, global: null, effective: null },
        "core.editor": { key: "core.editor", local: null, global: null, effective: null },
        "init.defaultBranch": { key: "init.defaultBranch", local: null, global: "main", effective: "main" },
      };
      return;
    }
    this.configLoading = true;
    try {
      const res = await commands.getGitConfigValues(this.repo, CURATED_CONFIG_KEYS);
      if (res.status === "ok") {
        const map: Record<string, ConfigEntry> = {};
        for (const e of res.data) map[e.key] = e;
        this.configEntries = map;
      } else {
        this.configError = be(res.error) || "Could not read this repository's git configuration.";
      }
    } catch (e) {
      this.configError = "Could not read this repository's git configuration — " + e;
    } finally {
      this.configLoading = false;
    }
  }

  // Re-reads just ONE key after a successful write — cheaper than reloading
  // every curated field, and keeps `configEntries[key]`'s local/global pair
  // (not just the scope just written) in sync in case the effective value
  // moved for a reason other than this write (there isn't one today, but
  // there's no reason to assume only the written scope could have changed).
  private async refreshConfigKey(key: string): Promise<void> {
    if (!this.repo) return;
    try {
      const res = await commands.getGitConfigValues(this.repo, [key]);
      if (res.status === "ok" && res.data[0]) {
        this.configEntries = { ...this.configEntries, [key]: res.data[0] };
      }
    } catch {
      // Best-effort refresh only — the write itself already succeeded
      // (callers only reach this after res.ok), so a failed re-read just
      // means the UI shows a stale value until the section next reopens,
      // not worth surfacing as a fresh error on top of a successful write.
    }
  }

  // `value: null` unsets the key at the current scope. Skips a no-op write
  // when the control's value didn't actually change from what's already at
  // this scope — avoids a pointless round trip firing on every blur.
  async setConfigField(key: string, value: string | null): Promise<void> {
    if (!this.repo) return;
    const current = this.configEntries[key] ? (this.configScope === "local" ? this.configEntries[key].local : this.configEntries[key].global) : null;
    if ((current ?? null) === (value ?? null)) return;
    if (!IN_TAURI) {
      bridge.tama.say(`This is where ${key} would save (demo).`);
      return;
    }
    this.savingConfigKey = key;
    this.configFieldErrors = { ...this.configFieldErrors, [key]: "" };
    try {
      const res = await commands.setGitConfigValue(this.repo, key, value, this.configScope);
      if (res.ok) {
        await this.refreshConfigKey(key);
      } else {
        this.configFieldErrors = { ...this.configFieldErrors, [key]: be(res.message) };
      }
    } catch (e) {
      this.configFieldErrors = { ...this.configFieldErrors, [key]: "Could not save — " + e };
    } finally {
      this.savingConfigKey = null;
    }
  }

  async openAdvanced(): Promise<void> {
    this.advancedOpen = true;
    this.advancedFilter = "";
    await this.refreshAdvanced();
  }

  closeAdvanced(): void {
    this.advancedOpen = false;
  }

  async refreshAdvanced(): Promise<void> {
    if (!this.repo) return;
    this.advancedError = "";
    if (!IN_TAURI) {
      this.advancedEntries = [];
      return;
    }
    this.advancedLoading = true;
    try {
      const res = await commands.listGitConfigEntries(this.repo, this.configScope);
      if (res.status === "ok") {
        this.advancedEntries = res.data;
      } else {
        this.advancedError = be(res.error) || "Could not list this repository's git configuration.";
      }
    } catch (e) {
      this.advancedError = "Could not list this repository's git configuration — " + e;
    } finally {
      this.advancedLoading = false;
    }
  }

  async removeAdvancedEntry(key: string): Promise<void> {
    if (!this.repo) return;
    this.savingConfigKey = key;
    try {
      const res = await commands.setGitConfigValue(this.repo, key, null, this.configScope);
      if (res.ok) {
        await this.refreshAdvanced();
      } else {
        this.advancedError = be(res.message);
      }
    } catch (e) {
      this.advancedError = "Could not remove — " + e;
    } finally {
      this.savingConfigKey = null;
    }
  }

  // Doubles as "add" AND "update": typing an EXISTING single-valued key's
  // name just overwrites it (plain `git config key value`, no `--add`) —
  // there's no separate inline-edit control for a listed row, this is it.
  async addAdvancedEntry(): Promise<void> {
    if (!this.repo) return;
    const key = this.newAdvancedKey.trim();
    if (!key) return;
    const value = this.newAdvancedValue.trim();
    this.savingConfigKey = key;
    this.advancedError = "";
    try {
      const res = await commands.setGitConfigValue(this.repo, key, value, this.configScope);
      if (res.ok) {
        this.newAdvancedKey = "";
        this.newAdvancedValue = "";
        await this.refreshAdvanced();
      } else {
        this.advancedError = be(res.message);
      }
    } catch (e) {
      this.advancedError = "Could not save — " + e;
    } finally {
      this.savingConfigKey = null;
    }
  }

  // Entry point (Tools menu / ⌘K). Always re-seeds app-level fields from
  // localStorage and re-fetches identity — same "never trust stale state
  // across a reopen" discipline as every other on-demand modal.
  show(repo: string | null): void {
    this.activeTab = "general";
    const s = loadSettings();
    this.themeMode = s.themeMode;
    this.winterAvailable = christmasSeason() !== null;
    this.cherryPickRecordOriginDefault = s.cherryPickRecordOriginDefault;
    this.autoCheckUpdates = s.autoCheckUpdates;
    this.useNightlyChannel = s.useNightlyChannel;
    this.soundEffectsEnabled = s.soundEffectsEnabled;
    this.soundEffectsVolume = s.soundEffectsVolume;
    this.showAllCommitTags = s.showAllCommitTags;
    this.graphLabelPriority = s.graphLabelPriority;
    this.graphLabelLayout = s.graphLabelLayout;
    this.detailPanelPlacement = s.detailPanelPlacement;
    this.diffOpenMode = s.diffOpenMode;
    this.autoFetchEnabled = s.autoFetchEnabled;
    this.autoFetchIntervalMinutes = s.autoFetchIntervalMinutes;
    this.autoMaintenanceEnabled = s.autoMaintenanceEnabled;
    this.snapshotRetentionMode = s.snapshotRetentionMode;
    this.snapshotRetentionCount = s.snapshotRetentionCount;
    this.snapshotRetentionDays = s.snapshotRetentionDays;
    this.tamaEnabled = s.tamaEnabled;
    this.tamaVisits = s.tamaVisits;
    this.tamaSkinPluginId = s.tamaSkinPluginId;
    this.tamaSkinError = "";
    this.tamaMotionPreset = s.tamaMotionPreset;
    this.tamaPoseOverrides = { ...s.tamaPoseOverrides };
    this.repo = repo ?? "";
    this.identityError = "";
    this.configError = "";
    this.advancedOpen = false; // collapsed by default on every reopen — not a state worth persisting across sessions
    this.open = true;
    if (this.repo) {
      void this.refreshIdentity();
      void this.refreshConfig();
    } else {
      this.identity = null;
      this.configEntries = {};
    }
    // The Tama skin picker offers every enabled skin-shipping plugin (see
    // skinnablePlugins). pluginsCtrl owns the registry now, so refresh it here on
    // every open — app-level (not repo-scoped), same as it did as our own tab.
    void pluginsCtrl.refreshPlugins();
  }

  close(): void {
    if (this.identitySaving) return; // mid-save — same guard as every other modal's Close
    this.open = false;
    this.focusTarget = null;
  }

  setThemeMode(mode: ThemeMode): void {
    this.themeMode = mode;
    // Applies to the DOM AND persists — see legacy/main.ts. The winter
    // Tama notice lives in applyTheme (single choke point, boot-suppressed,
    // temporary only) so every entry path notices exactly once.
    bridge.applyThemeMode(mode);
  }

  setCherryPickRecordOriginDefault(v: boolean): void {
    this.cherryPickRecordOriginDefault = v;
    saveSettings({ cherryPickRecordOriginDefault: v });
  }

  setAutoCheckUpdates(v: boolean): void {
    this.autoCheckUpdates = v;
    saveSettings({ autoCheckUpdates: v });
  }

  setUseNightlyChannel(v: boolean): void {
    this.useNightlyChannel = v;
    saveSettings({ useNightlyChannel: v });
  }

  setSoundEffectsEnabled(v: boolean): void {
    this.soundEffectsEnabled = v;
    saveSettings({ soundEffectsEnabled: v });
  }

  // Clamped defensively even though the slider's own min/max already keeps
  // the UI itself in range — loadSettings() applies the SAME clamp01() on
  // every read too, so this isn't the only thing standing between a bad
  // value and sound.ts's own AudioParam assignment, just the write-side half.
  setSoundEffectsVolume(v: number): void {
    this.soundEffectsVolume = clamp01(v);
    saveSettings({ soundEffectsVolume: this.soundEffectsVolume });
  }

  setShowAllCommitTags(v: boolean): void {
    this.showAllCommitTags = v;
    saveSettings({ showAllCommitTags: v });
    bridge.setGraphShowAllTags(v); // applies to the canvas immediately — see legacy/main.ts
  }

  setGraphLabelPriority(v: GraphLabelPriority): void {
    this.graphLabelPriority = v;
    saveSettings({ graphLabelPriority: v });
    bridge.setGraphLabelPriority(v); // reorders the graph's ref labels live — see legacy/main.ts
  }

  setGraphLabelLayout(v: GraphLabelLayout): void {
    this.graphLabelLayout = v;
    saveSettings({ graphLabelLayout: v });
    bridge.setGraphLabelLayout(v); // flips the canvas layout live — see legacy/main.ts
  }

  setDetailPanelPlacement(v: DetailPanelPlacement): void {
    this.detailPanelPlacement = v;
    saveSettings({ detailPanelPlacement: v });
    bridge.setDetailPanelPlacement(v); // moves the panel live — see legacy/main.ts
  }

  // No bridge call: nothing needs to react live (unlike detailPanelPlacement's
  // CSS move above) — detail.svelte.ts's expandOrPopOutDiff reads this fresh
  // at the moment the expand-diff button is actually clicked.
  setDiffOpenMode(v: DiffOpenMode): void {
    this.diffOpenMode = v;
    saveSettings({ diffOpenMode: v });
  }

  // The background timer itself lives in main.ts (mirrors the existing
  // dashboard-status poll there) and reads these two via loadSettings() on
  // its own tick — no bridge call needed here, just persist like every
  // other instant-apply preference.
  setAutoFetchEnabled(v: boolean): void {
    this.autoFetchEnabled = v;
    saveSettings({ autoFetchEnabled: v });
  }

  setAutoFetchIntervalMinutes(v: number): void {
    this.autoFetchIntervalMinutes = v;
    saveSettings({ autoFetchIntervalMinutes: v });
  }

  setAutoMaintenanceEnabled(v: boolean): void {
    this.autoMaintenanceEnabled = v;
    saveSettings({ autoMaintenanceEnabled: v });
  }

  setSnapshotRetentionMode(v: SnapshotRetentionMode): void {
    this.snapshotRetentionMode = v;
    saveSettings({ snapshotRetentionMode: v });
    void pushSafetySettings();
  }

  // Count/days are clamped to a whole number >= 1 here (not just via the
  // input's `min`): a hand-edited localStorage blob, or a blur on an emptied
  // field (which yields 0/NaN), could otherwise persist a value the backend
  // would read as "keep nothing". Anything non-finite falls to 1, same floor
  // as 0/negative — the safety floor still spares the newest either way.
  setSnapshotRetentionCount(v: number): void {
    const n = Number.isFinite(v) ? Math.max(1, Math.floor(v)) : 1;
    this.snapshotRetentionCount = n;
    saveSettings({ snapshotRetentionCount: n });
    void pushSafetySettings();
  }

  setSnapshotRetentionDays(v: number): void {
    const n = Number.isFinite(v) ? Math.max(1, Math.floor(v)) : 1;
    this.snapshotRetentionDays = n;
    saveSettings({ snapshotRetentionDays: n });
    void pushSafetySettings();
  }

  setTamaVisits(v: boolean): void {
    this.tamaVisits = v;
    saveSettings({ tamaVisits: v });
  }

  setTamaEnabled(v: boolean): void {
    this.tamaEnabled = v;
    saveSettings({ tamaEnabled: v });
    bridge.setTamaEnabled(v); // applies the .tama-off class immediately — see legacy/main.ts
  }

  // ── Tama motion preset + expression remap (PER-54) ──────────────────────
  // Both persist like every other instant-apply pref AND hand the new value to
  // the runtime via a bridge setter. The bridge setters are pure frontend/DOM
  // (a timing knob + a pose-key lookup), so they fire in design mode too — no
  // IN_TAURI gate here, unlike the plugin-backed skin picker below.
  setTamaMotionPreset(v: TamaMotionPreset): void {
    this.tamaMotionPreset = v;
    saveSettings({ tamaMotionPreset: v });
    bridge.setTamaMotionPreset(v); // adjusts idle/timing behavior live — see legacy/main.ts
  }

  // What a moment's <select> currently shows: its override pose, or "" (the
  // "Default" option — i.e. fall back to the built-in POSE[state]).
  tamaPoseOverride(state: string): string {
    return this.tamaPoseOverrides[state] ?? "";
  }

  // Whether ANY override is set — gates the "Reset expressions" button.
  get hasTamaPoseOverrides(): boolean {
    return Object.keys(this.tamaPoseOverrides).length > 0;
  }

  // A moment row's onchange. pose === "" (the "Default" option) REMOVES the
  // override so that state resolves to POSE[state] again; any pose key SETS it.
  // Rebuilds the map (never mutates in place) so the $state assignment is seen,
  // persists the whole map, and hands it to the runtime.
  setTamaPoseOverride(state: string, pose: string): void {
    const next = { ...this.tamaPoseOverrides };
    if (pose) next[state] = pose;
    else delete next[state];
    this.tamaPoseOverrides = next;
    saveSettings({ tamaPoseOverrides: next });
    bridge.setTamaPoseOverrides(next); // remaps the resolved poses live — see legacy/main.ts
  }

  // "Reset expressions" — drop every override back to the built-in poses.
  resetTamaPoseOverrides(): void {
    this.tamaPoseOverrides = {};
    saveSettings({ tamaPoseOverrides: {} });
    bridge.setTamaPoseOverrides({});
  }

  // The skin picker's onchange. Three kinds of selection:
  //   - `null`/"" -> Default: clear the overlay (poses AND voice pitch) and
  //     forget the persisted choice.
  //   - a "builtin:*" id (Momo/Sora) -> apply its bundled poses + voicePitch
  //     SYNCHRONOUSLY (no backend), persist immediately, and surface its greeting
  //     once. Works in design mode too — a built-in is pure frontend.
  //   - a plugin id -> load the plugin's skin from the backend and overlay its
  //     poses + voicePitch. The id is PERSISTED only AFTER a successful load, so a
  //     broken plugin skin never becomes the boot-applied one; an interactive
  //     failure reverts the selection to Default and surfaces tamaSkinError
  //     (unlike the silent boot path). Design mode (!IN_TAURI) has no backend to
  //     load a plugin skin from — it persists + demos with a toast, no real overlay.
  async setTamaSkin(id: string | null): Promise<void> {
    const chosen = id || null;
    this.tamaSkinError = "";
    if (!chosen) {
      this.tamaSkinPluginId = null;
      saveSettings({ tamaSkinPluginId: null });
      bridge.clearTamaSkin();
      return;
    }
    // Built-in character — pure frontend, applies at once (poses + voice pitch),
    // no backend and no busy spinner.
    const builtin = builtinSkinById(chosen);
    if (builtin) {
      this.tamaSkinPluginId = builtin.id;
      bridge.applyTamaSkin(builtin.poses, builtin.voicePitch);
      saveSettings({ tamaSkinPluginId: builtin.id });
      const line = pickSkinCopyLine(builtin.copy);
      if (line) bridge.tama.say(line);
      return;
    }
    // A "builtin:*" id we don't recognise — coerce to Default rather than trying
    // to load it as a plugin (a plugin id can never carry the "builtin:" prefix).
    if (isBuiltinSkinId(chosen)) {
      this.tamaSkinPluginId = null;
      saveSettings({ tamaSkinPluginId: null });
      bridge.clearTamaSkin();
      return;
    }
    // Otherwise it's a plugin id. Reflect the choice in the control right away;
    // only persist after the load resolves so a failed one doesn't linger as the
    // stored value.
    this.tamaSkinPluginId = chosen;
    if (!IN_TAURI) {
      saveSettings({ tamaSkinPluginId: chosen });
      bridge.tama.say(`This is where the "${chosen}" Tama skin would load (demo).`);
      return;
    }
    this.tamaSkinBusy = true;
    try {
      const res = await commands.loadPluginSkin(chosen);
      if (res.status === "ok") {
        bridge.applyTamaSkin(res.data.poses ?? {}, res.data.voicePitch ?? undefined);
        saveSettings({ tamaSkinPluginId: chosen });
        const line = pickSkinCopyLine(res.data.copy as Record<string, string>);
        if (line) bridge.tama.say(line);
      } else {
        this.tamaSkinPluginId = null;
        saveSettings({ tamaSkinPluginId: null });
        bridge.clearTamaSkin();
        this.tamaSkinError = be(res.error) || "Could not load that Tama skin.";
      }
    } catch (e) {
      this.tamaSkinPluginId = null;
      saveSettings({ tamaSkinPluginId: null });
      bridge.clearTamaSkin();
      this.tamaSkinError = "Could not load that Tama skin — " + e;
    } finally {
      this.tamaSkinBusy = false;
    }
  }

  async refreshIdentity(): Promise<void> {
    if (!this.repo) {
      this.identity = null;
      return;
    }
    this.identityError = "";
    if (!IN_TAURI) {
      this.identity = { ...DEMO_IDENTITY };
      this.nameInput = DEMO_IDENTITY.name ?? "";
      this.emailInput = DEMO_IDENTITY.email ?? "";
      return;
    }
    this.identityLoading = true;
    try {
      const r = await commands.getGitIdentity(this.repo);
      if (r.status === "ok") {
        this.identity = r.data;
        this.nameInput = r.data.name ?? "";
        this.emailInput = r.data.email ?? "";
      } else {
        this.identity = null;
        this.identityError = be(r.error) || "Could not read this repository's git identity.";
      }
    } catch (e) {
      // getGitIdentity's binding rethrows on a real Error rejection (only a
      // non-Error rejection becomes a {status:"error"} Result) — same nuance
      // setupwizard.svelte.ts's own validate() already guards against.
      this.identity = null;
      this.identityError = "Could not read this repository's git identity — " + e;
    } finally {
      this.identityLoading = false;
    }
  }

  async saveIdentity(): Promise<void> {
    if (!this.canSaveIdentity || !this.repo) return;
    this.identitySaving = true;
    this.identityError = "";
    try {
      const name = this.nameInput.trim();
      const email = this.emailInput.trim();
      if (!IN_TAURI) {
        this.identity = { name, email, configured: true, local: true };
        bridge.tama.say("This is where this repository's git identity would save (demo).");
        return;
      }
      const res = await commands.setGitIdentity(this.repo, name, email);
      if (res.ok) {
        this.identity = { name, email, configured: true, local: true };
        bridge.tama.say("Git identity updated.");
      } else {
        this.identityError = be(res.message) || "Could not update this repository's git identity.";
      }
    } catch (e) {
      this.identityError = "Could not update this repository's git identity — " + e;
    } finally {
      this.identitySaving = false;
    }
  }
}

export const settingsCtrl = new SettingsState();
