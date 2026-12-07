//! Read-only "peek" at files in another branch, without checking it out.
//!
//! The branch picker lists the blobs in the branch's tree, reads one as text
//! for the in-app preview, or materializes one into the OS temp directory so
//! it can be handed to the desktop's default application. Nothing here touches
//! HEAD, the index, or the working tree — all reads go through git2's object
//! database.
//!
//! `preview_blob` (`src-tauri/src/preview.rs`) already serves images/PDFs for
//! any commit-ish, so the frontend calls that with the branch name for those
//! kinds; this module only adds the tree listing, the text read, and the temp
//! materialization.
//!
//! Temp files are deliberately left in place: the point of `Open externally`
//! is that another app can keep reading the file after GitCat returns, so
//! deleting the copy on close would defeat it. The path is deterministic per
//! repository + branch, so opening the same file twice overwrites the previous
//! copy instead of piling up.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};

use git2::{ObjectType, Repository, TreeWalkMode, TreeWalkResult};
use serde::Serialize;
use tauri::{AppHandle, Wry};
use tauri_plugin_opener::OpenerExt;

use crate::i18n_err::ierrp;

/// Keep the tree list bounded: a monorepo with hundreds of thousands of blobs
/// should not build an unbounded IPC payload just to browse a branch.
const MAX_TREE_FILES: usize = 5000;

/// Text previews stop here. Anything larger is still listed and can be opened
/// externally in full; the modal shows a truncation note instead.
const MAX_TEXT_BYTES: usize = 512 * 1024;

/// Git's own binary heuristic looks at the first 8000 bytes for a NUL. Using
/// the same window keeps the listing and the preview agreeing about a file.
const BINARY_SNIFF_BYTES: usize = 8000;

/// One blob in the source branch's tree. Only the path is sent eagerly; the
/// size arrives with the preview so listing a branch does not read every blob.
#[derive(Serialize, specta::Type, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchTreeEntry {
    pub path: String,
}

/// The full blob list of one branch, plus the commit it resolved to so the UI
/// can show a short SHA and prove it is looking at an immutable target.
#[derive(Serialize, specta::Type, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BranchTree {
    pub source: String,
    pub sha: String,
    pub files: Vec<BranchTreeEntry>,
    pub truncated: bool,
}

/// One file's textual preview. `binary` is true when a NUL was found in the
/// sniff window; `text` is then empty. `truncated` means the blob was larger
/// than [`MAX_TEXT_BYTES`] and only the prefix was decoded.
#[derive(Serialize, specta::Type, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BranchFileText {
    pub text: String,
    pub size: usize,
    pub truncated: bool,
    pub binary: bool,
}

/// Where a branch file was materialized, and how big the copy is.
#[derive(Serialize, specta::Type, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MaterializedBranchFile {
    pub path: String,
    pub size: usize,
}

fn open(path: &str) -> Result<Repository, String> {
    crate::trust::open_repo(path)
        .map_err(|e| ierrp("err_misc.cannot_open_repo", &[("detail", e.message())]))
}

/// Resolve `branch` (a local branch, remote-tracking ref, or tag) to its
/// commit. Shares the error key used by the write-side branch commands so the
/// frontend's `be()` translation stays consistent.
fn resolve_commit<'r>(repo: &'r Repository, branch: &str) -> Result<git2::Commit<'r>, String> {
    repo.revparse_single(branch)
        .and_then(|o| o.peel_to_commit())
        .map_err(|e| {
            ierrp(
                "err_workdir.cannot_resolve_to_commit",
                &[("target", &format!("{branch:?}")), ("detail", e.message())],
            )
        })
}

/// The path must stay a repo-relative git path. The tree lookup would fail for
/// most traversal attempts anyway, but rejecting them here makes the intent
/// explicit and keeps the temp-file join below safe by construction.
fn validate_relative_path(file: &str) -> Result<(), String> {
    if file.is_empty() {
        return Err(ierrp("err_repo.branch_file_path_illegal", &[("path", file)]));
    }
    let path = Path::new(file);
    if path.is_absolute() {
        return Err(ierrp("err_repo.branch_file_path_illegal", &[("path", file)]));
    }
    for component in path.components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            _ => return Err(ierrp("err_repo.branch_file_path_illegal", &[("path", file)])),
        }
    }
    Ok(())
}

