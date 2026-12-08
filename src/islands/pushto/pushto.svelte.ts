// Push-to-remote dropdown popover — controller (Svelte 5 runes singleton).
//
// Symmetric twin of PullFrom (`src/islands/pullfrom`): lets the user push the
// currently checked-out branch to ANY configured remote (e.g. `gitea` instead
// of `origin`), optionally under a different remote branch name, without
// overwriting an existing upstream. Opened from the topbar Push split chevron
// (`#pushMenuBtn`), Repository → Push to…, or ⌘K.

import { commands } from "../../ipc/bindings";
import { IN_TAURI } from "../../ipc/env";
import * as bridge from "../../legacy/bridge";
import { sidebarCtrl } from "../sidebar/sidebar.svelte.ts";
import { remotesCtrl } from "../remotes/remotes.svelte.ts";
import { splitRemoteRef } from "../pullfrom/pullfrom.svelte.ts";
import { t } from "@/i18n/i18n.svelte.ts";

const POPOVER_W = 280;

export type PushRemoteItem = {
  name: string;
  isUpstream: boolean;
};

class PushToState {
  open = $state(false);
  x = $state(0);
  y = $state(0);
  configuredRemotes = $state<string[]>([]);
  customRemote = $state("");
  customBranch = $state("");
  private loadSeq = 0;

  get currentBranch(): string | null {
    return sidebarCtrl.head;
  }

  get currentUpstream(): string | null {
    const head = sidebarCtrl.head;
    if (!head) return null;
    return sidebarCtrl.locals.find((b) => b.name === head)?.upstream ?? null;
  }

  get remoteNames(): string[] {
    const set = new Set<string>(this.configuredRemotes);
    for (const r of sidebarCtrl.remotes) {
      const split = splitRemoteRef(r.name, this.configuredRemotes);
      if (split) set.add(split.remote);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  get upstreamRemote(): string | null {
    if (!this.currentUpstream) return null;
    return splitRemoteRef(this.currentUpstream, this.remoteNames)?.remote ?? null;
  }

  get remotes(): PushRemoteItem[] {
    const up = this.upstreamRemote;
    return this.remoteNames.map((name) => ({ name, isUpstream: up === name }));
  }

  toggleFromButton(anchor: HTMLElement | null): void {
    if (this.open) {
      this.close();
      return;
    }
    this.openAnchored(anchor);
  }

  show(): void {
    const anchor = typeof document !== "undefined" ? document.getElementById("pushMenuBtn") : null;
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
    this.customBranch = "";
    this.open = true;
    this.syncDefaultRemote();
    void this.refreshConfiguredRemotes();
  }

  close(): void {
    this.open = false;
  }

  private syncDefaultRemote(): void {
    const names = this.remoteNames;
    if (names.length === 0) {
      this.customRemote = "";
      return;
    }
    if (names.includes(this.customRemote)) return;
    const up = this.upstreamRemote;
    this.customRemote = (up && names.includes(up) ? up : null) ?? (names.includes("origin") ? "origin" : names[0]);
  }

  private async refreshConfiguredRemotes(): Promise<void> {
    const repo = bridge.CUR_REPO as unknown as string | null;
    if (!IN_TAURI || !repo) {
      this.configuredRemotes = [];
      this.syncDefaultRemote();
      return;
    }
    const seq = ++this.loadSeq;
    try {
      const res = await commands.listRemotes(repo);
      if (seq !== this.loadSeq) return;
      if (res.status === "ok") {
        this.configuredRemotes = res.data.map((r) => r.name);
        this.syncDefaultRemote();
      }
    } catch {
      // Non-fatal: sidebarCtrl.remotes prefixes still populate the list.
    }
  }

  pushTo(remote: string, remoteBranch: string | null = null): void {
    const r = remote.trim();
    if (!r || !this.currentBranch) return;
    const rb = remoteBranch?.trim() || null;
    this.close();
    bridge.doPushTo(r, rb);
  }

  submitCustom(): void {
    const r = this.customRemote.trim();
    if (!r || !this.currentBranch) return;
    const rb = this.customBranch.trim() || null;
    this.pushTo(r, rb);
  }

  openManageRemotes(): void {
    this.close();
    remotesCtrl.show(bridge.CUR_REPO as unknown as string);
  }
}

export const pushToCtrl = new PushToState();
