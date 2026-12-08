//! Pluggable external diff/merge tools (backlog #12) — an app-level JSON
//! settings file (mirrors `repo_registry.rs`'s persistence shape EXACTLY:
//! same `app_config_dir()` location, same plain non-`AppHandle` `load_from`/
//! `save_to` pair for integration-test friendliness, same corrupt-file
//! rename-aside recovery, same atomic tmp+rename write, same process-wide
//! poison-recovered `Mutex`) PLUS two invocation commands that delegate
//! ENTIRELY to `git difftool`/`git mergetool`.
//!
//! ## Why there is no blob-extraction/temp-file code here at all
//!
//! Real `git difftool`/`git mergetool` already do 100% of the file
//! materialization/invocation/cleanup work internally. Empirically confirmed
//! (git 2.50.1, throwaway repos, fake shell-script "tools" — never a real GUI
//! tool):
//!   * `git difftool -y -t <name> -- <file>` (no range/flag) → LOCAL = a temp
//!     blob of the index/HEAD content, REMOTE = the literal worktree path —
//!     the correct unstaged-diff semantics.
//!   * Same, with `--cached` inserted before `--`, → LOCAL = a temp blob of
//!     HEAD, REMOTE = a temp blob of the INDEX content — the correct
//!     staged-diff semantics (confirmed by layering a FURTHER unstaged edit
//!     on top and verifying REMOTE ignored it).
//!   * `git difftool -y -t <name> <fromRev>..<toRev> -- <file>` → both sides
//!     are temp blobs of each rev's tree. For a single selected commit `c`,
//!     `fromRev = c+"^"`, `toRev = c` reproduces exactly the diff Detail.svelte
//!     already shows for every file status (A/M/D/R/T/C) — a diff IS already
//!     a two-revision comparison, so no deleted-file special case is needed.
//!   * `-y`/`--no-prompt` fully suppresses the "Launch 'X' [Y/n]?" prompt. A
//!     one-off custom tool works WITHOUT touching the user's real gitconfig
//!     via `-c difftool.<name>.cmd=<cmd>` (confirmed non-persisting).
//!   * `git mergetool -y --tool=<name> -- <file>` similarly suppresses the
//!     launch prompt; the SEPARATE "Was the merge successful?" prompt is
//!     suppressed too, ONLY once `mergetool.<name>.trustExitCode=true` is
//!     ALSO set — confirmed this combination auto-STAGES the resolved file
//!     (index goes from unmerged stages 1/2/3 straight to a resolved stage 0,
//!     no manual `git add` needed) and, on a nonzero exit from the tool,
//!     correctly leaves the file `UU` with no hang either way.
//!     `mergetool.keepBackup=false` (a GLOBAL, not per-tool, key) is set
//!     alongside it — confirmed it suppresses the stray `<file>.orig` backup
//!     git otherwise leaves behind, so a resolved conflict never leaves an
//!     extra untracked file for Workdir to show.
//!   * `trustExitCode=true` is REQUIRED, not just convenient: re-verified
//!     that WITHOUT it, git's own default "did $MERGED actually change"
//!     heuristic reports "seems unchanged" and fails EVEN for a tool that
//!     genuinely wrote a correct, complete resolution — removing the
//!     override would break ordinary successful resolutions, not just the
//!     failure case below. But blindly trusting exit code cuts both ways:
//!     an adversarial review reproduced a tool that exits 0 WITHOUT ever
//!     touching the file (crashed, misconfigured, closed without doing
//!     anything) getting reported as a successful resolution and auto-
//!     staged verbatim, conflict markers and all. Since git's own signal
//!     can't be trusted here either way, `resolve_conflict_with_external_
//!     tool_inner` runs its OWN independent safety net: it compares the
//!     file's raw bytes immediately before and after invoking the tool, and
//!     overrides a reported "success" to `ok: false` if the content is
//!     byte-for-byte unchanged — see that function's own comment.
//!   * `git config --get diff.tool`/`merge.tool` exits 1 with empty stdout
//!     when unset — a clean "nothing configured" signal, matching the
//!     `identity.rs`/`rerere.rs` `run_git`-style read convention.
//!
//! So `conflict.rs`'s existing `ConflictFile` (capped, lossy, UI-display-only
//! text) is irrelevant here — this module never manually extracts BASE/LOCAL/
//! REMOTE blob content, exactly like `git am`/`git rebase`/`git merge` are
//! already delegated to wholesale elsewhere in this codebase rather than
//! reimplemented via git2.
//!
//! ## Read/invoke split
//!
//! [`open_diff_tool`] is FIRE-AND-FORGET (`Command::spawn`, never `.output()`/
//! `.wait()`): viewing a diff mutates nothing, the user opens a separate tool
//! window and keeps using GitCat concurrently, so there is nothing to wait
//! for or report back. [`resolve_conflict_with_external_tool`] BLOCKS
//! (`Command::output`) — GitCat needs the outcome (did the file get
//! resolved/staged?) to update the conflict UI, exactly mirroring
//! `conflict::resolve_conflict_file`'s own contract (same `ResolveResult`
//! shape, reused directly rather than duplicated). It is a peer of that
//! function's "Take ours"/"Take theirs" actions for a SINGLE conflicted file
//! — not a new op or conflict-handling path: once `git mergetool` auto-stages
//! the file, the existing per-op Continue button (already gated on
//! `conflict_status`'s `remaining` count) finishes the op with zero new
//! dispatch logic once every file reaches 0.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Wry};

use crate::conflict;
use crate::i18n_err::{ierr, ierrp};
use crate::procutil::{run_with, CancelToken, NoConsoleWindowExt, RunError, RunOptions};
use crate::safety::{self, GitOut};

const FILE_NAME: &str = "external_tools.json";
// v1: singletons only (diff_tool/merge_tool/commit_msg_command).
// v2 (PER-44): adds a managed LIST of NAMED tools (`tools`) plus a per-kind
// active selection (`active_*_tool_id`). The bump is LOSSLESS and one-way:
// every new field is `#[serde(default)]` on `SettingsFile`, so a v1 file
// (which simply lacks them) deserializes with an empty list / no active
// selection and behaves EXACTLY as before — the singletons are never dropped.
// A v1 file is silently rewritten as v2 on the next `save_to`. See
// `load_from`'s migration note.
const SCHEMA_VERSION: u32 = 2;

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

/// One configured external tool (diff OR merge — same shape for both).
#[derive(Serialize, Deserialize, Clone, Debug, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTool {
    /// A git-recognized built-in tool name (e.g. `"meld"`, `"opendiff"`,
    /// `"vscode"`, `"kdiff3"`, `"bc"`, `"p4merge"`, `"tortoisemerge"`, …) OR an
    /// arbitrary name of the user's own choosing when `cmd` is `Some`.
    /// Validated at save time (see [`normalize_tool`]) to
    /// `[A-Za-z0-9_-]+` — this is embedded verbatim into a
    /// `-c difftool.<name>.cmd=…`/`-c mergetool.<name>.cmd=…` CONFIG-KEY
    /// subsection at invocation time, and git's dotted `-c` shorthand has no
    /// way to escape a literal `.` inside a subsection name — restricting the
    /// charset at the one place the user types it removes that ambiguity
    /// entirely, rather than re-validating (and risking getting it subtly
    /// wrong) at every invocation call site.
    pub name: String,
    /// `None` => rely ENTIRELY on git's own knowledge of `name` (either a
    /// built-in git ships, or something the user already set in their own
    /// gitconfig under `difftool.<name>.cmd`/`mergetool.<name>.cmd`) — no
    /// `-c …cmd=` override is passed at all. `Some(cmd)` => a one-off
    /// `-c difftool.<name>.cmd=<cmd>`/`-c mergetool.<name>.cmd=<cmd>`
    /// override for a tool git doesn't already know, using git's own
    /// `$LOCAL`/`$REMOTE`/`$BASE`/`$MERGED` placeholders — user-authored
    /// shell text with the SAME trust boundary as e.g. `submodule.rs`'s
    /// foreach command (the user is typing a command for their OWN
    /// machine); no sanitization beyond the charset check on `name` above.
    pub cmd: Option<String>,
}

/// Which invocation slot a [`NamedTool`] plugs into. Serialized lowercase
/// (`"diff"`/`"merge"`/`"commit"`) so it reads naturally both on disk and as a
/// TS string-union over the IPC boundary.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ToolKind {
    /// An external diff tool (drives `git difftool`, like [`ToolSettings::diff_tool`]).
    Diff,
    /// An external merge tool (drives `git mergetool`, like [`ToolSettings::merge_tool`]).
    Merge,
    /// A print-only commit-message command (like [`ToolSettings::commit_msg_command`]).
    Commit,
    /// An editor opened on a folder (`{path}` placeholder), e.g. `code {path}`.
    Editor,
}

/// One of possibly-many NAMED external tools the user has configured (PER-44).
/// Generalizes the three legacy SINGLETONS (`diff_tool`/`merge_tool`/
/// `commit_msg_command`) into a managed list keyed by a stable, unique [`id`].
#[derive(Serialize, Deserialize, Clone, Debug, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NamedTool {
    /// Stable, UNIQUE identifier matching `^[a-z0-9][a-z0-9-]*$` (validated by
    /// [`normalize_named_tool`]). Two jobs: it's the list's primary key for
    /// upsert/remove/active-selection, AND — for a diff/merge tool — it is
    /// reused VERBATIM as the git `difftool.<id>.cmd=`/`mergetool.<id>.cmd=`
    /// config SUBSECTION name at invocation time. That charset is a deliberate
    /// subset of [`ExternalTool::name`]'s (lowercase, no `_`, no leading `-`,
    /// crucially NO `.`) so it is unambiguous in git's dotted `-c` shorthand —
    /// see that field's doc for why a literal `.` there is unescapable.
    pub id: String,
    /// A free-form human label shown in the UI. Unlike [`id`] it carries NO git
    /// charset constraint (it never reaches a git config key), only a
    /// non-blank check.
    pub name: String,
    /// Which slot this tool feeds — see [`ToolKind`].
    pub kind: ToolKind,
    /// The command. For a diff/merge tool this is the `difftool`/`mergetool`
    /// `cmd` override (git's `$LOCAL`/`$REMOTE`/`$BASE`/`$MERGED` placeholders);
    /// for a commit tool it's the print-only shell command (see
    /// [`ToolSettings::commit_msg_command`]). Required (a named tool with no
    /// command is meaningless) — same user-authored trust boundary as every
    /// other `cmd` in this module.
    pub cmd: String,
}

