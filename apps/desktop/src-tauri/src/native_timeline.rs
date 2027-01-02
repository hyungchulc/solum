// Native overlay policy adapted from Reprise MemoryOverlayController.swift
// (MIT, Copyright (c) 2026 hyungchulc, ac7fc332). See docs/native-timeline.md.
use std::{
    cell::{Cell, RefCell},
    ffi::{c_char, c_void},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::{Duration, Instant},
};
use tauri::{
    Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use crate::timeline_dock::Dock;

pub const LABEL: &str = "native-timeline";
struct Presentation {
    next: AtomicU64,
    shell: AtomicU64,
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
            shell: AtomicU64::new(0),
            current: AtomicU64::new(0),
            pending: AtomicU64::new(0),
            closing: AtomicU64::new(0),
            notified: AtomicU64::new(0),
            mode: AtomicU64::new(0),
            switch_to: AtomicU64::new(0),
        }
    }
    #[cfg(test)]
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
    fn opening(&self, shell: u64) -> Option<u64> {
        let g = self.current.load(Ordering::Acquire);
        (g != 0 && shell != 0 && self.shell.load(Ordering::Acquire) == shell).then_some(g)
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
    fn notify_once(&self, g: u64, ticket: u64) -> bool {
        self.closing(g, ticket) && self.notified.swap(ticket, Ordering::AcqRel) != ticket
    }
    fn mode(&self) -> Mode {
        match self.mode.load(Ordering::Acquire) {
            value if value == Mode::QuickAsk as u64 => Mode::QuickAsk,
            value if value == Mode::Freeze as u64 => Mode::Freeze,
            _ => Mode::Timeline,
        }
    }
    fn toggle(&self, mode: Mode, pressed: Instant, shown: Option<Instant>) -> Toggle {
        if self.current.load(Ordering::Acquire) == 0
            || self.mode() != mode
            || self.closing.load(Ordering::Acquire) != 0
        {
            Toggle::Open
        } else if self.pending.load(Ordering::Acquire) != 0 || shown.is_none_or(|at| pressed <= at)
        {
            // A keypress can wait in the AppKit queue behind the first paint.
            Toggle::Ignore
        } else {
            Toggle::Close
        }
    }
    fn switch(&self, mode: Mode) {
        self.switch_to.store(mode as u64, Ordering::Release);
    }
    fn take_switch(&self) -> Option<Mode> {
        match self.switch_to.swap(0, Ordering::AcqRel) {
            1 => Some(Mode::Timeline),
            2 => Some(Mode::QuickAsk),
            3 => Some(Mode::Freeze),
            _ => None,
        }
    }
    /// A shell of its own for a window that nobody has asked for yet. None while there is a window, or an opening makes one.
    fn ahead(&self, window: bool) -> Option<u64> {
        if window || self.current.load(Ordering::Acquire) != 0 {
            return None;
        }
        let shell = self.next.fetch_add(1, Ordering::AcqRel) + 1;
        self.shell.store(shell, Ordering::Release);
        Some(shell)
    }
    fn discard_shell(&self) {
        self.invalidate();
        self.shell.store(0, Ordering::Release);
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
    /// The same overlay, to draw on a picture of the screen and ask (#954).
    Freeze = 3,
}
impl Mode {
    /// The screen stays in sight, as it is, until there is a picture of exactly that.
    fn over_the_screen(self) -> bool {
        self == Mode::Freeze
    }
}
#[derive(Debug, PartialEq, Eq)]
enum Toggle {
    Open,
    Ignore,
    Close,
}
static PRESENTATION: Presentation = Presentation::new();
fn shell(window: &WebviewWindow) -> Option<u64> {
    window
        .url()
        .ok()?
        .query_pairs()
        .find(|(key, _)| key == "generation")?
        .1
        .parse()
        .ok()
}
fn generation(window: &WebviewWindow) -> Option<u64> {
    PRESENTATION.opening(shell(window)?)
}
pub fn current_opening(opening: Option<u64>) -> bool {
    opening.is_some_and(|g| PRESENTATION.owns(g))
}
pub fn owns(window: &WebviewWindow) -> bool {
    window.label() == LABEL && generation(window).is_some_and(|g| PRESENTATION.owns(g))
}
/// On the screen for the person now, and not opening or closing.
pub fn presented(window: &WebviewWindow) -> bool {
    owns(window) && !preparing(window) && !closing(window) && window.is_visible().unwrap_or(false)
}
/// Main thread, as a native question about something in this window is put: one of Solum, or of macOS about the
/// microphone. The question takes the focus, and losing it would close the window behind it. Whatever takes the focus
/// after the question closes it as usual.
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
/// Whether this opening needs a picture of the screen before it can be shown.
pub fn over_the_screen() -> bool {
    PRESENTATION.mode().over_the_screen()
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
const CLEAR: tauri::window::Color = tauri::window::Color(0, 0, 0, 0);

thread_local! {
    static FOCUSED: Cell<bool> = const { Cell::new(false) };
    static STARTED: Cell<Option<Instant>> = const { Cell::new(None) };
    static SHOWN: Cell<Option<Instant>> = const { Cell::new(None) };
    static CLOSING_REASON: Cell<Option<&'static str>> = const { Cell::new(None) };
    static APP: RefCell<Option<tauri::AppHandle>> = const { RefCell::new(None) };
    /// Main thread only, like every NSApp call here.
    static DOCK: RefCell<DockOnMain> = const { RefCell::new(DockOnMain(Dock::new())) };
}
/// The Dock state kept for the main thread. If the thread ends through a panic
/// that unwinds out of it, the options are put back there too; a process that
/// dies in any other way leaves nothing behind, as macOS drops them with it.
struct DockOnMain(Dock);
impl std::ops::Deref for DockOnMain {
    type Target = Dock;
    fn deref(&self) -> &Dock {
        &self.0
    }
}
impl std::ops::DerefMut for DockOnMain {
    fn deref_mut(&mut self) -> &mut Dock {
        &mut self.0
    }
}
impl Drop for DockOnMain {
    fn drop(&mut self) {
        if let Some(previous) = self.0.previous() {
            unsafe { solum_set_presentation_options(previous) };
        }
    }
}
extern "C" {
    fn solum_timeline_page(window: *mut c_void, page: i32) -> bool;
    fn solum_watch_timeline_privacy(clear: extern "C" fn());
    fn solum_presentation_options() -> u64;
    fn solum_set_presentation_options(options: u64) -> bool;
    fn solum_app_is_active() -> bool;
    fn solum_watch_timeline_activation(changed: extern "C" fn(bool));
}

/// How much of the page can be seen, and pressed.
#[derive(Clone, Copy)]
#[repr(i32)]
enum Page {
    Covered,
    /// Nor is there anything in its place.
    Unseen,
    Seen,
}
/// Goes by the background of the window, so that is set first.
fn page(window: &WebviewWindow, page: Page) -> Result<(), String> {
    let ns = window.ns_window().map_err(|_| "Timeline unavailable")?;
    if unsafe { solum_timeline_page(ns, page as i32) } {
        Ok(())
    } else {
        Err("Timeline unavailable".into())
    }
}

pub fn setup(app: &tauri::AppHandle) {
    extern "C" fn clear() {
        APP.with(|slot| {
            if let Some(app) = slot.borrow().as_ref() {
                invalidate(app, "session");
            }
        });
    }
    // Solum came forward again with the Timeline still up: hide the Dock anew.
    // It went behind another app or a system dialog: the Dock comes back.
    extern "C" fn activated(active: bool) {
        if !active {
            release_dock();
            return;
        }
        let app = APP.with(|slot| slot.borrow().clone());
        if let Some(app) = app {
            if let Some(window) = app.get_webview_window(LABEL) {
                engage_dock(&window);
            }
        }
    }
    APP.with(|slot| *slot.borrow_mut() = Some(app.clone()));
    unsafe {
        solum_watch_timeline_privacy(clear);
        solum_watch_timeline_activation(activated);
    }
}

/// The window of the system in which somebody picks a file for the question has the keys only until that is done.
fn picks_a_file() -> bool {
    // On the main thread, like every event of a window.
    unsafe {
        let call: unsafe extern "C" fn(Obj, Obj) -> Obj = std::mem::transmute(objc_msgSend as *const ());
        let app = call(
            objc_getClass(b"NSApplication\0".as_ptr().cast()),
            sel_registerName(b"sharedApplication\0".as_ptr().cast()),
        );
        !call(app, sel_registerName(b"modalWindow\0".as_ptr().cast())).is_null()
    }
}
fn ignore_blur(shown: Option<Instant>, now: Instant) -> bool {
    shown.is_none_or(|at| now.duration_since(at) < Duration::from_millis(500))
}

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
        let app = frontmost();
        // Switching between the two overlays must keep the previous external app.
        if app.is_null() || pid(app) == std::process::id() as i32 {
            return;
        }
        let old = slot.replace(objc_retain(app));
        if !old.is_null() {
            objc_release(old);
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

/// Hides the Dock while the Timeline — never Quick Ask — is the window on the
/// screen for the person now and Solum is active, as Reprise does with
/// `NSApp.presentationOptions`. The menu bar stays. Main thread only.
fn engage_dock(window: &WebviewWindow) {
    let active = unsafe { solum_app_is_active() };
    if !crate::timeline_dock::hides_dock(
        PRESENTATION.mode() == Mode::Timeline,
        presented(window),
        active,
    ) {
        return;
    }
    let current = unsafe { solum_presentation_options() };
    let hidden = DOCK.with(|dock| dock.borrow_mut().hide(current));
    if let Some(hidden) = hidden {
        let set = unsafe { solum_set_presentation_options(hidden) };
        if !set {
            eprintln!("Timeline Dock could not be hidden");
        }
    }
}

/// Puts back the presentation options Solum had before it hid the Dock. Safe
/// from every path that ends the window, and does nothing when Solum is not
/// the one that hid it.
fn release_dock() {
    let previous = DOCK.with(|dock| dock.borrow().previous());
    if let Some(previous) = previous {
        let set = unsafe { solum_set_presentation_options(previous) };
        if set {
            DOCK.with(|dock| dock.borrow_mut().restored());
        }
    }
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

/// What the menu bar and the Dock take of a display at each edge, in points of the page. The Timeline needs only the
/// menu bar: the Dock is hidden while it is on the screen.
#[derive(Debug, Default, PartialEq, Eq)]
struct Edges {
    top: u32,
    right: u32,
    bottom: u32,
    left: u32,
}
fn edges(
    (position, size): (PhysicalPosition<i32>, PhysicalSize<u32>),
    (area, room): (PhysicalPosition<i32>, PhysicalSize<u32>),
    scale: f64,
) -> Edges {
    let points =
        |pixels: i64| ((pixels.max(0) as f64 / scale.max(1.0)).ceil() as u32).min(300);
    let (left, top) = (
        i64::from(area.x) - i64::from(position.x),
        i64::from(area.y) - i64::from(position.y),
    );
    Edges {
        top: points(top),
        right: points(i64::from(size.width) - left - i64::from(room.width)),
        bottom: points(i64::from(size.height) - top - i64::from(room.height)),
        left: points(left),
    }
}
/// The middle of a display in points, which is how the helper for pictures of the screen names one.
fn middle(position: PhysicalPosition<i32>, size: PhysicalSize<u32>, scale: f64) -> (f64, f64) {
    let scale = scale.max(1.0);
    (
        (f64::from(position.x) + f64::from(size.width) / 2.0) / scale,
        (f64::from(position.y) + f64::from(size.height) / 2.0) / scale,
    )
}
/// The canonical conversation lives in the daemon, not in a window mailbox.
/// Expanding only changes presentation/focus; it carries no prompt, session,
/// excerpts or submission request. The main webview reads its own current state.
#[tauri::command]
pub async fn expand_timeline_home(
    app: tauri::AppHandle,
    window: WebviewWindow,
    workspace_key: String,
    opening: u64,
    max_gap_ms: u32,
) -> Result<(), String> {
    if !PRESENTATION.owns(opening)
        || !presented(&window)
        || !window.is_visible().unwrap_or(false)
        || !crate::managed_daemon::trusted_window(&window)
        || !crate::managed_daemon::verify_timeline_workspace(&app, &workspace_key).await
    {
        return Err("Timeline unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| {
            if !PRESENTATION.owns(opening)
                || !presented(&window)
                || !crate::managed_daemon::timeline_ready(&handle)
            {
                return Err("Timeline unavailable".into());
            }
            let main = handle
                .get_webview_window("main")
                .ok_or("Timeline unavailable")?;
            if !crate::managed_daemon::trusted_window(&main) {
                return Err("Timeline unavailable".into());
            }
            let _ = main.emit_to("main", "solum:timeline-draft-synced", ());
            park(&handle, false, false, "expand", max_gap_ms)?;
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
fn notice(app: &tauri::AppHandle, mode: Mode, timeout: bool) {
    if let Some(main) = app
        .get_webview_window("main")
        .filter(crate::managed_daemon::trusted_window)
    {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
        let _ = main.eval(format!(
            "window.dispatchEvent(new CustomEvent('solum:timeline-failed',{{detail:{{quickAsk:{},freeze:{},timeout:{timeout}}}}}))",
            mode == Mode::QuickAsk,
            mode == Mode::Freeze
        ));
    }
}

pub fn show(app: &tauri::AppHandle) -> Result<(), String> {
    show_mode(app, Mode::Timeline)
}
pub fn show_freeze(app: &tauri::AppHandle) -> Result<(), String> {
    show_mode(app, Mode::Freeze)
}

fn show_mode(app: &tauri::AppHandle, mode: Mode) -> Result<(), String> {
    let result = open(app, mode, Instant::now());
    if result.is_err() {
        notice(app, mode, false);
    }
    result
}

fn open(app: &tauri::AppHandle, mode: Mode, started: Instant) -> Result<(), String> {
    if !crate::managed_daemon::timeline_ready(app) {
        return Err("Timeline unavailable".into());
    }
    let existing = app.get_webview_window(LABEL);
    if let Some(window) = &existing {
        if closing(window) {
            // Complete the bounded draft flush, then mount a fresh reader.
            PRESENTATION.switch(mode);
            return Ok(());
        }
        if PRESENTATION.current.load(Ordering::Acquire) != 0 {
            if PRESENTATION.mode() == mode {
                return if preparing(window) {
                    Ok(())
                } else {
                    window
                        .set_focus()
                        .map_err(|_| "Timeline unavailable".into())
                };
            }
            if !preparing(window) {
                PRESENTATION.switch(mode);
                return request_close(app, false, "switch");
            }
            // A page which never reached ready might not yet have listeners.
            // Defer the requested mode until this handshake completes.
            PRESENTATION.switch(mode);
            return Ok(());
        }
        if shell(window) != Some(PRESENTATION.shell.load(Ordering::Acquire)) {
            return Err("Timeline unavailable".into());
        }
    }
    STARTED.with(|slot| slot.set(Some(started)));
    let monitor = crate::displays::under_pointer(app).ok_or("Timeline unavailable")?;
    let (display, area) = ((*monitor.position(), *monitor.size()), monitor.work_area());
    let scale = monitor.scale_factor();
    let edges = if mode == Mode::QuickAsk {
        Edges::default()
    } else {
        edges(display, (area.position, area.size), scale)
    };
    let (x, y) = middle(display.0, display.1, scale);
    let opening = PRESENTATION.begin_mode(mode);
    let query = format!(
        "timeline=window&quickAsk={}&freeze={}&top={}&right={}&bottom={}&left={}&at={x},{y}&global={}&generation={}",
        u8::from(mode == Mode::QuickAsk),
        u8::from(mode == Mode::Freeze),
        edges.top,
        edges.right,
        edges.bottom,
        edges.left,
        u8::from(crate::native_shortcuts::timeline_registered(app)),
        opening
    );
    FOCUSED.with(|v| v.set(false));
    let result = (|| -> Result<(), String> {
        let title = if mode == Mode::QuickAsk {
            "Solum Quick Ask"
        } else {
            "Solum Timeline"
        };
        let warm = existing.is_some();
        let window = if let Some(window) = existing {
            window
                .set_title(title)
                .map_err(|_| "Timeline unavailable")?;
            window
        } else {
            PRESENTATION.shell.store(opening, Ordering::Release);
            build(app, title, &query)?
        };
        let over = mode.over_the_screen();
        window
            .set_background_color(Some(if over { CLEAR } else { background(theme(app)) }))
            .map_err(|_| "Timeline unavailable")?;
        page(&window, if over { Page::Unseen } else { Page::Covered })?;
        let (position, size) = if mode == Mode::QuickAsk {
            compact_geometry(area.position, area.size, scale)
        } else {
            display
        };
        crate::displays::place(&window, scale, position, size)
            .map_err(|_| "Timeline unavailable")?;
        remember_previous();
        if over {
            // The app that is asked about keeps the keyboard until then, so that its picture shows it in front.
            front_without_focus(&window)?;
        } else {
            window.show().map_err(|_| "Timeline unavailable")?;
            window.set_focus().map_err(|_| "Timeline unavailable")?;
        }
        if warm {
            // Only numeric geometry and flags assembled above enter this script. A page that was made a moment ago may
            // not listen yet, and finds it when it begins.
            window.eval(format!("window.solumOpening='{query}';window.dispatchEvent(new CustomEvent('solum:timeline-open',{{detail:'{query}'}}))"))
                    .map_err(|_| "Timeline unavailable")?;
        }
        Ok::<(), String>(())
    })();
    if result.is_err() {
        invalidate(app, "open-error");
    } else {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(3)).await;
            let target = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if PRESENTATION.preparing(opening) {
                    let failed = PRESENTATION.take_switch().unwrap_or(mode);
                    invalidate(&target, "timeout");
                    notice(&target, failed, true);
                }
            });
        });
    }
    result
}

fn theme(app: &tauri::AppHandle) -> OverlayTheme {
    let main = app.get_webview_window("main");
    match main.and_then(|window| window.theme().ok()) {
        Some(tauri::Theme::Dark) => OverlayTheme::Dark,
        _ => OverlayTheme::Light,
    }
}
fn build(app: &tauri::AppHandle, title: &str, query: &str) -> Result<WebviewWindow, String> {
    let window = WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App(format!("index.html?{query}").into()),
    )
    .title(title)
    .decorations(false)
    .resizable(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .content_protected(true)
    .background_color(background(theme(app)))
    .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
    // Files are dropped on the page itself.
    .disable_drag_drop_handler()
    .visible(false)
    .focused(false)
    .build()
    .map_err(|_| "Timeline unavailable")?;
    overlay_spaces(&window)?;
    Ok(window)
}

/// Long enough after the start, or after the last window went, that nothing else is being opened.
const AHEAD: Duration = Duration::from_secs(5);
static PLANNED: AtomicBool = AtomicBool::new(false);
/// Makes the hidden window some seconds from now, so that the first opening finds it as warm as every later one does (#940).
/// Its page asks for nothing until then. Only while there is a key for one of its openings, and Setup gives none.
pub fn plan_ahead(app: &tauri::AppHandle) {
    if tauri::is_dev() || PLANNED.swap(true, Ordering::AcqRel) {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(AHEAD).await;
        let target = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            PLANNED.store(false, Ordering::Release);
            if !crate::native_shortcuts::opens_overlay(&target) {
                return;
            }
            if !crate::managed_daemon::timeline_ready(&target) {
                return plan_ahead(&target);
            }
            let Some(shell) = PRESENTATION.ahead(target.get_webview_window(LABEL).is_some()) else {
                return;
            };
            let query = format!("timeline=window&ahead=1&generation={shell}");
            if build(&target, "Solum", &query).is_err() {
                eprintln!("overlay could not be made ahead");
                invalidate(&target, "ahead-error");
            }
        });
    });
}

