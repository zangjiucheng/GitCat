//! Remote sync (fetch / pull / push) against a local bare repo standing in
//! for a real remote — a filesystem path is a valid git remote URL, so this
//! needs no network access, same technique real git itself uses for
//! `file://` remotes.

mod common;

use common::TempRepo;
use gitcat_lib::git_remote::{
    current_upstream, fetch_core, force_push_core, pull_core, pull_from_core, push_branch_core, push_core, reset_branch_to_upstream_core, OpCtx,
};
use gitcat_lib::procutil::{CancelToken, StallHook};
use std::time::{Duration, Instant};

/// A bare "origin" + a local clone of it (remote already configured, one
/// commit already pushed) — the shared starting point for every test here.
fn origin_and_clone(tag: &str) -> (TempRepo, TempRepo) {
    let origin = TempRepo::init_bare(&format!("{tag}-origin"));
    let local = TempRepo::init(&format!("{tag}-local"));
    local.commit("f.txt", "0\n", "c0");
    local.must(&["remote", "add", "origin", &origin.path()]);
    local.must(&["push", "-q", "-u", "origin", "main"]);
    (origin, local)
}

/// A second clone of `origin`, used to simulate "someone else pushed" —
/// commits made here and pushed become visible to `fetch`/`pull` on `local`.
fn second_clone(origin: &TempRepo, tag: &str) -> TempRepo {
    let other = TempRepo::init(&format!("{tag}-other"));
    other.must(&["remote", "add", "origin", &origin.path()]);
    other.must(&["fetch", "-q", "origin", "main"]);
    other.must(&["checkout", "-q", "-B", "main", "origin/main"]);
    other
}

#[test]
fn fetch_updates_remote_tracking_refs_without_touching_local_head() {
    let (origin, local) = origin_and_clone("fetch_basic");
    let other = second_clone(&origin, "fetch_basic");
    let new_tip = other.commit("g.txt", "1\n", "c1");
    other.must(&["push", "-q", "origin", "main"]);

    let head_before = local.rev("HEAD");
    assert_ne!(local.rev("refs/remotes/origin/main"), Some(new_tip.clone()));

    let res = fetch_core(&local.path(), None, false, OpCtx::default());
    assert!(res.ok, "fetch failed: {}", res.message);
    assert_eq!(local.rev("refs/remotes/origin/main"), Some(new_tip));
    assert_eq!(local.rev("HEAD"), head_before, "fetch must never move local HEAD");
    assert!(res.backup_ref.is_none(), "fetch never snapshots — nothing local changed");
}

#[test]
fn fetch_named_remote_validates_the_name() {
    let (_origin, local) = origin_and_clone("fetch_validate");
    let res = fetch_core(&local.path(), Some("--upload-pack=evil"), false, OpCtx::default());
    assert!(!res.ok);
    assert!(res.message.contains("flag"), "expected a flag-injection refusal, got: {}", res.message);
}

#[test]
fn pull_fast_forwards_and_snapshots_first() {
    let (origin, local) = origin_and_clone("pull_ff");
    let other = second_clone(&origin, "pull_ff");
    let new_tip = other.commit("g.txt", "1\n", "c1");
    other.must(&["push", "-q", "origin", "main"]);

    let res = pull_core(&local.path(), false, OpCtx::default());
    assert!(res.ok, "pull failed: {}", res.message);
    assert_eq!(local.rev("HEAD"), Some(new_tip));
    assert!(res.backup_ref.is_some(), "pull moves local HEAD, so it must snapshot first");
}

#[test]
fn pull_refuses_to_merge_on_divergence_ff_only() {
    let (origin, local) = origin_and_clone("pull_diverge");
    let other = second_clone(&origin, "pull_diverge");
    other.commit("g.txt", "1\n", "their commit");
    other.must(&["push", "-q", "origin", "main"]);

    // Local now has an UNPUSHED commit of its own -> the two histories diverge.
    let local_tip = local.commit("h.txt", "local\n", "my commit");

    let res = pull_core(&local.path(), false, OpCtx::default());
    assert!(!res.ok, "a diverged ff-only pull must be refused, not silently merged");
    assert_eq!(local.rev("HEAD"), Some(local_tip), "a refused pull must leave HEAD untouched");
    assert!(local.is_clean(), "a refused ff-only pull must never leave a conflict/merge in progress");
}

#[test]
fn push_publishes_a_branch_with_no_upstream_to_origin() {
    let origin = TempRepo::init_bare("push_new_branch-origin");
    let local = TempRepo::init("push_new_branch-local");
    local.commit("f.txt", "0\n", "c0");
    local.must(&["remote", "add", "origin", &origin.path()]);

    assert!(local.rev("refs/remotes/origin/main").is_none(), "nothing pushed yet");
    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(res.ok, "push failed: {}", res.message);
    assert_eq!(origin.rev("main"), local.rev("HEAD"), "origin's bare main should now match local HEAD");

    let (has_upstream, _, _) = local.git(&["rev-parse", "--abbrev-ref", "main@{upstream}"]);
    assert!(has_upstream, "push with no existing upstream should set one via --set-upstream");
}

#[test]
fn push_with_existing_upstream_does_not_need_set_upstream_again() {
    let (origin, local) = origin_and_clone("push_existing");
    let new_tip = local.commit("g.txt", "1\n", "c1");

    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(res.ok, "push failed: {}", res.message);
    assert_eq!(origin.rev("main"), Some(new_tip));
}

#[test]
fn push_rejects_a_non_fast_forward_without_forcing() {
    let (origin, local) = origin_and_clone("push_reject");
    let other = second_clone(&origin, "push_reject");
    let their_tip = other.commit("g.txt", "1\n", "their commit");
    other.must(&["push", "-q", "origin", "main"]);

    // local is now BEHIND origin — its push should be rejected, not forced.
    local.commit("h.txt", "1\n", "diverged commit");
    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(!res.ok, "a non-fast-forward push must be rejected");
    assert_eq!(origin.rev("main"), Some(their_tip), "a rejected push must never overwrite origin");
}

