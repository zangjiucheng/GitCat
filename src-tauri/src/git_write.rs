//! Write side of GitCat: branch operations.
//!
//! Read/write split (see git_read.rs for the read half): every MUTATION here
//! shells out to the git CLI (`git -C <path> ...`) captured via std::process,
//! because libgit2 and the porcelain can diverge and the CLI is the source of
//! truth for mutations. git2 is used only for *reading* (listing refs, resolving
//! oids, current-branch checks) — never to mutate.
//!
//! SAFETY: every mutating command calls the Safety Manager snapshot FIRST (see
//! `take_snapshot`), so a pre-op backup ref exists before git touches anything.
//! If the snapshot fails we abort and do NOT mutate.
//!
//! Failure model: write commands return a plain [`WriteResult`] (never a Rust
//! `Err`), so the JS promise always resolves. A non-zero git exit maps to
//! `ok:false` with git's trimmed stderr — e.g. a checkout onto a dirty tree
//! surfaces git's "local changes would be overwritten" verbatim; `checkout`/
//! `create_branch` never force on their own. When that specific refusal is a
//! dirty-tree collision, `WriteResult.conflicting_files` is also populated
//! (parsed from git's own stable prose — see `checkout_collision_files`), so
//! the frontend can offer backlog #34's dirty-tree resolution chooser instead
//! of a plain toast; `checkout_discard` is the one command in this module
//! that DOES force (`git switch --force`), and only when the user explicitly
//! picks that chooser's most destructive option.


use git2::{BranchType, Repository};
use serde::Serialize;

use crate::i18n_err::{ierr, ierrp};
use crate::procutil::{git_timeout, run_with, RunOptions};

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

/// Uniform result of a write command. `ok:false` carries git's stderr (trimmed)
/// or a validation/precondition message.
#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub ok: bool,
    pub message: String,
    /// Backup ref sealed before the mutation (present on success), so the UI can
    /// name the snapshot the user can Undo to. `None` when we never got to snapshot.
    pub backup_ref: Option<String>,
    /// Repo-relative paths that made `checkout`/`create_branch(checkout:true)`
    /// refuse SPECIFICALLY because the dirty working tree/index would be
    /// overwritten by the switch — see `checkout_collision_files`. Kept
    /// semantically distinct from `WorkdirResult::conflicted_files` (which
    /// means "unresolved merge/rebase/stash index conflict"; this means "path
    /// currently in the way of a checkout, never attempted at all"). Empty on
    /// success AND on every other kind of refusal (bad ref, name collision,
    /// detached HEAD edge case, …), so the frontend can tell "show the
    /// dirty-tree resolution chooser" apart from "just show the plain error
    /// toast" without doing any prose-matching of its own.
    pub conflicting_files: Vec<String>,
    /// The user cancelled the op from the jobs indicator (`submodule_update`/
    /// `submodule_add` today): not a failure, so the UI relays `message` without
    /// a warning. Always false for everything else.
    pub cancelled: bool,
}

impl WriteResult {
    fn ok(message: impl Into<String>, backup_ref: Option<String>) -> Self {
        Self { ok: true, message: message.into(), backup_ref, conflicting_files: Vec::new(), cancelled: false }
    }
    fn err(message: impl Into<String>) -> Self {
        Self { ok: false, message: message.into(), backup_ref: None, conflicting_files: Vec::new(), cancelled: false }
    }
    /// `backup_ref` stays `None` like every other failure in this module
    /// (convention: an atomic git command either fully succeeds or fully
    /// no-ops, so a refused one has nothing new for Undo to point at).
    fn dirty_collision(message: impl Into<String>, files: Vec<String>) -> Self {
        Self { ok: false, message: message.into(), backup_ref: None, conflicting_files: files, cancelled: false }
    }
}

/// A local branch row for the data-driven sidebar. `ahead`/`behind` are relative
/// to the branch's configured upstream, or `None` when it has no upstream.
/// `upstream` is that same configured branch's own full shorthand (e.g.
/// "origin/main") — `None` exactly when `ahead`/`behind` are also `None` (no
/// upstream configured), never independently. Surfaced so the UI can say
/// what "ahead"/"behind" are actually relative TO (the topbar branch pill's
/// hover detail), not just show the bare numbers.
#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalBranch {
    pub name: String,
    pub sha: String,
    pub ahead: Option<usize>,
    pub behind: Option<usize>,
    pub upstream: Option<String>,
    /// This branch tip's own commit time (unix seconds) — sidebar.svelte.ts's
    /// `recomputeAutoVisibility` uses this to also hide a STALE unmerged
    /// branch (e.g. an old, no-longer-actively-touched release/maintenance
    /// line — "merged into default" never becomes true for those by design,
    /// since they're permanently parallel to default, not ahead of it) that
    /// the merge-status check alone can't identify.
    pub last_commit_time: i64,
}

/// A remote-tracking branch or a tag: just a name and the commit it resolves to.
#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SimpleRef {
    pub name: String,
    pub sha: String,
}

/// Everything the sidebar needs. `head` is the current branch shorthand, or
/// `None` when HEAD is detached or unborn.
#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RefList {
    pub head: Option<String>,
    pub locals: Vec<LocalBranch>,
    pub remotes: Vec<SimpleRef>,
    pub tags: Vec<SimpleRef>,
}

/// One changed path in the "files from another branch" picker. `status` uses
/// git's one-letter porcelain alphabet: `A` (only in the source branch),
/// `M` (content/type differs), `D` (only in HEAD). Rename detection is
/// deliberately OFF: a rename is two independent rows here, so the user can
/// take the new path, drop the old one, or both — which is the whole point of
/// a partial checkout.
#[derive(Serialize, specta::Type, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BranchFileEntry {
    pub path: String,
    pub status: String,
}

/// The file-level delta from HEAD to `source`, i.e. exactly what a checkout of
/// that branch would change in the working tree. Capped so a pathological
/// branch-pair still opens the picker instead of freezing the webview.
#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BranchFileList {
    pub source: String,
    /// Current branch shorthand, or `None` when HEAD is detached/unborn.
    pub head: Option<String>,
    pub files: Vec<BranchFileEntry>,
    pub truncated: bool,
}