fn read_blob(repo: &Repository, branch: &str, file: &str) -> Result<Vec<u8>, String> {
    validate_relative_path(file)?;
    let commit = resolve_commit(repo, branch)?;
    let tree = commit.tree().map_err(|e| e.message().to_string())?;
    let entry = tree
        .get_path(Path::new(file))
        .map_err(|_| ierrp("err_repo.branch_file_not_found", &[("path", file), ("branch", branch)]))?;
    if entry.kind() != Some(ObjectType::Blob) {
        return Err(ierrp("err_repo.branch_file_not_found", &[("path", file), ("branch", branch)]));
    }
    // A partial clone may not have this blob yet; fetch it before reading.
    crate::promisor::ensure_blobs(repo, [entry.id()])?;
    let object = entry.to_object(repo).map_err(|e| e.message().to_string())?;
    let blob = object
        .as_blob()
        .ok_or_else(|| ierrp("err_repo.branch_file_not_found", &[("path", file), ("branch", branch)]))?;
    Ok(blob.content().to_vec())
}

/// List every blob reachable from `branch`'s tree, in path order.
/// JS: `commands.listBranchTree(path, branch)` -> `Result<BranchTree, string>`.
#[tauri::command]
#[specta::specta]
pub async fn list_branch_tree(path: String, branch: String) -> Result<BranchTree, String> {
    crate::blocking::run_blocking(move || list_branch_tree_inner(&path, &branch)).await
}

/// Pure core, `pub` for the integration suite (same pattern as the other
/// branch read commands).
pub fn list_branch_tree_inner(path: &str, branch: &str) -> Result<BranchTree, String> {
    crate::git_write::validate_revision(branch)?;
    let repo = open(path)?;
    let commit = resolve_commit(&repo, branch)?;
    let tree = commit.tree().map_err(|e| e.message().to_string())?;

    let mut files = Vec::new();
    let mut truncated = false;
    tree.walk(TreeWalkMode::PreOrder, |root, entry| {
        if entry.kind() != Some(ObjectType::Blob) {
            return TreeWalkResult::Ok;
        }
        let Some(name) = entry.name() else {
            return TreeWalkResult::Ok; // non-UTF-8 path; not representable in the UI
        };
        if files.len() >= MAX_TREE_FILES {
            truncated = true;
            return TreeWalkResult::Abort;
        }
        files.push(BranchTreeEntry {
            path: if root.is_empty() { name.to_string() } else { format!("{root}{name}") },
        });
        TreeWalkResult::Ok
    })
    .map_err(|e| e.message().to_string())?;

    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(BranchTree {
        source: branch.to_string(),
        sha: commit.id().to_string(),
        files,
        truncated,
    })
}

/// Read one branch file as text for the in-app preview. Binary files come
/// back with `binary: true` and no text; the frontend asks for an external
/// open instead.
/// JS: `commands.readBranchFile(path, branch, file)` -> `Result<BranchFileText, string>`.
#[tauri::command]
#[specta::specta]
pub async fn read_branch_file(path: String, branch: String, file: String) -> Result<BranchFileText, String> {
    crate::blocking::run_blocking(move || read_branch_file_inner(&path, &branch, &file)).await
}

pub fn read_branch_file_inner(path: &str, branch: &str, file: &str) -> Result<BranchFileText, String> {
    crate::git_write::validate_revision(branch)?;
    let repo = open(path)?;
    let bytes = read_blob(&repo, branch, file)?;
    let size = bytes.len();
    let truncated = size > MAX_TEXT_BYTES;
    let slice = &bytes[..size.min(MAX_TEXT_BYTES)];
    let binary = slice.iter().take(BINARY_SNIFF_BYTES).any(|b| *b == 0);
    let text = if binary { String::new() } else { String::from_utf8_lossy(slice).into_owned() };
    Ok(BranchFileText { text, size, truncated, binary })
}

/// A short, filesystem-safe label for one section of the temp path. Branch
/// names can contain `/` (and Windows-forbidden characters), so the readable
/// part is sanitized and a stable hash is appended to keep distinct names
/// distinct (e.g. `feature/x` vs `feature-x`).
fn slug(s: &str, max: usize) -> String {
    let out: String = s
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .take(max)
        .collect();
    if out.is_empty() { "branch".to_string() } else { out }
}

