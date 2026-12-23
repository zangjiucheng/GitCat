//! Moving a repository tab between GitCat windows (drag a tab out of its window
//! to pop it out, or onto another window's tab bar to merge it there).
//!
//! Every window is its own OS process (`windows.rs`), so "which window is under
//! the cursor?" cannot be answered in-process. Each window already runs a
//! loopback listener for #39's focus routing (`instance_focus.rs`); this module
//! adds a second message vocabulary to that same channel plus a registry that
//! lists EVERY live window (the #39 registry only lists windows that currently
//! show a repo, so an empty Dashboard-only window could never be a target).
//!
//! # Protocol
//!
//! One line each way over a fresh loopback TCP connection. The legacy `focus\n`
//! line is still accepted verbatim; anything starting with `{` is a JSON
//! [`Request`], answered by one JSON [`Reply`] line:
//!
//! - `probe {x, y}` — "is this desktop point over your tab bar?" The target
//!   converts the point into its own client (CSS px) space and answers `hit`
//!   (with the client point and when it last had focus) or `miss`.
//! - `hint {client_x}` — show (or, with `null`, clear) the insertion marker
//!   while a tab hovers over this window.
//! - `adopt {path, client_x}` — take the repo as a tab at that x, activate it
//!   and raise the window. Answered `ok` once it is scheduled; the source then
//!   drops its own tab.
//!
//! The summon hotkey (`summon_hotkey.rs`) adds four more:
//!
//! - `winstate` — "do you have focus, and since when?", answered `winstate
//!   {focused, focused_at}`.
//! - `hide` / `show` — hide (macOS) or minimize this window, or bring it back
//!   and raise it. Answered `ok` once DONE, not merely scheduled, so the asker
//!   can raise several windows in order.
//! - `hotkey {op}` — for the hotkey's owning window only: report, reload,
//!   pause or resume its registration. The owner answers `hotkey {status}`,
//!   everyone else `miss`.
//!
//! An older GitCat parses any of these as unknown and closes without a reply,
//! which the asker treats as "no answer" (never as a dead window) and skips.
//!
//! The source asks every live window in parallel and picks the hit whose window
//! was focused most recently: z-order is not observable across processes, and
//! focus order is the best cheap stand-in for "the window on top".
//!
//! # Coordinates
//!
//! A "desktop point" lives in whichever space is GLOBAL on the platform:
//! logical points on macOS (Cocoa's own global space; tao's `cursor_position`
//! scales it by the PRIMARY monitor while `inner_position` scales by the
//! window's OWN monitor, so raw physical values disagree on mixed-DPI setups),
//! GTK's application pixels on Linux/X11, and physical pixels on Windows (the
//! per-monitor-DPI virtual screen). See [`desktop_to_client`].
//!
//! Wayland exposes neither the global cursor position nor window positions, so
//! there the probe reports no cursor and the drag falls back to plain pop-out.
//!
//! # Threads
//!
//! Requests are served on the focus listener's background thread. Anything that
//! reaches the webview goes through `event_util::emit_on_main` (a bare
//! off-thread `emit` deadlocks the UI); window getters are fine there because
//! Tauri marshals them to the main thread and the main thread never waits on
//! this listener.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, Wry};

const LIVE_FILE: &str = "live-windows.json";
const CONNECT_TIMEOUT: Duration = Duration::from_millis(300);
const REPLY_TIMEOUT: Duration = Duration::from_millis(800);
/// A request line is a path plus a few numbers; anything longer is not ours.
pub(crate) const MAX_LINE: u64 = 64 * 1024;

/// Where a popped-out window's top-left corner goes relative to the cursor, so
/// the cursor lands on the new window's tab strip (just past the pinned
/// Dashboard tab, below the title bar).
const POP_OFFSET: (f64, f64) = (90.0, 44.0);

