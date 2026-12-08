//! Swimlane DAG layout: assign each commit a lane and emit the per-gap edge
//! segments the canvas renderer draws. Single forward pass over commits in
//! child-before-parent order; lanes are recycled via a free-slot scan.
//!
//! Output matches the prototype's CSR model: for each `gap r` (band between
//! row r and row r+1) a list of segments {top lane @row r, bottom lane @row r+1,
//! colour}. Straight when top == bottom, an S-curve otherwise (merge / converge).
//!
//! [`LayoutBuilder`] is the pushable core this whole module is built from —
//! its `push()` processes exactly one commit at a time against small,
//! self-contained running state (`lanes`/`top_of`/`color_ctr`), which is what
//! lets `commands::stream_graph` interleave layout with the revwalk itself
//! and emit batches as they're ready, instead of waiting for the whole walk
//! to finish first. [`layout`] (the original, still-used-by-tests batch
//! entry point) is now just a thin loop over `LayoutBuilder::push` that
//! reassembles the exact same [`Layout`]/CSR shape — a behavior-preserving
//! wrapper, not a parallel implementation to keep in sync.

use std::collections::HashSet;

use git2::Oid;

use crate::git_read::RawCommit;

pub const NCOL: u8 = 7;

struct Lane {
    target: Oid, // the parent commit this descending line is heading toward
    color: u8,
}

pub struct Layout {
    pub lane: Vec<i16>,
    pub color: Vec<u8>,
    pub merge: Vec<u8>,
    pub gap_start: Vec<i32>,
    pub gap_top: Vec<i16>,
    pub gap_bot: Vec<i16>,
    pub gap_color: Vec<u8>,
    pub lane_count: usize,
}

/// Find the lowest free lane index (reuse recycles branch lanes so the graph
/// stays compact); grow if none free. Initialises the new lane's `top_of`.
fn alloc(lanes: &mut Vec<Option<Lane>>, top_of: &mut Vec<i16>) -> usize {
    for l in 0..lanes.len() {
        if lanes[l].is_none() {
            top_of[l] = l as i16;
            return l;
        }
    }
    lanes.push(None);
    top_of.push((lanes.len() - 1) as i16);
    lanes.len() - 1
}

/// One commit's own layout result from [`LayoutBuilder::push`].
pub struct RowOut {
    pub lane: i16,
    pub color: u8,
    pub merge: u8,
    /// Gap segments finalized as a side effect of processing this commit —
    /// these belong to the PREVIOUS commit's own trailing gap (the band
    /// between it and THIS commit), not this commit's own. Empty on the very
    /// first `push()` call (no prior lane state exists yet to close out) and,
    /// by construction, on any call where every incoming lane converges
    /// straight down with nothing else active — same semantics the original
    /// single-pass `layout()` loop's `if r>0 { gaps[r-1]... }` block had.
    pub gap_segments: Vec<(i16, i16, u8)>,
}

/// Incremental swimlane layout: feed commits one at a time via [`push`],
/// child-before-parent order (the same order `walk_repo`'s revwalk already
/// produces) — see this module's own doc comment for why this shape exists.
///
/// [`push`]: LayoutBuilder::push
#[derive(Default)]
pub struct LayoutBuilder {
    lanes: Vec<Option<Lane>>,
    top_of: Vec<i16>, // per active lane: its x at the top of the next gap
    color_ctr: u32,
    lane_count: usize,
}

impl LayoutBuilder {
    pub fn new() -> Self {
        Self::default()
    }

    /// High-water lane count so far (the max graph width seen across every
    /// `push()` call so far) — `Layout::lane_count`'s incremental source.
    pub fn lane_count(&self) -> usize {
        self.lane_count
    }

    /// Active lanes heading toward `oid` — its children seen so far.
    pub fn incoming_count(&self, oid: Oid) -> usize {
        self.lanes.iter().flatten().filter(|ln| ln.target == oid).count()
    }

