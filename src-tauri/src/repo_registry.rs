//! App-level tracked-repository registry for the multi-repo dashboard
//! (backlog #11) — a single small JSON file under Tauri's own
//! `app_config_dir()`, NOT a per-repo `<git-dir>/gitgui/` file (see safety.rs's
//! own convention): this list exists specifically to track repos the user is
//! NOT currently inside, so there's no "current repo" git-dir to hang it off.
//! Rust owns the read/write (plain `std::fs` + `serde_json`) — matches this
//! codebase's "Rust does real file I/O" philosophy rather than adding
//! `@tauri-apps/plugin-store`, a dependency this app has never taken.
//!
//! Every command returns the WHOLE updated list, not just ok/err — so the
//! frontend never needs a second round-trip after a mutation to re-render.
//!
//! Testability: the actual load/save logic ([`load_from`]/[`save_to`]) takes a
//! plain `&Path` to the JSON file, not an `AppHandle` — so the integration
//! suite (`tests/repo_registry.rs`) can exercise the real persistence code
//! against a `tempfile`-style throwaway directory without needing a real Tauri
//! runtime, mirroring how `watch.rs`/`git_bisect.rs` split an AppHandle-taking
//! `#[tauri::command]` wrapper from a plain, directly-testable inner fn. The
//! `#[tauri::command]`s below are the only things that touch `AppHandle`.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Wry};

use crate::i18n_err::ierrp;

const FILE_NAME: &str = "tracked_repos.json";
const SCHEMA_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackedRepo {
    pub path: String,
    /// Unix seconds this repo was last OPENED through this app (via
    /// `openRepo()` — see legacy/main.ts). `None` for a repo added only via
    /// the dashboard's manual "+ Add repository…" picker and never actually
    /// opened. Drives the dashboard's most-recently-used ordering.
    pub last_opened_at: Option<i64>,
    /// Whether the one-time Repository Summary auto-show (see
    /// `claim_repo_summary_first_open`) has already fired for this path.
    /// `#[serde(default)]` is REQUIRED, not stylistic: this field was added
    /// after `tracked_repos.json` was already a persisted, versioned file —
    /// without a default, every existing user's file (lacking this key)
    /// would fail to deserialize and trip `load_from`'s corrupt-file-
    /// recovery path, silently emptying their whole tracked list on
    /// upgrade. `false` is exactly the right meaning for a pre-existing
    /// entry ("not yet shown") — it naturally arms one harmless future
    /// auto-show, never data loss.
    #[serde(default)]
    pub repo_summary_shown: bool,
    /// Persisted branch-visibility filter for this repo's commit graph — see
    /// `VisibleBranches`'s own doc comment. `#[serde(default)]` for the same
    /// backward-compatibility reason as `repo_summary_shown` above: an
    /// already-persisted file predating this field must still deserialize.
    /// `None` means "no filter, show every branch" (today's behavior).
    #[serde(default)]
    pub visible_local_branches: Option<Vec<String>>,
    #[serde(default)]
    pub visible_remote_branches: Option<Vec<String>>,
    /// Whether the sidebar's "Auto" branch-visibility mode is on for this
    /// repo — when true, `visible_local_branches` is periodically
    /// RECOMPUTED and overwritten by the frontend (current branch + any
    /// branch with unpushed or unmerged-into-default commits), not manually
    /// curated. `#[serde(default)]` for the same backward-compatibility
    /// reason as `visible_local_branches` above.
    #[serde(default)]
    pub auto_branch_visibility: bool,
    /// Pinned branches, as FULL ref names (`refs/heads/…` / `refs/remotes/…`),
    /// in the user's order. `#[serde(default)]`: older files lack the key.
    #[serde(default)]
    pub pinned_branches: Vec<String>,
    /// Whether the graph is focused on the pinned branches (and folds the rest).
    #[serde(default)]
    pub focus_pinned: bool,
}

/// A repo's branch-visibility filter, as read by `commands::load_graph`
/// (transparently, on every load) and written by the sidebar's own branch
/// checkboxes. `local`/`remote` are INDEPENDENT: each is its own `None`
/// ("no filter for this kind — show every branch of it") or `Some`
/// (filtering active for this kind — an empty `Vec` legitimately means
/// "none of this kind", never confused with "no filter" the way an empty
/// `Vec` alone would be). Filtering local branches while leaving every
/// remote fully visible (or vice versa) is a normal, expected combination —
/// see `git_read::read_repo`'s own doc comment for exactly how each side is
/// applied to the revwalk independently.
#[derive(Serialize, Deserialize, Clone, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VisibleBranches {
    pub local: Option<Vec<String>>,
    pub remote: Option<Vec<String>>,
    /// See `TrackedRepo::auto_branch_visibility`'s own doc comment.
    pub auto: bool,
}

/// Plain helper (not a `#[tauri::command]`) — shared by `get_visible_branches`
/// below AND by `commands::load_graph`, which calls this directly to apply
/// the filter transparently on every graph load. An untracked repo (no row
/// in the registry yet) resolves to `{local: None, remote: None}` — same
/// "no filter" meaning as an explicitly-tracked repo that's never set one.
pub fn visible_branches_for(app: &AppHandle<Wry>, path: &str) -> Result<VisibleBranches, String> {
    let registry = registry_path(app)?;
    let norm = normalize(path);
    let repos = load_from(&registry)?;
    let row = repos.iter().find(|r| r.path == norm);
    Ok(VisibleBranches {
        local: row.and_then(|r| r.visible_local_branches.clone()),
        remote: row.and_then(|r| r.visible_remote_branches.clone()),
        auto: row.map(|r| r.auto_branch_visibility).unwrap_or(false),
    })
}