// ---------------------------------------------------------------- protocol --

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Request {
    Probe { x: f64, y: f64 },
    Hint { client_x: Option<f64> },
    Adopt { path: String, client_x: f64 },
    WinState,
    Hide,
    Show,
    Hotkey { op: crate::summon_hotkey::HotkeyOp },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Reply {
    Hit { client_x: f64, client_y: f64, focused_at: u64 },
    Miss,
    Ok,
    WinState { focused: bool, focused_at: u64 },
    Hotkey { status: crate::summon_hotkey::HotkeyStatus },
}

/// What one line read off the listener asks for.
#[derive(Debug, PartialEq)]
pub(crate) enum Incoming {
    /// #39's raise-the-window ping (also an empty line: the original listener
    /// raised the window on ANY connection, and an older GitCat may still rely
    /// on that).
    Focus,
    Request(Request),
    Unknown,
}

pub(crate) fn parse_incoming(line: &str) -> Incoming {
    let line = line.trim();
    if line.is_empty() || line == "focus" {
        return Incoming::Focus;
    }
    if line.starts_with('{') {
        if let Ok(r) = serde_json::from_str::<Request>(line) {
            return Incoming::Request(r);
        }
    }
    Incoming::Unknown
}

pub(crate) fn encode_line<T: Serialize>(v: &T) -> String {
    let mut s = serde_json::to_string(v).unwrap_or_default();
    s.push('\n');
    s
}

fn parse_reply(line: &str) -> Option<Reply> {
    serde_json::from_str(line.trim()).ok()
}

// ---------------------------------------------------------------- geometry --

/// The tab bar's drop zone in this window's client (CSS px) space, pushed by
/// the frontend whenever the bar is laid out. `None` = this window takes no
/// tabs (a diff-only window, or the bar is not mounted yet).
#[derive(Serialize, Deserialize, Type, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TabBarRect {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl TabBarRect {
    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

/// Which coordinate space is global on this platform (see the module doc).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum DesktopSpace {
    Logical,
    Physical,
}

pub(crate) const DESKTOP_SPACE: DesktopSpace = if cfg!(windows) { DesktopSpace::Physical } else { DesktopSpace::Logical };

/// Tao's `cursor_position` is physical, scaled by `cursor_scale` (the primary
/// monitor's factor on macOS, the GDK scale on Linux). Back to desktop space.
pub(crate) fn cursor_to_desktop(phys: (f64, f64), cursor_scale: f64, space: DesktopSpace) -> (f64, f64) {
    match space {
        DesktopSpace::Physical => phys,
        DesktopSpace::Logical => (phys.0 / cursor_scale, phys.1 / cursor_scale),
    }
}

/// A desktop point in a window's client (CSS px) space, given that window's
/// `inner_position` (physical, scaled by `scale`) and scale factor. Assumes no
/// webview zoom, which GitCat never sets.
pub(crate) fn desktop_to_client(d: (f64, f64), inner_phys: (i32, i32), scale: f64, space: DesktopSpace) -> (f64, f64) {
    let (ix, iy) = (inner_phys.0 as f64, inner_phys.1 as f64);
    match space {
        DesktopSpace::Logical => (d.0 - ix / scale, d.1 - iy / scale),
        DesktopSpace::Physical => ((d.0 - ix) / scale, (d.1 - iy) / scale),
    }
}

/// A logical-space rectangle (monitor bounds, for placement).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct LRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Top-left corner for a window popped out at logical `cursor`: offset so the
/// cursor sits on its tab strip, then kept on the cursor's monitor so the title
/// bar is never pushed above the screen's top edge.
pub(crate) fn pop_out_origin(cursor: (f64, f64), monitor: Option<LRect>) -> (i32, i32) {
    let (mut x, mut y) = (cursor.0 - POP_OFFSET.0, cursor.1 - POP_OFFSET.1);
    if let Some(m) = monitor {
        x = x.clamp(m.x, (m.x + m.w - 200.0).max(m.x));
        y = y.clamp(m.y, (m.y + m.h - 120.0).max(m.y));
    }
    (x.round() as i32, y.round() as i32)
}

// ------------------------------------------------------- per-window state --

static TAB_BAR: Mutex<Option<TabBarRect>> = Mutex::new(None);
/// Unix millis of this window's last focus gain — the z-order stand-in.
static FOCUSED_AT: AtomicU64 = AtomicU64::new(0);
/// Whether this window has focus right now (the summon hotkey's "is GitCat
/// frontmost?"). Only window events set it — a fresh window is not assumed
/// focused, unlike FOCUSED_AT's creation stamp.
static FOCUSED_NOW: AtomicBool = AtomicBool::new(false);
/// Source side: the window currently showing our insertion hint.
static HINTED: Mutex<Option<u16>> = Mutex::new(None);

