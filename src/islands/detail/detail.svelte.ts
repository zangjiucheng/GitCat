// Commit detail panel — controller (Svelte 5 runes singleton).
//
// Owns the right-hand `#detail` pane: author/committer split, gpg badge,
// refs-here, snapshot coverage, diffstat, file tree, and the syntax-
// highlighted diff itself. Async-loads the real diff on selection (race-
// guarded by a private monotonic counter — same shape as the old module-level
// DETAIL_SEQ, just an instance field now) and falls back to small canned demo
// data in design mode (mirrors reflog/rerere's DEMO convention).
//
// `commitMeta` moved in wholesale (its only caller was the old legacy
// `select()`, which now delegates here) — everything ELSE it depends on
// (G/BACKEND/AUTHORS/hhex/msgOf/fakeAgo/relTime) is shared with other
// not-yet-migrated legacy code, so those stay bridged from legacy/main.ts.

import { commands, type Containment } from "../../ipc/bindings";
import * as bridge from "../../legacy/bridge";
import { t, be } from "@/i18n/i18n.svelte.ts";
import type { CommitDetail, CommitSignature, FoldInfo, SigStatus } from "../../ipc/bindings";
import { resolver } from "../resolver/resolver.svelte.ts";
import { blameCtrl } from "../blame/blame.svelte.ts";
import { fileHistoryCtrl } from "../filehistory/filehistory.svelte.ts";
import { externalToolsCtrl } from "../externaltools/externaltools.svelte.ts";
import { pluginLanguagesCtrl } from "../pluginlanguages/pluginlanguages.svelte.ts";
import { settingsCtrl } from "../settings/settings.svelte.ts";
import { IN_TAURI, DIFF_ONLY_WINDOW } from "../../ipc/env";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { previewKind } from "../diffpreview/preview-kind";
import { copyToClipboard } from "../../legacy/clipboard.ts";
import { contextMenuCtrl } from "../contextmenu/contextmenu.svelte.ts";
import { filePathMenuItems } from "../contextmenu/fileitems.ts";
import { dirPathMenuItems } from "../contextmenu/diritems.ts";
import { buildDiffRows } from "./diffrows.ts";

function esc(s: unknown): string {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] as string);
}

/** Design mode: a stable pseudo-answer per row, so the section shows each case. */
function demoContainment(r: number): Containment {
  const onHead = r % 5 !== 3;
  return {
    onHead,
    head: "main",
    refs: onHead ? [{ name: "main", kind: "local" }, { name: "origin/main", kind: "remote" }] : [{ name: "feat/inline-diff", kind: "local" }],
    totalRefs: onHead ? 2 : 1,
    equivalent: !onHead && r % 10 === 3 ? { sha: "c0ffee0000000000000000000000000000000000", subject: "The same fix, picked onto main", how: "trailer" } : null,
    scanCapped: false,
    patchSkipped: false,
  };
}

// Signature badge: [css class, label, tooltip]. "checking" is the transient
// state while commit_signature is in flight for the selected commit.
export type SigBadgeState = SigStatus | "checking";
export type SigBadge = [string, string, string];
// How long the selection must stay on one commit before its signature is
// verified (see loadSignature).
const SIG_DEBOUNCE_MS = 150;
// Extra tooltip line per verdict — the part a one-word badge can't say.
const SIG_NOTE: Partial<Record<SigBadgeState, string>> = {
  untrusted: "detail.sig_untrusted_note",
  expired: "detail.sig_expired_note",
  bad: "detail.sig_bad_note",
  unverified: "detail.sig_unverified_note",
};

/** Badge for a verdict. `sig` (git's signer/key/reason) feeds the tooltip; `extra` is a caller-supplied reason (e.g. a timeout). */
export function sigBadge(state: SigBadgeState, sig?: CommitSignature | null, extra?: string): SigBadge {
  const lines: string[] = [];
  if (sig?.signer) lines.push(t("detail.sig_signer", { name: sig.signer }));
  const key = sig?.fingerprint || sig?.key;
  if (key) lines.push(t("detail.sig_key", { key }));
  const note = SIG_NOTE[state];
  if (note) lines.push(t(note));
  if (sig?.detail) lines.push(sig.detail);
  if (extra) lines.push(extra);
  return [state, t("detail.sig_" + state), lines.join("\n")];
}

type RefChip = { n: string; t: "tag" | "remote" | "head" };
type CommitVM = {
  row: number;
  subject: string;
  sha: string;
  an: { n: string; e: string; d: string; abs: string };
  cm: { n: string; e: string; d: string; abs: string };
  differ: boolean;
  // Demo (design-mode) commits only — a deterministic MOCK verdict. Live
  // commits carry null here: their real verdict is fetched lazily into
  // DetailState.sig (see loadSignature), never derived from commit metadata.
  gpg: SigStatus | null;
  refs: RefChip[];
  add: number;
  del: number;
  merge: boolean;
};

// Placeholder author/committer identity for selectBySha's sha-only CommitVM
// below — a diff-only window (see DIFF_ONLY_WINDOW) never has a graph row to
// read real identities from, and the expanded-diff modal it drives is the
// ONE renderer of `commit` that never shows an/cm at all (just subject + sha
// — see Detail.svelte's `.diffx-head-main`), so an empty identity is never
// actually displayed, just structurally required by CommitVM.
const EMPTY_IDENT = { n: "", e: "", d: "", abs: "" };

type FileEntry = { p: string; st: string; add: number; del: number; oldPath: string | null };
type TreeFile = FileEntry & { name: string; i: number };
// `path` = the dir's full path ("" for the root) so folder collapse state
// (see `collapsedDirs`) keys each folder stably across the tree re-deriving.
export type TreeDir = { dirs: Record<string, TreeDir>; files: TreeFile[]; path: string };
type DiffFile = { lang: string; lines: [string, string][]; truncated: boolean; binary: boolean };

