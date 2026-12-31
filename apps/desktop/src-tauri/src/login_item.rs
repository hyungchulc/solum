//! Launch at login (#149, #759). The system holds the state; Solum stores none of its own.
use tauri::{AppHandle, Manager, WebviewWindow};

#[cfg(target_os = "macos")]
mod system {
    pub(super) fn status_name(raw: i32) -> &'static str {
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

    pub fn status(_: &tauri::AppHandle) -> &'static str {
        status_name(unsafe { solum_login_item_status() })
    }
    pub fn set(_: &tauri::AppHandle, enabled: bool) -> bool {
        unsafe { solum_login_item_set(enabled) }
    }
}

#[cfg(target_os = "linux")]
mod system {
    use crate::autostart::Autostart;
    use tauri::Manager;

    fn autostart(app: &tauri::AppHandle) -> Option<Autostart> {
        let started = tauri::utils::platform::current_exe().ok()?;
        // An AppImage runs from a folder that is gone after it, so its own file is what a login starts. Only when this
        // program is in there: another AppImage may have started Solum, and left the two names in its surroundings.
        let env = app.env();
        let program = match (env.appimage, env.appdir) {
            (Some(image), Some(folder)) if started.starts_with(&folder) => image.into(),
            _ => started,
        };
        Some(Autostart::new(&app.path().config_dir().ok()?, &program))
    }
    pub fn status(app: &tauri::AppHandle) -> &'static str {
        autostart(app).map_or("unknown", |entry| entry.status())
    }
    pub fn set(app: &tauri::AppHandle, enabled: bool) -> bool {
        autostart(app).is_some_and(|entry| entry.set(enabled).is_ok())
    }
}

#[tauri::command]
pub async fn login_item_status(window: WebviewWindow) -> Result<&'static str, String> {
    if window.label() != "main" {
        return Err("Unavailable".into());
    }
    // A development build is nothing that the system could start.
    if tauri::is_dev() {
        return Ok("unsupported");
    }
    let app: AppHandle = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || system::status(&app))
        .await
        .map_err(|_| "Login item unavailable".into())
}

// Called only by the switch in Settings, never at startup, from a setting, a restore or an agent.
#[tauri::command]
pub async fn set_login_item(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    if !crate::desktop_actions::trusted(&window) {
        return Err("Unavailable".into());
    }
    let app: AppHandle = window.app_handle().clone();
    let done = tauri::async_runtime::spawn_blocking(move || system::set(&app, enabled))
        .await
        .map_err(|_| "Login item unavailable")?;
    done.then_some(())
        .ok_or_else(|| "The system refused the change".into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::system::status_name;
    #[test]
    fn only_the_enabled_status_reads_as_on() {
        assert_eq!(status_name(1), "enabled");
        assert_eq!(status_name(2), "requires-approval");
        assert_eq!((status_name(0), status_name(3)), ("disabled", "disabled"));
        assert_eq!(status_name(-1), "unsupported");
        assert_eq!((status_name(4), status_name(-2)), ("unknown", "unknown"));
    }
}
