# Pinned branches + folded commit runs in the graph — design

## Intent
The user watches a handful of branches closely. In a busy repo the graph is
long and full of history they don't care about. They want to (1) **pin** the
few branches they watch and (2) see the graph **compressed**: the points that
matter (branch tips, fork points, merges) stay, and the plain linear commits
between them fold into one row like `··· 14 commits` that can be expanded.

## Goals
- Pin / unpin any local or remote branch, per repository, persisted.
- A **Pinned** section at the top of the sidebar listing pinned branches
  (click = jump, same as other branch rows).
- **Focus pinned** mode: the graph walks only the pinned branches + HEAD, AND
  folds linear runs. Toggled from the Pinned section header and ⌘K.
- A fold row shows `··· N commits` (plus date range) in the run's lane colour.
  Clicking it expands that run. **Collapse all** re-folds.
- Jumping to a commit inside a fold (search, ⌘K, blame, detail containment,
  sidebar) expands that fold and lands on the commit.

## Non-goals
- Folding in the normal (non-focus) graph. The backend takes a `fold` flag so
  a standalone "Compress" toggle is cheap later, but no UI for it now.
- Re-collapsing a single expanded run (only Collapse all / leaving focus).
- Folding commits that carry tags or any ref chip.

## Anti-goals
- Focus mode must NOT rewrite the user's existing eye-toggle branch-visibility
  filter (`visible_branches` / Auto mode). Leaving focus restores the graph
  exactly as it was.
- A fold row must never be mistaken for a commit: no cherry-pick/merge drag,
  bisect mark, commit menu, or detail panel commit view on it.
- No wrong lanes: lines entering and leaving a fold must connect correctly.

## Constraints (from the codebase)
- Layout is computed in Rust while streaming (`layout.rs` `LayoutBuilder::push`,
  driven by `commands.rs` `stream_graph_core` with a one-row lag for gap
  ownership). The frontend (`src/legacy/main.ts`) assumes **row index ==
  commit**: parallel arrays `BACKEND.rows/oids/lane/color/merge/refs/...`,
  `G.N === rows.length`.
- The walk is `TOPOLOGICAL | TIME`, so a linear chain on one lane is usually
  **interleaved** with other lanes' commits — runs are not contiguous rows.
- `head_ancestor_flags_core` re-walks and returns flags aligned by row
  position; the frontend applies them only if `n === BACKEND.n`.
- Fast refresh (`graph_fast_refresh`, `applyRefChips`) maps refs onto rows by
  oid and decides full vs fast reload via `loadedOids`.
- Branch visibility already seeds the walk: `walk_repo(path, visible_local,
  visible_remote)` with `Some(list)` / `None`; HEAD is always pushed.

## Approaches (user picked A)
- **A — fold inside the Rust streaming layout.** Fold rows are synthetic rows
  emitted by the walk; lanes are computed with folds in place, so they're
  correct by construction. Expanding = reload with that run excluded.
- B — drop in-between commits like `--simplify-by-decoration`. Simpler, but
  no fold rows and nothing to expand. Rejected.
- C — fold on the frontend after layout. Breaks the lane drawing (lanes and
  gaps come from Rust). Rejected.

## Design

### Pinned state (backend, `repo_registry.rs`)
- `TrackedRepo` gains `pinned_branches: Vec<String>` (full ref names,
  `refs/heads/x` / `refs/remotes/origin/x`, so local vs remote is unambiguous)
  and `focus_pinned: bool`, both `#[serde(default)]`.
- Commands: `get_pinned(path)`, `set_pinned(path, refs)`,
  `set_focus_pinned(path, on)`.
- When `focus_pinned` is on, `stream_graph` (and the fast-refresh and
  ancestor-flag paths, which share `visible_branches_for`) seed the walk from
  the pinned refs + HEAD instead of `visible_branches`, and pass `fold = true`.
  A single helper returns `(seeds, fold)` so all three paths agree. It must
  pass `Some(&[])` (not `None`) for a side with no pins — `None` means "every
  branch of this kind" in `walk_repo`/`filter_hidden_chips` — and convert the
  stored full ref names to the short names those functions take.
