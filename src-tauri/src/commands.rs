//! Tauri commands exposed to the frontend.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use git2::{Delta, DiffFindOptions, DiffOptions, Patch};
use serde::Serialize;
use tauri::{AppHandle, Manager, State, Wry};

use crate::git_read::{collect_refs, filter_hidden_chips, read_repo, seed_tip_oids, walk_repo};
use crate::i18n_err::{ierr, ierrp};
use crate::layout::{layout, EmittedRow, FoldingLayout, NCOL};
use crate::model::{
    AncestorFlags, CommitDetail, CommitMeta, DiffHunkRow, DiffLineRow, FastRefresh, FileChange, FoldInfo,
    GraphBatch, GraphData, Person, RefChip,
};

/// Static app metadata for the custom About panel — the same `PackageInfo`
/// fields `menu.rs`'s native-About builder reads, just reshaped as a plain
/// serializable struct instead of Tauri's menu-only `AboutMetadata` type.
#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub description: String,
    pub authors: Vec<String>,
    pub copyright: String,
    pub website: String,
}

/// JS: `commands.getAppInfo()`. No repo/path needed — this is pure static
/// build-time metadata (Cargo.toml's `[package]` table), never `Err`.
#[tauri::command]
#[specta::specta]
pub fn get_app_info(app: tauri::AppHandle<tauri::Wry>) -> AppInfo {
    let pkg = app.package_info();
    AppInfo {
        name: pkg.name.clone(),
        version: pkg.version.to_string(),
        description: pkg.description.to_string(),
        authors: pkg.authors.split(':').map(|s| s.trim().to_string()).collect(),
        copyright: "\u{a9} Jiucheng Zang".to_string(),
        website: "https://github.com/zangjiucheng/GitCat".to_string(),
    }
}

/// Caps so a monster commit (vendored dir, generated lockfile) can't stall the
/// UI or blow up the payload. Beyond these we flag truncation and stop.
const MAX_FILES: usize = 40;
const MAX_LINES_PER_FILE: usize = 2000;
/// Per-line byte cap. Line COUNT is bounded above, but a single line's LENGTH is
/// not: a minified/generated file can be one multi-megabyte line. Sending it
/// whole would bloat the IPC payload and — worse — the frontend renders each line
/// synchronously (syntax highlight + `{@html}` into the DOM) on the WebView's main
/// thread, so a multi-MB line freezes the whole window. Truncate on a char
/// boundary with a marker; the frontend caps again as a backstop.
const MAX_LINE_LEN: usize = 8000;

/// Truncate `s` to at most `MAX_LINE_LEN` bytes on a UTF-8 char boundary,
/// appending a marker when it actually cut anything.
fn cap_line_len(mut s: String) -> String {
    if s.len() > MAX_LINE_LEN {
        let mut cut = MAX_LINE_LEN;
        while cut > 0 && !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
        s.push_str(" … (line truncated)");
    }
    s
}

/// How many commits accumulate before one `"graph-batch"` event fires — small
/// enough that the first batch (the newest, most-relevant commits) arrives
/// almost instantly regardless of total repo size, large enough not to spam
/// hundreds of thousands of tiny IPC events on a genuinely huge repo.
const BATCH_SIZE: usize = 1000;
/// The FIRST `"graph-batch"` flushes at this much smaller row count, so the
/// newest commits paint almost immediately — enough to fill a typical viewport —
/// and every SUBSEQUENT batch reverts to the larger [`BATCH_SIZE`]. Walking +
/// laying out a full 1000 rows before the very first paint was a big chunk of the
/// "open repo → first frame" latency; the viewport only ever shows a few dozen
/// rows at once, so there's no reason to compute 1000 before showing anything.
/// The MIN_BATCH_INTERVAL throttle keeps the follow-up batches from flooding, so
/// a tall window fills within a frame or two of this first one.
const FIRST_BATCH_SIZE: usize = 64;
/// Secondary flush trigger, alongside `BATCH_SIZE`'s row-count one: a row's
/// OWN gap-segment count scales with how many lanes are simultaneously
/// active where it falls in history, not with row count at all — a repo with
/// genuinely wide/complex branching (many long-lived branches left
/// unfiltered — e.g. auto-visibility mode deliberately never restricts
/// `visible_remote`, see `sidebar.svelte.ts`'s `recomputeAutoVisibility`) can
/// produce far more than `BATCH_SIZE` gap segments within a single 1000-row
/// window. Capping the PAYLOAD size this way, independent of row count, keeps
/// a single "graph-batch" event from growing pathologically large during a
/// wide stretch of history.
///
/// ADVERSARIALLY-FOUND FIX: this used to be 20,000 — chosen back when the
/// frontend appended each batch's gap arrays with `arr.push(...payload)`
/// (a JS argument-count-limited spread, since fixed to a plain loop, see
/// `legacy/main.ts`'s `appendAll`). With that limit gone, 20,000 was needless
/// and actively harmful: a real widely-branched repo (hundreds of
/// simultaneously open lanes, e.g. every unfiltered remote branch) hit this
/// cap almost every commit, flushing batches of ~15-20 ROWS instead of
/// `BATCH_SIZE`'s intended 1000 — tens of thousands of extra "graph-batch"
/// IPC round-trips (each with its own fixed JS-side event-dispatch/redraw
/// overhead) for the exact same total data, which is what made a genuinely
/// large, widely-branched repo feel like it never finished loading. Raised
/// 10x — still keeps any one payload to a few MB, comfortably local-IPC-sized
/// — so a wide stretch of history batches at roughly ~150-200 rows instead of
/// ~15-20.
const MAX_GAP_SEGMENTS_PER_BATCH: usize = 200_000;
/// Floor on the gap between two consecutive "graph-batch" emissions for the
/// SAME load, enforced in [`stream_graph`] (not [`stream_graph_core`] itself
/// — see that function's own doc comment on why the split keeps this out of
/// the fast, deterministic unit tests). On a fast machine walking a real,
/// widely-branched repo, `stream_graph_core` can fill a full batch (either
/// `BATCH_SIZE` rows or `MAX_GAP_SEGMENTS_PER_BATCH` gap segments) in well
/// under a millisecond — nothing stops it from emitting dozens of events per
/// frame. Each individual event is cheap on the frontend, but many of them
/// arriving back-to-back can occupy the WebView's main thread long enough
/// that the separate requestAnimationFrame loop never gets a turn until the
/// whole burst drains, which is what made the canvas look frozen/blank while
/// the walk raced ahead of what the UI could actually show (see
/// `legacy/main.ts`'s own `onGraphBatch` doc comment for the frontend half of
/// this fix — a throttled explicit `draw()` call). Sleeping the REMAINDER of
/// this interval (not an unconditional fixed sleep) after every intermediate
/// batch caps the background walk's own emission rate — and therefore both
/// its IPC/serialization overhead and the main thread's event-processing
/// load — to roughly what one frame can absorb, without slowing down a walk
/// that's naturally producing batches slower than this anyway (the common
/// case for most real repos, where a batch takes longer than one frame to
/// accumulate in the first place). Never applied to the final (`done`) batch,
/// since delaying "loading is complete" serves no purpose.
const MIN_BATCH_INTERVAL: Duration = Duration::from_millis(8);
/// Caps how many commits stay resident in the frontend's live buffer, unlike
/// the old `DEFAULT_LIMIT` (50,000) this replaces, which silently truncated
/// EVERY real repo's history at that point regardless of size — streaming
/// means the cost of a large history is paid incrementally/lazily instead of
/// all at once up front, so there's no reason to cap depth for ordinary repos
/// the way that old default did.
///
/// This one's a genuine memory backstop, not a UX default: `legacy/main.ts`'s
/// `BACKEND` keeps every streamed row (and, for a widely-branched repo, WAY
/// more gap segments than rows — see `MAX_GAP_SEGMENTS_PER_BATCH`'s own doc
/// comment) resident in the WebView's memory for the lifetime of the repo
/// being open, with no eviction — an unbounded walk against a truly enormous
/// or pathologically wide repo (a many-million-commit synthetic stress case,
/// or real history with an extreme concurrently-open-lane stretch) could
/// otherwise grow that buffer into the hundreds of MB to low GB range. Half a
/// million commits comfortably covers real-world history depth (for
/// reference, a full CPython checkout across every maintenance branch is
/// ~150,000 commits) while keeping worst-case memory bounded. Unlike a
/// genuine walk error, hitting this is surfaced to the user as `truncated`
/// (see `GraphBatch`'s own doc comment) rather than silently looking like a
/// complete, ordinary finish.
const MAX_LIVE_COMMITS: usize = 500_000;

