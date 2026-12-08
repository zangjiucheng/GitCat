//! A system-wide "summon GitCat" hotkey: ⌃⌥G on macOS, Ctrl+Alt+G elsewhere.
//!
//! Pressing it while a GitCat window is the focused window hides every GitCat
//! window. Pressing it while GitCat is in the background, hidden or minimized
//! brings every window back, the most recently used one on top and focused —
//! the ⌘Tab model, across all of GitCat's windows.
//!
//! # One owner, many processes
//!
//! Every window is its own OS process (`windows.rs`), and a system-wide hotkey
//! can only sensibly be held by one of them. Windows' `RegisterHotKey` and
//! X11's `XGrabKey` refuse a second registration outright; macOS's
//! `RegisterEventHotKey` without the exclusive flag ACCEPTS one, and then both
//! processes would toggle on every press and cancel each other out. So the
//! OS's answer is not a usable arbiter, and ownership is decided here:
//!
//! - **The owner is whoever holds an OS advisory lock** on
//!   `<app config>/summon-hotkey.owner.lock` (`File::lock`, the same std
//!   primitive `registry_lock.rs` uses). Only the owner registers the chord.
//! - **Every other process parks one thread in a blocking `lock()` call.** It
//!   costs nothing while it waits — no polling, no timer. When the owner quits
//!   (it releases first, on `ExitRequested`) or dies however it dies (the
//!   kernel drops a dead process's locks), exactly one waiter wakes up, becomes
//!   the owner and registers the chord. That is the whole takeover protocol.
//!
//! # Toggling
//!
//! The press reaches the owner only. It asks every live window (the #286
//! `live-windows.json` registry, over the `instance_focus` loopback listener —
//! see `tab_transfer.rs` for the protocol) whether it has focus and when it
//! last had it, then [`decide`]s: any window focused → hide them all, in
//! parallel; otherwise show them all, one at a time, oldest first, so the most
//! recently used window is raised last and ends up on top with focus.
//!
//! Hiding is `app.hide()` on macOS — the same per-process hide ⌘W already does
//! (`windows::close_action`), so the Dock icon, ⌘Tab and a relaunch all still
//! bring the window back. On Windows and Linux it is a MINIMIZE, not a hide: a
//! hidden window drops out of the taskbar and Alt+Tab, so if the hotkey were
//! ever turned off, taken over or broken while windows were hidden, the user
//! would have no ordinary way to get them back. A minimized window restores
//! from the taskbar like any other, and `unminimize` + `set_focus` is the same
//! path #39's focus ping has always used.
//!
//! # The setting
//!
//! Stored by the BACKEND in `<app config>/summon-hotkey.json`, not in the
//! webview's localStorage: the owner is a Rust thread that may live in a
//! process whose Settings dialog has never been opened, and separate processes
//! do not reliably see each other's localStorage writes (#286 hit exactly that
//! with `gitcat.repoTabs.v1`). Writes go through `registry_lock` because any
//! window can change it. After a write the changing window tells the owner to
//! reload (a `hotkey` request to every live window; only the owner acts), and
//! gets the owner's registration result back — which is how Settings can say
//! "another app is using this shortcut" from a window that is not the owner.
//!
//! # Threads
//!
//! The plugin's register/unregister block on the main thread, and the press
//! handler RUNS on the main thread on macOS and Windows. So: the handler only
//! spawns a thread; [`apply`]/[`pause`] run on background threads only (the
//! ownership thread, the listener thread, `run_blocking` command bodies) and
//! hold [`APPLY`] across plugin calls — it must never be taken on the main
//! thread; [`release`] runs on the main thread and takes no lock that is held
//! across a plugin call. Window operations go through `run_on_main_thread`.
//!
//! # Platforms
//!
//! Wayland has no global-shortcut API an X11-era library can use (XGrabKey on
//! XWayland only sees keys while an X window is focused), so on a Wayland
//! session the hotkey is not registered at all and Settings says so.

use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcut, Shortcut, ShortcutEvent, ShortcutState};

/// Control+Option+G on macOS, Ctrl+Alt+G on Windows/Linux — the same keys.
pub const DEFAULT_CHORD: &str = "Ctrl+Alt+KeyG";
const CONFIG_FILE: &str = "summon-hotkey.json";
const OWNER_LOCK_FILE: &str = "summon-hotkey.owner.lock";
/// A key recorder pauses the hotkey so pressing the current chord records it
/// instead of hiding the window. If the recording window never resumes (it
/// crashed, or the user walked away), the owner resumes on its own after this.
const PAUSE_MAX: Duration = Duration::from_secs(20);
/// How long a hide/show waits for its own main thread. Shorter than
/// `tab_transfer`'s reply timeout, so the asker always gets an answer.
const MAIN_WAIT: Duration = Duration::from_millis(600);
/// macOS activation is asynchronous; let the earlier raises land before the
/// most recently used window is raised on top of them.
const RAISE_SETTLE: Duration = Duration::from_millis(40);

// ------------------------------------------------------------------ chord --

/// Why a chord string was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChordError {
    Empty,
    NoKey,
    /// A second key, or a modifier after the key.
    TwoKeys,
    /// Shift alone (or nothing) would steal ordinary typing system-wide.
    NeedsModifier,
    UnsupportedKey(String),
}

const PUNCTUATION: [&str; 11] =
    ["Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Comma", "Period", "Slash"];
