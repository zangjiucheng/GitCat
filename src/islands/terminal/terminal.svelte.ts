// Built-in terminal — controller (Svelte 5 runes singleton).
//
// Tools-menu/⌘K/CmdOrCtrl+` "Open Terminal", now a real PTY-backed shell
// embedded in GitCat's own UI (a bottom drawer, see Terminal.svelte) —
// fronts terminal.rs's terminal_spawn/terminal_write/terminal_resize/
// terminal_kill/list_wsl_distros, replacing the old openterminal.svelte.ts,
// which just shelled out to the OS's own Terminal app (no controller state
// needed there beyond a `busy` re-entrancy guard; this one owns a real
// session's whole lifecycle instead).
//
// `onData` is a plain (non-reactive) callback field, not `$state` — it's an
// imperative hook Terminal.svelte's own onMount registers so decoded PTY
// bytes reach its xterm.js instance directly, without this controller ever
// touching a DOM/terminal-emulation library itself (every other controller
// in this codebase stays that way; xterm.js is inherently DOM-bound, so the
// component alone owns the actual `Terminal` instance).
//
// Toggling for the SAME repo just shows/hides the drawer (`open`) without
// touching the underlying shell — closing it is a deliberate act via the ×
// button (`closeSession`), not a side effect of hiding the drawer, so a
// long-running command left in the terminal survives being tucked away.
// Switching to a DIFFERENT repo (or picking a different shell via
// `setShell`) tears the old session down first — a stale shell still `cd`'d
// into whatever the terminal used to be pointed at would just be confusing
// to land back on. The shell exiting on its own closes the drawer outright
// instead (`handleExit`) — see its own doc comment for why that is not the
// same code path as an explicit repo/shell switch.

import { commands } from "../../ipc/bindings";
import * as bridge from "../../legacy/bridge";
import { IN_TAURI } from "../../ipc/env";
import { t, be } from "@/i18n/i18n.svelte.ts";

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

class TerminalState {
  open = $state(false);
  repo = $state("");
  sessionId = $state<string | null>(null);
  busy = $state(false);

  // The shell picker's current choice: `null` is "Default" — auto-detect
  // exactly like before this existed (a WSL-hosted repo gets its own
  // distro's shell, cd'd into the repo; anything else gets the native
  // shell). Any other value is a specific WSL distro name, forced
  // regardless of which distro (if any) the repo itself lives in — see
  // terminal.rs's `pty_command_for` own doc comment for exactly what
  // happens when that doesn't match the repo's own distro. One global
  // choice, not per-repo: the drawer itself is a single global feature, the
  // same way `open`/`busy` already are.
  shell = $state<string | null>(null);
  // Every registered WSL distro, fetched once and cached — empty (not an
  // error) on a machine with no WSL install at all, in which case the
  // picker has nothing to offer beyond Default and Terminal.svelte hides it.
  distros = $state<string[]>([]);
  private distrosRequested = false;

  onData: ((bytes: Uint8Array) => void) | null = null;
  private onReset: (() => void) | null = null;
  private generation = 0;
  private starting = false;
  private earlyOutput: { id: string; bytes: Uint8Array }[] = [];
  private earlyExits = new Set<string>();

  // Output that arrived before the view existed to receive it.
  //
  // `onData` is set by Terminal.svelte's onMount, and since #82 that mount is
  // deferred to the first open — so there is now a real window between "the
  // shell is spawned and talking" and "there is an xterm to talk to". Without
  // this the `?.` in the output listener would swallow the shell's own prompt
  // on the very first open, silently, which is the exact class of gap
  // armListeners() was written to avoid from the other direction.
  //
  // Capped: a process that floods before the chunk lands must not grow this
  // without bound. The realistic window is one chunk read off local disk, so
  // the cap is generous and dropping the OLDEST is the right trade — the tail
  // is what the user is about to look at.
  private pendingOutput: Uint8Array[] = [];
  private static readonly MAX_PENDING_CHUNKS = 256;