/// App-level (NOT per-repo) tool preferences — a personal cross-repo setting
/// exactly like a real git client's tool prefs, persisted as one small JSON
/// file under `app_config_dir()`.
#[derive(Serialize, Deserialize, Clone, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ToolSettings {
    pub diff_tool: Option<ExternalTool>,
    pub merge_tool: Option<ExternalTool>,
    /// An OPTIONAL shell command that prints a commit message to stdout — e.g.
    /// `aicommit`, `opencommit --dry-run`, or the user's own script. GitCat runs
    /// it (non-interactively, in the repo) when the user clicks "Generate" in
    /// the commit panel and drops its stdout into the message box. GitCat itself
    /// talks to NO AI: whatever intelligence (if any) lives entirely inside this
    /// user-authored command, exactly the same trust boundary as the diff/merge
    /// tool `cmd` above (a command the user typed for their OWN machine).
    /// Unlike a tool `name`, this has no git-subsection charset constraint, so
    /// it's a plain trimmed string (blank => `None` => the feature is unset).
    pub commit_msg_command: Option<String>,
    /// PER-44: the managed list of NAMED tools, generalizing the three
    /// singletons above. Empty on a v1 file / first run (see [`load_from`]'s
    /// migration note) — in which case resolution behaves EXACTLY as before.
    #[serde(default)]
    pub tools: Vec<NamedTool>,
    /// The [`NamedTool::id`] of the currently-ACTIVE diff/merge/commit tool,
    /// or `None` to fall through to the matching singleton (then git config).
    /// See [`configured_diff_tool`]/[`configured_merge_tool`]/
    /// [`resolve_commit_command`] for the precedence.
    #[serde(default)]
    pub active_diff_tool_id: Option<String>,
    #[serde(default)]
    pub active_merge_tool_id: Option<String>,
    #[serde(default)]
    pub active_commit_tool_id: Option<String>,
    #[serde(default)]
    pub active_editor_tool_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct SettingsFile {
    version: u32,
    diff_tool: Option<ExternalTool>,
    merge_tool: Option<ExternalTool>,
    // serde treats a missing field as None, so older files (written before this
    // field existed) load fine without bumping SCHEMA_VERSION.
    #[serde(default)]
    commit_msg_command: Option<String>,
    // PER-44 (v2). Every field below is `#[serde(default)]` for the SAME
    // reason `repo_registry::TrackedRepo`'s later fields are: `external_tools.
    // json` is an already-persisted, versioned file, so a v1 file (which lacks
    // these keys entirely) MUST still deserialize — without the defaults it
    // would trip `load_from`'s corrupt-file recovery and silently discard the
    // user's existing singleton tool settings on upgrade. This is the whole
    // migration: no explicit version-branching is needed, serde defaults fill
    // the gap and `save_to` rewrites the file as v2 on the next mutation.
    #[serde(default)]
    tools: Vec<NamedTool>,
    #[serde(default)]
    active_diff_tool_id: Option<String>,
    #[serde(default)]
    active_merge_tool_id: Option<String>,
    #[serde(default)]
    active_commit_tool_id: Option<String>,
    #[serde(default)]
    active_editor_tool_id: Option<String>,
}

// ---------------------------------------------------------------------------
// Persistence (mirrors repo_registry.rs's shape line-for-line)
// ---------------------------------------------------------------------------

pub(crate) fn settings_path(app: &AppHandle<Wry>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| ierrp("err_tools.could_not_resolve_config_dir", &[("detail", &e.to_string())]))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| ierrp("err_tools.could_not_create_config_dir", &[("detail", &e.to_string())]))?;
    Ok(dir.join(FILE_NAME))
}

/// Read the settings file at `path`. Missing file => `ToolSettings::default()`
/// (both `None` — first run), never an error.
///
/// A malformed/corrupt file does NOT hard-lock the user out of the settings
/// modal forever: it's renamed aside to
/// `external_tools.json.corrupt-<unix-seconds>` (best-effort — if even that
/// fails, e.g. a read-only directory, we still proceed rather than
/// compounding one failure into a second one) and the default is returned,
/// exactly like a first run. Nothing is silently DESTROYED — the corrupt
/// bytes survive on disk under the backup name for forensics/manual
/// recovery — but the app is never permanently locked out by it. Identical
/// recovery story to `repo_registry::load_from`.
///
/// `pub` for the same integration-testability reason as
/// `repo_registry::load_from`: the integration suite
/// (`tests/tool_settings.rs`) can drive the real persistence logic directly
/// against a throwaway temp file without needing a real `AppHandle`.
pub fn load_from(path: &Path) -> Result<ToolSettings, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(ToolSettings::default()),
        Err(e) => {
            return Err(ierrp(
                "err_tools.could_not_read",
                &[("path", &path.display().to_string()), ("detail", &e.to_string())],
            ))
        }
    };
    match serde_json::from_str::<SettingsFile>(&text) {
        // The v1 -> v2 migration is entirely serde-default-driven: a v1 file
        // lacks `tools`/`active_*`, so they arrive here as an empty list / None
        // and the singletons pass through untouched — identical behavior. See
        // `SettingsFile`'s own comment.
        Ok(file) => Ok(ToolSettings {
            diff_tool: file.diff_tool,
            merge_tool: file.merge_tool,
            commit_msg_command: file.commit_msg_command,
            tools: file.tools,
            active_diff_tool_id: file.active_diff_tool_id,
            active_merge_tool_id: file.active_merge_tool_id,
            active_commit_tool_id: file.active_commit_tool_id,
            active_editor_tool_id: file.active_editor_tool_id,
        }),
        Err(_) => {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let backup = path.with_file_name(format!(
                "{}.corrupt-{now}",
                path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| FILE_NAME.to_string())
            ));
            let _ = std::fs::rename(path, &backup); // best-effort; proceed regardless
            Ok(ToolSettings::default())
        }
    }
}

/// Process-wide lock serializing every settings read-modify-write sequence —
/// identical rationale/shape to `repo_registry::registry_lock`: without it,
/// two concurrent writers each doing an unlocked load -> mutate -> save could
/// let "last write wins" silently drop the loser's change. A poisoned lock (a
/// prior panic mid-critical-section) is recovered from rather than
/// propagated.
fn settings_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

/// `pub` for the same integration-testability reason as [`load_from`]. Writes
/// via a same-directory temp file + atomic rename (never a direct in-place
/// `fs::write`) so a crash/power-loss mid-write can never leave a
/// half-written, corrupt `external_tools.json` behind.
pub fn save_to(path: &Path, settings: &ToolSettings) -> Result<(), String> {
    let file = SettingsFile {
        version: SCHEMA_VERSION,
        diff_tool: settings.diff_tool.clone(),
        merge_tool: settings.merge_tool.clone(),
        commit_msg_command: settings.commit_msg_command.clone(),
        tools: settings.tools.clone(),
        active_diff_tool_id: settings.active_diff_tool_id.clone(),
        active_merge_tool_id: settings.active_merge_tool_id.clone(),
        active_commit_tool_id: settings.active_commit_tool_id.clone(),
        active_editor_tool_id: settings.active_editor_tool_id.clone(),
    };
    let json = serde_json::to_string_pretty(&file).map_err(|e| ierrp("err_tools.could_not_serialize", &[("detail", &e.to_string())]))?;
    let mut tmp_name = path.as_os_str().to_os_string();
    tmp_name.push(".tmp");
    let tmp_path = PathBuf::from(tmp_name);
    std::fs::write(&tmp_path, &json)
        .map_err(|e| ierrp("err_tools.could_not_write", &[("path", &tmp_path.display().to_string()), ("detail", &e.to_string())]))?;
    std::fs::rename(&tmp_path, path)
        .map_err(|e| ierrp("err_tools.could_not_finalize", &[("path", &path.display().to_string()), ("detail", &e.to_string())]))
}

/// Trim + validate one tool's `name`/`cmd`. Blank name => `None` (clears the
/// tool back to "unset", which falls through to the user's own real
/// gitconfig — see [`resolve_diff_tool`]/[`resolve_merge_tool`]). Blank cmd
/// => `None` (falls back to git's own knowledge of `name`). This is the ONE
/// place `name`'s charset is enforced — see [`ExternalTool::name`]'s doc.
pub fn normalize_tool(t: Option<ExternalTool>) -> Result<Option<ExternalTool>, String> {
    let Some(t) = t else { return Ok(None) };
    let name = t.name.trim().to_string();
    if name.is_empty() {
        return Ok(None);
    }
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(ierrp("err_tools.tool_name_charset", &[("name", &format!("{name:?}"))]));
    }
    let cmd = t.cmd.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
    Ok(Some(ExternalTool { name, cmd }))
}

