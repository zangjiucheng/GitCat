//! Partial checkout: list the files that differ between HEAD and another
//! branch, then copy a chosen subset into the working tree without switching
//! branches (`list_branch_files` / `checkout_files_from_branch`).
//!
//! These call the plain Rust cores directly (no Tauri IPC) on a throwaway
//! `TempRepo`, matching tests/compare.rs and tests/workdir.rs.

mod common;

use common::TempRepo;
use gitcat_lib::git_write::{checkout_files_from_branch_inner, list_branch_files_inner};

/// main: keep.txt / mod.txt / gone.txt
/// feature: mod.txt edited, new.txt added, gone.txt deleted
fn feature_repo(tag: &str) -> TempRepo {
    let repo = TempRepo::init(tag);
    repo.commit("keep.txt", "keep-main\n", "base");
    std::fs::write(repo.dir.join("mod.txt"), "mod-main\n").unwrap();
    std::fs::write(repo.dir.join("gone.txt"), "gone-main\n").unwrap();
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "-m", "files"]);

    repo.must(&["checkout", "-q", "-b", "feature"]);
    std::fs::write(repo.dir.join("mod.txt"), "mod-feature\n").unwrap();
    std::fs::write(repo.dir.join("new.txt"), "new-feature\n").unwrap();
    std::fs::remove_file(repo.dir.join("gone.txt")).unwrap();
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "-m", "feature changes"]);
    repo.must(&["checkout", "-q", "main"]);
    repo
}

#[test]
fn lists_the_delta_from_head_to_the_source_branch() {
    let repo = feature_repo("branch_files_list");
    let list = list_branch_files_inner(&repo.path(), "feature").expect("list_branch_files failed");

    assert_eq!(list.source, "feature");
    assert_eq!(list.head.as_deref(), Some("main"));
    assert!(!list.truncated);

    let rows: Vec<(&str, &str)> = list.files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();
    assert_eq!(rows, vec![("gone.txt", "D"), ("mod.txt", "M"), ("new.txt", "A")]);

    // A branch identical to HEAD has nothing to offer.
    let same = list_branch_files_inner(&repo.path(), "main").expect("list_branch_files main failed");
    assert!(same.files.is_empty());
}

#[test]
fn copies_selected_files_and_deletes_paths_missing_from_the_source() {
    let repo = feature_repo("branch_files_apply");
    let result = checkout_files_from_branch_inner(
        &repo.path(),
        "feature",
        &["mod.txt".to_string(), "new.txt".to_string(), "gone.txt".to_string()],
    );
    assert!(result.ok, "checkout_files_from_branch failed: {}", result.message);
    assert!(result.backup_ref.is_none(), "worktree-only restore must not snapshot");

    // main is untouched as a branch; only the working tree changed.
    assert_eq!(repo.current_branch(), "main");
    assert_eq!(repo.read("keep.txt"), "keep-main\n");
    assert_eq!(repo.read("mod.txt"), "mod-feature\n");
    assert_eq!(repo.read("new.txt"), "new-feature\n");
    assert!(!repo.dir.join("gone.txt").exists(), "a path deleted in the source must be removed");

    // Everything is left UNSTAGED, ready for the normal review/commit flow.
    // `git diff --name-status` (not `status --porcelain`): TempRepo::must trims
    // the whole output, which eats the leading space of a " M" row and turns it
    // into "M" — a known fixture sharp edge documented in tempRepo.ts.
    let unstaged = repo.must(&["diff", "--name-status"]);
    assert!(unstaged.contains("M\tmod.txt"), "mod.txt must be an unstaged modification: {unstaged}");
    assert!(unstaged.contains("D\tgone.txt"), "gone.txt must be an unstaged deletion: {unstaged}");
    let staged = repo.must(&["diff", "--cached", "--name-status"]);
    assert!(staged.is_empty(), "nothing may be staged: {staged}");
    assert!(!repo.must(&["ls-files", "--others", "--exclude-standard"]).is_empty(), "new.txt must be untracked");
}

#[test]
fn a_subset_only_touches_the_selected_paths() {
    let repo = feature_repo("branch_files_subset");
    let result = checkout_files_from_branch_inner(&repo.path(), "feature", &["new.txt".to_string()]);
    assert!(result.ok, "{}", result.message);

    assert_eq!(repo.read("mod.txt"), "mod-main\n", "unselected modification must stay untouched");
    assert!(repo.dir.join("gone.txt").exists(), "unselected deletion must stay untouched");
    assert_eq!(repo.read("new.txt"), "new-feature\n");
}

#[test]
fn stale_or_forged_paths_are_ignored_and_an_all_stale_set_is_an_error() {
    let repo = feature_repo("branch_files_stale");
    let ok = checkout_files_from_branch_inner(
        &repo.path(),
        "feature",
        &["mod.txt".to_string(), "does-not-exist.txt".to_string(), "../escape.txt".to_string()],
    );
    assert!(ok.ok, "{}", ok.message);
    assert_eq!(repo.read("mod.txt"), "mod-feature\n");

    let none = checkout_files_from_branch_inner(&repo.path(), "feature", &["does-not-exist.txt".to_string()]);
    assert!(!none.ok);
    assert!(none.message.contains("err_workdir.no_matching_files"), "got: {}", none.message);

    let empty = checkout_files_from_branch_inner(&repo.path(), "feature", &[]);
    assert!(!empty.ok);
    assert!(empty.message.contains("err_workdir.no_files_selected"), "got: {}", empty.message);
}

#[test]
fn a_glob_character_in_a_filename_is_restored_literally() {
    let repo = TempRepo::init("branch_files_glob");
    repo.commit("keep.txt", "keep\n", "base");
    repo.must(&["checkout", "-q", "-b", "feature"]);
    std::fs::write(repo.dir.join("report[1].txt"), "bracketed\n").unwrap();
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "-m", "bracketed name"]);
    repo.must(&["checkout", "-q", "main"]);

    let list = list_branch_files_inner(&repo.path(), "feature").expect("list failed");
    assert_eq!(list.files.len(), 1);
    assert_eq!(list.files[0].path, "report[1].txt");

    // `git restore -- report[1].txt` would treat the brackets as a pathspec
    // glob and match nothing; the backend's `:(literal)` must prevent that.
    let result = checkout_files_from_branch_inner(&repo.path(), "feature", &["report[1].txt".to_string()]);
    assert!(result.ok, "{}", result.message);
    assert_eq!(repo.read("report[1].txt"), "bracketed\n");
}

#[test]
fn a_bad_revision_fails_before_touching_the_worktree() {
    let repo = feature_repo("branch_files_bad_rev");
    let result = checkout_files_from_branch_inner(&repo.path(), "--force", &["mod.txt".to_string()]);
    assert!(!result.ok);
    assert!(result.message.contains("err_workdir.start_point_looks_like_flag"), "got: {}", result.message);
    assert_eq!(repo.read("mod.txt"), "mod-main\n");

    let missing = list_branch_files_inner(&repo.path(), "no-such-branch");
    assert!(missing.is_err(), "a missing branch must be a read error");
}
