//! Open a branch as a project: check it into a detached temp worktree under
//! `gitcat-peek/` so an editor can open it as a normal folder while the
//! caller's own working tree, HEAD and index stay untouched.
//!
//! The worktree is detached so the branch can stay checked out anywhere else
//! (git refuses a second checkout of the same branch, but not a detached one).
//! Each (repo, branch) maps to one deterministic dir, reused across opens.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Wry};
use tauri_plugin_opener::OpenerExt;

use crate::branch_peek::peek_dir;
use crate::i18n_err::ierrp;
use crate::tool_settings::{build_editor_command, load_from, resolve_editor_command, settings_path};
use crate::procutil::{git_timeout, run_with, RunOptions};
use crate::safety::GitOut;

/// A temp worktree ready to open. `stale` = it already existed with local
/// edits, so it was left exactly as-is (not moved to the branch's new tip).
#[derive(Serialize, specta::Type, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PeekWorktree {
    pub path: String,
    pub stale: bool,
}

/// A registered temp worktree of this repo, and whether it has local edits.
#[derive(Serialize, specta::Type, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PeekWorktreeInfo {
    pub path: String,
    pub dirty: bool,
}

/// The worktree dir is a host (Windows) temp path, but a WSL repo's git runs in
/// the distro and would take it as a path relative to the repo. Refused until
/// the path is translated.
fn refuse_wsl(repo: &str) -> Result<(), String> {
    if crate::wsl::wsl_target(repo).is_some() {
        return Err(crate::i18n_err::ierr("err_repo.peek_worktree_wsl_unsupported"));
    }
    Ok(())
}

fn failed(detail: &str) -> String {
    ierrp("err_repo.peek_worktree_failed", &[("detail", detail)])
}

/// `git -C <repo> <args>`, WSL-routed like `safety::run_git_worktree` but with
/// `git_timeout` (10 min for `worktree`/`checkout`) instead of its fixed 20s,
/// because materializing a large tree can legitimately take longer.
fn git(repo: &str, args: &[&str]) -> Result<GitOut, String> {
    let (cmd, tag) = crate::wsl::git_command_tagged(repo, args, &[]);
    let out = run_with(cmd, RunOptions { timeout: git_timeout(args), wsl: tag, ..Default::default() })
        .map_err(|e| failed(&e.into_io().to_string()))?;
    Ok(GitOut {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).trim_end().to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).trim_end().to_string(),
        code: out.status.code().unwrap_or(-1),
    })
}

fn git_ok(repo: &str, args: &[&str]) -> Result<GitOut, String> {
    let out = git(repo, args)?;
    if out.ok {
        Ok(out)
    } else {
        let detail = if out.stderr.is_empty() { out.stdout.as_str() } else { out.stderr.as_str() };
        Err(failed(detail))
    }
}

/// `<peek_dir>-wt`: sibling of the file-preview dir for the same branch, so
/// the two features never share a directory.
fn worktree_dir(repo: &str, branch: &str) -> PathBuf {
    let mut name: OsString = peek_dir(repo, branch).into_os_string();
    name.push("-wt");
    PathBuf::from(name)
}

/// The per-repo dir that holds every peek dir (file previews and worktrees).
fn repo_peek_root(repo: &str) -> PathBuf {
    peek_dir(repo, "x").parent().map(Path::to_path_buf).unwrap_or_default()
}

/// Paths from `git worktree list --porcelain`.
fn registered_worktrees(repo: &str) -> Result<Vec<PathBuf>, String> {
    let out = git_ok(repo, &["worktree", "list", "--porcelain"])?;
    Ok(out.stdout.lines().filter_map(|l| l.strip_prefix("worktree ")).map(PathBuf::from).collect())
}

fn canon(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

/// Local work that removing or moving the worktree would lose: uncommitted
/// edits, or commits made inside it that no branch/remote/tag reaches (a
/// detached HEAD's commits survive only in its own reflog, which `worktree
/// remove` drops). After a force-push the old copy also reads as local work;
/// that costs one extra confirm and is accepted.
fn has_local_work(dir: &str) -> Result<bool, String> {
    if !git_ok(dir, &["status", "--porcelain"])?.stdout.is_empty() {
        return Ok(true);
    }
    Ok(!git_ok(dir, &["rev-list", "-1", "HEAD", "--not", "--branches", "--remotes", "--tags"])?.stdout.is_empty())
}

pub fn open_branch_worktree_inner(repo: &str, branch: &str) -> Result<PeekWorktree, String> {
    refuse_wsl(repo)?;
    crate::git_write::validate_revision(branch)?;
    let dir = worktree_dir(repo, branch);
    let dir_str = dir.to_string_lossy().into_owned();

    git_ok(repo, &["worktree", "prune"])?;
    let registered = registered_worktrees(repo)?.iter().any(|p| canon(p) == canon(&dir));

    if registered {
        if has_local_work(&dir_str)? {
            return Ok(PeekWorktree { path: dir_str, stale: true });
        }
        git_ok(&dir_str, &["checkout", "-q", "--detach", branch, "--"])?;
        return Ok(PeekWorktree { path: dir_str, stale: false });
    }

    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| failed(&e.to_string()))?;
    }
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent).map_err(|e| failed(&e.to_string()))?;
    }
    git_ok(repo, &["worktree", "add", "-q", "--detach", &dir_str, branch, "--"])?;
    Ok(PeekWorktree { path: dir_str, stale: false })
}