#[test]
fn current_upstream_reports_the_configured_shorthand() {
    // origin_and_clone already leaves `local`'s main tracking origin/main
    // (via `push -u`), so this is the "has an upstream" case for free.
    let (_origin, local) = origin_and_clone("current_upstream_configured");
    let up = tauri::async_runtime::block_on(current_upstream(local.path())).expect("current_upstream should not error");
    assert_eq!(up.as_deref(), Some("origin/main"), "expected the shorthand tracking-ref name");
}

#[test]
fn current_upstream_is_none_when_branch_has_no_upstream() {
    let origin = TempRepo::init_bare("current_upstream_none-origin");
    let local = TempRepo::init("current_upstream_none-local");
    local.commit("f.txt", "0\n", "c0");
    local.must(&["remote", "add", "origin", &origin.path()]);
    // Deliberately never pushed / never `--set-upstream`'d.

    let up = tauri::async_runtime::block_on(current_upstream(local.path())).expect("current_upstream should not error");
    assert_eq!(up, None, "a branch with no configured upstream must report None, not an error");
}

/// Rewrite `repo`'s last commit in place (`git commit --amend`) — stands in
/// for "the user rebased/amended a branch that's already been pushed", the
/// exact scenario `force_push` exists for (see git_remote.rs's module doc).
fn amend_last_commit(repo: &TempRepo, new_content: &str, msg: &str) -> String {
    std::fs::write(repo.dir.join("g.txt"), new_content).expect("write file");
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "--amend", "-m", msg]);
    repo.must(&["rev-parse", "HEAD"])
}

#[test]
fn force_push_lease_succeeds_after_a_local_rebase_amend() {
    let (origin, local) = origin_and_clone("fp_lease_ok");
    let pushed_tip = local.commit("g.txt", "1\n", "c1");
    local.must(&["push", "-q"]);
    assert_eq!(origin.rev("main"), Some(pushed_tip.clone()));

    // Rewrite history locally exactly like a rebase/amend would — origin
    // hasn't moved, so local's remote-tracking ref is still accurate.
    let rewritten_tip = amend_last_commit(&local, "1 reworded\n", "c1 (amended)");
    assert_ne!(rewritten_tip, pushed_tip, "amend must actually rewrite the commit");

    let res = force_push_core(local.path(), true, OpCtx::default());
    assert!(res.ok, "force_push(lease=true) should succeed: {}", res.message);
    assert_eq!(origin.rev("main"), Some(rewritten_tip), "origin should now hold the rewritten history");
    assert!(res.backup_ref.is_none(), "force_push never snapshots — nothing local changes");
}

#[test]
fn force_push_lease_is_rejected_when_remote_moved_since_last_fetch() {
    let (origin, local) = origin_and_clone("fp_lease_reject");
    let pushed_tip = local.commit("g.txt", "1\n", "c1");
    local.must(&["push", "-q"]);

    // A collaborator pushes to origin WITHOUT local ever fetching it — local's
    // remote-tracking ref (refs/remotes/origin/main) is now stale.
    let other = second_clone(&origin, "fp_lease_reject");
    let theirs_tip = other.commit("h.txt", "their change\n", "their commit");
    other.must(&["push", "-q", "origin", "main"]);
    assert_eq!(origin.rev("main"), Some(theirs_tip.clone()));

    // Local, unaware of the collaborator's push, rewrites its own history.
    let rewritten_tip = amend_last_commit(&local, "1 reworded\n", "c1 (amended)");
    assert_ne!(rewritten_tip, pushed_tip);

    let res = force_push_core(local.path(), true, OpCtx::default());
    assert!(!res.ok, "force_push(lease=true) must be rejected, not silently forced, when the remote moved");
    assert_eq!(origin.rev("main"), Some(theirs_tip), "a rejected --force-with-lease must never touch origin");
}

#[test]
fn force_push_without_lease_overrides_remote_changes_unconditionally() {
    let (origin, local) = origin_and_clone("fp_override");
    let pushed_tip = local.commit("g.txt", "1\n", "c1");
    local.must(&["push", "-q"]);

    // Same "collaborator pushed without local fetching" setup as the lease
    // rejection test above — this time we force WITHOUT a lease.
    let other = second_clone(&origin, "fp_override");
    let theirs_tip = other.commit("h.txt", "their change\n", "their commit");
    other.must(&["push", "-q", "origin", "main"]);

    let rewritten_tip = amend_last_commit(&local, "1 reworded\n", "c1 (amended)");
    assert_ne!(rewritten_tip, pushed_tip);

    let res = force_push_core(local.path(), false, OpCtx::default());
    assert!(res.ok, "force_push(lease=false) should succeed even when the remote moved: {}", res.message);
    assert_eq!(
        origin.rev("main"),
        Some(rewritten_tip),
        "a raw --force must overwrite origin, discarding the collaborator's commit"
    );
    assert!(!origin.obj_exists(&theirs_tip) || origin.rev("main") != Some(theirs_tip), "the collaborator's commit must no longer be origin's tip");
}

