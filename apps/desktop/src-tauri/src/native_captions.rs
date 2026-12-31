//! The captions in a small window above other apps (#14). The main webview owns the microphone, the translation and the
//! answers. This window only draws what main sends it, and sends back which of its buttons was pressed: it has no
//! daemon connection, no microphone and no file access. It is made hidden, is shown when it has drawn something, and
//! never asks for the focus. Only where it stands is remembered, by main, for this device.
use serde::{Deserialize, Serialize};
use std::{
    cell::Cell,
    time::{Duration, Instant},
};
use tauri::{
    Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

pub const LABEL: &str = "captions-overlay";
const VIEW: &str = "solum:captions-view";
const ACT: &str = "solum:captions-act";
const MOVED: &str = "solum:captions-moved";
const UNAVAILABLE: &str = "Captions window unavailable";
/// Six long lines, their translations and one answer are far below this.
const MOST_BYTES: usize = 256 * 1024;
const WIDTH: f64 = 760.0;
const LEAST_HEIGHT: f64 = 56.0;
/// A drag ends without an event. Until nothing has moved for this long, no new size may pull the window away.
const DRAG_REST: Duration = Duration::from_millis(500);

/// A part of the room that is left around the window, from 0 to 1, so that it is always inside of the screen and grows
/// away from the nearest edge. The screen is known by the corner of its work area, in logical points.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Place {
    x: f64,
    y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    screen: Option<(f64, f64)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Copy)]
struct State {
    /// Main wants it to be seen. What the window has drawn after that was taken back does not show it.
    wanted: bool,
    place: Option<Place>,
    dragged: Option<Instant>,
}
// Only the main thread reads or changes it. A copy, because AppKit can report a move while a window is being changed.
thread_local! { static STATE: Cell<State> = const { Cell::new(State { wanted: false, place: None, dragged: None }) }; }
fn change(update: impl FnOnce(&mut State)) {
    STATE.with(|cell| {
        let mut state = cell.get();
        update(&mut state);
        cell.set(state);
    });
}

/// What can be pressed in the window. Main decides whether it does anything.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Act {
    Ready,
    Listen { away: bool },
    Stop,
    StopTranslating,
    Answer,
    StopAnswer,
    Close,
    Open,
}

fn own_page(url: &tauri::Url, dev: bool) -> bool {
    (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https")
            && url.host_str() == Some("tauri.localhost")
            && url.port().is_none())
        || (dev
            && url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.port() == Some(1420))
}
fn is(window: &WebviewWindow, label: &str) -> bool {
    window.label() == label
        && window
            .url()
            .is_ok_and(|url| own_page(&url, tauri::is_dev()))
}

fn area_of(position: PhysicalPosition<i32>, size: PhysicalSize<u32>, scale: f64) -> Area {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    Area {
        x: f64::from(position.x) / scale,
        y: f64::from(position.y) / scale,
        width: f64::from(size.width) / scale,
        height: f64::from(size.height) / scale,
    }
}
fn part(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.5
    }
}
fn size_in(height: f64, area: Area) -> (f64, f64) {
    let most = (area.height * 0.6).max(LEAST_HEIGHT);
    let height = if height.is_finite() {
        height.ceil().clamp(LEAST_HEIGHT, most)
    } else {
        LEAST_HEIGHT
    };
    (WIDTH.min(area.width).max(1.0), height)
}
fn position_of(place: Place, size: (f64, f64), area: Area) -> (f64, f64) {
    (
        area.x + part(place.x) * (area.width - size.0).max(0.0),
        area.y + part(place.y) * (area.height - size.1).max(0.0),
    )
}
fn place_of(position: (f64, f64), size: (f64, f64), area: Area) -> Place {
    let along = |at: f64, room: f64| if room > 0.0 { part(at / room) } else { 0.5 };
    Place {
        x: along(position.0 - area.x, area.width - size.0),
        y: along(position.1 - area.y, area.height - size.1),
        screen: Some((area.x, area.y)),
    }
}
/// The screen that it stood on, when that is still there.
fn screen_of(place: Option<Place>, areas: &[Area]) -> Option<Area> {
    let (x, y) = place?.screen?;
    areas
        .iter()
        .copied()
        .find(|area| (area.x - x).abs() < 1.0 && (area.y - y).abs() < 1.0)
}
fn area_at(point: (f64, f64), areas: &[Area]) -> Option<Area> {
    areas.iter().copied().find(|area| {
        (area.x..area.x + area.width).contains(&point.0)
            && (area.y..area.y + area.height).contains(&point.1)
    })
}
fn being_dragged(last: Option<Instant>, now: Instant) -> bool {
    last.is_some_and(|last| now.saturating_duration_since(last) < DRAG_REST)
}