/// Keep the picker responsive on enormous branch diffs. The cap is on the
/// NUMBER OF PATHS, not bytes; the UI tells the user when it was hit.
const MAX_BRANCH_FILES: usize = 2000;

// ---------------------------------------------------------------------------
// Safety Manager bridge
// ---------------------------------------------------------------------------

/// Single call site for the Safety Manager snapshot, so the exact signature of
/// the sibling `safety` module is easy to adapt. This assumes safety.rs exposes
/// `snapshot(repo: &Repository) -> Result<String, String>` returning the backup
/// ref name (e.g. "refs/gitgui/backup/<ts>"). If it instead takes a path, change
/// only this line to `crate::safety::snapshot(&repo.path().to_string_lossy())`.
fn take_snapshot(repo: &Repository) -> Result<String, String> {
    crate::safety::snapshot(repo)
}

// ---------------------------------------------------------------------------
// git CLI runner
// ---------------------------------------------------------------------------

struct GitOut {
    ok: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

/// Run `git -C <path> <args...>` in the repo workdir, capturing stdout/stderr/exit.
/// Returns `Err` only when the process could not be spawned at all.
///
/// `LC_ALL=C`/`LANGUAGE=""` (mirrors `git_bisect.rs`/`git_revert.rs`'s own
/// exact precedent): needed so `checkout_collision_files`'s stderr
/// substring-classification below is reliable regardless of the OS locale —
/// a side effect is that `create_branch`/`delete_branch`/`rename_branch`'s
/// forwarded stderr also becomes locale-stable, a deliberate strengthening.
fn run_git(path: &str, args: &[&str]) -> Result<GitOut, String> {
    // Routed through wsl::git_command_env so a WSL repo runs the distro's OWN
    // git (`wsl.exe … git`) rather than Windows git over the `\\wsl.localhost\`
    // share. This module's `run_git` carries ONLY mutations (checkout / switch /
    // reset / branch — the reads `list_refs`/`branch_merge_status` use git2, not
    // this), and the tree-writing ones (checkout/switch/reset --hard) are exactly
    // what Windows git renormalizes to CRLF and strips +x from over that share.
    // The LC_ALL/LANGUAGE/GIT_PAGER vars still reach git (argv `env` prefix on
    // WSL, ordinary Command::env off it), so `checkout_collision_files`'s stderr
    // parsing stays locale-stable. A strict no-op on non-WSL paths.
    let (cmd, tag) = crate::wsl::git_command_tagged(path, args, &[("LC_ALL", "C"), ("LANGUAGE", ""), ("GIT_PAGER", "cat")]);
    let output = run_with(cmd, RunOptions { timeout: git_timeout(args), wsl: tag, ..Default::default() })
        .map_err(|e| e.to_ierr("err_workdir.could_not_run_git"))?;
    Ok(GitOut {
        ok: output.status.success(),
        code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).trim().to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
    })
}

/// Best available human message from a *failed* git run (prefer stderr).
fn git_error_message(out: &GitOut) -> String {
    if !out.stderr.is_empty() {
        out.stderr.clone()
    } else if !out.stdout.is_empty() {
        out.stdout.clone()
    } else {
        format!("git exited with status {:?}", out.code)
    }
}

/// Extract the paths that made a `git switch`/`git switch -c` refuse because
/// the dirty working tree/index would be overwritten. Empty when `stderr`
/// doesn't match that shape at all (some OTHER refusal — bad ref, name
/// collision, detached-HEAD edge case, …).
///
/// EMPIRICALLY VERIFIED (git 2.x, `LC_ALL=C`): git prints one-or-more
/// repeated blocks on this refusal, each a header line ending in the
/// identical literal phrase "would be overwritten by checkout:" followed by
/// one-or-more TAB-indented path lines, e.g.:
/// ```text
/// error: Your local changes to the following files would be overwritten by checkout:
/// \ta.txt
/// \tc.txt
/// Please commit your changes or stash them before you switch branches.
/// error: The following untracked working tree files would be overwritten by checkout:
/// \td.txt
/// Please move or remove them before you switch branches.
/// Aborting
/// ```
/// Both possible headers (tracked-changes vs. untracked-collision) end in
/// that same suffix, so one substring check catches every block, and since we
/// only need the UNION of colliding paths (not which block a path came from),
/// collecting every tab-indented line across the whole stderr is sufficient.
/// `create_branch`'s `checkout:true` path funnels through the identical
/// unpack-trees safety check and produces byte-identical wording, so this is
/// shared by both.
fn checkout_collision_files(stderr: &str) -> Vec<String> {
    if !stderr.contains("would be overwritten by checkout") {
        return Vec::new();
    }
    stderr
        .lines()
        .filter_map(|l| l.strip_prefix('\t'))
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Shared failure classifier for `checkout` and `create_branch`'s
/// `checkout:true` path: both run `git switch` (or `git switch -c`) and can
/// hit the identical dirty-tree collision check, so both need the identical
/// re-classification of a non-zero exit into either a plain error or a
/// `dirty_collision` (with the colliding file list attached).
fn classify_switch_failure(out: &GitOut) -> WriteResult {
    let files = checkout_collision_files(&out.stderr);
    if files.is_empty() {
        WriteResult::err(git_error_message(out))
    } else {
        WriteResult::dirty_collision(git_error_message(out), files)
    }
}

// ---------------------------------------------------------------------------
// Validation (flag/injection guard)
// ---------------------------------------------------------------------------

/// Reject anything that could be read as a flag or is not a legal branch name.
/// This is defense-in-depth: every mutation also passes `--end-of-options` so a
/// leading `-` can never be parsed as an option, but we still refuse it here so
/// the user gets a clear message instead of git's "not a valid branch name".
fn validate_branch_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err(ierr("err_workdir.branch_name_empty"));
    }
    if name.starts_with('-') {
        return Err(ierrp("err_workdir.branch_name_looks_like_flag", &[("name", &format!("{name:?}"))]));
    }
    for ch in name.chars() {
        if ch.is_control() || ch == ' ' || ch == '\u{7f}' {
            return Err(ierrp("err_workdir.branch_name_illegal_whitespace", &[("name", &format!("{name:?}"))]));
        }
        if matches!(ch, '~' | '^' | ':' | '?' | '*' | '[' | '\\') {
            return Err(ierrp(
                "err_workdir.branch_name_illegal_char",
                &[("ch", &ch.to_string()), ("name", &format!("{name:?}"))],
            ));
        }
    }
    if name.contains("..")
        || name.contains("@{")
        || name.contains("//")
        || name.starts_with('/')
        || name.ends_with('/')
        || name.ends_with('.')
        || name.ends_with(".lock")
        || name == "@"
    {
        return Err(ierrp("err_workdir.not_valid_branch_name", &[("name", &format!("{name:?}"))]));
    }
    Ok(())
}