#[derive(Serialize, Deserialize)]
struct RegistryFile {
    version: u32,
    repos: Vec<TrackedRepo>,
}

/// Pinned refs plus the focus flag, as read by the sidebar.
#[derive(Serialize, Clone, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PinnedState {
    pub refs: Vec<String>,
    pub focus: bool,
}

/// What a graph walk should include: the `local`/`remote` branch filters
/// (same `None` = no filter semantics as `VisibleBranches`) and whether
/// non-scoped commits should be folded.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GraphScope {
    pub local: Option<Vec<String>>,
    pub remote: Option<Vec<String>>,
    pub fold: bool,
}

/// Pure: focus off keeps today's eye-toggle filter; focus on scopes the walk
/// to the pins (an empty side is `Some(vec![])`, never `None`) and folds.
pub fn graph_scope_from(row: Option<&TrackedRepo>) -> GraphScope {
    match row {
        Some(r) if r.focus_pinned => GraphScope {
            local: Some(r.pinned_branches.iter().filter_map(|p| p.strip_prefix("refs/heads/")).map(String::from).collect()),
            remote: Some(r.pinned_branches.iter().filter_map(|p| p.strip_prefix("refs/remotes/")).map(String::from).collect()),
            fold: true,
        },
        Some(r) => GraphScope {
            local: r.visible_local_branches.clone(),
            remote: r.visible_remote_branches.clone(),
            fold: false,
        },
        None => GraphScope::default(),
    }
}

/// Plain helper shared by the graph commands; an untracked repo has no scope.
pub fn graph_scope_for(app: &AppHandle<Wry>, path: &str) -> Result<GraphScope, String> {
    let registry = registry_path(app)?;
    let norm = normalize(path);
    let repos = load_from(&registry)?;
    Ok(graph_scope_from(repos.iter().find(|r| r.path == norm)))
}

/// Dedups (keeping first-seen order) and rejects anything that isn't a branch ref.
pub fn clean_pins(refs: Vec<String>) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::with_capacity(refs.len());
    for r in refs {
        if !(r.starts_with("refs/heads/") || r.starts_with("refs/remotes/")) {
            return Err(ierrp("err_repo.pin_not_a_branch", &[("ref", &r)]));
        }
        if !out.contains(&r) {
            out.push(r);
        }
    }
    Ok(out)
}

fn registry_path(app: &AppHandle<Wry>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| ierrp("err_repo.could_not_resolve_config_dir", &[("detail", &e.to_string())]))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| ierrp("err_repo.could_not_create_config_dir", &[("detail", &e.to_string())]))?;
    Ok(dir.join(FILE_NAME))
}

/// Read the registry file at `path`. Missing file => empty list (first run),
/// never an error.
///
/// A malformed/corrupt file does NOT hard-lock the user out of the
/// dashboard forever (an adversarial review found the original version did:
/// every command — including Add/Remove — called this first, so a corrupt
/// file meant total lockout until manual file surgery). Instead: the corrupt
/// file is renamed aside to `tracked_repos.json.corrupt-<unix-seconds>`
/// (best-effort — if even that fails, e.g. a read-only directory, we still
/// proceed rather than compounding one failure into a second one) and an
/// empty list is returned, exactly like a first run. Nothing is silently
/// DESTROYED — the corrupt bytes survive on disk under the backup name for
/// forensics/manual recovery — but the app is never permanently locked out
/// by it, matching this codebase's consistent "never destroy without a net,
/// but never let a rare failure brick the feature either" ethos (see e.g.
/// filter_repo.rs's own pre-rewrite backup).
///
/// `pub` (not private) so the integration suite (`tests/repo_registry.rs`) can
/// drive the real persistence logic directly against a throwaway temp file,
/// exactly like `watch.rs`'s `pub fn start_watching`/`git_bisect.rs`'s
/// `pub fn run_bisect` are exposed for the same reason: a plain integration
/// test has no real `AppHandle` to hand the `#[tauri::command]` wrapper.
pub fn load_from(path: &Path) -> Result<Vec<TrackedRepo>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => {
            return Err(ierrp(
                "err_repo.could_not_read",
                &[("path", &path.display().to_string()), ("detail", &e.to_string())],
            ))
        }
    };
    match serde_json::from_str::<RegistryFile>(&text) {
        Ok(file) => Ok(migrate_verbatim_paths(file.repos)),
        Err(_) => {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let backup = path.with_file_name(format!(
                "{}.corrupt-{now}",
                path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| FILE_NAME.to_string())
            ));
            let _ = std::fs::rename(path, &backup); // best-effort; proceed regardless
            Ok(Vec::new())
        }
    }
}

