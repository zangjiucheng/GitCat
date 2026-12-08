// Read-only branch file peek — controller (Svelte 5 runes singleton).
//
// The branch menu's "Peek at files…" opens this instead of checking the
// branch out. The list comes from the branch's git tree (not the working
// tree); selecting a file previews the blob in-app, and "Open externally"
// materializes the exact bytes under the OS temp directory and hands that
// path to the desktop's default app. Nothing here can move HEAD, the index,
// or a working-tree file — see src-tauri/src/branch_peek.rs.
//
// Like every on-demand modal in this codebase, `show()` always reloads rather
// than trusting a previous list; a monotonic sequence drops responses from a
// superseded branch/file selection.

import { commands, type BranchTreeEntry, type BlobPreview } from "@/ipc/bindings";
import * as bridge from "@/legacy/bridge";
import { IN_TAURI } from "@/ipc/env";
import { t, be } from "@/i18n/i18n.svelte.ts";
import { previewKind, formatBytes } from "../diffpreview/preview-kind";

export type PeekPreview =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "text"; text: string; size: number; truncated: boolean }
  | { kind: "image"; uri: string; size: number }
  | { kind: "pdf"; uri: string; page: number; pageCount: number; width: number; height: number }
  | { kind: "binary"; size: number }
  | { kind: "error"; message: string };

// Browser design mode has no backend; keep the modal useful in `vite dev`.
const DEMO_FILES: BranchTreeEntry[] = [
  { path: "README.md" },
  { path: "src/islands/branchpeek/BranchPeek.svelte" },
  { path: "assets/tama.png" },
];
const DEMO_TEXT = `# GitCat

This is a browser-design-mode preview of files at another branch.

Nothing is checked out — the real app reads the blob from git's object
database and can hand a temp copy to an external editor.

- [x] list the branch tree
- [x] preview a blob
- [x] open a temp copy externally
`;

class BranchPeekState {
  open = $state(false);
  repo = "";
  source = "";
  sha = $state("");
  files = $state<BranchTreeEntry[]>([]);
  query = $state("");
  selected = $state<string | null>(null);
  preview = $state<PeekPreview>({ kind: "none" });
  treeLoading = $state(false);
  treeError = $state("");
  truncated = $state(false);
  externalBusy = $state(false);
  projectBusy = $state(false);
  tempPath = $state("");

  private treeSeq = 0;
  private previewSeq = 0;
  // Invalidates an in-flight "Open externally" when the file/branch changes:
  // the OS call can outlive the selection, and its late result must not
  // overwrite the temp path shown for a different file.
  private externalSeq = 0;
  // Same idea for "Open as project": a result superseded by a newer call is
  // dropped. Unlike the others it is deliberately NOT bumped by show/close,
  // since the context menu calls it with the modal closed.
  private projectSeq = 0;

  get filtered(): BranchTreeEntry[] {
    const q = this.query.trim().toLowerCase();
    if (!q) return this.files;
    return this.files.filter((f) => f.path.toLowerCase().includes(q));
  }

  get selectedEntry(): BranchTreeEntry | null {
    return this.selected ? (this.files.find((f) => f.path === this.selected) ?? null) : null;
  }

  /** Open the picker for one branch. `repo` defaults to the open repo. */
  show(branch: string, repo?: string): void {
    const repoPath = repo ?? (bridge.CUR_REPO as unknown as string);
    this.repo = repoPath || "";
    this.source = branch;
    this.sha = "";
    this.files = [];
    this.query = "";
    this.selected = null;
    this.preview = { kind: "none" };
    this.treeError = "";
    this.truncated = false;
    this.tempPath = "";
    this.externalBusy = false;
    this.externalSeq++;
    this.open = true;
    if (!this.repo) {
      this.treeError = t("branchpeek.open_repo_first");
      return;
    }
    void this.load();
  }

  close(): void {
    this.open = false;
    this.treeSeq++;
    this.previewSeq++;
    this.externalSeq++;
    this.externalBusy = false;
  }

  retry(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    const my = ++this.treeSeq;
    this.treeLoading = true;
    this.treeError = "";
    this.files = [];
    this.selected = null;
    this.preview = { kind: "none" };
    try {
      if (!IN_TAURI) {
        this.source = this.source || "feature/preview";
        this.sha = "demo0000000000000000000000000000000000000";
        this.files = DEMO_FILES;
        this.treeLoading = false;
        this.select(DEMO_FILES[0].path);
        return;
      }

      const r = await commands.listBranchTree(this.repo, this.source);
      if (my !== this.treeSeq) return;
      if (r.status === "ok") {
        this.files = r.data.files;
        this.sha = r.data.sha;
        this.truncated = r.data.truncated;
        if (this.files.length > 0) this.select(this.files[0].path);
      } else {
        this.treeError = be(r.error) || t("branchpeek.load_failed");
      }
    } catch (e) {
      if (my !== this.treeSeq) return;
      this.treeError = t("branchpeek.load_failed_detail", { err: be(String(e)) });
    } finally {
      if (my === this.treeSeq) this.treeLoading = false;
    }
  }

