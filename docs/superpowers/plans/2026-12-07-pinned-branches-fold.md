# Pinned branches + folded commit runs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pin branches per repo; "Focus pinned" walks only pinned + HEAD and folds linear commit runs into expandable `··· N commits` rows.

**Architecture:** Pins and the focus flag live in `tracked_repos.json` (`repo_registry.rs`). A `GraphScope` helper decides seeds + fold for every graph walk. A new `FoldingLayout` (wrapping `LayoutBuilder`) holds foldable commits while streaming and emits either ordinary rows or one synthetic fold row, so lanes are computed with folds in place. The legacy canvas (`src/legacy/main.ts`) learns one new row kind, isolated behind a small pure module `src/legacy/folds.ts`.

**Tech Stack:** Rust (git2, tauri, specta), TypeScript/Svelte 5, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-07-pinned-branches-fold-design.md`

## Global Constraints
- Branch `feat/pinned-branches-fold` off `dev`; PR into `dev`.
- Focus mode never writes `visible_local_branches` / `visible_remote_branches` / `auto_branch_visibility`.
- Foldable = exactly 1 parent, exactly 1 in-walk child, no ref chip after `filter_hidden_chips`, not HEAD. `MIN_FOLD = 3`.
- Fold rows and short (<3) runs and expanded runs are all emitted at run-close time, just above the terminating commit (user decision 2026-12-07).
- `expanded` = all member oids of expanded runs; a run is expanded if ANY member is in it.
- `MAX_LIVE_COMMITS` counts walked commits (rows + held members) in both `stream_graph_core` and `head_ancestor_flags_core`.
- In focus mode, any HEAD or ref-signature change → full reload. Non-focus behaviour unchanged.
- A fold row has `sha == ""`; `oids[r]` = first member oid.
- After any command/struct change: `cd src-tauri && cargo test export_bindings`, commit `src/ipc/bindings.ts`.
- `src/legacy/main.ts` contains base64 lines: always `grep -an … | cut -c1-200`; never cat it.
- Keymap edits follow the enforced conventions (live list in `src/keymap/compile.test.ts` AND `e2e/keymap-shadow.spec.ts`, snapshot in `src/keymap/snapshot.test.ts`).
- i18n en/zh/ko for every new string.

## Review Focus
- Committing on a pinned branch while a run is expanded → the run stays expanded (Task 2 test `expanded_survives_tip_moving_into_run`).
- A pinned branch that was deleted → focus still loads (HEAD + the rest); Pinned section shows it greyed with Unpin (Task 1 + Task 6 tests).
- Very long linear history in focus mode (100k-commit chain, no refs) → stacked fold rows of at most `MAX_RUN` (2,000) commits each, emitted while the walk runs (a held run closes at `MAX_RUN`), so first paint streams and memory stays bounded; batch flush and cap stay bounded (tests `long_run_is_capped_at_max_run_and_emitted_while_walking`, `focus_stream_on_a_run_longer_than_max_run_streams_before_the_walk_ends`, `long_chain_respects_cap_and_flushes`).
- Keyboard ↑/↓ across a fold row → it highlights, detail shows the fold summary, nothing commit-only fires (Task 5 test).
- Jump from ⌘K/blame/sidebar to a sha inside a fold → fold expands, commit selected after reload (Task 4 test `goToOid_into_fold_requests_expand_then_reselects`).

---

### Task 1: Pinned state + GraphScope (backend)

**Files:**
- Modify: `src-tauri/src/repo_registry.rs` (`TrackedRepo` ~line 32, new commands next to `get/set_visible_branches` ~466), `src-tauri/src/lib.rs` (register)
- Test: `src-tauri/tests/repo_registry.rs`, unit tests in `repo_registry.rs`

**Interfaces:**
- Produces:
  - `TrackedRepo.pinned_branches: Vec<String>` (full ref names), `TrackedRepo.focus_pinned: bool` — both `#[serde(default)]`; every `TrackedRepo { .. }` literal in the file gets the new fields.
  - `#[derive(specta::Type, Serialize)] pub struct PinnedState { pub refs: Vec<String>, pub focus: bool }`
  - commands `get_pinned(app, path) -> Result<PinnedState, String>`, `set_pinned(app, path, refs: Vec<String>) -> Result<(), String>`, `set_focus_pinned(app, path, on: bool) -> Result<(), String>` (under `with_registry_lock`, upsert like `set_visible_branches`; `set_pinned` dedups, keeps order, accepts only `refs/heads/…` / `refs/remotes/…`).
  - `pub struct GraphScope { pub local: Option<Vec<String>>, pub remote: Option<Vec<String>>, pub fold: bool }`
  - `pub fn graph_scope_from(row: Option<&TrackedRepo>) -> GraphScope` (pure) and `pub fn graph_scope_for(app: &AppHandle<Wry>, path: &str) -> Result<GraphScope, String>`.
  - Rule: focus off → `{ local: visible_local_branches, remote: visible_remote_branches, fold: false }` (today's behaviour). Focus on → `local = Some(pins stripped of "refs/heads/")`, `remote = Some(pins stripped of "refs/remotes/")` — `Some(vec![])` when a side has no pins, never `None` — and `fold = true`.

- [ ] **Step 1: Failing tests:** `scope_without_focus_is_visible_branches` (incl. `None`/`None`); `scope_with_focus_uses_pins_and_folds` (`["refs/heads/main","refs/remotes/origin/dev"]` → `Some(["main"])`, `Some(["origin/dev"])`, `fold: true`); `focus_with_no_remote_pins_is_some_empty`; `focus_does_not_touch_visible_branches` (set visible, set focus on/off, get_visible_branches unchanged); `set_pinned_dedups_and_rejects_non_branch_refs` (`refs/tags/v1` → Err); `old_registry_file_loads_with_no_pins` (JSON without the fields).
- [ ] **Step 2:** `cd src-tauri && cargo test --test repo_registry && cargo test repo_registry` → FAIL.
- [ ] **Step 3:** Implement; switch `stream_graph`, `graph_fast_refresh`, `head_ancestor_flags` in `commands.rs` from `visible_branches_for` to `graph_scope_for` (pass `scope.local/remote`; `fold` is consumed in Task 3 — ignore it here). `cargo test export_bindings`.
- [ ] **Step 4:** `cargo test` → PASS (existing `incremental_refresh.rs`/`graph.rs` suites unchanged).
- [ ] **Step 5: Commit** `feat(graph): per-repo pinned branches and the GraphScope seed helper`.

### Task 2: FoldingLayout (pure layout)

**Files:**
- Modify: `src-tauri/src/layout.rs`
- Test: unit tests in `layout.rs` (`mod fold_tests`)

**Interfaces:**
- Consumes: `LayoutBuilder`, `RawCommit` (`git_read.rs`).
- Produces:
  - `LayoutBuilder::incoming_count(&self, oid: Oid) -> usize` (active lanes whose `target == oid`).
  - `pub const MIN_FOLD: usize = 3;`
  - `pub enum EmittedRow { Commit(RawCommit), Fold(Vec<RawCommit>) }` (Fold = members, newest first).
  - `pub struct FoldingLayout` with `pub fn new(fold: bool, expanded: HashSet<Oid>) -> Self`, `pub fn push(&mut self, c: RawCommit, pinned: bool) -> Vec<(EmittedRow, RowOut)>`, `pub fn finish(&mut self) -> Vec<(EmittedRow, RowOut)>`, `pub fn walked(&self) -> usize`, `pub fn lane_count(&self) -> usize`. `pinned` = "has a ref chip or is HEAD" (caller decides).
  - With `fold == false`, `push` returns exactly `[(Commit(c), builder.push(&c))]` — byte-identical to today.

Algorithm (fold == true). Held run = `{ members: Vec<RawCommit>, next: Oid }`.
```
push(c, pinned):
  walked += 1
  children = builder.incoming_count(c.id) + held.iter().filter(|h| h.next == c.id).count()
  foldable = !pinned && c.parents.len() == 1 && children == 1
  if let Some(h) = held run with h.next == c.id:
      if foldable { h.members.push(c); h.next = c.parents[0]; return [] }
  out = []
  for each held run h with h.next == c.id (remove it): out += close(h, terminator = c.id)
  if foldable: start a held run {members:[c], next: c.parents[0]}; return out
  out.push((Commit(c), builder.push(&c)))
  return out
close(h, terminator):
  if h.members.len() < MIN_FOLD || h.members.iter().any(|m| expanded.contains(&m.id)):
      push every member as Commit, in order
  else:
      synthetic = RawCommit { id: members[0].id, parents: vec![terminator], ..members[0].clone() }
      emit (Fold(members), builder.push(&synthetic))
finish(): close every remaining held run with terminator = last member's parents[0]; order = held-run creation order.
```

- [ ] **Step 1: Failing tests** (build `RawCommit`s with a helper `rc(id, parents, t)`; feed in child-before-parent order; a helper `assert_lanes_connect(rows)` checks: for every emitted row r>0, each gap segment's bottom lane at the next row equals that row's lane when the segment's target is that row's commit — i.e. reuse the `layout()` invariants test style already in the file):
  - `fold_off_is_identical_to_layout_builder` (random small DAG: same RowOut sequence).
  - `linear_chain_of_five_between_tip_and_root_folds_into_one_row` (tip has ref, root has 0 parents → rows: tip, Fold(3 members), root — root is not foldable (0 parents)).
  - `run_of_two_is_emitted_as_plain_rows_above_terminator`.
  - `interleaved_branch_still_folds_and_lanes_connect` (two chains with alternating timestamps).
  - `fork_point_breaks_run` (commit with two children not foldable), `merge_breaks_run`, `pinned_breaks_run`.
  - `two_runs_ending_at_same_commit_both_close` (both closed before X, lanes connect).
  - `expanded_member_unfolds_whole_run` (put members[2] in expanded → 5 Commit rows, all before terminator).
  - `expanded_survives_tip_moving_into_run` (expanded = old members; new walk where old tip lost its ref and a new commit above → still all Commit rows).
  - `finish_closes_open_runs` (walk stopped mid-chain).
  - `walked_counts_held_members`.
- [ ] **Step 2:** `cd src-tauri && cargo test layout` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cargo test layout` → PASS; `cargo clippy --all-targets` clean.
- [ ] **Step 5: Commit** `feat(graph): FoldingLayout — hold linear runs and emit fold rows`.

### Task 3: Fold rows on the wire

**Files:**
- Modify: `src-tauri/src/model.rs` (`CommitMeta`, new `FoldInfo`), `src-tauri/src/commands.rs` (`load_graph` ~228, `stream_graph` ~280, `stream_graph_core` ~368, `head_ancestor_flags_core` ~545, `head_ancestor_flags` ~663)
- Test: `src-tauri/tests/graph.rs`, `src-tauri/tests/incremental_refresh.rs`, `src-tauri/tests/perf_graph.rs` (only if signatures changed)

**Interfaces:**
- Consumes: Task 1 `graph_scope_for`; Task 2 `FoldingLayout`, `EmittedRow`.
- Produces:
  - `#[derive(Serialize, Clone, specta::Type)] pub struct FoldInfo { pub count: u32, pub members: Vec<String>, pub oldest: i64, pub newest: i64 }` (committer times); `CommitMeta.fold: Option<FoldInfo>` (`None` for ordinary rows).
  - `load_graph(app, state, path, request_id, expanded: Vec<String>)`; `head_ancestor_flags(app, path, expanded: Vec<String>)`.
  - `stream_graph_core(path, local, remote, fold: bool, expanded: &HashSet<Oid>, generation, batch_size, max_commits, should_cancel, on_batch)` and `head_ancestor_flags_core(path, local, remote, fold: bool, expanded: &HashSet<Oid>)` — same order of new params in both. Invalid oid strings in `expanded` are ignored.
- Behaviour: in the walk closure, `pinned = !row_refs.is_empty() || Some(raw.id) == head_oid` (`head_oid` resolved once before the walk); each emitted row goes through the existing one-row-lag `pending` logic unchanged. Fold row meta: `sha: ""`, `subject: ""`, `an`/`cm` from members[0], `refs: []`, `merge: false`, `fold: Some(..)`. Cap check uses `folder.walked()`; after the walk (natural end, cap or error) call `folder.finish()` and run its rows through the same path before the final flush. Batch-weight: a fold row counts `1 + members.len()` toward `row_threshold`. Ancestor flag of a fold row = flag of members[0].

- [ ] **Step 1: Failing integration tests** in `tests/graph.rs` (TempRepo fixtures, `--no-gpg-sign`): `focus_stream_folds_linear_history` (main with 10 linear commits, only tip+root have refs → rows: tip, fold(8), root; `fold.members.len()==8`, `oids[1]==members[0]`); `fold_off_stream_unchanged` (same repo, fold=false → 10 rows); `ancestor_flags_match_stream_row_count_and_order_in_fold_mode` (compare `n` and per-row oid order with the stream, with and without `expanded`); `expanded_run_is_emitted_where_the_fold_was`; `long_chain_respects_cap_and_flushes` (max_commits=50 on a 200-commit chain → stream ends `truncated`, total walked ≤ 50, more than one batch when batch_size is small).
- [ ] **Step 2:** `cargo test --test graph` → FAIL.
- [ ] **Step 3:** Implement; update every caller of the changed fns (tests included); `cargo test export_bindings`.
- [ ] **Step 4:** `cargo test` → PASS; `pnpm check` (bindings changed: `loadGraph`/`headAncestorFlags` call sites in main.ts must pass `expanded` — pass `[]` for now).
- [ ] **Step 5: Commit** `feat(graph): stream fold rows (FoldInfo) and keep ancestor flags aligned`.

### Task 4: Frontend fold data + reload rules

**Files:**
- Create: `src/legacy/folds.ts`, `src/legacy/folds.test.ts`
- Modify: `src/legacy/main.ts` — `startGraphStream` (~3235, pass `expanded`), `onGraphBatch` (~3297: build fold index, add `members` to `loadedOids`), `tryFastRefresh` (~3749), `recomputeAncestorsAsync` (~3714, pass `expanded`), `goToOid` (~2087), `pendingReselect` (~3426), graph cache snapshot (~3176/3195: include the fold index)
- Modify: `src/legacy/bridge.ts` (expose `expandFold`, `collapseAllFolds`, `isFoldRow`, `foldAt`)

**Interfaces:**
- Produces (`folds.ts`, pure, no DOM):
  - `type FoldInfo` re-exported from bindings.
  - `class FoldIndex { add(row: number, info: FoldInfo): void; rowOfMember(oid: string): number | undefined; clear(): void }`
  - `expandedFor(repo: string): string[]`; `addExpanded(repo: string, members: string[]): void`; `clearExpanded(repo: string): void`
  - `mustFullReload(focus: boolean, prev: {head: string, refSig: string}, cur: {head: string, refSig: string}): boolean` — `focus && (head changed || refSig changed)`.
- Produces (bridge/main.ts): `isFoldRow(r: number): boolean` (`!!BACKEND.rows[r]?.fold`), `foldAt(r: number): FoldInfo | null`, `expandFold(r: number): void` (adds members to expanded, `reloadGraph(r, /*forceFull*/ true)` keeping the viewport anchored at row r), `collapseAllFolds(): void` (clear + full reload). `focusPinned` flag read from the sidebar's `PinnedState` (set by Task 6 via `bridge.setFocusPinned(on)`).
- `goToOid(oid)`: if not a row but `foldIndex.rowOfMember(oid)` hits → set `pendingReselect` to that oid's short sha, `expandFold(row)`, return `true` (callers then don't show "not loaded").

