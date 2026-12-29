// Native overlay policy adapted from Reprise MemoryOverlayController.swift
// (MIT, Copyright (c) 2026 hyungchulc, ac7fc332). See docs/native-timeline.md.
use std::{
    cell::Cell,
    ffi::{c_char, c_void},
};
use tauri::{
    Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub const LABEL: &str = "native-timeline";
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
pub fn show(app: &tauri::AppHandle) -> Result<(), String> {
    if !crate::managed_daemon::timeline_ready(app) {
        return Err("Timeline unavailable".into());
    }
    if let Some(existing) = app.get_webview_window(LABEL) {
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
    let path = format!(
        "index.html?timeline=window&top={}&right={}&bottom={}&left={}&global={}",
        insets[0],
        insets[1],
        insets[2],
        insets[3],
        u8::from(crate::native_shortcuts::timeline_registered(app))
    );
    remember_previous();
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
            window.show().map_err(|_| "Timeline unavailable")?;
            window.set_focus().map_err(|_| "Timeline unavailable")?;
            Ok::<(), String>(())
        })();
        if ready.is_err() {
            let _ = window.destroy();
        }
        ready
    })();
    if result.is_err() {
        forget_previous(false);
    }
    result
}
pub fn hide(app: &tauri::AppHandle, restore: bool) -> Result<(), String> {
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
            crate::managed_daemon::cancel_timeline(window.app_handle());
            forget_previous(false);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