/// Lighter guard for a start-point / commit-ish (may legitimately contain `~^:@{`
/// as in `main~2` or `HEAD@{1}`); we only need to stop flag injection and control
/// chars — `--end-of-options` handles the rest at the CLI boundary.
fn validate_revision(rev: &str) -> Result<(), String> {
    if rev.is_empty() {
        return Err(ierr("err_workdir.start_point_empty"));
    }
    if rev.starts_with('-') {
        return Err(ierrp("err_workdir.start_point_looks_like_flag", &[("rev", &format!("{rev:?}"))]));
    }
    if rev.chars().any(|c| c.is_control()) {
        return Err(ierr("err_workdir.start_point_control_char"));
    }
    Ok(())
}

/// Trailing tail of a backup ref for a compact message, e.g.
/// "refs/gitgui/backup/1720000000-3" -> "1720000000-3".
fn short_backup(r: &str) -> String {
    r.rsplit('/').next().unwrap_or(r).to_string()
}

/// Open the repo, mapping a failure into a `WriteResult` error. Used by every
/// mutating command before it snapshots.
fn open_repo(path: &str) -> Result<Repository, WriteResult> {
    crate::trust::open_repo(path)
        .map_err(|e| WriteResult::err(ierrp("err_workdir.cannot_open_repo", &[("detail", e.message())])))
}

// ---------------------------------------------------------------------------
// Read: list refs (git2)  — feeds the data-driven sidebar
// ---------------------------------------------------------------------------

/// Tauri command: list local branches (+ ahead/behind vs upstream), remote
/// branches, and tags, plus the current branch shorthand. Read-only (git2).
#[tauri::command]
#[specta::specta]
pub async fn list_refs(path: String) -> Result<RefList, String> {
    crate::blocking::run_blocking(move || list_refs_inner(&path).map_err(|e| e.message().to_string())).await
}

fn list_refs_inner(path: &str) -> Result<RefList, git2::Error> {
    let repo = crate::trust::open_repo(path)?;

    // Current branch shorthand; None when detached (HEAD is not a branch) or unborn.
    let head = match repo.head() {
        Ok(h) if h.is_branch() => h.shorthand().map(|s| s.to_string()),
        _ => None,
    };

    let mut locals: Vec<LocalBranch> = Vec::new();
    let mut remotes: Vec<SimpleRef> = Vec::new();
    let mut tags: Vec<SimpleRef> = Vec::new();

    for entry in repo.branches(None)? {
        let (branch, btype) = entry?;
        let name = match branch.name()? {
            Some(n) => n.to_string(),
            None => continue, // non-UTF8 branch name -> skip
        };
        let commit = match branch.get().peel_to_commit() {
            Ok(c) => c,
            Err(_) => continue,
        };
        let oid = commit.id();
        let sha = oid.to_string();
        match btype {
            BranchType::Local => {
                // ahead/behind (+ the upstream's own name, for the topbar
                // branch pill's hover detail) against the configured
                // upstream, if any.
                let upstream = branch.upstream().ok();
                let upstream_name = upstream
                    .as_ref()
                    .and_then(|up| up.name().ok().flatten().map(|s| s.to_string()));
                let (ahead, behind) = upstream
                    .and_then(|up| up.get().peel_to_commit().ok())
                    .and_then(|uc| repo.graph_ahead_behind(oid, uc.id()).ok())
                    .map(|(a, b)| (Some(a), Some(b)))
                    .unwrap_or((None, None));
                locals.push(LocalBranch {
                    name,
                    sha,
                    ahead,
                    behind,
                    upstream: upstream_name,
                    last_commit_time: commit.time().seconds(),
                });
            }
            BranchType::Remote => {
                if name.ends_with("/HEAD") {
                    continue; // drop the origin/HEAD symref
                }
                remotes.push(SimpleRef { name, sha });
            }
        }
    }

    // Tags (lightweight + annotated), peeled to the commit they ultimately hit.
    repo.tag_foreach(|oid, name_bytes| {
        let full = String::from_utf8_lossy(name_bytes);
        if let Some(short) = full.strip_prefix("refs/tags/") {
            let sha = repo
                .find_object(oid, None)
                .ok()
                .and_then(|o| o.peel_to_commit().ok())
                .map(|c| c.id().to_string())
                .unwrap_or_else(|| oid.to_string());
            tags.push(SimpleRef { name: short.to_string(), sha });
        }
        true // keep iterating
    })?;

    locals.sort_by(|a, b| a.name.cmp(&b.name));
    remotes.sort_by(|a, b| a.name.cmp(&b.name));
    tags.sort_by(|a, b| a.name.cmp(&b.name));

    Ok(RefList { head, locals, remotes, tags })
}

/// Tauri command: list the paths that differ between HEAD and `branch`, in the
/// direction "what a checkout of `branch` would do to the working tree".
/// Read-only (git2, no snapshot). `branch` is any commit-ish the user could
/// name in the sidebar (a local branch, a remote-tracking ref, or a tag).
#[tauri::command]
#[specta::specta]
pub async fn list_branch_files(path: String, branch: String) -> Result<BranchFileList, String> {
    crate::blocking::run_blocking(move || list_branch_files_inner(&path, &branch)).await
}