/// Is `id` a valid [`NamedTool::id`] — i.e. matches `^[a-z0-9][a-z0-9-]*$`?
/// This is deliberately STRICTER than [`normalize_tool`]'s `name` charset (no
/// uppercase, no `_`) so the id is safe to embed verbatim as a git config
/// subsection — see [`NamedTool::id`]'s doc.
pub fn is_valid_tool_id(id: &str) -> bool {
    let mut chars = id.chars();
    match chars.next() {
        Some(c) if c.is_ascii_lowercase() || c.is_ascii_digit() => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Trim + validate one [`NamedTool`]: `id` must be non-blank and match the
/// git-subsection-safe charset (see [`is_valid_tool_id`]); `name` and `cmd`
/// must be non-blank. `pub` for the same integration-testability reason as
/// [`normalize_tool`].
pub fn normalize_named_tool(t: NamedTool) -> Result<NamedTool, String> {
    let id = t.id.trim().to_string();
    if id.is_empty() {
        return Err(ierr("err_tools.tool_id_required"));
    }
    if !is_valid_tool_id(&id) {
        return Err(ierrp("err_tools.tool_id_charset", &[("id", &format!("{id:?}"))]));
    }
    let name = t.name.trim().to_string();
    if name.is_empty() {
        return Err(ierr("err_tools.tool_name_required"));
    }
    let cmd = t.cmd.trim().to_string();
    if cmd.is_empty() {
        return Err(ierr("err_tools.tool_command_required"));
    }
    Ok(NamedTool { id, name, kind: t.kind, cmd })
}

// ---------------------------------------------------------------------------
// Named-tool list mutations (pure `&mut ToolSettings` helpers — no AppHandle,
// no I/O — so both the `#[tauri::command]`s below AND the integration suite
// exercise the exact same logic; same split rationale as `load_from`/`save_to`).
// ---------------------------------------------------------------------------

/// Add `tool` (validated/normalized) or, if a tool with the same `id` already
/// exists, replace it in place (upsert). `id` is the whole list's unique key.
pub fn upsert_named_tool(settings: &mut ToolSettings, tool: NamedTool) -> Result<(), String> {
    let tool = normalize_named_tool(tool)?;
    match settings.tools.iter_mut().find(|t| t.id == tool.id) {
        Some(existing) => *existing = tool,
        None => settings.tools.push(tool),
    }
    Ok(())
}

/// Remove the tool with `id` from the list AND clear any per-kind active
/// selection that pointed at it (so a stale `active_*_tool_id` can never
/// dangle at a removed tool — resolution then correctly falls back to the
/// singleton/git config).
pub fn remove_named_tool_from(settings: &mut ToolSettings, id: &str) {
    settings.tools.retain(|t| t.id != id);
    if settings.active_diff_tool_id.as_deref() == Some(id) {
        settings.active_diff_tool_id = None;
    }
    if settings.active_merge_tool_id.as_deref() == Some(id) {
        settings.active_merge_tool_id = None;
    }
    if settings.active_commit_tool_id.as_deref() == Some(id) {
        settings.active_commit_tool_id = None;
    }
    if settings.active_editor_tool_id.as_deref() == Some(id) {
        settings.active_editor_tool_id = None;
    }
}

/// Set (or, with `id: None`, clear) the active tool for `kind`. A non-`None`
/// `id` MUST refer to an existing tool of that same kind, else `Err` — this
/// stops the active selection ever pointing at a tool that isn't there.
pub fn set_active_tool_in(settings: &mut ToolSettings, kind: ToolKind, id: Option<String>) -> Result<(), String> {
    if let Some(id) = &id {
        if !settings.tools.iter().any(|t| t.kind == kind && &t.id == id) {
            return Err(ierrp("err_tools.no_tool_with_id", &[("kind", kind_label(kind)), ("id", &format!("{id:?}"))]));
        }
    }
    match kind {
        ToolKind::Diff => settings.active_diff_tool_id = id,
        ToolKind::Merge => settings.active_merge_tool_id = id,
        ToolKind::Commit => settings.active_commit_tool_id = id,
        ToolKind::Editor => settings.active_editor_tool_id = id,
    }
    Ok(())
}

/// Lowercase human label for a kind, for user-facing messages.
fn kind_label(kind: ToolKind) -> &'static str {
    match kind {
        ToolKind::Diff => "diff",
        ToolKind::Merge => "merge",
        ToolKind::Commit => "commit",
        ToolKind::Editor => "editor",
    }
}

/// The currently-ACTIVE named tool of `kind`, if one is selected AND still
/// present in the list. Returns `None` when no selection is set OR it dangles
/// (which `remove_named_tool_from` prevents, but a hand-edited file could
/// still produce — treated as "no active tool", falling back gracefully).
fn active_named_tool(settings: &ToolSettings, kind: ToolKind) -> Option<&NamedTool> {
    let active_id = match kind {
        ToolKind::Diff => settings.active_diff_tool_id.as_deref(),
        ToolKind::Merge => settings.active_merge_tool_id.as_deref(),
        ToolKind::Commit => settings.active_commit_tool_id.as_deref(),
        ToolKind::Editor => settings.active_editor_tool_id.as_deref(),
    }?;
    settings.tools.iter().find(|t| t.kind == kind && t.id == active_id)
}

// ---------------------------------------------------------------------------
// Fallback-to-gitconfig resolution
// ---------------------------------------------------------------------------

/// GitCat's own setting wins if set; else fall back to the user's own
/// already-configured `diff.tool` (empirically confirmed: `git config --get
/// diff.tool` exits 1/empty stdout when unset — a clean "nothing configured"
/// signal). `cmd` is always `None` in the fallback case: GitCat never invents
/// an override for a tool it didn't itself resolve.
fn resolve_diff_tool(path: &str, configured: Option<ExternalTool>) -> Option<ExternalTool> {
    if configured.is_some() {
        return configured;
    }
    resolve_from_gitconfig(path, "diff.tool")
}

/// Same fallback for `merge.tool`.
fn resolve_merge_tool(path: &str, configured: Option<ExternalTool>) -> Option<ExternalTool> {
    if configured.is_some() {
        return configured;
    }
    resolve_from_gitconfig(path, "merge.tool")
}

fn resolve_from_gitconfig(path: &str, key: &str) -> Option<ExternalTool> {
    let out = safety::run_git(path, &["config", "--get", key]).ok()?;
    if !out.ok {
        return None;
    }
    let name = out.stdout.trim();
    (!name.is_empty()).then(|| ExternalTool { name: name.to_string(), cmd: None })
}

/// Convert a diff/merge [`NamedTool`] into the [`ExternalTool`] shape the argv
/// builders/resolvers already speak: the tool's `id` becomes the git tool
/// NAME (a valid `difftool.<id>.cmd=`/`mergetool.<id>.cmd=` subsection — see
/// [`NamedTool::id`]) and its `cmd` the override.
fn named_tool_as_external(t: &NamedTool) -> ExternalTool {
    ExternalTool { name: t.id.clone(), cmd: Some(t.cmd.clone()) }
}

/// The diff tool to hand `open_diff_tool_inner` as its `configured` argument,
/// applying the PER-44 precedence's first two tiers: ACTIVE named diff tool >
/// the legacy singleton `diff_tool`. The final `> git config diff.tool` tier
/// happens INSIDE [`resolve_diff_tool`] when this returns `None`, so existing
/// behavior (no named tools => singleton or gitconfig, exactly as before) is
/// preserved. `pub` so the integration suite can drive the full precedence
/// against a real repo.
pub fn configured_diff_tool(settings: &ToolSettings) -> Option<ExternalTool> {
    active_named_tool(settings, ToolKind::Diff)
        .map(named_tool_as_external)
        .or_else(|| settings.diff_tool.clone())
}

/// Merge-tool peer of [`configured_diff_tool`]: ACTIVE named merge tool >
/// singleton `merge_tool` > (inside [`resolve_merge_tool`]) `git config
/// merge.tool`.
pub fn configured_merge_tool(settings: &ToolSettings) -> Option<ExternalTool> {
    active_named_tool(settings, ToolKind::Merge)
        .map(named_tool_as_external)
        .or_else(|| settings.merge_tool.clone())
}

/// The commit-message command to run: ACTIVE named commit tool's `cmd` > the
/// legacy singleton `commit_msg_command` (blank => unset). There is no git
/// config tier for this one (git has no `commit.msgcommand`). `None` => no
/// generator configured at all.
pub fn resolve_commit_command(settings: &ToolSettings) -> Option<String> {
    active_named_tool(settings, ToolKind::Commit)
        .map(|t| t.cmd.clone())
        .or_else(|| settings.commit_msg_command.clone())
        .filter(|c| !c.trim().is_empty())
}

/// The active Editor tool's command, if one is selected and non-blank.
pub fn resolve_editor_command(settings: &ToolSettings) -> Option<String> {
    active_named_tool(settings, ToolKind::Editor).map(|t| t.cmd.clone()).filter(|c| !c.trim().is_empty())
}

/// Quote `dir` for the shell the command runs under (`sh -c` on unix, `cmd /C`
/// on Windows — the same shells `run_commit_msg_command` uses).
fn shell_quote_path(dir: &Path) -> String {
    let d = dir.to_string_lossy();
    if cfg!(windows) {
        format!("\"{d}\"")
    } else {
        format!("'{}'", d.replace('\'', r"'\''"))
    }
}

/// Substitute every `{path}` in `cmd` with the shell-quoted `dir`; a command
/// with no placeholder gets the quoted dir appended.
pub fn build_editor_command(cmd: &str, dir: &Path) -> String {
    let q = shell_quote_path(dir);
    if cmd.contains("{path}") {
        cmd.replace("{path}", &q)
    } else {
        format!("{} {q}", cmd.trim_end())
    }
}

// ---------------------------------------------------------------------------
// Pure argv builders (unit-testable, no subprocess, no repo needed)
// ---------------------------------------------------------------------------

/// Build the `git difftool` argv, EXCLUDING the leading `-C <repo>` (the
/// caller adds that — see [`open_diff_tool_inner`] — since it differs between
/// the fire-and-forget `Command::spawn` path used here and
/// [`run_mergetool`]'s own `-C` handling used by the blocking merge-tool
/// path).
fn build_difftool_argv(file: &str, staged: bool, from_rev: &Option<String>, to_rev: &Option<String>, tool: &ExternalTool) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(cmd) = &tool.cmd {
        args.push("-c".to_string());
        args.push(format!("difftool.{}.cmd={cmd}", tool.name));
    }
    args.push("difftool".into());
    args.push("-y".into());
    args.push("-t".into());
    args.push(tool.name.clone());
    match (from_rev, to_rev) {
        (Some(from), Some(to)) => args.push(format!("{from}..{to}")),
        _ if staged => args.push("--cached".into()),
        _ => {}
    }
    args.push("--".into());
    args.push(file.to_string());
    args
}

/// How [`run_mergetool`] runs `git mergetool`: NO timeout. The child is an
/// interactive GUI tool the user is editing in, so the wait is entirely at
/// their pace — any hard bound would kill it mid-resolve.
fn mergetool_options() -> RunOptions<'static> {
    RunOptions { timeout: None, ..Default::default() }
}

/// `git -C <path> <args…>` for the blocking merge-tool path, mapped into the
/// same [`GitOut`] shape (and the same `"failed to run git: {e}"` spawn-error
/// text) `safety::run_git` produces, but under [`mergetool_options`] instead of
/// `safety::run_git`'s fixed `SUBPROCESS_TIMEOUT`.
fn run_mergetool(path: &str, args: &[&str], cancel: Option<CancelToken>) -> Result<GitOut, String> {
    let mut cmd = std::process::Command::new("git");
    cmd.no_console_window().arg("-C").arg(path).args(args);
    // No timeout, so the errors left are Io and a cancel (the job's), which
    // keeps the shared `err_misc.cancelled` key so the caller can tell.
    let out = run_with(cmd, RunOptions { cancel, ..mergetool_options() }).map_err(|e| match e {
        RunError::Cancelled => e.to_ierr("err_misc.cancelled"),
        e => format!("failed to run git: {}", e.into_io()),
    })?;
    Ok(GitOut {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).trim_end().to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).trim_end().to_string(),
        code: out.status.code().unwrap_or(-1),
    })
}

/// Build the `git mergetool` argv, EXCLUDING the leading `-C <repo>` (passed
/// via [`run_mergetool`]'s own `path` param at the call site).
/// `mergetool.<name>.trustExitCode=true` and the global `mergetool.
/// keepBackup=false` are ALWAYS present — see the module doc's empirical
/// notes on why both are required to fully suppress prompts and avoid a
/// stray `<file>.orig`.
fn build_mergetool_argv(file: &str, tool: &ExternalTool) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(cmd) = &tool.cmd {
        args.push("-c".to_string());
        args.push(format!("mergetool.{}.cmd={cmd}", tool.name));
    }
    args.push("-c".into());
    args.push(format!("mergetool.{}.trustExitCode=true", tool.name));
    args.push("-c".into());
    args.push("mergetool.keepBackup=false".into());
    args.push("mergetool".into());
    args.push("-y".into());
    args.push(format!("--tool={}", tool.name));
    args.push("--".into());
    args.push(file.to_string());
    args
}

// ---------------------------------------------------------------------------
// Small duplicated helpers (per this codebase's own stated convention —
// workdir.rs's module doc: "duplicating small per-module helpers/constants
// rather than reaching across module boundaries")
// ---------------------------------------------------------------------------