fn log_close(reason: &str, max_gap_ms: u32) {
    let reason = CLOSING_REASON.with(|slot| slot.take()).unwrap_or(reason);
    let shown = SHOWN.with(|slot| slot.take());
    if let Some(at) = STARTED.with(|slot| slot.take()) {
        eprintln!(
            "overlay {:?} close reason={reason} elapsed_ms={} visible_ms={} max_frame_gap_ms={max_gap_ms}",
            PRESENTATION.mode(),
            at.elapsed().as_millis(),
            shown.map_or(0, |s| s.elapsed().as_millis())
        );
    }
}

pub fn invalidate(app: &tauri::AppHandle, reason: &str) {
    log_close(reason, 0);
    release_dock();
    PRESENTATION.discard_shell();
    FOCUSED.with(|v| v.set(false));
    crate::quick_ask_apps::clear();
    crate::managed_daemon::cancel_timeline(app);
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
        let _ = window.destroy();
    }
    forget_previous(false);
    plan_ahead(app);
}

fn park(
    app: &tauri::AppHandle,
    restore: bool,
    keep_draft: bool,
    reason: &str,
    max_gap_ms: u32,
) -> Result<(), String> {
    release_dock();
    let opening = PRESENTATION.current.load(Ordering::Acquire);
    if opening == 0 {
        return Ok(());
    }
    log_close(reason, max_gap_ms);
    PRESENTATION.invalidate();
    FOCUSED.with(|v| v.set(false));
    crate::quick_ask_apps::clear();
    crate::managed_daemon::cancel_timeline(app);
    if let Some(window) = app.get_webview_window(LABEL) {
        let park = format!(
            "window.dispatchEvent(new CustomEvent('solum:timeline-park',{{detail:{{opening:{opening},keepDraft:{keep_draft}}}}}))"
        );
        if window.hide().is_err()
            || page(&window, Page::Covered).is_err()
            || window.eval(park).is_err()
        {
            invalidate(app, "park-error");
            return Err("Timeline unavailable".into());
        }
    }
    if reason != "switch" {
        forget_previous(restore);
    }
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
fn request_close(
    app: &tauri::AppHandle,
    restore: bool,
    reason: &'static str,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    if !owns(&window) {
        return Ok(());
    }
    if preparing(&window) {
        invalidate(app, reason);
        return Ok(());
    }
    let g = generation(&window).ok_or("Timeline unavailable")?;
    if closing(&window) {
        return Ok(());
    }
    let ticket = PRESENTATION.start_close(g).ok_or("Timeline unavailable")?;
    crate::quick_ask_apps::clear();
    FOCUSED.with(|v| v.set(false));
    if window.hide().is_err() {
        invalidate(app, "hide-error");
        return Err("Timeline unavailable".into());
    }
    // The window is gone at once; the draft flush behind it takes a moment.
    release_dock();
    CLOSING_REASON.with(|slot| slot.set(Some(reason)));
    if reason != "switch" {
        forget_previous(restore);
    }
    let _ = window.emit_to(LABEL, "solum:timeline-before-close", ticket);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let target = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if PRESENTATION.closing(g, ticket) {
                let _ = finish_close(&target, g, ticket, false, 0);
            }
        });
    });
    Ok(())
}