fn areas(app: &tauri::AppHandle) -> Vec<Area> {
    let monitors = app.available_monitors().unwrap_or_default();
    monitors
        .iter()
        .map(|monitor| {
            let area = monitor.work_area();
            area_of(area.position, area.size, monitor.scale_factor())
        })
        .collect()
}
/// Under the pointer, as for the timeline.
fn area_of_pointer(app: &tauri::AppHandle) -> Option<Area> {
    let cursor = app.cursor_position().ok();
    let monitor = cursor
        .and_then(|at| app.monitor_from_point(at.x, at.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let area = monitor.work_area();
    Some(area_of(area.position, area.size, monitor.scale_factor()))
}

fn build(app: &tauri::AppHandle) -> Result<(), String> {
    let window = WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App("index.html?captions=window".into()),
    )
    .title("Solum")
    .inner_size(WIDTH, LEAST_HEIGHT)
    .decorations(false)
    .resizable(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    // As for the timeline: what was said gets into no capture of the screen, also not into one of Solum.
    .content_protected(true)
    .visible(false)
    .focused(false)
    // It is told of a key or of new words while it is hidden, which macOS puts to sleep after some minutes.
    .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
    // The first click on Stop has to stop, and not only choose the window.
    .accept_first_mouse(true)
    .build()
    .map_err(|_| UNAVAILABLE)?;
    #[cfg(target_os = "macos")]
    if crate::native_timeline::overlay_spaces(&window).is_err() {
        let _ = window.destroy();
        return Err(UNAVAILABLE.into());
    }
    let _ = &window;
    Ok(())
}

/// Tauri's own `show` also makes it the window that gets the keys.
fn front(window: &WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return crate::native_timeline::front_without_focus(window);
    #[cfg(not(target_os = "macos"))]
    window.show().map_err(|_| UNAVAILABLE.into())
}

fn update(
    app: &tauri::AppHandle,
    view: Option<serde_json::Value>,
    place: Option<Place>,
) -> Result<(), String> {
    change(|state| {
        state.wanted = view.is_some();
        // It knows better where it was dragged to than what main has read before.
        state.place = state.place.or(place);
    });
    match app.get_webview_window(LABEL) {
        Some(window) => {
            // Also what it shows is taken away, so that nothing of it waits in a hidden window.
            let sent = window.emit_to(LABEL, VIEW, &view);
            if view.is_none() {
                window.hide().map_err(|_| UNAVAILABLE)?;
            }
            sent.map_err(|_| UNAVAILABLE.into())
        }
        // It asks for what it shall show when it can listen.
        None if view.is_some() => build(app),
        None => Ok(()),
    }
}

/// The window has drawn what it was sent and needs this much height. False while it is being dragged: then it asks again.
fn fit(app: &tauri::AppHandle, window: &WebviewWindow, height: f64) -> Result<bool, String> {
    let state = STATE.with(Cell::get);
    if !state.wanted {
        return Ok(true);
    }
    if being_dragged(state.dragged, Instant::now()) {
        return Ok(false);
    }
    // From here on, a move is one of Solum.
    change(|state| state.dragged = None);
    let area = screen_of(state.place, &areas(app))
        .or_else(|| area_of_pointer(app))
        .ok_or(UNAVAILABLE)?;
    let size = size_in(height, area);
    let place = state.place.unwrap_or(Place {
        x: 0.5,
        y: 1.0,
        screen: None,
    });
    let (x, y) = position_of(place, size, area);
    window
        .set_size(LogicalSize::new(size.0, size.1))
        .map_err(|_| UNAVAILABLE)?;
    window
        .set_position(LogicalPosition::new(x, y))
        .map_err(|_| UNAVAILABLE)?;
    // It stays on the screen where it came up, and does not follow the pointer with the next line.
    change(|state| {
        state.place = Some(Place {
            screen: Some((area.x, area.y)),
            ..place
        })
    });
    if !window.is_visible().unwrap_or(false) {
        front(window)?;
    }
    Ok(true)
}

fn act(app: &tauri::AppHandle, window: &WebviewWindow, act: Act) -> Result<(), String> {
    // Nobody can press a button of a window that is not there.
    if act != Act::Ready && !(STATE.with(Cell::get).wanted && window.is_visible().unwrap_or(false))
    {
        return Err(UNAVAILABLE.into());
    }
    if act == Act::Open {
        crate::tray::show_main(app);
    }
    app.emit_to("main", ACT, act)
        .map_err(|_| UNAVAILABLE.into())
}

fn moved(window: &tauri::Window, position: PhysicalPosition<i32>) {
    let app = window.app_handle();
    if STATE.with(Cell::get).dragged.is_none() {
        return;
    }
    let (Ok(scale), Ok(size)) = (window.scale_factor(), window.outer_size()) else {
        return;
    };
    let at = area_of(position, size, scale);
    let middle = (at.x + at.width / 2.0, at.y + at.height / 2.0);
    let place = area_at(middle, &areas(app))
        .map(|area| place_of((at.x, at.y), (at.width, at.height), area));
    change(|state| {
        state.dragged = Some(Instant::now());
        state.place = place.or(state.place);
    });
    if let Some(place) = place {
        let _ = app.emit_to("main", MOVED, place);
    }
}

pub fn on_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != LABEL {
        return;
    }
    match event {
        tauri::WindowEvent::Moved(position) => moved(window, *position),
        // The same as its own button, so that nobody listens on behind a window that is gone.
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = window.app_handle().emit_to("main", ACT, Act::Close);
        }
        _ => {}
    }
}