/// Reject an arg that could be read as a flag or carries a NUL/newline. Same
/// 3 checks as `conflict.rs`'s own `validate_path`, renamed since this also
/// guards `from_rev`/`to_rev`, not just a file path.
fn validate_arg(s: &str) -> Result<(), String> {
    if s.is_empty() {
        return Err(ierr("err_tools.no_value_given"));
    }
    if s.starts_with('-') {
        return Err(ierrp("err_tools.value_looks_like_flag", &[("value", &format!("{s:?}"))]));
    }
    if s.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
        return Err(ierr("err_tools.value_illegal_char"));
    }
    Ok(())
}

/// Count files still unmerged — identical one-liner to `conflict.rs`'s own
/// `remaining_conflicts`.
fn remaining_conflicts(path: &str) -> usize {
    match safety::run_git(path, &["diff", "--name-only", "--diff-filter=U"]) {
        Ok(o) if o.ok => o.stdout.lines().filter(|l| !l.trim().is_empty()).count(),
        _ => 0,
    }
}

/// Best human message from a failed git run (prefer stderr) — identical copy
/// to every other module's own (`identity.rs`, `rerere.rs`, `conflict.rs`).
fn err_msg(o: &GitOut) -> String {
    if !o.stderr.is_empty() {
        o.stderr.clone()
    } else if !o.stdout.is_empty() {
        o.stdout.clone()
    } else {
        ierrp("err_tools.git_exited_with_status", &[("code", &o.code.to_string())])
    }
}

// ---------------------------------------------------------------------------
// Commands: settings CRUD
// ---------------------------------------------------------------------------

/// JS: `commands.getToolSettings()`.
#[tauri::command]
#[specta::specta]
pub fn get_tool_settings(app: AppHandle<Wry>) -> Result<ToolSettings, String> {
    load_from(&settings_path(&app)?)
}

/// Overwrite the three legacy SINGLETON slots (the settings modal always
/// submits all of them at once). Now a READ-modify-write (it was a whole-value
/// overwrite before PER-44): it loads the current settings first so it only
/// touches the singleton fields and PRESERVES the named-tools list + active
/// selections — otherwise saving the singleton form would silently wipe every
/// named tool the user had configured. Still lock-guarded, same as before.
/// JS: `commands.setToolSettings(diffTool, mergeTool, commitMsgCommand)`.
#[tauri::command]
#[specta::specta]
pub fn set_tool_settings(
    app: AppHandle<Wry>,
    diff_tool: Option<ExternalTool>,
    merge_tool: Option<ExternalTool>,
    commit_msg_command: Option<String>,
) -> Result<ToolSettings, String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = settings_path(&app)?;
    let mut settings = load_from(&path)?;
    settings.diff_tool = normalize_tool(diff_tool)?;
    settings.merge_tool = normalize_tool(merge_tool)?;
    // Just trim; blank => None (feature unset). No charset check — it's an
    // arbitrary shell command, not a git-subsection name.
    settings.commit_msg_command = commit_msg_command.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
    save_to(&path, &settings)?;
    Ok(settings)
}

// ---------------------------------------------------------------------------
// Commands: named-tool CRUD (PER-44). The whole updated `ToolSettings` is
// returned from each (like `repo_registry`'s list mutations) so the frontend
// re-renders without a second round-trip. Listing is via `get_tool_settings`.
// ---------------------------------------------------------------------------

/// Add a new named tool, or update an existing one with the same `id` (upsert).
/// JS: `commands.saveNamedTool(tool)`.
#[tauri::command]
#[specta::specta]
pub fn save_named_tool(app: AppHandle<Wry>, tool: NamedTool) -> Result<ToolSettings, String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = settings_path(&app)?;
    let mut settings = load_from(&path)?;
    upsert_named_tool(&mut settings, tool)?;
    save_to(&path, &settings)?;
    Ok(settings)
}

/// Remove the named tool with `id` (and clear it as any kind's active
/// selection). JS: `commands.removeNamedTool(id)`.
#[tauri::command]
#[specta::specta]
pub fn remove_named_tool(app: AppHandle<Wry>, id: String) -> Result<ToolSettings, String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = settings_path(&app)?;
    let mut settings = load_from(&path)?;
    remove_named_tool_from(&mut settings, &id);
    save_to(&path, &settings)?;
    Ok(settings)
}

/// Select (or, with `id: None`, clear) the active tool for a kind.
/// JS: `commands.setActiveTool(kind, id)`.
#[tauri::command]
#[specta::specta]
pub fn set_active_tool(app: AppHandle<Wry>, kind: ToolKind, id: Option<String>) -> Result<ToolSettings, String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = settings_path(&app)?;
    let mut settings = load_from(&path)?;
    set_active_tool_in(&mut settings, kind, id)?;
    save_to(&path, &settings)?;
    Ok(settings)
}

/// Run the user-configured commit-message command (see
/// [`ToolSettings::commit_msg_command`]) in `path` and return its stdout as the
/// generated message. GitCat connects to NO AI — this only runs the command the
/// user themselves configured (`aicommit`, `opencommit`, a script, …); the
/// intelligence, network calls, and API keys all live inside THAT command.
///
/// Spawned NON-INTERACTIVELY through the platform shell: `output_with_timeout`
/// nulls stdin (a tool that tries to prompt gets EOF instead of wedging the
/// app — the same hardening the submodule fix needed), no console window, and a
/// generous timeout so a hung generator becomes a bounded failure rather than a
/// forever-spinning button. `async fn` + `run_blocking` keeps the wait off the
/// main thread.
///
/// JS: `commands.generateCommitMessage(path)`.
#[tauri::command]
#[specta::specta]
pub async fn generate_commit_message(app: AppHandle<Wry>, path: String) -> Result<String, String> {
    // Precedence: ACTIVE named commit tool > legacy `commit_msg_command`
    // singleton (see `resolve_commit_command`).
    let cmd = resolve_commit_command(&load_from(&settings_path(&app)?)?)
        .ok_or_else(|| ierr("err_tools.no_commit_command"))?;
    crate::blocking::run_blocking(move || run_commit_msg_command(&path, &cmd)).await
}

/// Timeout for the commit-message generator specifically — much longer than the
/// 20s `SUBPROCESS_TIMEOUT` git subprocesses use, because an AI-backed tool has
/// to round-trip a model and can legitimately take tens of seconds.
const COMMIT_MSG_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

fn run_commit_msg_command(path: &str, cmd: &str) -> Result<String, String> {
    use std::process::Command;
    // Route through the platform shell so the user can configure a full command
    // line with args/pipes (e.g. `opencommit --dry-run | tail -n +2`), matching
    // how git itself runs difftool/mergetool `cmd` strings.
    let mut command = if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.arg("/C").arg(cmd);
        c
    } else {
        let mut c = Command::new("sh");
        c.arg("-c").arg(cmd);
        c
    };
    command.current_dir(path).no_console_window();
    let out = crate::procutil::output_with_timeout(command, COMMIT_MSG_TIMEOUT)
        .map_err(|e| ierrp("err_tools.could_not_run_commit_command", &[("detail", &e.to_string())]))?;
    if !out.status.success() {
        // Strip ANSI first: CLIs like `ollama run` stream a spinner + cursor
        // control codes to stderr even when piped, and without this the raw
        // escapes are all the user sees on a failure, hiding the real error.
        let stderr = strip_ansi(&String::from_utf8_lossy(&out.stderr)).trim().to_string();
        let stdout = strip_ansi(&String::from_utf8_lossy(&out.stdout)).trim().to_string();
        // Interactive "generate-and-commit" tools (aicommit2, plain aicommit, …)
        // try to open a prompt on the terminal. GitCat runs the command
        // non-interactively with a nulled stdin (so it can't hang), so their
        // readline/inquirer layer crashes on the closed stdin (ERR_USE_AFTER_
        // CLOSE / "not a tty"). Detect that shape and explain it, rather than
        // dumping the raw Node stack — the fix is a PRINT-only command, not a
        // tool that owns the whole commit flow itself.
        let blob = format!("{}\n{}", stderr, stdout).to_lowercase();
        let looks_interactive = [
            "err_use_after_close", "readline", "inquirer", "raw mode", "isatty", "not a tty", "enotty", "/dev/tty",
        ]
        .iter()
        .any(|m| blob.contains(m));
        if looks_interactive {
            return Err(ierr("err_tools.interactive_command"));
        }
        let detail = if !stderr.is_empty() { stderr } else if !stdout.is_empty() { stdout } else { format!("exited with status {}", out.status.code().unwrap_or(-1)) };
        return Err(ierrp("err_tools.commit_command_failed", &[("detail", &detail)]));
    }
    let message = strip_ansi(&String::from_utf8_lossy(&out.stdout)).trim().to_string();
    if message.is_empty() {
        return Err(ierr("err_tools.commit_command_no_output"));
    }
    Ok(message)
}

/// The Conventional-Commits, print-only prompt GitCat pre-fills for an ollama
/// default (see [`suggest_commit_msg_command`]). Single-quoted example inside so
/// the whole thing can sit in a double-quoted shell argument unescaped.
const OLLAMA_COMMIT_PROMPT: &str = "You write git commit messages. From the staged diff on stdin, output ONLY a Conventional Commits message: a 'type(scope): subject' line under 72 chars, then optionally a blank line and a short body. No preamble, no code fences.";

/// Pick a chat model from `ollama list`'s stdout: its first column (NAME) after
/// the header row, preferring one that isn't obviously an embedding model (whose
/// name usually contains "embed" and can't do chat), else just the first.
fn first_ollama_chat_model(list_stdout: &str) -> Option<&str> {
    let models: Vec<&str> = list_stdout
        .lines()
        .skip(1) // header: NAME  ID  SIZE  MODIFIED
        .filter_map(|l| l.split_whitespace().next())
        .filter(|m| !m.is_empty())
        .collect();
    models
        .iter()
        .find(|m| !m.to_lowercase().contains("embed"))
        .or_else(|| models.first())
        .copied()
}

/// Best-effort suggestion for the commit-message command when the machine has
/// `ollama`: if it's installed AND at least one model is pulled, return a
/// ready-to-run default (`git diff --staged | ollama run <model> …`) using the
/// first chat model. `Ok(None)` when ollama isn't found or no model is pulled.
///
/// This ONLY builds a string for the user to review and Save in the External
/// Tools form — GitCat never runs ollama itself here, and the AI-agnostic
/// contract is unchanged: the command only ever runs LATER, once the user has
/// saved it, as the same user-configured shell-out every other commit-message
/// command uses (see [`run_commit_msg_command`]).
///
/// JS: `commands.suggestCommitMsgCommand()`.
#[tauri::command]
#[specta::specta]
pub async fn suggest_commit_msg_command() -> Result<Option<String>, String> {
    crate::blocking::run_blocking(ollama_default_commit_command).await
}

