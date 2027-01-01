//! Quick write (#185): words at the cursor of another app. The three shortcuts, what is in front of
//! the user, one small window, and one paste.
//!
//! Its window decides what is asked and shown. Here is decided whether anything may be read or
//! inserted, right where that happens: only in the app that was in front when the shortcut was
//! pressed, never while a password field or Secure Event Input is active, and never in Solum itself.
//! `Desk` holds everything that needs a Mac, so that all of this is tested on every system.
use serde::Serialize;

pub const LABEL: &str = "quick-write";
/// In characters, as in packages/core/src/capture/quickWrite.ts.
#[cfg(target_os = "macos")]
const MOST_SELECTED: usize = 12_000;
#[cfg(target_os = "macos")]
const MOST_DRAFT: usize = 2000;
const MOST_WINDOW: usize = 6000;
const MOST_INSERTED: usize = 60_000;
/// How long the other app gets to take a paste before the pasteboard is as it was.
const TAKES_MS: u64 = 600;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Front {
    #[serde(skip)]
    pid: i32,
    id: String,
    name: String,
}
/// Why nothing was read or inserted.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Why {
    /// Solum itself is in front.
    Itself,
    /// macOS does not let Solum use Accessibility.
    Permission,
    /// The grant or the focused field could not be verified.
    Unverified,
    /// A password field, or Secure Event Input of any app.
    Secure,
    /// Another app is in front than before.
    Moved,
    /// What has the focus takes no text.
    NoField,
    /// Command, Control, Option or Shift is still held, and would change what a paste is.
    Keys,
    /// The pasteboard or the paste itself did not work.
    Failed,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Field {
    Unreadable,
    Text,
    Secure,
    Other,
    /// The app does not tell. Many do not, such as some terminals and apps made with Electron.
    Unknown,
}
/// What has the focus, by the names of Accessibility.
fn field(role: &str, subrole: &str) -> Field {
    match (role, subrole) {
        ("AXSecureTextField", _) | (_, "AXSecureTextField") => Field::Secure,
        ("", _) => Field::Unreadable,
        ("AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField", _) => Field::Text,
        // These hold something, and that can be a field that the app does not name.
        (
            "AXApplication" | "AXWindow" | "AXGroup" | "AXSplitGroup" | "AXLayoutArea"
            | "AXUnknown",
            _,
        ) => Field::Unknown,
        _ => Field::Other,
    }
}

/// `Some` means the requested target is outside the grant, or only some apps in the aggregate.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Trust {
    Unknown,
    None,
    Some,
    #[serde(rename = "all")]
    Allowed,
}

