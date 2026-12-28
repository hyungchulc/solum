//! Global quick capture: a shortcut opens a small always-on-top window from any app.
//!
//! The OS shortcut manager never leaves the UI thread, as macOS and Windows require.
//! When the desktop refuses global shortcuts (some Linux sessions do), registering fails and the
//! app falls back to the shortcut inside the Solum window.

#[cfg(desktop)]
mod imp {
    use global_hotkey::{hotkey::HotKey, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
    use std::{
        cell::RefCell,
        sync::{
            atomic::{AtomicBool, AtomicU32, Ordering},
            Mutex,
        },
    };
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    pub const WINDOW: &str = "quick-capture";
    pub const OPEN_EVENT: &str = "solum:quick-capture-open";

    thread_local! {
        static MANAGER: RefCell<Option<GlobalHotKeyManager>> = const { RefCell::new(None) };
    }

    #[derive(Default)]
    pub struct QuickCaptureState {
        current: Mutex<Option<HotKey>>,
        active_id: AtomicU32,
        pressed: AtomicBool,
    }

    fn press_transition(pressed: &AtomicBool, state: HotKeyState) -> bool {
        let now = state == HotKeyState::Pressed;
        let was_pressed = pressed.swap(now, Ordering::SeqCst);
        now && !was_pressed
    }

    /// Shows the capture window, making it the first time, and tells it to start fresh.
    pub fn show(app: &tauri::AppHandle) -> Result<(), String> {
        let window = match app.get_webview_window(WINDOW) {
            Some(window) => window,
            None => WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html?quickCapture=window".into()))
                .title("Solum Quick Capture")
                .inner_size(560.0, 380.0)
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
        // A DOM event is intentional: Tauri's event bus is not window.addEventListener.
        // This constant script carries no capture data.
        let _ = window.eval(&format!("window.dispatchEvent(new Event('{OPEN_EVENT}'))"));
        Ok(())
    }

    pub fn setup(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
        let handle = app.handle().clone();
        GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
            let state = handle.state::<QuickCaptureState>();
            // OS callbacks must not wait for the lock held while registering with the OS.
            if state.active_id.load(Ordering::SeqCst) != event.id {
                return;
            }
            if !press_transition(&state.pressed, event.state) {
                return;
            }
            let opener = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if let Err(error) = show(&opener) {
                    eprintln!("Quick capture could not open: {error}");
                }
            });
        }));
        Ok(())
    }

    // Register first: a conflict must never discard the shortcut that still works.
    fn replace_shortcut(
        current: &mut Option<HotKey>,
        next: HotKey,
        register: impl Fn(HotKey) -> Result<(), String>,
        unregister: impl Fn(HotKey) -> Result<(), String>,
    ) -> Result<(), String> {
        if current.as_ref() == Some(&next) {
            return Ok(());
        }
        register(next)?;
        if let Some(previous) = *current {
            if let Err(error) = unregister(previous) {
                let _ = unregister(next);
                return Err(error);
            }
        }
        *current = Some(next);
        Ok(())
    }

    /// Registers the quick capture shortcut, replacing the one before. Fails when the OS refuses it.
    #[tauri::command]
    pub async fn set_quick_capture_shortcut(app: tauri::AppHandle, shortcut: String) -> Result<(), String> {
        let next: HotKey = shortcut
            .parse()
            .map_err(|error: global_hotkey::hotkey::HotKeyParseError| error.to_string())?;
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let result = MANAGER.with(|cell| {
                let mut manager = cell.borrow_mut();
                if manager.is_none() {
                    *manager = Some(GlobalHotKeyManager::new().map_err(|error| error.to_string())?);
                }
                let manager = manager.as_ref().unwrap();
                let state = handle.state::<QuickCaptureState>();
                let mut current = state.current.lock().map_err(|error| error.to_string())?;
                replace_shortcut(
                    &mut current,
                    next,
                    |key| manager.register(key).map_err(|error| error.to_string()),
                    |key| manager.unregister(key).map_err(|error| error.to_string()),
                )?;
                state.pressed.store(false, Ordering::SeqCst);
                state.active_id.store(next.id(), Ordering::SeqCst);
                Ok(())
            });
            let _ = tx.send(result);
        })
        .map_err(|error| error.to_string())?;
        rx.recv().map_err(|error| error.to_string())?
    }

    /// Opens quick capture from inside the app, such as from a button.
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

    /// Hides the capture window. It stays alive, so the next shortcut opens it at once.
    #[tauri::command]
    pub fn hide_quick_capture(app: tauri::AppHandle) -> Result<(), String> {
        if let Some(window) = app.get_webview_window(WINDOW) {
            window.hide().map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    /// Closing the capture window hides it instead, and closing the main window ends the app.
    pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
        if window.label() == WINDOW {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        } else if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
            window.app_handle().exit(0);
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn suppresses_repeat_and_release() {
            let pressed = AtomicBool::new(false);
            assert!(press_transition(&pressed, HotKeyState::Pressed));
            assert!(!press_transition(&pressed, HotKeyState::Pressed));
            assert!(!press_transition(&pressed, HotKeyState::Released));
            assert!(press_transition(&pressed, HotKeyState::Pressed));
        }
        #[test]
        fn keeps_old_shortcut_on_conflict() {
            let old: HotKey = "CommandOrControl+Shift+C".parse().unwrap();
            let next: HotKey = "Control+Alt+N".parse().unwrap();
            let mut current = Some(old);
            assert!(replace_shortcut(&mut current, next, |_| Err("Already registered".into()), |_| panic!("must retain old")).is_err());
            assert_eq!(current, Some(old));
        }
        #[test]
        fn accepts_the_default_shortcut() {
            assert!("CommandOrControl+Shift+C".parse::<HotKey>().is_ok());
        }
    }
}

#[cfg(desktop)]
pub use imp::*;