/// Regression test for a real bug an adversarial review caught: `force_push`
/// used to invoke git with ZERO explicit remote/refspec positionals (to dodge
/// a separate, real pitfall — see the fix's own comment on git_remote.rs), but
/// that meant the user's own `push.default` config decided what got pushed.
/// `push.default=matching` sweeps in EVERY branch that has a same-named
/// remote counterpart, not just the current one — silently touching (or
/// misreporting the result of) a branch the confirm dialog never showed. The
/// fix passes an explicit `<remote> <branch>`, confining the push to exactly
/// the current branch regardless of this config.
#[test]
fn force_push_is_confined_to_the_current_branch_even_under_push_default_matching() {
    let (origin, local) = origin_and_clone("fp_matching_guard");

    // A second branch, also tracked/pushed, so `push.default=matching` has
    // more than one same-named branch pair to consider.
    local.must(&["checkout", "-q", "-b", "feature"]);
    local.commit("feat.txt", "0\n", "feature c0");
    local.must(&["push", "-q", "-u", "origin", "feature"]);

    // A collaborator advances `feature` on origin WITHOUT local ever
    // fetching it — local's own remote-tracking ref for `feature` is now
    // stale relative to origin.
    let other = second_clone(&origin, "fp_matching_guard");
    other.must(&["fetch", "-q", "origin", "feature"]);
    other.must(&["checkout", "-q", "-B", "feature", "origin/feature"]);
    let their_feature_tip = other.commit("feat.txt", "their change\n", "their feature commit");
    other.must(&["push", "-q", "origin", "feature"]);
    assert_eq!(origin.rev("feature"), Some(their_feature_tip.clone()));

    // Back on `main` — the actual branch being force-pushed. Rewrite it
    // locally exactly like an amend/rebase would; origin's `main` hasn't
    // moved, so a lease-based force-push of `main` alone should succeed.
    local.must(&["checkout", "-q", "main"]);
    let pushed_tip = local.rev("HEAD").unwrap();
    let rewritten_tip = amend_last_commit(&local, "0 reworded\n", "c0 (amended)");
    assert_ne!(rewritten_tip, pushed_tip);

    // The convenience setting that broadens a bare `git push`'s scope: with
    // this set (and no explicit remote/branch), a force-push would sweep in
    // `feature` too, either clobbering it (raw force) or failing the whole
    // call because `feature` alone was rejected (lease) even though `main`
    // itself would have succeeded.
    local.must(&["config", "push.default", "matching"]);

    let res = force_push_core(local.path(), true, OpCtx::default());
    assert!(res.ok, "force_push(lease=true) on main alone should succeed: {}", res.message);
    assert_eq!(origin.rev("main"), Some(rewritten_tip), "origin's main should hold the rewritten history");
    assert_eq!(
        origin.rev("feature"),
        Some(their_feature_tip),
        "force_push must be confined to `main` — it must never touch `feature`, whose remote history it never even fetched"
    );
}

#[test]
fn force_push_refuses_a_branch_with_no_upstream_before_attempting_anything() {
    let origin = TempRepo::init_bare("fp_no_upstream-origin");
    let local = TempRepo::init("fp_no_upstream-local");
    local.commit("f.txt", "0\n", "c0");
    local.must(&["remote", "add", "origin", &origin.path()]);
    // Deliberately never pushed / never `--set-upstream`'d.

    let res = force_push_core(local.path(), true, OpCtx::default());
    assert!(!res.ok, "force_push must refuse a branch with no upstream");
    assert!(
        res.message.contains("upstream"),
        "expected a clear no-upstream refusal message, got: {}",
        res.message
    );
    assert!(origin.rev("main").is_none(), "nothing should have been attempted against origin");

    // Same refusal for the raw-force variant too — the no-upstream guard
    // applies regardless of `lease`.
    let res2 = force_push_core(local.path(), false, OpCtx::default());
    assert!(!res2.ok, "force_push(lease=false) must also refuse a branch with no upstream");
}

#[test]
fn reset_current_branch_discards_local_commits_and_working_tree_changes() {
    let (origin, local) = origin_and_clone("reset_current");
    let upstream_tip = local.rev("HEAD").unwrap();

    // Local diverges from origin: one committed change plus one uncommitted
    // (dirty working-tree) change — `reset --hard` must discard both.
    local.commit("f.txt", "local-only commit\n", "local commit");
    std::fs::write(local.dir.join("f.txt"), "dirty uncommitted\n").expect("write dirty change");
    assert!(!local.is_clean(), "sanity: working tree should be dirty before reset");

    let res = reset_branch_to_upstream_core(local.path(), "main".to_string(), OpCtx::default());
    assert!(res.ok, "reset_branch_to_upstream failed: {}", res.message);
    assert_eq!(local.rev("HEAD"), Some(upstream_tip.clone()), "HEAD should land exactly on origin/main's tip");
    assert!(local.is_clean(), "reset --hard must discard the dirty working-tree change too");
    assert_eq!(local.read("f.txt"), "0\n", "working tree content should match the reset-to commit, not the discarded ones");
    assert!(res.backup_ref.is_some(), "resetting the current branch discards history, so it must snapshot first");

    // The origin's remote-tracking ref itself must be untouched by all this.
    assert_eq!(origin.rev("main"), Some(upstream_tip));
}

#[test]
fn reset_non_current_branch_only_moves_the_ref_without_touching_working_tree() {
    let (origin, local) = origin_and_clone("reset_non_current");

    // A second local branch, tracking origin/main, that diverges from it —
    // but we stay checked out on `main`, so `feature` is never the working
    // copy's current branch.
    local.must(&["branch", "feature", "--track", "origin/main"]);
    let feature_local_tip = {
        // Commit onto `feature` without checking it out, so the working
        // tree (still on `main`) is never touched by this setup.
        local.must(&["checkout", "-q", "feature"]);
        let tip = local.commit("feat.txt", "feature-only\n", "feature commit");
        local.must(&["checkout", "-q", "main"]);
        tip
    };
    let upstream_tip = origin.rev("main").unwrap();
    assert_ne!(feature_local_tip, upstream_tip, "sanity: feature must actually diverge from its upstream");

    let before_current_head = local.rev("HEAD");
    let res = reset_branch_to_upstream_core(local.path(), "feature".to_string(), OpCtx::default());
    assert!(res.ok, "reset_branch_to_upstream failed: {}", res.message);
    assert_eq!(local.rev("refs/heads/feature"), Some(upstream_tip), "feature's ref should now match its upstream");
    assert_eq!(local.current_branch(), "main", "resetting a non-current branch must never move HEAD off the checked-out branch");
    assert_eq!(local.rev("HEAD"), before_current_head, "the currently checked-out branch's tip must be untouched");
    assert!(local.is_clean(), "resetting a non-current branch must never touch the working tree");
    assert!(res.backup_ref.is_some(), "still snapshots first, even for a non-current branch");
}

