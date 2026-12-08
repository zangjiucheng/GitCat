// Repository tab bar + pinned Dashboard overview tab — controller (Svelte 5 runes).
//
// Lets the user keep multiple repositories open as tabs in ONE GitCat window
// instead of spawning 4 separate OS windows. Switching tabs calls
// `bridge.openRepo(path)` which hits legacy/main.ts's in-memory graph cache for
// instant switching, while inactive tabs stay lightweight and poll only the
// cheap `dashboard_repo_status` read (branch, dirty flag, ahead/behind).
//
// The leftmost "Dashboard" tab is always pinned and renders an in-window
// multi-repository overview backed by the shared `dashboardCtrl` state.

import { commands } from "../../ipc/bindings";
import type { DashboardRepoStatus, LocalBranch, WindowOrigin } from "../../ipc/bindings";
import { IN_TAURI } from "../../ipc/env";
import * as bridge from "../../legacy/bridge";
import { dashboardCtrl, repoBasename } from "../dashboard/dashboard.svelte.ts";

export type RepoTab = {
  path: string;
  status: DashboardRepoStatus | null;
  loading: boolean;
  error: string | null;
};

type PersistedTabs = {
  tabs: string[];
  activePath: string | null;
  dashboardActive: boolean;
};

export const STORAGE_KEY = "gitcat.repoTabs.v1";

const DEMO_TABS: RepoTab[] = [
  {
    path: "/demo/gitcat",
    status: {
      headSha: null,
      branch: "main",
      detached: false,
      ahead: 2,
      behind: null,
      dirty: false,
      conflicted: 0,
      lastSubject: "feat(tabs): open multiple repositories in one window",
      lastCommitTime: Math.floor(Date.now() / 1000) - 900,
    },
    loading: false,
    error: null,
  },
  {
    path: "/demo/realm-ui",
    status: {
      headSha: null,
      branch: "feat/dashboard",
      detached: false,
      ahead: 1,
      behind: 2,
      dirty: true,
      conflicted: 0,
      lastSubject: "ui: tighten booking calendar layout",
      lastCommitTime: Math.floor(Date.now() / 1000) - 3600,
    },
    loading: false,
    error: null,
  },
  {
    path: "/demo/realm-pms",
    status: {
      headSha: null,
      branch: "main",
      detached: false,
      ahead: null,
      behind: null,
      dirty: false,
      conflicted: 0,
      lastSubject: "fix(sync): handle rate-limit retry",
      lastCommitTime: Math.floor(Date.now() / 1000) - 10800,
    },
    loading: false,
    error: null,
  },
];

function normalizeKey(path: string): string {
  return path.replace(/[/\\]+$/, "");
}

function samePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return normalizeKey(a) === normalizeKey(b);
}

class RepoTabsState {
  tabs = $state<RepoTab[]>([]);
  activePath = $state<string | null>(null);
  dashboardActive = $state(false);
  switching = $state(false);
  /**
   * A window spawned to show ONE repository (`?solo=1`: a popped-out tab or the
   * Dashboard's "Open in New Window"). It starts with just that tab and never
   * writes the saved tab set.
   *
   * Every GitCat window is its own process, but all of them read and write the
   * same `gitcat.repoTabs.v1` key, and the last writer wins. If a popped-out
   * window persisted, its one tab would replace the main window's whole
   * session the moment it opened. So the saved session belongs to the
   * window(s) launched normally; satellites are not restored after a restart.
   */
  solo = false;
  private statusBusy = false;

  /** Count of open tabs that currently have uncommitted changes or conflicts. */
  get dirtyCount(): number {
    let n = 0;
    for (const tab of this.tabs) {
      if (tab.status && (tab.status.dirty || tab.status.conflicted > 0)) n++;
    }
    return n;
  }

  hasTab(path: string): boolean {
    return this.tabs.some((t) => samePath(t.path, path));
  }

