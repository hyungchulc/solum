// Native overlay policy adapted from Reprise MemoryOverlayController.swift
// (MIT, Copyright (c) 2026 hyungchulc, ac7fc332). See docs/native-timeline.md.
use std::{
    cell::Cell,
    ffi::{c_char, c_void},
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tauri::{
    Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const LABEL: &str = "native-timeline";
struct Presentation {
    next: AtomicU64,
    current: AtomicU64,
    pending: AtomicU64,
    closing: AtomicU64,
    notified: AtomicU64,
    mode: AtomicU64,
    switch_to: AtomicU64,
}
impl Presentation {
    const fn new() -> Self {
        Self {
            next: AtomicU64::new(0),
            current: AtomicU64::new(0),
            pending: AtomicU64::new(0),
            closing: AtomicU64::new(0),
            notified: AtomicU64::new(0),
            mode: AtomicU64::new(0),
            switch_to: AtomicU64::new(0),
        }
    }
    fn begin(&self) -> u64 {
        self.begin_mode(Mode::Timeline)
    }
    fn begin_mode(&self, mode: Mode) -> u64 {
        self.mode.store(mode as u64, Ordering::Release);
        self.switch_to.store(0, Ordering::Release);
        let generation = self.next.fetch_add(1, Ordering::AcqRel) + 1;
        self.current.store(generation, Ordering::Release);
        self.pending.store(generation, Ordering::Release);
        self.closing.store(0, Ordering::Release);
        self.notified.store(0, Ordering::Release);
        generation
    }
    fn owns(&self, g: u64) -> bool {
        g != 0 && self.current.load(Ordering::Acquire) == g
    }
    fn preparing(&self, g: u64) -> bool {
        self.owns(g) && self.pending.load(Ordering::Acquire) == g
    }
    fn show(&self, g: u64) -> bool {
        self.owns(g)
            && self
                .pending
                .compare_exchange(g, 0, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
    }
    fn start_close(&self, g: u64) -> Option<u64> {
        if !self.owns(g) || self.preparing(g) {
            return None;
        }
        let ticket = self.next.fetch_add(1, Ordering::AcqRel) + 1;
        self.closing
            .compare_exchange(0, ticket, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| ticket)
    }
    fn closing(&self, g: u64, ticket: u64) -> bool {
        self.owns(g) && ticket != 0 && self.closing.load(Ordering::Acquire) == ticket
    }
    fn close_ticket(&self, g: u64) -> Option<u64> {
        let ticket = self.closing.load(Ordering::Acquire);
        self.closing(g, ticket).then_some(ticket)
    }
    fn resume(&self, g: u64) -> bool {
        let Some(ticket) = self.close_ticket(g) else {
            return false;
        };
        self.closing
            .compare_exchange(ticket, 0, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }
    fn notify_once(&self, g: u64, ticket: u64) -> bool {
        self.closing(g, ticket) && self.notified.swap(ticket, Ordering::AcqRel) != ticket
    }
    fn mode(&self) -> Mode {
        if self.mode.load(Ordering::Acquire) == Mode::QuickAsk as u64 {
            Mode::QuickAsk
        } else {
            Mode::Timeline
        }
    }
    fn switch(&self, mode: Mode) {
        self.switch_to.store(mode as u64, Ordering::Release);
    }
    fn take_switch(&self) -> Option<Mode> {
        match self.switch_to.swap(0, Ordering::AcqRel) {
            1 => Some(Mode::Timeline),
            2 => Some(Mode::QuickAsk),
            _ => None,
        }
    }
    fn invalidate(&self) {
        self.next.fetch_add(1, Ordering::AcqRel);
        self.switch_to.store(0, Ordering::Release);
        self.current.store(0, Ordering::Release);
        self.pending.store(0, Ordering::Release);
        self.closing.store(0, Ordering::Release);
        self.notified.store(0, Ordering::Release);
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u64)]
enum Mode {
    Timeline = 1,
    QuickAsk = 2,
}
static PRESENTATION: Presentation = Presentation::new();
fn generation(window: &WebviewWindow) -> Option<u64> {
    window
        .url()
        .ok()?
        .query_pairs()
        .find(|(key, _)| key == "generation")?
        .1
        .parse()
        .ok()
}
pub fn owns(window: &WebviewWindow) -> bool {
    window.label() == LABEL && generation(window).is_some_and(|g| PRESENTATION.owns(g))
}
/// On the screen for the person now, and not opening or closing.
pub fn presented(window: &WebviewWindow) -> bool {
    owns(window) && !preparing(window) && !closing(window) && window.is_visible().unwrap_or(false)
}
/// Main thread, right before a native question about something in this window.
/// The question takes the focus, and losing it would close the window behind
/// it. Whatever takes the focus after the question closes it as usual.
pub fn keep_open_for_review(window: &WebviewWindow) {
    if window.label() == LABEL {
        FOCUSED.with(|v| v.set(false));
    }
}
pub fn quick_ask_generation(window: &WebviewWindow) -> Option<u64> {
    let g = generation(window)?;
    (owns(window)
        && PRESENTATION.mode() == Mode::QuickAsk
        && !PRESENTATION.preparing(g)
        && !closing(window)
        && window.is_visible().unwrap_or(false))
    .then_some(g)
}
pub fn preparing(window: &WebviewWindow) -> bool {
    window.label() == LABEL && generation(window).is_some_and(|g| PRESENTATION.preparing(g))
}
pub fn closing(window: &WebviewWindow) -> bool {
    window.label() == LABEL
        && generation(window)
            .and_then(|g| PRESENTATION.close_ticket(g))
            .is_some()
}
#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum OverlayTheme {
    Light,
    Dark,
}
fn background(theme: OverlayTheme) -> tauri::window::Color {
    match theme {
        OverlayTheme::Light => tauri::window::Color(250, 249, 246, 255),
        OverlayTheme::Dark => tauri::window::Color(24, 24, 26, 255),
    }
}

thread_local! { static FOCUSED: Cell<bool> = const { Cell::new(false) }; }
type Obj = *mut c_void;
#[link(name = "objc")]
extern "C" {
    fn sel_registerName(name: *const c_char) -> Obj;
    fn objc_getClass(name: *const c_char) -> Obj;
    fn objc_msgSend();
    fn objc_retain(obj: Obj) -> Obj;
    fn objc_release(obj: Obj);
}
thread_local! { static PREVIOUS: Cell<Obj> = const { Cell::new(std::ptr::null_mut()) }; }

unsafe fn get(obj: Obj, name: &[u8]) -> Obj {
    if obj.is_null() {
        return std::ptr::null_mut();
    }
    let call: unsafe extern "C" fn(Obj, Obj) -> Obj =
        std::mem::transmute(objc_msgSend as *const ());
    call(obj, sel_registerName(name.as_ptr().cast()))
}
unsafe fn frontmost() -> Obj {
    let workspace = get(
        objc_getClass(b"NSWorkspace\0".as_ptr().cast()),
        b"sharedWorkspace\0",
    );
    get(workspace, b"frontmostApplication\0")
}
unsafe fn pid(app: Obj) -> i32 {
    if app.is_null() {
        return -1;
    }
    let call: unsafe extern "C" fn(Obj, Obj) -> i32 =
        std::mem::transmute(objc_msgSend as *const ());
    call(
        app,
        sel_registerName(b"processIdentifier\0".as_ptr().cast()),
    )
}
fn remember_previous() {
    PREVIOUS.with(|slot| unsafe {
        let old = slot.replace(std::ptr::null_mut());
        if !old.is_null() {
            objc_release(old);
        }
        let app = frontmost();
        if !app.is_null() && pid(app) != std::process::id() as i32 {
            slot.set(objc_retain(app));
        }
    });
}
fn forget_previous(restore: bool) {
    PREVIOUS.with(|slot| unsafe {
        let app = slot.replace(std::ptr::null_mut());
        if app.is_null() {
            return;
        }
        // Never steal focus back from a different application the person has already chosen.
        if restore && pid(frontmost()) == std::process::id() as i32 {
            let call: unsafe extern "C" fn(Obj, Obj, usize) -> bool =
                std::mem::transmute(objc_msgSend as *const ());
            let _ = call(
                app,
                sel_registerName(b"activateWithOptions:\0".as_ptr().cast()),
                0,
            );
        }
        objc_release(app);
    });
}

pub(crate) fn overlay_spaces(window: &WebviewWindow) -> Result<(), String> {
    let ns = window.ns_window().map_err(|_| "Timeline unavailable")?;
    if ns.is_null() {
        return Err("Timeline unavailable".into());
    }
    // SDK AppKit/NSWindow.h: canJoinAllSpaces (1<<0), ignoresCycle (1<<6),
    // fullScreenAuxiliary (1<<8), as in Reprise. Avoid creating a separate fullscreen Space.
    unsafe {
        let call: unsafe extern "C" fn(Obj, Obj, usize) =
            std::mem::transmute(objc_msgSend as *const ());
        call(
            ns,
            sel_registerName(b"setCollectionBehavior:\0".as_ptr().cast()),
            1 | (1 << 6) | (1 << 8),
        );
    }
    Ok(())
}
/// Shows a window above the others and leaves the keys with the application that has them. Tauri's `show` is
/// makeKeyAndOrderFront, which would give this window the keys the next time Solum comes forward.
pub(crate) fn front_without_focus(window: &WebviewWindow) -> Result<(), String> {
    let ns = window.ns_window().map_err(|_| "Window unavailable")?;
    if ns.is_null() {
        return Err("Window unavailable".into());
    }
    // On the main thread, like every caller of overlay_spaces.
    unsafe {
        let call: unsafe extern "C" fn(Obj, Obj) = std::mem::transmute(objc_msgSend as *const ());
        call(
            ns,
            sel_registerName(b"orderFrontRegardless\0".as_ptr().cast()),
        );
    }
    Ok(())
}

fn safe_insets(
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    work_pos: PhysicalPosition<i32>,
    work_size: PhysicalSize<u32>,
    scale: f64,
) -> [u32; 4] {
    let px = |v: i64| ((v.max(0) as f64 / scale.max(1.0)).ceil() as u32).min(300);
    let x = i64::from(position.x);
    let y = i64::from(position.y);
    let wx = i64::from(work_pos.x);
    let wy = i64::from(work_pos.y);
    [
        px(wy - y),
        px(x + i64::from(size.width) - wx - i64::from(work_size.width)),
        px(y + i64::from(size.height) - wy - i64::from(work_size.height)),
        px(wx - x),
    ]
}
/// The canonical conversation lives in the daemon, not in a window mailbox.
/// Expanding only changes presentation/focus; it carries no prompt, session,
/// excerpts or submission request. The main webview reads its own current state.
#[tauri::command]
pub async fn expand_timeline_home(
    app: tauri::AppHandle,
    window: WebviewWindow,
    workspace_key: String,
) -> Result<(), String> {
    if !owns(&window)
        || !window.is_visible().unwrap_or(false)
        || !crate::managed_daemon::trusted_window(&window)
        || !crate::managed_daemon::verify_timeline_workspace(&app, &workspace_key).await
    {
        return Err("Timeline unavailable".into());
    }
    let opening = generation(&window).ok_or("Timeline unavailable")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| {
            if !PRESENTATION.owns(opening) || !crate::managed_daemon::timeline_ready(&handle) {
                return Err("Timeline unavailable".into());
            }
            let main = handle
                .get_webview_window("main")
                .ok_or("Timeline unavailable")?;
            if !crate::managed_daemon::trusted_window(&main) {
                return Err("Timeline unavailable".into());
            }
            let _ = main.emit_to("main", "solum:timeline-draft-synced", ());
            hide(&handle, false)?;
            main.unminimize().map_err(|_| "Timeline unavailable")?;
            main.show().map_err(|_| "Timeline unavailable")?;
            main.set_focus().map_err(|_| "Timeline unavailable")?;
            main.emit_to("main", "solum:timeline-home", ())
                .map_err(|_| "Timeline unavailable".into())
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "Timeline unavailable")?;
    rx.recv().map_err(|_| "Timeline unavailable")?
}
pub fn show(app: &tauri::AppHandle) -> Result<(), String> {
    show_mode(app, Mode::Timeline)
}
fn show_mode(app: &tauri::AppHandle, mode: Mode) -> Result<(), String> {
    if !crate::managed_daemon::timeline_ready(app) {
        return Err("Timeline unavailable".into());
    }
    if let Some(existing) = app.get_webview_window(LABEL) {
        if PRESENTATION.mode() != mode {
            if preparing(&existing) {
                return replace_mode(app, mode);
            }
            PRESENTATION.switch(mode);
            return request_close(app, false);
        }
        if preparing(&existing) {
            return Ok(());
        }
        if generation(&existing).is_some_and(|g| PRESENTATION.resume(g)) {
            let _ = PRESENTATION.take_switch();
            remember_previous();
            existing.show().map_err(|_| "Timeline unavailable")?;
        }
        return existing
            .set_focus()
            .map_err(|_| "Timeline unavailable".into());
    }
    let cursor = app.cursor_position().map_err(|_| "Timeline unavailable")?;
    let monitor = app
        .monitor_from_point(cursor.x, cursor.y)
        .map_err(|_| "Timeline unavailable")?
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or("Timeline unavailable")?;
    let insets = if mode == Mode::QuickAsk {
        [0; 4]
    } else {
        safe_insets(
            *monitor.position(),
            *monitor.size(),
            monitor.work_area().position,
            monitor.work_area().size,
            monitor.scale_factor(),
        )
    };
    let opening = PRESENTATION.begin_mode(mode);
    let path = format!(
        "index.html?timeline=window&quickAsk={}&top={}&right={}&bottom={}&left={}&global={}&generation={}",
        u8::from(mode==Mode::QuickAsk),
        insets[0],
        insets[1],
        insets[2],
        insets[3],
        u8::from(crate::native_shortcuts::timeline_registered(app)),
        opening
    );
    let initial = if app
        .get_webview_window("main")
        .and_then(|window| window.theme().ok())
        == Some(tauri::Theme::Dark)
    {
        OverlayTheme::Dark
    } else {
        OverlayTheme::Light
    };
    FOCUSED.with(|v| v.set(false));
    let result = (|| -> Result<(), String> {
        let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(path.into()))
            .title(if mode == Mode::QuickAsk {
                "Solum Quick Ask"
            } else {
                "Solum Timeline"
            })
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .content_protected(true)
            .background_color(background(initial))
            .visible(false)
            .focused(false)
            .build()
            .map_err(|_| "Timeline unavailable")?;
        let ready = (|| {
            overlay_spaces(&window)?;
            let (position, size) = if mode == Mode::QuickAsk {
                compact_geometry(
                    monitor.work_area().position,
                    monitor.work_area().size,
                    monitor.scale_factor(),
                )
            } else {
                (*monitor.position(), *monitor.size())
            };
            window
                .set_position(position)
                .map_err(|_| "Timeline unavailable")?;
            window.set_size(size).map_err(|_| "Timeline unavailable")?;
            Ok::<(), String>(())
        })();
        if ready.is_err() {
            let _ = window.destroy();
        }
        ready
    })();
    if result.is_err() {
        PRESENTATION.invalidate();
        forget_previous(false);
    } else {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(10)).await;
            let target = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if PRESENTATION.preparing(opening) {
                    let _ = hide(&target, false);
                }
            });
        });
    }
    result
}
pub fn hide(app: &tauri::AppHandle, restore: bool) -> Result<(), String> {
    crate::quick_ask_apps::clear();
    PRESENTATION.invalidate();
    FOCUSED.with(|v| v.set(false));
    crate::managed_daemon::cancel_timeline(app);
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
        forget_previous(restore);
        if window.destroy().is_err() {
            forget_previous(restore);
            return Err("Timeline unavailable".into());
        }
    }
    forget_previous(restore);
    Ok(())
}
fn notify_unsynced(app: &tauri::AppHandle, g: u64, ticket: u64) {
    if PRESENTATION.notify_once(g, ticket) {
        if let Some(main) = app
            .get_webview_window("main")
            .filter(crate::managed_daemon::trusted_window)
        {
            let _ = main.emit_to("main", "solum:timeline-draft-unsynced", ());
        }
    }
}
/// Hide at once on focus loss or shortcut. The still-protected, owned
/// webview has one bounded opportunity to flush only its canonical draft.
fn request_close(app: &tauri::AppHandle, restore: bool) -> Result<(), String> {
    let Some(window) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    if preparing(&window) {
        return hide(app, restore);
    }
    let g = generation(&window).ok_or("Timeline unavailable")?;
    if closing(&window) {
        return Ok(());
    }
    let ticket = PRESENTATION.start_close(g).ok_or("Timeline unavailable")?;
    crate::quick_ask_apps::clear();
    FOCUSED.with(|v| v.set(false));
    if window.hide().is_err() {
        let _ = hide(app, restore);
        return Err("Timeline unavailable".into());
    }
    forget_previous(restore);
    let _ = window.emit_to(LABEL, "solum:timeline-before-close", ticket);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let target = handle.clone();
        let _ = handle.run_on_main_thread(move || notify_unsynced(&target, g, ticket));
        tokio::time::sleep(Duration::from_secs(28)).await;
        let target = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if PRESENTATION.closing(g, ticket) {
                let _ = target.emit_to("main", "solum:timeline-draft-expired", ());
                let _ = hide(&target, false);
            }
        });
    });
    Ok(())
}
#[tauri::command]
pub async fn finish_timeline_close(
    app: tauri::AppHandle,
    window: WebviewWindow,
    ticket: u64,
    flushed: bool,
) -> Result<(), String> {
    if !closing(&window) || !crate::managed_daemon::trusted_window(&window) {
        return Err("Timeline unavailable".into());
    }
    let g = generation(&window).ok_or("Timeline unavailable")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        // Reopening and closing again creates a different ticket. No old
        // flush acknowledgment or timeout may destroy the new presentation.
        if !PRESENTATION.closing(g, ticket) {
            let _ = tx.send(Ok(()));
            return;
        }
        let result = if flushed {
            let _ = handle.emit_to("main", "solum:timeline-draft-synced", ());
            let next = PRESENTATION.take_switch();
            if let Some(mode) = next {
                replace_mode(&handle, mode)
            } else {
                hide(&handle, false)
            }
        } else {
            notify_unsynced(&handle, g, ticket);
            Ok(())
        };
        let _ = tx.send(result);
    })
    .map_err(|_| "Timeline unavailable")?;
    rx.recv().map_err(|_| "Timeline unavailable")?
}
// Tauri can retain a destroying window until its event loop removes the label.
// Wait only for that old label, never reopen after a newer presentation/close.
fn replace_mode(app: &tauri::AppHandle, mode: Mode) -> Result<(), String> {
    hide(app, false)?;
    if app.get_webview_window(LABEL).is_none() {
        return show_mode(app, mode);
    }
    let fence = PRESENTATION.next.load(Ordering::Acquire);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(25)).await;
            if PRESENTATION.next.load(Ordering::Acquire) != fence {
                return;
            }
            let target = handle.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            if handle
                .run_on_main_thread(move || {
                    let done = if PRESENTATION.next.load(Ordering::Acquire) != fence {
                        true
                    } else if target.get_webview_window(LABEL).is_none() {
                        let _ = show_mode(&target, mode);
                        true
                    } else {
                        false
                    };
                    let _ = tx.send(done);
                })
                .is_err()
            {
                return;
            }
            if rx.recv().unwrap_or(true) {
                return;
            }
        }
    });
    Ok(())
}
pub fn close_after_app_launch(app: &tauri::AppHandle, g: u64) {
    if PRESENTATION.owns(g) && PRESENTATION.mode() == Mode::QuickAsk {
        let _ = request_close(app, false);
    }
}
pub fn toggle(app: &tauri::AppHandle) -> Result<(), String> {
    toggle_mode(app, Mode::Timeline)
}
pub fn toggle_quick_ask(app: &tauri::AppHandle) -> Result<(), String> {
    toggle_mode(app, Mode::QuickAsk)
}
fn toggle_mode(app: &tauri::AppHandle, mode: Mode) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        if PRESENTATION.mode() != mode || closing(&window) {
            show_mode(app, mode)
        } else {
            request_close(app, true)
        }
    } else {
        show_mode(app, mode)
    }
}
#[tauri::command]
pub async fn open_timeline_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    if window.label() != "main" || !crate::managed_daemon::trusted_window(&window) {
        return Err("Timeline unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(show(&handle));
    })
    .map_err(|_| "Timeline unavailable")?;
    rx.recv().map_err(|_| "Timeline unavailable")?
}
#[tauri::command]
pub async fn ready_timeline_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
    theme: OverlayTheme,
) -> Result<(), String> {
    if !owns(&window) || !crate::managed_daemon::trusted_window(&window) {
        return Err("Timeline unavailable".into());
    }
    let opening = generation(&window).ok_or("Timeline unavailable")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| {
            if !PRESENTATION.owns(opening) || !crate::managed_daemon::timeline_ready(&handle) {
                return Err("Timeline unavailable".into());
            }
            if !PRESENTATION.show(opening) {
                return if window.is_visible().unwrap_or(false) {
                    Ok(())
                } else {
                    Err("Timeline unavailable".into())
                };
            }
            window
                .set_background_color(Some(background(theme)))
                .map_err(|_| "Timeline unavailable")?;
            // Capture the actually frontmost application only when the themed content is ready to appear.
            remember_previous();
            window.show().map_err(|_| "Timeline unavailable")?;
            window.set_focus().map_err(|_| "Timeline unavailable")?;
            Ok::<(), String>(())
        })();
        if result.is_err() && PRESENTATION.owns(opening) {
            let _ = hide(&handle, false);
        }
        let _ = tx.send(result);
    })
    .map_err(|_| "Timeline unavailable")?;
    rx.recv().map_err(|_| "Timeline unavailable")?
}
#[tauri::command]
pub async fn close_timeline_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    if window.label() != LABEL || !crate::managed_daemon::trusted_window(&window) {
        return Err("Timeline unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(hide(&handle, true));
    })
    .map_err(|_| "Timeline unavailable")?;
    rx.recv().map_err(|_| "Timeline unavailable")?
}
#[tauri::command]
pub async fn open_quick_ask_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    if window.label() != "main" || !crate::managed_daemon::trusted_window(&window) {
        return Err("Quick Ask unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(show_mode(&handle, Mode::QuickAsk));
    })
    .map_err(|_| "Quick Ask unavailable")?;
    rx.recv().map_err(|_| "Quick Ask unavailable")?
}