/// Guards a streaming `load_graph` load against a since-superseded call —
/// switching repos, closing one, or a manual refresh all call `load_graph`
/// again with a NEW caller-supplied `request_id` (see `load_graph`'s own doc
/// comment for why the caller, not this state, owns id generation), and each
/// call's `accept()` overwrites `generation` so any still-running background
/// walk for an OLDER id notices at its next per-commit check (see
/// `stream_graph`) and stops on its own — no explicit cancel round-trip
/// needed, unlike `git_bisect::BisectRunState`'s own cancel flag (this
/// codebase's closest precedent for a long-running background op guarded by
/// atomics with progress delivered via `app.emit(...)`). One load in flight
/// at a time per app, mirroring `watch::WatchState`'s "one thing active at a
/// time" scope.
#[derive(Default)]
pub struct GraphLoadState {
    generation: AtomicU64,
}

impl GraphLoadState {
    fn accept(&self, request_id: u64) {
        self.generation.store(request_id, Ordering::SeqCst);
    }
    fn is_current(&self, gen: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == gen
    }
}

/// Why a repository in a format GitCat can't read won't open, in words a
/// user can act on.
fn unsupported_format_message(why: &crate::repo_format::Unsupported) -> String {
    use crate::repo_format::Unsupported;
    match why {
        Unsupported::Sha256 => ierr("err_repo.unsupported_sha256"),
        Unsupported::Reftable => ierr("err_repo.unsupported_reftable"),
        Unsupported::Version(v) => ierrp("err_repo.unsupported_format_version", &[("version", &v.to_string())]),
        Unsupported::Extensions(names) => ierrp("err_repo.unsupported_extensions", &[("names", &names.join(", "))]),
    }
}

/// Start a STREAMING graph load and return almost immediately — the actual
/// data arrives entirely via `"graph-batch"` events (see [`stream_graph`]),
/// not this command's own return value. Replaces the old "one big blocking
/// call, capped at 50,000 commits" design: a huge repo used to make the user
/// wait out the entire (capped) walk before anything painted; now the newest
/// commits stream in almost instantly and the rest continues in the
/// background, with no cap on total history depth short of the memory-bounded
/// backstop (see [`MAX_LIVE_COMMITS`]'s own doc comment).
///
/// `request_id` is CALLER-supplied (a simple monotonic counter on the
/// frontend — see `legacy/main.ts`'s `startGraphStream`), not generated here,
/// specifically so the caller can record "this is the generation I'm now
/// expecting" SYNCHRONOUSLY, before ever awaiting this command's own return.
/// ADVERSARIALLY-FOUND BUG this fixes: with a server-generated id (the
/// original design), the frontend only learned its own generation once this
/// command's IPC round-trip finished — but the spawned background walk below
/// starts running (on a separate OS thread) immediately after
/// `state.accept()`, and can emit its first `"graph-batch"` event before that
/// round-trip completes. The frontend's stale-batch filter would then reject
/// that very first (and possibly several more) batches as belonging to a
/// generation it hadn't recorded yet — the exact reason "Loading repository…"
/// could keep showing well past when real data had actually started arriving.
///
/// Still fails fast and synchronously for the common "bad path" case (same
/// as the old blocking command did) by opening the repo once, off-thread,
/// before ever spawning the background walk — a repo that opens fine here
/// but somehow fails mid-walk (rare) is instead surfaced via a final
/// `GraphBatch.error`, since by that point this command has already returned.
#[tauri::command]
#[specta::specta]
pub async fn load_graph(
    app: AppHandle<Wry>,
    state: State<'_, GraphLoadState>,
    path: String,
    request_id: u64,
    expanded: Vec<String>,
) -> Result<(), String> {
    // Accepted SYNCHRONOUSLY, before the probe below even starts — any batch
    // the spawned walk emits from this point on will already match.
    state.accept(request_id);
    let probe_path = path.clone();
    crate::blocking::run_blocking(move || {
        crate::trust::open_repo(&probe_path).map(|_| ()).map_err(|e| {
            // libgit2's own words for an unsupported format ("unsupported
            // extension name extensions.refstorage") say nothing a user can
            // act on; the repo's config says exactly what it is.
            match crate::repo_format::detect(&probe_path).and_then(|f| f.unsupported()) {
                Some(why) => unsupported_format_message(&why),
                None => ierrp("err_repo.cannot_open_repo", &[("detail", e.message())]),
            }
        })
    })
    .await?;

    let app2 = app.clone();
    // NOT awaited: spawn_blocking's returned JoinHandle, simply dropped here,
    // keeps the task running to completion detached — the same
    // `run_blocking` primitive `blocking.rs` already wraps for every other
    // repo-touching command, just not awaited this one time. This is what
    // lets `load_graph` return here almost immediately while the real walk
    // continues in the background, purely via emitted `"graph-batch"` events.
    tauri::async_runtime::spawn_blocking(move || stream_graph(&app2, request_id, &path, &expanded));
    Ok(())
}