fn now_millis() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Called from the window's `Focused(true)` event (and once at creation).
pub fn note_focused() {
    FOCUSED_AT.store(now_millis(), Ordering::Relaxed);
}

/// Called from the window's `Focused(..)` events.
pub fn set_focused(focused: bool) {
    FOCUSED_NOW.store(focused, Ordering::Relaxed);
    if focused {
        note_focused();
    }
}

/// (focused now, last focus gain) — what a `winstate` request answers.
pub(crate) fn focus_state() -> (bool, u64) {
    (FOCUSED_NOW.load(Ordering::Relaxed), FOCUSED_AT.load(Ordering::Relaxed))
}

/// JS: `commands.setTabBarRect(rect)` — the frontend reports where its tab bar
/// is (client CSS px), or `null` when it can't take tabs. Plain sync `fn`: it
/// only swaps a value under an uncontended in-process lock.
#[tauri::command]
#[specta::specta]
pub fn set_tab_bar_rect(rect: Option<TabBarRect>) {
    if let Ok(mut g) = TAB_BAR.lock() {
        *g = rect;
    }
}

// ------------------------------------------------------- live-window list --

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
struct LiveEntry {
    port: u16,
    pid: u32,
}

pub(crate) fn live_registry_path(app: &AppHandle<Wry>) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join(LIVE_FILE))
}

fn read_live(reg: &Path) -> Vec<LiveEntry> {
    std::fs::read_to_string(reg).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn write_live(reg: &Path, entries: &[LiveEntry]) -> Result<(), String> {
    let json = serde_json::to_string(entries).map_err(|e| e.to_string())?;
    // Per-process temp name: a SHARED temp name is its own cross-process race
    // (see registry_lock.rs's history), even under the lock.
    let tmp = reg.with_extension(format!("json.tmp.{}", std::process::id()));
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    let renamed = std::fs::rename(&tmp, reg).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&tmp);
    renamed
}

/// Read-modify-write under the cross-process sidecar lock: every window adds
/// and removes itself, so an unlocked write here is a lost window.
fn edit_live(reg: &Path, f: impl FnOnce(&mut Vec<LiveEntry>)) {
    let _ = crate::registry_lock::with_registry_lock(reg, "err_misc.window_list_lock", || {
        let mut entries = read_live(reg);
        f(&mut entries);
        write_live(reg, &entries)
    });
}

pub(crate) fn add_live_at(reg: &Path, port: u16, pid: u32) {
    edit_live(reg, |e| {
        e.retain(|x| x.port != port);
        e.push(LiveEntry { port, pid });
    });
}

pub(crate) fn remove_live_at(reg: &Path, ports: &[u16]) {
    if ports.is_empty() {
        return;
    }
    edit_live(reg, |e| e.retain(|x| !ports.contains(&x.port)));
}

pub(crate) fn live_ports_at(reg: &Path, except: Option<u16>) -> Vec<u16> {
    read_live(reg).into_iter().map(|e| e.port).filter(|p| Some(*p) != except).collect()
}

/// Register this window as a possible drop target. Called from the focus
/// listener's own thread (the lock may block; never on the main thread).
pub(crate) fn register_live(app: &AppHandle<Wry>, port: u16) {
    if let Some(reg) = live_registry_path(app) {
        add_live_at(&reg, port, std::process::id());
    }
}

/// Best-effort removal on quit. A crash leaves the entry behind; the next probe
/// that cannot connect to it prunes it.
pub fn unregister_live(app: &AppHandle<Wry>) {
    if let (Some(reg), Some(port)) = (live_registry_path(app), crate::instance_focus::focus_port()) {
        remove_live_at(&reg, &[port]);
    }
}

// --------------------------------------------------------- client (source) --

#[derive(Debug)]
pub(crate) enum SendError {
    /// Nothing listening: the window is gone, prune it.
    Unreachable,
    /// Connected but no sensible answer (an older GitCat, or a stranger that
    /// reused the port). Not pruned: a slow window is not a dead one.
    NoReply,
}