- [ ] **Step 1: Failing tests** in `folds.test.ts`: `FoldIndex` maps every member to its row and `clear()` empties it; expanded sets are per repo and dedup; `mustFullReload` table (focus off → always false; focus on + head change → true; ref change → true; nothing → false). Add a main.ts-free test for `goToOid` behaviour by extracting the decision into `folds.ts`: `jumpPlan(oid, rowOf: (oid)=>number|-1, index: FoldIndex): {kind:"row",row}|{kind:"expand",row}|{kind:"missing"}` — test `goToOid_into_fold_requests_expand_then_reselects` asserts `{kind:"expand", row}`.
- [ ] **Step 2:** `pnpm vitest run src/legacy/folds.test.ts` → FAIL.
- [ ] **Step 3:** Implement `folds.ts`; wire main.ts per the list above (`goToOid` uses `jumpPlan`; `tryFastRefresh` returns "full" when `mustFullReload(...)`).
- [ ] **Step 4:** `pnpm test`, `pnpm check` → PASS.
- [ ] **Step 5: Commit** `feat(graph): frontend fold index, expand/collapse reloads, focus refresh rule`.

### Task 5: Drawing, interaction, and fold guards

**Files:**
- Modify: `src/legacy/main.ts` — `renderContent` row loop (~625: dot → `⋯` pill, dashed lane through the row, muted text `t("graph.fold_label", {n, from, to})`), `hitTest`/`endPointer` (~1138/1407: click on a fold row → `expandFold`), pointermove hover (~1366: tooltip "N commits · from – to · click to expand"), pointerdown drag priming (~1338/1570: no drag from a fold), dblclick/contextmenu (~1441/1468: no commit menu on a fold), `select(row)` (~2033: fold → `selectedRow = r` + `detailCtrl.showFold(info)`), `legalPick`/`legalMerge` (~1604/1617: false for folds)
- Modify: `src/islands/detail/detail.svelte.ts` + `Detail.svelte` (`showFold(info: FoldInfo)`: "N commits folded · date range · [Expand]"), `src/islands/bisectdrawer/bisectdrawer.svelte.ts` (refuse marking a fold row; warn `bisect.fold_row`), `src/islands/plugincommands/plugincommands.svelte.ts` (~365: no selected commit on a fold), `src/keymap/actions/canvas.ts` + `src/islands/vimnav/vimnav.svelte.ts` (movement unchanged; Enter on a selected fold row → `expandFold`), sha→row maps in `src/islands/cmdk/cmdk.svelte.ts` (~663/691 skip fold rows), `blame.svelte.ts` (~189), `filehistory.svelte.ts`, `pickaxesearch.svelte.ts`, `snapshotpreview.svelte.ts` (skip `sha === ""`; their "not loaded" jumps go through `goToOid`)
- Modify: i18n `graph.ts`/`detail.ts`/`bisect.ts` (en/zh/ko)
- Test: the touched islands' existing `*.test.ts` files