export type DiffRow =
  | { kind: "hunk"; text: string }
  | { kind: "line"; ln: number | ""; mk: string; cls: string; html: string }
  | { kind: "note"; text: string }
  // #37: an image/PDF file — render a visual before/after instead of a note.
  // The row carries the two diff sides as `rev` tokens preview_blob resolves.
  | { kind: "preview"; repo: string; path: string; oldPath: string | null; newRev: string; oldRev: string };

type Hero = { kind: "loaded"; n: number; ms: number } | { kind: "empty" };

// Demo data (design-mode only) — a small canned changeset, same spirit as the
// other islands' DEMO constants so the browser preview still shows a full
// detail panel without a real backend.
const DEMO_CHANGED: FileEntry[] = [
  { p: "src/auth/session.ts", st: "M", add: 22, del: 5, oldPath: null },
  { p: "src/auth/token.ts", st: "M", add: 11, del: 7, oldPath: null },
  { p: "src/ui/LoginForm.tsx", st: "A", add: 5, del: 0, oldPath: null },
];
const DEMO_DIFFS: Record<string, DiffFile> = {
  "src/auth/session.ts": {
    lang: "ts",
    truncated: false,
    binary: false,
    lines: [
      ["@@", "@@ -18,6 +18,9 @@ export function createSession(user) {"],
      [" ", "  const store = new TokenStore();"],
      ["-", "  const ttl = 900;"],
      ["+", "  const ttl = 3600; // extended, see #482"],
      ["+", "  const limiter = rateLimit({ windowMs: 60000, max: 30 });"],
      [" ", "  return sign({ user, ttl }, secret);"],
      ["+", "  // audit: Safety Manager seals a snapshot before mutation"],
    ],
  },
  "src/auth/token.ts": {
    lang: "ts",
    truncated: false,
    binary: false,
    lines: [
      ["@@", "@@ -4,3 +4,4 @@"],
      ["-", "export const refresh = (t) => rotate(t);"],
      ["+", "export const refresh = (t, opts = {}) => rotate(t, opts);"],
    ],
  },
  "src/ui/LoginForm.tsx": {
    lang: "ts",
    truncated: false,
    binary: false,
    lines: [
      ["@@", "@@ -0,0 +1,5 @@"],
      ["+", "export function LoginForm() {"],
      ["+", "  const [err, setErr] = useState(null);"],
      ["+", "  return submit(err);"],
      ["+", "}"],
    ],
  },
};

class DetailState {
  commit = $state<CommitVM | null>(null);
  // A focus-mode fold row is selected: a run of commits shown as one graph
  // row. Never set together with `commit` — a fold is not a commit, and none
  // of the commit view's actions (diff, revert, copy sha, blame) mean anything
  // for it.
  fold = $state<FoldInfo | null>(null);
  hero = $state<Hero | null>(null);
  bodyText = $state("");
  copied = $state(false);
  diffstat = $state<{ add: number; del: number; files: number; truncated: boolean } | null>(null);
  treeLoading = $state(false);
  diffLoading = $state(false);
  selectedFile = $state<string | null>(null);
  diffHeader = $state("");
  diffRows = $state<DiffRow[]>([]);
  // Full-page diff popup (see Detail.svelte's expand button in .diff-file-h)
  // — reads the SAME diffHeader/diffRows/tree above, so there's nothing to
  // sync: the modal just renders bigger, not different, content.
  diffExpanded = $state(false);
  // Which file-tree row's Blame/History click is mid-`plumbingInspect`
  // (deleted-file rows only — see blameFile()/historyFile()'s own doc
  // comment) — lets the row swap those two buttons for a spinner instead of
  // showing nothing while that extra round trip is in flight.
  resolvingDeletedFileFor = $state<string | null>(null);
  // The selected live commit's signature verdict, fetched lazily and
  // separately from the diff (see loadSignature). `forSha` is the row sha it
  // was requested for — the badge only trusts it while that is still the
  // selected commit.
  sig = $state<{ forSha: string; badge: SigBadge } | null>(null);
  private sigSeq = 0;
  // Where the selected live commit is (see loadContainment): on the current
  // branch or not, the refs that contain it, a copy of it on HEAD. Same
  // forSha guard as `sig`.
  contain = $state<{ forSha: string; data: Containment | null; error: string | null } | null>(null);
  private containSeq = 0;

  // $state (not a plain field): `tree` below is a getter over this, and it's
  // now read from TWO template call sites (the embedded file list and the
  // expanded-diff modal's copy — see Detail.svelte). A plain field only
  // "worked" for the first call site by accident, piggybacking on the
  // sibling `{#if treeLoading}` branch switch to force a re-evaluation; the
  // second call site has no such guard and rendered a permanently-stale
  // (usually empty, since loadCommitDetail fills this in asynchronously)
  // snapshot with no way to react to the real update landing.
  private curChanged = $state<FileEntry[]>([]);
  private curDiffs: Record<string, DiffFile> = {};
  private detailSeq = 0;
  // What deselect() (clicking empty canvas space) should restore — the
  // "loaded" hero's n/ms if a graph is open, or null when there's no repo
  // open at all (deselect then falls back to the empty-state hero).
  private lastHero: { n: number; ms: number } | null = null;

