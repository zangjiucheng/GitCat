// Quick Project Switcher (⌘P / Ctrl+P) — controller (Svelte 5 runes singleton).
//
// Search-first repository switcher across BOTH open repository tabs (instant,
// 0ms) and closed tracked repositories from the app-level registry
// (`commands.listTrackedRepos()`). Selecting a repo switches to its existing
// tab or opens it as a new tab in the current window; Mod+Enter opens it in a
// separate OS window.

import { commands } from "../../ipc/bindings";
import type { TrackedRepo } from "../../ipc/bindings";
import { IN_TAURI } from "../../ipc/env";
import { dashboardCtrl, repoBasename } from "../dashboard/dashboard.svelte.ts";
import { repoTabsCtrl } from "../repotabs/repotabs.svelte.ts";

export type ProjectItem = {
  path: string;
  name: string;
  openTab: boolean;
  active: boolean;
  tabIndex: number | null;
  branch: string | null;
  dirty: boolean;
  conflicted: number;
  ahead: number | null;
  behind: number | null;
  lastOpenedAt: number | null;
};

const DEMO_TRACKED: TrackedRepo[] = [
  { path: "/home/demo/acme-web", lastOpenedAt: Math.floor(Date.now() / 1000) - 300 },
  { path: "/home/demo/acme-api", lastOpenedAt: Math.floor(Date.now() / 1000) - 86400 },
];

function normalizeKey(path: string): string {
  return path.replace(/[/\\]+$/, "");
}

function samePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return normalizeKey(a) === normalizeKey(b);
}

function esc(s: unknown): string {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] as string);
}

function scoreProject(item: ProjectItem, toks: string[], q: string): number {
  const name = item.name.toLowerCase();
  let s = 0;
  if (name === q) s -= 500;
  else if (name.startsWith(q)) s -= 300;
  else if (name.includes(q)) s -= 120;

  for (const tok of toks) {
    const at = name.indexOf(tok);
    if (at < 0) s += 40; // matched only in path or branch
    else if (at === 0) s -= 40;
    else if (!/[a-z0-9]/.test(name[at - 1] ?? "")) s -= 30;
    else s -= 15;
  }

  // Open tabs break ties ahead of closed tracked repositories.
  if (item.openTab) s -= 20;
  return s;
}

class ProjectSwitcherState {
  open = $state(false);
  query = $state("");
  sel = $state(0);
  loading = $state(false);
  trackedRepos = $state<TrackedRepo[]>([]);

  private fetchSeq = 0;

  get toks(): string[] {
    const trimmed = (this.query || "").trim().toLowerCase();
    return trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
  }