**Interfaces:**
- Consumes: Task 4 `isFoldRow`, `foldAt`, `expandFold`.
- Produces: `detailCtrl.showFold(info: FoldInfo): void`; `detailCtrl.fold: FoldInfo | null`.

- [ ] **Step 1: Failing tests:** detail `showFold` sets `fold` and clears `commit`; bisect refuses a fold row (no state change, warns); plugin commands report no selected commit on a fold; cmdk index has no entry with an empty sha when the graph contains a fold row; vimnav/canvas Enter on a fold row calls `expandFold` (mock bridge, per the keymap test conventions); keyboard move onto a fold row selects it without calling `loadCommitDetail`.
- [ ] **Step 2:** run the touched test files → FAIL.
- [ ] **Step 3:** Implement. If an Enter binding exists on the canvas scope, branch on `isFoldRow`; otherwise add a live binding and update `compile.test.ts`, `e2e/keymap-shadow.spec.ts`, and the snapshot.
- [ ] **Step 4:** `pnpm test`, `pnpm check`, `pnpm keymap:check` → PASS.
- [ ] **Step 5: Commit** `feat(graph): draw fold rows, expand on click/Enter, guard commit-only actions`.

### Task 6: Pinned section, menus, ⌘K, docs

**Files:**
- Modify: `src/islands/sidebar/sidebar.svelte.ts` (state + methods), `Sidebar.svelte` (Pinned section above local branches ~298; Pin/Unpin in the local menu ~946 and remote menu ~1120)
- Modify: `src/islands/cmdk/cmdk.svelte.ts` (actions `pin-current-branch`, `focus-pinned`, `collapse-folds`)
- Modify: i18n `sidebar.ts`, `cmdk.ts` (en/zh/ko); `docs/guide/branches.md` (Pinned + Focus section)
- Test: `src/islands/sidebar/sidebar.svelte.test.ts`, `src/islands/cmdk/cmdk.svelte.test.ts`, `e2e/pinned-branches.spec.ts` (new)

