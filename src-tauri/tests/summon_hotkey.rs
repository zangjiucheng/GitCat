//! The summon hotkey's ownership hand-over, across real OS PROCESSES.
//!
//! Exactly one GitCat window may hold the system-wide hotkey, and when that
//! window's process goes away another must take it over (see
//! `summon_hotkey.rs`'s module doc). The unit test there covers the polite
//! case — the owner drops its lock. What a thread cannot show is the case the
//! design leans on hardest: the owner CRASHES, never runs its quit handler, and
//! the kernel is the only thing left to release the lock. So this file kills a
//! child process that holds it and checks that a parked waiter wakes up.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use gitcat_lib::summon_hotkey::acquire_owner_lock;

const ENV_DIR: &str = "GITCAT_SUMMON_TEST_DIR";
/// A hang detector, not a timing assertion.
const WAIT_TIMEOUT: Duration = Duration::from_secs(30);

fn temp_dir() -> PathBuf {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("gitcat-summon-xproc-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn wait_for(path: &Path) {
    let start = Instant::now();
    while !path.exists() {
        assert!(start.elapsed() < WAIT_TIMEOUT, "timed out waiting for {}", path.display());
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// The child: take ownership, say so, then hang until killed. A no-op without
/// the parent's environment, so `cargo test -- --ignored` stays green.
#[test]
#[ignore = "child process of the ownership hand-over test; the parent re-execs this binary to run it"]
fn owner_child() {
    let Ok(dir) = std::env::var(ENV_DIR) else { return };
    let dir = PathBuf::from(dir);
    let _held = acquire_owner_lock(&dir.join("owner.lock")).expect("the child takes the lock first");
    std::fs::write(dir.join("owned"), b"").unwrap();
    std::thread::sleep(Duration::from_secs(120));
}

#[test]
fn a_waiting_window_takes_over_when_the_owner_process_is_killed() {
    let dir = temp_dir();
    let lock = dir.join("owner.lock");
    let exe = std::env::current_exe().unwrap();
    let mut child = Command::new(&exe)
        .args(["--exact", "--ignored", "owner_child"])
        .env(ENV_DIR, &dir)
        .spawn()
        .expect("spawning the owner child");
    wait_for(&dir.join("owned"));

    // Park a waiter exactly as a second window does.
    let (tx, rx) = std::sync::mpsc::channel();
    let path = lock.clone();
    let waiter = std::thread::spawn(move || {
        let f = acquire_owner_lock(&path).expect("the waiter eventually takes the lock");
        let _ = tx.send(());
        f
    });
    assert!(rx.recv_timeout(Duration::from_millis(300)).is_err(), "two owners at once while the child is alive");

    // A crash: no quit handler, no unlock. Only the kernel can let go now.
    child.kill().expect("killing the owner child");
    let _ = child.wait();
    rx.recv_timeout(WAIT_TIMEOUT).expect("the parked waiter must take over from a killed owner");
    drop(waiter.join().unwrap());
    let _ = std::fs::remove_dir_all(&dir);
}