async fn on_main<T: Send + 'static>(
    app: &tauri::AppHandle,
    work: impl FnOnce(&tauri::AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(work(&handle));
    })
    .map_err(|_| UNAVAILABLE)?;
    rx.recv().map_err(|_| UNAVAILABLE)?
}

/// `None` hides it and takes away what it shows.
#[tauri::command]
pub async fn update_captions_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
    view: Option<serde_json::Value>,
    place: Option<Place>,
) -> Result<(), String> {
    if !is(&window, "main") || view.as_ref().is_some_and(|view| !sendable(view)) {
        return Err(UNAVAILABLE.into());
    }
    on_main(&app, move |app| update(app, view, place)).await
}
fn sendable(view: &serde_json::Value) -> bool {
    view.is_object() && view.to_string().len() <= MOST_BYTES
}

#[tauri::command]
pub async fn fit_captions_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
    height: f64,
) -> Result<bool, String> {
    if !is(&window, LABEL) {
        return Err(UNAVAILABLE.into());
    }
    on_main(&app, move |app| fit(app, &window, height)).await
}

#[tauri::command]
pub async fn act_captions_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
    action: Act,
) -> Result<(), String> {
    if !is(&window, LABEL) {
        return Err(UNAVAILABLE.into());
    }
    on_main(&app, move |app| act(app, &window, action)).await
}