**Interfaces:**
- Consumes: Task 1 `commands.getPinned/setPinned/setFocusPinned`; Task 4 `bridge.collapseAllFolds`, `bridge.setFocusPinned`.
- Produces (sidebarCtrl): `pinned: string[]`, `focusPinned: boolean`, `refreshPinned(repo): Promise<void>` (called wherever `refreshVisibleBranches` is), `isPinned(fullRef): boolean`, `togglePin(fullRef): Promise<void>`, `setFocus(on: boolean): Promise<void>` (persist → `bridge.setFocusPinned(on)` → full reload; leaving focus also `clearExpanded`), and rename hook: after a successful branch rename, replace the old full ref in `pinned` and persist.
- Pinned section: same row markup as local/remote rows (click = `jumpToRef`), a pinned ref not present in `locals`/`remotes` renders greyed with an Unpin button; header shows the Focus toggle (disabled when `pinned` is empty) and Collapse all (only when focused and `expandedFor(repo).length > 0`).

- [ ] **Step 1: Failing tests:** `togglePin` adds/removes and persists via `setPinned` with full ref names; `setFocus(true)` calls `setFocusPinned` and a forced full reload and does NOT call `setVisibleBranches`; leaving focus clears expanded; rename updates the pin; a missing pinned branch is reported as `gone`; cmdk lists the three actions for "pin"/"focus"/"fold".
- [ ] **Step 2:** `pnpm vitest run src/islands/sidebar src/islands/cmdk` → FAIL.
- [ ] **Step 3:** Implement UI, ⌘K, i18n, docs.
- [ ] **Step 4:** e2e (design mode): right-click a branch → Pin → it appears under Pinned; Unpin removes it; Focus toggle disabled with no pins. `pnpm test`, `pnpm check`, `pnpm test:e2e` → PASS.
- [ ] **Step 5:** Manual check with the `run` skill on a real repo with a long history: pin two branches, Focus on → fold rows with correct lanes; click expands in place; checkout another branch → graph reloads correctly; ⌘K jump to a folded sha expands it; Collapse all; Focus off restores the previous graph and eye-toggle state.
- [ ] **Step 6: Commit** `feat(sidebar): Pinned section, Pin/Unpin, Focus pinned, Collapse all`.