pub(crate) fn send_request(port: u16, req: &Request) -> Result<Reply, SendError> {
    let addr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port));
    let mut s = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).map_err(|_| SendError::Unreachable)?;
    let _ = s.set_read_timeout(Some(REPLY_TIMEOUT));
    let _ = s.set_write_timeout(Some(REPLY_TIMEOUT));
    s.write_all(encode_line(req).as_bytes()).map_err(|_| SendError::NoReply)?;
    let mut line = String::new();
    BufReader::new(s.take(MAX_LINE)).read_line(&mut line).map_err(|_| SendError::NoReply)?;
    parse_reply(&line).ok_or(SendError::NoReply)
}

/// Send `req` to every port in parallel; one result per port, in input order.
pub(crate) fn ask_all(ports: &[u16], req: &Request) -> Vec<(u16, Result<Reply, SendError>)> {
    let handles: Vec<_> = ports
        .iter()
        .map(|&port| {
            let req = req.clone();
            std::thread::spawn(move || (port, send_request(port, &req)))
        })
        .collect();
    handles.into_iter().filter_map(|h| h.join().ok()).collect()
}

/// A window that said the point is over its tab bar.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Hit {
    pub port: u16,
    pub client_x: f64,
    pub focused_at: u64,
}

/// Probe every port in parallel. Returns the most recently focused hit, plus
/// the ports nobody is listening on any more.
pub(crate) fn probe_ports(ports: &[u16], d: (f64, f64)) -> (Option<Hit>, Vec<u16>) {
    let handles: Vec<_> = ports
        .iter()
        .map(|&port| std::thread::spawn(move || (port, send_request(port, &Request::Probe { x: d.0, y: d.1 }))))
        .collect();
    let mut best: Option<Hit> = None;
    let mut dead = Vec::new();
    for h in handles {
        let Ok((port, res)) = h.join() else { continue };
        match res {
            Ok(Reply::Hit { client_x, focused_at, .. }) => {
                if best.as_ref().is_none_or(|b| focused_at > b.focused_at) {
                    best = Some(Hit { port, client_x, focused_at });
                }
            }
            Ok(_) | Err(SendError::NoReply) => {}
            Err(SendError::Unreachable) => dead.push(port),
        }
    }
    (best, dead)
}

/// Move the hover hint to `next` (or clear it), telling the previously hinted
/// window to drop its marker when the hint leaves it.
fn update_hint(next: Option<(u16, f64)>) {
    let Ok(mut cur) = HINTED.lock() else { return };
    if let Some(prev) = *cur {
        if next.map(|n| n.0) != Some(prev) {
            let _ = send_request(prev, &Request::Hint { client_x: None });
        }
    }
    if let Some((port, x)) = next {
        let _ = send_request(port, &Request::Hint { client_x: Some(x) });
    }
    *cur = next.map(|n| n.0);
}

/// Where the cursor is, in desktop space, plus the logical point/monitor a
/// pop-out window should be placed against. Must run on the main thread (GTK
/// is not thread-safe); `None` on Wayland or on any failure.
struct CursorSample {
    desktop: (f64, f64),
    origin: (i32, i32),
}

fn sample_cursor_on_main(app: &AppHandle<Wry>) -> Option<CursorSample> {
    #[cfg(target_os = "linux")]
    if is_wayland() {
        return None;
    }
    let phys = app.cursor_position().ok()?;
    let phys = (phys.x, phys.y);
    let monitors = app.available_monitors().unwrap_or_default();
    let logical_rect = |m: &tauri::Monitor| {
        let s = m.scale_factor();
        LRect {
            x: m.position().x as f64 / s,
            y: m.position().y as f64 / s,
            w: m.size().width as f64 / s,
            h: m.size().height as f64 / s,
        }
    };
    let (desktop, logical, monitor) = match DESKTOP_SPACE {
        DesktopSpace::Physical => {
            // Windows: the monitor under the cursor decides the logical scale.
            let m = monitors.iter().find(|m| {
                let (p, s) = (m.position(), m.size());
                phys.0 >= p.x as f64
                    && phys.1 >= p.y as f64
                    && phys.0 < p.x as f64 + s.width as f64
                    && phys.1 < p.y as f64 + s.height as f64
            });
            let scale = m.map(|m| m.scale_factor()).unwrap_or(1.0);
            (phys, (phys.0 / scale, phys.1 / scale), m.map(logical_rect))
        }
        DesktopSpace::Logical => {
            let scale = if cfg!(target_os = "macos") {
                app.primary_monitor().ok().flatten().map(|m| m.scale_factor()).unwrap_or(1.0)
            } else {
                app.get_webview_window("main").and_then(|w| w.scale_factor().ok()).unwrap_or(1.0)
            };
            let d = cursor_to_desktop(phys, scale, DesktopSpace::Logical);
            let m = monitors.iter().map(logical_rect).find(|r| d.0 >= r.x && d.1 >= r.y && d.0 < r.x + r.w && d.1 < r.y + r.h);
            (d, d, m)
        }
    };
    Some(CursorSample { desktop, origin: pop_out_origin(logical, monitor) })
}