/// How ollama's CLI was located, so the suggested command references it the
/// same way it was found.
enum OllamaExe {
    /// Bare `ollama`, found on PATH — portable, so the suggestion uses it as-is.
    OnPath,
    /// An absolute path from a known install dir, used when PATH didn't have it.
    /// This is the common WINDOWS case: ollama's installer adds `ollama.exe` to
    /// the user PATH, but a GUI process launched from an explorer that started
    /// BEFORE that update never inherits it (Windows only broadcasts env changes
    /// to new processes), so a still-running GitCat can't see ollama even though
    /// it's installed and running. Referencing the absolute path also means the
    /// SAVED command runs later regardless of PATH.
    At(PathBuf),
}

/// Run `<exe> list` with the standard non-interactive + no-console-window +
/// timeout treatment. A missing binary surfaces as an `Err` from spawn; a
/// hung one as a timeout — the caller treats either as "not here".
fn run_ollama_list(exe: &str) -> std::io::Result<std::process::Output> {
    let mut c = std::process::Command::new(exe);
    c.arg("list").no_console_window();
    crate::procutil::output_with_timeout(c, std::time::Duration::from_secs(8))
}

/// Well-known ollama install locations to probe when it isn't on PATH. Pure
/// (env values passed in) so the Windows layout is testable on any platform —
/// hence always compiled (only CALLED on Windows, so dead_code is allowed off it).
#[allow(dead_code)]
fn windows_ollama_paths(local_appdata: Option<String>, program_files: Option<String>) -> Vec<PathBuf> {
    let mut v = Vec::new();
    // The default per-user install (the overwhelmingly common one).
    if let Some(la) = local_appdata {
        v.push(PathBuf::from(la).join("Programs").join("Ollama").join("ollama.exe"));
    }
    // A machine-wide install.
    if let Some(pf) = program_files {
        v.push(PathBuf::from(pf).join("Ollama").join("ollama.exe"));
    }
    v
}

#[cfg(windows)]
fn ollama_candidate_paths() -> Vec<PathBuf> {
    windows_ollama_paths(std::env::var("LOCALAPPDATA").ok(), std::env::var("ProgramFiles").ok())
}

#[cfg(not(windows))]
fn ollama_candidate_paths() -> Vec<PathBuf> {
    // Homebrew (Apple Silicon + Intel), the macOS .app's CLI symlink target, and
    // the usual Linux locations; plus a per-user ~/.local/bin install.
    let mut v: Vec<PathBuf> =
        ["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama", "/usr/bin/ollama"].iter().map(PathBuf::from).collect();
    if let Some(home) = std::env::var_os("HOME") {
        v.push(PathBuf::from(home).join(".local").join("bin").join("ollama"));
    }
    v
}

/// Locate a working ollama CLI and its `list` output: bare on PATH first
/// (portable), then any known install dir that exists on disk. `None` if none
/// answered a successful `list`.
fn resolve_ollama() -> Option<(OllamaExe, std::process::Output)> {
    if let Ok(o) = run_ollama_list("ollama") {
        if o.status.success() {
            return Some((OllamaExe::OnPath, o));
        }
    }
    for p in ollama_candidate_paths() {
        if !p.exists() {
            continue;
        }
        if let Ok(o) = run_ollama_list(&p.to_string_lossy()) {
            if o.status.success() {
                return Some((OllamaExe::At(p), o));
            }
        }
    }
    None
}

/// Build the pre-filled `git diff --staged | ollama run …` suggestion, quoting
/// an absolute path if it contains a space so the saved shell command parses.
fn build_ollama_command(exe: &OllamaExe, model: &str) -> String {
    let exe_ref = match exe {
        OllamaExe::OnPath => "ollama".to_string(),
        OllamaExe::At(p) => {
            let s = p.to_string_lossy();
            if s.contains(' ') {
                format!("\"{s}\"")
            } else {
                s.into_owned()
            }
        }
    };
    format!("git diff --staged | {exe_ref} run {model} --hidethinking \"{OLLAMA_COMMIT_PROMPT}\"")
}