/// Entries written before the #42 fix carry the extended-length spelling
/// `normalize` used to produce (`\\?\C:\...`), which no longer matches the plain
/// key it returns now — so without this an existing registry would track every
/// repo a second time on its next open, and each one's saved branch-visibility
/// filter would read as "never set". Strip on the way in so the old and new keys
/// agree immediately; the next `save_to` persists the migrated form, after which
/// this is a no-op.
///
/// The dedup is not hypothetical tidiness: a path that failed to canonicalize was
/// already stored plain, so one repo could legitimately hold BOTH spellings, and
/// stripping collapses them onto a single key. Keeps the more-recently-opened of
/// the two (`None` — added but never opened — loses to any real timestamp) and
/// leaves the file's existing order otherwise untouched.
fn migrate_verbatim_paths(repos: Vec<TrackedRepo>) -> Vec<TrackedRepo> {
    let mut out: Vec<TrackedRepo> = Vec::with_capacity(repos.len());
    for mut repo in repos {
        repo.path = crate::windows::strip_windows_verbatim_prefix(repo.path);
        match out.iter().position(|r| r.path == repo.path) {
            // `remove` + `insert` at the same index rather than push: collapsing
            // a pair must not move the repo in the file's existing order.
            Some(i) => {
                let kept = out.remove(i);
                out.insert(i, coalesce_duplicate(kept, repo));
            }
            None => out.push(repo),
        }
    }
    out
}

/// Collapse two rows that turned out to name the same repo.
///
/// This used to keep the more recently opened row WHOLE, which quietly threw
/// away everything the other row remembered. That is worse than it sounds: the
/// newer row is often the one that was added and barely used, while the older
/// spelling carries the branch filter the user actually curated. And since the
/// collapse happens once, automatically, on the upgrade that strips the
/// verbatim prefix — and the next `save_to` persists the result — whatever it
/// drops is dropped for good.
///
/// So recency decides ORDERING, and every other field comes from whichever row
/// actually has something to say.
fn coalesce_duplicate(a: TrackedRepo, b: TrackedRepo) -> TrackedRepo {
    let (newer, older) = if b.last_opened_at > a.last_opened_at { (b, a) } else { (a, b) };
    // Auto mode OWNS visible_local_branches — it recomputes and overwrites the
    // list — so the flag has to travel with whichever row supplies that list.
    // Reading the flag off the newer row while taking the older row's list
    // would leave the two describing different states.
    let local_from_newer = newer.visible_local_branches.is_some();
    TrackedRepo {
        path: newer.path,
        last_opened_at: newer.last_opened_at.or(older.last_opened_at),
        // Either row having shown it means the user has already seen it; `false`
        // would re-arm a one-time auto-show they dismissed.
        repo_summary_shown: newer.repo_summary_shown || older.repo_summary_shown,
        auto_branch_visibility: if local_from_newer { newer.auto_branch_visibility } else { older.auto_branch_visibility },
        // `None` means "no filter at all", not "an empty filter", so a newer row
        // that never had one must not erase the older row's.
        visible_local_branches: newer.visible_local_branches.or(older.visible_local_branches),
        visible_remote_branches: newer.visible_remote_branches.or(older.visible_remote_branches),
        // Pins and the focus flag describe one state, so they travel together
        // from whichever row actually has pins.
        focus_pinned: if newer.pinned_branches.is_empty() { older.focus_pinned } else { newer.focus_pinned },
        pinned_branches: if newer.pinned_branches.is_empty() { older.pinned_branches } else { newer.pinned_branches },
    }
}

/// Every registry read-modify-write in this file runs inside this
/// (add/remove/track-opened/claim/set-visible all take it for their FULL body).
///
/// It replaced a `OnceLock<Mutex<()>>`, and the reasoning that Mutex carried
/// was right: an adversarial review reproduced real data loss without any lock
/// at all — two concurrent writers (e.g. `openRepo()`'s fire-and-forget
/// `track_repo_opened` racing a dashboard Add/Remove click) each do an
/// unlocked load -> mutate -> save, and "last write wins" silently drops the
/// loser's change.
///
/// What was wrong was the SCOPE. A Mutex is process-wide, and every GitCat
/// window is a separate OS process (`windows.rs`'s own module doc), so it
/// never covered the case its own example describes: two WINDOWS. See
/// `registry_lock`'s module doc for what replaced it, and why the lock lives
/// in a sidecar file rather than on the registry itself. The poisoned-lock
/// recovery that used to be here went with it — an OS advisory lock has no
/// poisoned state, because the kernel releases it when its holder dies,
/// however it dies.
///
/// `pub` so `tests/registry_lock.rs` can drive the real thing from separate
/// child processes, which is the only place this bug was ever visible.
pub fn with_registry_lock<T>(registry: &Path, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    crate::registry_lock::with_registry_lock(registry, "err_repo.could_not_lock", f)
}

/// `pub` for the same integration-testability reason as [`load_from`].
/// Writes via a same-directory temp file + atomic rename (never a direct
/// in-place `fs::write`) so a crash/power-loss mid-write can never leave a
/// half-written, corrupt `tracked_repos.json` behind — the file on disk is
/// always either the fully-old or fully-new content, never a partial mix.
pub fn save_to(path: &Path, repos: &[TrackedRepo]) -> Result<(), String> {
    let file = RegistryFile { version: SCHEMA_VERSION, repos: repos.to_vec() };
    let json = serde_json::to_string_pretty(&file)
        .map_err(|e| ierrp("err_repo.could_not_serialize", &[("detail", &e.to_string())]))?;
    let mut tmp_name = path.as_os_str().to_os_string();
    tmp_name.push(".tmp");
    let tmp_path = PathBuf::from(tmp_name);
    std::fs::write(&tmp_path, &json)
        .map_err(|e| ierrp("err_repo.could_not_write", &[("path", &tmp_path.display().to_string()), ("detail", &e.to_string())]))?;
    std::fs::rename(&tmp_path, path)
        .map_err(|e| ierrp("err_repo.could_not_finalize", &[("path", &path.display().to_string()), ("detail", &e.to_string())]))
}