/// The walk+layout+emit loop itself, run off-thread (see [`load_graph`]'s own
/// doc comment) — looks up [`GraphLoadState`]/branch-visibility itself via
/// `app.state()`/`repo_registry::graph_scope_for` rather than receiving
/// them as parameters, since this runs detached from the command that
/// spawned it.
///
/// Interleaves [`crate::git_read::walk_repo`]'s revwalk with a
/// [`FoldingLayout`], buffering up to [`BATCH_SIZE`] rows before emitting a
/// `"graph-batch"` event — WITH A ONE-ROW LAG: a row's own trailing gap is
/// only known once the NEXT row is laid out (`LayoutBuilder::push`'s own
/// doc comment), so each row is held in `pending` until the following
/// row reveals its gap, then moved into the batch. The very last
/// row's trailing gap is empty (nothing below the last row — matches
/// `layout()`'s own indexing) and is flushed once the walk itself ends.
///
/// Thin `AppHandle`-aware shell around [`stream_graph_core`] — looks up
/// [`GraphLoadState`]/branch-visibility itself (rather than receiving them as
/// parameters, since this runs detached from the command that spawned it)
/// and wires `should_cancel`/`on_batch` to the real state/`app.emit`. Split
/// this way so the actual walk/batch/cancellation logic is directly
/// unit-testable without a real `AppHandle` — mirrors `watch.rs`'s
/// `start_watching`/`watch_repo` split and `git_bisect.rs`'s
/// `run_bisect`/`bisect_run_start` split (see `tests/graph.rs`).
fn stream_graph(app: &AppHandle<Wry>, gen: u64, path: &str, expanded: &[String]) {
    let state = app.state::<GraphLoadState>();
    if !state.is_current(gen) {
        return; // superseded before this task even got scheduled — skip the vb lookup/walk-setup entirely
    }
    // A branch-visibility-filter lookup failure degrades to "no filter" (walk
    // everything) rather than aborting the whole load — the filter is a
    // convenience, not a correctness requirement, and `path` has ALREADY been
    // confirmed to open fine by `load_graph`'s own synchronous probe.
    let vb = crate::repo_registry::graph_scope_for(app, path).unwrap_or_default();
    let expanded = parse_expanded(expanded);

    // See MIN_BATCH_INTERVAL's own doc comment — throttles the walk's own
    // emission rate so it can never flood the frontend's main thread faster
    // than roughly one batch per frame, regardless of how fast this machine
    // can walk+layout a wide/dense stretch of history.
    let mut last_emit = Instant::now();
    stream_graph_core(
        path,
        vb.local.as_deref(),
        vb.remote.as_deref(),
        vb.fold,
        &expanded,
        gen,
        BATCH_SIZE,
        MAX_LIVE_COMMITS,
        || !state.is_current(gen),
        |batch| {
            let done = batch.done;
            // A marshalled emit, NOT a bare app.emit and NOT an ipc::Channel. A
            // bare off-thread emit deadlocks (holds the webviews mutex while
            // blocking on the main thread — see event_util). An ipc::Channel
            // avoided that but did NOT deliver in a second app INSTANCE
            // (multi-window opens a whole separate process; the new window's
            // graph stayed blank). A plain global "graph-batch" event broadcast
            // to that process's own one window works there like it always did;
            // marshalling it to the main thread keeps it deadlock-free too.
            //
            // The `str` half: this thread does the serde_json work, rather than
            // handing the batch over and letting Tauri serialize it inside
            // EmitArgs::new — which, because the emit is already marshalled by
            // then, would run on the MAIN thread. Same bytes either way (both
            // end at serde_json::to_string; see event_util::emit_str_on_main),
            // only a different thread pays.
            //
            // Measured per batch, release build, against a repo with 400 live
            // lanes — tests/perf_graph_wide.rs's own fixture, which is the shape
            // MAX_GAP_SEGMENTS_PER_BATCH exists for:
            //
            //     walk + layout   ~2.4 ms
            //     serialize       ~2.8 ms   (2 MB of JSON, 200k gap segments)
            //     -------------------------
            //     total           ~5.2 ms   of MIN_BATCH_INTERVAL's 8 ms
            //
            // Three things that reading says and guessing does not. Serializing
            // costs MORE than producing the batch, so this is the largest single
            // per-batch cost, not a rounding error. It is the steady state for
            // such a repo, not a peak: the segment cap binds on nearly every
            // batch (9 of 11 in that fixture), so the main thread was paying
            // ~2.8 ms of a 16 ms frame back to back for the whole load. And it
            // genuinely is free here — 5.2 ms still fits inside the 8 ms
            // interval this thread then sleeps out, so moving the work does not
            // slow the stream down. On an ordinary repo the whole thing is
            // ~0.2 ms and none of it matters.
            //
            // A failed serialize is dropped, which is exactly what happened
            // before: EmitArgs::new's own error surfaced as an Err from emit(),
            // which emit_on_main discards. GraphBatch is plain data and serde
            // writes non-finite f64 as null rather than failing, so there is no
            // known way to reach this arm.
            if let Ok(json) = serde_json::to_string(&batch) {
                crate::event_util::emit_str_on_main(app, "graph-batch", json);
            }
            if !done {
                let elapsed = last_emit.elapsed();
                if elapsed < MIN_BATCH_INTERVAL {
                    std::thread::sleep(MIN_BATCH_INTERVAL - elapsed);
                }
            }
            last_emit = Instant::now();
        },
    );
}

