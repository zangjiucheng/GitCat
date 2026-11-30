//! A GUI launch (Finder, Dock, Spotlight, a desktop launcher) inherits
//! launchd's/the session's bare `PATH` (`/usr/bin:/bin:/usr/sbin:/sbin` on
//! macOS), not the one the user's login shell builds. Every git subprocess
//! this app spawns inherits that, so anything git itself shells out to —
//! a `!gh auth git-credential` credential helper, `git-lfs`, a gpg/ssh signing
//! program installed by Homebrew or Nix — fails with "command not found" even
//! though the same command works in the user's own terminal.
//!
//! Fixed the way VS Code does it: ask the user's login shell for its `PATH`
//! once at startup and adopt it for this whole process.

#[cfg(unix)]
const MARKER_START: &str = "__GITCAT_ENV_START__";
#[cfg(unix)]
const MARKER_END: &str = "__GITCAT_ENV_END__";

#[cfg(target_os = "macos")]
const FALLBACK_SHELL: &str = "/bin/zsh";
#[cfg(all(unix, not(target_os = "macos")))]
const FALLBACK_SHELL: &str = "/bin/sh";

/// Must run before any other thread exists (`set_var` is process-wide), i.e.
/// from `main()` ahead of Tauri's boot. A launch from a terminal (`TERM` set,
/// e.g. `tauri dev`) already has the right `PATH` and is left alone, as is any
/// failure or timeout — the bare `PATH` is what the app had before anyway.
#[cfg(unix)]
pub fn adopt_login_shell_path() {
    if std::env::var_os("TERM").is_some() {
        return;
    }
    if let Some(path) = login_shell_path() {
        // SAFETY: called from main() before Tauri spawns any thread.
        unsafe { std::env::set_var("PATH", path) };
    }
}

#[cfg(not(unix))]
pub fn adopt_login_shell_path() {}

#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| FALLBACK_SHELL.into());
    let mut cmd = std::process::Command::new(shell);
    // Login but NOT interactive: `-i` would run interactive-only rc code such
    // as tmux auto-start or prompt themes with no terminal attached.
    // Using `/usr/bin/env` rather than expanding `$PATH` works identically
    // across POSIX shells, fish (where `$PATH` is space-joined), and csh/tcsh.
    cmd.args(["-l", "-c", &format!("echo {MARKER_START}; /usr/bin/env; echo {MARKER_END}")]);
    let out = crate::procutil::output_with_timeout(cmd, std::time::Duration::from_secs(5)).ok()?;
    if !out.status.success() {
        return None;
    }
    extract_path(&String::from_utf8_lossy(&out.stdout))
}

/// Profile scripts may print banners of their own, so `PATH=` is read only
/// from the `/usr/bin/env` block bounded by our markers.
#[cfg(unix)]
fn extract_path(stdout: &str) -> Option<String> {
    let after_start = &stdout[stdout.find(MARKER_START)? + MARKER_START.len()..];
    let block = &after_start[..after_start.find(MARKER_END)?];
    block
        .lines()
        .find_map(|line| line.strip_prefix("PATH="))
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_string)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn extracts_the_path_between_markers_ignoring_profile_noise() {
        let out = format!(
            "welcome!\nPATH=/ignored/before\n{MARKER_START}\nHOME=/Users/me\nPATH=/opt/homebrew/bin:/usr/bin\nSHELL=/bin/zsh\n{MARKER_END}\nPATH=/ignored/after\n"
        );
        assert_eq!(extract_path(&out).as_deref(), Some("/opt/homebrew/bin:/usr/bin"));
    }

    #[test]
    fn rejects_missing_or_empty_values() {
        assert_eq!(extract_path("no markers"), None);
        assert_eq!(extract_path(&format!("{MARKER_START}\nPATH=\n{MARKER_END}\n")), None);
        assert_eq!(extract_path(&format!("{MARKER_START}\nHOME=/Users/me\n{MARKER_END}\n")), None);
        assert_eq!(extract_path(&format!("{MARKER_START}\nPATH=/usr/bin\n")), None);
    }

    #[test]
    fn reads_a_real_login_shell_path() {
        let path = login_shell_path().expect("login shell should report a PATH");
        assert!(path.contains("/usr/bin"), "got {path:?}");
    }
}