  private commitMeta(r: number): CommitVM | null {
    const BACKEND: any = bridge.BACKEND,
      G: any = bridge.G;
    if (BACKEND) {
      const m = BACKEND.rows[r];
      if (!m) return null;
      const differ = m.an.n !== m.cm.n || m.an.e !== m.cm.e || m.an.t !== m.cm.t;
      const refs: RefChip[] = m.refs.map((x: any) => ({
        n: x.n,
        t: x.t === "tag" ? "tag" : x.t === "remote" ? "remote" : "head",
      }));
      return {
        row: r,
        subject: m.subject,
        sha: m.sha,
        an: { n: m.an.n, e: m.an.e, d: bridge.relTime(m.an.t), abs: bridge.absTime(m.an.t) },
        cm: { n: m.cm.n, e: m.cm.e, d: bridge.relTime(m.cm.t), abs: bridge.absTime(m.cm.t) },
        differ,
        gpg: null, // real verdict arrives via loadSignature()
        refs,
        add: 0,
        del: 0,
        merge: !!(G && G.isMerge[r]),
      };
    }
    const a = bridge.AUTHORS[(Math.imul(r, 2654435761) >>> 5) % bridge.AUTHORS.length];
    const rebased = (r % 7 === 0 && r > 0) || G.isMerge[r];
    // fakeAgo(r) itself only returns a formatted "Xm/Xh/Xd" string, not a raw
    // timestamp — this mirrors its own r*2+3-minutes-ago formula so an
    // absolute date can be derived for the demo path too (see bridge.absTime,
    // the real-mode counterpart just below).
    const fakeEpoch = (rr: number) => Date.now() / 1000 - (rr * 2 + 3) * 60;
    const cm = rebased
      ? { n: "GitCat (rebase)", e: "noreply@gitcat.dev", d: bridge.fakeAgo(Math.max(0, r - 2)) + " ago", abs: bridge.absTime(fakeEpoch(Math.max(0, r - 2))) }
      : { n: a.n, e: a.e, d: bridge.fakeAgo(r) + " ago", abs: bridge.absTime(fakeEpoch(r)) };
    // MOCK, design mode only: a stable pseudo-verdict from the row number so the
    // browser preview shows every badge colour. Never used for a real repo.
    const gpg: SigStatus = r % 11 === 0 ? "none" : (bridge.hhex(r).charCodeAt(1) & 7) === 0 ? "bad" : "good";
    const refs: RefChip[] = [];
    if (r === 0) refs.push({ n: "HEAD", t: "head" }, { n: "main", t: "head" });
    const gr = G.refs[r];
    if (gr && r !== 0) refs.push({ n: gr.label, t: gr.kind === "tag" ? "tag" : gr.kind === "head" ? "head" : "remote" });
    const add = 8 + ((r * 13) % 40),
      del = (r * 7) % 20;
    return {
      row: r,
      subject: bridge.msgOf(r),
      sha: bridge.hhex(r),
      an: { n: a.n, e: a.e, d: bridge.fakeAgo(r) + " ago", abs: bridge.absTime(fakeEpoch(r)) },
      cm,
      differ: rebased,
      gpg,
      refs,
      add,
      del,
      merge: !!G.isMerge[r],
    };
  }

  get coverage(): { ago: string } | null {
    const c = this.commit,
      G: any = bridge.G;
    if (!c || !G) return null;
    const snaps: number[] = G.snapRows || [];
    let cov = -1;
    for (let i = snaps.length - 1; i >= 0; i--) {
      if (snaps[i] <= c.row) {
        cov = snaps[i];
        break;
      }
    }
    return cov >= 0 ? { ago: G.snapTs[cov] } : null;
  }

  get gpgBadge(): SigBadge {
    const c = this.commit;
    if (!c) return sigBadge("none");
    // Design mode: the deterministic MOCK verdict, labelled as such.
    if (c.gpg) return [c.gpg, t("detail.sig_" + c.gpg), t("detail.sig_demo")];
    return this.sig && this.sig.forSha === c.sha ? this.sig.badge : sigBadge("checking");
  }

  /**
   * Ask git for the selected commit's signature verdict. Separate from
   * loadCommitDetail on purpose: verification runs gpg/ssh-keygen/gpgsm and
   * can be slow, so the diff never waits on it (and the commit list never
   * asks at all). Race-guarded like the diff: only the latest selection's
   * answer lands. A failure (timeout, no git) shows as "not verified", never
   * as "bad" or "unsigned".
   */
  private async loadSignature(sha: string) {
    const myReq = ++this.sigSeq;
    // Debounce: holding j/k through the graph selects a commit per keypress,
    // and each verification spawns gpg/ssh-keygen/gpgsm (through wsl.exe for
    // a WSL repo). Only ask once the selection has settled.
    await new Promise((r) => setTimeout(r, SIG_DEBOUNCE_MS));
    if (myReq !== this.sigSeq) return;
    let badge: SigBadge;
    try {
      const r = await commands.commitSignature(bridge.CUR_REPO as unknown as string, sha);
      if (r.status !== "ok") throw new Error(be(r.error));
      badge = sigBadge(r.data.status, r.data);
    } catch (e) {
      badge = sigBadge("unverified", null, e instanceof Error ? e.message : String(e));
    }
    if (myReq !== this.sigSeq) return; // a newer selection superseded this one
    this.sig = { forSha: sha, badge };
  }

  /**
   * Ask where the selected commit is. Separate from loadCommitDetail for the
   * same reason as the signature: `for-each-ref --contains` and the copy scan
   * walk history, and the diff never waits on them. Debounced and
   * race-guarded the same way.
   */
  private async loadContainment(sha: string) {
    const myReq = ++this.containSeq;
    this.contain = null;
    await new Promise((r) => setTimeout(r, SIG_DEBOUNCE_MS));
    if (myReq !== this.containSeq) return;
    let next: { forSha: string; data: Containment | null; error: string | null };
    try {
      const r = await commands.commitContainment(bridge.CUR_REPO as unknown as string, sha);
      next = r.status === "ok" ? { forSha: sha, data: r.data, error: null } : { forSha: sha, data: null, error: be(r.error) };
    } catch (e) {
      next = { forSha: sha, data: null, error: String(e) };
    }
    if (myReq !== this.containSeq) return; // a newer selection superseded this one
    this.contain = next;
  }

