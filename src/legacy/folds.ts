// Fold rows: the frontend half of "focus pinned" mode. In focus mode the
// backend folds each linear run of unreferenced commits into ONE graph row
// (CommitMeta.fold set, sha === "", row oid === members[0]). Expanding a fold
// is a reload with that run's members in `expanded`, so the backend lays the
// run out as plain rows where the fold row was.
//
// Pure, no DOM, no legacy/main.ts import, so it's unit-testable; main.ts owns
// the wiring (goToOid, expandFold, tryFastRefresh).
import type { FoldInfo } from "@/ipc/bindings";

export type { FoldInfo };

// member oid -> the row of the fold that holds it. Built as batches stream in;
// a fresh one per load (it lives on BACKEND, so the warm-graph cache and the
// keep-old-rows swap carry the right index with the right rows).
export class FoldIndex {
  private rowOf = new Map<string, number>();

  add(row: number, info: FoldInfo): void {
    for (const oid of info.members) this.rowOf.set(oid, row);
  }

  rowOfMember(oid: string): number | undefined {
    return this.rowOf.get(oid);
  }

  /** The full oid of the folded member `prefix` names (a full oid or an
   *  abbreviation), or undefined. A prefix scans every member — only ask with
   *  a query that already looks like a sha. */
  findMember(prefix: string): string | undefined {
    if (this.rowOf.has(prefix)) return prefix;
    for (const oid of this.rowOf.keys()) if (oid.startsWith(prefix)) return oid;
    return undefined;
  }

  clear(): void {
    this.rowOf.clear();
  }
}

// Expanded folds, per repo, in memory only. Holds EVERY member oid of each
// expanded run, not just the first: a commit on a pinned branch moves its chip
// off the old tip, which then joins the run as its new first member — keyed on
// the first oid, the run would silently re-fold. The backend treats a run as
// expanded when ANY member is in the set.
const expanded = new Map<string, Set<string>>();

export function expandedFor(repo: string): string[] {
  const s = expanded.get(repo);
  return s ? [...s] : [];
}

export function addExpanded(repo: string, members: string[]): void {
  let s = expanded.get(repo);
  if (!s) expanded.set(repo, (s = new Set()));
  for (const m of members) s.add(m);
}

export function clearExpanded(repo: string): void {
  expanded.delete(repo);
}

// `fold`: the graph scope's focus flag. For the loaded graph it is the one the
// stream reported (GraphBatch.fold) — what the rows actually are — and for the
// current snapshot what graph_fast_refresh reads from the shared registry now.
export type GraphState = { fold: boolean; head: string; refSig: string };

// Whether a refresh must re-walk instead of taking the refs-only fast path.
// Every window is its own process and any of them can toggle Focus for a repo,
// so a fold that differs from the one the rows were streamed with is a full
// reload on its own. In focus mode, row ORDER also depends on where HEAD and
// the refs sit (a commit is its own row when it's HEAD or carries a chip,
// folded when it doesn't), so a refs-only fast refresh can leave the positional
// ancestor flags and the fold rows describing a layout that no longer exists,
// even with the row count unchanged: any HEAD or ref change there is a full
// reload too. Outside focus mode the fast path is unchanged.
export function mustFullReload(loaded: GraphState, cur: GraphState): boolean {
  if (cur.fold !== loaded.fold) return true;
  return cur.fold && (loaded.head !== cur.head || loaded.refSig !== cur.refSig);
}

export type JumpPlan = { kind: "row"; row: number } | { kind: "expand"; row: number } | { kind: "missing" };

// goToOid's decision. The fold index is checked FIRST: a fold row's oid is its
// first member's, so rowOf(members[0]) finds the fold row, which is not that
// commit — the jump has to expand the fold too.
export function jumpPlan(oid: string, rowOf: (oid: string) => number, index: FoldIndex): JumpPlan {
  const fold = index.rowOfMember(oid);
  if (fold !== undefined) return { kind: "expand", row: fold };
  const row = rowOf(oid);
  return row >= 0 ? { kind: "row", row } : { kind: "missing" };
}