/// Checks `should_cancel()` before processing every commit: once it flips
/// true (a newer `load_graph` call superseded this one), the walk just stops
/// and this function returns WITHOUT ever calling `on_batch` with
/// `done: true` — any batch already delivered is separately filtered out
/// client-side by its `generation` not matching whatever the frontend is
/// currently expecting, so a stale walk winding down never corrupts a newer
/// one's in-progress graph.
///
/// `fold` (focus mode) runs the walk through a [`FoldingLayout`]: linear runs
/// of unpinned commits come out as one fold row each (`CommitMeta.fold`),
/// except runs holding any oid in `expanded`. A held run emits nothing until
/// its terminator arrives or it reaches `layout::MAX_RUN` members (then it
/// closes early, so a long linear history still streams). `finish()` runs on
/// every exit but a cancel — at
/// the end of history, at the cap, and after a walk error — and its rows go
/// through the same one-row lag before the final flush. `max_commits` counts
/// walked commits (held fold members included), not rows.
pub fn stream_graph_core(
    path: &str,
    visible_local: Option<&[String]>,
    visible_remote: Option<&[String]>,
    fold: bool,
    expanded: &HashSet<git2::Oid>,
    generation: u64,
    batch_size: usize,
    max_commits: usize,
    mut should_cancel: impl FnMut() -> bool,
    mut on_batch: impl FnMut(GraphBatch),
) {
    let t0 = Instant::now();
    let mut focus = FocusTips::new(path);
    let mut folder = FoldingLayout::new(fold, expanded.clone());
    let mut total = 0usize;
    // The first batch flushes at FIRST_BATCH_SIZE rows instead of `batch_size`,
    // so the first frame paints fast; flipped false after that first flush.
    let mut first_batch = true;
    // Set once the walk stops because it hit MAX_LIVE_COMMITS specifically —
    // as opposed to a genuine natural finish or a should_cancel() supersede —
    // so the final batch can tell the frontend "there's more, this was capped"
    // rather than looking like an ordinary complete load.
    let mut hit_ceiling = false;

    let mut b_rows: Vec<CommitMeta> = Vec::with_capacity(batch_size);
    let mut b_oids: Vec<String> = Vec::with_capacity(batch_size);
    let mut b_lane: Vec<i16> = Vec::with_capacity(batch_size);
    let mut b_color: Vec<u8> = Vec::with_capacity(batch_size);
    let mut b_merge: Vec<u8> = Vec::with_capacity(batch_size);
    let mut b_gap_counts: Vec<i32> = Vec::with_capacity(batch_size);
    let mut b_gap_top: Vec<i16> = Vec::new();
    let mut b_gap_bot: Vec<i16> = Vec::new();
    let mut b_gap_color: Vec<u8> = Vec::new();
    // Commits the current batch stands for: a fold row weighs 1 + its members,
    // so a folded stretch of history still flushes at a steady pace.
    let mut b_weight = 0usize;
    // The most recently emitted row's own (meta, full oid, lane, color, merge,
    // weight) — held back exactly one step, see this function's own doc comment.
    let mut pending: Option<(CommitMeta, String, i16, u8, u8, usize)> = None;

    macro_rules! flush {
        ($done:expr, $error:expr, $truncated:expr) => {
            if !b_rows.is_empty() || $done {
                on_batch(GraphBatch {
                    generation,
                    rows: std::mem::take(&mut b_rows),
                    oids: std::mem::take(&mut b_oids),
                    lane: std::mem::take(&mut b_lane),
                    color: std::mem::take(&mut b_color),
                    merge: std::mem::take(&mut b_merge),
                    gap_counts: std::mem::take(&mut b_gap_counts),
                    gap_top: std::mem::take(&mut b_gap_top),
                    gap_bot: std::mem::take(&mut b_gap_bot),
                    gap_color: std::mem::take(&mut b_gap_color),
                    ncol: NCOL,
                    lane_count: folder.lane_count(),
                    total_so_far: total,
                    done: $done,
                    truncated: $truncated,
                    elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                    error: $error,
                    fold,
                });
            }
        };
    }

    // One row the folder emitted: `out.gap_segments` belongs to the PREVIOUS
    // row (whatever is currently in `pending`) — see this function's own doc
    // comment — so that one moves into the batch and this one is staged.
    macro_rules! emit_row {
        ($row:expr, $refs:expr, $out:expr) => {{
            let out = $out;
            if let Some((pm, poid, pl, pc, pmg, pw)) = pending.take() {
                b_rows.push(pm);
                b_oids.push(poid);
                b_lane.push(pl);
                b_color.push(pc);
                b_merge.push(pmg);
                b_gap_counts.push(out.gap_segments.len() as i32);
                for &(t, bt, col) in &out.gap_segments {
                    b_gap_top.push(t);
                    b_gap_bot.push(bt);
                    b_gap_color.push(col);
                }
                b_weight += pw;
                total += 1;
            }
            let (meta, oid, weight) = emitted_row_meta($row, $refs, out.merge == 1);
            pending = Some((meta, oid, out.lane, out.color, out.merge, weight));

            let row_threshold = if first_batch { FIRST_BATCH_SIZE.min(batch_size) } else { batch_size };
            if b_weight >= row_threshold || b_gap_top.len() >= MAX_GAP_SEGMENTS_PER_BATCH {
                flush!(false, None, false);
                b_weight = 0;
                first_batch = false;
            }
        }};
    }

    // NOTE: the `ancestor` bit (dims a commit already merged into HEAD) is
    // DEFERRED, NOT computed here. Computing it means an up-front full revwalk of
    // every ancestor of HEAD (O(history)) that must FINISH before the first row
    // can paint — on a large repo that dominated the open→first-frame latency.
    // Every row is instead emitted undimmed (`ancestor: false`); the frontend
    // fills the dimming in a beat later, OFF the critical path, via the SAME
    // positional `head_ancestor_flags` recompute it already runs after a checkout
    // (legacy/main.ts `recomputeAncestorsAsync`, called on the final `done`
    // batch). `head_ancestor_set` itself stays — `head_ancestor_flags_core` uses
    // it for exactly that recompute.
    let result = walk_repo(path, visible_local, visible_remote, |raw, refs| {
        if should_cancel() {
            return false;
        }
        if folder.walked() >= max_commits {
            hit_ceiling = true;
            return false;
        }

        let id = raw.id;
        let row_refs = refs.get(&id.to_string()).cloned().unwrap_or_default();
        let pinned = fold && focus.keep_visible(&raw, &row_refs);
        // Only this commit can carry chips: a held member released by it was
        // foldable, i.e. unpinned, i.e. chip-less.
        let mut row_refs = Some(row_refs);
        for (row, out) in folder.push(raw, pinned) {
            let chips = match &row {
                EmittedRow::Commit(c) if c.id == id => row_refs.take().unwrap_or_default(),
                _ => Vec::new(),
            };
            emit_row!(row, chips, out);
        }

        true
    });

    // A superseded generation stops silently here — never emits a final
    // batch, matching this function's own doc comment.
    if should_cancel() {
        return;
    }

    // Release the runs still held (end of history, the cap, or a walk error) —
    // members of a held run are never pinned, so they carry no chips.
    for (row, out) in folder.finish() {
        emit_row!(row, Vec::new(), out);
    }

    // The last row's own trailing gap is empty (nothing below it) — matches
    // `layout()`'s own indexing exactly.
    if let Some((pm, poid, pl, pc, pmg, _)) = pending.take() {
        b_rows.push(pm);
        b_oids.push(poid);
        b_lane.push(pl);
        b_color.push(pc);
        b_merge.push(pmg);
        b_gap_counts.push(0);
        total += 1;
    }

    let error = result.err().map(|e| e.message().to_string());
    flush!(true, error, hit_ceiling);
}

