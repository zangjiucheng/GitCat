// Dragging repository tabs — the pointer state machine (Svelte 5 runes).
//
// Why pointer events and not HTML5 drag-and-drop: Tauri's window drag-drop
// handler (on by default, and the setup wizard needs it for dropping folders)
// takes native drags away from the page, so `dragstart`/`drop` never reach the
// tab bar in the real app. Pointer capture also keeps `pointermove`/`pointerup`
// coming after the cursor leaves the window, which is what makes tearing a tab
// off into its own window possible.
//
// A drop lands in one of three zones (see tabdrag.ts's `zoneOf`):
//   - this window's tab bar  → reorder;
//   - elsewhere in the window → cancel (the tab snaps back);
//   - outside the window      → hand it to the GitCat window whose tab bar is
//     under the cursor, or else pop it out into a new window. Both go through
//     the backend (src-tauri/src/tab_transfer.rs), because every window is its
//     own process.
// Escape cancels a drag in progress.

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { commands } from "../../ipc/bindings";
import { IN_TAURI } from "../../ipc/env";
import * as bridge from "../../legacy/bridge";
import { t } from "@/i18n/i18n.svelte.ts";
import { keymap } from "@/keymap/registry.ts";
import type { ScopeHandle } from "@/keymap/scopes.ts";
import { terminalCtrl } from "../terminal/terminal.svelte.ts";
import { repoTabsCtrl } from "./repotabs.svelte.ts";
import {
  dropZone,
  insertionSlot,
  isNoopSlot,
  passedThreshold,
  slotToIndex,
  zoneOf,
  type Box,
  type Span,
  type Zone,
} from "./tabdrag.ts";

export type DragGeometry = { bar: Box; tabs: Span[]; viewport: { width: number; height: number } };

/** The live tab bar, measured. The pinned Dashboard tab is not in `tabs`. */
function domGeometry(): DragGeometry | null {
  const bar = document.querySelector<HTMLElement>("#repoTabsMount .rt-bar");
  if (!bar) return null;
  const tabs = Array.from(bar.querySelectorAll<HTMLElement>(".rt-scroll > .rt-tab")).map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right };
  });
  const b = bar.getBoundingClientRect();
  return {
    bar: { left: b.left, top: b.top, right: b.right, bottom: b.bottom },
    tabs,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
}

/** How often a tab hovering outside the window asks the others "is it over you?". */
const HOVER_PROBE_MS = 100;
/** A hover marker from another window clears itself if that window goes quiet. */
const REMOTE_HINT_TTL_MS = 4000;

type Press = { path: string; pointerId: number; x0: number; y0: number; el: HTMLElement };

class TabDragState {
  /** The tab being dragged, once the pointer has travelled past the threshold. */
  path = $state<string | null>(null);
  /** Where the dragged tab would land in this bar; `null` = no marker. */
  slot = $state<number | null>(null);
  /** Where a tab dragged from ANOTHER window would land here; `null` = none. */
  remoteSlot = $state<number | null>(null);
  /** Horizontal offset that keeps the dragged tab under the pointer. */
  dx = $state(0);
  zone = $state<Zone>("bar");

  /** Swapped out by tests; the DOM measurement in the app. */
  geometry: () => DragGeometry | null = domGeometry;

  private press: Press | null = null;
  private scope: ScopeHandle | null = null;
  private swallowClick = false;
  private dropping = false;
  private probing = false;
  private lastProbe = -Infinity;
  private hinted = false;
  private remoteTimer: ReturnType<typeof setTimeout> | null = null;

  get dragging(): boolean {
    return this.path !== null;
  }

