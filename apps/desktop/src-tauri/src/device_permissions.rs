//! macOS device authorization, separate from feature enablement and data access.
use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};

extern "C" {
    fn solum_device_microphone() -> i32;
    fn solum_device_speech() -> i32;
    fn solum_device_screen() -> i32;
    fn solum_device_notifications() -> i32;
    fn solum_device_action(action: i32) -> i32;
    fn solum_apple_ask_mail() -> i32;
    fn solum_apple_ask_notes() -> i32;
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum State {
    Prompt,
    Restricted,
    Denied,
    Granted,
    Limited,
    Missing,
    Unknown,
}

fn state(raw: i32) -> State {
    match raw {
        0 => State::Prompt,
        1 => State::Restricted,
        2 => State::Denied,
        3 => State::Granted,
        _ => State::Unknown,
    }
}

#[derive(Serialize)]
pub struct Status {
    screen: State,
    microphone: State,
    speech: State,
    notifications: State,
}

fn checked(screen: i32, microphone: i32, speech: i32, notifications: i32) -> Status {
    Status {
        screen: match screen {
            3 => State::Granted,
            4 => State::Missing,
            _ => State::Unknown,
        },
        microphone: state(microphone),
        speech: state(speech),
        notifications: match notifications {
            5 => State::Limited,
            other => state(other),
        },
    }
}

const UNAVAILABLE: &str = "Device permission unavailable.";

#[tauri::command]
pub async fn device_permission_status(window: WebviewWindow) -> Result<Status, String> {
    if !crate::speech_permission::packaged_main(&window) {
        return Err(UNAVAILABLE.into());
    }
    tauri::async_runtime::spawn_blocking(|| unsafe {
        checked(
            solum_device_screen(),
            solum_device_microphone(),
            solum_device_speech(),
            solum_device_notifications(),
        )
    })
    .await
    .map_err(|_| UNAVAILABLE.into())
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Action {
    Microphone,
    Notifications,
    NotificationSettings,
    AutomationSettings,
    Screen,
}

#[tauri::command]
pub fn device_permission_action(window: WebviewWindow, action: Action) -> Result<(), String> {
    if !crate::speech_permission::trusted(&window) {
        return Err(UNAVAILABLE.into());
    }
    let code = match action {
        Action::Microphone => 0,
        Action::Notifications => 1,
        Action::NotificationSettings => 2,
        Action::AutomationSettings => 3,
        Action::Screen => 4,
    };
    if unsafe { solum_device_action(code) } != 1 {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}

// The Apple Event Manager may wait on the person. Never call it on the main thread.
#[tauri::command]
pub async fn request_mail_automation(window: WebviewWindow) -> Result<(), String> {
    request_automation(window, solum_apple_ask_mail).await
}

#[tauri::command]
pub async fn request_notes_automation(window: WebviewWindow) -> Result<(), String> {
    request_automation(window, solum_apple_ask_notes).await
}

async fn request_automation(
    window: WebviewWindow,
    request: unsafe extern "C" fn() -> i32,
) -> Result<(), String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    if !crate::speech_permission::trusted(&window) {
        return Err(UNAVAILABLE.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        if std::time::Instant::now() >= deadline || !crate::speech_permission::trusted(&window) {
            return Err(UNAVAILABLE.to_string());
        }
        match unsafe { request() } {
            2 | 4 => Ok(()),
            _ => Err(UNAVAILABLE.to_string()),
        }
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

#[tauri::command]
pub fn reopen_for_permissions(window: WebviewWindow) -> Result<(), String> {
    if !crate::speech_permission::trusted(&window) {
        return Err(UNAVAILABLE.into());
    }
    window.app_handle().request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_is_scoped_to_each_framework() {
        let found = checked(4, 0, 1, 5);
        assert_eq!(found.screen, State::Missing);
        assert_eq!(found.microphone, State::Prompt);
        assert_eq!(found.speech, State::Restricted);
        assert_eq!(found.notifications, State::Limited);
        assert_eq!(state(2), State::Denied);
        assert_eq!(state(3), State::Granted);
        for code in [-1, 4, 5, 99] {
            assert_eq!(state(code), State::Unknown);
        }
        assert_eq!(checked(0, 3, 3, -1).screen, State::Unknown);
    }

    #[test]
    fn actions_have_no_arbitrary_target_or_data_channel() {
        for value in ["settings", "contacts", "camera", "url", "photos", "mail"] {
            assert!(serde_json::from_value::<Action>(value.into()).is_err());
        }
    }
}