    /// Process exactly one commit, in child-before-parent order, mutating
    /// this builder's running lane state and returning that commit's own
    /// lane/color/merge assignment plus the previous commit's now-finalized
    /// trailing gap (see [`RowOut`]'s own doc comment on that indexing).
    pub fn push(&mut self, c: &RawCommit) -> RowOut {
        // 1) which active lanes are heading toward this commit?
        let mut incoming: Vec<usize> = Vec::new();
        for l in 0..self.lanes.len() {
            if let Some(ln) = &self.lanes[l] {
                if ln.target == c.id {
                    incoming.push(l);
                }
            }
        }
        let cl: usize;
        let color_c: u8;
        if incoming.is_empty() {
            cl = alloc(&mut self.lanes, &mut self.top_of); // branch tip
            color_c = (self.color_ctr % NCOL as u32) as u8;
            self.color_ctr += 1;
        } else {
            cl = *incoming.iter().min().unwrap();
            color_c = self.lanes[cl].as_ref().unwrap().color;
        }

        // 2) the PREVIOUS commit's own trailing gap, with the incoming lanes
        // converging into cl — empty when self.lanes was empty coming in
        // (the very first push), matching the original loop's `if r>0` guard.
        let mut gap_segments = Vec::new();
        for l in 0..self.lanes.len() {
            if let Some(ln) = &self.lanes[l] {
                let bot = if incoming.contains(&l) { cl as i16 } else { l as i16 };
                gap_segments.push((self.top_of[l], bot, ln.color));
            }
        }

        // 3) transition lanes for this commit's outgoing edges (state descending below this row).
        for &l in &incoming {
            if l != cl {
                self.lanes[l] = None; // converged into cl; recycle
            }
        }
        if c.parents.is_empty() {
            self.lanes[cl] = None; // root: lane tips out
        } else {
            self.lanes[cl] = Some(Lane { target: c.parents[0], color: color_c }); // first parent continues
        }
        // default: every still-active line goes straight down in the next gap
        for l in 0..self.lanes.len() {
            if self.lanes[l].is_some() {
                self.top_of[l] = l as i16;
            }
        }
        // extra parents (merge): each diverges into a fresh lane, originating from cl
        if c.parents.len() > 1 {
            for pk in c.parents.iter().skip(1) {
                let fl = alloc(&mut self.lanes, &mut self.top_of);
                let col = (self.color_ctr % NCOL as u32) as u8;
                self.color_ctr += 1;
                self.lanes[fl] = Some(Lane { target: *pk, color: col });
                self.top_of[fl] = cl as i16; // its first segment curves out from cl
            }
        }

        self.lane_count = self.lane_count.max(self.lanes.len());

        RowOut { lane: cl as i16, color: color_c, merge: if c.parents.len() > 1 { 1 } else { 0 }, gap_segments }
    }
}

/// Shortest linear run that collapses into a fold row; shorter runs are
/// emitted as their plain commits.
pub const MIN_FOLD: usize = 3;

/// Longest run [`FoldingLayout`] holds: a run that reaches this many members
/// is closed at once (terminated at its own `next`), so a long linear history
/// streams as stacked fold rows instead of being held — in memory and off
/// screen — until the walk ends.
pub const MAX_RUN: usize = 2_000;

/// One row [`FoldingLayout`] emits: a real commit, or a fold row standing in
/// for a linear run of commits (members newest first).
pub enum EmittedRow {
    Commit(RawCommit),
    Fold(Vec<RawCommit>),
}

/// A linear run being held back from the builder: `members` newest first,
/// `next` the parent the last member points at (the commit that will either
/// extend the run or terminate it).
struct HeldRun {
    members: Vec<RawCommit>,
    next: Oid,
}

/// [`LayoutBuilder`] plus folding of linear runs, for the streaming walk.
///
/// A commit is foldable when it is not pinned (no ref chip, not HEAD — the
/// caller decides), has exactly one parent, and exactly one child in the
/// walk. The walk is topological, so every child has been pushed (it holds a
/// builder lane targeting this commit) or held (a held run's `next` is this
/// commit) by the time the commit arrives — their sum is its child count.
///
/// Foldable commits are held, not pushed. A run is closed when a
/// non-foldable commit it points at arrives: a run of [`MIN_FOLD`]+ members
/// (none of them in `expanded`) becomes one fold row, pushed into the builder
/// as a synthetic commit `members[0] -> terminator` — it takes over the lane
/// that targeted `members[0]` and hands it to the terminator, so lanes stay
/// connected. Shorter or expanded runs are pushed member by member. Either
/// way the run lands just above its terminator, not where it began (a
/// user-approved trade-off). A held run emits nothing until it closes, so a
/// run that reaches [`MAX_RUN`] members closes early, terminated at its own
/// `next`: a long linear history comes out as stacked fold rows of at most
/// `MAX_RUN` commits each, while the walk is still going.
///
/// With `fold == false` this is exactly a `LayoutBuilder`, one row per push.
pub struct FoldingLayout {
    builder: LayoutBuilder,
    fold: bool,
    /// Every member oid of every run the user expanded: a run containing ANY
    /// of them is emitted unfolded (its first member can change when a new
    /// commit moves the branch chip off the old tip).
    expanded: HashSet<Oid>,
    /// Open runs, in creation order.
    held: Vec<HeldRun>,
    walked: usize,
}

impl FoldingLayout {
    pub fn new(fold: bool, expanded: HashSet<Oid>) -> Self {
        Self { builder: LayoutBuilder::new(), fold, expanded, held: Vec::new(), walked: 0 }
    }

    /// Process one walked commit (child before parent). Returns the rows that
    /// are now final — possibly none (the commit was held), possibly several
    /// (runs terminating at this commit close first, then the commit itself).
    pub fn push(&mut self, c: RawCommit, pinned: bool) -> Vec<(EmittedRow, RowOut)> {
        self.walked += 1;
        if !self.fold {
            let out = self.builder.push(&c);
            return vec![(EmittedRow::Commit(c), out)];
        }

        let held_children = self.held.iter().filter(|h| h.next == c.id).count();
        let children = self.builder.incoming_count(c.id) + held_children;
        let foldable = !pinned && c.parents.len() == 1 && children == 1;
        if foldable {
            if let Some(i) = self.held.iter().position(|h| h.next == c.id) {
                let h = &mut self.held[i];
                h.next = c.parents[0];
                h.members.push(c);
                if h.members.len() < MAX_RUN {
                    return Vec::new();
                }
                // Full: close it now, terminated at its own `next`. That commit
                // then has exactly one incoming lane (this row's) and starts a
                // fresh run when it arrives.
                let h = self.held.remove(i);
                let terminator = h.next;
                let mut out = Vec::new();
                self.close(h, terminator, &mut out);
                return out;
            }
        }

        let mut out = Vec::new();
        if held_children > 0 {
            let (closing, open): (Vec<HeldRun>, Vec<HeldRun>) =
                std::mem::take(&mut self.held).into_iter().partition(|h| h.next == c.id);
            self.held = open; // partition keeps creation order on both sides
            for h in closing {
                self.close(h, c.id, &mut out);
            }
        }
        if foldable {
            self.held.push(HeldRun { next: c.parents[0], members: vec![c] });
            return out;
        }
        let row = self.builder.push(&c);
        out.push((EmittedRow::Commit(c), row));
        out
    }