  /**
   * Attach the view's writer, flushing anything that arrived before it existed.
   * Called by Terminal.svelte once it mounts; nothing else should assign
   * `onData` directly, or the buffered bytes are stranded.
   */
  attachOutput(sink: (bytes: Uint8Array) => void, reset: () => void = () => {}): void {
    this.onData = sink;
    this.onReset = reset;
    reset();
    const queued = this.pendingOutput;
    this.pendingOutput = [];
    for (const bytes of queued) sink(bytes);
  }

  detachOutput(): void {
    this.onData = null;
    this.onReset = null;
  }

  /** Route one chunk of PTY output to the view, or hold it until there is one. */
  private emitOutput(bytes: Uint8Array): void {
    if (this.onData) {
      this.onData(bytes);
      return;
    }
    if (this.pendingOutput.length >= TerminalState.MAX_PENDING_CHUNKS) this.pendingOutput.shift();
    this.pendingOutput.push(bytes);
  }

  private unlistenOutput: (() => void) | null = null;
  private unlistenExit: (() => void) | null = null;

  // Entry point (Tools menu / ⌘K / CmdOrCtrl+`).
  async toggle(repo: string): Promise<void> {
    if (this.busy) return;
    if (!repo) {
      bridge.tama.warn(t("terminal.open_repo_first"));
      return;
    }
    if (this.sessionId && this.repo === repo) {
      this.open = !this.open;
      return;
    }
    if (this.sessionId) await this.endSession();
    await this.spawnFor(repo);
  }

  /** Fetch the WSL distro list once (idempotent) — Terminal.svelte's onMount calls this. */
  async loadDistros(): Promise<void> {
    if (this.distrosRequested || !IN_TAURI) return;
    this.distrosRequested = true;
    try {
      this.distros = await commands.listWslDistros();
    } catch (e) {
      console.error(e);
    }
  }

  // The shell picker's own action: change the choice and, if a session is
  // already live, restart it under the new choice for the SAME repo — same
  // end-then-respawn shape `toggle()`'s own repo-switch branch uses.
  async setShell(shell: string | null): Promise<void> {
    if (this.busy) return;
    this.shell = shell;
    if (!this.sessionId) return;
    const repo = this.repo;
    await this.endSession();
    await this.spawnFor(repo);
  }

  // Tucks the drawer away without ending the shell — see this file's own
  // header doc for why hide and close are deliberately different actions.
  hide(): void {
    this.open = false;
  }

  async closeSession(): Promise<void> {
    await this.endSession();
    this.open = false;
  }

  async write(data: string): Promise<void> {
    if (!this.sessionId || !IN_TAURI) return;
    try {
      const res = await commands.terminalWrite(this.sessionId, data);
      if (res.status === "error") console.error(res.error);
    } catch (e) {
      console.error(e);
    }
  }

  async resize(cols: number, rows: number): Promise<void> {
    if (!this.sessionId || !IN_TAURI) return;
    try {
      const res = await commands.terminalResize(this.sessionId, cols, rows);
      if (res.status === "error") console.error(res.error);
    } catch (e) {
      console.error(e);
    }
  }

