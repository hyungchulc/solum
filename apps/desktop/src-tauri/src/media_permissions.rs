//! Explicit policy for new WKWebView media permission requests in packaged macOS.
//! Wry's public callback carries a kind and a Webview, not requesting frame/origin
//! or trusted user activation. It does not recheck already-persisted grants.
//! This is defense in depth, not a replacement for explicit Record/Listen
//! controls or Apple's TCC consent.
//!
//! Every window of Solum may listen with the microphone, after a press of the user, when the page
//! is Solum's own and macOS has allowed the microphone. macOS is asked once, through
//! `request_microphone_permission`, before the page opens the microphone; after that the answer
//! to the web engine is yes, so the web engine asks nobody.

use serde::Serialize;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{Manager, WebviewWindow};

/// What macOS says about Solum's microphone, as `AVAuthorizationStatus` numbers it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MicrophonePermission {
    Granted,
    Denied,
    Restricted,
    Prompt,
}

fn permission(status: i32) -> Result<MicrophonePermission, String> {
    use MicrophonePermission::*;
    match status {
        0 => Ok(Prompt),
        1 => Ok(Restricted),
        2 => Ok(Denied),
        3 => Ok(Granted),
        _ => Err("Microphone permission unavailable.".into()),
    }
}

extern "C" {
    fn solum_microphone_status() -> i32;
    fn solum_request_microphone_permission() -> i32;
    fn solum_microphone_permission_result() -> i32;
}

fn own_page(url: Option<&url::Url>) -> bool {
    url.is_some_and(|url| {
        // The packaged macOS app uses Tauri's custom scheme, never an
        // HTTP loopback page or a remote host.
        url.scheme() == "tauri"
            && url.host_str() == Some("localhost")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

/// Every window of Solum loads one of its own pages; no other window or page asks here.
fn app_window(label: &str) -> bool {
    matches!(
        label,
        "main" | "quick-capture" | "native-timeline" | "quick-write" | "captions-overlay"
    )
}

fn trusted_window(webview_label: &str, window_label: &str, url: Option<&url::Url>) -> bool {
    app_window(webview_label) && app_window(window_label) && own_page(url)
}

fn answer(
    kind: PermissionKind,
    webview_label: &str,
    window_label: &str,
    url: Option<&url::Url>,
    microphone: MicrophonePermission,
) -> PermissionResponse {
    if matches!(kind, PermissionKind::Microphone)
        && trusted_window(webview_label, window_label, url)
        && microphone == MicrophonePermission::Granted
    {
        // The web engine asks nobody: macOS was already asked, so the page gets its microphone
        // without a second question from WebKit, and macOS keeps its own answer.
        PermissionResponse::Allow
    } else {
        PermissionResponse::Deny
    }
}

pub fn on_request(webview: tauri::Webview, kind: PermissionKind) -> PermissionResponse {
    // Do not query the window/webview for types that we always deny.
    if !matches!(kind, PermissionKind::Microphone) {
        return PermissionResponse::Deny;
    }
    let window = webview.window();
    let url = webview.url().ok();
    if !trusted_window(webview.label(), window.label(), url.as_ref()) {
        return PermissionResponse::Deny;
    }
    let microphone =
        permission(unsafe { solum_microphone_status() }).unwrap_or(MicrophonePermission::Denied);
    answer(
        kind,
        webview.label(),
        window.label(),
        url.as_ref(),
        microphone,
    )
}

fn usable(window: &WebviewWindow) -> bool {
    trusted_window(window.label(), window.label(), window.url().ok().as_ref())
}

/// What macOS says about the microphone now. It asks nobody, for the state in Settings.
#[tauri::command]
pub fn microphone_permission(window: WebviewWindow) -> Result<MicrophonePermission, String> {
    if !usable(&window) {
        return Err("Microphone permission unavailable.".into());
    }
    permission(unsafe { solum_microphone_status() })
}

/// Asks macOS, once, whether Solum may use the microphone. Invoked only after a press of the user,
/// from every window of Solum, and macOS keeps the answer.
#[tauri::command]
pub async fn request_microphone_permission(
    window: WebviewWindow,
) -> Result<MicrophonePermission, String> {
    if !usable(&window) {
        return Err("Microphone permission unavailable.".into());
    }
    let admission = Instant::now() + Duration::from_secs(3);
    let expired = Arc::new(AtomicBool::new(false));
    let guard = expired.clone();
    let caller = window.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let answer = if guard.load(Ordering::Acquire)
                || Instant::now() >= admission
                || !usable(&caller)
            {
                -1
            } else {
                let answer = unsafe { solum_request_microphone_permission() };
                if answer == 0 {
                    crate::native_timeline::keep_open_for_review(&caller);
                }
                answer
            };
            let _ = tx.send(answer);
        })
        .map_err(|_| "Microphone permission unavailable.")?;
    let initial = tauri::async_runtime::spawn_blocking(move || {
        let result = rx.recv_timeout(admission.saturating_duration_since(Instant::now()));
        if result.is_err() {
            expired.store(true, Ordering::Release);
        }
        result
    })
    .await
    .map_err(|_| "Microphone permission unavailable.")?
    .map_err(|_| "Microphone permission unavailable.")?;
    let result = permission(initial)?;
    if result != MicrophonePermission::Prompt {
        return Ok(result);
    }
    // The system owns the dialog. Bounded nonblocking poll for the explicit
    // request: no repeated prompt, permission grant/spoof, or new operation.
    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let result = permission(unsafe { solum_microphone_permission_result() })?;
        if result != MicrophonePermission::Prompt {
            return Ok(result);
        }
    }
    Ok(MicrophonePermission::Prompt)
}

