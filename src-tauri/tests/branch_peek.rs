//! Read-only branch file peek: list a branch tree, read one blob as text, and
//! materialize a blob into the temp directory. These call the plain Rust cores
//! directly (no Tauri IPC) on a throwaway `TempRepo`, matching the other
//! integration suites.

mod common;

use common::TempRepo;
use gitcat_lib::branch_peek::{list_branch_tree_inner, materialize_branch_file_inner, read_branch_file_inner};

fn write(repo: &TempRepo, file: &str, bytes: &[u8]) {
    let path = repo.dir.join(file);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, bytes).unwrap();
}

/// main: README.md / keep.txt / src/app.ts
/// feature: README.md edited, docs/new.md added, src/app.ts deleted
fn peek_repo(tag: &str) -> TempRepo {
    let repo = TempRepo::init(tag);
    repo.commit("README.md", "main readme\n", "base");
    write(&repo, "keep.txt", b"keep\n");
    write(&repo, "src/app.ts", b"export const main = true;\n");
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "-m", "more files"]);

    repo.must(&["checkout", "-q", "-b", "feature"]);
    write(&repo, "README.md", b"feature readme\n");
    write(&repo, "docs/new.md", b"# new on feature\n");
    std::fs::remove_file(repo.dir.join("src/app.ts")).unwrap();
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "-m", "feature work"]);
    repo.must(&["checkout", "-q", "main"]);
    repo
}

#[test]
fn lists_every_blob_at_the_branch_without_reading_the_worktree() {
    let repo = peek_repo("branch_peek_list");
    let tree = list_branch_tree_inner(&repo.path(), "feature").expect("list_branch_tree failed");

    assert_eq!(tree.source, "feature");
    assert_eq!(tree.sha, repo.rev("feature").expect("feature resolves"));
    assert!(!tree.truncated);

    let paths: Vec<&str> = tree.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, vec!["README.md", "docs/new.md", "keep.txt"]);

    // The branch has no src/app.ts; main's working tree still does. The list
    // must come from the object database, not the checkout.
    assert!(repo.dir.join("src/app.ts").exists());
    assert!(!tree.files.iter().any(|f| f.path == "src/app.ts"));
}

#[test]
fn reads_the_branch_blob_without_touching_the_working_tree() {
    let repo = peek_repo("branch_peek_read");
    let text = read_branch_file_inner(&repo.path(), "feature", "README.md").expect("read_branch_file failed");

    assert_eq!(text.text, "feature readme\n");
    assert!(!text.binary);
    assert!(!text.truncated);
    assert_eq!(text.size, "feature readme\n".len());
    assert_eq!(repo.read("README.md"), "main readme\n", "the checkout must stay on main's content");
}

#[test]
fn binary_files_are_flagged_and_large_text_is_truncated() {
    let repo = peek_repo("branch_peek_binary");
    repo.must(&["checkout", "-q", "feature"]);
    write(&repo, "bin.dat", &[0, 1, 2, 3, 0, 4]);
    write(&repo, "big.txt", &vec![b'a'; 600 * 1024]);
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "-m", "binary and big"]);
    repo.must(&["checkout", "-q", "main"]);

    let binary = read_branch_file_inner(&repo.path(), "feature", "bin.dat").expect("read binary");
    assert!(binary.binary);
    assert_eq!(binary.text, "");
    assert_eq!(binary.size, 6);

    let big = read_branch_file_inner(&repo.path(), "feature", "big.txt").expect("read big");
    assert!(!big.binary);
    assert!(big.truncated);
    assert_eq!(big.size, 600 * 1024);
    assert_eq!(big.text.len(), 512 * 1024);
}

#[test]
fn materializes_the_branch_blob_into_a_temp_file() {
    let repo = peek_repo("branch_peek_materialize");
    let out = materialize_branch_file_inner(&repo.path(), "feature", "docs/new.md").expect("materialize failed");

    // Path::starts_with/ends_with compare components, so these hold on
    // Windows too (the raw string uses backslashes there).
    let materialized = std::path::Path::new(&out.path);
    assert!(materialized.starts_with(std::env::temp_dir()));
    assert!(materialized.ends_with("docs/new.md"));
    assert_eq!(std::fs::read_to_string(&out.path).unwrap(), "# new on feature\n");
    assert_eq!(out.size, "# new on feature\n".len());

    // The temp copy is outside the repo and the working tree is untouched.
    assert!(!repo.dir.join("docs/new.md").exists());
    assert_eq!(repo.read("README.md"), "main readme\n");

    // Opening the same file twice overwrites the same deterministic path.
    let again = materialize_branch_file_inner(&repo.path(), "feature", "docs/new.md").unwrap();
    assert_eq!(again.path, out.path);
}

#[test]
fn a_glob_character_in_a_filename_is_read_and_materialized_literally() {
    let repo = TempRepo::init("branch_peek_glob");
    repo.commit("keep.txt", "keep\n", "base");
    repo.must(&["checkout", "-q", "-b", "feature"]);
    write(&repo, "report[1].txt", b"bracketed\n");
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "-m", "bracketed name"]);
    repo.must(&["checkout", "-q", "main"]);

    let text = read_branch_file_inner(&repo.path(), "feature", "report[1].txt").expect("read glob path");
    assert_eq!(text.text, "bracketed\n");
    let out = materialize_branch_file_inner(&repo.path(), "feature", "report[1].txt").expect("materialize glob path");
    assert!(std::path::Path::new(&out.path).ends_with("report[1].txt"));
    assert_eq!(std::fs::read_to_string(&out.path).unwrap(), "bracketed\n");
}

#[test]
fn missing_paths_bad_revisions_and_traversal_are_rejected() {
    let repo = peek_repo("branch_peek_errors");

    let missing = read_branch_file_inner(&repo.path(), "feature", "does-not-exist.txt").unwrap_err();
    assert!(missing.contains("err_repo.branch_file_not_found"), "got: {missing}");

    let bad_rev = list_branch_tree_inner(&repo.path(), "does-not-exist").unwrap_err();
    assert!(bad_rev.contains("err_workdir.cannot_resolve_to_commit"), "got: {bad_rev}");

    let traversal = materialize_branch_file_inner(&repo.path(), "feature", "../escape.txt").unwrap_err();
    assert!(traversal.contains("err_repo.branch_file_path_illegal"), "got: {traversal}");

    let absolute = read_branch_file_inner(&repo.path(), "feature", "/etc/passwd").unwrap_err();
    assert!(absolute.contains("err_repo.branch_file_path_illegal"), "got: {absolute}");
}