- Focus on with zero pinned branches = HEAD only (the toggle is disabled in the
  UI when nothing is pinned, but the backend tolerates it).
- A pinned branch that no longer exists: ignored by the walk (`push_ref` is
  already tolerant), shown greyed in the Pinned section with an Unpin action.
  Renaming a branch through GitCat updates its pin.

### Folding (backend, while streaming)
A commit is **foldable** iff: exactly 1 parent, exactly 1 child in the walk,
no ref chip (after `filter_hidden_chips`), and not HEAD.

Child count at arrival time = number of builder lanes targeting it + number of
held runs (below) whose next expected parent is it. The walk is topological,
so all children have arrived before the commit does.

Algorithm (a `FoldingWalker` wrapping `LayoutBuilder`, used by both
`stream_graph_core` and `head_ancestor_flags_core` so rows line up):
1. A foldable commit that is NOT the continuation of a held run starts a new
   **held run**: it is not pushed to the builder; record `first`, `members`,
   and `next = parents[0]`. Unless `first` is in the `expanded` set, in which
   case the commit and the rest of its chain are pushed normally.
2. A foldable commit whose oid is a held run's `next` joins that run.
3. Any non-foldable commit `X` arriving: for each held run with `next == X`,
   close it first (step 4), then push `X`.
4. **Closing a run:** if it has fewer than `MIN_FOLD = 3` members, push the
   members as ordinary rows (in walk order). Otherwise push ONE synthetic row
   into the builder as a commit with `id = first` and `parents = [X]`. Because
   the lane above was targeting `first`, the builder routes it into the fold
   row, and the fold row's lane heads to `X` — lanes stay correct.
5. End of walk (natural end, cap, or cancel): close all held runs with
   `parents = [last member's parent]`.

The fold row therefore appears just above its terminating commit rather than
where the run began. That still keeps topological order; lanes for other
branches simply pass by.

**Decided by the user (2026-12-07):** in focus mode the graph is in
parent→child order, not strict date order across branches. Fold rows — and
short (1–2 commit) runs, which can't be known to be short until they close —
sit just above their terminating commit. Focus mode is about structure; the
alternative (buffer the whole walk to restore date order) would lose the
streaming first paint.

**Expanded runs.** `expanded: Vec<String>` holds ALL member oids of every run
the user expanded (not just the first: committing on a pinned branch moves its
chip off the old tip, which then joins the run as its new first member — keying
on the first oid would silently re-fold it). A run is expanded if ANY of its
members is in the set. Expanded members are still held and pushed together at
close time, i.e. exactly where the fold row was, so expanding keeps the user's
place. `expanded` is an argument on all three walks — `load_graph`,
`head_ancestor_flags`, `graph_fast_refresh` — so they agree. The frontend
holds it in memory per repo and clears it on Collapse all or leaving focus.

**Cap.** `MAX_LIVE_COMMITS` counts WALKED commits (rows + held members), the
same way in `stream_graph_core` and `head_ancestor_flags_core`, so held
members can't grow without bound. A fold row's `members` list is flushed in a
batch of its own when large.

**Refresh in focus mode.** Row ORDER now depends on where HEAD and refs sit
(the same commit is its own row when it's HEAD, held when it isn't), so the
positional ancestor flags can line up with the wrong rows even when `n`
matches. Builder check counterexample: detached HEAD on a P commit, checkout
Q → H moves rows, `n` unchanged, wrong rows dimmed. Rule: in focus mode, any
HEAD or ref-signature change is a full reload (the focus walk covers only the
pinned branches, so this is cheap). Outside focus mode nothing changes.