  /** The containment answer for the commit on screen, or null while it's being asked. */
  get containment(): { data: Containment | null; error: string | null } | null {
    const c = this.commit;
    return c && this.contain && this.contain.forSha === c.sha ? this.contain : null;
  }

  /** Select the copy of this commit that is on HEAD. */
  goToEquivalent() {
    const eq = this.containment?.data?.equivalent;
    if (!eq) return;
    if (!bridge.goToOid(eq.sha)) bridge.tama.warn(t("detail.contain_copy_not_loaded", { sha: eq.sha.slice(0, 7) }));
  }

  // Whether the "Revert commit" button should be disabled: the existing
  // `resolver.busy` re-entrancy guard, OR the selected commit being a merge.
  // `git revert` refuses a merge commit with a jargon-y "commit X is a merge
  // but no -m option was given" unless `-m`/`--mainline` is given, which
  // revert_start deliberately doesn't support (see git_revert.rs's module doc).
  // Cherry-pick DID share this limit, but now handles a merge by asking which
  // parent is the mainline (resolver.startPick → merge_parents → the mainline
  // chooser); revert has no such chooser yet, so its button stays disabled for
  // a merge. A natural follow-up is to give revert the same mainline chooser.
  get revertDisabled(): boolean {
    return resolver.busy || !!this.commit?.merge;
  }

  get tree(): TreeDir {
    const root: TreeDir = { dirs: {}, files: [], path: "" };
    this.curChanged.forEach((f, i) => {
      const parts = String(f.p).split("/");
      let n = root;
      parts.forEach((seg, j) => {
        if (j === parts.length - 1) {
          n.files.push({ ...f, name: seg, i });
        } else {
          n.dirs[seg] = n.dirs[seg] || { dirs: {}, files: [], path: n.path ? n.path + "/" + seg : seg };
          n = n.dirs[seg];
        }
      });
    });
    return root;
  }

  // ── folder collapse state for the Changes tree (Collapse all / Expand all +
  // per-folder toggle) — see WorkdirState's copy for the same design. Default
  // expanded: a folder is open UNLESS its path is in this set. Keyed by dir
  // path, so the inline tree and the full-page diff popup (which render the
  // SAME commit's tree) stay in sync. Reassigned, never mutated in place.
  // Reset per commit in select() so each commit opens fully expanded.
  collapsedDirs = $state<Set<string>>(new Set());
  treeHasDirs = $derived(Object.keys(this.tree.dirs).length > 0);
  isDirCollapsed(path: string): boolean {
    return this.collapsedDirs.has(path);
  }
  setDirOpen(path: string, open: boolean) {
    if (open === !this.collapsedDirs.has(path)) return; // already in that state
    const next = new Set(this.collapsedDirs);
    if (open) next.delete(path);
    else next.add(path);
    this.collapsedDirs = next;
  }
  private eachDirPath(node: TreeDir, out: string[]) {
    for (const seg in node.dirs) {
      const child = node.dirs[seg];
      out.push(child.path);
      this.eachDirPath(child, out);
    }
  }
  collapseAllDirs() {
    const paths: string[] = [];
    this.eachDirPath(this.tree, paths);
    this.collapsedDirs = new Set(paths);
  }
  expandAllDirs() {
    if (this.collapsedDirs.size) this.collapsedDirs = new Set();
  }

  // Whether a long commit-message body is expanded (the "Show more/less"
  // toggle in Detail.svelte). Reset per commit in select() so each opens
  // collapsed.
  bodyExpanded = $state(false);
  // "Too long to show inline" heuristic — 6+ lines or 360+ chars — drives the
  // clamp + Show more/less toggle (see Detail.svelte). Cheap text check; no DOM
  // measurement needed.
  bodyLong = $derived(
    this.bodyText !== "loading…" && ((this.bodyText.match(/\n/g)?.length ?? 0) >= 6 || this.bodyText.length > 360),
  );
  toggleBody() {
    this.bodyExpanded = !this.bodyExpanded;
  }

  /**
   * Is the panel already showing this exact commit?
   *
   * Matched on SHA, never on the row index: reloadGraph() rebuilds the rows,
   * so row 0 after a reload is not necessarily row 0 before it, and matching
   * on the index would put one commit's message over another's diff.
   *
   * "Showing" covers a load still in flight as well as a finished one — the
   * request that is already running will land on its own (detailSeq guards
   * staleness), so restarting it would only re-blank what it is about to
   * fill. A load that FAILED is deliberately not included: diffstat stays
   * null there, so this returns false and the select below retries it.
   */
  private alreadyShowing(c: CommitVM | null): boolean {
    if (!c || !this.commit || c.sha !== this.commit.sha) return false;
    return this.diffstat !== null || this.treeLoading || this.diffLoading;
  }