const NAMED: [&str; 5] = ["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

/// The keys a summon chord may end in, as W3C `KeyboardEvent.code` names (what
/// the Settings recorder captures). Layout-independent on purpose: the OS APIs
/// all bind a physical key.
fn is_allowed_key(k: &str) -> bool {
    let one = |rest: &str, ok: fn(char) -> bool| rest.len() == 1 && rest.chars().all(ok);
    if let Some(rest) = k.strip_prefix("Key") {
        return one(rest, |c| c.is_ascii_uppercase());
    }
    if let Some(rest) = k.strip_prefix("Digit") {
        return one(rest, |c| c.is_ascii_digit());
    }
    if let Some(n) = k.strip_prefix('F').and_then(|n| n.parse::<u8>().ok()) {
        // F1-F19: what Apple keyboards go up to, and what every backend maps.
        return (1..=19).contains(&n) && k == format!("F{n}");
    }
    PUNCTUATION.contains(&k) || NAMED.contains(&k)
}

/// Validate `spec` and return it in canonical form: `Ctrl+Alt+Shift+Super+<code>`
/// with only the modifiers present, in that order. Modifier names are
/// case-insensitive and accept the usual aliases; the key is a `code` name.
pub fn canonical_chord(spec: &str) -> Result<String, ChordError> {
    let (mut ctrl, mut alt, mut shift, mut sup) = (false, false, false, false);
    let mut key: Option<&str> = None;
    if spec.trim().is_empty() {
        return Err(ChordError::Empty);
    }
    for raw in spec.split('+') {
        let tok = raw.trim();
        if tok.is_empty() {
            return Err(ChordError::Empty);
        }
        if key.is_some() {
            return Err(ChordError::TwoKeys);
        }
        match tok.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => ctrl = true,
            "alt" | "option" => alt = true,
            "shift" => shift = true,
            "super" | "cmd" | "command" | "meta" | "win" => sup = true,
            _ if is_allowed_key(tok) => key = Some(tok),
            _ => return Err(ChordError::UnsupportedKey(tok.to_string())),
        }
    }
    let key = key.ok_or(ChordError::NoKey)?;
    if !(ctrl || alt || sup) {
        return Err(ChordError::NeedsModifier);
    }
    let mut out: Vec<&str> = Vec::new();
    for (on, name) in [(ctrl, "Ctrl"), (alt, "Alt"), (shift, "Shift"), (sup, "Super")] {
        if on {
            out.push(name);
        }
    }
    out.push(key);
    Ok(out.join("+"))
}

/// The plugin's own shortcut for a canonical chord. Our canonical spelling is
/// a subset of what `global_hotkey`'s parser accepts; a test pins that.
fn shortcut_of(canonical: &str) -> Option<Shortcut> {
    canonical.parse::<Shortcut>().ok()
}

// ----------------------------------------------------------------- config --

#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SummonHotkeyConfig {
    pub enabled: bool,
    /// Canonical chord, e.g. `Ctrl+Alt+KeyG` (see [`canonical_chord`]).
    pub chord: String,
}

impl Default for SummonHotkeyConfig {
    fn default() -> Self {
        Self { enabled: true, chord: DEFAULT_CHORD.into() }
    }
}

fn app_dir() -> Result<PathBuf, String> {
    // Same directory as Tauri's app_config_dir(), without an AppHandle — the
    // way safety_settings.rs resolves its own file.
    dirs::config_dir()
        .map(|d| d.join(crate::safety_settings::APP_IDENTIFIER))
        .ok_or_else(|| "no config directory on this system".to_string())
}

pub fn config_path() -> Result<PathBuf, String> {
    app_dir().map(|d| d.join(CONFIG_FILE))
}

fn owner_lock_path() -> Result<PathBuf, String> {
    app_dir().map(|d| d.join(OWNER_LOCK_FILE))
}

/// The stored setting. Missing, unreadable or holding a chord this build does
/// not accept: the defaults (a bad chord must not silently disable the key).
pub fn load_config_from(path: &Path) -> SummonHotkeyConfig {
    let Some(mut cfg) = std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str::<SummonHotkeyConfig>(&s).ok())
    else {
        return SummonHotkeyConfig::default();
    };
    cfg.chord = canonical_chord(&cfg.chord).unwrap_or_else(|_| DEFAULT_CHORD.into());
    cfg
}

fn load_config() -> SummonHotkeyConfig {
    config_path().map(|p| load_config_from(&p)).unwrap_or_default()
}

/// Validate and store `cfg` under the cross-process registry lock. Returns
/// what was stored (the chord canonicalized).
pub fn save_config_to(path: &Path, cfg: &SummonHotkeyConfig) -> Result<SummonHotkeyConfig, String> {
    let chord = canonical_chord(&cfg.chord)
        .map_err(|_| crate::i18n_err::ierrp("err_misc.hotkey_invalid", &[("chord", &cfg.chord)]))?;
    let cfg = SummonHotkeyConfig { enabled: cfg.enabled, chord };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    crate::registry_lock::with_registry_lock(path, "err_misc.hotkey_lock", || {
        // Per-process temp name: a shared one is its own cross-process race.
        let tmp = path.with_extension(format!("json.tmp.{}", std::process::id()));
        std::fs::write(&tmp, &json).map_err(|e| e.to_string())?;
        let renamed = std::fs::rename(&tmp, path).map_err(|e| e.to_string());
        let _ = std::fs::remove_file(&tmp);
        renamed
    })?;
    Ok(cfg)
}

