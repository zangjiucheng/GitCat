//! Open a branch as a project: check it out into a detached temp worktree
//! under `gitcat-peek/`, leaving the caller's working tree and HEAD alone.
//! Calls the plain Rust cores directly on throwaway `TempRepo`s.

mod common;

use common::TempRepo;
use gitcat_lib::peek_worktree::{list_peek_worktrees_inner, open_branch_worktree_inner, remove_peek_worktrees_inner};
use std::path::{Path, PathBuf};

fn write(dir: &Path, file: &str, bytes: &[u8]) {
    let path = dir.join(file);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, bytes).unwrap();
}

/// Removes the repo's temp worktrees even when an assertion fails, so tests
/// never leave anything in the real OS temp dir.
struct Cleanup(String);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = remove_peek_worktrees_inner(&self.0);
    }
}

/// main: README.md; feature: README.md edited + docs/new.md. HEAD on main.
fn peek_repo(tag: &str) -> TempRepo {
    let repo = TempRepo::init(tag);
    repo.commit("README.md", "main readme\n", "base");
    repo.must(&["checkout", "-q", "-b", "feature"]);
    write(&repo.dir, "README.md", b"feature readme\n");
    write(&repo.dir, "docs/new.md", b"# new on feature\n");
    repo.must(&["add", "-A"]);
    repo.must(&["commit", "-q", "--no-verify", "-m", "feature work"]);
    repo.must(&["checkout", "-q", "main"]);
    repo
}

fn git_in(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?} failed: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

#[test]
fn opens_branch_files_in_a_detached_worktree_without_touching_main() {
    let repo = peek_repo("peekwt_open");
    let _c = Cleanup(repo.path());
    let head = repo.must(&["rev-parse", "HEAD"]);
    let sym = repo.must(&["symbolic-ref", "HEAD"]);

    let wt = open_branch_worktree_inner(&repo.path(), "feature").expect("open");
    assert!(!wt.stale);
    assert!(Path::new(&wt.path).join("docs/new.md").exists());
    assert_eq!(git_in(Path::new(&wt.path), &["rev-parse", "HEAD"]), repo.rev("feature").unwrap());

    assert_eq!(repo.must(&["rev-parse", "HEAD"]), head);
    assert_eq!(repo.must(&["status", "--porcelain"]), "");
    assert_eq!(repo.must(&["symbolic-ref", "HEAD"]), sym);
    repo.must(&["checkout", "-q", "feature"]);
}

#[test]
fn reopening_a_clean_worktree_moves_it_to_the_new_tip() {
    let repo = peek_repo("peekwt_reopen");
    let _c = Cleanup(repo.path());
    let first = open_branch_worktree_inner(&repo.path(), "feature").unwrap();

    repo.must(&["checkout", "-q", "feature"]);
    repo.commit("more.txt", "more\n", "tip moves");
    repo.must(&["checkout", "-q", "main"]);

    let second = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    assert_eq!(first.path, second.path);
    assert!(!second.stale);
    assert_eq!(git_in(Path::new(&second.path), &["rev-parse", "HEAD"]), repo.rev("feature").unwrap());
}

#[test]
fn reopening_a_dirty_worktree_leaves_it_alone() {
    let repo = peek_repo("peekwt_dirty");
    let _c = Cleanup(repo.path());
    let first = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    let dir = Path::new(&first.path);
    let before = git_in(dir, &["rev-parse", "HEAD"]);
    write(dir, "scratch.txt", b"my edit\n");

    repo.must(&["checkout", "-q", "feature"]);
    repo.commit("more.txt", "more\n", "tip moves");
    repo.must(&["checkout", "-q", "main"]);

    let second = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    assert!(second.stale);
    assert_eq!(git_in(dir, &["rev-parse", "HEAD"]), before);
    assert!(dir.join("scratch.txt").exists());
}

#[test]
fn current_branch_and_remote_branch_both_open() {
    let repo = peek_repo("peekwt_current_remote");
    let _c = Cleanup(repo.path());
    let on_main = open_branch_worktree_inner(&repo.path(), "main").expect("current branch");
    assert!(Path::new(&on_main.path).join("README.md").exists());

    repo.must(&["remote", "add", "origin", &repo.path()]);
    repo.must(&["fetch", "-q", "origin"]);
    let remote = open_branch_worktree_inner(&repo.path(), "origin/feature").expect("remote branch");
    assert!(Path::new(&remote.path).join("docs/new.md").exists());
}

#[test]
fn slashy_names_get_distinct_dirs() {
    let repo = peek_repo("peekwt_slashy");
    let _c = Cleanup(repo.path());
    repo.must(&["branch", "topic/x", "feature"]);
    repo.must(&["branch", "topic-x", "feature"]);
    let a = open_branch_worktree_inner(&repo.path(), "topic/x").unwrap();
    let b = open_branch_worktree_inner(&repo.path(), "topic-x").unwrap();
    assert_ne!(a.path, b.path);
}