  select(row: number) {
    // Fire-and-forget, lazy + cached (see its own doc comment): warms up
    // plugin-contributed diff syntax grammars as early as the FIRST commit
    // selection of the session, well before any diff row actually calls
    // bridge.resolveLang/highlight — rather than only on first ⌘K open,
    // which a diff view can easily precede.
    void pluginLanguagesCtrl.ensureLoaded();

    // A fold row has no sha (""), so it must never reach commitMeta or
    // commit_detail. Every graph selection comes through here (canvas click,
    // the arrow keys, j/k, ⌘K, a reselect after reload), so this is the one
    // guard they all share.
    const fold = (bridge.BACKEND as any)?.rows?.[row]?.fold as FoldInfo | null | undefined;
    if (fold) {
      this.showFold(fold);
      return;
    }
    this.fold = null;

    const c = this.commitMeta(row);

    // A commit is immutable. While the sha is unchanged its message, file
    // tree and diff cannot have changed either — so re-selecting it has
    // nothing to fetch and nothing to rebuild.
    //
    // This is the COMMON path, not a rare one: reloadGraph() runs after every
    // commit, pull, push and bisect step, and on every file-watcher tick that
    // notices the repo moved, and it restores the selection by sha through
    // pendingReselect. Falling through to the teardown below flashed the
    // whole panel — body to "loading…", file tree and diff to empty, both
    // spinners on — and then spent a round trip rebuilding byte-identical
    // content. It also threw away three things the user had chosen: which
    // file they were reading, whether the long message was expanded, and
    // which folders they had collapsed.
    //
    // What CAN change is what points AT the commit — a branch moved onto it,
    // or a new tag — so `commit` is still refreshed from commitMeta. That is
    // a cheap object swap; the ref chips update in place and nothing else
    // moves.
    if (this.alreadyShowing(c)) {
      this.commit = c;
      this.hero = null;
      return;
    }

    this.commit = c;
    this.hero = null;
    this.copied = false;
    if (this.collapsedDirs.size) this.collapsedDirs = new Set(); // each commit opens fully expanded
    this.bodyExpanded = false; // long-message toggle resets per commit
    if (!c) return;
    const live = !!bridge.BACKEND;
    if (live) {
      this.bodyText = "loading…";
      this.treeLoading = true;
      this.diffLoading = true;
      this.curChanged = [];
      this.curDiffs = {};
      this.diffstat = null;
      this.selectedFile = null;
      this.diffHeader = "";
      this.diffRows = [];
      this.loadCommitDetail(row);
      void this.loadSignature(c.sha); // in parallel — never gates the diff
      void this.loadContainment(c.sha); // likewise
    } else {
      this.contain = { forSha: c.sha, data: demoContainment(row), error: null };
      this.bodyText = c.merge
        ? "Merge commit — reconciles two lines of history."
        : "Part of the feature/login work. Signed-off and covered by an auto-snapshot.";
      this.curChanged = DEMO_CHANGED;
      this.curDiffs = DEMO_DIFFS;
      this.diffstat = { add: c.add, del: c.del, files: DEMO_CHANGED.length, truncated: false };
      this.treeLoading = false;
      this.diffLoading = false;
      this.selectFile();
    }
  }

  private async loadCommitDetail(row: number) {
    const BACKEND: any = bridge.BACKEND;
    const m = BACKEND && BACKEND.rows[row];
    if (!m) return;
    const myReq = ++this.detailSeq;
    try {
      const r = await commands.commitDetail(bridge.CUR_REPO as unknown as string, m.sha);
      if (myReq !== this.detailSeq) return; // a newer selection superseded this one
      if (r.status !== "ok") throw new Error(be(r.error));
      const d: CommitDetail = r.data;
      const files = Array.isArray(d.fileTree) ? d.fileTree : [];
      this.curChanged = files.map((f) => ({ p: f.path, st: f.status, add: f.additions | 0, del: f.deletions | 0, oldPath: f.oldPath ?? null }));
      this.curDiffs = {};
      files.forEach((f) => {
        const lines: [string, string][] = [];
        (f.hunks || []).forEach((h) => {
          lines.push(["@@", h.header]);
          (h.lines || []).forEach((l) => lines.push([l.kind, l.text]));
        });
        this.curDiffs[f.path] = { lang: bridge.resolveLang(f.path), lines, truncated: !!f.truncated, binary: !!f.binary };
      });
      this.bodyText = d.body && d.body.trim() ? d.body : "(no message body)";
      this.diffstat = {
        add: d.additions | 0,
        del: d.deletions | 0,
        files: d.filesChanged != null ? d.filesChanged : this.curChanged.length,
        truncated: !!d.truncated,
      };
      this.treeLoading = false;
      this.diffLoading = false;
      this.selectFile();
    } catch (e) {
      if (myReq !== this.detailSeq) return;
      this.diffstat = null;
      this.bodyText = /loading/.test(this.bodyText) ? "" : this.bodyText;
      this.treeLoading = false;
      this.diffLoading = false;
      this.diffHeader = "";
      this.diffRows = [{ kind: "note", text: "diff unavailable — " + String(e) }];
      console.error("commit_detail failed", e);
    }
  }