#[cfg(target_os = "linux")]
fn is_wayland() -> bool {
    let backend = std::env::var("GDK_BACKEND").unwrap_or_default();
    std::env::var_os("WAYLAND_DISPLAY").is_some() && !backend.contains("x11")
}

fn sample_cursor(app: &AppHandle<Wry>) -> Option<CursorSample> {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(sample_cursor_on_main(&handle));
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(2)).ok().flatten()
}

/// Window placement for a popped-out tab (logical desktop px, top-left).
#[derive(Serialize, Deserialize, Type, Debug, Clone, Copy, PartialEq)]
pub struct WindowOrigin {
    pub x: i32,
    pub y: i32,
}

#[derive(Serialize, Deserialize, Type, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TabDropTarget {
    pub port: u16,
    pub client_x: f64,
}

#[derive(Serialize, Deserialize, Type, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TabDropProbe {
    /// Another window whose tab bar is under the cursor.
    pub target: Option<TabDropTarget>,
    /// Where a popped-out window should go; `None` = let the OS decide.
    pub origin: Option<WindowOrigin>,
}

/// JS: `commands.tabDragProbe(hint)` — while a tab is dragged OUTSIDE its own
/// window: which other window's tab bar is under the cursor? With `hint`, that
/// window also shows an insertion marker (and the previous one drops its own).
#[tauri::command]
#[specta::specta]
pub async fn tab_drag_probe(app: AppHandle<Wry>, hint: bool) -> TabDropProbe {
    crate::blocking::run_blocking(move || {
        let Some(cursor) = sample_cursor(&app) else {
            if hint {
                update_hint(None);
            }
            return TabDropProbe { target: None, origin: None };
        };
        let origin = Some(WindowOrigin { x: cursor.origin.0, y: cursor.origin.1 });
        let Some(reg) = live_registry_path(&app) else { return TabDropProbe { target: None, origin } };
        let ports = live_ports_at(&reg, crate::instance_focus::focus_port());
        let (best, dead) = probe_ports(&ports, cursor.desktop);
        remove_live_at(&reg, &dead);
        if hint {
            update_hint(best.as_ref().map(|h| (h.port, h.client_x)));
        }
        TabDropProbe { target: best.map(|h| TabDropTarget { port: h.port, client_x: h.client_x }), origin }
    })
    .await
}

/// JS: `commands.tabDragEnd()` — the drag is over; clear any hover marker this
/// window put on another one.
#[tauri::command]
#[specta::specta]
pub async fn tab_drag_end() {
    crate::blocking::run_blocking(|| update_hint(None)).await
}

/// JS: `commands.tabAdoptInto(port, path, clientX)` — hand the repo to the
/// window on `port`. `true` once that window has accepted it; only then may
/// the caller drop its own tab.
#[tauri::command]
#[specta::specta]
pub async fn tab_adopt_into(port: u16, path: String, client_x: f64) -> bool {
    crate::blocking::run_blocking(move || {
        if let Ok(mut h) = HINTED.lock() {
            // The adopting window clears its own marker.
            if *h == Some(port) {
                *h = None;
            }
        }
        matches!(send_request(port, &Request::Adopt { path, client_x }), Ok(Reply::Ok))
    })
    .await
}