/// Keep a short first-parent history for HEAD and each visible branch. A
/// second commit should not immediately bury the first in an older fold.
/// Track by oid, not row number or wall time: walks interleave branches, and
/// the later ancestor-flag pass must reproduce exactly the same boundaries.
struct FocusTips {
    head: Option<git2::Oid>,
    remaining: HashMap<git2::Oid, u8>,
}

impl FocusTips {
    const DEPTH: u8 = 5;

    fn new(path: &str) -> Self {
        Self { head: head_commit_oid(path), remaining: HashMap::new() }
    }

    fn keep_visible(&mut self, commit: &crate::git_read::RawCommit, chips: &[RefChip]) -> bool {
        // The walk is topological. All children have contributed by now.
        let mut depth = self.remaining.remove(&commit.id).unwrap_or(0);
        if self.head == Some(commit.id) || chips.iter().any(|c| matches!(c.t.as_str(), "head" | "branch" | "remote")) {
            depth = Self::DEPTH;
        }
        if depth > 1 {
            if let Some(&parent) = commit.parents.first() {
                let left = self.remaining.entry(parent).or_default();
                *left = (*left).max(depth - 1);
            }
        }
        // Tags keep their own row without opening up another five commits.
        depth > 0 || !chips.is_empty()
    }
}

/// HEAD's commit, resolved once before a graph walk: focus mode never folds
/// it. Unborn HEAD, a HEAD that doesn't peel, or a repo that won't open → None.
fn head_commit_oid(path: &str) -> Option<git2::Oid> {
    let repo = crate::trust::open_repo(path).ok()?;
    let head = repo.head().ok()?;
    let id = head.peel_to_commit().ok()?.id();
    Some(id)
}

/// The `expanded` oids a command received, parsed; invalid strings are ignored.
fn parse_expanded(expanded: &[String]) -> HashSet<git2::Oid> {
    expanded.iter().filter_map(|s| git2::Oid::from_str(s).ok()).collect()
}

/// The oid a row stands at: the commit's own, or a fold row's newest member's.
fn emitted_row_oid(row: &EmittedRow) -> git2::Oid {
    match row {
        EmittedRow::Commit(c) => c.id,
        EmittedRow::Fold(members) => members[0].id,
    }
}

/// Wire meta, full oid and batch weight (commits it stands for) of one row
/// a [`FoldingLayout`] emitted. A fold row has no sha/subject/chips of its
/// own; it borrows its newest member's author/committer.
fn emitted_row_meta(row: EmittedRow, refs: Vec<RefChip>, merge: bool) -> (CommitMeta, String, usize) {
    let person = |p: &(String, String, i64)| Person { n: p.0.clone(), e: p.1.clone(), t: p.2 };
    match row {
        EmittedRow::Commit(c) => {
            let sha = c.id.to_string();
            let meta = CommitMeta {
                sha: sha[..7.min(sha.len())].to_string(),
                subject: c.subject,
                an: person(&c.author),
                cm: person(&c.committer),
                refs,
                merge,
                ancestor: false, // deferred — filled by the frontend's head_ancestor_flags recompute
                fold: None,
            };
            (meta, sha, 1)
        }
        EmittedRow::Fold(members) => {
            let times = members.iter().map(|m| m.committer.2);
            let info = FoldInfo {
                count: members.len() as u32,
                members: members.iter().map(|m| m.id.to_string()).collect(),
                oldest: times.clone().min().unwrap_or(0),
                newest: times.max().unwrap_or(0),
            };
            let meta = CommitMeta {
                sha: String::new(),
                subject: String::new(),
                an: person(&members[0].author),
                cm: person(&members[0].committer),
                refs: Vec::new(),
                merge: false,
                ancestor: false,
                fold: Some(info),
            };
            let weight = 1 + members.len();
            (meta, members[0].id.to_string(), weight)
        }
    }
}

/// Ancestor-of-HEAD set — the commits already IN the current branch, so the UI
/// can dim them and let un-merged work stand out. A revwalk pushing ONLY HEAD,
/// collected as oids (best-effort: a detached/unborn HEAD => empty set =>
/// nothing dimmed). O(HEAD's ancestors); a per-commit membership lookup is
/// O(1). The `HashSet` owns the oids, so it outlives the repo opened for it.
/// Shared by `stream_graph_core` (full load) and `head_ancestor_flags` (the
/// incremental recompute after a checkout), so the two can never disagree.
fn head_ancestor_set(path: &str) -> HashSet<git2::Oid> {
    crate::trust::open_repo(path)
        .ok()
        .and_then(|repo| {
            let mut w = repo.revwalk().ok()?;
            w.push_head().ok()?;
            Some(w.flatten().collect())
        })
        .unwrap_or_default()
}

/// Recompute ONLY the per-row `ancestor` (dimming) bit for the currently-loaded
/// graph, positionally, WITHOUT rebuilding it — the cheap half of a fast
/// checkout refresh (see the frontend's `fastRefreshGraph`). Walks the same
/// revwalk `stream_graph_core` does (same visibility, same `MAX_LIVE_COMMITS`
/// cap, same folding) but emits a bare `Vec<bool>` instead of `CommitMeta`
/// + gap segments — so `flags[i]` lines up with graph row `i` by
/// construction. With `fold == false` it skips layout entirely (one row per
/// walked commit, so one bool per commit is already aligned). That alignment only holds while the reachable set is unchanged
/// (which the frontend's Gate A/B have already established); `n` is returned so
/// the frontend can defend against a set that changed under it (apply only if
/// `n` still equals its loaded row count).
pub fn head_ancestor_flags_core(
    path: &str,
    visible_local: Option<&[String]>,
    visible_remote: Option<&[String]>,
    fold: bool,
    expanded: &HashSet<git2::Oid>,
) -> AncestorFlags {
    let head_ancestors = head_ancestor_set(path);
    let mut flags: Vec<bool> = Vec::new();
    if !fold {
        // Outside focus mode the stream emits exactly one row per walked
        // commit, in walk order, so one membership test per commit lines up —
        // no layout pass (O(lanes) per commit on a wide repo) needed.
        let _ = walk_repo(path, visible_local, visible_remote, |raw, _| {
            if flags.len() >= MAX_LIVE_COMMITS {
                return false;
            }
            flags.push(head_ancestors.contains(&raw.id));
            true
        });
        return AncestorFlags { n: flags.len(), flags };
    }
    let mut focus = FocusTips::new(path);
    let mut folder = FoldingLayout::new(fold, expanded.clone());
    // Mirrors `stream_graph_core` EXACTLY so the row count/order (and thus
    // every index) matches: the same folder, the same pinned test, the same
    // walked-commits cap, `finish()` after the walk. A fold row's flag is its
    // newest member's. (The stream's one-row lag only delays rows, never
    // reorders or drops them, so a plain push per emitted row lines up.)
    let mut push_flags = |rows: Vec<(EmittedRow, crate::layout::RowOut)>| {
        flags.extend(rows.iter().map(|(row, _)| head_ancestors.contains(&emitted_row_oid(row))));
    };
    let _ = walk_repo(path, visible_local, visible_remote, |raw, refs| {
        if folder.walked() >= MAX_LIVE_COMMITS {
            return false;
        }
        let chips = refs.get(&raw.id.to_string()).map(Vec::as_slice).unwrap_or_default();
        let pinned = focus.keep_visible(&raw, chips);
        push_flags(folder.push(raw, pinned));
        true
    });
    push_flags(folder.finish());
    AncestorFlags { n: flags.len(), flags }
}

