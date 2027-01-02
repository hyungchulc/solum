//! One main-thread global shortcut owner. No capture data enters the native event dispatcher.
//! A failed replacement disables dispatch, even if the OS refused to release the old reservation.
use global_hotkey::{hotkey::HotKey, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use serde::Serialize;
use std::{cell::RefCell, sync::Mutex};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

const WINDOW: &str = "quick-capture";
const OPEN: &str = "solum:quick-capture-open";
const HIDE: &str = "solum:quick-capture-hide";
thread_local! {
    static MANAGER: RefCell<Option<GlobalHotKeyManager>> = const { RefCell::new(None) };
}

#[derive(Default)]
pub struct NativeShortcuts {
    quick: Binding,
    timeline: Binding,
    // To draw on the screen and ask (#954). Only the Mac app has it.
    freeze: Binding,
    quick_ask: Binding,
    captions: Binding,
    answer: Binding,
    // Quick write (#185). `cancel` is Escape, only while it hears or writes and its window has no focus.
    dictate: Binding,
    write: Binding,
    type_instead: Binding,
    cancel: Binding,
}

#[derive(Default)]
struct Binding {
    key: Mutex<Option<HotKey>>,
    dispatch: Mutex<Dispatch>,
}

#[derive(Default)]
struct Dispatch {
    active: bool,
    id: u32,
    generation: u64,
    pressed: bool,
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

impl Dispatch {
    /// Whether it went down or up, and nothing while it stays as it was.
    fn change(&mut self, state: HotKeyState) -> Option<bool> {
        let now = state == HotKeyState::Pressed;
        let was = std::mem::replace(&mut self.pressed, now);
        (now != was).then_some(now)
    }
    fn deactivate(&mut self) {
        self.active = false;
        self.generation = self.generation.wrapping_add(1);
        self.pressed = false;
    }
    fn matches(&self, id: u32, generation: u64) -> bool {
        self.active && self.id == id && self.generation == generation
    }
}
impl Binding {
    fn change(&self, event: GlobalHotKeyEvent) -> Option<(u64, bool)> {
        let mut state = self.dispatch.lock().ok()?;
        if !state.active || state.id != event.id {
            return None;
        }
        let down = state.change(event.state)?;
        Some((state.generation, down))
    }
    fn matches_event(&self, id: u32, generation: u64) -> bool {
        self.dispatch
            .lock()
            .is_ok_and(|state| state.matches(id, generation))
    }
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

#[cfg(target_os = "macos")]
pub fn timeline_registered(app: &tauri::AppHandle) -> bool {
    app.state::<NativeShortcuts>().active(Action::Timeline)
}
/// Whether a key of this Mac opens the window of the Timeline, in any of its ways.
#[cfg(target_os = "macos")]
pub fn opens_overlay(app: &tauri::AppHandle) -> bool {
    let state = app.state::<NativeShortcuts>();
    ACTIONS.into_iter().any(|action| action.overlay() && state.active(action))
}

pub fn setup(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    // The global-hotkey callback is process-wide. All actions share this single owner.
    GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
        let state = handle.state::<NativeShortcuts>();
        for action in ACTIONS {
            let Some((generation, down)) = state.binding(action).change(event) else {
                continue;
            };
            // Only what is held says anything when it is let go of.
            if !down && !action.held() {
                break;
            }
            #[cfg(target_os = "macos")]
            let pressed = std::time::Instant::now();
            let opener = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let state = opener.state::<NativeShortcuts>();
                let binding = state.binding(action);
                if !binding.matches_event(event.id, generation) {
                    return;
                }
                match action {
                    Action::Dictate | Action::Write | Action::Type | Action::Cancel => {
                        #[cfg(target_os = "macos")]
                        if !tauri::is_dev() {
                            crate::quick_write::shortcut(&opener, action, down);
                        }
                    }
                    Action::Quick => {
                        if let Err(error) = show(&opener) {
                            eprintln!("Quick capture could not open: {error}");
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
                    Action::QuickAsk => {
                        #[cfg(target_os = "macos")]
                        if !tauri::is_dev() && crate::native_timeline::toggle_quick_ask(&opener, pressed).is_err() {
                            eprintln!("Quick Ask unavailable");
                        }
                    }
                    // Main has the captions and stays where it is. A fixed event only: what was said, and whether
                    // anything listens, is the business of that page.
                    Action::Captions | Action::Answer => {
                        if let Some(main) = opener.get_webview_window("main") {
                            let _ = main.eval(if action == Action::Captions {
                                "window.dispatchEvent(new Event('solum:native-captions'))"
                            } else {
                                "window.dispatchEvent(new Event('solum:native-answer'))"
                            });
                        }
                    }
                    Action::Timeline => {
                        #[cfg(target_os = "macos")]
                        if !tauri::is_dev() {
                            if crate::native_timeline::toggle(&opener, pressed).is_err(){ eprintln!("Timeline overlay unavailable"); }
                            return;
                        }
                        // Use the existing main Timeline. No second window, capture, or history
                        // lookup happens in the global callback.
                        if let Some(main) = opener.get_webview_window("main") {
                            let _ = main.unminimize();
                            if main.show().is_ok() && main.set_focus().is_ok() {
                                let _ = main.eval(
                                    "window.dispatchEvent(new Event('solum:native-timeline-toggle'))",
                                );
                            }
                        }
                    }
                    // Nothing is captured here: the page asks solumd for the picture.
                    Action::Freeze => {
                        #[cfg(target_os = "macos")]
                        if !tauri::is_dev() && crate::native_timeline::toggle_freeze(&opener, pressed).is_err() {
                            eprintln!("Draw and ask unavailable");
                        }
                    }
                }
            });
            break;
        }
    }));
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Quick,
    Timeline,
    Freeze,
    QuickAsk,
    Captions,
    Answer,
    Dictate,
    Write,
    Type,
    Cancel,
}
const ACTIONS: [Action; 10] = [
    Action::Quick,
    Action::Timeline,
    Action::Freeze,
    Action::QuickAsk,
    Action::Captions,
    Action::Answer,
    Action::Dictate,
    Action::Write,
    Action::Type,
    Action::Cancel,
];
impl Action {
    fn held(self) -> bool {
        matches!(self, Action::Dictate | Action::Write)
    }
    /// The three ways into the one window of the Timeline.
    #[cfg(any(target_os = "macos", test))]
    fn overlay(self) -> bool {
        matches!(self, Action::Timeline | Action::Freeze | Action::QuickAsk)
    }
    #[cfg(any(target_os = "macos", test))]
    fn quick_write(name: &str) -> Option<Self> {
        match name {
            "dictate" => Some(Action::Dictate),
            "write" => Some(Action::Write),
            "type" => Some(Action::Type),
            _ => None,
        }
    }
}