  // The DIFF_ONLY_WINDOW boot path's entry point (legacy/main.ts) — loads
  // ONE commit's diff directly off (repo, sha), with no graph row to read a
  // CommitVM from (a diff-only window never streams the graph at all; see
  // env.ts's own doc comment on DIFF_ONLY_WINDOW for why). A parallel copy of
  // loadCommitDetail's own fetch-and-populate body, not a shared refactor of
  // it: loadCommitDetail is the proven, exercised-on-every-click path for
  // every normal window, and this is a genuinely different caller (no row,
  // no `alreadyShowing` reselect-is-a-no-op short-circuit — a diff-only
  // window selects exactly once, at boot) — folding them into one shared
  // helper would only risk the common path for a rare one's sake.
  async selectBySha(repo: string, sha: string): Promise<void> {
    this.fold = null;
    this.commit = { row: -1, subject: "", sha, an: EMPTY_IDENT, cm: EMPTY_IDENT, differ: false, gpg: "none", refs: [], add: 0, del: 0, merge: false };
    this.hero = null;
    this.bodyText = "loading…";
    this.treeLoading = true;
    this.diffLoading = true;
    this.curChanged = [];
    this.curDiffs = {};
    this.diffstat = null;
    this.selectedFile = null;
    this.diffHeader = "";
    this.diffRows = [];
    const myReq = ++this.detailSeq;
    try {
      const r = await commands.commitDetail(repo, sha);
      if (myReq !== this.detailSeq) return;
      if (r.status !== "ok") throw new Error(be(r.error));
      const d: CommitDetail = r.data;
      this.commit = { ...this.commit!, subject: d.subject, sha: d.shortSha || sha };
      const files = Array.isArray(d.fileTree) ? d.fileTree : [];
      this.curChanged = files.map((f) => ({ p: f.path, st: f.status, add: f.additions | 0, del: f.deletions | 0, oldPath: f.oldPath ?? null }));
      this.curDiffs = {};
      files.forEach((f) => {
        const lines: [string, string][] = [];
        (f.hunks || []).forEach((h) => {
          lines.push(["@@", h.header]);
          (h.lines || []).forEach((l) => lines.push([l.kind, l.text]));
        });
        this.curDiffs[f.path] = { lang: bridge.resolveLang(f.path), lines, truncated: !!f.truncated, binary: !!f.binary };
      });
      this.bodyText = d.body && d.body.trim() ? d.body : "(no message body)";
      this.diffstat = {
        add: d.additions | 0,
        del: d.deletions | 0,
        files: d.filesChanged != null ? d.filesChanged : this.curChanged.length,
        truncated: !!d.truncated,
      };
      this.treeLoading = false;
      this.diffLoading = false;
      this.selectFile();
    } catch (e) {
      if (myReq !== this.detailSeq) return;
      this.diffstat = null;
      this.bodyText = "";
      this.treeLoading = false;
      this.diffLoading = false;
      this.diffHeader = "";
      this.diffRows = [{ kind: "note", text: "diff unavailable — " + String(e) }];
      console.error("commit_detail failed", e);
    }
  }

  // Render the diff for `path`, or the default (first) file when omitted —
  // mirrors the legacy renderDiff(path)'s explicit-vs-fallback distinction.
  //
  // All the per-file diffs for this commit are already prefetched (curDiffs),
  // so this never awaits anything — but the syntax-highlighting loop below
  // (bridge.highlight() per line, up to MAX_LINES_PER_FILE=2000) is real,
  // synchronous work that used to run inline with zero opportunity for the
  // browser to paint anything first: clicking a large changed file just
  // froze with no visible change until the whole loop finished. diffLoading
  // is now set FIRST (the view already renders a spinner for it — see
  // Detail.svelte's `.diffview` block, shared with the commit-level loader),
  // and the actual highlighting is deferred one macrotask via setTimeout so
  // that flag change gets a real paint before the expensive loop starts.
  selectFile(path?: string) {
    const explicit = path != null;
    const keys = Object.keys(this.curDiffs || {});
    const resolved = path || (this.curChanged[0] && this.curChanged[0].p) || keys[0];
    this.selectedFile = resolved ?? null;
    this.diffHeader = resolved || "";
    this.diffLoading = true;
    setTimeout(() => this.renderSelectedFileDiff(resolved, explicit), 0);
  }

  private renderSelectedFileDiff(resolved: string | undefined, explicit: boolean): void {
    try {
      let d = resolved ? this.curDiffs[resolved] : undefined;
      if (!d && !explicit) d = this.curDiffs[Object.keys(this.curDiffs || {})[0]];
      if (!d) {
        this.diffRows = [{ kind: "note", text: "no textual diff" }];
        return;
      }
      if (d.binary) {
        // #37: images/PDFs get a visual before/after instead of the placeholder.
        // Old side is the first-parent tree ("<sha>^"), new side this commit
        // ("<sha>"); an add/delete/rename resolves one side to absent in the
        // backend, which the preview renders as a single side.
        if (IN_TAURI && this.commit && resolved && previewKind(resolved)) {
          const ce = this.curChanged.find((c) => c.p === resolved);
          this.diffRows = [
            {
              kind: "preview",
              repo: bridge.CUR_REPO as unknown as string,
              path: resolved,
              oldPath: ce?.oldPath ?? null,
              newRev: this.commit.sha,
              oldRev: this.commit.sha + "^",
            },
          ];
          return;
        }
        this.diffRows = [{ kind: "note", text: "binary file — not shown" }];
        return;
      }
      // Shared with the two-commit compare (#49) — see diffrows.ts for why the
      // line numbering in particular is not duplicated.
      this.diffRows = buildDiffRows(d);
    } finally {
      this.diffLoading = false;
    }
  }

  // "Blame" button in the file tree row — resolves the right (commit, file)
  // pair per the row's own status (see the design's "deleted/renamed-away
  // files" note): the tree only ever shows ONE row per changed file, at its
  // path IN THIS COMMIT — for A/M/T and for R/C (the row's `f.p` is the
  // rename's NEW path, which does exist in this commit's own tree) that's
  // simply `(commit.sha, f.p)`. A `D` (deleted) row has nothing at `f.p` in
  // THIS commit's tree — only its PARENT's tree still has it — so it needs
  // the first-parent sha instead ("blame the file as it last existed"),
  // resolved via the same `<sha>^` revspec `plumbing_inspect` already
  // supports (ordinary git rev syntax for "first parent"), rather than
  // adding new backend plumbing just for this one case.
  async blameFile(f: { p: string; st: string; oldPath: string | null }) {
    const c = this.commit;
    if (!c) return;
    const repo = bridge.CUR_REPO as unknown as string;
    if (f.st !== "D") {
      blameCtrl.openFor(repo, c.sha, f.p, f.oldPath);
      return;
    }
    if (!IN_TAURI) {
      // design-mode preview: no real parent to resolve — best-effort, same
      // (commit, file) pair as any other status, just for the canned demo.
      blameCtrl.openFor(repo, c.sha, f.p, f.oldPath);
      return;
    }
    this.resolvingDeletedFileFor = f.p;
    try {
      const r = await commands.plumbingInspect(repo, c.sha + "^");
      if (r.status === "ok" && r.data.kind === "commit") {
        blameCtrl.openFor(repo, r.data.sha, f.p, f.oldPath);
      } else {
        bridge.tama.warn(t("detail.parent_blame_failed"));
      }
    } catch (e) {
      bridge.tama.warn(t("detail.parent_resolve_failed", { e: String(e) }));
    } finally {
      this.resolvingDeletedFileFor = null;
    }
  }

