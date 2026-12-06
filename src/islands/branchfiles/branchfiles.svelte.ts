// Check out files from another branch — controller (Svelte 5 runes singleton).
//
// The "I want just these two files from feature/x, not the whole branch"
// case: the sidebar's branch menu opens this picker, the backend lists the
// HEAD→branch delta, and applying runs `git restore --source=<branch>
// --worktree` plus explicit deletions for paths missing from that branch.
// The current branch never changes and nothing is staged — see
// src-tauri/src/git_write.rs's `checkout_files_from_branch` doc comment.
//
// A real .scrim/.modal, opened from the sidebar's branch context menu (same
// on-demand shape as ExportPatches / RepoFiles). No resolver hand-off: this
// only touches the working tree, and the backend refuses stale/forged paths
// rather than negotiating a three-way merge.

import { commands, type BranchFileEntry } from "../../ipc/bindings";
import * as bridge from "../../legacy/bridge";
import { IN_TAURI } from "../../ipc/env";
import { t, be } from "@/i18n/i18n.svelte.ts";
import { workdirCtrl } from "../workdir/workdir.svelte.ts";

// Browser design-mode rows: enough to exercise filtering, badges, selection,
// and the disabled/enabled footer without a backend. Never used in Tauri.
const DEMO_FILES: BranchFileEntry[] = [
  { path: "src/islands/branchfiles/BranchFiles.svelte", status: "M" },
  { path: "src/islands/branchfiles/branchfiles.svelte.ts", status: "A" },
  { path: "docs/guide/opening-a-repository.md", status: "M" },
  { path: "src/legacy/old-branch-picker.ts", status: "D" },
];

class BranchFilesState {
  open = $state(false);
  repo = "";
  source = $state("");
  head = $state<string | null>(null);
  files = $state<BranchFileEntry[]>([]);
  selected = $state<Record<string, boolean>>({});
  query = $state("");
  loading = $state(false);
  applying = $state(false);
  error = $state("");
  truncated = $state(false);
  // Invalidates an in-flight list request when the modal is reopened for a
  // different branch, or closed before the round trip finishes.
  private seq = 0;

  filtered = $derived.by(() => {
    const q = this.query.trim().toLowerCase();
    return q ? this.files.filter((f) => f.path.toLowerCase().includes(q)) : this.files;
  });
  selectedPaths = $derived(this.files.filter((f) => this.selected[f.path]).map((f) => f.path));
  selectedCount = $derived(this.selectedPaths.length);
  allVisibleSelected = $derived(
    this.filtered.length > 0 && this.filtered.every((f) => this.selected[f.path]),
  );
  someVisibleSelected = $derived(this.filtered.some((f) => this.selected[f.path]));

  /** Open for `branch`, reading the current repo unless one is passed. */
  show(branch: string, repo?: string): void {
    const r = repo ?? (bridge.CUR_REPO as unknown as string) ?? "";
    if (!r) {
      bridge.tama.warn(t("branchfiles.open_repo_first"));
      return;
    }
    this.repo = r;
    this.source = branch;
    this.head = null;
    this.files = [];
    this.selected = {};
    this.query = "";
    this.error = "";
    this.truncated = false;
    this.applying = false;
    this.loading = false;
    this.open = true;
    void this.load();
  }

  private async load(): Promise<void> {
    const my = ++this.seq;
    this.loading = true;
    this.error = "";
    if (!IN_TAURI) {
      this.files = DEMO_FILES.map((f) => ({ ...f }));
      this.head = "main";
      this.loading = false;
      return;
    }
    try {
      const res = await commands.listBranchFiles(this.repo, this.source);
      if (my !== this.seq || !this.open) return;
      if (res.status === "ok") {
        this.files = res.data.files;
        this.head = res.data.head;
        this.truncated = res.data.truncated;
        // Keep only selections that still exist (a retry can return a
        // different set if the branch moved in the meantime).
        const present = new Set(this.files.map((f) => f.path));
        this.selected = Object.fromEntries(
          Object.entries(this.selected).filter(([p, on]) => on && present.has(p)),
        );
      } else {
        this.error = be(res.error);
      }
    } catch (e) {
      if (my === this.seq) this.error = be(String(e));
    } finally {
      if (my === this.seq) this.loading = false;
    }
  }

  retry(): void {
    if (!this.loading && !this.applying) void this.load();
  }

  toggle(path: string): void {
    this.selected = { ...this.selected, [path]: !this.selected[path] };
  }

  toggleAllVisible(): void {
    const turnOn = !this.allVisibleSelected;
    const next = { ...this.selected };
    for (const f of this.filtered) {
      if (turnOn) next[f.path] = true;
      else delete next[f.path];
    }
    this.selected = next;
  }

  close(): void {
    if (this.applying) return;
    this.seq++;
    this.open = false;
  }

  async apply(): Promise<void> {
    if (this.applying || this.loading) return;
    const paths = this.selectedPaths;
    if (!paths.length) {
      bridge.tama.warn(t("branchfiles.none_selected"));
      return;
    }
    if (!IN_TAURI) {
      this.open = false;
      this.seq++;
      bridge.tama.set("celebrate");
      bridge.tama.say(t("branchfiles.demo_done", { n: paths.length }), 3200);
      return;
    }
    const n = paths.length;
    this.applying = true;
    this.error = "";
    bridge.tama.set("thinking");
    bridge.tama.say(t("branchfiles.applying", { n }));
    try {
      const res = await commands.checkoutFilesFromBranch(this.repo, this.source, paths);
      if (res.ok) {
        const repo = this.repo;
        this.open = false;
        this.seq++;
        bridge.tama.set("celebrate");
        bridge.tama.say(be(res.message) || t("branchfiles.done", { n }), 3600);
        void workdirCtrl.refreshStatus(repo);
      } else {
        this.error = be(res.message) || t("branchfiles.failed");
        bridge.tama.warn(this.error);
      }
    } catch (e) {
      this.error = t("branchfiles.failed_detail", { e: be(String(e)) });
      bridge.tama.warn(this.error);
    } finally {
      this.applying = false;
    }
  }
}

export const branchFilesCtrl = new BranchFilesState();