/// Pure core, `pub` for the integration suite (same pattern as
/// `compare::commit_range_diff_inner`).
pub fn list_branch_files_inner(path: &str, branch: &str) -> Result<BranchFileList, String> {
    validate_revision(branch)?;
    let repo = crate::trust::open_repo(path)
        .map_err(|e| ierrp("err_misc.cannot_open_repo", &[("detail", e.message())]))?;
    let (head, files, truncated) = branch_file_delta(&repo, branch)?;
    Ok(BranchFileList { source: branch.to_string(), head, files, truncated })
}

/// Shared by the picker's read and its mutation so both operate on exactly the
/// same delta definition. Not `pub`: callers go through the two commands.
///
/// Direction matters: `diff_tree_to_tree(head, source)` reports the change
/// needed to turn HEAD into the source branch — an `A` row exists only in the
/// source, a `D` row exists only in HEAD. That is the set the picker offers.
fn branch_file_delta(repo: &Repository, branch: &str) -> Result<(Option<String>, Vec<BranchFileEntry>, bool), String> {
    let source_commit = repo
        .revparse_single(branch)
        .and_then(|o| o.peel_to_commit())
        .map_err(|e| {
            ierrp(
                "err_workdir.cannot_resolve_to_commit",
                &[("target", &format!("{branch:?}")), ("detail", e.message())],
            )
        })?;
    let source_tree = source_commit.tree().map_err(|e| e.message().to_string())?;

    let (head, head_tree) = match repo.head().ok().and_then(|h| h.peel_to_commit().ok()) {
        Some(c) => {
            let name = repo
                .head()
                .ok()
                .filter(|h| h.is_branch())
                .and_then(|h| h.shorthand().map(|s| s.to_string()));
            (name, Some(c.tree().map_err(|e| e.message().to_string())?))
        }
        None => (None, None), // unborn HEAD: every source path is an addition
    };

    let diff = repo
        .diff_tree_to_tree(head_tree.as_ref(), Some(&source_tree), None)
        .map_err(|e| e.message().to_string())?;

    let mut files: Vec<BranchFileEntry> = Vec::with_capacity(diff.deltas().len().min(MAX_BRANCH_FILES));
    let mut truncated = false;
    for delta in diff.deltas() {
        let status = match delta.status() {
            git2::Delta::Added => "A",
            git2::Delta::Deleted => "D",
            git2::Delta::Modified => "M",
            git2::Delta::Typechange => "T",
            // Rename/copy detection is off (see BranchFileEntry's doc), but
            // map them defensively rather than dropping a real change.
            git2::Delta::Renamed => "R",
            git2::Delta::Copied => "C",
            _ => continue,
        };
        // A deleted delta's `new_file` can be empty; the old side is the path
        // that actually exists in HEAD (and is what we would remove).
        let file = if status == "D" { delta.old_file() } else { delta.new_file() };
        let Some(p) = file.path() else { continue };
        files.push(BranchFileEntry { path: p.to_string_lossy().into_owned(), status: status.to_string() });
        if files.len() > MAX_BRANCH_FILES {
            truncated = true;
            break;
        }
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    files.truncate(MAX_BRANCH_FILES);
    Ok((head, files, truncated))
}

/// Which local branches are already fully merged into the repo's own
/// default branch, plus the resolved default branch's own name.
///
/// Backs the sidebar's "Auto" branch-visibility mode (see
/// `src/islands/sidebar/sidebar.svelte.ts`'s `recomputeAutoVisibility`):
/// combined with `list_refs`'s own ahead/behind-vs-upstream data (already
/// enough to detect "has unpushed commits"), this is the one piece needing
/// real new logic — no ancestor/merge-base check existed anywhere in this
/// codebase before.
#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BranchMergeInfo {
    pub default_branch: Option<String>,
    /// Local branch names whose tip is already reachable from
    /// `default_branch`'s tip — i.e. none of their work is missing from
    /// default, so they're safe to hide from an auto-computed filter.
    /// Never includes `default_branch`'s own name (trivially "merged into
    /// itself", not a useful signal for the caller). Empty (not an error)
    /// when `default_branch` is `None` — nothing can be classified as
    /// merged without something to compare against.
    pub merged: Vec<String>,
}

/// Best-effort: which branch is "the" default, resolved the same way
/// GitHub/GitLab/`git clone` itself would show it.
/// 1. `refs/remotes/<remote>/HEAD`'s symbolic target, for the first remote
///    that has one (`list_refs` above already drops this exact ref from the
///    remote-branch list as noise — this is the one place that reads it for
///    its actual meaning instead of discarding it).
/// 2. A local branch literally named `main`, then `master` — the common
///    fallback when no remote is configured at all (a brand-new local-only
///    repo).
/// Returns the short name AND its tip's oid together (not just the name)
/// so the caller never has to re-resolve a name it could look up twice
/// under two different ref namespaces (local vs. remote-tracking).
fn resolve_default_branch_oid(repo: &Repository) -> Option<(String, git2::Oid)> {
    if let Ok(remotes) = repo.remotes() {
        for remote_name in remotes.iter().flatten() {
            let head_ref = format!("refs/remotes/{remote_name}/HEAD");
            let Ok(r) = repo.find_reference(&head_ref) else { continue };
            let Some(target) = r.symbolic_target() else { continue };
            let prefix = format!("refs/remotes/{remote_name}/");
            let Some(short) = target.strip_prefix(&prefix) else { continue };
            let Ok(resolved) = r.resolve() else { continue };
            if let Some(oid) = resolved.target() {
                return Some((short.to_string(), oid));
            }
        }
    }
    for candidate in ["main", "master"] {
        if let Ok(b) = repo.find_branch(candidate, BranchType::Local) {
            if let Ok(oid) = b.get().peel_to_commit().map(|c| c.id()) {
                return Some((candidate.to_string(), oid));
            }
        }
    }
    None
}

/// JS: `commands.branchMergeStatus(path)`. Read-only (git2).
#[tauri::command]
#[specta::specta]
pub async fn branch_merge_status(path: String) -> Result<BranchMergeInfo, String> {
    crate::blocking::run_blocking(move || branch_merge_status_inner(&path).map_err(|e| e.message().to_string())).await
}