/// Best-effort canonicalization so the SAME repo (reached via the native
/// picker vs. a symlinked path vs. a relative cwd) is never tracked twice
/// under two different string spellings. Falls back to the raw string
/// unchanged when the path doesn't currently resolve (a moved/deleted repo
/// must still be a valid dedup/remove key — a dashboard row for an invalid
/// path must be shown clearly, not silently dropped from the list).
///
/// `pub` for the same integration-testability reason as [`load_from`].
pub fn normalize(path: &str) -> String {
    let canon = std::fs::canonicalize(path)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| path.to_string());
    // #42: on Windows `canonicalize` always hands back an extended-length
    // "verbatim" path (`\\?\C:\...`, or `\\?\UNC\...` for a share). That prefix
    // is valid for the Win32 file APIs and almost nothing else: cmd.exe reads it
    // as a UNC path, refuses to use it as a working directory, and falls back to
    // `C:\Windows` — so the built-in terminal opened somewhere else entirely for
    // every repo reached through the Dashboard, which is the only way a repo's
    // path comes from here. The same string is what the UI shows and what
    // `wsl::wsl_target` has to parse. Store the ordinary form instead; see
    // `windows::strip_windows_verbatim_prefix`.
    crate::windows::strip_windows_verbatim_prefix(canon)
}

/// Most-recently-opened first (`last_opened_at` descending). A repo that's
/// only ever been manually added via "+ Add repository…" and never actually
/// opened (`None`) sorts after every repo that HAS been opened — there's no
/// "used" timestamp to rank it by. `sort_by` (stable), not
/// `sort_unstable_by`: two repos tied on the same timestamp (or both `None`)
/// keep their existing relative order instead of shuffling on every refresh.
///
/// Applied at each command's own return point below, NOT inside `load_from`
/// — `load_from`/`save_to` are the pure persistence layer (see this module's
/// own doc comment on why they're `pub` and directly integration-tested
/// against a raw `&Path`); ordering for display is a presentation concern of
/// the `#[tauri::command]` API surface, not the on-disk file, which stays in
/// natural insertion order.
///
/// `pub` for the same integration-testability reason as [`load_from`]/
/// [`save_to`]/[`normalize`] — a plain integration test has no real
/// `AppHandle` to call `list_tracked_repos`/etc. through directly.
pub fn sort_by_recency(mut repos: Vec<TrackedRepo>) -> Vec<TrackedRepo> {
    repos.sort_by(|x, y| y.last_opened_at.cmp(&x.last_opened_at));
    repos
}

/// JS: `commands.listTrackedRepos()`.
#[tauri::command]
#[specta::specta]
pub fn list_tracked_repos(app: AppHandle<Wry>) -> Result<Vec<TrackedRepo>, String> {
    Ok(sort_by_recency(load_from(&registry_path(&app)?)?))
}

/// Manual "+ Add repository…" (dashboard). No-ops (doesn't duplicate) if
/// already tracked. JS: `commands.addTrackedRepo(path)`.
#[tauri::command]
#[specta::specta]
pub async fn add_tracked_repo(app: AppHandle<Wry>, path: String) -> Result<Vec<TrackedRepo>, String> {
    crate::blocking::run_blocking(move || {
        let registry = registry_path(&app)?;
        let repos = with_registry_lock(&registry, || {
            let norm = normalize(&path);
            let mut repos = load_from(&registry)?;
            if !repos.iter().any(|r| r.path == norm) {
                repos.push(TrackedRepo {
                    path: norm,
                    last_opened_at: None,
                    repo_summary_shown: false,
                    visible_local_branches: None,
                    visible_remote_branches: None,
                    auto_branch_visibility: false,
                    pinned_branches: vec![],
                    focus_pinned: false,
                });
                save_to(&registry, &repos)?;
            }
            Ok(repos)
        })?;
        Ok(sort_by_recency(repos))
    })
    .await
}

/// Dashboard row's "Remove from list" — removes from the TRACKED LIST only,
/// never touches anything on disk. JS: `commands.removeTrackedRepo(path)`.
#[tauri::command]
#[specta::specta]
pub async fn remove_tracked_repo(app: AppHandle<Wry>, path: String) -> Result<Vec<TrackedRepo>, String> {
    crate::blocking::run_blocking(move || {
        let registry = registry_path(&app)?;
        let repos = with_registry_lock(&registry, || {
            let norm = normalize(&path);
            let mut repos = load_from(&registry)?;
            repos.retain(|r| r.path != norm);
            save_to(&registry, &repos)?;
            Ok(repos)
        })?;
        Ok(sort_by_recency(repos))
    })
    .await
}

/// Fire-and-forget hook called from `openRepo()`'s success path
/// (legacy/main.ts) — auto-tracks whichever repo was just opened AND bumps it
/// to "most recently opened". Upserts: adds if new, else updates
/// `last_opened_at` in place. JS: `commands.trackRepoOpened(path)`.
#[tauri::command]
#[specta::specta]
pub async fn track_repo_opened(app: AppHandle<Wry>, path: String) -> Result<Vec<TrackedRepo>, String> {
    crate::blocking::run_blocking(move || {
        let registry = registry_path(&app)?;
        let repos = with_registry_lock(&registry, || {
            let norm = normalize(&path);
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let mut repos = load_from(&registry)?;
            match repos.iter_mut().find(|r| r.path == norm) {
                Some(r) => r.last_opened_at = Some(now),
                None => repos.push(TrackedRepo {
                    path: norm,
                    last_opened_at: Some(now),
                    repo_summary_shown: false,
                    visible_local_branches: None,
                    visible_remote_branches: None,
                    auto_branch_visibility: false,
                    pinned_branches: vec![],
                    focus_pinned: false,
                }),
            }
            save_to(&registry, &repos)?;
            Ok(repos)
        })?;
        Ok(sort_by_recency(repos))
    })
    .await
}