pub fn list_peek_worktrees_inner(repo: &str) -> Result<Vec<PeekWorktreeInfo>, String> {
    refuse_wsl(repo)?;
    let root = repo_peek_root(repo);
    if !root.exists() {
        return Ok(Vec::new());
    }
    let root = canon(&root);
    let mut out = Vec::new();
    for p in registered_worktrees(repo)? {
        if canon(&p).starts_with(&root) && p.exists() {
            let path = p.to_string_lossy().into_owned();
            // A worktree git can't even status (e.g. its .git file is gone) counts
            // as dirty: that forces the confirm path instead of hiding it.
            let dirty = has_local_work(&path).unwrap_or(true);
            out.push(PeekWorktreeInfo { path, dirty });
        }
    }
    Ok(out)
}

/// Remove every registered temp worktree of this repo (dirty ones too: the
/// caller confirms first). Returns how many were removed. Never touches
/// worktrees outside `gitcat-peek/`.
pub fn remove_peek_worktrees_inner(repo: &str) -> Result<usize, String> {
    refuse_wsl(repo)?;
    let root = repo_peek_root(repo);
    if !root.exists() {
        return Ok(0);
    }
    let canon_root = canon(&root);
    let mut removed = 0;
    let mut stuck: Vec<String> = Vec::new();
    let mut first_err = String::new();
    for p in registered_worktrees(repo)? {
        if !canon(&p).starts_with(&canon_root) {
            continue;
        }
        let path = p.to_string_lossy().into_owned();
        let out = git(repo, &["worktree", "remove", "--force", &path])?;
        if out.ok {
            removed += 1;
            continue;
        }
        // Registered but git couldn't remove it: delete the dir and let prune drop the record.
        match std::fs::remove_dir_all(&p) {
            Ok(()) => removed += 1,
            Err(e) => {
                if first_err.is_empty() {
                    first_err = if out.stderr.is_empty() { e.to_string() } else { out.stderr };
                }
                stuck.push(path);
            }
        }
    }
    git_ok(repo, &["worktree", "prune"])?;
    // Drop the now-empty per-repo dir; fails harmlessly if file previews remain.
    let _ = std::fs::remove_dir(&root);
    if !stuck.is_empty() {
        return Err(failed(&format!("could not remove {}: {first_err}", stuck.join(", "))));
    }
    Ok(removed)
}

/// How a project dir gets opened, picked by [`pick_launcher`].
#[derive(Debug, PartialEq, Eq)]
pub enum Launcher {
    Shell(String),
    Code,
    System,
}

/// Which launcher actually ran (reported to the UI).
#[derive(Serialize, specta::Type, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum OpenedWith {
    Editor,
    Code,
    System,
}

#[derive(Serialize, specta::Type, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpenedProject {
    pub path: String,
    pub stale: bool,
    pub opened_with: OpenedWith,
}

/// Configured editor first, then `code` on PATH, then the OS default handler.
pub fn pick_launcher(configured: Option<String>, code_on_path: bool) -> Launcher {
    match configured {
        Some(cmd) => Launcher::Shell(cmd),
        None if code_on_path => Launcher::Code,
        None => Launcher::System,
    }
}

fn code_on_path() -> bool {
    let name = if cfg!(windows) { "code.cmd" } else { "code" };
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(name).is_file()))
}

/// The raw `cmd` argument line: `/S` makes cmd strip exactly the outer quotes.
#[cfg_attr(not(windows), allow(dead_code))]
fn windows_cmdline(line: &str) -> String {
    format!("/S /C \"{line}\"")
}

fn spawn_failed(e: &std::io::Error) -> String {
    ierrp("err_repo.peek_editor_launch_failed", &[("detail", &e.to_string())])
}

/// Poll the child for up to `window`. `Err(code)` = it already exited non-zero
/// (`-1` when killed by a signal); `Ok` = exited 0, or still running (the
/// normal case for a GUI editor that stays attached).
fn wait_for_early_failure(child: &mut std::process::Child, window: std::time::Duration) -> Result<(), i32> {
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return if status.success() { Ok(()) } else { Err(status.code().unwrap_or(-1)) },
            Ok(None) => {}
            Err(_) => return Ok(()),
        }
        if start.elapsed() >= window {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

const LAUNCH_WINDOW: std::time::Duration = std::time::Duration::from_millis(1500);

/// Spawn with no console window on Windows and watch it briefly: an early
/// non-zero exit (e.g. 127, editor not found) is an error. A child still
/// running afterwards is reaped by a detached thread. Blocks up to the window,
/// so call from a blocking context.
fn spawn_detached(mut c: std::process::Command) -> Result<(), String> {
    use crate::procutil::NoConsoleWindowExt as _;
    c.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .no_console_window();
    let mut child = c.spawn().map_err(|e| spawn_failed(&e))?;
    match wait_for_early_failure(&mut child, LAUNCH_WINDOW) {
        Err(code) => Err(ierrp("err_repo.peek_editor_launch_failed", &[("detail", &format!("exit code {code}"))])),
        Ok(()) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(())
        }
    }
}