// Bounds the squash-merge tree scan below — a repo's full history could be
// huge, and this runs on every Auto-mode refresh. Beyond this many of
// default's most recent commits, a squash-merged branch just falls back to
// looking "unmerged" (still visible), same "erring toward SHOWING when we
// can't tell" philosophy recomputeAutoVisibility's own doc comment already
// applies to an unresolvable default branch.
const MAX_SQUASH_SCAN: usize = 5000;

fn branch_merge_status_inner(path: &str) -> Result<BranchMergeInfo, git2::Error> {
    let repo = crate::trust::open_repo(path)?;
    let Some((default_name, default_oid)) = resolve_default_branch_oid(&repo) else {
        return Ok(BranchMergeInfo { default_branch: None, merged: Vec::new() });
    };

    // Squash-merged branches (GitHub/GitLab's own default "Squash and
    // merge" button) never become a literal ancestor of default — the
    // squash produces a brand-new commit with different parents, so
    // graph_descendant_of alone reports these branches "unmerged" forever,
    // even though none of their work is actually missing. That left Auto
    // mode showing every squash-merged branch permanently, which is exactly
    // the report this fixes ("Auto still shows too many branches" even
    // after the no-upstream fix). Detected here by tree equality instead:
    // right after a squash-merge, the merge commit's tree is byte-identical
    // to the topic branch's own tip tree, so a branch whose tip tree
    // appears ANYWHERE in default's recent history is treated as merged
    // too. This can still miss a squash-merge if unrelated changes landed
    // in the very same squash commit (the resulting tree would then differ
    // from the branch's own tip) — a false negative (stays visible), never
    // a false positive, consistent with this function's existing bias.
    let mut default_trees: std::collections::HashSet<git2::Oid> = std::collections::HashSet::new();
    if let Ok(mut walk) = repo.revwalk() {
        if walk.push(default_oid).is_ok() {
            for oid in walk.take(MAX_SQUASH_SCAN) {
                let Ok(oid) = oid else { continue };
                if let Ok(commit) = repo.find_commit(oid) {
                    default_trees.insert(commit.tree_id());
                }
            }
        }
    }

    let mut merged = Vec::new();
    for entry in repo.branches(Some(BranchType::Local))? {
        let (branch, _) = entry?;
        let name = match branch.name()? {
            Some(n) => n.to_string(),
            None => continue,
        };
        if name == default_name {
            continue;
        }
        let Ok(commit) = branch.get().peel_to_commit() else { continue };
        let oid = commit.id();
        // Merged when this branch's own tip is an ancestor of (or identical
        // to) default's tip — i.e. default is a descendant of it, so none
        // of its work is missing from default — OR its tip's tree already
        // shows up in default's recent history (squash-merge, see above).
        let is_ancestor = oid == default_oid || repo.graph_descendant_of(default_oid, oid).unwrap_or(false);
        if is_ancestor || default_trees.contains(&commit.tree_id()) {
            merged.push(name);
        }
    }
    Ok(BranchMergeInfo { default_branch: Some(default_name), merged })
}

// ---------------------------------------------------------------------------
// Writes: branch operations (each snapshots FIRST, then shells out to git)
// ---------------------------------------------------------------------------

/// Create a branch; when `checkout` is true, also switch to it (`git switch -c`).
/// `start_point` is an optional commit-ish; defaults to HEAD when omitted.
/// JS call: `invoke("create_branch", { path, name, startPoint?, checkout? })`.
#[tauri::command]
#[specta::specta]
pub async fn create_branch(
    path: String,
    name: String,
    start_point: Option<String>,
    checkout: Option<bool>,
) -> WriteResult {
    crate::blocking::run_blocking(move || {
        if let Err(e) = validate_branch_name(&name) {
            return WriteResult::err(e);
        }
        if let Some(sp) = &start_point {
            if let Err(e) = validate_revision(sp) {
                return WriteResult::err(e);
            }
        }
        let repo = match open_repo(&path) {
            Ok(r) => r,
            Err(w) => return w,
        };
        let switch = checkout.unwrap_or(false);
        // Snapshot FIRST — never mutate without a backup — but ONLY when this
        // will actually move HEAD/the current branch (`switch`): a plain
        // `git branch <name> <start_point>` (switch:false) never touches HEAD,
        // the current branch, the index, or the working tree at all — it only
        // ever adds a new ref elsewhere, exactly like `force_push`/
        // `remove_remote`'s own "nothing local changes, so nothing needs
        // protecting" reasoning. An adversarial review of the fsck-based
        // dangling-recovery feature (which always calls this with
        // `checkout:false`) found the unconditional snapshot made recovery
        // impossible in a repo with an unborn HEAD (no commit yet on the current
        // branch — `safety::snapshot` has nothing to snapshot there) even though
        // the underlying `git branch` call is completely safe regardless of
        // HEAD's state. Skipping the snapshot for the non-switching case closes
        // that gap for every caller, not just this one.
        let backup = if switch {
            match take_snapshot(&repo) {
                Ok(b) => Some(b),
                Err(e) => return WriteResult::err(ierrp("err_workdir.safety_snapshot_failed", &[("detail", &e)])),
            }
        } else {
            None
        };
        // -c takes <name> as its value; --end-of-options AFTER it still guards <start>.
        let mut args: Vec<&str> = if switch {
            vec!["switch", "-c", &name, "--end-of-options"]
        } else {
            vec!["branch", "--end-of-options", &name]
        };
        if let Some(sp) = &start_point {
            args.push(sp.as_str());
        }
        match run_git(&path, &args) {
            Ok(out) if out.ok => {
                let verb = if switch { "Created & switched to" } else { "Created branch" };
                let message = match &backup {
                    Some(b) => format!("{verb} {name} (snapshot {}).", short_backup(b)),
                    None => format!("{verb} {name}."),
                };
                WriteResult::ok(message, backup)
            }
            // When `switch` is true this can hit the same dirty-tree collision
            // `checkout` can (byte-identical wording, verified); when `switch` is
            // false this is a plain `git branch` and can never match the
            // substring, so classifying unconditionally is safe and simpler than
            // branching on `switch` here too.
            Ok(out) => classify_switch_failure(&out),
            Err(e) => WriteResult::err(e),
        }
    })
    .await
}