/// Atomically checks-and-marks whether `path`'s one-time auto-shown
/// Repository Summary has already fired. `Ok(true)` only the FIRST time
/// ever called for a given (normalized) path — the caller should show it
/// now; the flag is set in this same lock-guarded step so a race (e.g. two
/// windows opening the same repo at once) can never double-claim. `Ok(false)`
/// on every later call.
///
/// Independently upserts (same defensive shape as `track_repo_opened`)
/// rather than assuming that sibling call already ran for this path.
///
/// Deliberately does NOT return the whole tracked list, unlike every other
/// mutation in this file (that convention exists so the dashboard can
/// re-render without a second round trip) — this command's only caller
/// (`openRepo()`'s success path) has no use for the list, just this one
/// boolean.
///
/// Deliberately git-unaware (a pure registry check, same boundary this
/// module already holds — see the module doc's "the registry itself is
/// just a list of strings" framing): opening a genuinely empty/unborn repo
/// still consumes the claim without the Repository Summary ever actually
/// showing anything meaningful. Accepted trade-off — the feature stays
/// fully reachable on demand via Tools/⌘K regardless.
///
/// JS: `commands.claimRepoSummaryFirstOpen(path)`.
#[tauri::command]
#[specta::specta]
pub async fn claim_repo_summary_first_open(app: AppHandle<Wry>, path: String) -> Result<bool, String> {
    crate::blocking::run_blocking(move || {
        let registry = registry_path(&app)?;
        with_registry_lock(&registry, || {
            let norm = normalize(&path);
            let mut repos = load_from(&registry)?;
            if repos.iter().any(|r| r.path == norm && r.repo_summary_shown) {
                return Ok(false);
            }
            match repos.iter_mut().find(|r| r.path == norm) {
                Some(r) => r.repo_summary_shown = true,
                None => repos.push(TrackedRepo {
                    path: norm,
                    last_opened_at: None,
                    repo_summary_shown: true,
                    visible_local_branches: None,
                    visible_remote_branches: None,
                    auto_branch_visibility: false,
                    pinned_branches: vec![],
                    focus_pinned: false,
                }),
            }
            save_to(&registry, &repos)?;
            Ok(true)
        })
    })
    .await
}

/// JS: `commands.getVisibleBranches(path)`.
#[tauri::command]
#[specta::specta]
pub fn get_visible_branches(app: AppHandle<Wry>, path: String) -> Result<VisibleBranches, String> {
    visible_branches_for(&app, &path)
}

/// Independently upserts (same defensive shape as `track_repo_opened`/
/// `claim_repo_summary_first_open` — doesn't assume a row already exists for
/// this path). JS: `commands.setVisibleBranches(path, local, remote)`.
#[tauri::command]
#[specta::specta]
pub async fn set_visible_branches(
    app: AppHandle<Wry>,
    path: String,
    auto: bool,
    local: Option<Vec<String>>,
    remote: Option<Vec<String>>,
) -> Result<(), String> {
    crate::blocking::run_blocking(move || {
        let registry = registry_path(&app)?;
        with_registry_lock(&registry, || {
            let norm = normalize(&path);
            let mut repos = load_from(&registry)?;
            match repos.iter_mut().find(|r| r.path == norm) {
                Some(r) => {
                    r.visible_local_branches = local;
                    r.visible_remote_branches = remote;
                    r.auto_branch_visibility = auto;
                }
                None => repos.push(TrackedRepo {
                    path: norm,
                    last_opened_at: None,
                    repo_summary_shown: false,
                    visible_local_branches: local,
                    visible_remote_branches: remote,
                    auto_branch_visibility: auto,
                    pinned_branches: vec![],
                    focus_pinned: false,
                }),
            }
            save_to(&registry, &repos)
        })
    })
    .await
}

/// JS: `commands.getPinned(path)`.
#[tauri::command]
#[specta::specta]
pub fn get_pinned(app: AppHandle<Wry>, path: String) -> Result<PinnedState, String> {
    let registry = registry_path(&app)?;
    let norm = normalize(&path);
    let repos = load_from(&registry)?;
    Ok(repos
        .iter()
        .find(|r| r.path == norm)
        .map(|r| PinnedState { refs: r.pinned_branches.clone(), focus: r.focus_pinned })
        .unwrap_or_default())
}

fn upsert_row(app: &AppHandle<Wry>, path: &str, f: impl FnOnce(&mut TrackedRepo)) -> Result<(), String> {
    let registry = registry_path(app)?;
    with_registry_lock(&registry, || {
        let norm = normalize(path);
        let mut repos = load_from(&registry)?;
        let idx = match repos.iter().position(|r| r.path == norm) {
            Some(i) => i,
            None => {
                repos.push(TrackedRepo {
                    path: norm,
                    last_opened_at: None,
                    repo_summary_shown: false,
                    visible_local_branches: None,
                    visible_remote_branches: None,
                    auto_branch_visibility: false,
                    pinned_branches: vec![],
                    focus_pinned: false,
                });
                repos.len() - 1
            }
        };
        f(&mut repos[idx]);
        save_to(&registry, &repos)
    })
}