fn ollama_default_commit_command() -> Result<Option<String>, String> {
    let Some((exe, out)) = resolve_ollama() else {
        return Ok(None);
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    Ok(first_ollama_chat_model(&stdout).map(|m| build_ollama_command(&exe, m)))
}

/// Remove ANSI escape sequences (CSI cursor/colour codes, OSC, lone ESC) from a
/// tool's output. `ollama run` and many other CLIs stream a spinner + cursor
/// control even when their output is piped, not a TTY; without this those raw
/// escapes leak into the commit box, or — on a non-zero exit — become the whole
/// "error message", hiding the real cause. Char-based so multibyte UTF-8 in the
/// message survives intact.
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.peek().copied() {
            // CSI (ESC [ … final byte in @..~) — colours, cursor moves, `?`-modes.
            Some('[') => {
                chars.next();
                while let Some(&pc) = chars.peek() {
                    chars.next();
                    if ('@'..='~').contains(&pc) {
                        break;
                    }
                }
            }
            // OSC (ESC ] … terminated by BEL or ST `ESC \`).
            Some(']') => {
                chars.next();
                while let Some(c2) = chars.next() {
                    if c2 == '\u{7}' {
                        break;
                    }
                    if c2 == '\u{1b}' {
                        if chars.peek() == Some(&'\\') {
                            chars.next();
                        }
                        break;
                    }
                }
            }
            // Lone ESC or a two-char sequence — drop the ESC (and the next char).
            _ => {
                chars.next();
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Command: open_diff_tool (FIRE-AND-FORGET spawn — read-only, see module doc)
// ---------------------------------------------------------------------------

/// JS: `commands.openDiffTool(path, file, staged, fromRev, toRev)`.
///
/// `staged` and a rev range are mutually exclusive; if a range is given, both
/// `fromRev`/`toRev` must be given (or neither). Refuses cleanly (spawns
/// nothing) when no tool is configured (and none of the user's own gitconfig
/// either), pointing at the settings entry point.
///
/// FIRE-AND-FORGET: spawns and returns immediately — nothing about git state
/// changes from viewing a diff, so there is nothing to wait for or report
/// back.
///
/// **Accepted limitation**: because this is mandated fire-and-forget, if the
/// resolved tool `name` is one git doesn't actually know (a typo, or a
/// built-in name the installed git version doesn't ship) with no `cmd`
/// override, the spawned process fails fast (`git difftool` exits 128 with a
/// clear stderr) but this command never inspects that exit code — the user
/// gets no in-app error, only whatever a dev-mode terminal shows. Mitigated
/// by the settings modal's own hint text, not solved here.
///
/// BUG FIX: was a plain (non-async) `fn` — `open_diff_tool_inner` opens the
/// repository with git2 (`crate::trust::open_repo`) before it ever spawns the
/// external tool, and on a WSL/UNC path that open can itself stall for real
/// seconds (the same class of stall `dashboard_repo_status`/`workdir_status`
/// were fixed for). Even though the spawn itself is fire-and-forget, that
/// leading git2 open still ran inline on Tauri's main thread, freezing the
/// whole app window for its duration. `async fn` + `run_blocking` moves the
/// whole body onto Tauri's blocking-task thread pool.
#[tauri::command]
#[specta::specta]
pub async fn open_diff_tool(
    app: AppHandle<Wry>,
    path: String,
    file: String,
    staged: bool,
    from_rev: Option<String>,
    to_rev: Option<String>,
) -> Result<(), String> {
    crate::blocking::run_blocking(move || {
        let settings = load_from(&settings_path(&app)?)?;
        // ACTIVE named diff tool > singleton `diff_tool` (then, inside the
        // inner, > git config diff.tool) — see `configured_diff_tool`.
        open_diff_tool_inner(configured_diff_tool(&settings), &path, &file, staged, from_rev, to_rev)
    })
    .await
}

/// Plain, `AppHandle`-free inner (same split as `watch.rs`/`git_bisect.rs`/
/// `repo_registry.rs`) so the integration suite can call this directly with a
/// FAKE tool `cmd` (a short shell script), never a real GUI tool.
pub fn open_diff_tool_inner(
    configured: Option<ExternalTool>,
    path: &str,
    file: &str,
    staged: bool,
    from_rev: Option<String>,
    to_rev: Option<String>,
) -> Result<(), String> {
    validate_arg(file)?;
    if let Some(r) = &from_rev {
        validate_arg(r)?;
    }
    if let Some(r) = &to_rev {
        validate_arg(r)?;
    }
    if from_rev.is_some() != to_rev.is_some() {
        return Err(ierr("err_tools.rev_range_both_or_neither"));
    }
    if staged && from_rev.is_some() {
        return Err(ierr("err_tools.range_and_staged_exclusive"));
    }
    if let Err(e) = crate::trust::open_repo(path) {
        return Err(ierrp("err_tools.cannot_open_repo_cap", &[("detail", e.message())]));
    }
    let tool = resolve_diff_tool(path, configured).ok_or_else(|| ierr("err_tools.no_diff_tool"))?;
    let args = build_difftool_argv(file, staged, &from_rev, &to_rev, &tool);
    std::process::Command::new("git")
        .no_console_window()
        .arg("-C")
        .arg(path)
        .args(&args)
        .spawn()
        .map_err(|e| ierrp("err_tools.could_not_launch_difftool", &[("detail", &e.to_string())]))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Command: resolve_conflict_with_external_tool (BLOCKING — needs the outcome)
// ---------------------------------------------------------------------------

/// JS: `commands.resolveConflictWithExternalTool(path, file)`. BLOCKS on the
/// mergetool subprocess (needs the outcome). Returns `conflict::ResolveResult`
/// directly (reused, not duplicated — same `{ok, remaining, message}` shape
/// and same non-`Result` "never rejects" contract as `resolve_conflict_file`).
///
/// BUG FIX: was a plain (non-async) `fn`, and of every command fixed in this
/// pass this is the worst instance of the bug: `resolve_conflict_with_
/// external_tool_inner` runs `git mergetool` via `safety::run_git`'s
/// `Command::output`, which blocks until that subprocess exits — and that
/// subprocess is an interactive GUI diff/merge tool the USER is actively
/// editing in, with no timeout, so the wait is unbounded and entirely at the
/// user's own pace (seconds to however long they take to finish resolving).
/// As a plain sync command this froze the entire app window — not just the
/// conflict panel — for that whole open-ended duration. `async fn` +
/// `run_blocking` moves the wait onto Tauri's blocking-task thread pool so
/// the rest of the app stays responsive while the external tool is open.
#[tauri::command]
#[specta::specta]
pub async fn resolve_conflict_with_external_tool(app: AppHandle<Wry>, path: String, file: String) -> conflict::ResolveResult {
    crate::blocking::run_blocking(move || {
        let settings_path = match settings_path(&app) {
            Ok(p) => p,
            Err(e) => return conflict::ResolveResult { ok: false, remaining: 0, message: e, cancelled: false },
        };
        let settings = match load_from(&settings_path) {
            Ok(s) => s,
            Err(e) => return conflict::ResolveResult { ok: false, remaining: 0, message: e, cancelled: false },
        };
        // ACTIVE named merge tool > singleton `merge_tool` (then, inside the
        // inner, > git config merge.tool) — see `configured_merge_tool`.
        // A job, so waiting on a tool that never returns can be cancelled.
        let tool = configured_merge_tool(&settings);
        crate::jobs::run_job(&app, crate::jobs::JobKind::Mergetool, &path, &file, || {
            resolve_conflict_with_external_tool_inner(tool, &path, &file)
        })
    })
    .await
}

/// Plain, `AppHandle`-free inner — same rationale as [`open_diff_tool_inner`].
pub fn resolve_conflict_with_external_tool_inner(configured: Option<ExternalTool>, path: &str, file: &str) -> conflict::ResolveResult {
    if let Err(e) = validate_arg(file) {
        return conflict::ResolveResult { ok: false, remaining: 0, message: e, cancelled: false };
    }
    // A double-quote in the filename makes real `git mergetool` fail with a
    // confusing, unexplained "file not found" (an adversarial review
    // isolated this to a quoting bug in git's own `git-mergetool--lib.sh`,
    // reproduced with plain git and no GitCat code involved at all —
    // `open_diff_tool` is unaffected, confirmed separately). Not exploitable
    // (fails closed, no corruption) but worth a clear upfront message rather
    // than forwarding git's misleading one.
    if file.contains('"') {
        return conflict::ResolveResult {
            ok: false,
            remaining: remaining_conflicts(path),
            message: ierrp("err_tools.filename_double_quote", &[("file", &format!("{file:?}"))]),
            cancelled: false,
        };
    }
    let repo = match crate::trust::open_repo(path) {
        Ok(r) => r,
        Err(e) => {
            return conflict::ResolveResult {
                ok: false,
                remaining: 0,
                message: ierrp("err_tools.cannot_open_repo_cap", &[("detail", e.message())]),
                cancelled: false,
            }
        }
    };
    // SAME allowlist as `resolve_conflict_file` (`conflict::detect_op`,
    // `pub(crate)` — see conflict.rs's own doc comment): only ever act inside
    // an op GitCat itself snapshotted and can Abort/Continue from the app.
    let op = match conflict::detect_op(&repo) {
        Ok(o) => o,
        Err(e) => {
            return conflict::ResolveResult {
                ok: false,
                remaining: 0,
                message: ierrp("err_tools.cannot_inspect_repo_state", &[("detail", e.message())]),
                cancelled: false,
            }
        }
    };
    if !matches!(op, "cherry-pick" | "merge" | "rebase" | "revert" | "stash" | "merge-squash" | "am") {
        return conflict::ResolveResult {
            ok: false,
            remaining: 0,
            message: ierrp("err_tools.not_in_conflict_op", &[("op", op)]),
            cancelled: false,
        };
    }
    let tool = match resolve_merge_tool(path, configured) {
        Some(t) => t,
        None => {
            return conflict::ResolveResult {
                ok: false,
                remaining: 0,
                message: ierr("err_tools.no_merge_tool"),
                cancelled: false,
            }
        }
    };
    // Captured BEFORE invoking the tool — see the safety-net check below.
    let file_path = Path::new(path).join(file);
    let before = std::fs::read(&file_path).ok();

    let args = build_mergetool_argv(file, &tool);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    // Not `safety::run_git`: that runs under SUBPROCESS_TIMEOUT (20 s), which
    // killed the tool while the user was still resolving in it.
    let job = crate::cancel_cleanup::Cancellable::arm(path);
    let out = match run_mergetool(path, &arg_refs, job.token()) {
        Ok(o) => o,
        // The tool is gone, not the conflict: the file is still unresolved.
        Err(e) if crate::procutil::is_cancelled_ierr(&e) => {
            return conflict::ResolveResult {
                ok: false,
                remaining: remaining_conflicts(path),
                message: job.finish(path, "err_history.mergetool_cancelled", false, None),
                cancelled: true,
            }
        }
        Err(e) => {
            return conflict::ResolveResult {
                ok: false,
                remaining: remaining_conflicts(path),
                message: ierrp("err_tools.could_not_run_mergetool", &[("detail", &e)]),
                cancelled: false,
            }
        }
    };
    let remaining = remaining_conflicts(path);
    if out.ok {
        // Independent safety net, NOT relying on git's own `trustExitCode`
        // machinery: `mergetool.<name>.trustExitCode=true` is REQUIRED for
        // any non-interactive custom `cmd` to work at all (empirically
        // re-confirmed: WITHOUT it, git's own mtime/backup-based "did
        // $MERGED change" heuristic reports "seems unchanged" and fails
        // EVEN for a tool that genuinely wrote a correct resolution — so
        // removing it would break the happy path, not just the failure
        // case below) — but that same blind exit-code trust means a tool
        // that exits 0 WITHOUT actually touching the file (crashed,
        // misconfigured, the user closed it without doing anything) gets
        // reported as a successful resolution and auto-staged verbatim,
        // conflict markers and all. An adversarial review reproduced this
        // exactly. Since we can't trust git's own signal here, compare the
        // file's raw bytes before/after ourselves: if content is BYTE-
        // IDENTICAL to what it was before the tool ran, the tool provably
        // changed nothing, regardless of what git/the exit code claims.
        let after = std::fs::read(&file_path).ok();
        let genuinely_unchanged = before.is_some() && before == after;
        if genuinely_unchanged {
            return conflict::ResolveResult {
                ok: false,
                remaining,
                message: ierrp("err_tools.tool_changed_nothing", &[("file", file)]),
                cancelled: false,
            };
        }
        let message = if remaining == 0 {
            ierrp("err_tools.resolved_all_done", &[("file", file)])
        } else {
            ierrp("err_tools.resolved_some_remaining", &[("file", file), ("remaining", &remaining.to_string())])
        };
        conflict::ResolveResult { ok: true, remaining, message, cancelled: false }
    } else {
        let stderr = err_msg(&out);
        let message = if !stderr.is_empty() {
            stderr
        } else {
            ierrp("err_tools.tool_no_success", &[("file", file)])
        };
        conflict::ResolveResult { ok: false, remaining, message, cancelled: false }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ollama_model_parse_picks_first_and_prefers_a_chat_model() {
        // Typical `ollama list` output: header row, then one row per model.
        let out = "NAME               ID            SIZE      MODIFIED\n\
                   llama3.2:latest    a80c4f17acd5  2.0 GB    2 days ago\n\
                   qwen2.5:7b         845dbda0ea48  4.7 GB    1 week ago\n";
        assert_eq!(first_ollama_chat_model(out), Some("llama3.2:latest"));

        // An embedding model listed first is skipped in favour of a chat model.
        let out2 = "NAME                    ID            SIZE      MODIFIED\n\
                    nomic-embed-text:latest 0a109f422b47  274 MB    3 days ago\n\
                    gemma2:latest           ff02c3702f32  5.4 GB    5 days ago\n";
        assert_eq!(first_ollama_chat_model(out2), Some("gemma2:latest"));

        // Only an embedding model? Fall back to it rather than nothing.
        let out3 = "NAME                    ID            SIZE      MODIFIED\n\
                    nomic-embed-text:latest 0a109f422b47  274 MB    3 days ago\n";
        assert_eq!(first_ollama_chat_model(out3), Some("nomic-embed-text:latest"));

        // No models (header only, or empty) => no suggestion.
        assert_eq!(first_ollama_chat_model("NAME  ID  SIZE  MODIFIED\n"), None);
        assert_eq!(first_ollama_chat_model(""), None);
    }

    #[test]
    fn windows_ollama_paths_covers_per_user_then_machine_wide_installs() {
        // Assert by path COMPONENTS, not the joined string — PathBuf::join uses
        // '/' on the Linux CI host but '\' on Windows, so a literal string
        // compare would be a false negative off-Windows.
        let v = windows_ollama_paths(
            Some(r"C:\Users\me\AppData\Local".to_string()),
            Some(r"C:\Program Files".to_string()),
        );
        assert_eq!(v.len(), 2);
        // Per-user: %LOCALAPPDATA%\Programs\Ollama\ollama.exe
        assert!(v[0].to_string_lossy().starts_with(r"C:\Users\me\AppData\Local"));
        assert!(v[0].ends_with(PathBuf::from("Programs").join("Ollama").join("ollama.exe")));
        // Machine-wide: %ProgramFiles%\Ollama\ollama.exe
        assert!(v[1].to_string_lossy().starts_with(r"C:\Program Files"));
        assert!(v[1].ends_with(PathBuf::from("Ollama").join("ollama.exe")));
        assert_eq!(v[1].file_name().unwrap(), "ollama.exe");

        // A missing env var just drops that candidate rather than panicking.
        assert_eq!(windows_ollama_paths(None, None), Vec::<PathBuf>::new());
    }

    #[test]
    fn build_ollama_command_uses_bare_name_on_path_and_quotes_a_spaced_abspath() {
        let bare = build_ollama_command(&OllamaExe::OnPath, "llama3.2:latest");
        assert!(bare.starts_with("git diff --staged | ollama run llama3.2:latest --hidethinking "));

        // No space => used verbatim (the common %LOCALAPPDATA% path has none).
        let plain = build_ollama_command(
            &OllamaExe::At(PathBuf::from(r"C:\Users\me\AppData\Local\Programs\Ollama\ollama.exe")),
            "gemma2:latest",
        );
        assert!(plain.contains(r"| C:\Users\me\AppData\Local\Programs\Ollama\ollama.exe run gemma2:latest "));

        // A space => quoted so the saved shell command still parses.
        let spaced =
            build_ollama_command(&OllamaExe::At(PathBuf::from(r"C:\Program Files\Ollama\ollama.exe")), "qwen2.5:7b");
        assert!(spaced.contains(r#"| "C:\Program Files\Ollama\ollama.exe" run qwen2.5:7b "#));
    }

    #[test]
    fn resolve_editor_command_uses_active_editor_tool() {
        let mut s = ToolSettings::default();
        assert_eq!(resolve_editor_command(&s), None);
        upsert_named_tool(&mut s, NamedTool { id: "code".into(), name: "VS Code".into(), kind: ToolKind::Editor, cmd: "code {path}".into() }).unwrap();
        assert_eq!(resolve_editor_command(&s), None, "no active selection");
        set_active_tool_in(&mut s, ToolKind::Editor, Some("code".into())).unwrap();
        assert_eq!(resolve_editor_command(&s).as_deref(), Some("code {path}"));
        // A blank command resolves to None.
        s.tools[0].cmd = "  ".into();
        assert_eq!(resolve_editor_command(&s), None);
        // Removing the tool clears the active id.
        s.tools[0].cmd = "code {path}".into();
        remove_named_tool_from(&mut s, "code");
        assert!(s.active_editor_tool_id.is_none());
    }

    #[test]
    #[cfg(unix)]
    fn build_editor_command_quotes_path_with_spaces() {
        assert_eq!(build_editor_command("code {path}", Path::new("/tmp/a b")), "code '/tmp/a b'");
        assert_eq!(build_editor_command("ed {path} {path}", Path::new("/tmp/it's")), r"ed '/tmp/it'\''s' '/tmp/it'\''s'");
    }

    #[test]
    #[cfg(windows)]
    fn build_editor_command_quotes_path_with_spaces() {
        assert_eq!(build_editor_command("code {path}", Path::new(r"C:\a b")), r#"code "C:\a b""#);
    }

    #[test]
    #[cfg(unix)]
    fn build_editor_command_appends_when_no_placeholder() {
        assert_eq!(build_editor_command("zed", Path::new("/tmp/x")), "zed '/tmp/x'");
    }

    #[test]
    #[cfg(windows)]
    fn build_editor_command_appends_when_no_placeholder() {
        assert_eq!(build_editor_command("zed", Path::new(r"C:\x")), r#"zed "C:\x""#);
    }

    #[test]
    fn settings_roundtrip_keeps_active_editor() {
        let dir = temp_dir("editor-roundtrip");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        let mut s = ToolSettings::default();
        upsert_named_tool(&mut s, NamedTool { id: "code".into(), name: "VS Code".into(), kind: ToolKind::Editor, cmd: "code {path}".into() }).unwrap();
        set_active_tool_in(&mut s, ToolKind::Editor, Some("code".into())).unwrap();
        save_to(&path, &s).unwrap();
        let loaded = load_from(&path).unwrap();
        assert_eq!(loaded.active_editor_tool_id.as_deref(), Some("code"));
        assert_eq!(loaded.tools[0].kind, ToolKind::Editor);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn v1_file_without_editor_field_loads_none() {
        let dir = temp_dir("editor-v1");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        std::fs::write(&path, r#"{"version":1,"diff_tool":null,"merge_tool":null,"commit_msg_command":null}"#).unwrap();
        let loaded = load_from(&path).unwrap();
        assert!(loaded.active_editor_tool_id.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn temp_dir(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "gitcat-tool-settings-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ))
    }

    #[test]
    fn missing_file_loads_as_default_not_an_error() {
        let dir = temp_dir("missing");
        let path = dir.join(FILE_NAME);
        assert!(!path.exists());
        let settings = load_from(&path).expect("missing file should load default, not error");
        assert!(settings.diff_tool.is_none());
        assert!(settings.merge_tool.is_none());
    }

    #[test]
    fn corrupt_file_recovers_as_default_and_backs_up_the_original_bytes() {
        let dir = temp_dir("corrupt");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        std::fs::write(&path, "not json at all").unwrap();
        let result = load_from(&path).expect("corrupt file should recover, not hard-error and lock out the settings modal");
        assert!(result.diff_tool.is_none());
        assert!(result.merge_tool.is_none());
        assert!(!path.exists(), "the corrupt file must be renamed aside");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = temp_dir("roundtrip");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);

        let settings = ToolSettings {
            diff_tool: Some(ExternalTool { name: "meld".into(), cmd: None }),
            merge_tool: Some(ExternalTool { name: "mytool".into(), cmd: Some("mytool $BASE $LOCAL $REMOTE $MERGED".into()) }),
            commit_msg_command: Some("aicommit".into()),
            ..Default::default()
        };
        save_to(&path, &settings).expect("save_to failed");

        let loaded = load_from(&path).expect("load_from failed");
        assert_eq!(loaded.commit_msg_command.as_deref(), Some("aicommit"));
        assert_eq!(loaded.diff_tool.as_ref().unwrap().name, "meld");
        assert!(loaded.diff_tool.as_ref().unwrap().cmd.is_none());
        assert_eq!(loaded.merge_tool.as_ref().unwrap().name, "mytool");
        assert_eq!(loaded.merge_tool.as_ref().unwrap().cmd.as_deref(), Some("mytool $BASE $LOCAL $REMOTE $MERGED"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_writers_never_lose_a_write() {
        // Regression-shaped test mirroring repo_registry.rs's own: several
        // threads each save a DIFFERENT settings value under the same lock;
        // the final state must be exactly one of the writes, never a
        // corrupted half-write from an unlocked race.
        let dir = temp_dir("concurrent");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);

        const WRITERS: usize = 12;
        std::thread::scope(|scope| {
            for i in 0..WRITERS {
                let path = &path;
                scope.spawn(move || {
                    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
                    let mut settings = load_from(path).expect("load under lock should succeed");
                    settings.diff_tool = Some(ExternalTool { name: format!("tool{i}"), cmd: None });
                    save_to(path, &settings).expect("save under lock should succeed");
                });
            }
        });

        let settings = load_from(&path).expect("final load should succeed");
        let name = settings.diff_tool.expect("some writer's value must have survived").name;
        assert!(name.starts_with("tool"), "unexpected/corrupted final value: {name:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalize_tool_blank_name_clears() {
        let t = ExternalTool { name: "   ".into(), cmd: Some("whatever".into()) };
        assert!(normalize_tool(Some(t)).unwrap().is_none());
        assert!(normalize_tool(None).unwrap().is_none());
    }

    #[test]
    fn normalize_tool_invalid_charset_rejected() {
        let t = ExternalTool { name: "diff.tool".into(), cmd: None };
        let err = normalize_tool(Some(t)).unwrap_err();
        assert!(err.contains("err_tools.tool_name_charset"), "unexpected message: {err}");
    }

    #[test]
    fn normalize_tool_blank_cmd_becomes_none() {
        let t = ExternalTool { name: "meld".into(), cmd: Some("   ".into()) };
        let normalized = normalize_tool(Some(t)).unwrap().unwrap();
        assert_eq!(normalized.name, "meld");
        assert!(normalized.cmd.is_none());
    }

    #[test]
    fn normalize_tool_trims_whitespace() {
        let t = ExternalTool { name: "  meld  ".into(), cmd: Some("  cat $LOCAL  ".into()) };
        let normalized = normalize_tool(Some(t)).unwrap().unwrap();
        assert_eq!(normalized.name, "meld");
        assert_eq!(normalized.cmd.as_deref(), Some("cat $LOCAL"));
    }

    // -----------------------------------------------------------------------
    // PER-44: named tools — validation, list mutations, resolver precedence,
    // and the v1 -> v2 lossless migration.
    // -----------------------------------------------------------------------

    fn diff_tool(id: &str, cmd: &str) -> NamedTool {
        NamedTool { id: id.into(), name: format!("{id} label"), kind: ToolKind::Diff, cmd: cmd.into() }
    }

    #[test]
    fn normalize_named_tool_validates_id_name_and_cmd() {
        // Good: id trimmed, still valid; name/cmd trimmed.
        let ok = normalize_named_tool(NamedTool {
            id: "  my-diff2  ".into(),
            name: "  My Diff  ".into(),
            kind: ToolKind::Diff,
            cmd: "  code --wait --diff $LOCAL $REMOTE  ".into(),
        })
        .unwrap();
        assert_eq!(ok.id, "my-diff2");
        assert_eq!(ok.name, "My Diff");
        assert_eq!(ok.cmd, "code --wait --diff $LOCAL $REMOTE");

        // Bad id charsets: a dot (unescapable in git's -c subsection shorthand),
        // uppercase, underscore, and a leading hyphen are all rejected.
        for bad in ["my.tool", "MyTool", "my_tool", "-tool", ""] {
            assert!(
                normalize_named_tool(NamedTool { id: bad.into(), name: "n".into(), kind: ToolKind::Diff, cmd: "c".into() }).is_err(),
                "id {bad:?} should be rejected"
            );
        }
        // Blank name and blank cmd are each rejected.
        assert!(normalize_named_tool(NamedTool { id: "ok".into(), name: "  ".into(), kind: ToolKind::Diff, cmd: "c".into() }).is_err());
        assert!(normalize_named_tool(NamedTool { id: "ok".into(), name: "n".into(), kind: ToolKind::Diff, cmd: "  ".into() }).is_err());
    }

    #[test]
    fn upsert_named_tool_adds_then_updates_in_place_by_id() {
        let mut s = ToolSettings::default();
        upsert_named_tool(&mut s, diff_tool("vscode", "code --diff $LOCAL $REMOTE")).unwrap();
        upsert_named_tool(&mut s, NamedTool { id: "meldy".into(), name: "Meld".into(), kind: ToolKind::Merge, cmd: "meld".into() }).unwrap();
        assert_eq!(s.tools.len(), 2);
        // Same id => replace in place, not append.
        upsert_named_tool(&mut s, diff_tool("vscode", "code --new $LOCAL $REMOTE")).unwrap();
        assert_eq!(s.tools.len(), 2);
        assert_eq!(s.tools.iter().find(|t| t.id == "vscode").unwrap().cmd, "code --new $LOCAL $REMOTE");
    }

    #[test]
    fn set_active_tool_in_requires_an_existing_tool_of_that_kind() {
        let mut s = ToolSettings::default();
        upsert_named_tool(&mut s, diff_tool("vscode", "code --diff $LOCAL $REMOTE")).unwrap();
        // Selecting a diff tool that exists: ok.
        set_active_tool_in(&mut s, ToolKind::Diff, Some("vscode".into())).unwrap();
        assert_eq!(s.active_diff_tool_id.as_deref(), Some("vscode"));
        // Selecting it as a MERGE tool (wrong kind) is rejected.
        assert!(set_active_tool_in(&mut s, ToolKind::Merge, Some("vscode".into())).is_err());
        // An unknown id is rejected.
        assert!(set_active_tool_in(&mut s, ToolKind::Diff, Some("nope".into())).is_err());
        // Clearing (None) always ok.
        set_active_tool_in(&mut s, ToolKind::Diff, None).unwrap();
        assert!(s.active_diff_tool_id.is_none());
    }

    #[test]
    fn removing_the_active_tool_clears_the_active_selection() {
        let mut s = ToolSettings::default();
        upsert_named_tool(&mut s, diff_tool("vscode", "code --diff $LOCAL $REMOTE")).unwrap();
        set_active_tool_in(&mut s, ToolKind::Diff, Some("vscode".into())).unwrap();
        remove_named_tool_from(&mut s, "vscode");
        assert!(s.tools.is_empty());
        assert!(s.active_diff_tool_id.is_none(), "a removed tool must not stay selected as active");
    }

    #[test]
    fn configured_diff_tool_precedence_active_named_then_singleton_then_none() {
        // No named tools, no singleton => None (would fall through to gitconfig).
        let mut s = ToolSettings::default();
        assert!(configured_diff_tool(&s).is_none());

        // Singleton only => the singleton.
        s.diff_tool = Some(ExternalTool { name: "meld".into(), cmd: None });
        assert_eq!(configured_diff_tool(&s).unwrap().name, "meld");

        // An active named diff tool OUTRANKS the singleton, and is exposed with
        // its `id` as the git tool name and its `cmd` as the override.
        upsert_named_tool(&mut s, diff_tool("vscode", "code --diff $LOCAL $REMOTE")).unwrap();
        set_active_tool_in(&mut s, ToolKind::Diff, Some("vscode".into())).unwrap();
        let resolved = configured_diff_tool(&s).unwrap();
        assert_eq!(resolved.name, "vscode");
        assert_eq!(resolved.cmd.as_deref(), Some("code --diff $LOCAL $REMOTE"));

        // Deselecting the named tool falls back to the singleton again.
        set_active_tool_in(&mut s, ToolKind::Diff, None).unwrap();
        assert_eq!(configured_diff_tool(&s).unwrap().name, "meld");
    }

    #[test]
    fn resolve_commit_command_precedence_active_named_then_singleton() {
        let mut s = ToolSettings::default();
        assert!(resolve_commit_command(&s).is_none());

        s.commit_msg_command = Some("aicommit".into());
        assert_eq!(resolve_commit_command(&s).as_deref(), Some("aicommit"));

        upsert_named_tool(&mut s, NamedTool {
            id: "ollama".into(),
            name: "Ollama".into(),
            kind: ToolKind::Commit,
            cmd: "git diff --staged | ollama run x".into(),
        })
        .unwrap();
        set_active_tool_in(&mut s, ToolKind::Commit, Some("ollama".into())).unwrap();
        assert_eq!(resolve_commit_command(&s).as_deref(), Some("git diff --staged | ollama run x"));
    }

    #[test]
    fn v1_file_migrates_losslessly_keeping_its_singletons() {
        // A byte-for-byte v1 file: singletons present, NO tools/active_* keys.
        let dir = temp_dir("v1-migrate");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        std::fs::write(
            &path,
            r#"{"version":1,"diff_tool":{"name":"meld","cmd":null},"merge_tool":{"name":"kdiff3","cmd":null},"commit_msg_command":"aicommit"}"#,
        )
        .unwrap();

        let s = load_from(&path).expect("a v1 file must still load, not trip corrupt-recovery");
        // Singletons survive untouched.
        assert_eq!(s.diff_tool.as_ref().unwrap().name, "meld");
        assert_eq!(s.merge_tool.as_ref().unwrap().name, "kdiff3");
        assert_eq!(s.commit_msg_command.as_deref(), Some("aicommit"));
        // New fields default empty — behavior is identical to before.
        assert!(s.tools.is_empty());
        assert!(s.active_diff_tool_id.is_none() && s.active_merge_tool_id.is_none() && s.active_commit_tool_id.is_none());
        // The file is NOT rewritten just by reading it (a rename-aside would
        // have removed it) — it's still there.
        assert!(path.exists());

        // Re-saving upgrades it to v2 while still preserving the singletons.
        save_to(&path, &s).unwrap();
        let reloaded = load_from(&path).unwrap();
        assert_eq!(reloaded.diff_tool.as_ref().unwrap().name, "meld");
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"version\": 2"), "save must rewrite as v2: {raw}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn named_tools_round_trip_through_save_and_load() {
        let dir = temp_dir("named-roundtrip");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);

        let mut s = ToolSettings::default();
        upsert_named_tool(&mut s, diff_tool("vscode", "code --diff $LOCAL $REMOTE")).unwrap();
        upsert_named_tool(&mut s, NamedTool { id: "p4".into(), name: "P4Merge".into(), kind: ToolKind::Merge, cmd: "p4merge".into() }).unwrap();
        set_active_tool_in(&mut s, ToolKind::Diff, Some("vscode".into())).unwrap();
        save_to(&path, &s).unwrap();

        let loaded = load_from(&path).unwrap();
        assert_eq!(loaded.tools.len(), 2);
        assert_eq!(loaded.active_diff_tool_id.as_deref(), Some("vscode"));
        let vscode = loaded.tools.iter().find(|t| t.id == "vscode").unwrap();
        assert_eq!(vscode.kind, ToolKind::Diff);
        assert_eq!(vscode.cmd, "code --diff $LOCAL $REMOTE");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_difftool_argv_unstaged_no_range() {
        let tool = ExternalTool { name: "meld".into(), cmd: None };
        let args = build_difftool_argv("f.txt", false, &None, &None, &tool);
        assert_eq!(args, vec!["difftool", "-y", "-t", "meld", "--", "f.txt"]);
    }

    #[test]
    fn build_difftool_argv_staged() {
        let tool = ExternalTool { name: "meld".into(), cmd: None };
        let args = build_difftool_argv("f.txt", true, &None, &None, &tool);
        assert_eq!(args, vec!["difftool", "-y", "-t", "meld", "--cached", "--", "f.txt"]);
    }

    #[test]
    fn build_difftool_argv_ranged_ignores_staged() {
        let tool = ExternalTool { name: "meld".into(), cmd: None };
        let args = build_difftool_argv("f.txt", true, &Some("abc^".into()), &Some("abc".into()), &tool);
        assert_eq!(args, vec!["difftool", "-y", "-t", "meld", "abc^..abc", "--", "f.txt"]);
    }

    #[test]
    fn build_difftool_argv_custom_cmd_adds_override() {
        let tool = ExternalTool { name: "mytool".into(), cmd: Some("code --wait --diff $LOCAL $REMOTE".into()) };
        let args = build_difftool_argv("f.txt", false, &None, &None, &tool);
        assert_eq!(
            args,
            vec!["-c", "difftool.mytool.cmd=code --wait --diff $LOCAL $REMOTE", "difftool", "-y", "-t", "mytool", "--", "f.txt"]
        );
    }

    #[test]
    fn mergetool_runner_has_no_timeout() {
        // The user resolves in the tool at their own pace; it used to run
        // under safety::run_git's 20 s SUBPROCESS_TIMEOUT and get killed.
        let opts = mergetool_options();
        assert!(opts.timeout.is_none());
        assert!(opts.cancel.is_none());
        assert!(!opts.discard_output, "the outcome needs git's stderr");
    }

    #[test]
    fn build_mergetool_argv_no_cmd_omits_override_but_keeps_trust_and_backup_flags() {
        let tool = ExternalTool { name: "opendiff".into(), cmd: None };
        let args = build_mergetool_argv("f.txt", &tool);
        assert_eq!(
            args,
            vec![
                "-c",
                "mergetool.opendiff.trustExitCode=true",
                "-c",
                "mergetool.keepBackup=false",
                "mergetool",
                "-y",
                "--tool=opendiff",
                "--",
                "f.txt"
            ]
        );
    }

    #[test]
    fn build_mergetool_argv_custom_cmd_present() {
        let tool = ExternalTool { name: "mytool".into(), cmd: Some("mytool $BASE $LOCAL $REMOTE $MERGED".into()) };
        let args = build_mergetool_argv("f.txt", &tool);
        assert_eq!(
            args,
            vec![
                "-c",
                "mergetool.mytool.cmd=mytool $BASE $LOCAL $REMOTE $MERGED",
                "-c",
                "mergetool.mytool.trustExitCode=true",
                "-c",
                "mergetool.keepBackup=false",
                "mergetool",
                "-y",
                "--tool=mytool",
                "--",
                "f.txt"
            ]
        );
    }

    #[test]
    fn validate_arg_rejects_empty_flaglike_and_newline() {
        assert!(validate_arg("").is_err());
        assert!(validate_arg("-x").is_err());
        assert!(validate_arg("a\nb").is_err());
        assert!(validate_arg("f.txt").is_ok());
    }

    // The commit-message command runner. Unix-only (the tests use POSIX shell
    // syntax); the Rust CI job runs on Linux. The Windows `cmd /C` path is the
    // same shape, exercised manually.
    #[cfg(unix)]
    #[test]
    fn run_commit_msg_command_returns_trimmed_stdout() {
        let dir = temp_dir("gen-ok");
        std::fs::create_dir_all(&dir).unwrap();
        let out = run_commit_msg_command(dir.to_str().unwrap(), "printf 'feat: add thing\\n\\nwhy it matters\\n'")
            .expect("expected success");
        assert_eq!(out, "feat: add thing\n\nwhy it matters");
    }

    #[cfg(unix)]
    #[test]
    fn run_commit_msg_command_reports_a_nonzero_exit_with_its_stderr() {
        let dir = temp_dir("gen-fail");
        std::fs::create_dir_all(&dir).unwrap();
        let err = run_commit_msg_command(dir.to_str().unwrap(), "echo boom >&2; exit 3").unwrap_err();
        assert!(err.contains("err_tools.commit_command_failed"), "got: {err}");
        assert!(err.contains("boom"), "should surface the command's stderr, got: {err}");
    }

    #[cfg(unix)]
    #[test]
    fn run_commit_msg_command_errors_when_output_is_empty() {
        let dir = temp_dir("gen-empty");
        std::fs::create_dir_all(&dir).unwrap();
        let err = run_commit_msg_command(dir.to_str().unwrap(), "true").unwrap_err();
        assert!(err.contains("err_tools.commit_command_no_output"), "got: {err}");
    }

    #[cfg(unix)]
    #[test]
    fn run_commit_msg_command_recognizes_an_interactive_tool_crash() {
        // Reproduces aicommit2's failure shape: a non-zero exit whose stderr is
        // the inquirer/readline "closed stdin" crash. The error must explain the
        // interactive mismatch, not just echo the raw stack.
        let dir = temp_dir("gen-interactive");
        std::fs::create_dir_all(&dir).unwrap();
        let err = run_commit_msg_command(
            dir.to_str().unwrap(),
            "echo 'Error [ERR_USE_AFTER_CLOSE]: readline was closed' >&2; exit 1",
        )
        .unwrap_err();
        assert!(err.contains("err_tools.interactive_command"), "should flag interactivity, got: {err}");
        assert!(!err.contains("ERR_USE_AFTER_CLOSE"), "should not dump the raw node stack, got: {err}");
    }

    #[test]
    fn strip_ansi_drops_escape_codes_and_keeps_text() {
        // The exact spinner/cursor shape `ollama run` streams.
        let raw = "\u{1b}[?2026h\u{1b}[?25l\u{1b}[1G\u{1b}[K feat: add retry \u{1b}[?25h\u{1b}[?2026l";
        assert_eq!(strip_ansi(raw).trim(), "feat: add retry");
        assert_eq!(strip_ansi("\u{1b}[32mにゃ\u{1b}[0m"), "にゃ"); // colour codes, multibyte survives
        assert_eq!(strip_ansi("plain, untouched"), "plain, untouched");
    }

    #[cfg(unix)]
    #[test]
    fn run_commit_msg_command_strips_ansi_so_the_real_error_shows() {
        let dir = temp_dir("gen-ansi");
        std::fs::create_dir_all(&dir).unwrap();
        // Spinner escapes + a real message on stderr, non-zero exit.
        let err = run_commit_msg_command(
            dir.to_str().unwrap(),
            "printf '\\033[?25l\\033[1GError: model \"x\" not found\\033[?25h' >&2; exit 1",
        )
        .unwrap_err();
        assert!(!err.contains('\u{1b}'), "must not leak raw escapes, got: {err:?}");
        assert!(err.contains("model \"x\" not found"), "the real error should survive, got: {err}");
    }
}