/// Here and not through the window API of the webview, so that Solum can tell a drag from its own moves.
#[tauri::command]
pub async fn drag_captions_overlay(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    if !is(&window, LABEL) {
        return Err(UNAVAILABLE.into());
    }
    on_main(&app, move |_| {
        change(|state| state.dragged = Some(Instant::now()));
        window.start_dragging().map_err(|_| UNAVAILABLE.into())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    const SCREEN: Area = Area {
        x: 0.0,
        y: 25.0,
        width: 1440.0,
        height: 875.0,
    };
    const LEFT: Area = Area {
        x: -1920.0,
        y: 0.0,
        width: 1920.0,
        height: 1080.0,
    };
    fn at(x: f64, y: f64) -> Place {
        Place { x, y, screen: None }
    }

    #[test]
    fn it_is_always_inside_of_the_screen_and_grows_away_from_the_edge() {
        let low = size_in(80.0, SCREEN);
        let high = size_in(300.0, SCREEN);
        assert_eq!((low, high), ((760.0, 80.0), (760.0, 300.0)));
        // At the bottom, the lower edge stays where it was.
        assert_eq!(position_of(at(0.5, 1.0), low, SCREEN), (340.0, 820.0));
        assert_eq!(position_of(at(0.5, 1.0), high, SCREEN), (340.0, 600.0));
        assert_eq!(position_of(at(0.0, 0.0), high, SCREEN), (0.0, 25.0));
        for place in [at(-3.0, 9.0), at(f64::NAN, f64::INFINITY)] {
            let (x, y) = position_of(place, high, SCREEN);
            assert!((0.0..=680.0).contains(&x) && (25.0..=600.0).contains(&y));
        }
    }
    #[test]
    fn its_size_has_limits_on_every_screen() {
        assert_eq!(size_in(0.0, SCREEN).1, LEAST_HEIGHT);
        assert_eq!(size_in(f64::NAN, SCREEN).1, LEAST_HEIGHT);
        assert_eq!(size_in(9999.0, SCREEN).1, 525.0);
        let small = Area {
            width: 320.0,
            height: 60.0,
            ..SCREEN
        };
        let size = size_in(200.0, small);
        assert_eq!(size, (320.0, LEAST_HEIGHT));
        assert_eq!(position_of(at(1.0, 0.0), size, small), (0.0, 25.0));
    }
    #[test]
    fn a_place_comes_back_on_the_screen_where_it_was() {
        let size = (760.0, 100.0);
        let place = place_of((-1340.0, 490.0), size, LEFT);
        assert_eq!(
            place,
            Place {
                x: 0.5,
                y: 0.5,
                screen: Some((-1920.0, 0.0))
            }
        );
        assert_eq!(position_of(place, size, LEFT), (-1340.0, 490.0));
        assert_eq!(screen_of(Some(place), &[SCREEN, LEFT]), Some(LEFT));
        // That screen is gone, or none was known yet.
        assert_eq!(screen_of(Some(place), &[SCREEN]), None);
        assert_eq!(screen_of(Some(at(0.5, 0.5)), &[SCREEN]), None);
        assert_eq!(area_at((-10.0, 10.0), &[SCREEN, LEFT]), Some(LEFT));
        assert_eq!(area_at((5000.0, 10.0), &[SCREEN, LEFT]), None);
        assert_eq!(area_of((-3840, 0).into(), (3840, 2160).into(), 2.0), LEFT);
    }
    #[test]
    fn a_new_line_waits_until_a_drag_is_over() {
        let now = Instant::now();
        assert!(!being_dragged(None, now));
        assert!(being_dragged(Some(now), now + Duration::from_millis(100)));
        assert!(!being_dragged(Some(now), now + DRAG_REST));
    }
    #[test]
    fn only_a_page_of_solum_can_use_it() {
        let page = |url: &str, dev| own_page(&url.parse().unwrap(), dev);
        assert!(page("tauri://localhost/index.html?captions=window", false));
        assert!(page("http://tauri.localhost/", false));
        assert!(page("http://127.0.0.1:1420/", true));
        for url in [
            "http://127.0.0.1:1420/",
            "https://localhost/",
            "tauri://localhost.example/",
            "http://tauri.localhost:99/",
            "https://example.com/",
        ] {
            assert!(!page(url, false), "{url}");
        }
    }
    #[test]
    fn it_sends_only_known_buttons_and_gets_only_what_it_can_draw() {
        let read = |text: &str| serde_json::from_str::<Act>(text).ok();
        assert_eq!(
            read(r#"{"kind":"listen","away":true}"#),
            Some(Act::Listen { away: true })
        );
        assert_eq!(read(r#"{"kind":"stopAnswer"}"#), Some(Act::StopAnswer));
        for text in [
            r#"{"kind":"listen"}"#,
            r#"{"kind":"record"}"#,
            r#"{"kind":"listen","away":true,"to":"x"}"#,
        ] {
            assert_eq!(read(text), None, "{text}");
        }
        assert_eq!(
            serde_json::to_string(&Act::Listen { away: false }).unwrap(),
            r#"{"kind":"listen","away":false}"#
        );
        assert!(sendable(&serde_json::json!({ "lines": [] })));
        assert!(!sendable(&serde_json::json!("text")));
        assert!(!sendable(
            &serde_json::json!({ "lines": "x".repeat(MOST_BYTES) })
        ));
    }
    #[test]
    fn the_window_can_only_listen_to_events() {
        let read = |text: &str| serde_json::from_str::<serde_json::Value>(text).unwrap();
        let own = read(include_str!("../capabilities/captions.json"));
        assert_eq!(own["windows"], serde_json::json!([LABEL]));
        assert_eq!(
            own["permissions"],
            serde_json::json!(["core:event:allow-listen", "core:event:allow-unlisten"])
        );
        assert_eq!(
            read(include_str!("../capabilities/default.json"))["windows"],
            serde_json::json!(["main"])
        );
    }
}