#[test]
fn reset_refuses_a_branch_with_no_configured_upstream() {
    let (_origin, local) = origin_and_clone("reset_no_upstream");
    local.must(&["checkout", "-q", "-b", "orphan"]);
    local.commit("o.txt", "0\n", "orphan commit");
    // Deliberately never tracked/pushed.

    let tip_before = local.rev("HEAD");
    let res = reset_branch_to_upstream_core(local.path(), "orphan".to_string(), OpCtx::default());
    assert!(!res.ok, "reset must refuse a branch with no configured upstream");
    assert!(res.message.contains("upstream"), "expected a clear no-upstream refusal, got: {}", res.message);
    assert_eq!(local.rev("HEAD"), tip_before, "a refused reset must never move HEAD");
    assert!(res.backup_ref.is_none(), "a refused reset (no mutation attempted) must not snapshot");
}

#[test]
fn reset_refuses_a_nonexistent_branch() {
    let (_origin, local) = origin_and_clone("reset_nonexistent");

    let res = reset_branch_to_upstream_core(local.path(), "does-not-exist".to_string(), OpCtx::default());
    assert!(!res.ok, "reset must refuse a branch that doesn't exist locally");
    assert!(res.backup_ref.is_none(), "a refused reset must not snapshot");
}

#[test]
fn current_upstream_is_none_on_detached_head() {
    let (_origin, local) = origin_and_clone("current_upstream_detached");
    let head_sha = local.rev("HEAD").expect("HEAD should resolve");
    local.must(&["checkout", "-q", &head_sha]);
    assert_eq!(local.current_branch(), "", "sanity: HEAD should now be detached");

    let up = tauri::async_runtime::block_on(current_upstream(local.path())).expect("current_upstream should not error");
    assert_eq!(up, None, "a detached HEAD has no branch, so no upstream, either");
}

#[test]
fn push_branch_publishes_a_non_checked_out_branch_without_switching() {
    let (origin, local) = origin_and_clone("push_branch_no_switch");
    local.must(&["branch", "feature"]); // NOT checked out — main stays current
    let feature_tip = local.rev("refs/heads/feature").expect("feature branch should exist");
    assert_eq!(local.current_branch(), "main", "sanity: still on main before pushing");
    assert!(origin.rev("feature").is_none(), "nothing pushed yet");

    let res = push_branch_core(local.path(), "feature".to_string(), None, None, OpCtx::default());
    assert!(res.ok, "push_branch failed: {}", res.message);
    assert_eq!(origin.rev("feature"), Some(feature_tip), "origin should now have feature at the same tip");
    assert_eq!(local.current_branch(), "main", "push_branch must never switch the checked-out branch");
}

#[test]
fn push_branch_can_publish_under_a_different_remote_name() {
    let (origin, local) = origin_and_clone("push_branch_rename");
    local.must(&["branch", "feature"]);
    let feature_tip = local.rev("refs/heads/feature").expect("feature branch should exist");

    let res = push_branch_core(local.path(), "feature".to_string(), None, Some("feature-review".to_string()), OpCtx::default());
    assert!(res.ok, "push_branch failed: {}", res.message);
    assert_eq!(origin.rev("feature-review"), Some(feature_tip), "origin should have the renamed branch");
    assert!(origin.rev("feature").is_none(), "must not ALSO create a same-named branch on origin");
}

#[test]
fn push_branch_sets_upstream_tracking_on_first_publish() {
    let (_origin, local) = origin_and_clone("push_branch_upstream");
    local.must(&["branch", "feature"]);

    let res = push_branch_core(local.path(), "feature".to_string(), None, None, OpCtx::default());
    assert!(res.ok, "push_branch failed: {}", res.message);

    let (has_upstream, _, _) = local.git(&["rev-parse", "--abbrev-ref", "feature@{upstream}"]);
    assert!(has_upstream, "push_branch with no existing upstream should set one via --set-upstream");
}

#[test]
fn push_branch_set_upstream_tracks_the_renamed_remote_branch() {
    let (_origin, local) = origin_and_clone("push_branch_upstream_renamed");
    local.must(&["branch", "feature"]);

    let res = push_branch_core(local.path(), "feature".to_string(), None, Some("feature-review".to_string()), OpCtx::default());
    assert!(res.ok, "push_branch failed: {}", res.message);

    let tracked = local.must(&["rev-parse", "--abbrev-ref", "feature@{upstream}"]);
    assert_eq!(tracked, "origin/feature-review", "upstream must track the RENAMED remote branch, not the local name");
}

#[test]
fn push_branch_rejects_a_nonexistent_local_branch() {
    let (_origin, local) = origin_and_clone("push_branch_missing");
    let res = push_branch_core(local.path(), "no-such-branch".to_string(), None, None, OpCtx::default());
    assert!(!res.ok);
    assert!(res.message.contains("no-such-branch"), "expected the missing branch name in the error, got: {}", res.message);
}

#[test]
fn push_branch_rejects_a_branch_name_that_looks_like_a_flag() {
    let (_origin, local) = origin_and_clone("push_branch_flag_branch");
    let res = push_branch_core(local.path(), "--upload-pack=evil".to_string(), None, None, OpCtx::default());
    assert!(!res.ok);
    assert!(res.message.contains("flag"), "expected a flag-injection refusal, got: {}", res.message);
}