/// Switch HEAD to an existing branch. Uses `git switch` (never touches
/// pathspecs, so no branch/path ambiguity). A dirty tree that would be
/// clobbered is surfaced as `ok:false` with git's message — we never force.
/// JS call: `invoke("checkout", { path, name })`.
#[tauri::command]
#[specta::specta]
pub async fn checkout(path: String, name: String) -> WriteResult {
    crate::blocking::run_blocking(move || {
        if let Err(e) = validate_branch_name(&name) {
            return WriteResult::err(e);
        }
        let repo = match open_repo(&path) {
            Ok(r) => r,
            Err(w) => return w,
        };
        let backup = match take_snapshot(&repo) {
            Ok(b) => b,
            Err(e) => return WriteResult::err(ierrp("err_workdir.safety_snapshot_failed", &[("detail", &e)])),
        };

        // git switch --end-of-options <name>
        match run_git(&path, &["switch", "--end-of-options", &name]) {
            Ok(out) if out.ok => WriteResult::ok(
                format!("Switched to {name} (snapshot {}).", short_backup(&backup)),
                Some(backup),
            ),
            // dirty-tree: "Your local changes ... would be overwritten by checkout"
            // (or the untracked-collision sibling) -> classify so the frontend
            // can offer the dirty-tree resolution chooser instead of a plain
            // toast; every OTHER refusal still comes back as a plain error.
            Ok(out) => classify_switch_failure(&out),
            Err(e) => WriteResult::err(e),
        }
    })
    .await
}

/// Copy selected files from `branch` into the working tree WITHOUT switching
/// branches or touching the index.
///
/// This is `git restore --source=<branch> --worktree -- <paths>` plus explicit
/// removal for paths that exist in HEAD but not in the source branch (which
/// `git restore` cannot express: a missing source path is a pathspec error, not
/// a delete). The operation is intentionally worktree-only and leaves every
/// change UNSTAGED, so the normal staging panel remains the place where the
/// user reviews and commits what they took.
///
/// No Safety Manager snapshot: a snapshot pins committed history, and this
/// command changes no ref or commit. The modal warns that uncommitted edits to
/// the selected paths are overwritten — the same consent boundary as
/// `discard_file`, which likewise has no committed state to back up.
///
/// `files` is intersected with a freshly recomputed delta from HEAD to the
/// branch, so a forged/stale path can never escape the set the picker showed.
/// Paths that vanished from the delta (e.g. the branch moved while the modal
/// was open) are silently skipped; failing every other selected path over one
/// stale row would be worse.
///
/// JS: `commands.checkoutFilesFromBranch(path, branch, files)`.
#[tauri::command]
#[specta::specta]
pub async fn checkout_files_from_branch(path: String, branch: String, files: Vec<String>) -> WriteResult {
    crate::blocking::run_blocking(move || checkout_files_from_branch_inner(&path, &branch, &files)).await
}

/// Pure core, `pub` for the integration suite.
pub fn checkout_files_from_branch_inner(path: &str, branch: &str, files: &[String]) -> WriteResult {
    if let Err(e) = validate_revision(branch) {
        return WriteResult::err(e);
    }
    if files.is_empty() {
        return WriteResult::err(ierr("err_workdir.no_files_selected"));
    }
    let repo = match open_repo(path) {
        Ok(r) => r,
        Err(w) => return w,
    };
    let (_, delta, _) = match branch_file_delta(&repo, branch) {
        Ok(d) => d,
        Err(e) => return WriteResult::err(e),
    };
    let allowed: std::collections::HashMap<&str, &str> =
        delta.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();

    let mut restore: Vec<&str> = Vec::new();
    let mut remove: Vec<&str> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in files {
        let p = raw.trim();
        let Some(status) = allowed.get(p) else { continue };
        if !seen.insert(p) {
            continue;
        }
        if *status == "D" {
            remove.push(p);
        } else {
            restore.push(p);
        }
    }
    if restore.is_empty() && remove.is_empty() {
        return WriteResult::err(ierr("err_workdir.no_matching_files"));
    }

    if !restore.is_empty() {
        // `:(literal)` is essential: a real filename may contain `*`, `?` or
        // `[...]`, and `--` alone does NOT disable pathspec glob magic (see
        // workdir.rs's `literal_pathspec` doc). `--end-of-options` is not
        // needed for `--source=<validated rev>` and would sit on the wrong
        // side of `--` for the pathspecs anyway.
        let mut args: Vec<String> = vec![
            "restore".into(),
            format!("--source={branch}"),
            "--worktree".into(),
            "--".into(),
        ];
        args.extend(restore.iter().map(|p| format!(":(literal){p}")));
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        match run_git(path, &arg_refs) {
            Ok(out) if out.ok => {}
            Ok(out) => return WriteResult::err(git_error_message(&out)),
            Err(e) => return WriteResult::err(e),
        }
    }

    if !remove.is_empty() {
        let workdir = match repo.workdir() {
            Some(w) => w.to_path_buf(),
            None => return WriteResult::err(ierr("err_misc.cannot_open_repo")),
        };
        let mut failed: Vec<String> = Vec::new();
        for p in &remove {
            // The path came from a git tree, so it is repo-relative by
            // construction; refuse anything that could still escape the
            // worktree if that invariant is ever broken.
            let rel = std::path::Path::new(p);
            if rel.is_absolute() || rel.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
                failed.push(format!("{p}: unsafe path"));
                continue;
            }
            match std::fs::remove_file(workdir.join(rel)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {} // already gone
                Err(e) => failed.push(format!("{p}: {e}")),
            }
        }
        if !failed.is_empty() {
            return WriteResult::err(ierrp(
                "err_workdir.restored_but_remove_failed",
                &[("count", &restore.len().to_string()), ("detail", &failed.join("; "))],
            ));
        }
    }

    let n = restore.len() + remove.len();
    WriteResult::ok(format!("Restored {n} file(s) from {branch}."), None)
}

