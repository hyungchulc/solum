use global_hotkey::{hotkey::HotKey, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use std::{cell::RefCell, sync::{Mutex, atomic::{AtomicBool, AtomicU32, Ordering}}};
use tauri::Manager;

// The OS manager never leaves the UI thread (required by macOS and Windows).
thread_local! {
    static MANAGER: RefCell<Option<GlobalHotKeyManager>> = const { RefCell::new(None) };
}
#[derive(Default)]
pub struct ShortcutState {
    current: Mutex<Option<HotKey>>,
    active_id: AtomicU32,
    pressed: AtomicBool,
    previous_fullscreen: Mutex<Option<bool>>,
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
        let state = handle.state::<ShortcutState>();
        // OS callbacks must not wait for the lock held while registering with the OS.
        if state.active_id.load(Ordering::SeqCst) != event.id { return; }
        if !press_transition(&state.pressed, event.state) { return; }
        if let Some(window) = handle.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            // A DOM event is intentional: Tauri's event bus is not window.addEventListener.
            // This constant script carries no capture data or user-controlled source.
            let _ = window.eval("window.dispatchEvent(new Event('solum:timeline-toggle'))");
        }
    }));
    Ok(())
}

fn press_transition(pressed: &AtomicBool, event: HotKeyState) -> bool {
    let now = event == HotKeyState::Pressed;
    let was_pressed = pressed.swap(now, Ordering::SeqCst);
    now && !was_pressed
}

// Register first: a conflict must never discard the user's still-working shortcut.
fn replace_shortcut(
    current: &mut Option<HotKey>, next: HotKey,
    register: impl Fn(HotKey) -> Result<(), String>,
    unregister: impl Fn(HotKey) -> Result<(), String>,
) -> Result<(), String> {
    if current.as_ref() == Some(&next) { return Ok(()); }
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

#[tauri::command]
pub async fn set_timeline_shortcut(app: tauri::AppHandle, shortcut: String) -> Result<(), String> {
    let next: HotKey = shortcut.parse().map_err(|error: global_hotkey::hotkey::HotKeyParseError| error.to_string())?;
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = MANAGER.with(|cell| {
            let mut manager = cell.borrow_mut();
            if manager.is_none() {
                *manager = Some(GlobalHotKeyManager::new().map_err(|error| error.to_string())?);
            }
            let manager = manager.as_ref().unwrap();
            let state = handle.state::<ShortcutState>();
            let mut current = state.current.lock().map_err(|error| error.to_string())?;
            if current.as_ref() == Some(&next) { return Ok(()); }
            replace_shortcut(&mut current, next,
                |key| manager.register(key).map_err(|error| error.to_string()),
                |key| manager.unregister(key).map_err(|error| error.to_string()))?;
            state.pressed.store(false, Ordering::SeqCst);
            state.active_id.store(next.id(), Ordering::SeqCst);
            Ok(())
        });
        let _ = tx.send(result);
    }).map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn set_timeline_visible(app: tauri::AppHandle, open: bool) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("Main window is unavailable")?;
    let state = app.state::<ShortcutState>();
    let mut previous = state.previous_fullscreen.lock().map_err(|error| error.to_string())?;
    if open && previous.is_none() {
        let was_fullscreen = window.is_fullscreen().map_err(|error| error.to_string())?;
        window.set_fullscreen(true).map_err(|error| error.to_string())?;
        *previous = Some(was_fullscreen);
    } else if !open {
        if let Some(was_fullscreen) = *previous {
            window.set_fullscreen(was_fullscreen).map_err(|error| error.to_string())?;
            *previous = None;
        }
    }
    Ok(())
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
    fn keeps_old_shortcut_on_conflict_and_replaces_on_success() {
        let old: HotKey = "CommandOrControl+Shift+Space".parse().unwrap();
        let next: HotKey = "Control+Alt+T".parse().unwrap();
        let mut current = Some(old);
        assert!(replace_shortcut(&mut current, next, |_| Err("Already registered".into()), |_| panic!("must retain old registration")).is_err());
        assert_eq!(current, Some(old));
        let calls = RefCell::new(Vec::new());
        replace_shortcut(&mut current, next, |key| { calls.borrow_mut().push(key); Ok(()) }, |key| { calls.borrow_mut().push(key); Ok(()) }).unwrap();
        assert_eq!(*calls.borrow(), vec![next, old]);
        assert_eq!(current, Some(next));
        replace_shortcut(&mut current, next, |_| panic!("unchanged"), |_| panic!("unchanged")).unwrap();
    }
    #[test]
    fn rolls_back_new_registration_if_old_cannot_be_removed() {
        let old: HotKey = "Control+T".parse().unwrap();
        let next: HotKey = "Control+Y".parse().unwrap();
        let mut current = Some(old);
        let removed = RefCell::new(Vec::new());
        assert!(replace_shortcut(&mut current, next, |_| Ok(()), |key| {
            removed.borrow_mut().push(key);
            if key == old { Err("Failed".into()) } else { Ok(()) }
        }).is_err());
        assert_eq!(current, Some(old));
        assert_eq!(*removed.borrow(), vec![old, next]);
    }
    #[test]
    fn accepts_browser_accelerator_vocabulary() {
        for key in ["Space", "Backquote", "Comma", "Period", "Slash", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Up", "Down", "Left", "Right", "Enter", "Escape", "Tab", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown", "A", "9", "F12"] {
            assert!(format!("CommandOrControl+Shift+{key}").parse::<HotKey>().is_ok(), "{key}");
        }
    }
}