// ----------------------------------------------------------------- status --

#[derive(Serialize, Deserialize, Type, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HotkeyState {
    /// Turned off in Settings.
    Off,
    /// Held by GitCat and working.
    Registered,
    /// The OS refused it — usually another app holds the same chord.
    Conflict,
    /// Suspended while a Settings window records a new chord.
    Paused,
    /// Not available here (Wayland, or the OS hotkey service failed to start).
    Unsupported,
    /// No GitCat window answered for the owner (it is handing over).
    Unknown,
}

#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub state: HotkeyState,
    pub chord: String,
    /// The OS's own words for a refusal, for the curious; not translated.
    pub detail: Option<String>,
}

impl HotkeyStatus {
    fn new(state: HotkeyState, chord: &str) -> Self {
        Self { state, chord: chord.to_string(), detail: None }
    }
}

#[derive(Serialize, Type, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SummonHotkeyInfo {
    pub config: SummonHotkeyConfig,
    pub status: HotkeyStatus,
}

/// What an owner can be asked over the loopback channel.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HotkeyOp {
    Status,
    Reload,
    Pause,
    Resume,
}

// ----------------------------------------------------------------- toggle --

/// One window's answer to "are you focused, and since when?".
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct WinState {
    pub focused: bool,
    /// Unix millis of its last focus gain (`tab_transfer::note_focused`).
    pub focused_at: u64,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Toggle {
    HideAll,
    /// Indices into the input, in raise order: the last one ends up on top.
    ShowAll(Vec<usize>),
}

/// GitCat is "frontmost" iff one of its windows has focus — then hide them
/// all. Otherwise show them all, least recently focused first (a stable sort,
/// so ties keep their input order).
pub(crate) fn decide(states: &[WinState]) -> Toggle {
    if states.iter().any(|s| s.focused) {
        return Toggle::HideAll;
    }
    let mut order: Vec<usize> = (0..states.len()).collect();
    order.sort_by_key(|&i| states[i].focused_at);
    Toggle::ShowAll(order)
}

/// A window the toggle acts on: this process's own, or another one by port.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Target {
    Me,
    Port(u16),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Action {
    Hide,
    Show,
}

/// Ask every port for its window state. Returns the answers plus the ports
/// nobody listens on any more (to prune from the live list).
pub(crate) fn gather(me: WinState, ports: &[u16]) -> (Vec<(Target, WinState)>, Vec<u16>) {
    use crate::tab_transfer::{ask_all, Reply, Request, SendError};
    let mut out = vec![(Target::Me, me)];
    let mut dead = Vec::new();
    for (port, res) in ask_all(ports, &Request::WinState) {
        match res {
            Ok(Reply::WinState { focused, focused_at }) => out.push((Target::Port(port), WinState { focused, focused_at })),
            // An older GitCat (no "winstate" in its vocabulary) stays put.
            Ok(_) | Err(SendError::NoReply) => {}
            Err(SendError::Unreachable) => dead.push(port),
        }
    }
    (out, dead)
}

/// Carry out [`decide`]'s verdict. `me` performs an action on this process's
/// own window; other windows get a `hide`/`show` request.
pub(crate) fn execute(windows: &[(Target, WinState)], me: &(dyn Fn(Action) + Sync)) {
    use crate::tab_transfer::{ask_all, send_request, Request};
    let states: Vec<WinState> = windows.iter().map(|w| w.1).collect();
    match decide(&states) {
        Toggle::HideAll => {
            let ports: Vec<u16> =
                windows.iter().filter_map(|w| if let Target::Port(p) = w.0 { Some(p) } else { None }).collect();
            std::thread::scope(|s| {
                s.spawn(|| ask_all(&ports, &Request::Hide));
                if windows.iter().any(|w| w.0 == Target::Me) {
                    me(Action::Hide);
                }
            });
        }
        Toggle::ShowAll(order) => {
            let n = order.len();
            for (k, i) in order.into_iter().enumerate() {
                if k + 1 == n && n > 1 {
                    std::thread::sleep(RAISE_SETTLE);
                }
                match windows[i].0 {
                    Target::Me => me(Action::Show),
                    // Sequential and acknowledged: each window has been raised
                    // before the next one is asked, so the stacking follows.
                    Target::Port(p) => {
                        let _ = send_request(p, &Request::Show);
                    }
                }
            }
        }
    }
}

/// Run `f` on the main thread and wait (bounded) until it has.
fn on_main_and_wait(app: &AppHandle<Wry>, f: impl FnOnce(&AppHandle<Wry>) + Send + 'static) {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    if app
        .run_on_main_thread(move || {
            f(&handle);
            let _ = tx.send(());
        })
        .is_ok()
    {
        let _ = rx.recv_timeout(MAIN_WAIT);
    }
}

/// Hide this process's window: the macOS app hide ⌘W uses, a minimize elsewhere
/// (see the module doc for why not a hide).
pub(crate) fn hide_self(app: &AppHandle<Wry>) {
    on_main_and_wait(app, hide_window);
}

#[cfg(target_os = "macos")]
fn hide_window(app: &AppHandle<Wry>) {
    let _ = app.hide();
}

#[cfg(not(target_os = "macos"))]
fn hide_window(app: &AppHandle<Wry>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.minimize();
    }
}