### Wire format
- `CommitMeta` gains `fold: Option<FoldInfo>` where `FoldInfo { count,
  first_oid, last_oid, members: Vec<String>, oldest, newest }` (timestamps
  for the date range). `members` carries full oids (needed for jumps and
  `loadedOids`; bounded by `MAX_LIVE_COMMITS` overall).
- For a fold row, `oids[r]` holds `first_oid`; `sha` holds the empty string so
  any consumer that forgets the fold check fails loudly instead of acting on
  a real commit.
- Ancestor flag of a fold row = flag of its first member (in a linear chain
  with no refs, HEAD reaches all members or none).

### Frontend (`src/legacy/main.ts` + islands)
- `BACKEND.fold[r]` (or `rows[r].fold`) + `isFold(r)` helper; a
  `foldOfOid: Map<oid, row>` built from `members`; member oids go into
  `loadedOids`.
- Drawing: in place of the dot, a small `⋯` pill on the lane; the lane line
  through the row is dashed; text `14 commits · Nov 3 – Nov 20`, muted.
- Click / Enter on a fold row = expand (add `first_oid` to `expanded`, reload
  with `keepRows`, keep that row in view). Hover shows the count + date range.
- Every row consumer gets a fold guard. Known list from research:
  `select`/detail panel (`detail.svelte.ts` `commitMeta`, `loadCommitDetail`,
  copy-oid), cherry-pick/merge drag (`primeDragAncestors`, `legalPick`,
  `legalMerge`), commit context menu + compare anchor, bisect drawer
  (good/bad/cur on fold rows refused), plugin commands, keyboard + vimnav
  movement (land on a fold row = highlighted, not selected as a commit),
  cmdk/blame/filehistory/pickaxe/snapshotpreview sha→row maps.
- `goToOid(oid)`: if not a row but in `foldOfOid`, expand that fold, then
  jump once the reload delivers the row (reuse `pendingReselect`). All the
  callers above go through this path.
- Fast refresh: in focus mode, any HEAD or ref change is a full reload (see
  "Refresh in focus mode"); outside focus mode, unchanged.
- ⌘K / search text matching (subject, author) only covers visible rows;
  folded commits are reachable by sha (`members`). Builder's call to keep the
  payload small — no per-member subjects on the wire.
- Sidebar: Pinned section above Local branches, rendered with the same row
  component; header has **Focus** toggle and **Collapse all** (only while
  focused and something is expanded). Branch right-click menus (local +
  remote) get **Pin** / **Unpin**.
- ⌘K: "Pin current branch", "Focus pinned branches" (toggle),
  "Collapse all folded commits". A keyboard shortcut is not required.
- i18n en/zh/ko; docs/guide/branches.md gets a Pinned + Focus section.

## Left to the builder
- Exact visual of the fold row within the existing canvas style.
- How `FoldingWalker` is split between `layout.rs` and `commands.rs`.
- Toast/empty-state copy.

## Tests
- Rust unit tests on `FoldingWalker` over synthetic DAGs: linear chain folds;
  run < 3 not folded; chain interleaved with another branch still folds and
  lanes connect (layout invariants: every gap segment's bottom lane matches the
  next row's lane for the target); fork point / merge / ref chip / HEAD break
  runs; `expanded` unfolds exactly one run; cap mid-run closes cleanly.
- Rust: `head_ancestor_flags_core` returns the same `n` AND the same row
  order as the stream in fold mode, including with `expanded` set.
- Rust: an expanded run stays expanded after a new commit on its branch moves
  the tip chip into it.
- Rust: zero pinned remotes walks no remotes; the cap counts held members.
- Rust: focus seeding = pinned + HEAD; `visible_branches` untouched.
- Frontend unit: fold guards (select, drag, bisect, menu), `goToOid` into a
  fold triggers expand + reselect, fast-refresh forces full when a ref lands in
  a fold.
- e2e (design mode): pin from menu → appears in Pinned; focus on → fold rows
  appear; click expands; Collapse all.
