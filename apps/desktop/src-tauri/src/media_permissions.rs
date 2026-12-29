//! Explicit policy for new WKWebView media permission requests in packaged macOS.
//! Wry's public callback carries a kind and a Webview, not requesting frame/origin
//! or trusted user activation. It does not recheck already-persisted grants.
//! This is defense in depth, not a replacement for explicit Record/Listen
//! controls or Apple's TCC consent.

use tauri::webview::{PermissionKind, PermissionResponse};

fn trusted_main(label: &str, window_label: &str, focused: bool, url: Option<&url::Url>) -> bool {
    label == "main"
        && window_label == "main"
        && focused
        && url.is_some_and(|url| {
            // The packaged macOS app uses Tauri's custom scheme, never an
            // HTTP loopback page or a remote host.
            url.scheme() == "tauri"
                && url.host_str() == Some("localhost")
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
        })
}

fn decision(kind: PermissionKind, trusted: bool) -> PermissionResponse {
    if trusted && matches!(kind, PermissionKind::Microphone) {
        // Wry maps Default to WKPermissionDecision::Prompt, not Grant.
        PermissionResponse::Default
    } else {
        PermissionResponse::Deny
    }
}

pub fn on_request(webview: tauri::Webview, kind: PermissionKind) -> PermissionResponse {
    // Do not query the window/webview for types we always deny.
    if !matches!(kind, PermissionKind::Microphone) {
        return PermissionResponse::Deny;
    }
    let window = webview.window();
    let trusted = trusted_main(
        webview.label(),
        window.label(),
        window.is_focused().unwrap_or(false),
        webview.url().ok().as_ref(),
    );
    decision(kind, trusted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn microphone_prompts_only_in_the_focused_packaged_main() {
        let url = url::Url::parse("tauri://localhost/").unwrap();
        let good = trusted_main("main", "main", true, Some(&url));
        assert!(good);
        assert_eq!(
            decision(PermissionKind::Microphone, good),
            PermissionResponse::Default
        );
        for (label, window_label, focused, url) in [
            ("quick-capture", "quick-capture", true, Some(&url)),
            ("native-timeline", "native-timeline", true, Some(&url)),
            ("main", "native-timeline", true, Some(&url)),
            ("main", "main", false, Some(&url)),
            ("main", "main", true, None),
        ] {
            assert_eq!(
                decision(
                    PermissionKind::Microphone,
                    trusted_main(label, window_label, focused, url)
                ),
                PermissionResponse::Deny
            );
        }
        for url in [
            "https://localhost/",
            "http://127.0.0.1:1420/",
            "http://tauri.localhost/",
            "tauri://localhost:99/",
            "tauri://user:pass@localhost/",
            "tauri://localhost.example/",
            "file:///index.html",
            "about:blank",
        ] {
            let url = url::Url::parse(url).unwrap();
            assert!(!trusted_main("main", "main", true, Some(&url)), "{url}");
        }
    }

    #[test]
    fn unused_permission_types_are_denied_even_in_main() {
        for kind in [
            PermissionKind::Camera,
            PermissionKind::DisplayCapture,
            PermissionKind::Other,
            PermissionKind::Geolocation,
            PermissionKind::Notifications,
        ] {
            assert_eq!(decision(kind, true), PermissionResponse::Deny);
        }
    }
}