/// JS: `commands.popOutRepo(path, origin)` — open `path` in a NEW window (its
/// own process), placed at `origin` when given. The caller removes the tab.
#[tauri::command]
#[specta::specta]
pub fn pop_out_repo(path: String, origin: Option<WindowOrigin>) {
    crate::windows::spawn_new_window_at(Some(&path), None, origin.map(|o| (o.x, o.y)));
}

// --------------------------------------------------------- server (target) --

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AdoptPayload {
    path: String,
    client_x: f64,
}

/// Answer one request on the focus listener's thread.
pub(crate) fn handle_request(app: &AppHandle<Wry>, req: Request) -> Reply {
    match req {
        Request::Probe { x, y } => probe_self(app, (x, y)),
        Request::Hint { client_x } => {
            crate::event_util::emit_on_main(app, "tab-drop-hint", client_x);
            Reply::Ok
        }
        Request::Adopt { path, client_x } => {
            crate::event_util::emit_on_main(app, "tab-drop-hint", None::<f64>);
            crate::event_util::emit_on_main(app, "tab-adopt", AdoptPayload { path, client_x });
            crate::instance_focus::raise_main_window(app);
            Reply::Ok
        }
        Request::WinState => {
            let (focused, focused_at) = focus_state();
            Reply::WinState { focused, focused_at }
        }
        Request::Hide => {
            crate::summon_hotkey::hide_self(app);
            Reply::Ok
        }
        Request::Show => {
            crate::summon_hotkey::show_self(app);
            Reply::Ok
        }
        Request::Hotkey { op } => match crate::summon_hotkey::owner_op(app, op) {
            Some(status) => Reply::Hotkey { status },
            None => Reply::Miss,
        },
    }
}

