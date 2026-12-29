// Native overlay policy adapted from Reprise MemoryOverlayController.swift
// (MIT, Copyright (c) 2026 hyungchulc, ac7fc332). See docs/native-timeline.md.
use std::{
    cell::Cell,
    ffi::{c_char, c_void},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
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
}
impl Presentation {
    const fn new() -> Self {
        Self {
            next: AtomicU64::new(0),
            current: AtomicU64::new(0),
            pending: AtomicU64::new(0),
        }
    }
    fn begin(&self) -> u64 {
        let generation = self.next.fetch_add(1, Ordering::AcqRel) + 1;
        self.current.store(generation, Ordering::Release);
        self.pending.store(generation, Ordering::Release);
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
    fn invalidate(&self) {
        self.current.store(0, Ordering::Release);
        self.pending.store(0, Ordering::Release);
    }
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
pub fn preparing(window: &WebviewWindow) -> bool {
    window.label() == LABEL && generation(window).is_some_and(|g| PRESENTATION.preparing(g))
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

fn overlay_spaces(window: &WebviewWindow) -> Result<(), String> {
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
// One short-lived handoff per target. Native IPC carries references and the
// person's search text only, never excerpts; the authenticated recipient GETs
// the same daemon snapshot and refuses expired or changed sources.
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchTransfer {
    workspace_key: String,
    session_id: String,
    query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    filters: Option<SearchFilters>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selected: Option<SearchSelection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scroll_top: Option<f64>,
}
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct SearchFilters {
    #[serde(skip_serializing_if = "Option::is_none")]
    r#type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    since: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    until: Option<String>,
}
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum SearchSelection {
    Record {
        id: String,
    },
    Memory {
        instance: String,
        path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        line: Option<u32>,
    },
}
impl SearchTransfer {
    fn valid(&self) -> bool {
        crate::managed_transport::valid_request_id(&self.session_id)
            && crate::managed_transport::valid_workspace(&self.workspace_key)
            && self.query.len() <= 4096
            && self.filters.as_ref().is_none_or(|f| {
                [&f.r#type, &f.app, &f.since, &f.until]
                    .into_iter()
                    .all(|v| v.as_ref().is_none_or(|s| s.len() <= 1024))
            })
            && self
                .scroll_top
                .is_none_or(|n| n.is_finite() && (0.0..=1_000_000.0).contains(&n))
            && self.selected.as_ref().is_none_or(|s| match s {
                SearchSelection::Record { id } => crate::managed_transport::valid_request_id(id),
                SearchSelection::Memory { instance, path, .. } => {
                    !instance.is_empty()
                        && instance.len() <= 1024
                        && !path.is_empty()
                        && path.len() <= 4096
                }
            })
    }
}
type Mail = Option<(Instant, SearchTransfer)>;
static TO_HOME: Mutex<Mail> = Mutex::new(None);
static TO_TIMELINE: Mutex<Mail> = Mutex::new(None);
fn store(mail: &Mutex<Mail>, value: Option<SearchTransfer>) {
    *mail.lock().unwrap_or_else(|e| e.into_inner()) = value.map(|v| (Instant::now(), v));
}
fn take(mail: &Mutex<Mail>) -> Option<SearchTransfer> {
    mail.lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .filter(|(at, _)| at.elapsed() < Duration::from_secs(30))
        .map(|(_, v)| v)
}
#[tauri::command]
pub async fn take_timeline_search(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<Option<SearchTransfer>, String> {
    if !crate::managed_daemon::trusted_window(&window) {
        return Err("Timeline unavailable".into());
    }
    let mail = match window.label() {
        "main" => &TO_HOME,
        LABEL => &TO_TIMELINE,
        _ => return Err("Timeline unavailable".into()),
    };
    let Some(value) = take(mail) else {
        return Ok(None);
    };
    if !crate::managed_daemon::verify_timeline_workspace(&app, &value.workspace_key).await
        || !crate::managed_daemon::trusted_window(&window)
    {
        return Err("Timeline unavailable".into());
    }
    Ok(Some(value))
}
#[tauri::command]
pub async fn handoff_timeline_search(
    app: tauri::AppHandle,
    window: WebviewWindow,
    transfer: SearchTransfer,
) -> Result<(), String> {
    if !owns(&window)
        || !window.is_visible().unwrap_or(false)
        || !crate::managed_daemon::trusted_window(&window)
        || !transfer.valid()
        || !crate::managed_daemon::verify_timeline_workspace(&app, &transfer.workspace_key).await
    {
        return Err("Timeline unavailable".into());
    }
    let opening = generation(&window).ok_or("Timeline unavailable")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| {
            if !PRESENTATION.owns(opening) {
                return Err("Timeline unavailable".into());
            }
            let main = handle
                .get_webview_window("main")
                .ok_or("Timeline unavailable")?;
            if !crate::managed_daemon::trusted_window(&main) {
                return Err("Timeline unavailable".into());
            }
            store(&TO_HOME, Some(transfer));
            hide(&handle, false)?;
            crate::tray::show_main(&handle);
            main.emit("solum:timeline-search-handoff", ())
                .map_err(|_| "Timeline unavailable".into())
        })();
        if result.is_err() {
            store(&TO_HOME, None)
        }
        let _ = tx.send(result);
    })
    .map_err(|_| "Timeline unavailable")?;
    rx.recv().map_err(|_| "Timeline unavailable")?
}
pub fn show(app: &tauri::AppHandle) -> Result<(), String> {
    if !crate::managed_daemon::timeline_ready(app) {
        return Err("Timeline unavailable".into());
    }
    if let Some(existing) = app.get_webview_window(LABEL) {
        if preparing(&existing) {
            return Ok(());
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
    let insets = safe_insets(
        *monitor.position(),
        *monitor.size(),
        monitor.work_area().position,
        monitor.work_area().size,
        monitor.scale_factor(),
    );
    let opening = PRESENTATION.begin();
    let path = format!(
        "index.html?timeline=window&top={}&right={}&bottom={}&left={}&global={}&generation={}",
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
            .title("Solum Timeline")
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
            window
                .set_position(*monitor.position())
                .map_err(|_| "Timeline unavailable")?;
            window
                .set_size(*monitor.size())
                .map_err(|_| "Timeline unavailable")?;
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
    PRESENTATION.invalidate();
    store(&TO_TIMELINE, None);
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
pub fn toggle(app: &tauri::AppHandle) -> Result<(), String> {
    if app.get_webview_window(LABEL).is_some() {
        hide(app, true)
    } else {
        show(app)
    }
}
#[tauri::command]
pub async fn open_timeline_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
    initial_search: Option<SearchTransfer>,
) -> Result<(), String> {
    if window.label() != "main" || !crate::managed_daemon::trusted_window(&window) {
        return Err("Timeline unavailable".into());
    }
    if let Some(value) = initial_search.as_ref() {
        if !value.valid()
            || !crate::managed_daemon::verify_timeline_workspace(&app, &value.workspace_key).await
        {
            return Err("Timeline unavailable".into());
        }
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if initial_search.is_some() && handle.get_webview_window(LABEL).is_some() {
            let _ = hide(&handle, false);
        }
        store(&TO_TIMELINE, initial_search);
        let result = show(&handle);
        if result.is_err() {
            store(&TO_TIMELINE, None);
        }
        let _ = tx.send(result);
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
pub fn on_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != LABEL {
        return;
    }
    match event {
        tauri::WindowEvent::Focused(true) => FOCUSED.with(|v| v.set(true)),
        tauri::WindowEvent::Focused(false) if FOCUSED.with(|v| v.replace(false)) => {
            let _ = hide(window.app_handle(), false);
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = hide(window.app_handle(), true);
        }
        tauri::WindowEvent::Destroyed => {
            // A late destruction event from an old generation must not cancel a replacement.
            if !window
                .app_handle()
                .get_webview_window(LABEL)
                .is_some_and(|w| owns(&w))
            {
                PRESENTATION.invalidate();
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