/// JS: `commands.setPinned(path, refs)`.
#[tauri::command]
#[specta::specta]
pub async fn set_pinned(app: AppHandle<Wry>, path: String, refs: Vec<String>) -> Result<(), String> {
    crate::blocking::run_blocking(move || {
        let refs = clean_pins(refs)?;
        upsert_row(&app, &path, |r| r.pinned_branches = refs)
    })
    .await
}

/// JS: `commands.setFocusPinned(path, on)`.
#[tauri::command]
#[specta::specta]
pub async fn set_focus_pinned(app: AppHandle<Wry>, path: String, on: bool) -> Result<(), String> {
    crate::blocking::run_blocking(move || upsert_row(&app, &path, |r| r.focus_pinned = on)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pinrow(pins: &[&str], focus: bool) -> TrackedRepo {
        TrackedRepo {
            path: "/r".into(),
            last_opened_at: None,
            repo_summary_shown: false,
            visible_local_branches: Some(vec!["vis".into()]),
            visible_remote_branches: None,
            auto_branch_visibility: false,
            pinned_branches: pins.iter().map(|s| s.to_string()).collect(),
            focus_pinned: focus,
        }
    }

    #[test]
    fn scope_without_focus_is_visible_branches() {
        let s = graph_scope_from(Some(&pinrow(&["refs/heads/main"], false)));
        assert_eq!(s, GraphScope { local: Some(vec!["vis".into()]), remote: None, fold: false });
        assert_eq!(graph_scope_from(None), GraphScope { local: None, remote: None, fold: false });
    }

    #[test]
    fn scope_with_focus_uses_pins_and_folds() {
        let s = graph_scope_from(Some(&pinrow(&["refs/heads/main", "refs/remotes/origin/dev"], true)));
        assert_eq!(s, GraphScope { local: Some(vec!["main".into()]), remote: Some(vec!["origin/dev".into()]), fold: true });
    }

    #[test]
    fn focus_with_no_remote_pins_is_some_empty() {
        let s = graph_scope_from(Some(&pinrow(&["refs/heads/main"], true)));
        assert_eq!(s.remote, Some(vec![]));
        let s = graph_scope_from(Some(&pinrow(&[], true)));
        assert_eq!((s.local, s.remote, s.fold), (Some(vec![]), Some(vec![]), true));
    }

    #[test]
    fn focus_does_not_touch_visible_branches() {
        let mut r = pinrow(&["refs/heads/main"], false);
        r.visible_local_branches = Some(vec!["a".into(), "b".into()]);
        let before = (r.visible_local_branches.clone(), r.visible_remote_branches.clone());
        r.focus_pinned = true;
        let _ = graph_scope_from(Some(&r));
        r.focus_pinned = false;
        assert_eq!(before, (r.visible_local_branches.clone(), r.visible_remote_branches.clone()));
        assert_eq!(graph_scope_from(Some(&r)).local, Some(vec!["a".into(), "b".into()]));
    }

    #[test]
    fn set_pinned_dedups_and_rejects_non_branch_refs() {
        let ok = clean_pins(vec!["refs/heads/b".into(), "refs/remotes/o/a".into(), "refs/heads/b".into()]).unwrap();
        assert_eq!(ok, vec!["refs/heads/b".to_string(), "refs/remotes/o/a".to_string()]);
        assert!(clean_pins(vec!["refs/heads/a".into(), "refs/tags/v1".into()]).is_err());
    }

    #[test]
    fn old_registry_file_loads_with_no_pins() {
        let json = r#"{"version":1,"repos":[{"path":"/x","lastOpenedAt":null,"repoSummaryShown":false}]}"#;
        let dir = std::env::temp_dir().join(format!("gitcat-pins-old-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("tracked_repos.json");
        std::fs::write(&f, json).unwrap();
        let repos = load_from(&f).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(repos.len(), 1);
        assert!(repos[0].pinned_branches.is_empty() && !repos[0].focus_pinned);
    }

    #[test]
    fn missing_file_loads_as_empty_not_an_error() {
        let dir = std::env::temp_dir().join(format!(
            "gitcat-registry-test-missing-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let path = dir.join("tracked_repos.json");
        assert!(!path.exists());
        let repos = load_from(&path).expect("missing file should load empty, not error");
        assert!(repos.is_empty());
    }

    #[test]
    fn corrupt_file_recovers_as_empty_and_backs_up_the_original_bytes() {
        let dir = std::env::temp_dir().join(format!(
            "gitcat-registry-test-corrupt-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tracked_repos.json");
        std::fs::write(&path, "not json at all").unwrap();
        let result = load_from(&path).expect("corrupt file should recover, not hard-error and lock out the dashboard");
        assert!(result.is_empty());
        assert!(!path.exists(), "the corrupt file must be renamed aside");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_registry_writers_never_lose_a_write() {
        // Regression test for a real data-loss bug an adversarial review
        // reproduced: unlocked load -> mutate -> save from multiple threads
        // let "last write wins" silently drop the loser's change. Spawns
        // several threads each adding its OWN distinct entry to the SAME
        // registry file, serialized through with_registry_lock exactly like
        // add_tracked_repo/remove_tracked_repo/track_repo_opened now do —
        // every single entry must survive. The cross-PROCESS version of this
        // — #60, the case threads cannot reach — is tests/registry_lock.rs.
        let dir = std::env::temp_dir().join(format!(
            "gitcat-registry-test-concurrent-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tracked_repos.json");

        const WRITERS: usize = 12;
        std::thread::scope(|scope| {
            for i in 0..WRITERS {
                let path = &path;
                scope.spawn(move || {
                    with_registry_lock(path, || {
                        let mut repos = load_from(path)?;
                        repos.push(TrackedRepo { path: format!("/repo/{i}"), last_opened_at: None, repo_summary_shown: false, visible_local_branches: None, visible_remote_branches: None , auto_branch_visibility: false, pinned_branches: vec![], focus_pinned: false });
                        save_to(path, &repos)
                    })
                    .expect("the locked read-modify-write should succeed");
                });
            }
        });

        let repos = load_from(&path).expect("final load should succeed");
        assert_eq!(repos.len(), WRITERS, "every concurrent writer's entry must survive, none silently lost");
        for i in 0..WRITERS {
            assert!(repos.iter().any(|r| r.path == format!("/repo/{i}")), "missing entry from writer {i}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = std::env::temp_dir().join(format!(
            "gitcat-registry-test-roundtrip-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tracked_repos.json");

        let repos = vec![
            TrackedRepo { path: "/tmp/repo-a".into(), last_opened_at: Some(1_720_000_000), repo_summary_shown: false, visible_local_branches: None, visible_remote_branches: None , auto_branch_visibility: false, pinned_branches: vec![], focus_pinned: false },
            TrackedRepo { path: "/tmp/repo-b".into(), last_opened_at: None, repo_summary_shown: true, visible_local_branches: None, visible_remote_branches: None , auto_branch_visibility: false, pinned_branches: vec![], focus_pinned: false },
        ];
        save_to(&path, &repos).expect("save_to failed");

        let loaded = load_from(&path).expect("load_from failed");
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].path, "/tmp/repo-a");
        assert_eq!(loaded[0].last_opened_at, Some(1_720_000_000));
        assert!(!loaded[0].repo_summary_shown);
        assert_eq!(loaded[1].path, "/tmp/repo-b");
        assert_eq!(loaded[1].last_opened_at, None);
        assert!(loaded[1].repo_summary_shown);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_json_without_repo_summary_shown_key_deserializes_with_default_false() {
        // Regression test: tracked_repos.json is an already-persisted file
        // from before this field existed. Without #[serde(default)] on
        // TrackedRepo::repo_summary_shown, a real user's existing file
        // (which looks exactly like this) would fail to deserialize and
        // trip load_from's corrupt-file-recovery path, silently wiping
        // their whole tracked-repos list on upgrade.
        let dir = std::env::temp_dir().join(format!(
            "gitcat-registry-test-legacy-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tracked_repos.json");
        std::fs::write(
            &path,
            r#"{"version":1,"repos":[{"path":"/tmp/legacy-repo","lastOpenedAt":1700000000}]}"#,
        )
        .unwrap();

        let repos = load_from(&path).expect("legacy-shaped JSON must still deserialize");
        assert_eq!(repos.len(), 1);
        assert_eq!(repos[0].path, "/tmp/legacy-repo");
        assert_eq!(repos[0].last_opened_at, Some(1_700_000_000));
        assert!(!repos[0].repo_summary_shown, "a pre-existing entry must default to not-yet-shown");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn claim_repo_summary_first_open_fires_once_then_stays_false() {
        // Re-implements claim_repo_summary_first_open's load->check->mutate->save
        // logic directly against load_from/save_to, mirroring how this file's
        // own track_opened-style tests exercise the persistence layer without
        // a real AppHandle (see module doc on load_from/save_to being pub for
        // exactly this reason).
        let dir = std::env::temp_dir().join(format!(
            "gitcat-registry-test-claim-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tracked_repos.json");

        fn claim(path: &Path, norm: &str) -> bool {
            let mut repos = load_from(path).expect("load should succeed");
            if repos.iter().any(|r| r.path == norm && r.repo_summary_shown) {
                return false;
            }
            match repos.iter_mut().find(|r| r.path == norm) {
                Some(r) => r.repo_summary_shown = true,
                None => repos.push(TrackedRepo {
                    path: norm.to_string(),
                    last_opened_at: None,
                    repo_summary_shown: true,
                    visible_local_branches: None,
                    visible_remote_branches: None, auto_branch_visibility: false, pinned_branches: vec![], focus_pinned: false,
                }),
            }
            save_to(path, &repos).expect("save should succeed");
            true
        }

        assert!(claim(&path, "/tmp/repo-a"), "first claim for a fresh path must be true");
        assert!(!claim(&path, "/tmp/repo-a"), "second claim for the same path must be false");

        let repos = load_from(&path).expect("load should succeed");
        assert_eq!(repos.len(), 1);
        assert!(repos[0].repo_summary_shown);

        let _ = std::fs::remove_dir_all(&dir);
    }

    fn row(path: &str, last_opened_at: Option<i64>) -> TrackedRepo {
        TrackedRepo {
            path: path.to_string(),
            last_opened_at,
            repo_summary_shown: false,
            visible_local_branches: None,
            visible_remote_branches: None,
            auto_branch_visibility: false,
            pinned_branches: vec![],
            focus_pinned: false,
        }
    }

    // #42: an entry stored by a pre-fix build keeps the extended-length spelling.
    // Left alone it would no longer match the key `normalize` returns now, so the
    // repo would be tracked twice and its branch-visibility filter would read as
    // unset. Pure string work, so this runs on every platform.
    #[test]
    fn stored_verbatim_paths_are_migrated_to_the_ordinary_form() {
        let out = migrate_verbatim_paths(vec![
            row(r"\\?\C:\Users\me\proj", Some(20)),
            row(r"\\?\UNC\wsl.localhost\Ubuntu\home\me\proj", Some(10)),
            row("/home/me/proj", Some(5)),
        ]);
        assert_eq!(out[0].path, r"C:\Users\me\proj");
        assert_eq!(out[1].path, r"\\wsl.localhost\Ubuntu\home\me\proj");
        // Already-plain entries (every Unix path, and any Windows path that
        // failed to canonicalize) pass through untouched.
        assert_eq!(out[2].path, "/home/me/proj");
        assert_eq!(out.len(), 3, "distinct repos must stay distinct");
    }

    // A path that failed to canonicalize was already stored plain, so ONE repo
    // could hold both spellings; stripping collapses them onto one key. The
    // surviving row must be the more recently opened one, or the migration
    // silently loses a repo's place in the Dashboard's recency order.
    #[test]
    fn migration_collapses_both_spellings_of_one_repo_keeping_the_newer() {
        let out = migrate_verbatim_paths(vec![
            row(r"\\?\C:\Users\me\proj", Some(10)),
            row(r"C:\Users\me\proj", Some(99)),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].path, r"C:\Users\me\proj");
        assert_eq!(out[0].last_opened_at, Some(99));

        // Same pair, opposite order — the newer one still wins.
        let out = migrate_verbatim_paths(vec![
            row(r"\\?\C:\Users\me\proj", Some(99)),
            row(r"C:\Users\me\proj", Some(10)),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].last_opened_at, Some(99));

        // Added-but-never-opened (None) loses to any real timestamp, whichever
        // side of the pair it is on.
        let out = migrate_verbatim_paths(vec![
            row(r"\\?\C:\Users\me\proj", None),
            row(r"C:\Users\me\proj", Some(1)),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].last_opened_at, Some(1));
    }

    // Collapsing a pair must not throw away what the losing row remembered.
    // This runs once, automatically, on upgrade, and `save_to` then persists
    // the result — so anything dropped here is dropped permanently.
    #[test]
    fn migration_coalesces_the_pair_rather_than_overwriting_the_older_row() {
        // The shape that actually bites: the newer row is one that was added and
        // barely used, while the older spelling carries the curated filter.
        let mut old_row = row(r"\\?\C:\Users\me\proj", Some(10));
        old_row.visible_local_branches = Some(vec!["main".into(), "dev".into()]);
        old_row.visible_remote_branches = Some(vec!["origin/main".into()]);
        old_row.auto_branch_visibility = true;
        old_row.repo_summary_shown = true;

        let out = migrate_verbatim_paths(vec![old_row, row(r"C:\Users\me\proj", Some(99))]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].last_opened_at, Some(99), "recency still decides ordering");
        assert_eq!(
            out[0].visible_local_branches.as_deref(),
            Some(["main".to_string(), "dev".to_string()].as_slice()),
            "a newer row with no filter must not erase the older row's"
        );
        assert_eq!(out[0].visible_remote_branches.as_deref(), Some(["origin/main".to_string()].as_slice()));
        assert!(out[0].auto_branch_visibility, "the flag travels with the list it owns");
        assert!(out[0].repo_summary_shown, "already-seen must not be re-armed");
    }

    #[test]
    fn coalescing_prefers_the_newer_rows_filter_when_both_have_one() {
        let mut older = row(r"\\?\C:\p", Some(10));
        older.visible_local_branches = Some(vec!["stale".into()]);
        older.auto_branch_visibility = true;
        let mut newer = row(r"C:\p", Some(99));
        newer.visible_local_branches = Some(vec!["current".into()]);
        newer.auto_branch_visibility = false;

        let out = migrate_verbatim_paths(vec![older, newer]);
        assert_eq!(out[0].visible_local_branches.as_deref(), Some(["current".to_string()].as_slice()));
        assert!(!out[0].auto_branch_visibility, "the flag comes from whichever row supplied the list");
    }

    #[test]
    fn coalescing_keeps_the_repos_place_in_the_files_order() {
        let out = migrate_verbatim_paths(vec![
            row("/a", Some(1)),
            row(r"\\?\C:\dup", Some(2)),
            row("/b", Some(3)),
            row(r"C:\dup", Some(99)),
        ]);
        let paths: Vec<&str> = out.iter().map(|r| r.path.as_str()).collect();
        assert_eq!(paths, vec!["/a", r"C:\dup", "/b"], "the collapsed row keeps the first spelling's slot");
    }

    // The migration has to run where the data actually arrives — reading the
    // file — not only when something calls the helper directly.
    #[test]
    fn load_from_migrates_a_registry_written_by_an_older_build() {
        let dir = std::env::temp_dir().join(format!(
            "gitcat-registry-test-verbatim-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join("tracked_repos.json");
        save_to(&path, &[row(r"\\?\C:\Users\me\proj", Some(7))]).expect("save should succeed");

        let repos = load_from(&path).expect("load should succeed");
        assert_eq!(repos.len(), 1);
        assert_eq!(repos[0].path, r"C:\Users\me\proj");
        assert_eq!(repos[0].last_opened_at, Some(7), "migration must not disturb the rest of the row");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