  // "History" button in the file tree row — sibling of blameFile() above,
  // resolving the identical (commit, file) pair via the identical
  // deleted-file `<sha>^` special case (see blameFile's own comment for the
  // full "which commit's tree do we resolve this path against" reasoning;
  // not repeated here since it's exactly the same need).
  async historyFile(f: { p: string; st: string; oldPath: string | null }) {
    const c = this.commit;
    if (!c) return;
    const repo = bridge.CUR_REPO as unknown as string;
    if (f.st !== "D") {
      fileHistoryCtrl.openFor(repo, c.sha, f.p, f.oldPath);
      return;
    }
    if (!IN_TAURI) {
      // design-mode preview: no real parent to resolve — best-effort, same
      // (commit, file) pair as any other status, just for the canned demo.
      fileHistoryCtrl.openFor(repo, c.sha, f.p, f.oldPath);
      return;
    }
    this.resolvingDeletedFileFor = f.p;
    try {
      const r = await commands.plumbingInspect(repo, c.sha + "^");
      if (r.status === "ok" && r.data.kind === "commit") {
        fileHistoryCtrl.openFor(repo, r.data.sha, f.p, f.oldPath);
      } else {
        bridge.tama.warn(t("detail.parent_history_failed"));
      }
    } catch (e) {
      bridge.tama.warn(t("detail.parent_resolve_failed", { e: String(e) }));
    } finally {
      this.resolvingDeletedFileFor = null;
    }
  }

  // "Open in external diff" button in the file tree row — sibling of
  // blameFile()/historyFile() above, but does NOT need either's deleted-file
  // `<sha>^` special case: a two-revision `fromRev..toRev` diff already
  // reproduces this commit's own diff for EVERY file status (A/M/D/R/T/C), so
  // `c.sha + "^"`/`c.sha` is always the right pair regardless of `f.st` (see
  // tool_settings.rs's own module doc for the empirical confirmation).
  openExternalDiff(f: { p: string }) {
    const c = this.commit;
    if (!c) return;
    const repo = bridge.CUR_REPO as unknown as string;
    void externalToolsCtrl.openDiff(repo, f.p, false, c.sha + "^", c.sha);
  }

  // Right-click menu for a file row (see Detail.svelte's file tree). Carries
  // the three actions the row already exposes as icon buttons — a context
  // menu that offered LESS than the visible buttons would be a strange thing
  // to discover — then, after a divider, the three this menu exists for.
  //
  // `reveal` is the one item that can be inapplicable: a commit's file list
  // includes what that commit DELETED, and there is nothing on disk to show
  // for those. It is disabled rather than dropped, so the menu keeps the same
  // shape from row to row and the items below it don't move under the cursor.
  // Both copies stay live even then — a deleted file's path is often exactly
  // what you want, to go and find out what happened to it.
  openFileMenu(f: { p: string; st: string; oldPath: string | null }, x: number, y: number): void {
    const repo = bridge.CUR_REPO as unknown as string;
    const gone = f.st === "D";
    contextMenuCtrl.open(
      [
        { id: "blame", label: t("detail.blame"), run: () => void this.blameFile(f) },
        { id: "history", label: t("detail.history"), run: () => void this.historyFile(f) },
        { id: "external-diff", label: t("detail.open_external_diff"), run: () => this.openExternalDiff(f) },
        ...filePathMenuItems(repo, f.p, { onDisk: !gone }),
      ],
      x,
      y,
    );
  }

  // Right-click menu for a FOLDER row in the same tree. Folder rows carry no
  // icon buttons of their own here, so this is the path trio alone — a
  // directory has no blame, no history, and no diff of its own to open.
  //
  // Deliberately not a plain reuse of openFileMenu: a folder takes the other
  // verb (see contextmenu/diritems.ts). Nothing is selected first either,
  // unlike a file row — a folder is not a diff target, so `selectedFile`
  // would have to be cleared or left pointing somewhere unrelated, and both
  // are worse than leaving the current selection alone.
  openDirMenu(path: string, x: number, y: number): void {
    const repo = bridge.CUR_REPO as unknown as string;
    contextMenuCtrl.open(dirPathMenuItems(repo, path), x, y);
  }

  expandDiff() {
    if (!this.commit) return;
    this.diffExpanded = true;
  }

  // In a DIFF_ONLY_WINDOW there is no app behind the modal to reveal —
  // index.html's own `.diff-only` CSS hides the topbar/sidebar/graph
  // entirely and nothing ever calls openRepo() to populate them (see
  // legacy/main.ts's boot sequence) — so "Close" has to close the WINDOW
  // itself rather than just toggling diffExpanded back to an empty app
  // shell. Every other window (where this modal is reached via the normal
  // expand icon, never DIFF_ONLY_WINDOW) keeps today's plain collapse.
  collapseDiff() {
    if (DIFF_ONLY_WINDOW) {
      void getCurrentWindow().close();
      return;
    }
    this.diffExpanded = false;
  }

  // Detaches this commit's diff into its own GitCat window — a genuinely
  // separate OS process (src-tauri/src/windows.rs's open_diff_in_new_window
  // + spawn_new_window), pre-selected on `sha` with its diff already
  // expanded (see legacy/main.ts's `?commit=` boot-sequence handling). Demo
  // mode has no second process to spawn, so it's a toast instead — same
  // idiom as dashboardCtrl.openRepositoryInNewWindow's own demo guard.
  popOutDiff() {
    const c = this.commit;
    if (!c) return;
    if (!IN_TAURI) {
      bridge.tama.say(t("detail.demo_pop_out_window"));
      return;
    }
    const repo = bridge.CUR_REPO as unknown as string;
    void commands.openDiffInNewWindow(repo, c.sha);
  }

