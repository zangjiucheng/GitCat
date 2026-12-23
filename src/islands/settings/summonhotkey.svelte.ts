// Settings' "Global hotkey" section — controller.
//
// The setting lives in the BACKEND (summon_hotkey.rs: `summon-hotkey.json` in
// the app config dir), not in `gitcat.settings` localStorage like the rest of
// this dialog: the window that registers the hotkey is whichever GitCat process
// owns it, which may not be this one, and separate processes do not reliably
// see each other's localStorage. Every save goes to Rust, which has the owner
// re-register and hands back the OWNER's result — so a chord another app
// already holds is reported here even when this window is not the owner.
//
// Recording pauses the hotkey (on the owner, wherever it is) so pressing the
// CURRENT chord records it instead of hiding the window mid-recording. The
// owner resumes by itself after a while if this window never says so.
import { commands } from "@/ipc/bindings";
import type { HotkeyStatus, SummonHotkeyConfig, SummonHotkeyInfo } from "@/ipc/bindings";
import { IN_TAURI } from "@/ipc/env";
import { be, t } from "@/i18n/i18n.svelte.ts";
import { chordFromEvent, DEFAULT_SUMMON_CHORD } from "./summonhotkey.ts";

type KeyLike = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "preventDefault" | "stopPropagation">;

class SummonHotkeyState {
  config = $state<SummonHotkeyConfig | null>(null);
  status = $state<HotkeyStatus | null>(null);
  /** The recorder field is listening for a chord. */
  recording = $state(false);
  busy = $state(false);
  /** A recorder hint or a save failure, already translated. */
  error = $state("");

  private apply(info: SummonHotkeyInfo): void {
    this.config = info.config;
    this.status = info.status;
  }

  async refresh(): Promise<void> {
    this.error = "";
    if (!IN_TAURI) {
      this.config = { enabled: true, chord: DEFAULT_SUMMON_CHORD };
      this.status = { state: "registered", chord: DEFAULT_SUMMON_CHORD, detail: null };
      return;
    }
    try {
      this.apply(await commands.summonHotkeyGet());
    } catch (e) {
      this.error = be(String(e));
    }
  }

  private async save(cfg: SummonHotkeyConfig): Promise<void> {
    if (!IN_TAURI) {
      this.config = cfg;
      this.status = { state: cfg.enabled ? "registered" : "off", chord: cfg.chord, detail: null };
      return;
    }
    this.busy = true;
    try {
      const res = await commands.summonHotkeySet(cfg);
      if (res.status === "ok") {
        this.apply(res.data);
      } else {
        this.error = be(res.error);
        // Nothing was stored, so nothing re-registered: lift a recording
        // pause now rather than leave it to the owner's own timeout.
        void commands.summonHotkeyPause(false).catch(() => {});
      }
    } catch (e) {
      this.error = be(String(e));
    } finally {
      this.busy = false;
    }
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (!this.config || this.busy) return;
    this.cancelRecording();
    this.error = "";
    await this.save({ ...this.config, enabled });
  }

  async resetToDefault(): Promise<void> {
    if (!this.config || this.busy) return;
    this.cancelRecording();
    this.error = "";
    await this.save({ ...this.config, chord: DEFAULT_SUMMON_CHORD });
  }

  startRecording(): void {
    if (this.recording || this.busy || !this.config) return;
    this.recording = true;
    this.error = "";
    if (IN_TAURI) void commands.summonHotkeyPause(true).catch(() => {});
  }

  /** Stop listening without saving (Escape, blur, closing Settings). */
  cancelRecording(): void {
    if (!this.recording) return;
    this.recording = false;
    if (IN_TAURI) void commands.summonHotkeyPause(false).catch(() => {});
  }

  /**
   * One keydown while recording. Modifier-only presses keep listening; an
   * unusable key says why and keeps listening; a usable chord is saved (which
   * re-registers it, ending the pause). Escape never reaches here — the
   * keymap dispatcher routes it to Settings' scope, which cancels recording
   * first (see Settings.svelte).
   */
  async onRecordKey(e: KeyLike): Promise<void> {
    if (!this.recording || !this.config) return;
    e.preventDefault();
    e.stopPropagation();
    const r = chordFromEvent(e);
    if (r.kind === "pending") return;
    if (r.kind === "invalid") {
      this.error = t(r.problem === "needs_modifier" ? "settings.hotkey_needs_modifier" : "settings.hotkey_unsupported_key");
      return;
    }
    this.recording = false;
    this.error = "";
    await this.save({ enabled: true, chord: r.spec });
  }
}

export const summonHotkeyCtrl = new SummonHotkeyState();