/// A 64-bit signature over the repo's user-visible ref set (every local/remote/tag
/// full refname + its target oid, plus HEAD's oid), order-independent. The
/// frontend compares it to the last one: identical signature + unchanged HEAD
/// means nothing ref-related moved, so a repo-changed event was a pure
/// working-tree change (staging) and the graph needs no work at all.
/// `DefaultHasher::new()` is seeded with fixed keys, so this is stable within
/// and across processes (unlike `RandomState`).
fn ref_signature(repo: &git2::Repository) -> String {
    use std::hash::{Hash, Hasher};
    // XOR-fold each ref's own hash so the result is independent of iteration
    // order without having to collect + sort the whole ref list first.
    let mut acc: u64 = 0;
    if let Ok(refs) = repo.references() {
        for r in refs.flatten() {
            // GitCat's own refs change on every operation and aren't in the
            // graph; counting them made every snapshot read as "refs changed".
            let name = r.name().unwrap_or("");
            if crate::safety::INTERNAL_REF_PREFIXES.iter().any(|p| name.starts_with(p)) {
                continue;
            }
            let target = match r.peel_to_commit() {
                Ok(c) => c.id(),
                Err(_) => continue,
            };
            let mut h = std::collections::hash_map::DefaultHasher::new();
            r.name().unwrap_or("").hash(&mut h);
            target.as_bytes().hash(&mut h);
            acc ^= h.finish();
        }
    }
    if let Some(head) = repo.head().ok().and_then(|h| h.peel_to_commit().ok()) {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        "HEAD".hash(&mut h);
        head.id().as_bytes().hash(&mut h);
        acc ^= h.finish();
    }
    format!("{acc:016x}")
}

/// The testable core of [`graph_fast_refresh`] — takes the visible-branch
/// filter explicitly instead of looking it up via an `AppHandle`, so it's
/// callable from a plain integration test (mirrors `stream_graph_core` /
/// `head_ancestor_flags_core`). Reads refs only; never walks the commit graph.
pub fn graph_fast_refresh_core(
    path: &str,
    visible_local: Option<&[String]>,
    visible_remote: Option<&[String]>,
    fold: bool,
) -> Result<FastRefresh, String> {
    let repo = crate::trust::open_repo(path).map_err(|e| e.message().to_string())?;

    let head_oid = repo
        .head()
        .ok()
        .and_then(|h| h.peel_to_commit().ok())
        .map(|c| c.id().to_string());

    let seed_tips = seed_tip_oids(&repo, visible_local, visible_remote)
        .into_iter()
        .map(|o| o.to_string())
        .collect();

    let ref_sig = ref_signature(&repo);

    let mut chips = collect_refs(&repo);
    filter_hidden_chips(&mut chips, visible_local, visible_remote);
    let ref_chips: Vec<(String, Vec<crate::model::RefChip>)> = chips.into_iter().collect();

    Ok(FastRefresh { head_oid, seed_tips, ref_sig, ref_chips, fold })
}

/// JS: `commands.graphFastRefresh(path)`. The cheap snapshot the frontend's
/// `reloadGraph` uses to decide whether a change can skip the full history
/// re-walk — seed tips + HEAD (full oids, for collision-free "already loaded?"
/// gates), a whole-ref-set signature, and the exact filtered ref chips.
#[tauri::command]
#[specta::specta]
pub async fn graph_fast_refresh(app: AppHandle<Wry>, path: String) -> Result<FastRefresh, String> {
    crate::blocking::run_blocking(move || {
        let vb = crate::repo_registry::graph_scope_for(&app, &path).unwrap_or_default();
        graph_fast_refresh_core(&path, vb.local.as_deref(), vb.remote.as_deref(), vb.fold)
    })
    .await
}

/// JS: `commands.headAncestorFlags(path, fold, expanded)`. Positional recompute
/// of the graph's `ancestor` dimming bits after HEAD moved (checkout), without
/// a full reload — see `head_ancestor_flags_core`. Takes the same visibility
/// scope as the load, and the `fold`/`expanded` the loaded rows were streamed
/// with (from the caller, not the registry: another window may have toggled
/// Focus since), so its rows match.
#[tauri::command]
#[specta::specta]
pub async fn head_ancestor_flags(
    app: AppHandle<Wry>,
    path: String,
    fold: bool,
    expanded: Vec<String>,
) -> Result<AncestorFlags, String> {
    crate::blocking::run_blocking(move || {
        let vb = crate::repo_registry::graph_scope_for(&app, &path).unwrap_or_default();
        let expanded = parse_expanded(&expanded);
        Ok(head_ancestor_flags_core(&path, vb.local.as_deref(), vb.remote.as_deref(), fold, &expanded))
    })
    .await
}

/// Open `path`, walk its commits, lay out the swimlane graph, and return the
/// full payload the canvas renders. `limit` caps how many commits are loaded.
/// `visible_local`/`visible_remote`: `None`+`None` walks every branch (today's
/// default); `Some`+`Some` restricts the walk to just the named branches (+
/// HEAD, always) — see `git_read::read_repo`'s own doc comment.
pub fn build_graph(
    path: &str,
    limit: usize,
    visible_local: Option<&[String]>,
    visible_remote: Option<&[String]>,
) -> Result<GraphData, String> {
    let t0 = Instant::now();
    let mut read = read_repo(path, limit, visible_local, visible_remote).map_err(|e| e.message().to_string())?;
    let read_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let t1 = Instant::now();
    let lay = layout(&read.commits);
    let layout_ms = t1.elapsed().as_secs_f64() * 1000.0;

    // Build per-row metadata, moving ref chips out of the map as we go.
    let rows: Vec<CommitMeta> = read
        .commits
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let sha = c.id.to_string();
            CommitMeta {
                sha: sha[..7.min(sha.len())].to_string(),
                subject: c.subject.clone(),
                an: Person { n: c.author.0.clone(), e: c.author.1.clone(), t: c.author.2 },
                cm: Person { n: c.committer.0.clone(), e: c.committer.1.clone(), t: c.committer.2 },
                refs: read.refs.remove(&sha).unwrap_or_default(),
                merge: lay.merge[i] == 1,
                ancestor: false, // non-streaming path — dimming is a live-graph feature
                fold: None,
            }
        })
        .collect();

    Ok(GraphData {
        n: read.commits.len(),
        lane: lay.lane,
        color: lay.color,
        merge: lay.merge,
        gap_start: lay.gap_start,
        gap_top: lay.gap_top,
        gap_bot: lay.gap_bot,
        gap_color: lay.gap_color,
        rows,
        ncol: NCOL,
        lane_count: lay.lane_count,
        layout_ms,
        read_ms,
    })
}