/// Reset the current HEAD (and, when on a branch, that branch ref) to `target`,
/// with `mode` one of `"soft" | "mixed" | "hard"`:
/// - soft:  move HEAD only; index AND working tree untouched.
/// - mixed: move HEAD + reset the index; working-tree files kept (git default).
/// - hard:  move HEAD + reset the index AND overwrite the working tree —
///          DISCARDS every staged/unstaged change.
///
/// Snapshots the current HEAD commit FIRST (Safety Manager), so the branch's
/// PREVIOUS position is always recoverable via Undo — even a hard reset can be
/// walked back to the commit you were on. IMPORTANT: that snapshot pins
/// *committed history only*, NOT the working tree (identical to `undo`/reflog
/// `restore`, which for exactly this reason refuse on a dirty tree) — so a
/// `hard` reset's discarded UNCOMMITTED changes have no in-app recovery path.
/// The frontend's typed-confirm warning (resethead.svelte.ts) spells that out
/// before this is ever reached; the danger of losing uncommitted work is a
/// user-consented, deliberately-armed action here, mirroring the existing
/// `reset_branch_to_upstream`'s own "snapshot the tip, then `reset --hard`"
/// contract.
///
/// `target` is resolved to a real commit up front (via git2 revparse — accepts
/// a full/abbreviated sha, a ref like `origin/main`, or `HEAD~2`) so a bad
/// hash fails cleanly BEFORE any snapshot/mutation, and the resolved short sha
/// can go in the success message. The mutation itself passes the resolved full
/// sha through `--end-of-options` (same hardening as every sibling here).
/// JS call: `invoke("reset_head_to_commit", { path, target, mode })`.
#[tauri::command]
#[specta::specta]
pub async fn reset_head_to_commit(path: String, target: String, mode: String) -> WriteResult {
    crate::blocking::run_blocking(move || {
        if let Err(e) = validate_revision(&target) {
            return WriteResult::err(e);
        }
        let flag = match mode.as_str() {
            "soft" => "--soft",
            "mixed" => "--mixed",
            "hard" => "--hard",
            other => return WriteResult::err(ierrp("err_workdir.unknown_reset_mode", &[("mode", &format!("{other:?}"))])),
        };
        let repo = match open_repo(&path) {
            Ok(r) => r,
            Err(w) => return w,
        };
        // Resolve to a concrete commit BEFORE snapshotting or mutating, so a bad
        // hash/ref never leaves a snapshot behind and the message can name the
        // real short sha. `peel_to_commit` follows annotated tags/refs down to a
        // commit; anything that isn't a commit-ish fails here.
        let resolved = match repo.revparse_single(&target).and_then(|o| o.peel_to_commit()) {
            Ok(c) => c.id().to_string(),
            Err(e) => {
                return WriteResult::err(ierrp(
                    "err_workdir.cannot_resolve_to_commit",
                    &[("target", &format!("{target:?}")), ("detail", e.message())],
                ))
            }
        };
        let short: String = resolved.chars().take(7).collect();
        // Snapshot FIRST — never move HEAD without a backup of where it was.
        let backup = match take_snapshot(&repo) {
            Ok(b) => b,
            Err(e) => return WriteResult::err(ierrp("err_workdir.safety_snapshot_failed", &[("detail", &e)])),
        };
        match run_git(&path, &["reset", flag, "--end-of-options", &resolved]) {
            Ok(out) if out.ok => WriteResult::ok(
                format!("Reset HEAD to {short} ({mode}, snapshot {}).", short_backup(&backup)),
                Some(backup),
            ),
            Ok(out) => WriteResult::err(git_error_message(&out)),
            Err(e) => WriteResult::err(e),
        }
    })
    .await
}

/// Force-switch to `name` (optionally creating it from `start_point`,
/// mirroring `create_branch`'s own shape — needed for the sidebar's
/// `checkoutRemote`'s "new local branch tracking a remote" path), discarding
/// every local modification/untracked file in the way. This is the "Force
/// switch, discarding my changes" mode of backlog #34's dirty-tree
/// resolution chooser — the frontend must only ever call this AFTER a plain
/// `checkout`/`create_branch` attempt came back with `conflicting_files`
/// non-empty, and after showing the user that exact colliding-file list (this
/// command does not repeat it — see below).
///
/// `git switch --force` (`-f`) is the flag used, NOT `--discard-changes`:
/// EMPIRICALLY VERIFIED (see design notes) that `--discard-changes` discards
/// dirty *tracked* files fine but refuses OUTRIGHT the instant ANY untracked
/// file collides ("error: Untracked working tree file '<path>' would be
/// overwritten by merge.", exit 128, nothing touched) — so it cannot back
/// this mode's promise for the (very common) untracked-collision shape.
///
/// BLAST RADIUS — CORRECTED after an adversarial review found the first
/// draft of this comment wrong: `--force` discards every collision shape
/// (modified-tracked, staged, deleted+recreated, untracked), but for
/// TRACKED/staged content it is NOT scoped to the colliding paths alone —
/// empirically re-verified TWICE (isolated repro + a combined-dirty-shapes
/// repro) that it reverts EVERY uncommitted tracked/staged change anywhere
/// in the working tree to the target commit, including files that had
/// nothing to do with the original checkout refusal (a freshly `git add`-ed
/// file with no prior history is deleted outright). `--discard-changes` has
/// the identical scope, so this is a real property of `git switch`'s force
/// semantics, not a wrong-flag pick — there is no `git switch` mode that
/// discards only the colliding paths. Only UNTRACKED files are scoped (a
/// non-colliding untracked file survives untouched, verified) — tracked
/// content is not. This means the frontend's confirmation copy MUST warn
/// about the user's ENTIRE current uncommitted tracked/staged state, never
/// just the originally-colliding file list this command doesn't repeat.
/// `--force` does all of this completely SILENTLY (exit 0,
/// `Switched to branch 'x'`, no listing of what was clobbered).
///
/// Genuinely irreversible: this discards UNCOMMITTED content with no ref the
/// Safety Manager could ever pin it under (mirrors `discard_file`'s own
/// reasoning) — and, unlike the "stash, switch, (re)leave stashed" modes
/// (both stash-backed and fully recoverable), this deliberately writes no
/// backup of its own for the discarded content either: giving it one would
/// blur the three-tier distinction between "recoverable" and "genuinely
/// final" this feature is built around (mirrors Force Push's "override"
/// variant's own no-net-cast philosophy).
///
/// Still snapshots HEAD first, like every command in this module — NOT to
/// protect the discarded content (it can't), but for the same reason plain
/// `checkout` does: so Undo can put HEAD back on the PREVIOUS branch.
/// JS: `invoke("checkout_discard", { path, name, startPoint })`.
#[tauri::command]
#[specta::specta]
pub async fn checkout_discard(path: String, name: String, start_point: Option<String>) -> WriteResult {
    crate::blocking::run_blocking(move || {
        if let Err(e) = validate_branch_name(&name) {
            return WriteResult::err(e);
        }
        if let Some(sp) = &start_point {
            if let Err(e) = validate_revision(sp) {
                return WriteResult::err(e);
            }
        }
        let repo = match open_repo(&path) {
            Ok(r) => r,
            Err(w) => return w,
        };
        let backup = match take_snapshot(&repo) {
            Ok(b) => b,
            Err(e) => return WriteResult::err(ierrp("err_workdir.safety_snapshot_failed", &[("detail", &e)])),
        };

        // -c takes <name> as its value; --end-of-options AFTER it still guards <start>.
        let mut args: Vec<&str> = if start_point.is_some() {
            vec!["switch", "--force", "-c", &name, "--end-of-options"]
        } else {
            vec!["switch", "--force", "--end-of-options", &name]
        };
        if let Some(sp) = &start_point {
            args.push(sp.as_str());
        }

        match run_git(&path, &args) {
            Ok(out) if out.ok => WriteResult::ok(
                format!(
                    "Force-switched to {name}, discarding local changes (snapshot {}).",
                    short_backup(&backup)
                ),
                Some(backup),
            ),
            Ok(out) => WriteResult::err(git_error_message(&out)),
            Err(e) => WriteResult::err(e),
        }
    })
    .await
}