    /// End of walk (natural end, cap or cancel): close every still-open run,
    /// in creation order, terminated at the parent its last member points at.
    pub fn finish(&mut self) -> Vec<(EmittedRow, RowOut)> {
        let mut out = Vec::new();
        for h in std::mem::take(&mut self.held) {
            let terminator = h.next; // == the last member's parents[0]
            self.close(h, terminator, &mut out);
        }
        out
    }

    /// Commits pushed so far, held ones included.
    pub fn walked(&self) -> usize {
        self.walked
    }

    pub fn lane_count(&self) -> usize {
        self.builder.lane_count()
    }

    fn close(&mut self, h: HeldRun, terminator: Oid, out: &mut Vec<(EmittedRow, RowOut)>) {
        if h.members.len() < MIN_FOLD || h.members.iter().any(|m| self.expanded.contains(&m.id)) {
            for m in h.members {
                let row = self.builder.push(&m);
                out.push((EmittedRow::Commit(m), row));
            }
        } else {
            let synthetic = RawCommit { id: h.members[0].id, parents: vec![terminator], ..h.members[0].clone() };
            let row = self.builder.push(&synthetic);
            out.push((EmittedRow::Fold(h.members), row));
        }
    }
}

/// Batch entry point — a thin loop over [`LayoutBuilder::push`] that
/// reassembles the exact same CSR-flattened [`Layout`] the original
/// single-pass implementation produced. Existing callers/tests use this
/// unchanged; new streaming code (`commands::stream_graph`) drives
/// `LayoutBuilder` directly instead.
pub fn layout(commits: &[RawCommit]) -> Layout {
    let n = commits.len();
    let mut builder = LayoutBuilder::new();
    let mut lane_out = vec![0i16; n];
    let mut color_out = vec![0u8; n];
    let mut merge_out = vec![0u8; n];
    let mut gaps: Vec<Vec<(i16, i16, u8)>> = vec![Vec::new(); n];

    for (r, c) in commits.iter().enumerate() {
        let out = builder.push(c);
        lane_out[r] = out.lane;
        color_out[r] = out.color;
        merge_out[r] = out.merge;
        if r > 0 {
            gaps[r - 1] = out.gap_segments;
        }
    }

    // flatten gaps -> CSR
    let total: usize = gaps.iter().map(|g| g.len()).sum();
    let mut gap_start = vec![0i32; n + 1];
    let mut gap_top = Vec::with_capacity(total);
    let mut gap_bot = Vec::with_capacity(total);
    let mut gap_color = Vec::with_capacity(total);
    let mut idx = 0i32;
    for r in 0..n {
        gap_start[r] = idx;
        for &(t, b, c) in &gaps[r] {
            gap_top.push(t);
            gap_bot.push(b);
            gap_color.push(c);
            idx += 1;
        }
    }
    gap_start[n] = idx;

    Layout {
        lane: lane_out,
        color: color_out,
        merge: merge_out,
        gap_start,
        gap_top,
        gap_bot,
        gap_color,
        lane_count: builder.lane_count(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::Oid;

    /// Deterministic fake oid, no real repo needed — `Oid::from_str` accepts
    /// any valid (possibly short, zero-extended) hex string.
    fn oid(hex: &str) -> Oid {
        Oid::from_str(hex).expect("valid hex")
    }

    fn commit(id: &str, parents: &[&str]) -> RawCommit {
        RawCommit {
            id: oid(id),
            parents: parents.iter().map(|p| oid(p)).collect(),
            subject: format!("commit {id}"),
            author: (String::new(), String::new(), 0),
            committer: (String::new(), String::new(), 0),
        }
    }

    /// Flatten a `Layout`'s CSR gap arrays back into one `Vec<(i16,i16,u8)>`
    /// per row — easier to compare/assert against than raw CSR offsets.
    fn gaps_per_row(l: &Layout) -> Vec<Vec<(i16, i16, u8)>> {
        let n = l.lane.len();
        (0..n)
            .map(|r| {
                let s = l.gap_start[r] as usize;
                let e = l.gap_start[r + 1] as usize;
                (s..e).map(|i| (l.gap_top[i], l.gap_bot[i], l.gap_color[i])).collect()
            })
            .collect()
    }

    /// `LayoutBuilder::push`, driven manually one commit at a time and
    /// reassembled BY HAND the same way `layout()` itself does internally,
    /// must reproduce `layout()`'s own output exactly — the property that
    /// matters for `commands::stream_graph`, which drives `push()` directly
    /// (across many separate batches) rather than through this loop.
    fn assert_manual_push_matches_layout(commits: &[RawCommit]) {
        let expected = layout(commits);

        let mut builder = LayoutBuilder::new();
        let mut lane = Vec::new();
        let mut color = Vec::new();
        let mut merge = Vec::new();
        // out.gap_segments returned while processing row r belongs to row
        // r-1's own trailing gap (empty/unused at r=0) — same indexing
        // `layout()` itself uses internally (`if r > 0 { gaps[r-1] = ... }`).
        let mut gaps: Vec<Vec<(i16, i16, u8)>> = Vec::new();
        for (r, c) in commits.iter().enumerate() {
            let out = builder.push(c);
            lane.push(out.lane);
            color.push(out.color);
            merge.push(out.merge);
            if r > 0 {
                gaps.push(out.gap_segments);
            }
        }
        // The very last commit's own trailing gap is never finalized (there's
        // nothing below the last row) — matches `layout()`'s own indexing.

        assert_eq!(lane, expected.lane);
        assert_eq!(color, expected.color);
        assert_eq!(merge, expected.merge);
        assert_eq!(gaps, gaps_per_row(&expected)[..gaps.len()]);
        assert_eq!(builder.lane_count(), expected.lane_count);
    }

    #[test]
    fn linear_history_single_lane() {
        let commits = vec![commit("3", &["2"]), commit("2", &["1"]), commit("1", &[])];
        let l = layout(&commits);
        assert_eq!(l.lane, vec![0, 0, 0]);
        assert_eq!(l.lane_count, 1);
        assert_manual_push_matches_layout(&commits);
    }

    #[test]
    fn branch_and_merge_widens_then_recycles_lanes() {
        // c4 (merge, parents c3+c2) -> c3 (main) -> c1 (root)
        //                           -> c2 (feature) -> c1 (root)
        let commits = vec![
            commit("4", &["3", "2"]),
            commit("3", &["1"]),
            commit("2", &["1"]),
            commit("1", &[]),
        ];
        let l = layout(&commits);
        assert_eq!(l.merge, vec![1, 0, 0, 0]);
        assert!(l.lane_count >= 2, "a real branch+merge must widen past 1 lane");
        assert_manual_push_matches_layout(&commits);
    }

    #[test]
    fn octopus_merge_opens_one_lane_per_extra_parent() {
        let commits = vec![
            commit("5", &["4", "3", "2"]), // 3-parent octopus merge
            commit("4", &["1"]),
            commit("3", &["1"]),
            commit("2", &["1"]),
            commit("1", &[]),
        ];
        let l = layout(&commits);
        assert_eq!(l.merge[0], 1);
        assert!(l.lane_count >= 3, "an octopus merge with 3 parents needs at least 3 lanes");
        assert_manual_push_matches_layout(&commits);
    }

    #[test]
    fn push_on_a_fresh_builder_returns_no_gap_segments() {
        let mut b = LayoutBuilder::new();
        let out = b.push(&commit("1", &[]));
        assert!(out.gap_segments.is_empty(), "the first push has no prior lane state to close out");
    }

    #[test]
    fn empty_history_produces_an_empty_layout() {
        let l = layout(&[]);
        assert!(l.lane.is_empty());
        assert_eq!(l.gap_start, vec![0]);
        assert_eq!(l.lane_count, 0);
    }
}

#[cfg(test)]
mod fold_tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    /// Test ids are short hex names with no `0` in them (Oid::from_str
    /// zero-extends, so "1" and "10" would collide); `label` undoes that.
    fn oid(hex: &str) -> Oid {
        Oid::from_str(hex).expect("valid hex")
    }

    fn label(o: Oid) -> String {
        o.to_string().trim_end_matches('0').to_string()
    }

    fn rc(id: &str, parents: &[&str], t: i64) -> RawCommit {
        RawCommit {
            id: oid(id),
            parents: parents.iter().map(|p| oid(p)).collect(),
            subject: format!("commit {id}"),
            author: (String::new(), String::new(), t),
            committer: (String::new(), String::new(), t),
        }
    }

    type Rows = Vec<(EmittedRow, RowOut)>;

    /// Feed `spec` — `(id, space-separated parents, pinned)` in walk order,
    /// child before parent — through a fresh FoldingLayout. Returns the rows
    /// `push` emitted, the rows `finish` emitted, and the layout itself.
    fn walk_split(spec: &[(&str, &str, bool)], expanded: &[&str]) -> (Rows, Rows, FoldingLayout) {
        let mut fl = FoldingLayout::new(true, expanded.iter().map(|e| oid(e)).collect());
        let mut pushed = Vec::new();
        for (i, (id, parents, pinned)) in spec.iter().enumerate() {
            let ps: Vec<&str> = parents.split_whitespace().collect();
            pushed.extend(fl.push(rc(id, &ps, (spec.len() - i) as i64 * 10), *pinned));
        }
        let finished = fl.finish();
        (pushed, finished, fl)
    }

    /// `walk_split`, all rows concatenated, lanes checked.
    fn walk(spec: &[(&str, &str, bool)], expanded: &[&str]) -> Rows {
        let (mut rows, finished, _) = walk_split(spec, expanded);
        rows.extend(finished);
        assert_lanes_connect(&rows);
        rows
    }

    fn shape(rows: &[(EmittedRow, RowOut)]) -> Vec<String> {
        rows.iter()
            .map(|(r, _)| match r {
                EmittedRow::Commit(c) => label(c.id),
                EmittedRow::Fold(ms) => {
                    format!("fold[{}]", ms.iter().map(|m| label(m.id)).collect::<Vec<_>>().join(","))
                }
            })
            .collect()
    }

    fn lanes(rows: &[(EmittedRow, RowOut)]) -> Vec<i16> {
        rows.iter().map(|(_, o)| o.lane).collect()
    }

    fn sig(o: &RowOut) -> (i16, u8, u8, Vec<(i16, i16, u8)>) {
        (o.lane, o.color, o.merge, o.gap_segments.clone())
    }

    /// The commit the builder actually saw for a row: a fold row is pushed as
    /// `members[0]` with the single parent the last member pointed at.
    fn as_pushed(r: &EmittedRow) -> (Oid, Vec<Oid>) {
        match r {
            EmittedRow::Commit(c) => (c.id, c.parents.clone()),
            EmittedRow::Fold(ms) => (ms[0].id, vec![ms.last().unwrap().parents[0]]),
        }
    }

    /// Lane invariants over an emitted row sequence, checked against the
    /// graph the rows describe (not against the builder's own state):
    /// - rows are topological: nothing points at a row already emitted;
    /// - the gap above row r has exactly one segment per open edge;
    /// - the segments landing on row r's lane are exactly the open edges
    ///   that target row r's commit;
    /// - the segments leaving row r-1's lane are exactly row r-1's parents.
    fn assert_lanes_connect(rows: &[(EmittedRow, RowOut)]) {
        let mut open: Vec<Oid> = Vec::new(); // targets of edges crossing the current gap
        let mut emitted: HashSet<Oid> = HashSet::new();
        for (r, (row, out)) in rows.iter().enumerate() {
            let (id, parents) = as_pushed(row);
            let segs = &out.gap_segments;
            assert_eq!(segs.len(), open.len(), "row {r} ({}): one segment per open edge", label(id));
            let into = open.iter().filter(|t| **t == id).count();
            assert_eq!(
                segs.iter().filter(|s| s.1 == out.lane).count(),
                into,
                "row {r} ({}): segments landing on its lane = edges targeting it",
                label(id)
            );
            if r > 0 {
                let (_, prev_parents) = as_pushed(&rows[r - 1].0);
                let prev_lane = rows[r - 1].1.lane;
                assert_eq!(
                    segs.iter().filter(|s| s.0 == prev_lane).count(),
                    prev_parents.len(),
                    "row {r}: segments leaving row {}'s lane = its parents",
                    r - 1
                );
            }
            assert!(emitted.insert(id), "row {r}: {} emitted twice", label(id));
            for p in &parents {
                assert!(!emitted.contains(p), "row {r}: edge to already-emitted {}", label(*p));
            }
            open.retain(|t| *t != id);
            open.extend(parents);
        }
    }

    // ---- random DAGs ------------------------------------------------------

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
        fn below(&mut self, n: u64) -> u64 {
            self.next() % n
        }
    }

    /// `n` commits, index 0 newest; every parent has a higher index, so
    /// index order is a valid child-before-parent walk. Biased toward short
    /// first-parent hops so long linear runs actually occur.
    fn random_dag(seed: u64, n: usize) -> Vec<(Oid, Vec<Oid>, bool)> {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let id = |i: usize| Oid::from_str(&format!("{:040x}", i + 1)).unwrap();
        (0..n)
            .map(|i| {
                let mut parents = Vec::new();
                if i + 1 < n && rng.below(20) != 0 {
                    let first = if rng.below(10) < 7 { i + 1 } else { i + 1 + rng.below(((n - i - 1) as u64).min(5)) as usize };
                    parents.push(id(first));
                    if rng.below(7) == 0 {
                        let extra = i + 1 + rng.below((n - i - 1) as u64) as usize;
                        if id(extra) != parents[0] {
                            parents.push(id(extra));
                        }
                    }
                }
                (id(i), parents, rng.below(7) == 0)
            })
            .collect()
    }

    fn raw(id: Oid, parents: &[Oid], t: usize) -> RawCommit {
        RawCommit {
            id,
            parents: parents.to_vec(),
            subject: String::new(),
            author: (String::new(), String::new(), t as i64),
            committer: (String::new(), String::new(), t as i64),
        }
    }

    /// Independent oracle: the maximal runs of foldable commits within the
    /// first `k` commits of `dag` (foldable = unpinned, one parent, exactly
    /// one child among the walked commits). Runs in walk order.
    fn oracle_runs(dag: &[(Oid, Vec<Oid>, bool)], k: usize) -> Vec<Vec<Oid>> {
        let walked = &dag[..k];
        let mut children: HashMap<Oid, Vec<Oid>> = HashMap::new();
        for (id, parents, _) in walked {
            for p in parents {
                children.entry(*p).or_default().push(*id);
            }
        }
        let child_count = |o: &Oid| children.get(o).map_or(0, |v| v.len());
        let foldable: HashSet<Oid> = walked
            .iter()
            .filter(|(id, ps, pinned)| !pinned && ps.len() == 1 && child_count(id) == 1)
            .map(|(id, _, _)| *id)
            .collect();
        let mut run_of: HashMap<Oid, usize> = HashMap::new();
        let mut runs: Vec<Vec<Oid>> = Vec::new();
        for (id, _, _) in walked {
            if !foldable.contains(id) {
                continue;
            }
            let child = children[id][0];
            let r = match run_of.get(&child) {
                Some(&r) => r,
                None => {
                    runs.push(Vec::new());
                    runs.len() - 1
                }
            };
            runs[r].push(*id);
            run_of.insert(*id, r);
        }
        runs
    }

    // ---- tests --------------------------------------------------------------

    #[test]
    fn fold_off_is_identical_to_layout_builder() {
        for seed in 1..=25 {
            let dag = random_dag(seed, 60);
            let mut builder = LayoutBuilder::new();
            let mut fl = FoldingLayout::new(false, dag.iter().map(|d| d.0).collect());
            for (i, (id, parents, pinned)) in dag.iter().enumerate() {
                let expected = builder.push(&raw(*id, parents, i));
                let got = fl.push(raw(*id, parents, i), *pinned);
                assert_eq!(got.len(), 1, "seed {seed} row {i}: fold off emits exactly one row per push");
                match &got[0].0 {
                    EmittedRow::Commit(c) => assert_eq!(c.id, *id),
                    EmittedRow::Fold(_) => panic!("seed {seed} row {i}: fold off must never fold"),
                }
                assert_eq!(sig(&got[0].1), sig(&expected), "seed {seed} row {i}");
            }
            assert!(fl.finish().is_empty());
            assert_eq!(fl.lane_count(), builder.lane_count());
            assert_eq!(fl.walked(), dag.len());
        }
    }

    #[test]
    fn random_walks_fold_exactly_the_maximal_runs_and_lanes_connect() {
        let mut folds_seen = 0;
        for seed in 1..=60 {
            let n = 80;
            let dag = random_dag(seed, n);
            let mut rng = Rng(seed * 7919 + 1);
            // Some walks stop early (cap/cancel) — finish() must close the rest.
            let k = if seed % 3 == 0 { 1 + rng.below(n as u64) as usize } else { n };
            let expanded: HashSet<Oid> =
                dag.iter().filter(|_| rng.below(25) == 0).map(|d| d.0).collect();

            let mut fl = FoldingLayout::new(true, expanded.clone());
            let mut rows = Vec::new();
            for (i, (id, parents, pinned)) in dag[..k].iter().enumerate() {
                rows.extend(fl.push(raw(*id, parents, i), *pinned));
            }
            rows.extend(fl.finish());
            assert_eq!(fl.walked(), k);
            assert_lanes_connect(&rows);

            let runs = oracle_runs(&dag, k);
            let folded_runs: Vec<&Vec<Oid>> = runs
                .iter()
                .filter(|r| r.len() >= MIN_FOLD && !r.iter().any(|m| expanded.contains(m)))
                .collect();
            let mut want_folds: Vec<Vec<Oid>> = folded_runs.iter().map(|r| (*r).clone()).collect();
            let mut got_folds: Vec<Vec<Oid>> = Vec::new();
            let mut got_commits: Vec<Oid> = Vec::new();
            for (r, _) in &rows {
                match r {
                    EmittedRow::Commit(c) => got_commits.push(c.id),
                    EmittedRow::Fold(ms) => got_folds.push(ms.iter().map(|m| m.id).collect()),
                }
            }
            want_folds.sort();
            got_folds.sort();
            assert_eq!(got_folds, want_folds, "seed {seed}: folds are exactly the maximal runs >= MIN_FOLD");
            folds_seen += got_folds.len();

            let in_folds: HashSet<Oid> = got_folds.iter().flatten().copied().collect();
            let mut want_commits: Vec<Oid> =
                dag[..k].iter().map(|d| d.0).filter(|o| !in_folds.contains(o)).collect();
            want_commits.sort();
            got_commits.sort();
            assert_eq!(got_commits, want_commits, "seed {seed}: every other commit is its own row, once");
        }
        assert!(folds_seen > 20, "the generator must actually produce folds (saw {folds_seen})");
    }

    #[test]
    fn linear_chain_of_five_between_tip_and_root_folds_into_one_row() {
        let rows = walk(
            &[("e", "a1", true), ("a1", "a2", false), ("a2", "a3", false), ("a3", "d", false), ("d", "", false)],
            &[],
        );
        assert_eq!(shape(&rows), ["e", "fold[a1,a2,a3]", "d"]);
        assert_eq!(lanes(&rows), [0, 0, 0]);
    }

    #[test]
    fn run_of_two_is_emitted_as_plain_rows_above_terminator() {
        // e -> a1 -> a2 -> c, and f -> c: the run [a1,a2] is held past f and
        // only comes out (unfolded: too short) just above its terminator c.
        let rows = walk(
            &[("e", "a1", true), ("a1", "a2", false), ("f", "c", true), ("a2", "c", false), ("c", "", false)],
            &[],
        );
        assert_eq!(shape(&rows), ["e", "f", "a1", "a2", "c"]);
        assert_eq!(lanes(&rows), [0, 1, 0, 0, 0]);
    }

    #[test]
    fn interleaved_branch_still_folds_and_lanes_connect() {
        // Two unrelated histories (e.g. main + an orphan gh-pages) whose
        // commits alternate in the walk.
        let rows = walk(
            &[
                ("e", "a1", true),
                ("f", "b1", true),
                ("a1", "a2", false),
                ("b1", "b2", false),
                ("a2", "a3", false),
                ("b2", "b3", false),
                ("a3", "c", false),
                ("b3", "d", false),
                ("c", "", false),
                ("d", "", false),
            ],
            &[],
        );
        assert_eq!(shape(&rows), ["e", "f", "fold[a1,a2,a3]", "c", "fold[b1,b2,b3]", "d"]);
        assert_eq!(lanes(&rows), [0, 1, 0, 0, 1, 1]);
    }

    #[test]
    fn fork_point_breaks_run() {
        // c has two children (a3 and f): a branch forked from what would
        // otherwise be a mid-run commit. f's lane arrives while [a1,a2] are
        // already held, so c must close that run rather than join it.
        let rows = walk(
            &[
                ("e", "a1", true),
                ("a1", "a2", false),
                ("a2", "a3", false),
                ("f", "c", true),
                ("a3", "c", false),
                ("c", "b1", false),
                ("b1", "b2", false),
                ("b2", "b3", false),
                ("b3", "d", false),
                ("d", "", false),
            ],
            &[],
        );
        assert_eq!(shape(&rows), ["e", "f", "fold[a1,a2,a3]", "c", "fold[b1,b2,b3]", "d"]);
        assert_eq!(lanes(&rows), [0, 1, 0, 0, 0, 0]);
    }

    #[test]
    fn fork_child_arriving_while_run_is_held_is_counted() {
        // Like fork_point_breaks_run, but the fork point is the run's NEXT
        // commit at the moment its other child arrives: a2 is held, f -> a3
        // lands, then a3 has the held run + f's lane = 2 children.
        let rows = walk(
            &[
                ("e", "a1", true),
                ("a1", "a2", false),
                ("a2", "a3", false),
                ("f", "a3", true),
                ("a3", "a4", false),
                ("a4", "a5", false),
                ("a5", "a6", false),
                ("a6", "d", false),
                ("d", "", false),
            ],
            &[],
        );
        assert_eq!(shape(&rows), ["e", "f", "a1", "a2", "a3", "fold[a4,a5,a6]", "d"]);
    }

    #[test]
    fn merge_breaks_run() {
        let rows = walk(
            &[
                ("e", "a1", true),
                ("a1", "a2", false),
                ("a2", "a3", false),
                ("a3", "c", false),
                ("c", "b1 f1", false), // merge: never foldable, both parents start runs
                ("b1", "b2", false),
                ("f1", "f2", false),
                ("b2", "b3", false),
                ("f2", "f3", false),
                ("b3", "d", false),
                ("f3", "d", false),
                ("d", "", false),
            ],
            &[],
        );
        assert_eq!(shape(&rows), ["e", "fold[a1,a2,a3]", "c", "fold[b1,b2,b3]", "fold[f1,f2,f3]", "d"]);
        assert_eq!(lanes(&rows), [0, 0, 0, 0, 1, 0]);
        assert_eq!(rows[2].1.merge, 1);
    }

    #[test]
    fn pinned_breaks_run() {
        let rows = walk(
            &[
                ("e", "a1", true),
                ("a1", "a2", false),
                ("a2", "a3", false),
                ("a3", "c", false),
                ("c", "b1", true), // a ref chip / HEAD: stays visible mid-chain
                ("b1", "b2", false),
                ("b2", "d", false),
                ("d", "", false),
            ],
            &[],
        );
        assert_eq!(shape(&rows), ["e", "fold[a1,a2,a3]", "c", "b1", "b2", "d"]);
    }

    #[test]
    fn two_runs_ending_at_same_commit_both_close() {
        // Both runs terminate at c; they close in creation order (a first),
        // the long one as a fold, the short one as plain rows — all above c.
        let rows = walk(
            &[
                ("e", "a1", true),
                ("a1", "a2", false),
                ("f", "b1", true),
                ("b1", "b2", false),
                ("a2", "a3", false),
                ("b2", "c", false),
                ("a3", "c", false),
                ("c", "", false),
            ],
            &[],
        );
        assert_eq!(shape(&rows), ["e", "f", "fold[a1,a2,a3]", "b1", "b2", "c"]);
        assert_eq!(lanes(&rows), [0, 1, 0, 1, 1, 0]);
    }

    #[test]
    fn expanded_member_unfolds_whole_run() {
        let spec: &[(&str, &str, bool)] = &[
            ("e", "a1", true),
            ("a1", "a2", false),
            ("a2", "a3", false),
            ("f", "c", true),
            ("a3", "a4", false),
            ("a4", "a5", false),
            ("a5", "c", false),
            ("c", "", false),
        ];
        assert_eq!(shape(&walk(spec, &[])), ["e", "f", "fold[a1,a2,a3,a4,a5]", "c"]);
        assert_eq!(shape(&walk(spec, &["b1"])), ["e", "f", "fold[a1,a2,a3,a4,a5]", "c"], "unrelated oid");
        // members[2] expanded: the whole run comes out as plain rows, still
        // held until (and emitted just above) its terminator c.
        assert_eq!(shape(&walk(spec, &["a3"])), ["e", "f", "a1", "a2", "a3", "a4", "a5", "c"]);
    }

    #[test]
    fn expanded_survives_tip_moving_into_run() {
        let old = walk(
            &[("e", "a1", true), ("a1", "a2", false), ("a2", "a3", false), ("a3", "d", false), ("d", "", false)],
            &[],
        );
        let expanded: Vec<String> = match &old[1].0 {
            EmittedRow::Fold(ms) => ms.iter().map(|m| m.id.to_string()).collect(),
            EmittedRow::Commit(_) => panic!("expected a fold row"),
        };
        let expanded: Vec<&str> = expanded.iter().map(String::as_str).collect();
        // A new commit f lands on the branch: the chip moves to f and the old
        // tip e becomes the run's new first member.
        let new: &[(&str, &str, bool)] = &[
            ("f", "e", true),
            ("e", "a1", false),
            ("a1", "a2", false),
            ("a2", "a3", false),
            ("a3", "d", false),
            ("d", "", false),
        ];
        assert_eq!(shape(&walk(new, &[])), ["f", "fold[e,a1,a2,a3]", "d"]);
        assert_eq!(shape(&walk(new, &expanded)), ["f", "e", "a1", "a2", "a3", "d"]);
    }

    #[test]
    fn finish_closes_open_runs() {
        // The walk stops (cap/cancel) before a5 and b3 arrive.
        let (pushed, finished, mut fl) = walk_split(
            &[
                ("e", "a1", true),
                ("f", "b1", true),
                ("a1", "a2", false),
                ("b1", "b2", false),
                ("a2", "a3", false),
                ("b2", "b3", false),
                ("a3", "a4", false),
                ("a4", "a5", false),
            ],
            &[],
        );
        assert_eq!(shape(&pushed), ["e", "f"]);
        // creation order: run a (started at a1) before run b (started at b1)
        assert_eq!(shape(&finished), ["fold[a1,a2,a3,a4]", "b1", "b2"]);
        match &finished[0].0 {
            EmittedRow::Fold(ms) => assert_eq!(ms.last().unwrap().parents, vec![oid("a5")]),
            EmittedRow::Commit(_) => unreachable!(),
        }
        let mut rows = pushed;
        rows.extend(finished);
        assert_lanes_connect(&rows);
        assert_eq!(lanes(&rows), [0, 1, 0, 1, 1]);
        assert!(fl.finish().is_empty(), "a second finish has nothing left to close");
    }

    #[test]
    fn long_run_is_capped_at_max_run_and_emitted_while_walking() {
        // tip (pinned) -> 2*MAX_RUN+5 unpinned commits -> root (pinned).
        let n = 2 * MAX_RUN + 5;
        let id = |i: usize| Oid::from_str(&format!("{:040x}", i + 1)).unwrap();
        let mut fl = FoldingLayout::new(true, HashSet::new());
        let mut rows = Vec::new();
        let mut first_out_at = None;
        for i in 0..n + 2 {
            let parents = if i + 1 < n + 2 { vec![id(i + 1)] } else { vec![] };
            let pinned = i == 0 || i == n + 1;
            let out = fl.push(raw(id(i), &parents, n + 2 - i), pinned);
            if i > 0 && !out.is_empty() && first_out_at.is_none() {
                first_out_at = Some(i);
            }
            rows.extend(out);
        }
        rows.extend(fl.finish());
        assert_lanes_connect(&rows);

        let folds: Vec<usize> = rows
            .iter()
            .filter_map(|(r, _)| match r {
                EmittedRow::Fold(ms) => Some(ms.len()),
                EmittedRow::Commit(_) => None,
            })
            .collect();
        assert_eq!(folds, [MAX_RUN, MAX_RUN, 5], "the run is cut into MAX_RUN-sized fold rows");
        assert_eq!(rows.len(), 2 + folds.len(), "tip, the fold rows, root");
        assert_eq!(
            first_out_at,
            Some(MAX_RUN),
            "the first fold row comes out as soon as the run reaches MAX_RUN, not at the end of the walk"
        );
        assert!(lanes(&rows).iter().all(|l| *l == 0));
    }

    #[test]
    fn walked_counts_held_members() {
        let mut fl = FoldingLayout::new(true, HashSet::new());
        let mut n_rows = fl.push(rc("e", &["a1"], 40), true).len();
        for (id, p, t) in [("a1", "a2", 30), ("a2", "a3", 20), ("a3", "a4", 10)] {
            n_rows += fl.push(rc(id, &[p], t), false).len();
        }
        assert_eq!(n_rows, 1, "only the tip is out; a1..a3 are held");
        assert_eq!(fl.walked(), 4);
        assert_eq!(fl.lane_count(), 1);
        assert_eq!(fl.finish().len(), 1);
        assert_eq!(fl.walked(), 4, "finish emits rows but walks nothing");
    }
}