#[test]
fn prunes_a_worktree_whose_dir_was_deleted() {
    let repo = peek_repo("peekwt_prune");
    let _c = Cleanup(repo.path());
    let first = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    std::fs::remove_dir_all(&first.path).unwrap();
    let again = open_branch_worktree_inner(&repo.path(), "feature").expect("reopen after rm -rf");
    assert!(Path::new(&again.path).join("docs/new.md").exists());
}

#[test]
fn list_and_remove_only_touch_gitcat_peek_worktrees() {
    let repo = peek_repo("peekwt_list");
    let _c = Cleanup(repo.path());
    let user_wt: PathBuf = std::env::temp_dir().join(format!("gitcat-test-userwt-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&user_wt);
    repo.must(&["worktree", "add", "-q", "--detach", &user_wt.to_string_lossy(), "feature"]);

    let wt = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    write(Path::new(&wt.path), "scratch.txt", b"x\n");

    let listed = list_peek_worktrees_inner(&repo.path()).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(
        std::fs::canonicalize(&listed[0].path).unwrap(),
        std::fs::canonicalize(&wt.path).unwrap()
    );
    assert!(listed[0].dirty);

    assert_eq!(remove_peek_worktrees_inner(&repo.path()).unwrap(), 1);
    assert!(!Path::new(&wt.path).exists());
    let all = repo.must(&["worktree", "list", "--porcelain"]);
    let canon_user = std::fs::canonicalize(&user_wt).unwrap();
    assert!(all.lines().any(|l| l.strip_prefix("worktree ").is_some_and(|p| std::fs::canonicalize(p).ok().as_deref() == Some(canon_user.as_path()))));
    assert_eq!(list_peek_worktrees_inner(&repo.path()).unwrap().len(), 0);

    repo.must(&["worktree", "remove", "--force", &user_wt.to_string_lossy()]);
}

#[test]
fn a_broken_worktree_lists_as_dirty_and_still_removes() {
    let repo = peek_repo("peekwt_broken");
    let _c = Cleanup(repo.path());
    let wt = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    std::fs::remove_file(Path::new(&wt.path).join(".git")).unwrap();

    let listed = list_peek_worktrees_inner(&repo.path()).expect("list survives a broken worktree");
    assert_eq!(listed.len(), 1);
    assert!(listed[0].dirty);

    assert_eq!(remove_peek_worktrees_inner(&repo.path()).unwrap(), 1);
    assert!(!Path::new(&wt.path).exists());
}

#[cfg(unix)]
struct Restore {
    locked: PathBuf,
    wt: PathBuf,
}
#[cfg(unix)]
impl Drop for Restore {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.locked, std::fs::Permissions::from_mode(0o755));
        // The failed removal ends with `git worktree prune`, which drops the
        // record of a worktree whose .git file is already gone, so Cleanup can
        // no longer see this dir: delete it (and the per-repo dir) here.
        let _ = std::fs::remove_dir_all(&self.wt);
        if let Some(root) = self.wt.parent() {
            let _ = std::fs::remove_dir(root);
        }
    }
}

#[cfg(unix)]
#[test]
fn remove_reports_failures_but_still_removes_the_rest() {
    use std::os::unix::fs::PermissionsExt;
    let repo = peek_repo("peekwt_rmfail");
    let _c = Cleanup(repo.path()); // declared first => dropped after `_r`
    let stuck = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    let fine = open_branch_worktree_inner(&repo.path(), "main").unwrap();

    // A read-only subdir with a file in it: neither git nor remove_dir_all can delete it.
    let locked = Path::new(&stuck.path).join("docs");
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
    let _r = Restore { locked: locked.clone(), wt: PathBuf::from(&stuck.path) };
    if std::fs::remove_file(locked.join("new.md")).is_ok() {
        return; // running as root: permissions don't bite, can't force a failure
    }

    let err = remove_peek_worktrees_inner(&repo.path()).expect_err("one removal failed");
    assert!(err.starts_with("i18n:err_repo.peek_worktree_failed"), "{err}");
    assert!(err.contains(&stuck.path), "{err}");
    assert!(!Path::new(&fine.path).exists(), "the removable worktree still went");
}

#[test]
fn a_commit_made_inside_the_worktree_is_kept_on_reopen_and_listed_dirty() {
    let repo = peek_repo("peekwt_commit");
    let _c = Cleanup(repo.path());
    let first = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    let wt = Path::new(&first.path);
    write(wt, "mine.txt", b"mine\n");
    git_in(wt, &["add", "-A"]);
    git_in(wt, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "mine"]);
    let mine = git_in(wt, &["rev-parse", "HEAD"]);

    let listed = list_peek_worktrees_inner(&repo.path()).unwrap();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].dirty, "a worktree with an unreferenced commit must count as dirty");

    let second = open_branch_worktree_inner(&repo.path(), "feature").unwrap();
    assert!(second.stale);
    assert_eq!(git_in(wt, &["rev-parse", "HEAD"]), mine);
}