  // The expanded modal's own explicit pop-out button: spawn the new window,
  // then close THIS window's modal — "detach" reads as moving the diff out,
  // not duplicating it into a second place still open here too.
  popOutDiffAndClose() {
    this.popOutDiff();
    this.collapseDiff();
  }

  // The expand-diff icon's actual click handler (Detail.svelte) — defers to
  // settingsCtrl.diffOpenMode, read fresh on every click (it has no live
  // wiring of its own; see the setting's doc comment), rather than always
  // calling expandDiff(): a user who has set the "window" default should get
  // a new window from the ONE icon they already know, not have to discover
  // the modal's separate pop-out button first.
  expandOrPopOutDiff() {
    if (settingsCtrl.diffOpenMode === "window") this.popOutDiff();
    else this.expandDiff();
  }

  copySha() {
    if (!this.commit) return;
    // Copy the FULL 40-char oid (BACKEND.oids[row]), not the short sha shown in
    // the header (#43) — copying a hash is almost always to paste into a git
    // command. Falls back to the short sha in design mode (no BACKEND).
    const backend: any = bridge.BACKEND;
    copyToClipboard((backend && backend.oids && backend.oids[this.commit.row]) || this.commit.sha);
    this.copied = true;
    setTimeout(() => {
      this.copied = false;
    }, 900);
  }

  // "Revert commit" button — the entry point for git revert. There is no
  // per-commit-row context menu anywhere in this app: cherry-pick/merge use
  // the canvas drag gesture (whose drop target is actually ignored — both
  // always apply onto HEAD) and rebase uses the sidebar's branch menu.
  // Revert has no meaningful "target" either — it always applies onto HEAD
  // given only the source commit to revert — so a drag gesture would be
  // misleading (there's nothing to drop it "onto" that means anything).
  // This reuses the existing select-a-commit -> detail-panel -> act flow
  // instead of inventing a context-menu system just for one action. Mirrors
  // sidebarCtrl.rebaseOnto's IN_TAURI branch (and legacy/main.ts's
  // cherryPick()/mergeCommit()): design mode opens the resolver's demo,
  // real mode calls the resolver's real start* entry point. Guarded on
  // `this.commit` so it's a no-op for the hero/empty state; Detail.svelte
  // only renders the button inside the branch that requires a real selected
  // commit (mutually exclusive with the hero AND the workdir pinned row via
  // the same `{#if workdirCtrl.selected}{:else if detailCtrl.hero}{:else if
  // detailCtrl.commit}` chain that already governs the whole panel). Also
  // guarded on `c.merge` (belt-and-braces alongside Detail.svelte's
  // `disabled={detailCtrl.revertDisabled}`, see that getter's doc comment):
  // revert_start doesn't support `-m`/`--mainline`, so a merge commit would
  // otherwise take a real safety snapshot before failing on git's raw stderr.
  async revertCommit() {
    const c = this.commit;
    if (!c || c.merge) return;
    if (!IN_TAURI) {
      resolver.openDemo(c.sha, "revert"); // ---- design-mode demo ----
      return;
    }
    await resolver.startRevert(bridge.CUR_REPO as unknown as string, c.sha); // ---- real revert onto HEAD (Svelte island) ----
  }

  /**
   * Show a fold row's summary (count, date range, Expand) in place of a
   * commit. Bumps the request counters so a commit load still in flight for
   * the previous selection can't land underneath it.
   */
  showFold(info: FoldInfo) {
    ++this.detailSeq;
    ++this.sigSeq;
    ++this.containSeq;
    this.fold = info;
    this.commit = null;
    this.hero = null;
    this.diffExpanded = false;
  }

  /** The fold summary's Expand button: expand the fold on screen, in place. */
  expandShownFold() {
    const f = this.fold;
    const row = f ? (bridge.BACKEND as any)?.foldIndex?.rowOfMember(f.members[0]) : undefined;
    if (row != null) bridge.expandFold(row);
  }

  showHero(n: number, ms: number) {
    this.lastHero = { n, ms };
    // BUG FIX: the graph now streams in over many batches (legacy/main.ts's
    // onGraphBatch calls this on EVERY batch, not just once at the end, to
    // live-update the "N commits laid out in M ms" counter) — a commit
    // clicked while later batches are still arriving used to get its detail
    // panel (and any expanded diff) silently closed by the very next batch,
    // since this unconditionally cleared `commit` regardless of whether one
    // was actually selected. `lastHero` still updates unconditionally above
    // so deselect() reflects the latest count once the user does step away;
    // only the VISIBLE hero card is skipped while a real selection is up.
    if (this.commit || this.fold) return;
    this.hero = { kind: "loaded", n, ms };
    this.diffExpanded = false;
  }

  showEmpty() {
    this.lastHero = null;
    this.commit = null;
    this.fold = null;
    this.hero = { kind: "empty" };
    this.diffExpanded = false;
  }

  // Clicking empty canvas space (no commit under the pointer) while a commit
  // is selected — previously a no-op, so the detail panel got stuck showing
  // the last-selected commit forever with no way back to Tama's hero card
  // short of selecting another commit. Restores whichever hero showHero()/
  // showEmpty() last set, same as if nothing had ever been selected.
  deselect() {
    this.commit = null;
    this.fold = null;
    this.hero = this.lastHero ? { kind: "loaded", ...this.lastHero } : { kind: "empty" };
    this.diffExpanded = false;
  }
}

export const detailCtrl = new DetailState();
export { esc };
