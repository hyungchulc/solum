//! One main-thread global shortcut owner. No capture data enters the native event dispatcher.
//! A failed replacement disables dispatch, even if the OS refused to release the old reservation.
use global_hotkey::{hotkey::HotKey, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use serde::Serialize;
use std::{
    cell::RefCell,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Mutex,
    },
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

const WINDOW: &str = "quick-capture";
const OPEN: &str = "solum:quick-capture-open";
const HIDE: &str = "solum:quick-capture-hide";
thread_local! {
    static MANAGER: RefCell<Option<GlobalHotKeyManager>> = const { RefCell::new(None) };
}

#[derive(Default)]
pub struct NativeShortcuts {
    quick: Mutex<Option<HotKey>>,
    active: AtomicBool,
    id: AtomicU32,
    generation: AtomicU32,
    pressed: AtomicBool,
}

#[derive(Serialize)]
pub struct Registration {
    active: bool,
    reason: &'static str,
}

/// Never report the old key as effective after the configured value changes. Keep track of an
/// unregister failure, so it can be retried; its OS events remain ignored while inactive.
fn replace(
    current: &mut Option<HotKey>,
    next: Option<HotKey>,
    register: impl Fn(HotKey) -> Result<(), ()>,
    unregister: impl Fn(HotKey) -> Result<(), ()>,
) -> Result<(), &'static str> {
    if *current == next {
        return Ok(());
    }
    if let Some(previous) = *current {
        unregister(previous).map_err(|_| "unregister_failed")?;
        *current = None;
    }
    if let Some(next) = next {
        register(next).map_err(|_| "register_failed")?;
        *current = Some(next);
    }
    Ok(())
}

// An invalid request must release the previous reservation too. An OS refusal has priority
// over the parse error so the UI can advise quitting to release it.
fn requested_shortcut(shortcut: Option<String>) -> (Option<HotKey>, bool) {
    match shortcut.map(|value| value.parse::<HotKey>()).transpose() {
        Ok(next) => (next, false),
        Err(_) => (None, true),
    }
}

fn press(pressed: &AtomicBool, state: HotKeyState) -> bool {
    let now = state == HotKeyState::Pressed;
    let was = pressed.swap(now, Ordering::SeqCst);
    now && !was
}

fn show(app: &tauri::AppHandle) -> Result<(), String> {
    let window = match app.get_webview_window(WINDOW) {
        Some(window) => window,
        None => WebviewWindowBuilder::new(
            app,
            WINDOW,
            WebviewUrl::App("index.html?quickCapture=window".into()),
        )
        .title("Solum")
        .inner_size(560.0, 430.0)
        .min_inner_size(420.0, 300.0)
        .resizable(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .center()
        .focused(true)
        .build()
        .map_err(|error| error.to_string())?,
    };
    let _ = window.unminimize();
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    // Fixed event only; the webview owns all text and drafts.
    let _ = window.eval(&format!("window.dispatchEvent(new Event('{OPEN}'))"));
    Ok(())
}

fn hide(app: &tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.eval(&format!("window.dispatchEvent(new Event('{HIDE}'))"));
        window.hide().map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn setup(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    // The global-hotkey callback is process-wide. Add future timeline dispatch here, not another handler.
    GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
        let state = handle.state::<NativeShortcuts>();
        if !state.active.load(Ordering::SeqCst) || state.id.load(Ordering::SeqCst) != event.id {
            return;
        }
        let generation = state.generation.load(Ordering::SeqCst);
        if !press(&state.pressed, event.state) {
            return;
        }
        let opener = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let state = opener.state::<NativeShortcuts>();
            if state.active.load(Ordering::SeqCst)
                && state.generation.load(Ordering::SeqCst) == generation
            {
                if let Err(error) = show(&opener) {
                    eprintln!("Quick capture could not open: {error}");
                    // The binding still works if the small window cannot be created. Bring the
                    // main app forward and use the same in-app modal; never send draft content.
                    if let Some(main) = opener.get_webview_window("main") {
                        let _ = main.unminimize();
                        let _ = main.show();
                        let _ = main.set_focus();
                        let _ = main.eval(
                            "window.dispatchEvent(new Event('solum:quick-capture-fallback'))",
                        );
                    }
                }
            }
        });
    }));
    Ok(())
}

