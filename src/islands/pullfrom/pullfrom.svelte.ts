// Pull-from-remote dropdown popover — controller (Svelte 5 runes singleton).
//
// Lets the user run a one-off fast-forward pull from ANY configured remote and
// branch (e.g. `gitea/main`) into the currently checked-out branch without
// changing that branch's configured upstream. Opened from the topbar Pull split
// chevron (`#pullMenuBtn`), the Repository native menu ("Pull from…"), or ⌘K.

import { commands } from "../../ipc/bindings";
import { IN_TAURI } from "../../ipc/env";
import * as bridge from "../../legacy/bridge";
import { sidebarCtrl } from "../sidebar/sidebar.svelte.ts";
import { remotesCtrl } from "../remotes/remotes.svelte.ts";
import { t } from "@/i18n/i18n.svelte.ts";

export type RemoteBranchTarget = {
  fullName: string;
  remote: string;
  branch: string;
  isUpstream: boolean;
};

export type RemoteBranchGroup = {
  remote: string;
  items: RemoteBranchTarget[];
};

const POPOVER_W = 290;

/**
 * Split a remote-tracking ref shorthand (e.g. `"gitea/feat/foo"`) into its
 * `{ remote, branch }` pair. Matches the longest configured remote name first
 * so remotes whose own name contains `/` still split cleanly; falls back to
 * the first `/` when no configured remote list is available.
 */
export function splitRemoteRef(refName: string, remoteNames: readonly string[]): { remote: string; branch: string } | null {
  let best = "";
  for (const r of remoteNames) {
    if (r.length > best.length && refName.startsWith(r + "/") && refName.length > r.length + 1) {
      best = r;
    }
  }
  if (best) {
    return { remote: best, branch: refName.slice(best.length + 1) };
  }
  const slash = refName.indexOf("/");
  if (slash > 0 && slash < refName.length - 1) {
    return { remote: refName.slice(0, slash), branch: refName.slice(slash + 1) };
  }
  return null;
}

class PullFromState {
  open = $state(false);
  x = $state(0);
  y = $state(0);
  query = $state("");
  configuredRemotes = $state<string[]>([]);
  customRemote = $state("");
  customBranch = $state("");
  // Monotonic token so a slow listRemotes response from an earlier open/repo
  // never overwrites a newer one.
  private loadSeq = 0;

  /** Current checked-out local branch name (null when detached). */
  get currentBranch(): string | null {
    return sidebarCtrl.head;
  }

  /** Configured upstream shorthand for the current branch (e.g. "origin/main"), if any. */
  get currentUpstream(): string | null {
    const head = sidebarCtrl.head;
    if (!head) return null;
    return sidebarCtrl.locals.find((b) => b.name === head)?.upstream ?? null;
  }

  /** Sorted list of known remote names (configured remotes ∪ prefixes seen in remote-tracking refs). */
  get remoteNames(): string[] {
    const set = new Set<string>(this.configuredRemotes);
    for (const r of sidebarCtrl.remotes) {
      const split = splitRemoteRef(r.name, this.configuredRemotes);
      if (split) set.add(split.remote);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  /** Remote-tracking branches filtered by `query` and grouped by remote name. */
  get groups(): RemoteBranchGroup[] {
    const q = this.query.trim().toLowerCase();
    const names = this.configuredRemotes;
    const upstream = this.currentUpstream;
    const byRemote = new Map<string, RemoteBranchTarget[]>();

    for (const r of sidebarCtrl.remotes) {
      const split = splitRemoteRef(r.name, names);
      if (!split) continue;
      if (q && !r.name.toLowerCase().includes(q)) continue;
      let list = byRemote.get(split.remote);
      if (!list) {
        list = [];
        byRemote.set(split.remote, list);
      }
      list.push({
        fullName: r.name,
        remote: split.remote,
        branch: split.branch,
        isUpstream: upstream === r.name,
      });
    }

    return [...byRemote.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([remote, items]) => ({
        remote,
        items: items.sort((a, b) => a.branch.localeCompare(b.branch)),
      }));
  }

  /** First visible remote branch match (used when pressing Enter in the filter box). */
  get firstMatch(): RemoteBranchTarget | null {
    for (const g of this.groups) {
      if (g.items.length > 0) return g.items[0];
    }
    return null;
  }

  /** Toggle anchored to the topbar `#pullMenuBtn` chevron button. */
  toggleFromButton(anchor: HTMLElement | null): void {
    if (this.open) {
      this.close();
      return;
    }
    this.openAnchored(anchor);
  }

  /** Open from ⌘K or the native Repository menu (anchors to `#pullMenuBtn` when present). */
  show(): void {
    const anchor = typeof document !== "undefined" ? document.getElementById("pullMenuBtn") : null;
    this.openAnchored(anchor);
  }

  private openAnchored(anchor: HTMLElement | null): void {
    if (IN_TAURI && !bridge.CUR_REPO) {
      bridge.tama.warn(t("legacy.open_repo_first"));
      return;
    }
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      this.x = Math.max(8, Math.min(rect.right - POPOVER_W, vw - POPOVER_W - 8));
      this.y = rect.bottom + 6;
    } else {
      this.x = Math.max(8, Math.min(vw - POPOVER_W - 16, Math.round((vw - POPOVER_W) / 2)));
      this.y = 56;
    }
    this.query = "";
    this.customBranch = "";
    this.open = true;
    this.syncDefaultCustomRemote();
    void this.refreshConfiguredRemotes();
  }

  close(): void {
    this.open = false;
  }

  private syncDefaultCustomRemote(): void {
    const names = this.remoteNames;
    if (names.length === 0) {
      this.customRemote = "";
      return;
    }
    if (names.includes(this.customRemote)) return;
    // Prefer a non-upstream remote by default when multiple remotes exist so
    // pulling from a secondary source (e.g. `gitea`) is one less click.
    const up = this.currentUpstream ? splitRemoteRef(this.currentUpstream, names)?.remote : null;
    this.customRemote = names.find((r) => r !== up) ?? names[0];
  }

  private async refreshConfiguredRemotes(): Promise<void> {
    const repo = bridge.CUR_REPO as unknown as string | null;
    if (!IN_TAURI || !repo) {
      this.configuredRemotes = [];
      this.syncDefaultCustomRemote();
      return;
    }
    const seq = ++this.loadSeq;
    try {
      const res = await commands.listRemotes(repo);
      if (seq !== this.loadSeq) return;
      if (res.status === "ok") {
        this.configuredRemotes = res.data.map((r) => r.name);
        this.syncDefaultCustomRemote();
      }
    } catch {
      // Non-fatal: sidebarCtrl.remotes prefixes still populate the list.
    }
  }

  pullUpstream(): void {
    this.close();
    bridge.doPull();
  }

  pullSource(remote: string, branch: string): void {
    const r = remote.trim();
    const b = branch.trim();
    if (!r || !b) return;
    this.close();
    bridge.doPullFrom(r, b);
  }

  submitCustom(): void {
    const r = this.customRemote.trim();
    const b = this.customBranch.trim();
    if (!r || !b) return;
    this.pullSource(r, b);
  }

  openManageRemotes(): void {
    this.close();
    remotesCtrl.show(bridge.CUR_REPO as unknown as string);
  }
}

export const pullFromCtrl = new PullFromState();
