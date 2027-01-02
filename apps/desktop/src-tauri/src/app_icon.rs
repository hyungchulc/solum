//! The icons of the apps on the rail of the Timeline. The page names an app by the bundle id that stands in the history, and gets
//! a small picture or nothing, never where the app is.
use std::ffi::{c_char, CStr, CString};
use tauri::WebviewWindow;

/// Bundle ids are letters, digits, points and hyphens, and some apps have an underscore in theirs. Nothing else is looked up.
fn named(bundle_id: &str) -> Option<CString> {
    let plain = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_');
    ((1..=255).contains(&bundle_id.len()) && bundle_id.bytes().all(plain))
        .then(|| CString::new(bundle_id).ok())
        .flatten()
}

fn icon(bundle_id: &CStr) -> Option<String> {
    extern "C" {
        fn solum_app_icon(bundle_id: *const c_char) -> *mut c_char;
    }
    let png = unsafe { solum_app_icon(bundle_id.as_ptr()) };
    if png.is_null() {
        return None;
    }
    let text = unsafe { CStr::from_ptr(png) }
        .to_str()
        .ok()
        .map(str::to_owned);
    unsafe { libc::free(png.cast()) };
    text
}

#[tauri::command]
pub async fn app_icon(window: WebviewWindow, bundle_id: String) -> Result<Option<String>, String> {
    if !crate::managed_daemon::trusted_window(&window) {
        return Err("Unavailable".into());
    }
    let Some(bundle_id) = named(&bundle_id) else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || icon(&bundle_id))
        .await
        .map_err(|_| "Unavailable".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};

    #[test]
    fn only_a_bundle_id_is_looked_up() {
        for id in ["com.apple.finder", "us.zoom.xos", "org.example_2.App-Name"] {
            assert!(named(id).is_some(), "{id}");
        }
        let long = "a".repeat(256);
        for id in [
            "",
            "/Applications/Safari.app",
            "com.apple.finder\0",
            "com apple",
            "com.애플",
            long.as_str(),
        ] {
            assert!(named(id).is_none(), "{id}");
        }
    }

    #[test]
    fn an_app_of_this_mac_has_a_small_picture_and_any_other_none() {
        let png = STANDARD.decode(icon(c"com.apple.finder").unwrap()).unwrap();
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
        // The width and the height, right after the name of the first part.
        assert_eq!(png[16..24], [0, 0, 0, 64, 0, 0, 0, 64]);
        assert_eq!(icon(c"example.invalid.no-such-app"), None);
    }
}
