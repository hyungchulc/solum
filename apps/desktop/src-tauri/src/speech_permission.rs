//! Explicit Speech permission action for the focused packaged main window.
//! The helper only reads authorization status; it never asks for permission.
use serde::Serialize;
use std::{
    sync::{atomic::{AtomicBool, Ordering}, Arc},
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SpeechRecognitionPermission {
    Granted,
    Denied,
    Restricted,
    Prompt,
}

fn permission(status: i32) -> Result<SpeechRecognitionPermission, String> {
    use SpeechRecognitionPermission::*;
    match status {
        0 => Ok(Prompt),
        1 => Ok(Restricted),
        2 => Ok(Denied),
        3 => Ok(Granted),
        _ => Err("Speech recognition permission unavailable.".into()),
    }
}

fn packaged_origin(dev: bool, label: &str, url: Option<&url::Url>) -> bool {
    !dev && label == "main" && url.is_some_and(|url|
        url.scheme() == "tauri" && url.host_str() == Some("localhost")
            && url.port().is_none() && url.username().is_empty() && url.password().is_none())
}
fn trusted_main(dev: bool, label: &str, focused: bool, url: Option<&url::Url>) -> bool {
    focused && packaged_origin(dev, label, url)
}
/// Only the focused main window may run device permission actions (#989).
pub(crate) fn trusted(window: &WebviewWindow) -> bool {
    trusted_main(tauri::is_dev(), window.label(), window.is_focused().unwrap_or(false),
        window.url().ok().as_ref())
}
/// The main window, or the app's own focused overlay while this opening owns it (#954).
fn trusted_owned(dev: bool, label: &str, focused: bool, owned: bool, url: Option<&url::Url>) -> bool {
    !dev
        && focused
        && (label == "main" || (label == crate::native_timeline::LABEL && owned))
        && url.is_some_and(|url|
            url.scheme() == "tauri" && url.host_str() == Some("localhost")
                && url.port().is_none() && url.username().is_empty() && url.password().is_none())
}
/// Speech recognition may also be asked where somebody speaks a question about the screen (#954).
fn trusted_window(window: &WebviewWindow) -> bool {
    let overlay = window.label() == crate::native_timeline::LABEL && crate::native_timeline::owns(window);
    trusted_owned(
        tauri::is_dev(),
        window.label(),
        window.is_focused().unwrap_or(false),
        overlay,
        window.url().ok().as_ref(),
    )
}
pub(crate) fn packaged_main(window: &WebviewWindow) -> bool {
    packaged_origin(tauri::is_dev(), window.label(), window.url().ok().as_ref())
}
fn usable(window: &WebviewWindow) -> bool {
    trusted_window(window) && window.path().resource_dir().ok().and_then(|root|
        crate::managed_daemon::bundled_speech_path(&root)).is_some()
}

extern "C" {
    fn solum_request_speech_permission() -> i32;
    fn solum_speech_permission_result() -> i32;
}

// Explicit actions in the focused main window, including the last Setup step, and in the
// overlay that owns this opening (#954). Invoke only from the explicit permission buttons:
// of a transcript, of a message that is spoken in Home (#184) or of a question about the
// screen (#954). No startup, automatic retry, quick-capture, onboarding, or background calls.
#[tauri::command]
pub async fn request_speech_recognition(window: WebviewWindow) -> Result<SpeechRecognitionPermission, String> {
    if !usable(&window) {
        return Err("Speech recognition requires the focused packaged main window and bundled helper.".into());
    }
    let admission = Instant::now() + Duration::from_secs(3);
    let expired = Arc::new(AtomicBool::new(false));
    let guard = expired.clone();
    let caller = window.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    window.run_on_main_thread(move || {
        let answer = if guard.load(Ordering::Acquire) || Instant::now() >= admission || !usable(&caller) {
            -1
        } else {
            let answer = unsafe { solum_request_speech_permission() };
            if answer == 0 {
                crate::native_timeline::keep_open_for_review(&caller);
            }
            answer
        };
        let _ = tx.send(answer);
    }).map_err(|_| "Speech recognition permission unavailable.")?;
    let initial = tauri::async_runtime::spawn_blocking(move || {
        let result = rx.recv_timeout(admission.saturating_duration_since(Instant::now()));
        if result.is_err() { expired.store(true, Ordering::Release); }
        result
    }).await.map_err(|_| "Speech recognition permission unavailable.")?
        .map_err(|_| "Speech recognition permission unavailable.")?;
    let result = permission(initial)?;
    if result != SpeechRecognitionPermission::Prompt { return Ok(result); }
    // The OS owns the dialog. Bounded nonblocking poll for the explicit
    // request: no repeated prompt, permission grant/spoof, or new operation.
    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let result = permission(unsafe { solum_speech_permission_result() })?;
        if result != SpeechRecognitionPermission::Prompt { return Ok(result); }
    }
    Ok(SpeechRecognitionPermission::Prompt)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_focused_owned_solum_window_can_enter_permission_action() {
        let local = url::Url::parse("tauri://localhost/").unwrap();
        let overlay = crate::native_timeline::LABEL;
        assert!(trusted_owned(false, "main", true, false, Some(&local)));
        // The overlay of the app itself (#954), only while the app owns this opening.
        assert!(trusted_owned(false, overlay, true, true, Some(&local)));
        assert!(!trusted_owned(false, overlay, true, false, Some(&local)));
        assert!(!trusted_owned(false, overlay, false, true, Some(&local)));
        assert!(!trusted_owned(true, "main", true, false, Some(&local)));
        assert!(!trusted_owned(false, "timeline", true, true, Some(&local)));
        assert!(!trusted_owned(false, "main", false, false, Some(&local)));
        for value in ["http://localhost:1420/", "https://tauri.localhost/", "tauri://other/", "tauri://localhost:42/", "tauri://user@localhost/"] {
            let url = url::Url::parse(value).unwrap();
            assert!(!trusted_owned(false, "main", true, false, Some(&url)), "{value}");
            assert!(!trusted_owned(false, overlay, true, true, Some(&url)), "{value}");
        }
        assert!(!trusted_owned(false, "main", true, false, None));
        assert!(!trusted_owned(false, overlay, true, true, None));
    }
    #[test]
    fn only_focused_packaged_main_can_enter_permission_action() {
        let local = url::Url::parse("tauri://localhost/").unwrap();
        assert!(trusted_main(false, "main", true, Some(&local)));
        assert!(!trusted_main(true, "main", true, Some(&local)));
        assert!(!trusted_main(false, "timeline", true, Some(&local)));
        assert!(!trusted_main(false, "main", false, Some(&local)));
        for value in ["http://localhost:1420/", "https://tauri.localhost/", "tauri://other/", "tauri://localhost:42/", "tauri://user@localhost/"] {
            let url = url::Url::parse(value).unwrap();
            assert!(!trusted_main(false, "main", true, Some(&url)), "{value}");
        }
        assert!(!trusted_main(false, "main", true, None));
    }
    #[test]
    fn authorization_status_never_invents_permission() {
        use SpeechRecognitionPermission::*;
        for (raw, expected) in [(0, Prompt), (1, Restricted), (2, Denied), (3, Granted)] {
            assert_eq!(permission(raw), Ok(expected));
        }
        for raw in [-1, 4, i32::MAX] { assert!(permission(raw).is_err()); }
    }
}
