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

use crate::branch_peek::peek_dir;
use crate::i18n_err::ierrp;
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

fn is_dirty(dir: &str) -> Result<bool, String> {
    Ok(!git_ok(dir, &["status", "--porcelain"])?.stdout.is_empty())
}

pub fn open_branch_worktree_inner(repo: &str, branch: &str) -> Result<PeekWorktree, String> {
    refuse_wsl(repo)?;
    crate::git_write::validate_revision(branch)?;
    let dir = worktree_dir(repo, branch);
    let dir_str = dir.to_string_lossy().into_owned();

    git_ok(repo, &["worktree", "prune"])?;
    let registered = registered_worktrees(repo)?.iter().any(|p| canon(p) == canon(&dir));

    if registered {
        if is_dirty(&dir_str)? {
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
            let dirty = is_dirty(&path).unwrap_or(true);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wsl_repos_are_refused_before_any_git_runs() {
        let repo = r"\\wsl.localhost\Ubuntu\home\me\proj";
        let want = "i18n:err_repo.peek_worktree_wsl_unsupported";
        assert_eq!(open_branch_worktree_inner(repo, "main").unwrap_err(), want);
        assert_eq!(list_peek_worktrees_inner(repo).unwrap_err(), want);
        assert_eq!(remove_peek_worktrees_inner(repo).unwrap_err(), want);
    }
}