/// Tauri command: return the full message + real changed-file tree + diff hunks
/// for a single commit. Diffs the commit tree against its FIRST parent (empty
/// tree for a root commit; first parent for a merge). Read-only.
///
/// BUG FIX: was a plain (non-async) `fn` — per `blocking.rs`'s doc comment,
/// that runs INLINE on Tauri's main thread. This opens the repo, diffs two
/// trees, and can generate patches + line-by-line hunks for dozens of files,
/// so clicking a commit with a large diff froze the whole window (not just
/// the detail panel) until the diff finished. `async fn` + `run_blocking`
/// moves the work onto Tauri's blocking-task thread pool instead.
#[tauri::command]
#[specta::specta]
pub async fn commit_detail(path: String, sha: String) -> Result<CommitDetail, String> {
    crate::blocking::run_blocking(move || commit_detail_inner(&path, &sha).map_err(|e| e.message().to_string())).await
}

fn commit_detail_inner(path: &str, sha: &str) -> Result<CommitDetail, git2::Error> {
    let repo = crate::trust::open_repo(path)?;
    // `sha` may be a 7-char abbreviation (the graph rows carry short shas) or a
    // full 40-char oid; find_commit_by_prefix resolves either.
    let commit = repo.find_commit_by_prefix(sha)?;
    let full_sha = commit.id().to_string();
    let subject = commit.summary().unwrap_or("").to_string();
    let body = commit.body().unwrap_or("").trim_end().to_string();
    let message = commit.message().unwrap_or("").to_string();

    // New side is this commit's tree; old side is the first parent's tree, or
    // None (the empty tree) for a root commit -> everything shows as added.
    let new_tree = commit.tree()?;
    let parent_tree = if commit.parent_count() > 0 {
        Some(commit.parent(0)?.tree()?)
    } else {
        None
    };

    let d = diff_trees(&repo, parent_tree.as_ref(), Some(&new_tree))?;

    let short_sha = full_sha[..7.min(full_sha.len())].to_string();
    Ok(CommitDetail {
        sha: full_sha,
        short_sha,
        subject,
        body,
        message,
        additions: d.additions,
        deletions: d.deletions,
        files_changed: d.file_tree.len(),
        truncated: d.truncated,
        file_tree: d.file_tree,
    })
}

/// The part of a commit's detail that is not about the commit at all: the
/// tree-to-tree diff, its per-file hunks, and the totals.
///
/// Extracted from [`commit_detail_inner`] so the two-commit compare (#49) can
/// produce the SAME `FileChange` rows for an arbitrary pair of trees. The
/// alternative was a second copy of this loop — the rename/copy detection, the
/// binary handling, the per-file and whole-diff caps, the hunk truncation —
/// which is exactly the kind of duplicate that drifts one fix at a time.
pub(crate) struct TreeDiff {
    pub file_tree: Vec<FileChange>,
    pub additions: usize,
    pub deletions: usize,
    pub truncated: bool,
}

/// Diff `old` -> `new`. `None` on a side means the empty tree, which is how a
/// root commit shows everything as added.
pub(crate) fn diff_trees(
    repo: &git2::Repository,
    old: Option<&git2::Tree<'_>>,
    new: Option<&git2::Tree<'_>>,
) -> Result<TreeDiff, git2::Error> {
    let mut opts = DiffOptions::new();
    opts.context_lines(3)
        .include_typechange(true)
        .id_abbrev(7);
    let mut diff =
        repo.diff_tree_to_tree(old, new, Some(&mut opts))?;

    // Partial clone (`--filter=blob:none`): the tree diff above reads trees
    // only, which a partial clone always has. Everything below — rename
    // similarity and the patches — reads blob CONTENT, which libgit2 cannot
    // fetch on its own. Fetch every blob this diff touches in one go first;
    // in an ordinary repo this is one cached stat (see promisor.rs).
    crate::promisor::ensure_blobs_git2(repo, crate::promisor::diff_blob_oids(&diff))?;

    // Fold rename/copy detection in so status R/C (and old_path) are meaningful.
    let mut find = DiffFindOptions::new();
    find.renames(true).copies(true).rename_limit(1000); // bound O(files^2) scan on pathological commits
    let _ = diff.find_similar(Some(&mut find));

    let num_deltas = diff.deltas().len();
    let mut file_tree: Vec<FileChange> = Vec::new();
    let mut total_add = 0usize;
    let mut total_del = 0usize;
    let mut diff_truncated = false;

    for idx in 0..num_deltas {
        if file_tree.len() >= MAX_FILES {
            diff_truncated = true;
            break;
        }
        let delta = match diff.get_delta(idx) {
            Some(d) => d,
            None => continue,
        };
        if matches!(delta.status(), Delta::Unmodified) {
            continue;
        }

        let status = status_char(delta.status()).to_string();
        let new_path = path_of(delta.new_file().path());
        let old_path = path_of(delta.old_file().path());
        let is_rename = matches!(delta.status(), Delta::Renamed | Delta::Copied);
        // Show the new path; fall back to the old path for a delete.
        let path = new_path
            .clone()
            .filter(|p| !p.is_empty())
            .or_else(|| old_path.clone())
            .unwrap_or_default();
        let lang = guess_lang(&path);
        let old_path = if is_rename { old_path } else { None };

        // Generating the patch loads the blobs, which populates the delta's
        // binary flag. `from_diff` returns None for a binary (or unchanged)
        // file, but for some binaries it still returns a hunk-less patch, so
        // also consult the file flags.
        let patch = Patch::from_diff(&diff, idx)?;
        let is_binary =
            patch.is_none() || delta.new_file().is_binary() || delta.old_file().is_binary();
        if is_binary {
            file_tree.push(FileChange {
                path,
                old_path,
                status,
                additions: 0,
                deletions: 0,
                binary: true,
                truncated: false,
                lang,
                hunks: Vec::new(),
            });
            continue;
        }
        let patch = patch.expect("non-binary patch is Some");

        let (_context, additions, deletions) = patch.line_stats()?;
        total_add += additions;
        total_del += deletions;

        let mut hunks: Vec<DiffHunkRow> = Vec::new();
        let mut emitted = 0usize;
        let mut file_truncated = false;
        let num_hunks = patch.num_hunks();
        'hunks: for h in 0..num_hunks {
            let (hunk, _lines) = patch.hunk(h)?;
            let header = String::from_utf8_lossy(hunk.header())
                .trim_end_matches(['\n', '\r'])
                .to_string();
            let n = patch.num_lines_in_hunk(h)?;
            let mut rows: Vec<DiffLineRow> = Vec::with_capacity(n);
            for l in 0..n {
                if emitted >= MAX_LINES_PER_FILE {
                    file_truncated = true;
                    diff_truncated = true;
                    break 'hunks;
                }
                let line = patch.line_in_hunk(h, l)?;
                // Keep only real content lines; skip the "\ No newline at end of
                // file" EOFNL markers ('=','>','<') and any header pseudo-lines.
                let kind = match line.origin() {
                    '+' => "+",
                    '-' => "-",
                    ' ' => " ",
                    _ => continue,
                };
                let text = cap_line_len(
                    String::from_utf8_lossy(line.content())
                        .trim_end_matches(['\n', '\r'])
                        .to_string(),
                );
                rows.push(DiffLineRow {
                    kind: kind.to_string(),
                    old_no: line.old_lineno(),
                    new_no: line.new_lineno(),
                    text,
                });
                emitted += 1;
            }
            hunks.push(DiffHunkRow { header, lines: rows });
        }

        file_tree.push(FileChange {
            path,
            old_path,
            status,
            additions,
            deletions,
            binary: false,
            truncated: file_truncated,
            lang,
            hunks,
        });
    }
    Ok(TreeDiff { file_tree, additions: total_add, deletions: total_del, truncated: diff_truncated })
}