  select(path: string): void {
    if (this.selected === path && this.preview.kind !== "error") return;
    this.externalSeq++;
    this.externalBusy = false;
    this.selected = path;
    this.tempPath = "";
    this.preview = { kind: "loading" };
    void this.loadPreview(path);
  }

  private async loadPreview(path: string): Promise<void> {
    const my = ++this.previewSeq;
    if (!IN_TAURI) {
      this.preview = { kind: "text", text: DEMO_TEXT, size: DEMO_TEXT.length, truncated: false };
      return;
    }
    try {
      const kind = previewKind(path);
      if (kind === "image") {
        const r = await commands.previewBlob(this.repo, this.source, path);
        if (my !== this.previewSeq) return;
        if (r.status !== "ok") {
          this.preview = { kind: "error", message: be(r.error) };
          return;
        }
        const p: BlobPreview | null = r.data;
        if (!p) {
          this.preview = { kind: "error", message: t("branchpeek.not_found") };
          return;
        }
        if (p.data == null) {
          this.preview = { kind: "error", message: t("branchpeek.too_large", { size: formatBytes(p.size) }) };
          return;
        }
        this.preview = { kind: "image", uri: `data:${p.mime};base64,${p.data}`, size: p.size };
        return;
      }
      if (kind === "pdf") {
        await this.loadPdf(1);
        return;
      }

      const r = await commands.readBranchFile(this.repo, this.source, path);
      if (my !== this.previewSeq) return;
      if (r.status === "ok") {
        this.preview = r.data.binary
          ? { kind: "binary", size: r.data.size }
          : { kind: "text", text: r.data.text, size: r.data.size, truncated: r.data.truncated };
      } else {
        this.preview = { kind: "error", message: be(r.error) || t("branchpeek.load_failed") };
      }
    } catch (e) {
      if (my !== this.previewSeq) return;
      this.preview = { kind: "error", message: t("branchpeek.load_failed_detail", { err: be(String(e)) }) };
    }
  }

  private async loadPdf(page: number): Promise<void> {
    const path = this.selected;
    if (!path) return;
    const my = ++this.previewSeq;
    this.preview = { kind: "loading" };
    try {
      const r = await commands.renderPdfPage(this.repo, this.source, path, page, 1400);
      if (my !== this.previewSeq) return;
      if (r.status !== "ok") {
        this.preview = { kind: "error", message: be(r.error) };
        return;
      }
      const p = r.data;
      if (!p) {
        this.preview = { kind: "error", message: t("branchpeek.not_found") };
        return;
      }
      this.preview = {
        kind: "pdf",
        uri: `data:image/png;base64,${p.data}`,
        page,
        pageCount: p.pageCount,
        width: p.width,
        height: p.height,
      };
    } catch (e) {
      if (my !== this.previewSeq) return;
      this.preview = { kind: "error", message: t("branchpeek.load_failed_detail", { err: be(String(e)) }) };
    }
  }

  setPage(page: number): void {
    if (this.preview.kind !== "pdf") return;
    if (page < 1 || page > this.preview.pageCount) return;
    void this.loadPdf(page);
  }

  async openExternal(): Promise<void> {
    const path = this.selected;
    if (!path || this.externalBusy) return;
    if (!IN_TAURI) {
      bridge.tama.set("celebrate");
      bridge.tama.say(t("branchpeek.demo_external"));
      return;
    }
    const my = ++this.externalSeq;
    this.externalBusy = true;
    bridge.tama.set("thinking");
    bridge.tama.say(t("branchpeek.opening"));
    try {
      const r = await commands.openBranchFileExternally(this.repo, this.source, path);
      // Drop a result that belongs to a file/branch the user has since left.
      if (my !== this.externalSeq || !this.open || this.selected !== path) return;
      if (r.status === "ok") {
        this.tempPath = r.data.path;
        bridge.tama.set("celebrate");
        bridge.tama.say(t("branchpeek.opened"));
      } else {
        bridge.tama.warn(be(r.error) || t("branchpeek.open_failed"));
      }
    } catch (e) {
      if (my !== this.externalSeq) return;
      bridge.tama.warn(t("branchpeek.open_failed_detail", { err: be(String(e)) }));
    } finally {
      if (my === this.externalSeq) this.externalBusy = false;
    }
  }