  get items(): ProjectItem[] {
    const dashByKey = new Map(dashboardCtrl.rows.map((r) => [normalizeKey(r.path), r]));
    const trackedByKey = new Map(this.trackedRepos.map((r) => [normalizeKey(r.path), r]));

    const seen = new Set<string>();
    const all: ProjectItem[] = [];

    // 1. Open repository tabs (carry live status + 1..9 tab shortcut index).
    repoTabsCtrl.tabs.forEach((tab, idx) => {
      const key = normalizeKey(tab.path);
      if (seen.has(key)) return;
      seen.add(key);
      const cached = dashByKey.get(key);
      const tracked = trackedByKey.get(key);
      const st = tab.status ?? cached?.status ?? null;
      all.push({
        path: tab.path,
        name: repoBasename(tab.path),
        openTab: true,
        active: !repoTabsCtrl.dashboardActive && samePath(repoTabsCtrl.activePath, tab.path),
        tabIndex: idx < 9 ? idx + 1 : null,
        branch: st?.branch ?? null,
        dirty: Boolean(st?.dirty),
        conflicted: st?.conflicted ?? 0,
        ahead: st?.ahead ?? null,
        behind: st?.behind ?? null,
        lastOpenedAt: tracked?.lastOpenedAt ?? cached?.lastOpenedAt ?? null,
      });
    });

    // 2. Closed tracked repositories, sorted by most recently opened first.
    const closed = this.trackedRepos
      .filter((r) => !seen.has(normalizeKey(r.path)))
      .slice()
      .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));

    for (const r of closed) {
      const key = normalizeKey(r.path);
      if (seen.has(key)) continue;
      seen.add(key);
      const cached = dashByKey.get(key);
      const st = cached?.status ?? null;
      all.push({
        path: r.path,
        name: repoBasename(r.path),
        openTab: false,
        active: false,
        tabIndex: null,
        branch: st?.branch ?? null,
        dirty: Boolean(st?.dirty),
        conflicted: st?.conflicted ?? 0,
        ahead: st?.ahead ?? null,
        behind: st?.behind ?? null,
        lastOpenedAt: r.lastOpenedAt ?? cached?.lastOpenedAt ?? null,
      });
    }

    const trimmed = (this.query || "").trim().toLowerCase();
    const toks = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
    if (!toks.length) return all;

    const matched = all.filter((item) => {
      const hay = `${item.name} ${item.path} ${item.branch ?? ""}`.toLowerCase();
      return toks.every((tok) => hay.includes(tok));
    });

    matched.sort((a, b) => scoreProject(a, toks, trimmed) - scoreProject(b, toks, trimmed));
    return matched;
  }

  show(): void {
    this.query = "";
    this.sel = 0;
    this.open = true;
    void this.loadTrackedRepos();
  }

  close(): void {
    this.open = false;
  }

  toggle(): void {
    if (this.open) this.close();
    else this.show();
  }

  setQuery(q: string): void {
    this.query = q;
    this.sel = 0;
  }

  setSel(i: number): void {
    const n = this.items.length;
    if (!n) {
      this.sel = 0;
      return;
    }
    this.sel = ((i % n) + n) % n;
  }

  select(item: ProjectItem | undefined, opts?: { newWindow?: boolean }): void {
    if (!item) return;
    this.close();
    if (opts?.newWindow) {
      void dashboardCtrl.openRepositoryInNewWindow(item.path);
      return;
    }
    void repoTabsCtrl.selectTab(item.path);
  }

  openFolder(): void {
    this.close();
    repoTabsCtrl.openNewTab();
  }

  openDashboard(): void {
    this.close();
    repoTabsCtrl.selectDashboard();
  }

  hl(text: unknown, toks: string[] = this.toks): string {
    const str = String(text);
    if (!toks.length) return esc(str);
    const low = str.toLowerCase();
    let at = -1;
    let len = 0;
    for (const tok of toks) {
      const i = low.indexOf(tok);
      if (i >= 0 && (at < 0 || i < at)) {
        at = i;
        len = tok.length;
      }
    }
    if (at < 0) return esc(str);
    return esc(str.slice(0, at)) + "<mark>" + esc(str.slice(at, at + len)) + "</mark>" + this.hl(str.slice(at + len), toks);
  }

  async loadTrackedRepos(): Promise<void> {
    if (!IN_TAURI) {
      this.trackedRepos =
        dashboardCtrl.rows.length > 0
          ? dashboardCtrl.rows.map((r) => ({ path: r.path, lastOpenedAt: r.lastOpenedAt }))
          : DEMO_TRACKED.map((r) => ({ ...r }));
      return;
    }
    const seq = ++this.fetchSeq;
    const hadAny = this.trackedRepos.length > 0;
    if (!hadAny) this.loading = true;
    try {
      const res = await commands.listTrackedRepos();
      if (seq !== this.fetchSeq) return;
      if (res.status === "ok") {
        this.trackedRepos = res.data;
      }
    } catch {
      // Non-fatal: open tabs remain immediately searchable even if registry read fails.
    } finally {
      if (seq === this.fetchSeq) this.loading = false;
    }
  }
}

export const projectSwitcherCtrl = new ProjectSwitcherState();