/// Every commit reachable from `sha` by walking parent edges (`sha` itself
/// included) as short (7-char) hashes — matching `CommitMeta.sha`'s own
/// truncation, so the frontend can test membership directly against
/// `BACKEND.rows[r].sha` with no extra sha<->row lookup structure needed.
///
/// Exists for one reason: legacy/main.ts's cherry-pick/merge drag-legality
/// check (`legalPick`/`legalMerge`) used to approximate "is the drop target
/// an ancestor of the dragged commit" as "does the target have a larger row
/// index" — a fine guess on one unbranched line, but wrong across branches:
/// row order interleaves every branch by time/topology, so a commit on a
/// totally unrelated branch can easily sit at a larger row index than the
/// source WITHOUT being its ancestor at all, silently rejecting one of the
/// most common real cherry-pick uses (taking a commit onto a different
/// branch) whenever the target happened to land lower on screen.
///
/// A live drag re-checks legality every frame for every VISIBLE row (see
/// `draw()`'s own `legalPick`/`legalMerge` call in main.ts) — far too hot a
/// path for a per-hover IPC round trip — so this is called once, when the
/// drag STARTS, and the result cached client-side as a `Set` for the rest of
/// that one gesture's synchronous per-frame checks.
///
/// Capped at `MAX_LIVE_COMMITS`, the same pathological-repo backstop
/// `stream_graph_core` uses — a truncated result degrades to "very deep
/// ancestors stop being recognized as ancestors", not a hang.
///
/// JS: `commands.ancestorsOf(path, sha)`.
///
/// BUG FIX: was a plain (non-async) `fn` — per `blocking.rs`'s doc comment,
/// that runs INLINE on Tauri's main thread. This opens the repo and walks
/// the full ancestor chain from `sha` (up to `MAX_LIVE_COMMITS`), so on a
/// repo with a long history starting a drag froze the entire window, not
/// just the drag gesture, until the walk finished. `async fn` + `run_blocking`
/// moves the walk onto Tauri's blocking-task thread pool instead.
#[tauri::command]
#[specta::specta]
pub async fn ancestors_of(path: String, sha: String) -> Result<Vec<String>, String> {
    crate::blocking::run_blocking(move || ancestors_of_inner(&path, &sha).map_err(|e| e.message().to_string())).await
}

fn ancestors_of_inner(path: &str, sha: &str) -> Result<Vec<String>, git2::Error> {
    let repo = crate::trust::open_repo(path)?;
    let start = repo.find_commit_by_prefix(sha)?;

    let mut walk = repo.revwalk()?;
    walk.push(start.id())?;
    walk.set_sorting(git2::Sort::TOPOLOGICAL)?; // pure reachability — skip the costlier default time-sort

    walk.take(MAX_LIVE_COMMITS)
        .map(|oid| oid.map(|o| { let s = o.to_string(); s[..7.min(s.len())].to_string() }))
        .collect()
}

/// libgit2 delta status -> the one-letter code the frontend tree renders.
fn status_char(status: Delta) -> &'static str {
    match status {
        Delta::Added => "A",
        Delta::Deleted => "D",
        Delta::Renamed => "R",
        Delta::Copied => "C",
        Delta::Typechange => "T",
        _ => "M", // Modified and anything else tree-diffs produce
    }
}

/// A diff-side path (relative to repo root) as an owned String, if present.
fn path_of(p: Option<&std::path::Path>) -> Option<String> {
    p.map(|p| p.to_string_lossy().into_owned())
}

/// Extension -> a `GRAMMARS` key the frontend highlighter understands; unknown
/// extensions fall back to "generic" (the JS does `GRAMMARS[lang]||generic`).
fn guess_lang(path: &str) -> String {
    let ext = path.rsplit('.').next().unwrap_or("");
    match ext {
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" => "ts",
        _ => "generic",
    }
    .to_string()
}

#[cfg(test)]

mod cap_line_len_tests {

    use super::{cap_line_len, MAX_LINE_LEN};



    #[test]

    fn leaves_short_lines_untouched() {

        let s = "a normal line of code".to_string();

        assert_eq!(cap_line_len(s.clone()), s);

    }



    #[test]

    fn truncates_an_oversized_line_with_a_marker() {

        let out = cap_line_len("x".repeat(MAX_LINE_LEN * 3));

        assert!(out.len() < MAX_LINE_LEN * 3);

        assert!(out.ends_with(" … (line truncated)"));

        assert!(out.starts_with(&"x".repeat(100)));

    }



    #[test]

    fn cuts_on_a_utf8_boundary_without_panicking() {

        // A multibyte char (é = 2 bytes) repeated so the naive cut at

        // MAX_LINE_LEN lands mid-codepoint; must back off to a boundary.

        let out = cap_line_len("é".repeat(MAX_LINE_LEN));

        assert!(out.ends_with(" … (line truncated)"));

        // The truncated prefix must still be valid UTF-8 (String guarantees it,

        // but this asserts we never panicked splitting one).

        assert!(out.chars().count() > 0);

    }

}