  private async spawnFor(repo: string): Promise<void> {
    this.repo = repo;
    this.open = true;
    if (!IN_TAURI) return; // demo mode: drawer shows a static preview, no real shell
    this.busy = true;
    const generation = ++this.generation;
    this.stopListening();
    this.pendingOutput = [];
    this.earlyOutput = [];
    this.earlyExits.clear();
    // Reset before any new bytes are delivered, never from a later view effect.
    this.onReset?.();
    try {
      await this.armListeners(generation);
      if (generation !== this.generation) return;
      this.starting = true;
      const res = await commands.terminalSpawn(repo, this.shell);
      if (generation !== this.generation) {
        if (res.status === "ok") await commands.terminalKill(res.data);
        return;
      }
      if (res.status === "error") {
        this.stopListening();
        bridge.tama.warn(be(res.error) || t("terminal.err_open"));
        this.open = false;
        return;
      }
      this.sessionId = res.data;
      this.starting = false;
      const early = this.earlyOutput;
      this.earlyOutput = [];
      for (const chunk of early) {
        if (chunk.id === res.data) this.emitOutput(chunk.bytes);
      }
      if (this.earlyExits.has(res.data)) this.handleExit();
      this.earlyExits.clear();
    } catch (e) {
      if (generation !== this.generation) return;
      this.stopListening();
      bridge.tama.warn(t("terminal.err_open_e", { e: String(e) }));
      this.open = false;
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.starting = false;
        this.earlyOutput = [];
        this.earlyExits.clear();
      }
    }
  }

  private async endSession(): Promise<void> {
    ++this.generation;
    this.busy = false;
    this.starting = false;
    this.pendingOutput = [];
    this.earlyOutput = [];
    this.earlyExits.clear();
    this.stopListening();
    const id = this.sessionId;
    this.sessionId = null;
    if (id && IN_TAURI) {
      try {
        const res = await commands.terminalKill(id);
        if (res.status === "error") console.error(res.error);
      } catch (e) {
        console.error(e);
      }
    }
  }

  // Both subscriptions must be acknowledged before spawning. The backend can
  // emit the first screen (or EOF) before terminalSpawn returns its id, so hold
  // a bounded set of early events and select only the returned session's data.
  private async armListeners(generation: number): Promise<void> {
    const w = window as unknown as { __TAURI__?: { event: { listen: (name: string, handler: (e: { payload: any }) => void) => Promise<() => void> } } };
    if (!w.__TAURI__) throw new Error("Terminal event API unavailable");
    const listeners = await Promise.allSettled([
      w.__TAURI__.event.listen("terminal-output", (e: { payload: { id: string; data: string } }) => {
        if (generation !== this.generation) return;
        if (this.starting) {
          if (this.earlyOutput.length >= TerminalState.MAX_PENDING_CHUNKS) this.earlyOutput.shift();
          this.earlyOutput.push({ id: e.payload.id, bytes: base64ToBytes(e.payload.data) });
        } else if (e.payload.id === this.sessionId) this.emitOutput(base64ToBytes(e.payload.data));
      }),
      w.__TAURI__.event.listen("terminal-exit", (e: { payload: { id: string } }) => {
        if (generation !== this.generation) return;
        if (this.starting) {
          if (this.earlyExits.size < TerminalState.MAX_PENDING_CHUNKS) this.earlyExits.add(e.payload.id);
        } else if (e.payload.id === this.sessionId) this.handleExit();
      }),
    ]);
    if (generation !== this.generation || listeners.some((l) => l.status === "rejected")) {
      for (const listener of listeners) if (listener.status === "fulfilled") listener.value();
      const failed = listeners.find((l) => l.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      return;
    }
    this.unlistenOutput = (listeners[0] as PromiseFulfilledResult<() => void>).value;
    this.unlistenExit = (listeners[1] as PromiseFulfilledResult<() => void>).value;
  }

  // The shell process ended on its own (not via closeSession()'s deliberate
  // kill) — the drawer closes right along with it rather than sticking
  // around showing a dead, unresponsive prompt. terminal.rs's own reader
  // thread already removed the (now-dead) session from its registry once it
  // saw EOF, so there is nothing left here to tell the backend to clean up —
  // just this side's own listeners and state.
  private handleExit(): void {
    ++this.generation;
    this.busy = false;
    this.starting = false;
    this.earlyOutput = [];
    this.earlyExits.clear();
    this.stopListening();
    this.sessionId = null;
    this.open = false;
  }

  private stopListening(): void {
    this.unlistenOutput?.();
    this.unlistenExit?.();
    this.unlistenOutput = null;
    this.unlistenExit = null;
  }
}

export const terminalCtrl = new TerminalState();
