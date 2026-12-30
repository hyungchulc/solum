//! Launch at login (#149). macOS holds the state; Solum stores none of its own.
use tauri::WebviewWindow;

fn status_name(raw: i32) -> &'static str {
    match raw {
        1 => "enabled",
        2 => "requires-approval",
        // An app that was never registered reads as notFound (3), not as notRegistered (0).
        0 | 3 => "disabled",
        -1 => "unsupported",
        _ => "unknown",
    }
}

extern "C" {
    fn solum_login_item_status() -> i32;
    fn solum_login_item_set(enabled: bool) -> bool;
}

#[tauri::command]
pub async fn login_item_status(window: WebviewWindow) -> Result<&'static str, String> {
    if window.label() != "main" {
        return Err("Unavailable".into());
    }
    // A development build is no app bundle that macOS could start.
    if tauri::is_dev() {
        return Ok("unsupported");
    }
    tauri::async_runtime::spawn_blocking(|| status_name(unsafe { solum_login_item_status() }))
        .await
        .map_err(|_| "Login item unavailable".into())
}

// Called only by the switch in Settings, never at startup, from a setting, a restore or an agent.
#[tauri::command]
pub async fn set_login_item(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    if !crate::desktop_actions::trusted(&window) {
        return Err("Unavailable".into());
    }
    let done = tauri::async_runtime::spawn_blocking(move || unsafe { solum_login_item_set(enabled) })
        .await
        .map_err(|_| "Login item unavailable")?;
    done.then_some(()).ok_or_else(|| "macOS refused the change".into())
}

#[cfg(test)]
mod tests {
    use super::status_name;
    #[test]
    fn only_the_enabled_status_reads_as_on() {
        assert_eq!(status_name(1), "enabled");
        assert_eq!(status_name(2), "requires-approval");
        assert_eq!((status_name(0), status_name(3)), ("disabled", "disabled"));
        assert_eq!(status_name(-1), "unsupported");
        assert_eq!((status_name(4), status_name(-2)), ("unknown", "unknown"));
    }
}