fn probe_self(app: &AppHandle<Wry>, d: (f64, f64)) -> Reply {
    let Some(rect) = TAB_BAR.lock().ok().and_then(|g| *g) else { return Reply::Miss };
    let Some(w) = app.get_webview_window("main") else { return Reply::Miss };
    // A hidden (macOS ⌘W) or minimized window is not on screen to drop onto.
    if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
        return Reply::Miss;
    }
    let (Ok(inner), Ok(scale)) = (w.inner_position(), w.scale_factor()) else { return Reply::Miss };
    let (cx, cy) = desktop_to_client(d, (inner.x, inner.y), scale, DESKTOP_SPACE);
    if rect.contains(cx, cy) {
        Reply::Hit { client_x: cx, client_y: cy, focused_at: FOCUSED_AT.load(Ordering::Relaxed) }
    } else {
        Reply::Miss
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn legacy_focus_line_and_empty_connection_still_focus() {
        assert_eq!(parse_incoming("focus\n"), Incoming::Focus);
        assert_eq!(parse_incoming(""), Incoming::Focus);
        assert_eq!(parse_incoming("bogus\n"), Incoming::Unknown);
        assert_eq!(parse_incoming("{not json"), Incoming::Unknown);
    }

    #[test]
    fn requests_round_trip_through_the_wire_format() {
        for req in [
            Request::Probe { x: 10.5, y: -3.0 },
            Request::Hint { client_x: Some(42.0) },
            Request::Hint { client_x: None },
            Request::Adopt { path: "/tmp/a repo/with\"quote".into(), client_x: 7.0 },
            Request::WinState,
            Request::Hide,
            Request::Show,
            Request::Hotkey { op: crate::summon_hotkey::HotkeyOp::Pause },
        ] {
            let line = encode_line(&req);
            assert!(line.ends_with('\n') && !line[..line.len() - 1].contains('\n'), "one line: {line:?}");
            assert_eq!(parse_incoming(&line), Incoming::Request(req));
        }
        // A path with a newline in it still travels as ONE line (JSON escapes it).
        let req = Request::Adopt { path: "/tmp/a\nb".into(), client_x: 0.0 };
        assert_eq!(parse_incoming(&encode_line(&req)), Incoming::Request(req));
    }

    #[test]
    fn the_summon_hotkey_wire_format_is_pinned() {
        // Other GitCat processes may be a different build mid-update: these
        // spellings ARE the protocol, so a rename here must be deliberate.
        use crate::summon_hotkey::{HotkeyOp, HotkeyState, HotkeyStatus};
        assert_eq!(encode_line(&Request::WinState), "{\"kind\":\"winstate\"}\n");
        assert_eq!(encode_line(&Request::Hide), "{\"kind\":\"hide\"}\n");
        assert_eq!(encode_line(&Request::Show), "{\"kind\":\"show\"}\n");
        assert_eq!(encode_line(&Request::Hotkey { op: HotkeyOp::Reload }), "{\"kind\":\"hotkey\",\"op\":\"reload\"}\n");
        assert_eq!(
            encode_line(&Reply::WinState { focused: false, focused_at: 7 }),
            "{\"kind\":\"winstate\",\"focused\":false,\"focused_at\":7}\n"
        );
        let status = HotkeyStatus { state: HotkeyState::Conflict, chord: "Ctrl+Alt+KeyG".into(), detail: None };
        assert_eq!(
            encode_line(&Reply::Hotkey { status }),
            "{\"kind\":\"hotkey\",\"status\":{\"state\":\"conflict\",\"chord\":\"Ctrl+Alt+KeyG\",\"detail\":null}}\n"
        );
        // An op this build does not know (a newer GitCat's) is not ours.
        assert_eq!(parse_incoming("{\"kind\":\"hotkey\",\"op\":\"teleport\"}"), Incoming::Unknown);
    }

    #[test]
    fn replies_round_trip() {
        let status = crate::summon_hotkey::HotkeyStatus {
            state: crate::summon_hotkey::HotkeyState::Registered,
            chord: "Ctrl+Alt+KeyG".into(),
            detail: None,
        };
        for r in [
            Reply::Hit { client_x: 1.0, client_y: 2.0, focused_at: 3 },
            Reply::Miss,
            Reply::Ok,
            Reply::WinState { focused: true, focused_at: 9 },
            Reply::Hotkey { status },
        ] {
            assert_eq!(parse_reply(&encode_line(&r)), Some(r));
        }
        assert_eq!(parse_reply("garbage"), None);
    }

    #[test]
    fn logical_space_ignores_mixed_monitor_scales() {
        // macOS: a window on a 1x monitor at logical (1600, 100), while the
        // primary monitor is 2x. Tao reports the window's inner position scaled
        // by ITS monitor (1x) and the cursor scaled by the PRIMARY (2x).
        let cursor_phys = (2 * 1700, 2 * 115).into_f64();
        let d = cursor_to_desktop(cursor_phys, 2.0, DesktopSpace::Logical);
        assert_eq!(d, (1700.0, 115.0));
        let c = desktop_to_client(d, (1600, 100), 1.0, DesktopSpace::Logical);
        assert_eq!(c, (100.0, 15.0));
        // Same window on a 2x monitor: inner position is doubled, client is not.
        let c = desktop_to_client(d, (3200, 200), 2.0, DesktopSpace::Logical);
        assert_eq!(c, (100.0, 15.0));
    }

    #[test]
    fn physical_space_divides_after_subtracting() {
        // Windows: everything physical; a 150% window at (1000, 500).
        let d = cursor_to_desktop((1150.0, 530.0), 9.9, DesktopSpace::Physical);
        assert_eq!(d, (1150.0, 530.0), "the cursor scale is irrelevant in physical space");
        assert_eq!(desktop_to_client(d, (1000, 500), 1.5, DesktopSpace::Physical), (100.0, 20.0));
    }

    #[test]
    fn bar_rect_is_half_open() {
        let r = TabBarRect { left: 0.0, top: 0.0, right: 100.0, bottom: 34.0 };
        assert!(r.contains(0.0, 0.0) && r.contains(99.9, 33.9));
        assert!(!r.contains(100.0, 10.0) && !r.contains(10.0, 34.0) && !r.contains(-0.1, 1.0));
    }

    #[test]
    fn pop_out_origin_offsets_and_stays_on_the_monitor() {
        assert_eq!(pop_out_origin((500.0, 400.0), None), (410, 356));
        let m = LRect { x: 0.0, y: 25.0, w: 1440.0, h: 875.0 };
        // Near the top-left corner: clamped so the title bar stays on screen.
        assert_eq!(pop_out_origin((20.0, 30.0), Some(m)), (0, 25));
        // Near the bottom-right: kept reachable.
        assert_eq!(pop_out_origin((1439.0, 899.0), Some(m)), (1240, 780));
        // A second monitor to the left of the primary (negative x is valid).
        let left = LRect { x: -1920.0, y: 0.0, w: 1920.0, h: 1080.0 };
        assert_eq!(pop_out_origin((-1000.0, 500.0), Some(left)), (-1090, 456));
    }

    fn tmp_reg(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("gitcat-live-{tag}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(LIVE_FILE)
    }

    #[test]
    fn live_registry_lists_every_window_except_the_asker() {
        let reg = tmp_reg("list");
        assert!(live_ports_at(&reg, None).is_empty(), "missing file = no windows");
        add_live_at(&reg, 100, 1);
        add_live_at(&reg, 200, 2);
        add_live_at(&reg, 100, 3); // re-registering a port replaces, never duplicates
        let mut all = live_ports_at(&reg, None);
        all.sort();
        assert_eq!(all, vec![100, 200]);
        assert_eq!(live_ports_at(&reg, Some(100)), vec![200]);
        remove_live_at(&reg, &[200]);
        assert_eq!(live_ports_at(&reg, None), vec![100]);
        let _ = std::fs::remove_dir_all(reg.parent().unwrap());
    }

    /// A stand-in window that answers each connection with `reply`.
    fn fake_window(reply: Reply, conns: usize) -> (u16, std::thread::JoinHandle<Vec<String>>) {
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            let mut got = Vec::new();
            for _ in 0..conns {
                let Ok((s, _)) = l.accept() else { break };
                let mut r = BufReader::new(s.try_clone().unwrap());
                let mut line = String::new();
                r.read_line(&mut line).unwrap();
                got.push(line);
                let mut s = s;
                s.write_all(encode_line(&reply).as_bytes()).unwrap();
            }
            got
        });
        (port, h)
    }

    #[test]
    fn probe_picks_the_most_recently_focused_hit_and_reports_dead_ports() {
        let (older, h1) = fake_window(Reply::Hit { client_x: 10.0, client_y: 5.0, focused_at: 100 }, 1);
        let (newer, h2) = fake_window(Reply::Hit { client_x: 20.0, client_y: 5.0, focused_at: 200 }, 1);
        let (miss, h3) = fake_window(Reply::Miss, 1);
        // A port nobody listens on: bind then drop to get a free number.
        let dead = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        let (best, gone) = probe_ports(&[older, newer, miss, dead], (1.0, 2.0));
        assert_eq!(best, Some(Hit { port: newer, client_x: 20.0, focused_at: 200 }));
        assert_eq!(gone, vec![dead]);
        for h in [h1, h2, h3] {
            let lines = h.join().unwrap();
            assert_eq!(parse_incoming(&lines[0]), Incoming::Request(Request::Probe { x: 1.0, y: 2.0 }));
        }
    }

    #[test]
    fn a_silent_listener_is_no_reply_not_dead() {
        // An older GitCat reads its 16 bytes and hangs up without answering.
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            if let Ok((mut s, _)) = l.accept() {
                let mut b = [0u8; 16];
                let _ = s.read(&mut b);
            }
        });
        let (best, gone) = probe_ports(&[port], (0.0, 0.0));
        h.join().unwrap();
        assert_eq!(best, None);
        assert!(gone.is_empty(), "a window that answered nothing must not be pruned");
    }

    #[test]
    fn adopt_reports_acceptance() {
        let (port, h) = fake_window(Reply::Ok, 1);
        let res = send_request(port, &Request::Adopt { path: "/r".into(), client_x: 3.0 });
        assert!(matches!(res, Ok(Reply::Ok)));
        let lines = h.join().unwrap();
        assert_eq!(parse_incoming(&lines[0]), Incoming::Request(Request::Adopt { path: "/r".into(), client_x: 3.0 }));
    }

    trait IntoF64 {
        fn into_f64(self) -> (f64, f64);
    }
    impl IntoF64 for (i32, i32) {
        fn into_f64(self) -> (f64, f64) {
            (self.0 as f64, self.1 as f64)
        }
    }
}