/// Bring this process's window back and raise it — the same sequence as #39's
/// focus ping (`instance_focus::raise_main_window`), but waited for, so the
/// caller can order several windows.
pub(crate) fn show_self(app: &AppHandle<Wry>) {
    on_main_and_wait(app, |app| {
        if let Some(w) = app.get_webview_window("main") {
            #[cfg(target_os = "macos")]
            let _ = app.show();
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    });
}

fn self_state() -> WinState {
    let (focused, focused_at) = crate::tab_transfer::focus_state();
    WinState { focused, focused_at }
}

static TOGGLING: AtomicBool = AtomicBool::new(false);

fn run_toggle(app: &AppHandle<Wry>) {
    let own = crate::instance_focus::focus_port();
    let reg = crate::tab_transfer::live_registry_path(app);
    let ports = reg.as_deref().map(|r| crate::tab_transfer::live_ports_at(r, own)).unwrap_or_default();
    let (windows, dead) = gather(self_state(), &ports);
    if let Some(r) = reg.as_deref() {
        crate::tab_transfer::remove_live_at(r, &dead);
    }
    let me = |a: Action| match a {
        Action::Hide => hide_self(app),
        Action::Show => show_self(app),
    };
    execute(&windows, &me);
}

/// The press handler. Runs on the main thread on macOS and Windows, so it only
/// hands off; a press while the previous toggle is still running is dropped.
fn on_hotkey(app: &AppHandle<Wry>, _shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state != ShortcutState::Pressed || TOGGLING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("summon-hotkey-toggle".into()).spawn(move || {
        run_toggle(&app);
        TOGGLING.store(false, Ordering::SeqCst);
    });
    if spawned.is_err() {
        TOGGLING.store(false, Ordering::SeqCst);
    }
}

// -------------------------------------------------------------- ownership --

/// Open (creating) the owner lock file and BLOCK until this process holds it.
/// The kernel releases it when the holder exits or dies, which is what makes a
/// parked waiter the takeover mechanism.
pub fn acquire_owner_lock(path: &Path) -> std::io::Result<File> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Write access: Windows' LockFileEx needs it for an exclusive lock.
    let f = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path)?;
    f.lock()?;
    Ok(f)
}

static IS_OWNER: AtomicBool = AtomicBool::new(false);
/// The held lock, so [`release`] can hand over before the process is gone.
static OWNER_LOCK: Mutex<Option<File>> = Mutex::new(None);
/// The owner's current registration result.
static STATUS: Mutex<Option<HotkeyStatus>> = Mutex::new(None);
/// What this process has registered, so it can unregister exactly that.
///
/// Never `GlobalShortcut::unregister_all`: it holds the plugin's own map lock
/// ACROSS its main-thread hop, and the press dispatcher takes that same lock
/// on the main thread — a press landing during a reload would deadlock the UI.
/// `unregister(one)` only takes the lock after the hop.
static REGISTERED: Mutex<Option<Shortcut>> = Mutex::new(None);
/// Serializes apply/pause. Held ACROSS plugin calls, which block on the main
/// thread — so it must never be taken ON the main thread.
static APPLY: Mutex<()> = Mutex::new(());
/// Bumped by every apply/pause; a pause's auto-resume only fires if nothing
/// happened since.
static GENERATION: AtomicU64 = AtomicU64::new(0);
/// Why the plugin could not start in this process, if it could not.
static PLUGIN_ERR: OnceLock<String> = OnceLock::new();

fn set_status(s: &HotkeyStatus) {
    if let Ok(mut g) = STATUS.lock() {
        *g = Some(s.clone());
    }
}

fn plugin(app: &AppHandle<Wry>) -> Option<tauri::State<'_, GlobalShortcut<Wry>>> {
    app.try_state::<GlobalShortcut<Wry>>()
}

/// Unregister whatever this process registered (see [`REGISTERED`]).
fn unregister_ours(gs: &GlobalShortcut<Wry>) {
    let held = REGISTERED.lock().ok().and_then(|mut g| g.take());
    if let Some(sc) = held {
        let _ = gs.unregister(sc);
    }
}

/// (Re)register from the stored setting. Owner only; background threads only.
fn apply(app: &AppHandle<Wry>) -> HotkeyStatus {
    let _g = APPLY.lock().unwrap_or_else(|e| e.into_inner());
    GENERATION.fetch_add(1, Ordering::SeqCst);
    let cfg = load_config();
    let Some(gs) = plugin(app) else {
        let s = HotkeyStatus { detail: PLUGIN_ERR.get().cloned(), ..HotkeyStatus::new(HotkeyState::Unsupported, &cfg.chord) };
        set_status(&s);
        return s;
    };
    unregister_ours(&gs);
    let status = if !cfg.enabled {
        HotkeyStatus::new(HotkeyState::Off, &cfg.chord)
    } else {
        match shortcut_of(&cfg.chord) {
            Some(sc) => match gs.on_shortcut(sc, on_hotkey) {
                Ok(()) => {
                    if let Ok(mut g) = REGISTERED.lock() {
                        *g = Some(sc);
                    }
                    // Lost ownership (quit) while registering: give it back.
                    if !IS_OWNER.load(Ordering::SeqCst) {
                        unregister_ours(&gs);
                    }
                    HotkeyStatus::new(HotkeyState::Registered, &cfg.chord)
                }
                Err(e) => {
                    log::warn!("summon hotkey {} was refused: {e}", cfg.chord);
                    HotkeyStatus { detail: Some(e.to_string()), ..HotkeyStatus::new(HotkeyState::Conflict, &cfg.chord) }
                }
            },
            None => HotkeyStatus { detail: Some("unparseable".into()), ..HotkeyStatus::new(HotkeyState::Conflict, &cfg.chord) },
        }
    };
    set_status(&status);
    status
}