// How many commits `rows` stand for: a fold row is `fold.count` of them. The
// "N commits" counts (hero, loading pill, loaded / capped toasts) use this, not
// the row count, which in focus mode can be a handful for a walk of 500k.
export function commitsIn(rows: readonly { fold?: FoldInfo | null }[]): number {
  let n = 0;
  for (const r of rows) n += r.fold ? r.fold.count : 1;
  return n;
}

// A fold's date range for display — the canvas label, its hover tip and the
// detail panel all show it. `oldest`/`newest` are committer unix times. The
// formatter is cached per locale: the canvas asks for every visible fold row
// on every frame, and building an Intl.DateTimeFormat is the slow part.
const dateFmts = new Map<string, Intl.DateTimeFormat>();

export function foldRange(info: FoldInfo, loc: string): { from: string; to: string } {
  let f = dateFmts.get(loc);
  if (!f) dateFmts.set(loc, (f = new Intl.DateTimeFormat(loc, { year: "numeric", month: "short", day: "numeric" })));
  return { from: f.format(info.oldest * 1000), to: f.format(info.newest * 1000) };
}

// ── Re-selecting after a full reload ────────────────────────────────────────
// main.ts's pendingReselect, applied when a reload's stream is done:
// - {oid, after, center?, fold?}: a full-oid target, honoured only by a stream
//   whose generation is > `after`. Without `fold` it is a commit and lands only
//   on that commit's own row; with `fold` it is a fold row, found through the
//   fold index by any member (a fold's row oid moves when a new commit turns the
//   old tip into its first member).
// - {sha, center?}: reloadGraph's preserved commit selection (7-char sha).
// - {workdir}: the pinned working-tree row.
// center:false re-selects without scrolling (expandFold's viewport anchor wins).
export type Reselect =
  | { oid: string; after: number; center?: boolean; fold?: boolean }
  | { sha: string; center?: boolean }
  | { workdir: true; center?: boolean };

export type ReselectTarget = { kind: "row"; row: number; center: boolean } | { kind: "workdir" } | { kind: "none" };

export function resolveReselect(
  p: Reselect,
  oids: readonly string[],
  rows: readonly { sha: string; fold?: FoldInfo | null }[],
  index: FoldIndex,
): ReselectTarget {
  if ("workdir" in p) return { kind: "workdir" };
  const center = p.center !== false;
  if ("sha" in p) {
    const row = rows.findIndex((r) => r.sha === p.sha);
    return row >= 0 ? { kind: "row", row, center } : { kind: "none" };
  }
  if (p.fold) {
    const row = index.rowOfMember(p.oid);
    return row !== undefined ? { kind: "row", row, center } : { kind: "none" };
  }
  const row = oids.indexOf(p.oid);
  return row >= 0 && !rows[row].fold ? { kind: "row", row, center } : { kind: "none" };
}

// expandFold's reselect for expanding fold row `r` (its run's newest member
// `first`) from a stream newer than `after`. `sel` is the current selection.
// Only an {oid} target (a goToOid jump into this fold) outranks it: a {sha} or
// {workdir} left by a reload that is still streaming is a stale selection, and
// honouring it re-centred the old commit, scrolling away from the run. With
// nothing selected that stale one is kept, minus its scroll.
export function expandReselect(
  pending: Reselect | null,
  sel: { row: number; oid: string | null; isFold: boolean },
  r: number,
  first: string,
  after: number,
): Reselect | null {
  if (pending && "oid" in pending) return pending;
  if (sel.row === r) return { oid: first, after, center: false };
  if (sel.row >= 0 && sel.oid) return sel.isFold ? { oid: sel.oid, after, center: false, fold: true } : { oid: sel.oid, after, center: false };
  return pending ? { ...pending, center: false } : null;
}