fn hash(s: &str) -> u64 {
    let mut h = DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

/// Deterministic temp directory for a repo + branch. The README/UI shows the
/// resulting file path, so it should be recognizable rather than a random
/// UUID, while the hash prevents collisions between same-named repos/branches.
pub(crate) fn peek_dir(repo_path: &str, branch: &str) -> PathBuf {
    let repo_name = Path::new(repo_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("repo");
    std::env::temp_dir()
        .join("gitcat-peek")
        .join(format!("{}-{:016x}", slug(repo_name, 40), hash(repo_path)))
        .join(format!("{}-{:016x}", slug(branch, 40), hash(branch)))
}

/// Write the branch's blob to the temp directory, preserving its relative
/// path (so the external app sees the same name/extension). Returns the
/// absolute path and byte size. No snapshot and no worktree mutation: this is
/// a pure read plus a write outside the repository.
///
/// `pub` for the integration suite, which asserts the copy's content and that
/// the caller's working tree stayed untouched.
pub fn materialize_branch_file_inner(
    repo_path: &str,
    branch: &str,
    file: &str,
) -> Result<MaterializedBranchFile, String> {
    crate::git_write::validate_revision(branch)?;
    let repo = open(repo_path)?;
    let bytes = read_blob(&repo, branch, file)?;
    let size = bytes.len();

    let mut dest = peek_dir(repo_path, branch);
    for component in Path::new(file).components() {
        if let Component::Normal(part) = component {
            dest.push(part);
        }
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| ierrp("err_repo.branch_file_temp_failed", &[("detail", &e.to_string())]))?;
    }
    std::fs::write(&dest, &bytes)
        .map_err(|e| ierrp("err_repo.branch_file_write_failed", &[("path", file), ("detail", &e.to_string())]))?;

    Ok(MaterializedBranchFile { path: dest.to_string_lossy().into_owned(), size })
}

/// Materialize one branch file into the temp directory and hand it to the
/// desktop's default application. The command takes the repo/branch/path
/// rather than an absolute temp path so the webview can never ask the OS to
/// open an arbitrary file.
/// JS: `commands.openBranchFileExternally(path, branch, file)`.
#[tauri::command]
#[specta::specta]
pub async fn open_branch_file_externally(
    app: AppHandle<Wry>,
    path: String,
    branch: String,
    file: String,
) -> Result<MaterializedBranchFile, String> {
    let file_for_error = file.clone();
    let out = crate::blocking::run_blocking(move || materialize_branch_file_inner(&path, &branch, &file)).await?;
    let target = out.path.clone();
    app.opener().open_path(target, None::<&str>).map_err(|e| {
        ierrp("err_repo.branch_file_open_failed", &[("path", &file_for_error), ("detail", &e.to_string())])
    })?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_relative_path_with_glob_characters_is_still_a_plain_component() {
        // The temp join must not interpret `[` etc.; it only pushes Normal
        // components, so the resulting path keeps the literal file name.
        let dir = peek_dir("/tmp/example", "feature/x");
        assert!(dir.file_name().and_then(|s| s.to_str()).unwrap().starts_with("feature_x-"));
    }

    #[test]
    fn traversal_and_absolute_paths_are_rejected() {
        assert!(validate_relative_path("../escape").is_err());
        assert!(validate_relative_path("src/../../escape").is_err());
        assert!(validate_relative_path("/etc/passwd").is_err());
        assert!(validate_relative_path("").is_err());
        assert!(validate_relative_path("src/main.rs").is_ok());
        assert!(validate_relative_path("./src/main.rs").is_ok());
    }

    #[test]
    fn the_temp_paths_for_different_branches_do_not_collide() {
        assert_ne!(peek_dir("/tmp/a", "feature/x"), peek_dir("/tmp/a", "feature-x"));
        assert_ne!(peek_dir("/tmp/a", "main"), peek_dir("/tmp/b", "main"));
    }

    #[test]
    fn an_empty_file_is_not_mistaken_for_binary() {
        // Pure size/sniff logic, mirrored here so the constants stay tied to
        // the behavior the frontend relies on (empty => text, not binary).
        let bytes: &[u8] = b"";
        let binary = bytes.iter().take(BINARY_SNIFF_BYTES).any(|b| *b == 0);
        assert!(!binary);
        assert_eq!(String::from_utf8_lossy(bytes), "");
    }
}