/// Delete a branch. Refuses the current branch. `force=false` uses `git branch
/// -d` (refuses an unmerged branch -> surfaced as `ok:false`); `force=true` uses
/// `-D`. The deleted tip sha is included in the success message since M2a Undo
/// restores HEAD only (full-repo ref restore comes later).
/// JS call: `invoke("delete_branch", { path, name, force })`.
#[tauri::command]
#[specta::specta]
pub async fn delete_branch(path: String, name: String, force: bool) -> WriteResult {
    crate::blocking::run_blocking(move || {
        if let Err(e) = validate_branch_name(&name) {
            return WriteResult::err(e);
        }
        let repo = match open_repo(&path) {
            Ok(r) => r,
            Err(w) => return w,
        };

        // Refuse to delete the checked-out branch (friendlier than git's worktree error).
        if let Ok(head) = repo.head() {
            if head.is_branch() && head.shorthand() == Some(name.as_str()) {
                return WriteResult::err(ierrp("err_workdir.cannot_delete_current_branch", &[("name", &name)]));
            }
        }

        // Capture the tip before deletion so the message can tell the user how to recreate it.
        let tip = repo
            .find_branch(&name, BranchType::Local)
            .ok()
            .and_then(|b| b.get().peel_to_commit().ok())
            .map(|c| c.id().to_string());
        let tip7 = tip.as_deref().map(|s| &s[..7.min(s.len())]);

        let backup = match take_snapshot(&repo) {
            Ok(b) => b,
            Err(e) => return WriteResult::err(ierrp("err_workdir.safety_snapshot_failed", &[("detail", &e)])),
        };
        // Keep the deleted branch's commits reachable & recoverable (best-effort;
        // pinned under refs/gitgui/deleted/* so it is never an undo target).
        if let Some(oid) = tip.as_deref().and_then(|s| git2::Oid::from_str(s).ok()) {
            let _ = crate::safety::pin_deleted_tip(&repo, oid, &name);
        }

        let flag = if force { "-D" } else { "-d" };
        match run_git(&path, &["branch", flag, "--end-of-options", &name]) {
            Ok(out) if out.ok => {
                let msg = match tip7 {
                    Some(t) => format!("Deleted branch {name} (was {t}). Recreate it with New branch → {t}."),
                    None => format!("Deleted branch {name}."),
                };
                WriteResult::ok(msg, Some(backup))
            }
            // -d on an unmerged branch: "the branch '<name>' is not fully merged"
            Ok(out) => WriteResult::err(git_error_message(&out)),
            Err(e) => WriteResult::err(e),
        }
    })
    .await
}

/// Rename a branch. Uses `git branch -m` (NOT `-M`), so it refuses to clobber an
/// existing target. Works on the current branch (git updates the HEAD symref).
/// JS call: `invoke("rename_branch", { path, from, to })`.
#[tauri::command]
#[specta::specta]
pub async fn rename_branch(path: String, from: String, to: String) -> WriteResult {
    crate::blocking::run_blocking(move || {
        if let Err(e) = validate_branch_name(&from) {
            return WriteResult::err(e);
        }
        if let Err(e) = validate_branch_name(&to) {
            return WriteResult::err(e);
        }
        let repo = match open_repo(&path) {
            Ok(r) => r,
            Err(w) => return w,
        };
        let backup = match take_snapshot(&repo) {
            Ok(b) => b,
            Err(e) => return WriteResult::err(ierrp("err_workdir.safety_snapshot_failed", &[("detail", &e)])),
        };

        // git branch -m --end-of-options <from> <to>
        match run_git(&path, &["branch", "-m", "--end-of-options", &from, &to]) {
            Ok(out) if out.ok => WriteResult::ok(
                format!("Renamed {from} → {to} (snapshot {}).", short_backup(&backup)),
                Some(backup),
            ),
            // e.g. "a branch named '<to>' already exists"
            Ok(out) => WriteResult::err(git_error_message(&out)),
            Err(e) => WriteResult::err(e),
        }
    })
    .await
}