#[cfg(test)]
mod tests {
    use super::*;

    // `native-timeline` is both the Timeline and Quick Ask (its query says which).
    const WINDOWS: [&str; 5] = [
        "main",
        "quick-capture",
        "native-timeline",
        "quick-write",
        "captions-overlay",
    ];

    fn own() -> url::Url {
        url::Url::parse("tauri://localhost/index.html?timeline=window&quickAsk=1").unwrap()
    }

    #[test]
    fn every_window_of_solum_may_listen_with_the_microphone_once_macos_allows_it() {
        let url = own();
        for label in WINDOWS {
            assert_eq!(
                answer(
                    PermissionKind::Microphone,
                    label,
                    label,
                    Some(&url),
                    MicrophonePermission::Granted
                ),
                PermissionResponse::Allow,
                "{label}"
            );
        }
    }

    #[test]
    fn a_page_that_is_not_solums_own_gets_no_in_every_window() {
        let url = own();
        for label in WINDOWS {
            for value in [
                "https://localhost/",
                "http://127.0.0.1:1420/",
                "http://tauri.localhost/",
                "tauri://localhost:99/",
                "tauri://user:pass@localhost/",
                "tauri://localhost.example/",
                "file:///index.html",
                "about:blank",
            ] {
                let other = url::Url::parse(value).unwrap();
                assert_eq!(
                    answer(
                        PermissionKind::Microphone,
                        label,
                        label,
                        Some(&other),
                        MicrophonePermission::Granted
                    ),
                    PermissionResponse::Deny,
                    "{label}: {value}"
                );
            }
            assert_eq!(
                answer(
                    PermissionKind::Microphone,
                    label,
                    label,
                    None,
                    MicrophonePermission::Granted
                ),
                PermissionResponse::Deny,
                "{label}"
            );
            // Neither a window that is not Solum's nor a page in another window borrows its yes.
            assert_eq!(
                answer(
                    PermissionKind::Microphone,
                    "elsewhere",
                    label,
                    Some(&url),
                    MicrophonePermission::Granted
                ),
                PermissionResponse::Deny
            );
            assert_eq!(
                answer(
                    PermissionKind::Microphone,
                    label,
                    "elsewhere",
                    Some(&url),
                    MicrophonePermission::Granted
                ),
                PermissionResponse::Deny
            );
        }
    }

    #[test]
    fn without_macos_permission_the_microphone_is_never_given() {
        let url = own();
        for status in [
            MicrophonePermission::Prompt,
            MicrophonePermission::Denied,
            MicrophonePermission::Restricted,
        ] {
            assert_eq!(
                answer(PermissionKind::Microphone, "main", "main", Some(&url), status),
                PermissionResponse::Deny,
                "{status:?}"
            );
        }
    }

    #[test]
    fn nothing_but_the_microphone_is_ever_allowed() {
        let url = own();
        for kind in [
            PermissionKind::Camera,
            PermissionKind::DisplayCapture,
            PermissionKind::Other,
            PermissionKind::Geolocation,
            PermissionKind::Notifications,
        ] {
            for label in WINDOWS {
                assert_eq!(
                    answer(kind, label, label, Some(&url), MicrophonePermission::Granted),
                    PermissionResponse::Deny,
                    "{label}"
                );
            }
        }
    }

    #[test]
    fn authorization_status_never_invents_permission() {
        use MicrophonePermission::*;
        for (raw, expected) in [(0, Prompt), (1, Restricted), (2, Denied), (3, Granted)] {
            assert_eq!(permission(raw), Ok(expected));
        }
        for raw in [-1, 4, i32::MAX] {
            assert!(permission(raw).is_err());
        }
    }
}