/// Suspend the hotkey while a window records a new chord, resuming on its own
/// after [`PAUSE_MAX`] unless something else (a save, a resume) came first.
fn pause(app: &AppHandle<Wry>) -> HotkeyStatus {
    let gen;
    let status;
    {
        let _g = APPLY.lock().unwrap_or_else(|e| e.into_inner());
        gen = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some(gs) = plugin(app) {
            unregister_ours(&gs);
        }
        status = HotkeyStatus::new(HotkeyState::Paused, &load_config().chord);
        set_status(&status);
    }
    let app = app.clone();
    let _ = std::thread::Builder::new().name("summon-hotkey-pause".into()).spawn(move || {
        std::thread::sleep(PAUSE_MAX);
        if GENERATION.load(Ordering::SeqCst) == gen && IS_OWNER.load(Ordering::SeqCst) {
            apply(&app);
        }
    });
    status
}

/// Serve `op` if this process is the owner; `None` otherwise. Called from the
/// listener thread and from command bodies — never the main thread.
pub(crate) fn owner_op(app: &AppHandle<Wry>, op: HotkeyOp) -> Option<HotkeyStatus> {
    if !IS_OWNER.load(Ordering::SeqCst) {
        return None;
    }
    Some(match op {
        HotkeyOp::Status => STATUS
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| HotkeyStatus::new(HotkeyState::Unknown, &load_config().chord)),
        HotkeyOp::Reload | HotkeyOp::Resume => apply(app),
        HotkeyOp::Pause => pause(app),
    })
}

/// Pick the first owner answer out of a broadcast's replies.
pub(crate) fn owner_answer(
    replies: Vec<(u16, Result<crate::tab_transfer::Reply, crate::tab_transfer::SendError>)>,
) -> (Option<HotkeyStatus>, Vec<u16>) {
    use crate::tab_transfer::{Reply, SendError};
    let mut found = None;
    let mut dead = Vec::new();
    for (port, r) in replies {
        match r {
            Ok(Reply::Hotkey { status }) if found.is_none() => found = Some(status),
            Err(SendError::Unreachable) => dead.push(port),
            _ => {}
        }
    }
    (found, dead)
}

/// `op` answered by whichever process owns the hotkey — this one, or another
/// window asked over loopback.
fn op_anywhere(app: &AppHandle<Wry>, op: HotkeyOp) -> HotkeyStatus {
    if !platform_supported() {
        return HotkeyStatus::new(HotkeyState::Unsupported, &load_config().chord);
    }
    if let Some(s) = owner_op(app, op) {
        return s;
    }
    if let Some(err) = PLUGIN_ERR.get() {
        // This process never competed for ownership; the others most likely
        // failed the same way, but ask anyway below if any are around.
        log::debug!("summon hotkey: local plugin unavailable ({err})");
    }
    let own = crate::instance_focus::focus_port();
    let reg = crate::tab_transfer::live_registry_path(app);
    let ports = reg.as_deref().map(|r| crate::tab_transfer::live_ports_at(r, own)).unwrap_or_default();
    let (found, dead) = owner_answer(crate::tab_transfer::ask_all(&ports, &crate::tab_transfer::Request::Hotkey { op }));
    if let Some(r) = reg.as_deref() {
        crate::tab_transfer::remove_live_at(r, &dead);
    }
    found.unwrap_or_else(|| {
        let chord = load_config().chord;
        match PLUGIN_ERR.get() {
            Some(e) => HotkeyStatus { detail: Some(e.clone()), ..HotkeyStatus::new(HotkeyState::Unsupported, &chord) },
            None => HotkeyStatus::new(HotkeyState::Unknown, &chord),
        }
    })
}

/// Pure half of [`platform_supported`]: is this a Wayland session?
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn is_wayland_session(session_type: Option<&str>, wayland_display: bool) -> bool {
    wayland_display || session_type.is_some_and(|t| t.eq_ignore_ascii_case("wayland"))
}