impl From<i32> for Trust {
    fn from(value: i32) -> Self {
        // SolumAXTrust.h
        match value {
            0 => Self::None,
            1 => Self::Some,
            2 => Self::Allowed,
            _ => Self::Unknown,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum AccessPane {
    Accessibility,
    Control,
    Override,
}

#[derive(Serialize)]
pub struct QuickWriteAccess {
    scope: Trust,
    pane: AccessPane,
}
impl QuickWriteAccess {
    fn new(scope: i32, pane: i32) -> Self {
        Self {
            scope: scope.into(),
            pane: match pane {
                2 => AccessPane::Override,
                1 => AccessPane::Control,
                _ => AccessPane::Accessibility,
            },
        }
    }
}

/// Everything that needs a Mac.
trait Desk {
    fn own(&self) -> i32;
    fn front(&self) -> Option<Front>;
    fn trust(&self, target: &Front) -> Trust;
    fn secure_input(&self) -> bool;
    fn field(&self, pid: i32) -> Field;
    fn keys_held(&self) -> bool;
    fn activate(&self, pid: i32);
    /// Takes everything on the pasteboard aside and puts the text there.
    fn lend(&self, text: &str) -> bool;
    /// Puts it back, however late, unless somebody has copied something since: that is newer. One step, so nobody comes in between.
    fn give_back(&self);
    fn paste(&self, pid: i32) -> bool;
    /// Takes the place of all that was there, also of what is aside.
    fn copy(&self, text: &str) -> bool;
    fn wait(&self, ms: u64);
}

/// Secure Event Input is available even without any grants.
fn blocked(desk: &impl Desk, target: &Front) -> Option<Why> {
    if target.pid == desk.own() {
        return Some(Why::Itself);
    }
    if desk.secure_input() {
        return Some(Why::Secure);
    }
    match desk.trust(target) {
        Trust::None | Trust::Some => Some(Why::Permission),
        Trust::Unknown => Some(Why::Unverified),
        Trust::Allowed => None,
    }
}

/// Before anything is heard or read.
fn at_press(desk: &impl Desk, front: Option<&Front>) -> Option<Why> {
    let Some(front) = front else {
        return Some(Why::Moved);
    };
    blocked(desk, front).or_else(|| unsafe_field(desk.field(front.pid)))
}

fn unsafe_field(field: Field) -> Option<Why> {
    match field {
        Field::Secure => Some(Why::Secure),
        Field::Unreadable => Some(Why::Unverified),
        _ => None,
    }
}

fn refusal(desk: &impl Desk, target: &Front) -> Option<Why> {
    if let Some(why) = blocked(desk, target) {
        return Some(why);
    }
    if desk.front().as_ref() != Some(target) {
        return Some(Why::Moved);
    }
    let field = desk.field(target.pid);
    unsafe_field(field).or_else(|| (field == Field::Other).then_some(Why::NoField))
}

/// `why` says why it is on the pasteboard and not at the cursor. With `Failed` it is in neither.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Outcome {
    inserted: bool,
    copied: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    why: Option<Why>,
}
fn copied(desk: &impl Desk, text: &str, why: Why) -> Outcome {
    let copied = desk.copy(text);
    if !copied {
        desk.give_back();
    }
    Outcome {
        inserted: false,
        copied,
        why: Some(if copied { why } else { Why::Failed }),
    }
}

fn insert(desk: &impl Desk, target: &Front, text: &str) -> Outcome {
    // From the small window back to where the user was. An app that they have gone to themselves stays in front.
    if blocked(desk, target).is_none() && desk.front().is_some_and(|front| front.pid == desk.own())
    {
        desk.activate(target.pid);
        for _ in 0..40 {
            if desk.front().as_ref() == Some(target) {
                break;
            }
            desk.wait(25);
        }
        // The field gets the focus back a moment after its app.
        desk.wait(80);
    }
    for _ in 0..60 {
        if !desk.keys_held() {
            break;
        }
        desk.wait(25);
    }
    if let Some(why) = refusal(desk, target) {
        return copied(desk, text, why);
    }
    if desk.keys_held() {
        return copied(desk, text, Why::Keys);
    }
    if !desk.lend(text) {
        return copied(desk, text, Why::Failed);
    }
    // A large pasteboard takes a while, so once more, with nothing in between.
    if let Some(why) = refusal(desk, target) {
        return copied(desk, text, why);
    }
    if !desk.paste(target.pid) {
        return copied(desk, text, refusal(desk, target).unwrap_or(Why::Failed));
    }
    desk.wait(TAKES_MS);
    desk.give_back();
    Outcome {
        inserted: true,
        copied: false,
        why: None,
    }
}

/// No control character but a new line and a tab: a terminal would take one for a key.
fn plain(text: &str) -> Option<String> {
    let text: String = text
        .replace("\r\n", "\n")
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect();
    (!text.trim().is_empty() && text.chars().count() <= MOST_INSERTED).then_some(text)
}
/// The last characters of the window in whole lines, because the newest message of a conversation is at its end.
fn window_text(raw: &str) -> String {
    let mut lines: Vec<&str> = Vec::new();
    for line in raw.lines().map(str::trim).filter(|line| !line.is_empty()) {
        // Accessibility often names the same label twice.
        if lines.last() != Some(&line) {
            lines.push(line);
        }
    }
    let mut left = MOST_WINDOW;
    let mut from = lines.len();
    while from > 0 {
        let length = units(lines[from - 1]) + 1;
        if length > left {
            break;
        }
        left -= length;
        from -= 1;
    }
    lines[from..].join("\n")
}
/// As JavaScript counts, which is who gets it.
fn units(text: &str) -> usize {
    text.encode_utf16().count()
}
fn last_units(text: &str, most: usize) -> String {
    let mut left = most;
    let from = text
        .char_indices()
        .rev()
        .take_while(|(_, c)| {
            let fits = c.len_utf16() <= left;
            left = left.saturating_sub(c.len_utf16());
            fits
        })
        .last()
        .map_or(text.len(), |(at, _)| at);
    text[from..].to_owned()
}

/// The little that its window may ask solumd for.
fn may_ask(method: &str, path: &str) -> bool {
    matches!(
        (method, path),
        ("GET", "/api/quick-write")
            | (
                "POST",
                "/api/quick-write" | "/api/quick-write/clean-up" | "/api/quick-write/history"
            )
            | ("POST", "/api/speech" | "/api/speech/language")
    )
}
/// The microphone of its window, which has no focus: only from a press of the user until it is over.
fn may_listen(label: &str, window: &str, working: bool, local: bool) -> bool {
    label == LABEL && window == LABEL && working && local
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    /// Beside the other app, which keeps the keyboard.
    Status,
    /// The field to type in, and the text of a model. Both have the keyboard.
    Field,
    Preview,
    /// Instructions at the edge of the screen beside System Settings.
    Permission,
}
/// In points: the width, the height, and how far from the top of the free part of the screen, as a share of what is left.
fn size(stage: Stage) -> (f64, f64, f64) {
    match stage {
        Stage::Status => (420.0, 184.0, 0.96),
        Stage::Field => (560.0, 236.0, 0.3),
        Stage::Preview => (600.0, 480.0, 0.3),
        Stage::Permission => (380.0, 336.0, 0.15),
    }
}
/// Position and size in pixels, inside the part of the screen that is free.
fn placed(at: (i32, i32), area: (u32, u32), scale: f64, stage: Stage) -> ((i32, i32), (u32, u32)) {
    let scale = if scale.is_finite() {
        scale.max(1.0)
    } else {
        1.0
    };
    let (width, height, down) = size(stage);
    let width = ((width * scale) as u32).min(area.0);
    let height = ((height * scale) as u32).min(area.1);
    let left = if stage == Stage::Permission {
        ((12.0 * scale) as u32).min(area.0 - width)
    } else {
        (area.0 - width) / 2
    };
    let top = (f64::from(area.1 - height) * down) as u32;
    (
        (
            at.0.saturating_add(left as i32),
            at.1.saturating_add(top as i32),
        ),
        (width, height),
    )
}

#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::native_shortcuts::Action;
    use std::{
        ffi::{c_char, c_long, CStr, CString},
        sync::{
            atomic::{AtomicBool, AtomicU64, Ordering},
            mpsc, Arc, Mutex,
        },
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };
    use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    extern "C" {
        fn solum_qw_free(text: *mut c_char);
        fn solum_qw_front(bundle: *mut *mut c_char, name: *mut *mut c_char) -> i32;
        fn solum_qw_activate(pid: i32) -> bool;
        fn solum_qw_trust(bundle: *const c_char) -> i32;
        fn solum_qw_pane() -> i32;
        fn solum_qw_request_legacy_access();
        fn solum_qw_secure_input() -> bool;
        fn solum_qw_keys_held() -> bool;
        fn solum_qw_open_settings(pane: *const c_char) -> bool;
        fn solum_qw_focus(
            pid: i32,
            role: *mut *mut c_char,
            subrole: *mut *mut c_char,
            writable: *mut bool,
        );
        fn solum_qw_selected(
            pid: i32,
            most: c_long,
            selection: *mut *mut c_char,
            most_draft: c_long,
            draft: *mut *mut c_char,
        ) -> bool;
        fn solum_qw_window(pid: i32, most: c_long) -> *mut c_char;
        fn solum_qw_lend(text: *const c_char) -> bool;
        fn solum_qw_give_back();
        fn solum_qw_copy(text: *const c_char) -> bool;
        fn solum_qw_paste(pid: i32) -> bool;
    }
    /// Takes over a text of quick_write.m. Empty for none.
    unsafe fn taken(text: *mut c_char) -> String {
        if text.is_null() {
            return String::new();
        }
        let owned = CStr::from_ptr(text).to_string_lossy().into_owned();
        solum_qw_free(text);
        owned
    }

    /// Runs a step on the main thread. One that nobody waits for any more does not happen later.
    fn on_main<T: Send + 'static>(
        app: &AppHandle,
        step: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let (tx, rx) = mpsc::sync_channel(1);
        let late = Arc::new(AtomicBool::new(false));
        let guard = late.clone();
        app.run_on_main_thread(move || {
            if !guard.load(Ordering::Acquire) {
                let _ = tx.send(step());
            }
        })
        .ok()?;
        let answer = rx.recv_timeout(Duration::from_secs(3));
        if answer.is_err() {
            late.store(true, Ordering::Release);
        }
        answer.ok()
    }
    fn own_pid() -> i32 {
        std::process::id() as i32
    }
    fn front_now() -> Option<Front> {
        let (mut bundle, mut name) = (std::ptr::null_mut(), std::ptr::null_mut());
        let pid = unsafe { solum_qw_front(&mut bundle, &mut name) };
        let (id, name) = unsafe { (taken(bundle), taken(name)) };
        (pid > 0).then_some(Front { pid, id, name })
    }
    fn trust_of(target: &Front) -> Trust {
        let Ok(bundle) = CString::new(target.id.as_str()) else {
            return Trust::Unknown;
        };
        unsafe { solum_qw_trust(bundle.as_ptr()) }.into()
    }
    fn field_of(pid: i32) -> (Field, bool) {
        let (mut role, mut subrole, mut writable) =
            (std::ptr::null_mut(), std::ptr::null_mut(), false);
        unsafe { solum_qw_focus(pid, &mut role, &mut subrole, &mut writable) };
        let (role, subrole) = unsafe { (taken(role), taken(subrole)) };
        (field(&role, &subrole), writable)
    }
    /// The Mac, for a worker. Steps of AppKit go to the main thread.
    struct Mac(AppHandle);
    impl Desk for Mac {
        fn own(&self) -> i32 {
            own_pid()
        }
        fn front(&self) -> Option<Front> {
            on_main(&self.0, front_now).flatten()
        }
        fn trust(&self, target: &Front) -> Trust {
            trust_of(target)
        }
        fn secure_input(&self) -> bool {
            unsafe { solum_qw_secure_input() }
        }
        fn field(&self, pid: i32) -> Field {
            field_of(pid).0
        }
        fn keys_held(&self) -> bool {
            unsafe { solum_qw_keys_held() }
        }
        fn activate(&self, pid: i32) {
            on_main(&self.0, move || unsafe { solum_qw_activate(pid) });
        }
        fn lend(&self, text: &str) -> bool {
            let Ok(text) = CString::new(text) else {
                return false;
            };
            on_main(&self.0, move || unsafe { solum_qw_lend(text.as_ptr()) }) == Some(true)
        }
        fn give_back(&self) {
            // Not `on_main`: a main thread that is busy for three seconds must not cost the user what they had copied.
            let _ = self
                .0
                .run_on_main_thread(|| unsafe { solum_qw_give_back() });
        }
        fn paste(&self, pid: i32) -> bool {
            on_main(&self.0, move || unsafe { solum_qw_paste(pid) }) == Some(true)
        }
        fn copy(&self, text: &str) -> bool {
            let Ok(text) = CString::new(text) else {
                return false;
            };
            on_main(&self.0, move || unsafe { solum_qw_copy(text.as_ptr()) }) == Some(true)
        }
        fn wait(&self, ms: u64) {
            std::thread::sleep(Duration::from_millis(ms));
        }
    }