fn finish_close(
    app: &tauri::AppHandle,
    g: u64,
    ticket: u64,
    flushed: bool,
    max_gap_ms: u32,
) -> Result<(), String> {
    if !PRESENTATION.closing(g, ticket) {
        return Ok(());
    }
    if flushed {
        let _ = app.emit_to("main", "solum:timeline-draft-synced", ());
    } else {
        notify_unsynced(app, g, ticket);
    }
    let next = PRESENTATION.take_switch();
    let reason = if next.is_some() { "switch" } else { "draft" };
    park(app, false, !flushed, reason, max_gap_ms)?;
    if let Some(mode) = next {
        return show_mode(app, mode);
    }
    if !flushed {
        // Only the unsaved draft, never the old page, can be recovered for 30s.
        let fence = PRESENTATION.next.load(Ordering::Acquire);
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let target = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if PRESENTATION.next.load(Ordering::Acquire) == fence {
                    let _ = target.emit_to("main", "solum:timeline-draft-expired", ());
                    invalidate(&target, "draft-expired");
                }
            });
        });
    }
    Ok(())
}
#[tauri::command]
pub async fn finish_timeline_close(
    app: tauri::AppHandle,
    window: WebviewWindow,
    ticket: u64,
    flushed: bool,
    max_gap_ms: u32,
) -> Result<(), String> {
    if !closing(&window) || !crate::managed_daemon::trusted_window(&window) {
        return Err("Timeline unavailable".into());
    }
    let g = generation(&window).ok_or("Timeline unavailable")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(finish_close(&handle, g, ticket, flushed, max_gap_ms));
    })
    .map_err(|_| "Timeline unavailable")?;
    rx.recv().map_err(|_| "Timeline unavailable")?
}
pub fn close_after_app_launch(app: &tauri::AppHandle, g: u64) {
    if PRESENTATION.owns(g) && PRESENTATION.mode() == Mode::QuickAsk {
        let _ = request_close(app, false, "launch");
    }
}
pub fn toggle(app: &tauri::AppHandle, pressed: Instant) -> Result<(), String> {
    toggle_mode(app, Mode::Timeline, pressed)
}
pub fn toggle_quick_ask(app: &tauri::AppHandle, pressed: Instant) -> Result<(), String> {
    toggle_mode(app, Mode::QuickAsk, pressed)
}
/// To draw on the screen and ask (#954). A second press closes it, as it does the Timeline.
pub fn toggle_freeze(app: &tauri::AppHandle, pressed: Instant) -> Result<(), String> {
    toggle_mode(app, Mode::Freeze, pressed)
}
fn toggle_mode(app: &tauri::AppHandle, mode: Mode, pressed: Instant) -> Result<(), String> {
    match PRESENTATION.toggle(mode, pressed, SHOWN.with(Cell::get)) {
        Toggle::Close => return request_close(app, true, "shortcut"),
        Toggle::Ignore => return Ok(()),
        Toggle::Open => {}
    }
    let result = open(app, mode, pressed);
    if result.is_err() {
        notice(app, mode, false);
    }
    result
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
    opening: u64,
) -> Result<(), String> {
    if !PRESENTATION.owns(opening)
        || !owns(&window)
        || !crate::managed_daemon::trusted_window(&window)
    {
        return Err("Timeline unavailable".into());
    }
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
            let over = over_the_screen();
            if !over {
                window
                    .set_background_color(Some(background(theme)))
                    .map_err(|_| "Timeline unavailable")?;
            }
            if let Some(mode) = PRESENTATION.take_switch() {
                park(&handle, false, false, "switch", 0)?;
                return show_mode(&handle, mode);
            }
            page(&window, Page::Seen)?;
            if over {
                window.set_focus().map_err(|_| "Timeline unavailable")?;
            }
            engage_dock(&window);
            SHOWN.with(|slot| slot.set(Some(Instant::now())));
            if let Some(at) = STARTED.with(|slot| slot.get()) {
                eprintln!(
                    "overlay {:?} open warm={} first_paint_ms={}",
                    PRESENTATION.mode(),
                    PRESENTATION.shell.load(Ordering::Acquire) != opening,
                    at.elapsed().as_millis()
                );
            }
            Ok::<(), String>(())
        })();
        if result.is_err() && PRESENTATION.owns(opening) {
            invalidate(&handle, "ready-error");
            notice(&handle, PRESENTATION.mode(), false);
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
    opening: u64,
    max_gap_ms: u32,
) -> Result<(), String> {
    if !PRESENTATION.owns(opening)
        || window.label() != LABEL
        || !crate::managed_daemon::trusted_window(&window)
    {
        return Err("Timeline unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = if PRESENTATION.owns(opening) && !closing(&window) {
            let _ = handle.emit_to("main", "solum:timeline-draft-synced", ());
            park(&handle, true, false, "dismiss", max_gap_ms)
        } else {
            Ok(())
        };
        let _ = tx.send(result);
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
/// Draw and ask (#954) from the main window, as the shortcut does from any app.
#[tauri::command]
pub async fn open_freeze_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    if window.label() != "main" || !crate::managed_daemon::trusted_window(&window) {
        return Err("Draw and ask unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(show_freeze(&handle));
    })
    .map_err(|_| "Draw and ask unavailable")?;
    rx.recv().map_err(|_| "Draw and ask unavailable")?
}

fn compact_geometry(
    pos: PhysicalPosition<i32>,
    area: PhysicalSize<u32>,
    scale: f64,
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let (origin, size, _) =
        crate::quick_ask_size::geometry((pos.x, pos.y), (area.width, area.height), scale, 56);
    (origin.into(), size.into())
}

fn can_resize_quick_ask(window: &WebviewWindow, generation: u64) -> bool {
    PRESENTATION.owns(generation)
        && PRESENTATION.mode() == Mode::QuickAsk
        && owns(window)
        && !closing(window)
        && crate::managed_daemon::trusted_window(window)
}

// The content can finish loading before the window is shown. Fit it while
// preparing too, but never let a measurement from an earlier opening win.
#[tauri::command]
pub async fn resize_quick_ask(
    app: tauri::AppHandle,
    window: WebviewWindow,
    generation: u64,
    height: u32,
) -> Result<u32, String> {
    if height == 0 || !can_resize_quick_ask(&window, generation) {
        return Err("Quick Ask unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let result = (|| {
            if !can_resize_quick_ask(&window, generation) {
                return None;
            }
            let monitor = window.current_monitor().ok()??;
            let area = monitor.work_area();
            let (position, size, limit) = crate::quick_ask_size::geometry(
                (area.position.x, area.position.y),
                (area.size.width, area.size.height),
                monitor.scale_factor(),
                height,
            );
            let size = PhysicalSize::<u32>::from(size);
            let position = PhysicalPosition::<i32>::from(position);
            if window.inner_size().ok() != Some(size) {
                window.set_size(size).ok()?;
            }
            if window.outer_position().ok() != Some(position) {
                window.set_position(position).ok()?;
            }
            Some(limit)
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "Quick Ask unavailable")?;
    rx.recv()
        .ok()
        .flatten()
        .ok_or_else(|| "Quick Ask unavailable".into())
}

pub fn on_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != LABEL {
        return;
    }
    match event {
        tauri::WindowEvent::Focused(true) => FOCUSED.with(|v| v.set(true)),
        tauri::WindowEvent::Focused(false) if FOCUSED.with(|v| v.replace(false)) => {
            if !picks_a_file() && !SHOWN.with(|slot| ignore_blur(slot.get(), Instant::now())) {
                let _ = request_close(window.app_handle(), false, "blur");
            }
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = request_close(window.app_handle(), true, "close");
        }
        tauri::WindowEvent::Destroyed => {
            // A late destruction event from an old generation must not cancel a replacement.
            if !window
                .app_handle()
                .get_webview_window(LABEL)
                .is_some_and(|w| owns(&w))
            {
                release_dock();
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
    fn a_second_press_during_open_does_not_dismiss_a_retained_shell() {
        let state = Presentation::new();
        let pressed = Instant::now();
        let shown = pressed + Duration::from_millis(50);
        let after = shown + Duration::from_millis(10);
        let mut shell = 0;
        let mut old = 0;
        for i in 0..50 {
            let mode = if i % 2 == 0 {
                Mode::Timeline
            } else {
                Mode::QuickAsk
            };
            assert_eq!(state.toggle(mode, pressed, None), Toggle::Open);
            let g = state.begin_mode(mode);
            if i == 0 {
                shell = g;
                state.shell.store(shell, Ordering::Release);
            }
            assert_eq!(state.opening(shell), Some(g));
            assert!(!state.owns(old));
            assert!(!state.show(old));
            assert_eq!(state.toggle(mode, pressed, None), Toggle::Ignore);
            assert!(state.show(g));
            assert_eq!(state.toggle(mode, pressed, Some(shown)), Toggle::Ignore);
            assert_eq!(state.toggle(mode, after, Some(shown)), Toggle::Close);
            assert!(state.start_close(g).is_some());
            assert_eq!(state.toggle(mode, after, Some(shown)), Toggle::Open);
            state.invalidate();
            assert_eq!(state.opening(shell), None);
            old = g;
        }
        state.discard_shell();
        let next = state.begin();
        assert_eq!(state.opening(shell), None);
        state.shell.store(next, Ordering::Release);
        assert_eq!(state.opening(shell), None);
        assert_eq!(state.opening(next), Some(next));
    }
    #[test]
    fn ignores_only_startup_blur_and_the_first_half_second_after_paint() {
        let shown = Instant::now();
        assert!(ignore_blur(None, shown));
        assert!(ignore_blur(Some(shown), shown + Duration::from_millis(499)));
        assert!(!ignore_blur(
            Some(shown),
            shown + Duration::from_millis(500)
        ));
    }
    #[test]
    fn old_close_ticket_cannot_destroy_a_new_opening() {
        let state = Presentation::new();
        let g = state.begin();
        assert!(state.start_close(g).is_none());
        assert!(state.show(g));
        let first = state.start_close(g).unwrap();
        assert!(state.closing(g, first));
        assert!(state.notify_once(g, first));
        assert!(!state.notify_once(g, first));
        state.invalidate();
        let g = state.begin();
        assert!(state.show(g));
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
            ((-1680, 248).into(), (1360, 112).into())
        );
        assert_eq!(
            compact_geometry((0, 0).into(), (320, 280).into(), 1.0),
            ((0, 56).into(), (320, 56).into())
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
    fn the_menu_bar_and_the_dock_are_measured_on_their_own_display_in_points_of_the_page() {
        let of = |display: ((i32, i32), (u32, u32)), area: ((i32, i32), (u32, u32)), scale| {
            let edges = edges(
                (display.0.into(), display.1.into()),
                (area.0.into(), area.1.into()),
                scale,
            );
            [edges.top, edges.right, edges.bottom, edges.left]
        };
        let display = ((-3840, -2160), (3840, 2160));
        assert_eq!(of(display, ((-3840, -2112), (3840, 1960)), 2.0), [24, 0, 76, 0]);
        // The Dock on the left, and on the right.
        assert_eq!(of(display, ((-3700, -2085), (3700, 2085)), 2.0), [38, 0, 0, 70]);
        assert_eq!(of(display, ((-3840, -2085), (3700, 2085)), 2.0), [38, 70, 0, 0]);
        // A display without either, and one that says something odd.
        assert_eq!(of(((0, 0), (1920, 1080)), ((0, 0), (1920, 1080)), 1.0), [0; 4]);
        assert_eq!(of(((0, 100), (800, 600)), ((0, 0), (900, 900)), 0.0), [0; 4]);
    }
    #[test]
    fn a_display_is_named_by_its_middle_in_points() {
        assert_eq!(middle((0, 0).into(), (3456, 2234).into(), 2.0), (864.0, 558.5));
        assert_eq!(middle((1728, -360).into(), (2560, 1440).into(), 1.0), (3008.0, 360.0));
        assert_eq!(middle((-3840, 0).into(), (3840, 2160).into(), 2.0), (-960.0, 540.0));
    }
    #[test]
    fn a_window_made_ahead_belongs_to_nobody_until_the_first_press_which_finds_it_warm() {
        let state = Presentation::new();
        let pressed = Instant::now();
        let shell = state.ahead(false).unwrap();
        assert_eq!(state.opening(shell), None);
        assert!(!state.owns(shell) && !state.preparing(shell) && !state.show(shell));
        assert!(state.start_close(shell).is_none());
        // One is enough.
        assert_eq!(state.ahead(true), None);
        assert_eq!(state.toggle(Mode::Freeze, pressed, None), Toggle::Open);
        let first = state.begin_mode(Mode::Freeze);
        assert_eq!(state.opening(shell), Some(first));
        assert!(first > shell && state.preparing(first));
        // None is made while an opening makes its own.
        assert_eq!(state.ahead(false), None);
        assert!(state.show(first));
        // It went with an error, a lock of the screen or another workspace, and comes back in the same way.
        state.discard_shell();
        let next = state.ahead(false).unwrap();
        assert_eq!(state.opening(shell), None);
        assert_eq!(state.opening(next), None);
        let second = state.begin();
        assert_eq!(state.opening(next), Some(second));
    }
    #[test]
    fn draw_and_ask_is_a_third_mode_that_switches_from_the_timeline_like_quick_ask() {
        let state = Presentation::new();
        let shown = Instant::now();
        let old = state.begin_mode(Mode::Timeline);
        assert!(state.show(old));
        let later = shown + Duration::from_millis(50);
        // A press of its own key opens it, and does not close the Timeline.
        assert_eq!(state.toggle(Mode::Freeze, later, Some(shown)), Toggle::Open);
        state.switch(Mode::Freeze);
        let ticket = state.start_close(old).unwrap();
        assert!(state.closing(old, ticket));
        assert_eq!(state.mode(), Mode::Timeline);
        assert_eq!(state.take_switch(), Some(Mode::Freeze));
        let freeze = state.begin_mode(Mode::Freeze);
        assert!(state.show(freeze));
        assert_eq!(state.mode(), Mode::Freeze);
        // A second press closes it; a press of the Timeline switches back.
        assert_eq!(state.toggle(Mode::Freeze, later, Some(later - Duration::from_millis(10))), Toggle::Close);
        assert_eq!(state.toggle(Mode::Timeline, later, Some(later - Duration::from_millis(10))), Toggle::Open);
        state.invalidate();
        assert!(!state.owns(freeze));
        assert!(state.take_switch().is_none());
    }
}