  /**
   * Check `branch` out into a temp worktree and open it as a project in the
   * user's editor. Defaults to the peeked branch; callable without the modal.
   */
  async openAsProject(branch?: string): Promise<void> {
    const target = branch ?? this.source;
    if (!target || this.projectBusy) return;
    if (!IN_TAURI) {
      bridge.tama.set("celebrate");
      bridge.tama.say(t("branchpeek.demo_project"));
      return;
    }
    // An explicit branch is the context-menu path: this.repo may be left over
    // from a past peek in another repo, so only trust it for the open modal.
    const repo =
      branch === undefined && this.open && this.repo ? this.repo : (bridge.CUR_REPO as unknown as string);
    const my = ++this.projectSeq;
    this.projectBusy = true;
    bridge.tama.set("thinking");
    bridge.tama.say(t("branchpeek.project_opening"));
    try {
      const r = await commands.openBranchAsProject(repo, target);
      if (my !== this.projectSeq) return;
      if (r.status === "ok") {
        bridge.tama.set("celebrate");
        if (r.data.stale) bridge.tama.say(t("branchpeek.project_stale"));
        else if (r.data.openedWith === "system") bridge.tama.say(t("branchpeek.project_set_editor"));
        else bridge.tama.say(t("branchpeek.project_opened", { branch: target }));
      } else {
        bridge.tama.warn(be(r.error) || t("branchpeek.project_failed"));
      }
    } catch (e) {
      if (my !== this.projectSeq) return;
      bridge.tama.warn(t("branchpeek.project_failed_detail", { err: be(String(e)) }));
    } finally {
      if (my === this.projectSeq) this.projectBusy = false;
    }
  }

  async copyTempPath(): Promise<void> {
    if (!this.tempPath) return;
    try {
      await navigator.clipboard.writeText(this.tempPath);
      bridge.tama.set("celebrate");
      bridge.tama.say(t("branchpeek.copied"));
    } catch {
      bridge.tama.warn(t("branchpeek.copy_failed"));
    }
  }
}

export const branchPeekCtrl = new BranchPeekState();

/**
 * ⌘K "Remove temp worktrees": list this repo's peek worktrees, confirm via the
 * typed-phrase danger scrim only if one has uncommitted edits, then remove.
 * Never called automatically — listing is the user's explicit action.
 */
export async function cleanupPeekWorktrees(repo: string): Promise<void> {
  if (!IN_TAURI) {
    bridge.tama.set("celebrate");
    bridge.tama.say(t("branchpeek.demo_cleanup"));
    return;
  }
  const remove = async () => {
    try {
      const r = await commands.removePeekWorktrees(repo);
      if (r.status === "ok") {
        bridge.tama.set("celebrate");
        bridge.tama.say(t("branchpeek.cleanup_done", { n: r.data }));
      } else {
        bridge.tama.warn(be(r.error) || t("branchpeek.cleanup_failed"));
      }
    } catch (e) {
      bridge.tama.warn(t("branchpeek.cleanup_failed_detail", { err: be(String(e)) }));
    }
  };
  try {
    const r = await commands.listPeekWorktrees(repo);
    if (r.status !== "ok") {
      bridge.tama.warn(be(r.error) || t("branchpeek.cleanup_failed"));
      return;
    }
    if (r.data.length === 0) {
      bridge.tama.say(t("branchpeek.cleanup_none"));
      return;
    }
    const dirty = r.data.filter((w) => w.dirty).length;
    if (dirty === 0) {
      await remove();
      return;
    }
    const name = repo.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || repo;
    bridge.tama.set("danger");
    bridge.tama.say(t("branchpeek.cleanup_arm", { n: dirty }), 6000);
    bridge.armDanger({
      title: t("branchpeek.cleanup_title"),
      steps: false,
      desc: t("branchpeek.cleanup_desc", { n: dirty }),
      lose: t("branchpeek.cleanup_lose", { n: dirty }),
      note: t("branchpeek.cleanup_note"),
      name,
      phrase: name,
      typeNoun: t("branchpeek.cleanup_type_noun"),
      typeVerb: t("branchpeek.cleanup_type_verb"),
      confirmLabel: t("branchpeek.cleanup_confirm"),
      onConfirm: remove,
    });
  } catch (e) {
    bridge.tama.warn(t("branchpeek.cleanup_failed_detail", { err: be(String(e)) }));
  }
}