fn compact_geometry(
    pos: PhysicalPosition<i32>,
    area: PhysicalSize<u32>,
    scale: f64,
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let scale = if scale.is_finite() {
        scale.max(1.0)
    } else {
        1.0
    };
    let width = ((680.0 * scale) as u32).min(area.width);
    let height = ((440.0 * scale) as u32).min(area.height);
    let x = i64::from(pos.x) + i64::from(area.width.saturating_sub(width)) / 2;
    let y = i64::from(pos.y) + i64::from(area.height.saturating_sub(height)) / 5;
    (
        (
            x.clamp(i32::MIN as i64, i32::MAX as i64) as i32,
            y.clamp(i32::MIN as i64, i32::MAX as i64) as i32,
        )
            .into(),
        (width, height).into(),
    )
}
pub fn on_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != LABEL {
        return;
    }
    match event {
        tauri::WindowEvent::Focused(true) => FOCUSED.with(|v| v.set(true)),
        tauri::WindowEvent::Focused(false) if FOCUSED.with(|v| v.replace(false)) => {
            let _ = request_close(window.app_handle(), false);
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = request_close(window.app_handle(), true);
        }
        tauri::WindowEvent::Destroyed => {
            // A late destruction event from an old generation must not cancel a replacement.
            if !window
                .app_handle()
                .get_webview_window(LABEL)
                .is_some_and(|w| owns(&w))
            {
                if PRESENTATION.current.load(Ordering::Acquire) != 0 {
                    PRESENTATION.invalidate();
                }
                crate::quick_ask_apps::clear();
                crate::managed_daemon::cancel_timeline(window.app_handle());
                forget_previous(false);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pending_overlay_is_generation_bound_and_ready_is_single_use() {
        let state = Presentation::new();
        let a = state.begin();
        assert!(state.preparing(a));
        state.invalidate();
        let b = state.begin();
        assert!(!state.owns(a));
        assert!(!state.show(a));
        assert!(state.preparing(b));
        assert!(state.show(b));
        assert!(!state.preparing(b));
        assert!(state.owns(b));
        assert!(!state.show(b));
        state.invalidate();
        assert!(!state.owns(b));
    }
    #[test]
    fn old_close_ticket_cannot_destroy_resumed_or_reclosed_overlay() {
        let state = Presentation::new();
        let g = state.begin();
        assert!(state.start_close(g).is_none());
        assert!(state.show(g));
        let first = state.start_close(g).unwrap();
        assert!(state.closing(g, first));
        assert!(state.notify_once(g, first));
        assert!(!state.notify_once(g, first));
        assert!(state.resume(g));
        assert!(!state.closing(g, first));
        let second = state.start_close(g).unwrap();
        assert_ne!(first, second);
        assert!(!state.closing(g, first));
        assert!(state.closing(g, second));
        assert!(state.notify_once(g, second));
        state.invalidate();
        assert!(!state.closing(g, second));
    }
    #[test]
    fn compact_window_fits_selected_work_area_and_switch_waits_on_ticket() {
        assert_eq!(
            compact_geometry((-1920, 48).into(), (1840, 1000).into(), 2.0),
            ((-1680, 72).into(), (1360, 880).into())
        );
        assert_eq!(
            compact_geometry((0, 0).into(), (320, 280).into(), 1.0),
            ((0, 0).into(), (320, 280).into())
        );
        let state = Presentation::new();
        let old = state.begin_mode(Mode::Timeline);
        assert!(state.show(old));
        state.switch(Mode::QuickAsk);
        let ticket = state.start_close(old).unwrap();
        assert!(state.closing(old, ticket));
        assert_eq!(state.mode(), Mode::Timeline);
        assert_eq!(state.take_switch(), Some(Mode::QuickAsk));
        state.invalidate();
        let new = state.begin_mode(Mode::QuickAsk);
        assert!(state.preparing(new));
        assert!(!state.closing(old, ticket));
    }
    #[test]
    fn insets_have_display_local_scaled_coordinates() {
        assert_eq!(
            safe_insets(
                (-1920, 0).into(),
                (1920, 1080).into(),
                (-1920, 48).into(),
                (1840, 1000).into(),
                2.0
            ),
            [24, 40, 16, 0]
        );
    }
}