  /**
   * pointerdown on a repository tab. Nothing visible happens until the pointer
   * moves past the threshold, but the pointer is captured NOW: a quick flick
   * whose first move already lands off the tab must still reach move()/up().
   * A capture taken on pointerdown still lets the plain click through.
   */
  down(e: PointerEvent, path: string, el: HTMLElement): void {
    if (e.button !== 0 || this.path || this.dropping || repoTabsCtrl.switching) return;
    // A drag's trailing click only follows when the pointer comes up on the
    // tab; if it did not, the flag must not outlive the drag and swallow this
    // new press's click instead.
    this.swallowClick = false;
    if ((e.target as Element | null)?.closest?.(".rt-close")) return;
    this.press = { path, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, el };
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // No active pointer (a synthetic event); move()/up() still work while
      // the pointer stays over the tab.
    }
  }

  move(e: PointerEvent): void {
    const p = this.press;
    if (!p || e.pointerId !== p.pointerId) return;
    if (!this.path) {
      if (!passedThreshold(e.clientX - p.x0, e.clientY - p.y0)) return;
      this.begin(p);
    }
    this.track(e.clientX, e.clientY);
  }

  async up(e: PointerEvent): Promise<void> {
    const p = this.press;
    if (!p || e.pointerId !== p.pointerId) return;
    if (!this.path) {
      this.press = null; // never moved: an ordinary click
      return;
    }
    const g = this.geometry();
    const zone: Zone = g ? zoneOf(e.clientX, e.clientY, g.bar, g.viewport) : "window";
    const slot = g && zone === "bar" ? insertionSlot(e.clientX, g.tabs) : null;
    this.finish();
    if (zone === "bar" && slot !== null) {
      const from = repoTabsCtrl.tabs.findIndex((tab) => tab.path === p.path);
      if (from >= 0 && !isNoopSlot(from, slot)) repoTabsCtrl.moveTabTo(p.path, slotToIndex(from, slot));
    } else if (zone === "outside") {
      await this.dropOutside(p.path);
    }
  }

  /** Escape, pointercancel, or capture lost before the pointer came up. */
  cancel(): void {
    if (this.press) this.finish();
  }

  /** The click that follows a drag's pointerup must not also select the tab. */
  consumeClick(): boolean {
    const s = this.swallowClick;
    this.swallowClick = false;
    return s;
  }

  private begin(p: Press): void {
    this.path = p.path;
    // `modal` stops every other chord for the length of the drag, and its
    // Escape binding (modal.close) runs this activation's onEscape.
    this.scope = keymap.pushScope("modal", { restoreFocus: false, onEscape: () => this.cancel() });
  }

  private track(x: number, y: number): void {
    const g = this.geometry();
    const p = this.press;
    if (!g || !p) return;
    this.zone = zoneOf(x, y, g.bar, g.viewport);
    if (this.zone === "bar") {
      this.dx = x - p.x0;
      const from = repoTabsCtrl.tabs.findIndex((tab) => tab.path === p.path);
      const slot = insertionSlot(x, g.tabs);
      this.slot = from < 0 || isNoopSlot(from, slot) ? null : slot;
    } else {
      this.dx = 0;
      this.slot = null;
    }
    if (this.zone === "outside") this.probeHover();
    else this.clearHover();
  }

  private finish(): void {
    const p = this.press;
    if (p && this.path) this.swallowClick = true;
    if (p) {
      try {
        if (p.el.hasPointerCapture(p.pointerId)) p.el.releasePointerCapture(p.pointerId);
      } catch {
        // Already released.
      }
    }
    this.scope?.release();
    this.scope = null;
    this.press = null;
    this.path = null;
    this.slot = null;
    this.dx = 0;
    this.zone = "bar";
    this.clearHover();
  }

  /** While outside the window, let the window under the cursor show a marker. */
  private probeHover(): void {
    if (!IN_TAURI || this.probing || performance.now() - this.lastProbe < HOVER_PROBE_MS) return;
    this.probing = true;
    this.hinted = true;
    this.lastProbe = performance.now();
    void commands
      .tabDragProbe(true)
      .catch(() => undefined)
      .finally(() => {
        this.probing = false;
        // The pointer came back (or let go) while this probe was in flight:
        // take back the marker it may just have put up.
        if (this.zone !== "outside" || !this.path) void commands.tabDragEnd().catch(() => undefined);
      });
  }

  private clearHover(): void {
    if (!this.hinted) return;
    this.hinted = false;
    if (IN_TAURI) void commands.tabDragEnd().catch(() => undefined);
  }

  private async dropOutside(path: string): Promise<void> {
    if (!IN_TAURI) return; // design mode: no other windows exist
    this.dropping = true;
    try {
      const probe = await commands.tabDragProbe(false);
      if (probe.target) {
        const accepted = await commands.tabAdoptInto(probe.target.port, path, probe.target.clientX);
        if (!accepted) {
          bridge.tama.warn(t("repotabs.move_failed"), 4000);
          return;
        }
        if ((await repoTabsCtrl.handOff(path)) === "emptied") await closeEmptiedWindow(path);
        return;
      }
      if (!(await repoTabsCtrl.moveToNewWindow(path, probe.origin))) {
        bridge.tama.say(t("repotabs.only_tab_stays"), 3500);
      }
    } catch (e) {
      console.error("tab drop", e);
      bridge.tama.warn(t("repotabs.move_failed"), 4000);
    } finally {
      this.dropping = false;
    }
  }

  // ---- this window as the TARGET of a drag from another window ------------

  private showRemoteHint(clientX: number | null): void {
    if (this.remoteTimer) clearTimeout(this.remoteTimer);
    this.remoteTimer = null;
    const g = clientX === null ? null : this.geometry();
    this.remoteSlot = g && clientX !== null ? insertionSlot(clientX, g.tabs) : null;
    if (this.remoteSlot !== null) {
      this.remoteTimer = setTimeout(() => (this.remoteSlot = null), REMOTE_HINT_TTL_MS);
    }
  }

  private async adopt(path: string, clientX: number): Promise<void> {
    this.showRemoteHint(null);
    const g = this.geometry();
    await repoTabsCtrl.adoptTab(path, g ? insertionSlot(clientX, g.tabs) : repoTabsCtrl.tabs.length);
  }

  /**
   * Make this window a drop target: report where the tab bar is (the backend
   * answers other windows' probes from it) and listen for their hover markers
   * and hand-offs. Called once from RepoTabs.svelte's onMount.
   */
  connectWindow(): () => void {
    if (!IN_TAURI) return () => {};
    const unlisteners: Promise<UnlistenFn>[] = [
      listen<number | null>("tab-drop-hint", (e) => this.showRemoteHint(e.payload)),
      listen<{ path: string; clientX: number }>("tab-adopt", (e) => void this.adopt(e.payload.path, e.payload.clientX)),
    ];
    // A timer, not requestAnimationFrame: WebKit suspends rAF in an occluded
    // window, and a window sitting behind the one being dragged from is
    // exactly the drop target this has to describe.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = () => {
      const g = this.geometry();
      // A diff-only window hides the bar; dropZone() of a collapsed bar is
      // null, but say so outright rather than rely on that.
      const zone = g && !document.body.classList.contains("diff-only") ? dropZone(g.bar) : null;
      void commands.setTabBarRect(zone).catch(() => undefined);
    };
    const push = () => {
      clearTimeout(timer);
      timer = setTimeout(send, 50);
    };
    push();
    const bar = document.querySelector("#repoTabsMount .rt-bar");
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(push);
    if (bar && ro) ro.observe(bar);
    window.addEventListener("resize", push);
    return () => {
      clearTimeout(timer);
      ro?.disconnect();
      window.removeEventListener("resize", push);
      for (const u of unlisteners) void u.then((fn) => fn());
      void commands.setTabBarRect(null).catch(() => undefined);
    };
  }
}

/**
 * The window's last tab went to another window. Close this one, as VS Code
 * does — unless a built-in terminal is running here, which closing would kill:
 * then stay open on the Dashboard instead.
 */
async function closeEmptiedWindow(path: string): Promise<void> {
  if (terminalCtrl.sessionId !== null) {
    await repoTabsCtrl.closeTab(path);
    return;
  }
  const { exit } = await import("@tauri-apps/plugin-process");
  await exit(0);
}

export const tabDrag = new TabDragState();