#[test]
fn push_branch_rejects_a_remote_branch_name_that_looks_like_a_flag() {
    let (_origin, local) = origin_and_clone("push_branch_flag_remote_branch");
    local.must(&["branch", "feature"]);
    let res = push_branch_core(local.path(), "feature".to_string(), None, Some("--upload-pack=evil".to_string()), OpCtx::default());
    assert!(!res.ok);
    assert!(res.message.contains("flag"), "expected a flag-injection refusal, got: {}", res.message);
}

#[test]
fn push_branch_with_existing_upstream_pushes_new_commits() {
    let (origin, local) = origin_and_clone("push_branch_existing");
    local.must(&["checkout", "-q", "-b", "feature"]);
    let feature_tip = local.commit("g.txt", "1\n", "feature commit");
    local.must(&["push", "-q", "-u", "origin", "feature"]);
    local.must(&["checkout", "-q", "main"]); // back to main, feature stays non-current

    let new_tip = {
        local.must(&["checkout", "-q", "feature"]);
        let t = local.commit("h.txt", "2\n", "another feature commit");
        local.must(&["checkout", "-q", "main"]);
        t
    };
    assert_ne!(origin.rev("feature"), Some(new_tip.clone()), "sanity: origin doesn't have the new commit yet");

    let res = push_branch_core(local.path(), "feature".to_string(), None, None, OpCtx::default());
    assert!(res.ok, "push_branch failed: {}", res.message);
    assert_eq!(origin.rev("feature"), Some(new_tip));
    assert_ne!(feature_tip, origin.rev("feature").unwrap(), "sanity: origin actually moved past the first push");
}

// ── cancel / stall (#133) ────────────────────────────────────────────────
//
// A "hung remote" without a network: `remote.origin.uploadpack` is run by git
// through its shell (it contains a `;`), so `sleep N` runs first, as a
// GRANDCHILD of the git we spawn, and the transfer goes silent for N seconds.
// Git for Windows ships `sh` and `sleep`, so this works on every host. A
// cancel returning quickly proves the whole tree died: the `sleep` holds git's
// stderr, and the runner can't return while anything still holds a pipe.

/// `origin_and_clone` whose clone fetches through a silent `sleep <secs>`
/// first, plus a new commit on origin so a pull/fetch has something to move.
fn hung_remote(tag: &str, secs: u32) -> (TempRepo, TempRepo, TempRepo) {
    let (origin, local) = origin_and_clone(tag);
    let other = second_clone(&origin, tag);
    other.commit("g.txt", "1\n", "c1");
    other.must(&["push", "-q", "origin", "main"]);
    local.must(&["config", "remote.origin.uploadpack", &format!("sleep {secs}; git-upload-pack")]);
    (origin, local, other)
}

/// Fire `token` from another thread after `after`.
fn cancel_after(token: &CancelToken, after: Duration) -> std::thread::JoinHandle<()> {
    let t = token.clone();
    std::thread::spawn(move || {
        std::thread::sleep(after);
        t.cancel();
    })
}