impl NativeShortcuts {
    fn binding(&self, action: Action) -> &Binding {
        match action {
            Action::Quick => &self.quick,
            Action::Timeline => &self.timeline,
            Action::Freeze => &self.freeze,
            Action::QuickAsk => &self.quick_ask,
            Action::Captions => &self.captions,
            Action::Answer => &self.answer,
            Action::Dictate => &self.dictate,
            Action::Write => &self.write,
            Action::Type => &self.type_instead,
            Action::Cancel => &self.cancel,
        }
    }
    #[cfg(any(target_os = "macos", test))]
    fn active(&self, action: Action) -> bool {
        self.binding(action)
            .dispatch
            .lock()
            .is_ok_and(|binding| binding.active)
    }
    fn others(&self, action: Action) -> impl Iterator<Item = &Binding> {
        ACTIONS
            .into_iter()
            .filter(move |other| *other != action)
            .map(|other| self.binding(other))
    }
}

fn conflicts(next: Option<HotKey>, other: Option<HotKey>) -> bool {
    matches!((next, other), (Some(a), Some(b)) if a.id() == b.id())
}

/// Never take Spotlight or the macOS Input Source shortcuts even if Carbon
/// would accept the registration. Other conflicts are reported by the OS.
fn system_reserved(key: HotKey) -> bool {
    [
        "CommandOrControl+Space",
        "Control+Space",
        "Control+Alt+Space",
        "CommandOrControl+Alt+Space",
    ]
    .into_iter()
    .filter_map(|name| name.parse::<HotKey>().ok())
    .any(|other| other.id() == key.id())
}
/// Belongs on the main thread, where the one manager is.
fn bind(owner: &NativeShortcuts, action: Action, shortcut: Option<String>) -> Registration {
    let state = owner.binding(action);
    let result = (|| {
        let mut current = state.key.lock().map_err(|_| "unavailable")?;
        let (mut next, mut invalid) = requested_shortcut(shortcut);
        if !matches!(action, Action::Quick | Action::Timeline) && next.is_some_and(system_reserved)
        {
            next = None;
            invalid = true;
        }
        // Even an inactive retained reservation belongs to its original action.
        let mut conflict = false;
        for other in owner.others(action) {
            conflict |= conflicts(next, *other.key.lock().map_err(|_| "unavailable")?);
        }
        let next = if conflict { None } else { next };
        {
            // Do not hold this lock while calling the OS: callbacks may arrive then.
            let mut dispatch = state.dispatch.lock().map_err(|_| "unavailable")?;
            if next.is_some() && *current == next && dispatch.active {
                return Ok(true);
            }
            dispatch.deactivate();
        }
        let outcome = || {
            if invalid {
                Err("invalid")
            } else if conflict {
                Err("register_failed")
            } else {
                Ok(next.is_some())
            }
        };
        // A fresh install sends None, and must not even instantiate the OS manager.
        if current.is_none() && next.is_none() {
            return outcome();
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
                let mut dispatch = state.dispatch.lock().map_err(|_| "unavailable")?;
                dispatch.id = key.id();
                dispatch.active = true;
            }
            outcome()
        })
    })();
    match result {
        Ok(active) => Registration {
            active,
            reason: if active { "active" } else { "disabled" },
        },
        Err(reason) => Registration {
            active: false,
            reason,
        },
    }
}
async fn set_shortcut(
    app: tauri::AppHandle,
    shortcut: Option<String>,
    action: Action,
) -> Result<Registration, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let registration = bind(&handle.state::<NativeShortcuts>(), action, shortcut);
        #[cfg(target_os = "macos")]
        if registration.active && action.overlay() {
            crate::native_timeline::plan_ahead(&handle);
        }
        let _ = tx.send(registration);
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn set_quick_capture_shortcut(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    shortcut: Option<String>,
) -> Result<Registration, String> {
    if window.label() != "main" {
        return Err("Registration unavailable".into());
    }
    set_shortcut(app, shortcut, Action::Quick).await
}