  /** Load saved tabs from localStorage (or seed demo tabs in browser design mode). */
  restoreFromStorage(opts: { solo?: boolean } = {}): PersistedTabs {
    if (opts.solo) {
      this.solo = true;
      this.tabs = [];
      this.activePath = null;
      this.dashboardActive = false;
      return { tabs: [], activePath: null, dashboardActive: false };
    }
    if (!IN_TAURI) {
      this.tabs = DEMO_TABS.map((t) => ({ ...t, status: t.status ? { ...t.status } : null }));
      this.activePath = this.tabs[0]?.path ?? null;
      this.dashboardActive = false;
      return { tabs: this.tabs.map((t) => t.path), activePath: this.activePath, dashboardActive: false };
    }
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { tabs: [], activePath: null, dashboardActive: false };
      const parsed = JSON.parse(raw) as Partial<PersistedTabs>;
      const seen = new Set<string>();
      const paths: string[] = [];
      for (const p of Array.isArray(parsed.tabs) ? parsed.tabs : []) {
        if (typeof p !== "string" || !p.trim()) continue;
        const k = normalizeKey(p);
        if (seen.has(k)) continue;
        seen.add(k);
        paths.push(p);
      }
      this.tabs = paths.map((path) => ({ path, status: null, loading: false, error: null }));
      const active =
        typeof parsed.activePath === "string" && paths.some((p) => samePath(p, parsed.activePath!))
          ? paths.find((p) => samePath(p, parsed.activePath!))!
          : paths[0] ?? null;
      this.activePath = active;
      this.dashboardActive = Boolean(parsed.dashboardActive);
      if (this.tabs.length > 0) void this.refreshStatuses();
      return { tabs: paths, activePath: this.activePath, dashboardActive: this.dashboardActive };
    } catch {
      return { tabs: [], activePath: null, dashboardActive: false };
    }
  }

  private persist(): void {
    if (!IN_TAURI || this.solo) return;
    try {
      const payload: PersistedTabs = {
        tabs: this.tabs.map((t) => t.path),
        activePath: this.activePath,
        dashboardActive: this.dashboardActive,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Storage unavailable (private mode / quota) — non-fatal.
    }
  }

  /** Called by legacy/main.ts whenever openRepo(path) succeeds. */
  onRepoOpened(path: string): void {
    const existing = this.tabs.find((t) => samePath(t.path, path));
    if (!existing) {
      this.tabs = [...this.tabs, { path, status: null, loading: false, error: null }];
    }
    this.activePath = existing ? existing.path : path;
    this.dashboardActive = false;
    this.persist();
    void this.refreshStatuses();
  }

  /** Called by legacy/main.ts when a repo fails to restore at cold boot. */
  dropTab(path: string): void {
    const next = this.tabs.filter((t) => !samePath(t.path, path));
    if (next.length === this.tabs.length) return;
    this.tabs = next;
    if (samePath(this.activePath, path)) {
      this.activePath = next[0]?.path ?? null;
    }
    this.persist();
  }

  /** Called by legacy/main.ts when closeRepo() runs. */
  async onRepoClosed(path: string | null): Promise<void> {
    if (!path) return;
    const idx = this.tabs.findIndex((t) => samePath(t.path, path));
    if (idx < 0) return;
    const next = this.tabs.filter((_, i) => i !== idx);
    this.tabs = next;
    if (samePath(this.activePath, path)) {
      this.activePath = next[Math.min(idx, next.length - 1)]?.path ?? null;
    }
    this.persist();
    if (!this.switching) {
      if (this.activePath) await this.selectTab(this.activePath);
      else this.selectDashboard();
    }
  }

  /** Mirror live branch & ahead/behind from sidebarCtrl into the active tab immediately. */
  syncActiveBranch(path: string | null, head: string | null, locals: readonly LocalBranch[]): void {
    if (!path) return;
    const tab = this.tabs.find((t) => samePath(t.path, path));
    if (!tab) return;
    const cur = head ? locals.find((b) => b.name === head) : undefined;
    const prev = tab.status;
    tab.status = {
      headSha: prev?.headSha ?? null,
      branch: head,
      detached: !head,
      ahead: cur?.ahead ?? null,
      behind: cur?.behind ?? null,
      dirty: prev?.dirty ?? false,
      conflicted: prev?.conflicted ?? 0,
      lastSubject: prev?.lastSubject ?? null,
      lastCommitTime: prev?.lastCommitTime ?? null,
    };
  }

  /** Switch to a repository tab (opening it in the main graph view if needed). */
  async selectTab(path: string): Promise<void> {
    if (this.switching) return;
    const existing = this.tabs.find((t) => samePath(t.path, path));
    const targetPath = existing ? existing.path : path;

    if (!IN_TAURI) {
      this.onRepoOpened(targetPath);
      const pick = typeof document !== "undefined" ? document.querySelector(".repo-pick .repo-name") : null;
      if (pick) pick.textContent = repoBasename(targetPath);
      return;
    }

    const cur = bridge.CUR_REPO as unknown as string | null;
    if (samePath(cur, targetPath)) {
      this.onRepoOpened(targetPath);
      return;
    }
    this.switching = true;
    try {
      if (await bridge.openRepo(targetPath)) {
        this.onRepoOpened(targetPath);
      }
    } finally {
      this.switching = false;
    }
  }

  /** Switch to the pinned Dashboard overview tab (full-pane, not modal). */
  selectDashboard(): void {
    if (this.switching) return;
    this.dashboardActive = true;
    this.persist();
    dashboardCtrl.query = "";
    void dashboardCtrl.refresh(true);
    void this.refreshStatuses();
  }

  /** Close a tab by path; if active, switch to an adjacent tab or Dashboard. */
  async closeTab(path: string): Promise<void> {
    if (this.switching) return;
    const idx = this.tabs.findIndex((t) => samePath(t.path, path));
    if (idx < 0) return;
    const wasDashboard = this.dashboardActive;
    const wasActive = samePath(this.activePath, path) || samePath(bridge.CUR_REPO as unknown as string | null, path);
    const next = this.tabs.filter((_, i) => i !== idx);

    if (!wasActive) {
      this.tabs = next;
      this.persist();
      return;
    }

    if (next.length > 0) {
      const fallback = next[Math.min(idx, next.length - 1)];
      await this.selectTab(fallback.path);
      // A failed open must leave the old repository and its tab available.
      if (!samePath(this.activePath, fallback.path)) return;
      this.tabs = this.tabs.filter((t) => !samePath(t.path, path));
      if (wasDashboard) this.selectDashboard();
      this.persist();
    } else {
      this.switching = true;
      try {
        if (IN_TAURI && bridge.CUR_REPO) await bridge.closeRepo();
        this.tabs = [];
        this.activePath = null;
      } finally {
        this.switching = false;
      }
      this.selectDashboard();
    }
  }

  /** Open a new repository tab via the native picker (or Dashboard in demo mode). */
  openNewTab(): void {
    if (this.switching) return;
    if (!IN_TAURI) {
      this.selectDashboard();
      return;
    }
    void bridge.pickRepo();
  }

  /** Cycle across [Dashboard, ...tabs] forward (+1) or backward (-1). */
  cycleTab(delta: 1 | -1): void {
    const total = this.tabs.length + 1;
    if (total <= 1) return;
    const curIdx = this.dashboardActive
      ? 0
      : Math.max(0, this.tabs.findIndex((t) => samePath(t.path, this.activePath)) + 1);
    const nextIdx = (curIdx + delta + total) % total;
    this.selectByIndex(nextIdx);
  }

  /** Cycle across open project tabs only (for H / L vim-style project switching). */
  cycleProjectTab(delta: 1 | -1): void {
    const n = this.tabs.length;
    if (n === 0) return;
    if (this.dashboardActive) {
      this.selectByIndex(delta > 0 ? 1 : n);
      return;
    }
    if (n === 1) return;
    const cur = this.tabs.findIndex((t) => samePath(t.path, this.activePath));
    const next = cur < 0 ? 0 : (cur + delta + n) % n;
    void this.selectTab(this.tabs[next].path);
  }

  /** Index 0 = pinned Dashboard tab; 1..N = open repo tabs. */
  selectByIndex(index: number): void {
    if (index === 0) {
      this.selectDashboard();
      return;
    }
    const tab = this.tabs[index - 1];
    if (tab) void this.selectTab(tab.path);
  }

  /** Drag reorder: put `path`'s tab at final position `index` (clamped). */
  moveTabTo(path: string, index: number): void {
    const fromIdx = this.tabs.findIndex((t) => samePath(t.path, path));
    if (fromIdx < 0) return;
    const to = Math.max(0, Math.min(index, this.tabs.length - 1));
    if (to === fromIdx) return;
    const next = [...this.tabs];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(to, 0, moved);
    this.tabs = next;
    this.persist();
  }

  /**
   * Take a repository tab dragged in from ANOTHER window: insert it at `index`
   * and activate it. A repo this window already has is just activated. While
   * another switch is in flight the tab is still added, only not activated, so
   * the hand-off is never lost — the source window drops its copy as soon as
   * this one has accepted.
   */
  async adoptTab(path: string, index: number): Promise<void> {
    if (!this.hasTab(path)) {
      const next = [...this.tabs];
      next.splice(Math.max(0, Math.min(index, next.length)), 0, { path, status: null, loading: false, error: null });
      this.tabs = next;
      this.persist();
      void this.refreshStatuses();
    }
    await this.selectTab(path);
  }

  /**
   * Whether `path` can be moved out into a new window. Never the window's only
   * tab (that would just reopen the same repository in a second window and
   * leave this one empty), and never mid-switch (closeTab refuses then, which
   * would leave the repository open in both windows).
   */
  canPopOut(path: string): boolean {
    return IN_TAURI && !this.switching && this.tabs.length > 1 && this.hasTab(path);
  }

  /** Open `path` in a new window (placed at `origin` if given) and drop it here. */
  async moveToNewWindow(path: string, origin: WindowOrigin | null = null): Promise<boolean> {
    if (!this.canPopOut(path)) return false;
    await commands.popOutRepo(path, origin);
    await this.closeTab(path);
    return true;
  }

  /**
   * Another window has adopted `path`: drop it here. Returns "emptied" WITHOUT
   * touching anything when it was this window's last tab — the caller decides
   * whether the now-empty window closes, and an empty set is deliberately not
   * persisted over the session the repository came from.
   */
  async handOff(path: string): Promise<"removed" | "emptied"> {
    if (this.tabs.length === 1 && this.hasTab(path)) return "emptied";
    await this.closeTab(path);
    return "removed";
  }

  /** Refresh lightweight branch/dirty/ahead-behind status for every open tab. */
  async refreshStatuses(): Promise<void> {
    if (!IN_TAURI || this.statusBusy || this.tabs.length === 0) return;
    this.statusBusy = true;
    const paths = this.tabs.map((t) => t.path);
    try {
      await Promise.allSettled(
        paths.map(async (path) => {
          const tab = this.tabs.find((t) => samePath(t.path, path));
          if (!tab) return;
          tab.loading = true;
          try {
            const res = await commands.dashboardRepoStatus(path);
            if (res.status === "ok") {
              tab.status = res.data;
              tab.error = null;
            } else {
              tab.error = res.error;
            }
          } catch (e) {
            tab.error = String(e);
          } finally {
            tab.loading = false;
          }
        }),
      );
    } finally {
      this.statusBusy = false;
    }
  }
}

export const repoTabsCtrl = new RepoTabsState();