/// Every `*.lock` file under `dir`, recursively.
fn lock_files(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(lock_files(&p));
            } else if p.extension().is_some_and(|x| x == "lock") {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

#[test]
fn fetch_core_cancel_kills_a_hung_transfer() {
    let (_origin, local, _other) = hung_remote("fetch_cancel", 30);
    let token = CancelToken::new();
    let t = cancel_after(&token, Duration::from_millis(500));
    let start = Instant::now();
    let res = fetch_core(&local.path(), Some("origin"), false, OpCtx { cancel: Some(token), ..Default::default() });
    t.join().unwrap();
    assert!(res.cancelled, "expected a cancelled result, got: {} (ok={})", res.message, res.ok);
    assert!(!res.ok);
    assert!(res.message.contains("err_remote.fetch_cancelled"), "unexpected message: {}", res.message);
    assert!(start.elapsed() < Duration::from_secs(6), "cancel took {:?} — the tree survived", start.elapsed());
}

#[test]
fn pull_core_cancel_returns_snapshot_and_leaves_no_new_lock() {
    let (_origin, local, _other) = hung_remote("pull_cancel", 30);
    let git_dir = local.dir.join(".git");
    let locks_before = lock_files(&git_dir);
    let head_before = local.rev("HEAD");
    let token = CancelToken::new();
    let t = cancel_after(&token, Duration::from_millis(500));
    let start = Instant::now();
    let res = pull_core(&local.path(), false, OpCtx { cancel: Some(token), ..Default::default() });
    t.join().unwrap();
    assert!(res.cancelled && !res.ok, "expected a cancelled result, got: {}", res.message);
    assert!(res.backup_ref.is_some(), "a cancelled pull still points at its pre-pull snapshot");
    assert!(res.message.contains("err_remote.pull_cancelled"), "unexpected message: {}", res.message);
    assert!(start.elapsed() < Duration::from_secs(6), "cancel took {:?}", start.elapsed());
    assert_eq!(lock_files(&git_dir), locks_before, "a cancelled pull must not leave a new lock behind");
    assert_eq!(local.rev("HEAD"), head_before, "cancelled during the fetch phase, so HEAD never moved");
}

#[test]
fn pull_core_cancel_keeps_a_preexisting_lock() {
    let (_origin, local, _other) = hung_remote("pull_cancel_prelock", 30);
    // A lock that was there BEFORE the op is never ours to remove, whatever
    // left it (the user's terminal, an earlier crash). index.lock stops
    // neither the snapshot (a ref write) nor pull's fetch phase, which is
    // where the cancel lands.
    let lock = local.dir.join(".git").join("index.lock");
    std::fs::write(&lock, "").unwrap();
    let token = CancelToken::new();
    let t = cancel_after(&token, Duration::from_millis(500));
    let res = pull_core(&local.path(), false, OpCtx { cancel: Some(token), ..Default::default() });
    t.join().unwrap();
    assert!(res.cancelled, "expected a cancelled result, got: {}", res.message);
    assert!(lock.exists(), "a pre-existing lock must survive a cancel's cleanup");
    let _ = std::fs::remove_file(&lock);
}

#[test]
fn stall_hook_fires_on_a_silent_transfer() {
    let (_origin, local, _other) = hung_remote("fetch_stall", 5);
    let token = CancelToken::new();
    let canceller = token.clone();
    let mut events: Vec<bool> = Vec::new();
    let mut on_change = |stalled: bool| {
        events.push(stalled);
        // Stall only informs; here the "user" answers it by cancelling.
        if stalled {
            canceller.cancel();
        }
    };
    let res = fetch_core(
        &local.path(),
        Some("origin"),
        false,
        OpCtx {
            cancel: Some(token),
            stall: Some(StallHook { after: Duration::from_secs(1), on_change: &mut on_change }),
            ..Default::default()
        },
    );
    assert_eq!(events.first(), Some(&true), "the first stall event must be `stalled`: {events:?}");
    assert!(res.cancelled, "the stall-prompted cancel should beat the 5 s sleep: {}", res.message);
}

#[test]
fn pre_cancelled_fetch_returns_cancelled_quickly_and_moves_no_refs() {
    // What this can observe is the outcome, not the absence of a spawn: a
    // spawned git would be torn down by run_with's first poll just as fast.
    // That run_with never spawns for a pre-cancelled token is proven by
    // procutil's cancel_before_spawn_never_spawns (a missing exe -> Cancelled,
    // not Io).
    let (_origin, local, _other) = hung_remote("fetch_precancel", 30);
    let tracking_before = local.rev("refs/remotes/origin/main");
    let token = CancelToken::new();
    token.cancel();
    let start = Instant::now();
    let res = fetch_core(&local.path(), Some("origin"), false, OpCtx { cancel: Some(token), ..Default::default() });
    assert!(res.cancelled && !res.ok);
    assert!(start.elapsed() < Duration::from_secs(3), "a pre-cancelled fetch must return promptly");
    assert_eq!(local.rev("refs/remotes/origin/main"), tracking_before);
}

// ---- push uses an explicit refspec (push_target) ---------------------------

fn remote_refs(origin: &TempRepo) -> String {
    origin.must(&["for-each-ref", "--format=%(refname)"])
}

/// With `remote.origin.push = refs/*:refs/*`, a bare `git push` sends every
/// ref, GitCat's own safety snapshots included.
#[test]
fn push_never_carries_gitcats_refs_even_with_a_push_everything_refspec() {
    let (origin, local) = origin_and_clone("push_no_internal_refs");
    let tip = local.commit("g.txt", "1\n", "c1");
    local.must(&["update-ref", "refs/gitgui/backup/1-2-3", &tip]);
    local.must(&["update-ref", "refs/gitcat/oplog", &tip]);
    local.must(&["config", "remote.origin.push", "refs/*:refs/*"]);

    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(res.ok, "push failed: {}", res.message);
    assert_eq!(origin.rev("main"), Some(tip));
    let refs = remote_refs(&origin);
    assert!(!refs.contains("refs/gitgui") && !refs.contains("refs/gitcat"), "internal refs reached the remote: {refs}");
}

#[test]
fn push_under_push_default_matching_pushes_only_the_current_branch() {
    let (origin, local) = origin_and_clone("push_matching");
    local.must(&["checkout", "-q", "-b", "feature"]);
    local.commit("feat.txt", "0\n", "feature c0");
    local.must(&["push", "-q", "-u", "origin", "feature"]);
    let pushed_feature = origin.rev("feature");
    local.commit("feat.txt", "1\n", "feature c1, not to be pushed");
    local.must(&["checkout", "-q", "main"]);
    let main_tip = local.commit("g.txt", "1\n", "main c1");
    local.must(&["config", "push.default", "matching"]);

    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(res.ok, "push failed: {}", res.message);
    assert_eq!(origin.rev("main"), Some(main_tip));
    assert_eq!(origin.rev("feature"), pushed_feature, "matching would also have pushed feature");
}

/// `git checkout -b feature origin/main` tracks main. git's default
/// (`simple`) refuses to push it; an explicit refspec to the upstream would
/// have put feature's commits on main.
#[test]
fn push_refuses_a_branch_whose_upstream_has_another_name_under_simple() {
    let (origin, local) = origin_and_clone("push_simple_name");
    let main_before = origin.rev("main");
    local.must(&["checkout", "-q", "-b", "feature", "--track", "origin/main"]);
    local.commit("feat.txt", "0\n", "feature work");

    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(!res.ok, "simple must refuse a differently named upstream");
    assert!(res.message.contains("push_upstream_name_differs"), "unexpected message: {}", res.message);
    assert_eq!(origin.rev("main"), main_before, "main must be untouched");
    assert!(origin.rev("feature").is_none());

    let res = force_push_core(local.path(), true, OpCtx::default());
    assert!(!res.ok, "force push resolves the same target, so it refuses too");
    assert_eq!(origin.rev("main"), main_before);
}

#[test]
fn push_default_upstream_pushes_to_a_differently_named_upstream() {
    let (origin, local) = origin_and_clone("push_upstream_mode");
    local.must(&["checkout", "-q", "-b", "feature", "--track", "origin/main"]);
    let tip = local.commit("feat.txt", "0\n", "feature work");
    local.must(&["config", "push.default", "upstream"]);

    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(res.ok, "push failed: {}", res.message);
    assert_eq!(origin.rev("main"), Some(tip), "upstream mode pushes to the upstream branch");
    assert!(origin.rev("feature").is_none());
}

#[test]
fn push_to_a_mirror_remote_is_refused() {
    let (origin, local) = origin_and_clone("push_mirror");
    let before = origin.rev("main");
    local.commit("g.txt", "1\n", "c1");
    local.must(&["config", "remote.origin.mirror", "true"]);

    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(!res.ok);
    assert!(res.message.contains("push_mirror_remote"), "unexpected message: {}", res.message);
    assert_eq!(origin.rev("main"), before);
}

/// A triangular workflow: fetch from origin, push to a fork.
#[test]
fn push_honors_branch_push_remote() {
    let (origin, local) = origin_and_clone("push_triangular");
    let fork = TempRepo::init_bare("push_triangular-fork");
    local.must(&["remote", "add", "fork", &fork.path()]);
    local.must(&["config", "branch.main.pushRemote", "fork"]);
    let before = origin.rev("main");
    let tip = local.commit("g.txt", "1\n", "c1");

    let res = push_core(&local.path(), false, OpCtx::default());
    assert!(res.ok, "push failed: {}", res.message);
    assert_eq!(fork.rev("main"), Some(tip), "pushRemote wins");
    assert_eq!(origin.rev("main"), before, "the upstream remote is not pushed to");
}

// ── the remote writes that became background jobs ──────────────────────────
//
// Same "hung remote" idea as above, on the push side: `remote.origin.
// receivepack` runs through the shell, so `sleep` goes first as a grandchild.

fn hung_push_remote(tag: &str, secs: u32) -> (TempRepo, TempRepo) {
    let (origin, local) = origin_and_clone(tag);
    local.must(&["config", "remote.origin.receivepack", &format!("sleep {secs}; git-receive-pack")]);
    (origin, local)
}

fn assert_push_cancelled(res: &gitcat_lib::git_remote::RemoteResult, start: Instant) {
    assert!(res.cancelled && !res.ok, "expected a cancelled result, got: {} (ok={})", res.message, res.ok);
    assert!(res.message.contains("err_remote.push_cancelled"), "unexpected message: {}", res.message);
    assert!(start.elapsed() < Duration::from_secs(6), "cancel took {:?} — the tree survived", start.elapsed());
}

#[test]
fn force_push_core_cancel_kills_a_hung_push_and_leaves_the_remote_alone() {
    let (origin, local) = hung_push_remote("force_push_cancel", 30);
    let before = origin.rev("main");
    amend_last_commit(&local, "0 reworded\n", "c0 (amended)");
    let token = CancelToken::new();
    let t = cancel_after(&token, Duration::from_millis(500));
    let start = Instant::now();
    let res = force_push_core(local.path(), true, OpCtx { cancel: Some(token), ..Default::default() });
    t.join().unwrap();
    assert_push_cancelled(&res, start);
    assert_eq!(origin.rev("main"), before);
}

#[test]
fn push_branch_core_cancel_kills_a_hung_push() {
    let (origin, local) = hung_push_remote("push_branch_cancel", 30);
    local.must(&["branch", "feature"]);
    let token = CancelToken::new();
    let t = cancel_after(&token, Duration::from_millis(500));
    let start = Instant::now();
    let res = push_branch_core(local.path(), "feature".into(), None, None, OpCtx { cancel: Some(token), ..Default::default() });
    t.join().unwrap();
    assert_push_cancelled(&res, start);
    assert!(origin.rev("feature").is_none());
}

#[test]
fn push_tag_core_cancel_kills_a_hung_push() {
    let (origin, local) = hung_push_remote("push_tag_cancel", 30);
    local.must(&["tag", "v1"]);
    let token = CancelToken::new();
    let t = cancel_after(&token, Duration::from_millis(500));
    let start = Instant::now();
    let res = gitcat_lib::git_remote::push_tag_core(local.path(), None, "v1".into(), OpCtx { cancel: Some(token), ..Default::default() });
    t.join().unwrap();
    assert_push_cancelled(&res, start);
    assert!(origin.rev("refs/tags/v1").is_none());
}

/// A local op: it can't be made to hang, so a pre-cancelled token stands in.
/// The snapshot is taken first, so the cancelled result still names it.
#[test]
fn reset_to_upstream_core_cancelled_keeps_the_branch_and_names_the_snapshot() {
    let (_origin, local) = origin_and_clone("reset_cancel");
    let mine = local.commit("g.txt", "1\n", "local only");
    let token = CancelToken::new();
    token.cancel();
    let res = reset_branch_to_upstream_core(local.path(), "main".into(), OpCtx { cancel: Some(token), ..Default::default() });
    assert!(res.cancelled && !res.ok, "expected a cancelled result, got: {}", res.message);
    assert!(res.message.contains("err_remote.reset_cancelled"), "unexpected message: {}", res.message);
    assert!(res.backup_ref.is_some(), "the snapshot is taken before git runs");
    assert_eq!(local.rev("main"), Some(mine), "nothing moved");
}

#[test]
fn pull_from_fast_forwards_from_non_upstream_remote_without_changing_upstream() {
    let (_origin, local) = origin_and_clone("pull_from_second_remote");

    // Add a second remote ("gitea") starting from the same base commit, then
    // advance it from a third clone while `origin` stays behind.
    let gitea = TempRepo::init_bare("pull_from_second_remote-gitea");
    local.must(&["remote", "add", "gitea", &gitea.path()]);
    local.must(&["push", "-q", "gitea", "main"]);

    let gitea_writer = second_clone(&gitea, "pull_from_second_remote");
    let gitea_tip = gitea_writer.commit("gitea.txt", "from gitea\n", "gitea commit");
    gitea_writer.must(&["push", "-q", "origin", "main"]);

    let res = pull_from_core(&local.path(), "gitea", "main", false, OpCtx::default());
    assert!(res.ok, "pull_from failed: {}", res.message);
    assert_eq!(local.rev("HEAD"), Some(gitea_tip));
    assert!(res.backup_ref.is_some(), "pull_from moves local HEAD, so it must snapshot first");
    assert!(res.message.contains("gitea/main"), "expected source in success message, got: {}", res.message);

    // Current branch's upstream must stay `origin/main` — a one-off pull never
    // rewrites tracking config.
    let up = tauri::async_runtime::block_on(current_upstream(local.path())).expect("current_upstream");
    assert_eq!(up.as_deref(), Some("origin/main"));
}

#[test]
fn pull_from_pulls_a_differently_named_remote_branch() {
    let (_origin, local) = origin_and_clone("pull_from_other_branch");

    let gitea = TempRepo::init_bare("pull_from_other_branch-gitea");
    local.must(&["remote", "add", "gitea", &gitea.path()]);
    local.must(&["push", "-q", "gitea", "main"]);

    let gitea_writer = second_clone(&gitea, "pull_from_other_branch");
    gitea_writer.must(&["checkout", "-q", "-b", "release/v2"]);
    let release_tip = gitea_writer.commit("rel.txt", "v2\n", "release commit");
    gitea_writer.must(&["push", "-q", "origin", "release/v2"]);

    let res = pull_from_core(&local.path(), "gitea", "release/v2", false, OpCtx::default());
    assert!(res.ok, "pull_from failed: {}", res.message);
    assert_eq!(local.rev("HEAD"), Some(release_tip));
}

#[test]
fn pull_from_refuses_on_divergence_ff_only() {
    let (_origin, local) = origin_and_clone("pull_from_diverge");

    let gitea = TempRepo::init_bare("pull_from_diverge-gitea");
    local.must(&["remote", "add", "gitea", &gitea.path()]);
    local.must(&["push", "-q", "gitea", "main"]);

    let gitea_writer = second_clone(&gitea, "pull_from_diverge");
    gitea_writer.commit("gitea.txt", "theirs\n", "their commit");
    gitea_writer.must(&["push", "-q", "origin", "main"]);

    let local_tip = local.commit("local.txt", "mine\n", "my commit");

    let res = pull_from_core(&local.path(), "gitea", "main", false, OpCtx::default());
    assert!(!res.ok, "diverged pull_from must be refused (--ff-only)");
    assert_eq!(local.rev("HEAD"), Some(local_tip), "refused pull_from must leave HEAD untouched");
    assert!(local.is_clean(), "refused pull_from must leave working tree clean");
}

#[test]
fn pull_from_validates_remote_and_branch_names() {
    let (_origin, local) = origin_and_clone("pull_from_validate");

    let bad_remote = pull_from_core(&local.path(), "--upload-pack=evil", "main", false, OpCtx::default());
    assert!(!bad_remote.ok);
    assert!(bad_remote.message.contains("flag"), "expected flag refusal, got: {}", bad_remote.message);

    let bad_branch = pull_from_core(&local.path(), "origin", "--rebase", false, OpCtx::default());
    assert!(!bad_branch.ok);
    assert!(bad_branch.message.contains("flag"), "expected flag refusal, got: {}", bad_branch.message);
}

#[test]
fn push_branch_to_explicit_second_remote_leaves_origin_and_upstream_unchanged() {
    let (origin, local) = origin_and_clone("push_branch_second_remote");
    let origin_tip_before = origin.rev("main");

    let gitea = TempRepo::init_bare("push_branch_second_remote-gitea");
    local.must(&["remote", "add", "gitea", &gitea.path()]);

    let new_tip = local.commit("gitea.txt", "1\n", "for gitea");
    let res = push_branch_core(local.path(), "main".to_string(), Some("gitea".to_string()), None, OpCtx::default());
    assert!(res.ok, "push_branch to gitea failed: {}", res.message);
    assert_eq!(gitea.rev("main"), Some(new_tip));
    assert_eq!(origin.rev("main"), origin_tip_before, "origin must not be touched when pushing to gitea");

    let up = tauri::async_runtime::block_on(current_upstream(local.path())).expect("current_upstream");
    assert_eq!(up.as_deref(), Some("origin/main"), "pushing to a secondary remote must not overwrite existing upstream");
}

#[test]
fn push_branch_to_explicit_remote_under_different_branch_name() {
    let (_origin, local) = origin_and_clone("push_branch_remote_rename");
    let gitea = TempRepo::init_bare("push_branch_remote_rename-gitea");
    local.must(&["remote", "add", "gitea", &gitea.path()]);

    let tip = local.commit("rel.txt", "1\n", "release commit");
    let res = push_branch_core(
        local.path(),
        "main".to_string(),
        Some("gitea".to_string()),
        Some("release/v2".to_string()),
        OpCtx::default(),
    );
    assert!(res.ok, "push_branch failed: {}", res.message);
    assert_eq!(gitea.rev("release/v2"), Some(tip));
}

#[test]
fn push_branch_empty_destination_uses_local_name_on_selected_remote() {
    for destination in ["", "   "] {
        let (origin, local) = origin_and_clone("push_blank_destination");
        let origin_tip = origin.rev("main");
        let gitea = TempRepo::init_bare("push_blank_destination-gitea");
        local.must(&["remote", "add", "gitea", &gitea.path()]);
        let tip = local.commit("new.txt", "1\n", "selected remote");
        let res = push_branch_core(
            local.path(), "main".to_string(), Some("gitea".to_string()),
            Some(destination.to_string()), OpCtx::default(),
        );
        assert!(res.ok, "blank destination push failed: {}", res.message);
        assert_eq!(gitea.rev("main"), Some(tip));
        assert_eq!(origin.rev("main"), origin_tip);
        let up = tauri::async_runtime::block_on(current_upstream(local.path())).unwrap();
        assert_eq!(up.as_deref(), Some("origin/main"));
    }
}

#[test]
fn push_branch_rejects_a_remote_name_that_looks_like_a_flag() {
    let (_origin, local) = origin_and_clone("push_branch_flag_remote");
    let res = push_branch_core(
        local.path(),
        "main".to_string(),
        Some("--receive-pack=evil".to_string()),
        None,
        OpCtx::default(),
    );
    assert!(!res.ok);
    assert!(res.message.contains("flag"), "expected flag refusal, got: {}", res.message);
}