/// Check `branch` out into its temp worktree, then open that dir.
/// JS: `commands.openBranchAsProject(path, branch)`.
#[tauri::command]
#[specta::specta]
pub async fn open_branch_as_project(app: AppHandle<Wry>, path: String, branch: String) -> Result<OpenedProject, String> {
    let wt = crate::blocking::run_blocking(move || open_branch_worktree_inner(&path, &branch)).await?;
    let configured = resolve_editor_command(&load_from(&settings_path(&app)?)?);
    let dir = PathBuf::from(&wt.path);
    let opened_with = match pick_launcher(configured, code_on_path()) {
        Launcher::Shell(cmd) => {
            let line = build_editor_command(&cmd, &dir);
            // The spawn plus its short early-exit watch must not block the async runtime.
            crate::blocking::run_blocking(move || {
                // Known limitation: on Windows `cmd /C` still expands %VAR% inside the quoted path.
                #[cfg(windows)]
                let mut c = {
                    // Raw cmd line, not `.arg` (std would backslash-escape the quoted path): see plugin_exec.rs.
                    use std::os::windows::process::CommandExt;
                    let mut c = std::process::Command::new("cmd");
                    c.raw_arg(windows_cmdline(&line));
                    c
                };
                #[cfg(not(windows))]
                let mut c = {
                    let mut c = std::process::Command::new("sh");
                    c.arg("-c").arg(line);
                    c
                };
                c.current_dir(&dir);
                spawn_detached(c)
            })
            .await?;
            OpenedWith::Editor
        }
        Launcher::Code => {
            crate::blocking::run_blocking(move || {
                let mut c = std::process::Command::new(if cfg!(windows) { "code.cmd" } else { "code" });
                c.arg(&dir);
                spawn_detached(c)
            })
            .await?;
            OpenedWith::Code
        }
        Launcher::System => {
            app.opener()
                .open_path(wt.path.clone(), None::<&str>)
                .map_err(|e| ierrp("err_repo.peek_editor_launch_failed", &[("detail", &e.to_string())]))?;
            OpenedWith::System
        }
    };
    Ok(OpenedProject { path: wt.path, stale: wt.stale, opened_with })
}

/// JS: `commands.listPeekWorktrees(path)`.
#[tauri::command]
#[specta::specta]
pub async fn list_peek_worktrees(path: String) -> Result<Vec<PeekWorktreeInfo>, String> {
    crate::blocking::run_blocking(move || list_peek_worktrees_inner(&path)).await
}

/// JS: `commands.removePeekWorktrees(path)`.
#[tauri::command]
#[specta::specta]
pub async fn remove_peek_worktrees(path: String) -> Result<usize, String> {
    crate::blocking::run_blocking(move || remove_peek_worktrees_inner(&path)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pick_launcher_prefers_configured_then_code_then_system() {
        assert_eq!(pick_launcher(Some("zed".into()), true), Launcher::Shell("zed".into()));
        assert_eq!(pick_launcher(None, true), Launcher::Code);
        assert_eq!(pick_launcher(None, false), Launcher::System);
    }

    #[cfg(unix)]
    fn sh(script: &str) -> std::process::Child {
        std::process::Command::new("sh").arg("-c").arg(script).spawn().unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn early_nonzero_exit_is_a_failure_with_its_code() {
        let mut c = sh("exit 127");
        assert_eq!(wait_for_early_failure(&mut c, std::time::Duration::from_secs(5)), Err(127));
    }

    #[cfg(unix)]
    #[test]
    fn early_zero_exit_is_success() {
        let mut c = sh("exit 0");
        assert_eq!(wait_for_early_failure(&mut c, std::time::Duration::from_secs(5)), Ok(()));
    }

    #[cfg(unix)]
    #[test]
    fn still_running_after_the_window_is_success() {
        let mut c = sh("sleep 5");
        let t = std::time::Instant::now();
        assert_eq!(wait_for_early_failure(&mut c, std::time::Duration::from_millis(200)), Ok(()));
        assert!(t.elapsed() < std::time::Duration::from_secs(2));
        let _ = c.kill();
        let _ = c.wait();
    }

    #[test]
    fn windows_cmdline_wraps_the_line_for_cmd_s_c() {
        assert_eq!(windows_cmdline(r#"code "C:\a b""#), r#"/S /C "code "C:\a b"""#);
    }

    #[test]
    fn wsl_repos_are_refused_before_any_git_runs() {
        let repo = r"\\wsl.localhost\Ubuntu\home\me\proj";
        let want = "i18n:err_repo.peek_worktree_wsl_unsupported";
        assert_eq!(open_branch_worktree_inner(repo, "main").unwrap_err(), want);
        assert_eq!(list_peek_worktrees_inner(repo).unwrap_err(), want);
        assert_eq!(remove_peek_worktrees_inner(repo).unwrap_err(), want);
    }
}