#[tauri::command]
pub async fn set_timeline_shortcut(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    shortcut: Option<String>,
) -> Result<Registration, String> {
    if window.label() != "main" {
        return Err("Timeline registration belongs to the main window".into());
    }
    set_shortcut(app, shortcut, Action::Timeline).await
}

/// To draw on the screen and ask (#954). Only the Mac app has the window it opens.
#[tauri::command]
pub async fn set_freeze_shortcut(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    shortcut: Option<String>,
) -> Result<Registration, String> {
    if window.label() != "main" {
        return Err("Registration unavailable".into());
    }
    set_shortcut(app, shortcut, Action::Freeze).await
}

#[tauri::command]
pub async fn set_captions_shortcut(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    shortcut: Option<String>,
) -> Result<Registration, String> {
    if window.label() != "main" {
        return Err("Registration unavailable".into());
    }
    set_shortcut(app, shortcut, Action::Captions).await
}

#[tauri::command]
pub async fn set_answer_shortcut(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    shortcut: Option<String>,
) -> Result<Registration, String> {
    if window.label() != "main" {
        return Err("Registration unavailable".into());
    }
    set_shortcut(app, shortcut, Action::Answer).await
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn set_quick_ask_shortcut(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    shortcut: Option<String>,
) -> Result<Registration, String> {
    if window.label() != "main" || !crate::managed_daemon::trusted_window(&window) {
        return Err("Registration unavailable".into());
    }
    set_shortcut(app, shortcut, Action::QuickAsk).await
}

/// Escape for Quick write, for as long as it works beside another app. Belongs on the main thread.
#[cfg(target_os = "macos")]
pub fn take_escape(app: &tauri::AppHandle, on: bool) -> bool {
    bind(
        &app.state::<NativeShortcuts>(),
        Action::Cancel,
        on.then(|| "Escape".into()),
    )
    .active
        == on
}

/// One of the three shortcuts of Quick write (#185).
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn set_quick_write_shortcut(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    action: String,
    shortcut: Option<String>,
) -> Result<Registration, String> {
    if window.label() != "main" || !crate::managed_daemon::trusted_window(&window) {
        return Err("Registration unavailable".into());
    }
    let action = Action::quick_write(&action).ok_or("Registration unavailable")?;
    if shortcut.is_none() {
        crate::quick_write::switched_off(&app);
    }
    set_shortcut(app, shortcut, action).await
}

#[tauri::command]
pub async fn open_quick_capture(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Capture unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(show(&handle));
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn hide_quick_capture(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    if window.label() != WINDOW {
        return Err("Capture unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(hide(&handle));
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
extern "C" {
    fn solum_hide_window(window: *mut std::ffi::c_void);
}
/// The window goes, and the app stays in the menu bar. Events of windows come on the main thread.
fn put_away(window: &tauri::Window) {
    #[cfg(target_os = "macos")]
    if let Ok(native) = window.ns_window() {
        unsafe { solum_hide_window(native) };
        return;
    }
    let _ = window.hide();
}

pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    #[cfg(target_os = "macos")]
    {
        crate::native_timeline::on_event(window, event);
        crate::quick_write::on_event(window, event);
    }
    crate::native_captions::on_event(window, event);
    if window.label() == WINDOW {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = hide(window.app_handle());
        }
    } else if window.label() == "main" {
        // With a tray icon, closing the window hides it so the icon stays reachable. Without one it quits.
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if crate::tray::keeps_running(window.app_handle()) {
                api.prevent_close();
                put_away(window);
            }
        } else if matches!(event, tauri::WindowEvent::Destroyed)
            && !crate::tray::keeps_running(window.app_handle())
        {
            window.app_handle().exit(0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn action_bindings_have_separate_press_and_generation() {
        let owner = NativeShortcuts::default();
        let quick = owner.binding(Action::Quick);
        let timeline = owner.binding(Action::Timeline);
        for (binding, id) in [(quick, 10), (timeline, 20)] {
            let mut state = binding.dispatch.lock().unwrap();
            state.id = id;
            state.active = true;
        }
        let event = |id, state| GlobalHotKeyEvent { id, state };
        assert_eq!(
            quick.change(event(10, HotKeyState::Pressed)),
            Some((0, true))
        );
        assert_eq!(timeline.change(event(10, HotKeyState::Pressed)), None);
        assert_eq!(
            timeline.change(event(20, HotKeyState::Pressed)),
            Some((0, true))
        );
        assert_eq!(quick.change(event(10, HotKeyState::Pressed)), None);
        timeline.dispatch.lock().unwrap().deactivate();
        assert!(!timeline.matches_event(20, 0));
        assert!(quick.matches_event(10, 0));
        assert_eq!(timeline.change(event(20, HotKeyState::Released)), None);
        assert_eq!(
            quick.change(event(10, HotKeyState::Released)),
            Some((0, false))
        );
        assert_eq!(
            quick.change(event(10, HotKeyState::Pressed)),
            Some((0, true))
        );
    }
    #[test]
    fn quick_ask_is_separate_and_never_takes_spotlight() {
        let owner = NativeShortcuts::default();
        let key: HotKey = "Alt+Space".parse().unwrap();
        assert!(!system_reserved(key));
        assert!(system_reserved("CommandOrControl+Space".parse().unwrap()));
        assert!(system_reserved("Control+Space".parse().unwrap()));
        let ask = owner.binding(Action::QuickAsk);
        *ask.key.lock().unwrap() = Some(key);
        assert!(owner
            .others(Action::Timeline)
            .any(|binding| conflicts(Some(key), *binding.key.lock().unwrap())));
        assert!(owner
            .others(Action::Quick)
            .any(|binding| conflicts(Some(key), *binding.key.lock().unwrap())));
    }
    #[test]
    fn captions_and_answer_have_their_own_keys_and_every_action_sees_them() {
        let owner = NativeShortcuts::default();
        let key: HotKey = "CommandOrControl+Shift+L".parse().unwrap();
        *owner.binding(Action::Captions).key.lock().unwrap() = Some(key);
        for action in ACTIONS {
            let taken = owner
                .others(action)
                .any(|binding| conflicts(Some(key), *binding.key.lock().unwrap()));
            assert_eq!(taken, action != Action::Captions);
            assert_eq!(owner.others(action).count(), ACTIONS.len() - 1);
        }
        let answer = owner.binding(Action::Answer);
        {
            let mut state = answer.dispatch.lock().unwrap();
            state.id = 30;
            state.active = true;
        }
        let press = GlobalHotKeyEvent {
            id: 30,
            state: HotKeyState::Pressed,
        };
        assert_eq!(owner.binding(Action::Captions).change(press), None);
        assert_eq!(answer.change(press), Some((0, true)));
        // A key that is held down asks once.
        assert_eq!(answer.change(press), None);
    }
    #[test]
    fn conflicting_key_is_not_owned_twice() {
        let key: HotKey = "CommandOrControl+Shift+Space".parse().unwrap();
        let other: HotKey = "CommandOrControl+Shift+C".parse().unwrap();
        assert!(conflicts(Some(key), Some(key)));
        assert!(!conflicts(Some(key), Some(other)));
        assert!(!conflicts(None, Some(key)));
        assert!(!conflicts(Some(key), None));
    }
    #[test]
    fn presses_once_until_release() {
        let mut dispatch = Dispatch::default();
        assert_eq!(dispatch.change(HotKeyState::Pressed), Some(true));
        assert_eq!(dispatch.change(HotKeyState::Pressed), None);
        assert_eq!(dispatch.change(HotKeyState::Released), Some(false));
        assert_eq!(dispatch.change(HotKeyState::Released), None);
        assert_eq!(dispatch.change(HotKeyState::Pressed), Some(true));
    }
    #[test]
    fn quick_write_has_three_keys_of_its_own_and_only_two_that_are_held() {
        let owner = NativeShortcuts::default();
        let key: HotKey = "Control+Shift+D".parse().unwrap();
        *owner.binding(Action::Dictate).key.lock().unwrap() = Some(key);
        for action in ACTIONS {
            let taken = owner
                .others(action)
                .any(|binding| conflicts(Some(key), *binding.key.lock().unwrap()));
            assert_eq!(taken, action != Action::Dictate, "{action:?}");
        }
        assert_eq!(owner.others(Action::Dictate).count(), ACTIONS.len() - 1);
        let named = ["dictate", "write", "type"].map(|name| Action::quick_write(name).unwrap());
        assert_eq!(named, [Action::Dictate, Action::Write, Action::Type]);
        assert_eq!(named.map(Action::held), [true, true, false]);
        // Escape is taken by Quick write itself, and never by a name from the window.
        for name in ["cancel", "quick", ""] {
            assert_eq!(Action::quick_write(name), None);
        }
        assert!("Escape".parse::<HotKey>().is_ok());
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
    #[test]
    fn draw_and_ask_has_its_own_key_and_never_takes_spotlight() {
        let owner = NativeShortcuts::default();
        let key: HotKey = "Control+Shift+X".parse().unwrap();
        assert!(!system_reserved(key));
        assert!(system_reserved("CommandOrControl+Space".parse().unwrap()));
        *owner.binding(Action::Freeze).key.lock().unwrap() = Some(key);
        for action in ACTIONS {
            let taken = owner
                .others(action)
                .any(|binding| conflicts(Some(key), *binding.key.lock().unwrap()));
            assert_eq!(taken, action != Action::Freeze, "{action:?}");
            assert_eq!(owner.others(action).count(), ACTIONS.len() - 1);
        }
        // It works on a press, not on a hold.
        assert!(!Action::Freeze.held());
        let freeze = owner.binding(Action::Freeze);
        {
            let mut state = freeze.dispatch.lock().unwrap();
            state.id = 40;
            state.active = true;
        }
        let press = GlobalHotKeyEvent {
            id: 40,
            state: HotKeyState::Pressed,
        };
        assert_eq!(freeze.change(press), Some((0, true)));
        assert_eq!(freeze.change(press), None);
        // It is one of the three keys that the window of the Timeline is made ahead for.
        let keys = |owner: &NativeShortcuts| {
            ACTIONS
                .into_iter()
                .filter(|action| action.overlay() && owner.active(*action))
                .collect::<Vec<_>>()
        };
        owner.binding(Action::Quick).dispatch.lock().unwrap().active = true;
        assert_eq!(keys(&owner), [Action::Freeze]);
        owner.binding(Action::Freeze).dispatch.lock().unwrap().deactivate();
        assert!(keys(&owner).is_empty());
    }
}