/// False on a Wayland session (see the module doc). Checked from the SESSION,
/// not GDK's backend: forcing GitCat onto XWayland does not make an X grab see
/// keys typed into Wayland-native apps.
pub fn platform_supported() -> bool {
    #[cfg(target_os = "linux")]
    {
        let st = std::env::var("XDG_SESSION_TYPE").ok();
        !is_wayland_session(st.as_deref(), std::env::var_os("WAYLAND_DISPLAY").is_some())
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// Called once from `run()`'s setup, on the main thread: load the plugin (so
/// its hotkey manager lives on the main thread, which macOS and Windows need)
/// and park this process's ownership waiter.
pub fn start(app: &AppHandle<Wry>) {
    if !platform_supported() {
        return;
    }
    if let Err(e) = app.plugin(tauri_plugin_global_shortcut::Builder::new().build()) {
        log::warn!("summon hotkey unavailable: {e}");
        let _ = PLUGIN_ERR.set(e.to_string());
        return;
    }
    let path = match owner_lock_path() {
        Ok(p) => p,
        Err(e) => {
            log::warn!("summon hotkey: {e}");
            return;
        }
    };
    let app = app.clone();
    let _ = std::thread::Builder::new().name("summon-hotkey-owner".into()).spawn(move || match acquire_owner_lock(&path) {
        Ok(f) => {
            if let Ok(mut g) = OWNER_LOCK.lock() {
                *g = Some(f);
            }
            IS_OWNER.store(true, Ordering::SeqCst);
            log::info!("summon hotkey: this window owns it");
            apply(&app);
        }
        Err(e) => log::warn!("summon hotkey: could not take ownership ({e})"),
    });
}

/// On quit (main thread): unregister and drop the lock NOW, so a parked waiter
/// in another window takes over without waiting for this process to finish
/// exiting. Takes no lock that is held across a plugin call.
pub fn release(app: &AppHandle<Wry>) {
    if !IS_OWNER.swap(false, Ordering::SeqCst) {
        return;
    }
    if let Some(gs) = plugin(app) {
        unregister_ours(&gs);
    }
    if let Ok(mut g) = OWNER_LOCK.lock() {
        if let Some(f) = g.take() {
            let _ = f.unlock();
        }
    }
}

// --------------------------------------------------------------- commands --

/// JS: `commands.summonHotkeyGet()` — the stored setting and the owner's
/// registration status.
#[tauri::command]
#[specta::specta]
pub async fn summon_hotkey_get(app: AppHandle<Wry>) -> SummonHotkeyInfo {
    crate::blocking::run_blocking(move || SummonHotkeyInfo { config: load_config(), status: op_anywhere(&app, HotkeyOp::Status) })
        .await
}

/// JS: `commands.summonHotkeySet(config)` — store the setting (every window
/// reads the same file) and have the owner re-register now. The returned
/// status is the owner's result, so a refusal shows in THIS window's Settings.
#[tauri::command]
#[specta::specta]
pub async fn summon_hotkey_set(app: AppHandle<Wry>, config: SummonHotkeyConfig) -> Result<SummonHotkeyInfo, String> {
    crate::blocking::run_blocking(move || {
        let saved = save_config_to(&config_path()?, &config)?;
        Ok(SummonHotkeyInfo { config: saved, status: op_anywhere(&app, HotkeyOp::Reload) })
    })
    .await
}

/// JS: `commands.summonHotkeyPause(paused)` — suspend the hotkey while the
/// Settings recorder listens (so the current chord can be recorded rather than
/// hiding the window), and resume it after.
#[tauri::command]
#[specta::specta]
pub async fn summon_hotkey_pause(app: AppHandle<Wry>, paused: bool) -> HotkeyStatus {
    crate::blocking::run_blocking(move || op_anywhere(&app, if paused { HotkeyOp::Pause } else { HotkeyOp::Resume })).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tab_transfer::{encode_line, parse_incoming, Incoming, Reply, Request};
    use std::io::{BufRead, BufReader, Write};
    use std::net::{Ipv4Addr, TcpListener};
    use std::sync::Arc;
    use std::time::Instant;

    #[test]
    fn the_default_is_control_option_g_and_canonical() {
        assert_eq!(canonical_chord(DEFAULT_CHORD).as_deref(), Ok(DEFAULT_CHORD));
        let sc = shortcut_of(DEFAULT_CHORD).unwrap();
        use tauri_plugin_global_shortcut::{Code, Modifiers};
        assert_eq!(sc, Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyG));
    }

    #[test]
    fn chords_canonicalize_modifier_order_and_aliases() {
        assert_eq!(canonical_chord("super+shift+alt+ctrl+KeyK").unwrap(), "Ctrl+Alt+Shift+Super+KeyK");
        assert_eq!(canonical_chord(" Option + Cmd + Space ").unwrap(), "Alt+Super+Space");
        assert_eq!(canonical_chord("Control+F5").unwrap(), "Ctrl+F5");
        assert_eq!(canonical_chord("Win+Digit1").unwrap(), "Super+Digit1");
    }

    #[test]
    fn chords_that_would_steal_typing_or_are_malformed_are_refused() {
        assert_eq!(canonical_chord("KeyG"), Err(ChordError::NeedsModifier));
        assert_eq!(canonical_chord("Shift+KeyG"), Err(ChordError::NeedsModifier));
        assert_eq!(canonical_chord("Ctrl+Alt"), Err(ChordError::NoKey));
        assert_eq!(canonical_chord(""), Err(ChordError::Empty));
        assert_eq!(canonical_chord("Ctrl++KeyG"), Err(ChordError::Empty));
        assert_eq!(canonical_chord("Ctrl+KeyG+Alt"), Err(ChordError::TwoKeys));
        assert_eq!(canonical_chord("Ctrl+KeyG+KeyH"), Err(ChordError::TwoKeys));
        assert_eq!(canonical_chord("Ctrl+g"), Err(ChordError::UnsupportedKey("g".into())));
        assert_eq!(canonical_chord("Ctrl+Escape"), Err(ChordError::UnsupportedKey("Escape".into())));
        assert_eq!(canonical_chord("Ctrl+F20"), Err(ChordError::UnsupportedKey("F20".into())));
        assert_eq!(canonical_chord("Ctrl+F05"), Err(ChordError::UnsupportedKey("F05".into())));
        assert_eq!(canonical_chord("Ctrl+KeyAB"), Err(ChordError::UnsupportedKey("KeyAB".into())));
    }

    #[test]
    fn every_key_we_accept_is_one_the_plugin_can_register() {
        let mut keys: Vec<String> = Vec::new();
        keys.extend(('A'..='Z').map(|c| format!("Key{c}")));
        keys.extend(('0'..='9').map(|c| format!("Digit{c}")));
        keys.extend((1..=19).map(|n| format!("F{n}")));
        keys.extend(PUNCTUATION.iter().chain(NAMED.iter()).map(|s| s.to_string()));
        for k in keys {
            let canon = canonical_chord(&format!("Ctrl+Alt+Shift+Super+{k}")).unwrap();
            assert!(shortcut_of(&canon).is_some(), "global_hotkey cannot parse {canon}");
        }
    }

    fn tmp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("gitcat-summon-{tag}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn config_round_trips_and_missing_or_corrupt_reads_as_the_default() {
        let d = tmp_dir("cfg");
        let p = d.join(CONFIG_FILE);
        assert_eq!(load_config_from(&p), SummonHotkeyConfig::default(), "missing file = default, enabled");
        let saved = save_config_to(&p, &SummonHotkeyConfig { enabled: false, chord: "shift+ctrl+KeyH".into() }).unwrap();
        assert_eq!(saved, SummonHotkeyConfig { enabled: false, chord: "Ctrl+Shift+KeyH".into() });
        assert_eq!(load_config_from(&p), saved);
        assert!(std::fs::read_dir(&d).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().contains(".tmp")));
        std::fs::write(&p, "{ nope").unwrap();
        assert_eq!(load_config_from(&p), SummonHotkeyConfig::default());
        // A hand-edited file with a chord this build refuses keeps the setting
        // ON with the default chord rather than silently disabling it.
        std::fs::write(&p, r#"{"enabled":true,"chord":"KeyG"}"#).unwrap();
        assert_eq!(load_config_from(&p).chord, DEFAULT_CHORD);
        // Unknown fields (a newer GitCat) are ignored; missing ones default.
        std::fs::write(&p, r#"{"enabled":false,"future":1}"#).unwrap();
        assert_eq!(load_config_from(&p), SummonHotkeyConfig { enabled: false, chord: DEFAULT_CHORD.into() });
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn saving_an_invalid_chord_fails_and_keeps_the_old_file() {
        let d = tmp_dir("bad");
        let p = d.join(CONFIG_FILE);
        save_config_to(&p, &SummonHotkeyConfig::default()).unwrap();
        let err = save_config_to(&p, &SummonHotkeyConfig { enabled: true, chord: "Shift+KeyQ".into() }).unwrap_err();
        assert!(err.starts_with("i18n:err_misc.hotkey_invalid"), "{err}");
        assert_eq!(load_config_from(&p), SummonHotkeyConfig::default());
        let _ = std::fs::remove_dir_all(&d);
    }

    fn ws(focused: bool, focused_at: u64) -> WinState {
        WinState { focused, focused_at }
    }

    #[test]
    fn any_focused_window_means_hide_everything() {
        assert_eq!(decide(&[ws(false, 9), ws(true, 1), ws(false, 5)]), Toggle::HideAll);
        assert_eq!(decide(&[ws(true, 0)]), Toggle::HideAll);
    }

    #[test]
    fn otherwise_show_everything_most_recently_used_last() {
        assert_eq!(decide(&[ws(false, 200), ws(false, 300), ws(false, 100)]), Toggle::ShowAll(vec![2, 0, 1]));
        // Never-focused windows (0) go first; ties keep input order.
        assert_eq!(decide(&[ws(false, 0), ws(false, 50), ws(false, 0)]), Toggle::ShowAll(vec![0, 2, 1]));
        assert_eq!(decide(&[ws(false, 7)]), Toggle::ShowAll(vec![0]));
    }

    #[test]
    fn wayland_sessions_are_detected_from_the_session_not_gdk() {
        assert!(is_wayland_session(Some("wayland"), false));
        assert!(is_wayland_session(Some("Wayland"), false));
        assert!(is_wayland_session(None, true));
        assert!(!is_wayland_session(Some("x11"), false));
        assert!(!is_wayland_session(None, false));
    }

    /// A stand-in window: answers `winstate` with `state`, logs every request
    /// line it gets (with when) into `log`, and acknowledges hide/show.
    fn fake_window(
        state: WinState,
        conns: usize,
        log: Arc<Mutex<Vec<(u16, String, Instant)>>>,
    ) -> (u16, std::thread::JoinHandle<()>) {
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            for _ in 0..conns {
                let Ok((s, _)) = l.accept() else { break };
                let mut line = String::new();
                BufReader::new(s.try_clone().unwrap()).read_line(&mut line).unwrap();
                let Incoming::Request(req) = parse_incoming(&line) else { panic!("not a request: {line:?}") };
                let reply = match req {
                    Request::WinState => Reply::WinState { focused: state.focused, focused_at: state.focused_at },
                    Request::Show => {
                        // A raise takes a moment; the next one must wait for it.
                        std::thread::sleep(Duration::from_millis(15));
                        Reply::Ok
                    }
                    _ => Reply::Ok,
                };
                log.lock().unwrap().push((port, format!("{req:?}"), Instant::now()));
                let mut s = s;
                s.write_all(encode_line(&reply).as_bytes()).unwrap();
            }
        });
        (port, h)
    }

    #[test]
    fn a_press_with_gitcat_in_the_background_raises_every_window_most_recent_last() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let (older, h1) = fake_window(ws(false, 100), 2, log.clone());
        let (newest, h2) = fake_window(ws(false, 300), 2, log.clone());
        let dead = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();

        let (windows, gone) = gather(ws(false, 200), &[older, newest, dead]);
        assert_eq!(gone, vec![dead], "a window that is gone is reported for pruning");
        assert_eq!(windows.len(), 3);

        let me_log = log.clone();
        let me = move |a: Action| me_log.lock().unwrap().push((0, format!("me:{a:?}"), Instant::now()));
        execute(&windows, &me);
        h1.join().unwrap();
        h2.join().unwrap();

        let events: Vec<(u16, String)> =
            log.lock().unwrap().iter().filter(|e| !e.1.contains("WinState")).map(|e| (e.0, e.1.clone())).collect();
        assert_eq!(events, vec![(older, "Show".into()), (0, "me:Show".into()), (newest, "Show".into())]);
    }

    #[test]
    fn a_press_with_any_gitcat_window_focused_hides_them_all() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let (a, h1) = fake_window(ws(true, 500), 2, log.clone());
        let (b, h2) = fake_window(ws(false, 100), 2, log.clone());
        let (windows, _) = gather(ws(false, 400), &[a, b]);
        let me_log = log.clone();
        let me = move |act: Action| me_log.lock().unwrap().push((0, format!("me:{act:?}"), Instant::now()));
        execute(&windows, &me);
        h1.join().unwrap();
        h2.join().unwrap();
        let mut hidden: Vec<(u16, String)> =
            log.lock().unwrap().iter().filter(|e| !e.1.contains("WinState")).map(|e| (e.0, e.1.clone())).collect();
        hidden.sort();
        let mut want = vec![(0, "me:Hide".to_string()), (a, "Hide".into()), (b, "Hide".into())];
        want.sort();
        assert_eq!(hidden, want);
    }

    #[test]
    fn an_older_gitcat_that_does_not_answer_winstate_is_left_alone() {
        // A #286-era window parses "winstate" as Unknown and never replies.
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            if let Ok((s, _)) = l.accept() {
                let mut line = String::new();
                let _ = BufReader::new(s).read_line(&mut line);
            }
        });
        let (windows, dead) = gather(ws(true, 1), &[port]);
        h.join().unwrap();
        assert_eq!(windows, vec![(Target::Me, ws(true, 1))]);
        assert!(dead.is_empty(), "a silent window is not a dead one");
    }

    #[test]
    fn the_owner_answer_is_picked_out_of_a_broadcast() {
        use crate::tab_transfer::{ask_all, Request};
        let owner_status = HotkeyStatus {
            state: HotkeyState::Conflict,
            chord: DEFAULT_CHORD.into(),
            detail: Some("already registered".into()),
        };
        let reply_owner = Reply::Hotkey { status: owner_status.clone() };
        let spawn = |reply: Reply| {
            let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let port = l.local_addr().unwrap().port();
            let h = std::thread::spawn(move || {
                let (s, _) = l.accept().unwrap();
                let mut line = String::new();
                BufReader::new(s.try_clone().unwrap()).read_line(&mut line).unwrap();
                let got = parse_incoming(&line);
                let mut s = s;
                s.write_all(encode_line(&reply).as_bytes()).unwrap();
                got
            });
            (port, h)
        };
        let (p1, h1) = spawn(Reply::Miss); // a non-owner
        let (p2, h2) = spawn(reply_owner);
        let dead = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        let (found, gone) = owner_answer(ask_all(&[p1, p2, dead], &Request::Hotkey { op: HotkeyOp::Reload }));
        assert_eq!(found, Some(owner_status));
        assert_eq!(gone, vec![dead]);
        for h in [h1, h2] {
            assert_eq!(h.join().unwrap(), Incoming::Request(Request::Hotkey { op: HotkeyOp::Reload }));
        }
    }

    #[test]
    fn a_parked_waiter_takes_over_the_moment_the_owner_lets_go() {
        let d = tmp_dir("owner");
        let path = d.join(OWNER_LOCK_FILE);
        let owner = acquire_owner_lock(&path).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let p = path.clone();
        let waiter = std::thread::spawn(move || {
            let f = acquire_owner_lock(&p).unwrap();
            tx.send(()).unwrap();
            f
        });
        assert!(rx.recv_timeout(Duration::from_millis(200)).is_err(), "a second owner while the first holds the lock");
        drop(owner); // the owner quits (or dies: the kernel drops the lock either way)
        rx.recv_timeout(Duration::from_secs(5)).expect("the waiter must take over");
        let second = waiter.join().unwrap();
        // ...and now IT is the owner: nobody else gets in.
        let probe = OpenOptions::new().read(true).write(true).open(&path).unwrap();
        assert!(probe.try_lock().is_err(), "the new owner holds the lock");
        drop(second);
        let _ = std::fs::remove_dir_all(&d);
    }
}