    /// What happened, in order, until the window takes it: it may still be loading.
    #[derive(Clone, Serialize)]
    pub struct Event {
        action: &'static str,
        down: bool,
        /// Milliseconds, only to compare with each other.
        at: u64,
        ticket: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        app: Option<Front>,
        #[serde(skip_serializing_if = "Option::is_none")]
        why: Option<Why>,
    }
    struct State {
        events: Vec<Event>,
        ticket: u64,
        target: Option<Front>,
        /// From a press until its window is closed again.
        working: bool,
    }
    static STATE: Mutex<State> = Mutex::new(State {
        events: Vec::new(),
        ticket: 0,
        target: None,
        working: false,
    });
    /// Another one after every change of what is on the screen.
    static STEP: AtomicU64 = AtomicU64::new(0);
    static INSERTING: AtomicBool = AtomicBool::new(false);
    fn state() -> std::sync::MutexGuard<'static, State> {
        STATE.lock().unwrap_or_else(|broken| broken.into_inner())
    }

    fn window(app: &AppHandle) -> Result<WebviewWindow, String> {
        if let Some(window) = app.get_webview_window(LABEL) {
            return Ok(window);
        }
        // Not shown before it has something to say.
        let window = WebviewWindowBuilder::new(
            app,
            LABEL,
            WebviewUrl::App("index.html?quickWrite=window".into()),
        )
        .title("Solum Quick write")
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .content_protected(true)
        .visible(false)
        .focused(false)
        // It is told of a key or of new words while it is hidden, which macOS puts to sleep after some minutes.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .build()
        .map_err(|_| "Quick write unavailable")?;
        crate::native_timeline::overlay_spaces(&window)?;
        Ok(window)
    }
    fn tell(app: &AppHandle) {
        if let Some(window) = app.get_webview_window(LABEL) {
            // A fixed event without anything in it. The window comes for the rest.
            let _ = window.eval("window.dispatchEvent(new Event('solum:quick-write'))");
        }
    }

    /// From the one owner of the global shortcuts, on the main thread.
    pub fn shortcut(app: &AppHandle, action: Action, down: bool) {
        let name = match action {
            Action::Dictate => "dictate",
            Action::Write => "write",
            Action::Type => "type",
            _ => "cancel",
        };
        let front = (down && name != "cancel").then(front_now).flatten();
        let handle = app.clone();
        let press = down && name != "cancel";
        {
            let mut state = state();
            // The shortcut is pressed again to end what it has begun, and that is still about the same app.
            let begins = press && !state.working;
            if begins {
                state.ticket += 1;
                state.target = front.clone();
                state.working = true;
                state.events.clear();
            }
            let at = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |since| since.as_millis() as u64);
            // Here and not on a worker, so that nothing is heard before it is known.
            let why = begins.then(|| at_press(&AtPress, front.as_ref())).flatten();
            let ticket = state.ticket;
            let app = if begins { front } else { None };
            state.events.push(Event {
                action: name,
                down,
                at,
                ticket,
                app,
                why,
            });
        }
        if !press {
            if name == "cancel" {
                // At once, also when the window does not answer any more. If it goes on, it takes it again.
                crate::native_shortcuts::take_escape(app, false);
            }
            tell(app);
            return;
        }
        if window(app).is_err() {
            eprintln!("Quick write could not open");
            finish(app, false);
            return;
        }
        crate::native_shortcuts::take_escape(app, true);
        tell(app);
        watch(&handle);
    }
    /// The same Mac on the main thread, where nothing may wait for the main thread.
    struct AtPress;
    impl Desk for AtPress {
        fn own(&self) -> i32 {
            own_pid()
        }
        fn front(&self) -> Option<Front> {
            front_now()
        }
        fn trust(&self, target: &Front) -> Trust {
            trust_of(target)
        }
        fn secure_input(&self) -> bool {
            unsafe { solum_qw_secure_input() }
        }
        fn field(&self, pid: i32) -> Field {
            field_of(pid).0
        }
        fn keys_held(&self) -> bool {
            false
        }
        fn activate(&self, _: i32) {}
        fn lend(&self, _: &str) -> bool {
            false
        }
        fn give_back(&self) {}
        fn paste(&self, _: i32) -> bool {
            false
        }
        fn copy(&self, _: &str) -> bool {
            false
        }
        fn wait(&self, _: u64) {}
    }
    /// Longer than two minutes of speech and the four that a model has, together: neither shows the window anew.
    const SILENT: Duration = Duration::from_secs(420);
    /// A window that says nothing any more gives Escape and the microphone back.
    fn watch(app: &AppHandle) {
        let step = STEP.fetch_add(1, Ordering::AcqRel) + 1;
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(SILENT).await;
            let target = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let shown = target
                    .get_webview_window(LABEL)
                    .is_some_and(|window| window.is_focused().unwrap_or(false));
                if STEP.load(Ordering::Acquire) == step && !shown {
                    finish(&target, false);
                }
            });
        });
    }
    /// Closes the window. With `back`, the app of before gets the keyboard, unless the user has gone elsewhere.
    fn finish(app: &AppHandle, back: bool) {
        STEP.fetch_add(1, Ordering::AcqRel);
        crate::native_shortcuts::take_escape(app, false);
        let target = {
            let mut state = state();
            state.working = false;
            state.events.clear();
            state.target.take()
        };
        let focused = app.get_webview_window(LABEL).is_some_and(|window| {
            let focused = window.is_focused().unwrap_or(false);
            let _ = window.hide();
            focused
        });
        if let Some(target) = target.filter(|_| back && focused) {
            unsafe { solum_qw_activate(target.pid) };
        }
    }
    /// Solum ends, perhaps in the moment in which its text is on the pasteboard. On the main thread.
    pub fn shutdown() {
        unsafe { solum_qw_give_back() };
    }
    /// The user has turned Quick write off, or another workspace is open.
    pub fn switched_off(app: &AppHandle) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if state().working {
                shortcut(&handle, Action::Cancel, true);
            }
        });
    }
    pub fn on_event(window: &tauri::Window, event: &tauri::WindowEvent) {
        if window.label() != LABEL {
            return;
        }
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            shortcut(window.app_handle(), Action::Cancel, true);
        }
    }
    pub fn allows(method: &str, path: &str) -> bool {
        may_ask(method, path)
    }
    pub fn listens(label: &str, window: &str, local: bool) -> bool {
        may_listen(label, window, state().working, local)
    }

    fn own_window(window: &WebviewWindow) -> Result<(), String> {
        if window.label() == LABEL && crate::managed_daemon::trusted_window(window) {
            Ok(())
        } else {
            Err("Quick write unavailable".into())
        }
    }
    fn target(ticket: u64) -> Result<Front, String> {
        let state = state();
        state
            .target
            .clone()
            .filter(|_| state.working && state.ticket == ticket)
            .ok_or_else(|| "Quick write is over".into())
    }

    /// Which app is in front, by its name alone, for the captions of the main window (#15). It asks for no permission.
    #[tauri::command]
    pub async fn app_in_front(
        app: AppHandle,
        window: WebviewWindow,
    ) -> Result<Option<Front>, String> {
        if window.label() != "main" || !crate::managed_daemon::trusted_window(&window) {
            return Err("App in front unavailable".into());
        }
        tauri::async_runtime::spawn_blocking(move || on_main(&app, front_now).flatten())
            .await
            .map_err(|_| "App in front unavailable".into())
    }

    #[tauri::command]
    pub async fn quick_write_events(window: WebviewWindow) -> Result<Vec<Event>, String> {
        own_window(&window)?;
        Ok(std::mem::take(&mut state().events))
    }

    #[derive(Default, Serialize)]
    pub struct Seen {
        selection: String,
        editable: bool,
        draft: String,
        window: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        why: Option<Why>,
    }
    /// What is selected and in the field, and with `around` also what the window of that app shows. Only while it is in front.
    #[tauri::command]
    pub async fn quick_write_read(
        app: AppHandle,
        window: WebviewWindow,
        ticket: u64,
        around: bool,
        check_only: Option<bool>,
    ) -> Result<Seen, String> {
        own_window(&window)?;
        let target = target(ticket)?;
        tauri::async_runtime::spawn_blocking(move || {
            let nothing = |why| Seen {
                why: Some(why),
                ..Seen::default()
            };
            let mac = Mac(app);
            if let Some(why) = blocked(&mac, &target) {
                return nothing(why);
            }
            if mac.front().as_ref() != Some(&target) {
                return nothing(Why::Moved);
            }
            let (kind, writable) = field_of(target.pid);
            if let Some(why) = unsafe_field(kind) {
                return nothing(why);
            }
            // A delayed microphone start must recheck the field without reading its text.
            if check_only == Some(true) {
                return Seen::default();
            }
            let (mut selection, mut draft) = (std::ptr::null_mut(), std::ptr::null_mut());
            let read = unsafe {
                solum_qw_selected(
                    target.pid,
                    MOST_SELECTED as c_long,
                    &mut selection,
                    MOST_DRAFT as c_long,
                    &mut draft,
                )
            };
            let (selection, draft) = unsafe { (taken(selection), taken(draft)) };
            if !read {
                return nothing(blocked(&mac, &target).unwrap_or(Why::Unverified));
            }
            let editable = kind == Field::Text && writable;
            let raw = if around {
                unsafe { taken(solum_qw_window(target.pid, MOST_WINDOW as c_long)) }
            } else {
                String::new()
            };
            // An AX request can outlast the grant or the focus that allowed it.
            if let Some(why) = refusal(&mac, &target).filter(|why| *why != Why::NoField) {
                return nothing(why);
            }
            Seen {
                selection,
                editable,
                draft: if editable {
                    last_units(&draft, MOST_DRAFT)
                } else {
                    String::new()
                },
                window: window_text(&raw),
                why: None,
            }
        })
        .await
        .map_err(|_| "Quick write unavailable".into())
    }

    /// Shows the window for one of its three jobs.
    #[tauri::command]
    pub async fn quick_write_show(
        app: AppHandle,
        window: WebviewWindow,
        ticket: u64,
        stage: Stage,
    ) -> Result<(), String> {
        own_window(&window)?;
        target(ticket)?;
        let handle = app.clone();
        on_main(&app, move || {
            let failed = |_| "Quick write unavailable".to_owned();
            let cursor = handle.cursor_position().map_err(failed)?;
            let monitor = handle
                .monitor_from_point(cursor.x, cursor.y)
                .map_err(failed)?
                .or_else(|| handle.primary_monitor().ok().flatten())
                .ok_or("Quick write unavailable")?;
            let area = monitor.work_area();
            let (position, size) = placed(
                (area.position.x, area.position.y),
                (area.size.width, area.size.height),
                monitor.scale_factor(),
                stage,
            );
            window
                .set_size(tauri::PhysicalSize::new(size.0, size.1))
                .map_err(failed)?;
            window
                .set_position(tauri::PhysicalPosition::new(position.0, position.1))
                .map_err(failed)?;
            if stage == Stage::Status {
                crate::native_timeline::front_without_focus(&window)?;
                crate::native_shortcuts::take_escape(&handle, true);
            } else {
                // It has the keyboard now and takes Escape itself.
                crate::native_shortcuts::take_escape(&handle, false);
                window.show().map_err(failed)?;
                window.set_focus().map_err(failed)?;
            }
            watch(&handle);
            Ok(())
        })
        .unwrap_or_else(|| Err("Quick write unavailable".into()))
    }

    #[tauri::command]
    pub async fn quick_write_insert(
        app: AppHandle,
        window: WebviewWindow,
        ticket: u64,
        text: String,
    ) -> Result<Outcome, String> {
        own_window(&window)?;
        let target = target(ticket)?;
        let text = plain(&text).ok_or("There is no text to insert")?;
        if INSERTING.swap(true, Ordering::AcqRel) {
            return Err("Quick write unavailable".into());
        }
        let began = Instant::now();
        let outcome =
            tauri::async_runtime::spawn_blocking(move || insert(&Mac(app), &target, &text)).await;
        INSERTING.store(false, Ordering::Release);
        outcome.map_err(|_| {
            format!(
                "Quick write stopped after {} ms",
                began.elapsed().as_millis()
            )
        })
    }
    #[tauri::command]
    pub async fn quick_write_copy(
        app: AppHandle,
        window: WebviewWindow,
        text: String,
    ) -> Result<bool, String> {
        own_window(&window)?;
        let text = plain(&text).ok_or("There is no text to copy")?;
        tauri::async_runtime::spawn_blocking(move || Mac(app).copy(&text))
            .await
            .map_err(|_| "Quick write unavailable".into())
    }
    #[tauri::command]
    pub async fn quick_write_close(
        app: AppHandle,
        window: WebviewWindow,
        ticket: u64,
    ) -> Result<(), String> {
        own_window(&window)?;
        let handle = app.clone();
        on_main(&app, move || {
            // One that was over already must not close the next one.
            if state().ticket == ticket {
                finish(&handle, true);
            }
        })
        .ok_or_else(|| "Quick write unavailable".into())
    }

    fn may_look(window: &WebviewWindow) -> bool {
        matches!(window.label(), "main" | LABEL) && crate::managed_daemon::trusted_window(window)
    }
    /// Whether macOS lets Solum use Accessibility. It asks nobody.
    #[tauri::command]
    pub async fn quick_write_accessibility(
        window: WebviewWindow,
    ) -> Result<QuickWriteAccess, String> {
        may_look(&window)
            .then(|| unsafe {
                QuickWriteAccess::new(solum_qw_trust(std::ptr::null()), solum_qw_pane())
            })
            .ok_or_else(|| "Quick write unavailable".into())
    }
    /// Only from a button. Starting with macOS 27.3, the user adds Solum in System Settings.
    #[tauri::command]
    pub async fn quick_write_settings(
        app: AppHandle,
        window: WebviewWindow,
        pane: String,
    ) -> Result<bool, String> {
        let address = match pane.as_str() {
            "accessibility" => c"Privacy_Accessibility",
            "microphone" => c"Privacy_Microphone",
            "speech" => c"Privacy_SpeechRecognition",
            "screen" => c"Privacy_ScreenCapture",
            _ => return Err("Quick write unavailable".into()),
        };
        if !may_look(&window) || !window.is_focused().unwrap_or(false) {
            return Err("Quick write unavailable".into());
        }
        on_main(&app, move || unsafe {
            if pane == "accessibility" {
                solum_qw_request_legacy_access();
            }
            solum_qw_open_settings(address.as_ptr())
        })
        .ok_or_else(|| "Quick write unavailable".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    const SOLUM: i32 = 1;
    fn app(pid: i32) -> Front {
        Front {
            pid,
            id: format!("app.{pid}"),
            name: format!("App {pid}"),
        }
    }
    /// A made-up Mac. `later` happens in the middle of a wait or of the work with the pasteboard.
    struct Fake {
        front: RefCell<Front>,
        trust: Cell<Trust>,
        only: Cell<Option<i32>>,
        secure: Cell<bool>,
        field: Cell<Field>,
        held: Cell<u32>,
        board: RefCell<Vec<String>>,
        count: Cell<i64>,
        /// With the count of the pasteboard after the text was put there.
        lent: RefCell<Option<(i64, Vec<String>)>>,
        typed: RefCell<Vec<(i32, String)>>,
        works: Cell<bool>,
        copies: Cell<bool>,
        later: RefCell<Vec<(&'static str, fn(&Fake))>>,
    }
    impl Fake {
        fn new() -> Self {
            Fake {
                front: RefCell::new(app(7)),
                trust: Cell::new(Trust::Allowed),
                only: Cell::new(None),
                secure: Cell::new(false),
                field: Cell::new(Field::Text),
                held: Cell::new(0),
                board: RefCell::new(vec!["picture".into(), "table".into()]),
                count: Cell::new(40),
                lent: RefCell::new(None),
                typed: RefCell::new(Vec::new()),
                works: Cell::new(true),
                copies: Cell::new(true),
                later: RefCell::new(Vec::new()),
            }
        }
        fn happens(&self, at: &str) {
            let due: Vec<_> = self
                .later
                .borrow()
                .iter()
                .filter(|(when, _)| *when == at)
                .map(|(_, what)| *what)
                .collect();
            self.later.borrow_mut().retain(|(when, _)| *when != at);
            for what in due {
                what(self);
            }
        }
        fn write(&self, items: Vec<String>) -> i64 {
            *self.board.borrow_mut() = items;
            self.count.set(self.count.get() + 1);
            self.count.get()
        }
        fn left(&self) -> (Vec<(i32, String)>, Vec<String>) {
            assert!(
                self.lent.borrow().is_none(),
                "nothing of the pasteboard stays aside"
            );
            (self.typed.borrow().clone(), self.board.borrow().clone())
        }
    }
    impl Desk for Fake {
        fn own(&self) -> i32 {
            SOLUM
        }
        fn front(&self) -> Option<Front> {
            Some(self.front.borrow().clone())
        }
        fn trust(&self, target: &Front) -> Trust {
            if self.only.get().is_some_and(|pid| app(pid).id != target.id) {
                return Trust::Some;
            }
            self.trust.get()
        }
        fn secure_input(&self) -> bool {
            self.secure.get()
        }
        fn field(&self, _: i32) -> Field {
            self.field.get()
        }
        fn keys_held(&self) -> bool {
            let held = self.held.get();
            self.held.set(held.saturating_sub(1));
            held > 0
        }
        fn activate(&self, pid: i32) {
            *self.front.borrow_mut() = app(pid);
        }
        fn lend(&self, text: &str) -> bool {
            if !self.works.get() {
                return false;
            }
            let items = self.board.borrow().clone();
            let count = self.write(vec![text.into()]);
            *self.lent.borrow_mut() = Some((count, items));
            self.happens("lend");
            true
        }
        fn give_back(&self) {
            let Some((count, items)) = self.lent.borrow_mut().take() else {
                return;
            };
            if self.count.get() == count {
                self.write(items);
            }
        }
        fn paste(&self, pid: i32) -> bool {
            assert_eq!(pid, self.front.borrow().pid);
            let text = self.board.borrow().join("");
            self.typed
                .borrow_mut()
                .push((self.front.borrow().pid, text));
            true
        }
        fn copy(&self, text: &str) -> bool {
            if !self.copies.get() {
                return false;
            }
            self.lent.borrow_mut().take();
            self.write(vec![text.into()]);
            true
        }
        fn wait(&self, ms: u64) {
            if ms == TAKES_MS {
                self.happens("paste");
            }
        }
    }
    fn before() -> Vec<String> {
        vec!["picture".into(), "table".into()]
    }
    const INSERTED: Outcome = Outcome {
        inserted: true,
        copied: false,
        why: None,
    };
    fn only_copied(why: Why) -> Outcome {
        Outcome {
            inserted: false,
            copied: true,
            why: Some(why),
        }
    }

    #[test]
    fn pastes_once_and_puts_all_of_the_pasteboard_back() {
        let mac = Fake::new();
        assert_eq!(insert(&mac, &app(7), "Hello"), INSERTED);
        assert_eq!(mac.left(), (vec![(7, "Hello".into())], before()));
        // From its own window, the app of before comes to the front first, and held keys are waited for.
        let mac = Fake::new();
        *mac.front.borrow_mut() = app(SOLUM);
        mac.held.set(5);
        assert_eq!(insert(&mac, &app(7), "Hello"), INSERTED);
        assert_eq!(mac.left().0, vec![(7, "Hello".into())]);
        // An app that tells nothing is not a password field, because that switches Secure Event Input on.
        let mac = Fake::new();
        mac.field.set(Field::Unknown);
        assert_eq!(insert(&mac, &app(7), "Hello"), INSERTED);
    }
    #[test]
    fn leaves_what_somebody_has_copied_meanwhile() {
        let mac = Fake::new();
        mac.later.borrow_mut().push(("paste", |mac| {
            mac.write(vec!["newer".into()]);
        }));
        assert_eq!(insert(&mac, &app(7), "Hello"), INSERTED);
        assert_eq!(mac.left().1, vec!["newer".to_owned()]);
    }
    #[test]
    fn puts_everything_back_when_the_text_cannot_even_be_copied() {
        let mac = Fake::new();
        mac.copies.set(false);
        mac.later
            .borrow_mut()
            .push(("lend", |mac| *mac.front.borrow_mut() = app(8)));
        let nowhere = Outcome {
            inserted: false,
            copied: false,
            why: Some(Why::Failed),
        };
        assert_eq!(insert(&mac, &app(7), "Hello"), nowhere);
        assert_eq!(mac.left(), (vec![], before()));
    }
    #[test]
    fn copies_and_types_nothing_where_it_may_not() {
        let cases: [(Why, fn(&Fake)); 9] = [
            (Why::Moved, |mac| *mac.front.borrow_mut() = app(8)),
            (Why::Secure, |mac| mac.secure.set(true)),
            (Why::Secure, |mac| mac.field.set(Field::Secure)),
            (Why::NoField, |mac| mac.field.set(Field::Other)),
            (Why::Permission, |mac| mac.trust.set(Trust::None)),
            (Why::Permission, |mac| mac.only.set(Some(8))),
            (Why::Unverified, |mac| mac.field.set(Field::Unreadable)),
            (Why::Unverified, |mac| mac.trust.set(Trust::Unknown)),
            (Why::Keys, |mac| mac.held.set(1000)),
        ];
        for (why, make) in cases {
            let mac = Fake::new();
            make(&mac);
            assert_eq!(insert(&mac, &app(7), "Hello"), only_copied(why));
            assert_eq!(mac.left(), (vec![], vec!["Hello".to_owned()]), "{why:?}");
            // The same when it only becomes so while the pasteboard is being read.
            if why != Why::Keys {
                let mac = Fake::new();
                mac.later.borrow_mut().push(("lend", make));
                assert_eq!(insert(&mac, &app(7), "Hello"), only_copied(why));
                assert_eq!(
                    mac.left(),
                    (vec![], vec!["Hello".to_owned()]),
                    "{why:?} later"
                );
            }
        }
        // Never into Solum, whose fields can be an approval or a password.
        let mac = Fake::new();
        *mac.front.borrow_mut() = app(SOLUM);
        assert_eq!(insert(&mac, &app(SOLUM), "Hello"), only_copied(Why::Itself));
        assert!(mac.left().0.is_empty());
        let mac = Fake::new();
        mac.works.set(false);
        assert_eq!(insert(&mac, &app(7), "Hello"), only_copied(Why::Failed));
        assert!(mac.left().0.is_empty());
    }
    #[test]
    fn reports_the_scope_and_settings_pane_without_assuming_an_unknown_grant() {
        for (value, scope) in [
            (-1, "unknown"),
            (0, "none"),
            (1, "some"),
            (2, "all"),
            (42, "unknown"),
        ] {
            for (version, pane) in [(0, "accessibility"), (1, "control"), (2, "override")] {
                assert_eq!(
                    serde_json::to_value(QuickWriteAccess::new(value, version)).unwrap(),
                    serde_json::json!({ "scope": scope, "pane": pane })
                );
            }
        }
    }

    #[test]
    fn only_works_in_the_app_that_was_allowed() {
        let mac = Fake::new();
        mac.only.set(Some(7));
        assert_eq!(at_press(&mac, Some(&app(7))), None);
        assert_eq!(insert(&mac, &app(7), "Allowed"), INSERTED);
        *mac.front.borrow_mut() = app(8);
        assert_eq!(at_press(&mac, Some(&app(8))), Some(Why::Permission));
        assert_eq!(
            insert(&mac, &app(8), "Denied"),
            only_copied(Why::Permission)
        );
        assert_eq!(
            mac.left(),
            (vec![(7, "Allowed".to_owned())], vec!["Denied".to_owned()])
        );
        mac.field.set(Field::Unreadable);
        assert_eq!(at_press(&mac, Some(&app(7))), Some(Why::Unverified));
        mac.field.set(Field::Secure);
        assert_eq!(at_press(&mac, Some(&app(7))), Some(Why::Secure));
        mac.secure.set(true);
        assert_eq!(at_press(&mac, Some(&app(8))), Some(Why::Secure));
    }

    #[test]
    fn says_at_the_press_why_it_does_nothing() {
        let mac = Fake::new();
        assert_eq!(at_press(&mac, Some(&app(7))), None);
        assert_eq!(at_press(&mac, None), Some(Why::Moved));
        assert_eq!(at_press(&mac, Some(&app(SOLUM))), Some(Why::Itself));
        mac.field.set(Field::Secure);
        assert_eq!(at_press(&mac, Some(&app(7))), Some(Why::Secure));
        // Known without the permission, so nothing is heard for a password then either.
        mac.trust.set(Trust::None);
        assert_eq!(at_press(&mac, Some(&app(7))), Some(Why::Permission));
        mac.secure.set(true);
        assert_eq!(at_press(&mac, Some(&app(7))), Some(Why::Secure));
    }
    #[test]
    fn knows_a_field_by_its_role() {
        for role in ["AXTextField", "AXTextArea", "AXComboBox"] {
            assert_eq!(field(role, ""), Field::Text);
            assert_eq!(field(role, "AXSecureTextField"), Field::Secure);
        }
        for role in ["AXButton", "AXWebArea", "AXRow", "AXTable", "AXStaticText"] {
            assert_eq!(field(role, ""), Field::Other);
        }
        assert_eq!(field("", ""), Field::Unreadable);
        assert_eq!(field("AXSecureTextField", ""), Field::Secure);
        for role in ["AXWindow", "AXGroup"] {
            assert_eq!(field(role, ""), Field::Unknown);
        }
    }
    #[test]
    fn keeps_the_end_of_a_long_window_and_plain_text_only() {
        assert_eq!(window_text(" Ana \n\nAna\nHi\n  \nAna"), "Ana\nHi\nAna");
        let long = (0..2000)
            .map(|n| format!("line {n}"))
            .collect::<Vec<_>>()
            .join("\n");
        let kept = window_text(&long);
        assert!(
            units(&kept) <= MOST_WINDOW && kept.ends_with("line 1999") && kept.starts_with("line ")
        );
        assert_eq!(window_text(&"a".repeat(MOST_WINDOW + 1)), "");
        assert_eq!(last_units("가나다😀", 3), "다😀");
        assert_eq!(last_units("가나", 9), "가나");
        assert_eq!(last_units("😀", 1), "");
        assert_eq!(
            plain("a\r\nb\u{1b}[31m\u{7}\tc").as_deref(),
            Some("a\nb[31m\tc")
        );
        assert_eq!(plain(" \n"), None);
        assert_eq!(plain(&"a".repeat(MOST_INSERTED + 1)), None);
    }
    #[test]
    fn its_window_asks_for_little_and_listens_only_while_it_works() {
        for (method, path) in [
            ("GET", "/api/quick-write"),
            ("POST", "/api/quick-write"),
            ("POST", "/api/quick-write/history"),
            ("POST", "/api/speech"),
        ] {
            assert!(may_ask(method, path), "{method} {path}");
        }
        for (method, path) in [
            ("GET", "/api/bootstrap"),
            ("DELETE", "/api/quick-write/history"),
            ("GET", "/api/quick-write/history"),
            ("PATCH", "/api/settings"),
            ("POST", "/api/quick-write?x=1"),
            ("POST", "/api/chat"),
        ] {
            assert!(!may_ask(method, path), "{method} {path}");
        }
        assert!(may_listen(LABEL, LABEL, true, true));
        for (label, window, working, local) in [
            ("main", LABEL, true, true),
            (LABEL, "main", true, true),
            (LABEL, LABEL, false, true),
            (LABEL, LABEL, true, false),
        ] {
            assert!(!may_listen(label, window, working, local));
        }
    }
    #[test]
    fn each_stage_fits_into_the_free_part_of_the_screen() {
        assert_eq!(
            placed((0, 25), (1440, 800), 1.0, Stage::Preview),
            ((420, 121), (600, 480))
        );
        assert_eq!(
            placed((-1920, 48), (1840, 1000), 2.0, Stage::Status),
            ((-1420, 654), (840, 368))
        );
        assert_eq!(
            placed((0, 25), (1440, 800), 1.0, Stage::Permission),
            ((12, 94), (380, 336))
        );
        assert_eq!(
            placed((0, 0), (320, 200), f64::NAN, Stage::Permission),
            ((0, 0), (320, 200))
        );
        assert_eq!(
            placed((0, 0), (320, 200), f64::NAN, Stage::Preview),
            ((0, 0), (320, 200))
        );
    }
}