#[tauri::command]
pub async fn set_quick_capture_shortcut(
    app: tauri::AppHandle,
    shortcut: Option<String>,
) -> Result<Registration, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let state = handle.state::<NativeShortcuts>();
        let result = (|| {
            let mut current = state.quick.lock().map_err(|_| "unavailable")?;
            let (next, invalid) = requested_shortcut(shortcut);
            if next.is_some() && *current == next && state.active.load(Ordering::SeqCst) {
                return Ok(true);
            }
            state.active.store(false, Ordering::SeqCst);
            state.generation.fetch_add(1, Ordering::SeqCst);
            state.pressed.store(false, Ordering::SeqCst);
            // A fresh install sends None, and must not even instantiate the OS manager.
            if current.is_none() && next.is_none() {
                return if invalid { Err("invalid") } else { Ok(false) };
            }
            MANAGER.with(|cell| {
                let mut manager = cell.borrow_mut();
                if manager.is_none() {
                    *manager = Some(GlobalHotKeyManager::new().map_err(|_| "unavailable")?);
                }
                let manager = manager.as_ref().unwrap();
                replace(
                    &mut current,
                    next,
                    |key| manager.register(key).map_err(|_| ()),
                    |key| manager.unregister(key).map_err(|_| ()),
                )?;
                if let Some(key) = next {
                    state.id.store(key.id(), Ordering::SeqCst);
                    state.active.store(true, Ordering::SeqCst);
                }
                if invalid {
                    Err("invalid")
                } else {
                    Ok(next.is_some())
                }
            })
        })();
        let _ = tx.send(match result {
            Ok(active) => Registration {
                active,
                reason: if active { "active" } else { "disabled" },
            },
            Err(reason) => Registration {
                active: false,
                reason,
            },
        });
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn open_quick_capture(app: tauri::AppHandle) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(show(&handle));
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn hide_quick_capture(app: tauri::AppHandle) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(hide(&handle));
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())?
}

pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() == WINDOW {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = hide(window.app_handle());
        }
    } else if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
        window.app_handle().exit(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn presses_once_until_release() {
        let pressed = AtomicBool::new(false);
        assert!(press(&pressed, HotKeyState::Pressed));
        assert!(!press(&pressed, HotKeyState::Pressed));
        assert!(!press(&pressed, HotKeyState::Released));
        assert!(press(&pressed, HotKeyState::Pressed));
    }
    #[test]
    fn opt_out_releases_old_binding_and_never_registers() {
        let old: HotKey = "CommandOrControl+Shift+C".parse().unwrap();
        let mut current = Some(old);
        assert_eq!(
            replace(
                &mut current,
                None,
                |_| panic!("must not register"),
                |key| {
                    assert_eq!(key, old);
                    Err(())
                }
            ),
            Err("unregister_failed")
        );
        assert_eq!(current, Some(old));
        assert_eq!(
            replace(
                &mut current,
                None,
                |_| panic!("must not register"),
                |key| {
                    assert_eq!(key, old);
                    Ok(())
                }
            ),
            Ok(())
        );
        assert_eq!(current, None);
        assert_eq!(
            replace(
                &mut current,
                None,
                |_| panic!("must not register"),
                |_| panic!("nothing to release")
            ),
            Ok(())
        );
    }
    #[test]
    fn invalid_request_releases_previous_binding() {
        let old: HotKey = "CommandOrControl+Shift+C".parse().unwrap();
        let mut current = Some(old);
        let (next, invalid) = requested_shortcut(Some("not-a-shortcut".into()));
        assert!(invalid);
        assert_eq!(next, None);
        assert_eq!(
            replace(
                &mut current,
                next,
                |_| panic!("must not register"),
                |key| {
                    assert_eq!(key, old);
                    Ok(())
                }
            ),
            Ok(())
        );
        assert_eq!(current, None);
    }
    #[test]
    fn failed_new_registration_no_old_effective() {
        let old: HotKey = "CommandOrControl+Shift+C".parse().unwrap();
        let new: HotKey = "Control+Alt+N".parse().unwrap();
        let mut current = Some(old);
        assert_eq!(
            replace(
                &mut current,
                Some(new),
                |_| Err(()),
                |k| {
                    assert_eq!(k, old);
                    Ok(())
                }
            ),
            Err("register_failed")
        );
        assert_eq!(current, None);
    }
    #[test]
    fn failed_release_retains_reservation_for_retry() {
        let old: HotKey = "CommandOrControl+Shift+C".parse().unwrap();
        let new: HotKey = "Control+Alt+N".parse().unwrap();
        let mut current = Some(old);
        assert_eq!(
            replace(
                &mut current,
                Some(new),
                |_| panic!("must not register another key"),
                |_| Err(())
            ),
            Err("unregister_failed")
        );
        assert_eq!(current, Some(old));
        assert_eq!(
            replace(&mut current, Some(new), |_| Ok(()), |_| Ok(())),
            Ok(())
        );
        assert_eq!(current, Some(new));
    }
}
