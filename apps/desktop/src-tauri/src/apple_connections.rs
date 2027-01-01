//! Device-only Apple permission catalog. Native shell never reads personal records
//! or exposes these permissions as a connected data source to models/agents.
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AppleService {
    Contacts,
    Calendar,
    Reminders,
    Location,
    Photos,
}

impl AppleService {
    const ALL: [Self; 5] = [
        Self::Contacts,
        Self::Calendar,
        Self::Reminders,
        Self::Location,
        Self::Photos,
    ];
    fn id(self) -> i32 {
        match self {
            Self::Contacts => 0,
            Self::Calendar => 1,
            Self::Reminders => 2,
            Self::Location => 3,
            Self::Photos => 4,
        }
    }
}
#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
enum Permission {
    NotAsked,
    Restricted,
    Denied,
    Allowed,
    WriteOnly,
    Limited,
    Unknown,
}

fn permission(service: AppleService, status: i32) -> Permission {
    match status {
        0 => Permission::NotAsked,
        1 => Permission::Restricted,
        2 => Permission::Denied,
        3 => Permission::Allowed,
        4 if service == AppleService::Calendar => Permission::WriteOnly,
        4 if matches!(service, AppleService::Contacts | AppleService::Photos) => {
            Permission::Limited
        }
        // macOS CoreLocation authorized is 3; do not infer other values.
        _ => Permission::Unknown,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplePermission {
    service: AppleService,
    permission: Permission,
    pending: bool,
}

extern "C" {
    fn solum_apple_mail_read_preflight() -> i32;
    fn solum_apple_notes_read_preflight() -> i32;
    fn solum_apple_permission_status(service: i32) -> i32;
    fn solum_apple_permission_pending(service: i32) -> i32;
    fn solum_apple_request_permission(service: i32) -> i32;
    fn solum_apple_verify_container_count(service: i32) -> i32;
    fn solum_apple_open_permission_settings(service: i32) -> i32;
}

fn trusted(window: &WebviewWindow) -> bool {
    !tauri::is_dev()
        && window.label() == "main"
        && window.url().ok().is_some_and(|url| {
            ((url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                || (matches!(url.scheme(), "http" | "https")
                    && url.host_str() == Some("tauri.localhost")))
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
        })
}
#[tauri::command]
pub fn apple_connection_permissions(window: WebviewWindow) -> Result<Vec<ApplePermission>, String> {
    if !trusted(&window) {
        return Err("Apple connections are available only in the packaged main window.".into());
    }
    Ok(AppleService::ALL
        .into_iter()
        .map(|service| ApplePermission {
            service,
            permission: permission(service, unsafe {
                solum_apple_permission_status(service.id())
            }),
            pending: unsafe { solum_apple_permission_pending(service.id()) } != 0,
        })
        .collect())
}

// Only the currently focused packaged main window may request a system
// action. Recheck in the dispatched closure and fail closed if it runs late.
async fn main_action(
    window: WebviewWindow,
    service: AppleService,
    action: unsafe extern "C" fn(i32) -> i32,
) -> Result<i32, String> {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use std::time::{Duration, Instant};
    if !trusted(&window) || !window.is_focused().unwrap_or(false) {
        return Err("Invalid native caller.".into());
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    let expired = Arc::new(AtomicBool::new(false));
    let guard = expired.clone();
    let caller = window.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let result = if guard.load(Ordering::Acquire)
                || Instant::now() >= deadline
                || !trusted(&caller)
                || !caller.is_focused().unwrap_or(false)
            {
                -1
            } else {
                unsafe { action(service.id()) }
            };
            let _ = tx.send(result);
        })
        .map_err(|_| "Apple system action unavailable.")?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let result = rx.recv_timeout(deadline.saturating_duration_since(Instant::now()));
        if result.is_err() {
            expired.store(true, Ordering::Release);
        }
        result
    })
    .await
    .map_err(|_| "Apple system action unavailable.")?
    .map_err(|_| "Apple system action unavailable.")?;
    Ok(result)
}
#[tauri::command]
pub async fn request_apple_connection_permission(
    window: WebviewWindow,
    service: AppleService,
) -> Result<(), String> {
    match main_action(window, service, solum_apple_request_permission).await? {
        0 | 1 => Ok(()),
        -2 => Err("This app bundle is missing the required Apple permission description.".into()),
        _ => Err("Apple permission request unavailable.".into()),
    }
}
#[tauri::command]
pub async fn open_apple_permission_settings(
    window: WebviewWindow,
    service: AppleService,
) -> Result<(), String> {
    if main_action(window, service, solum_apple_open_permission_settings).await? == 1 {
        Ok(())
    } else {
        Err("Apple System Settings could not be opened.".into())
    }
}

#[tauri::command]
pub async fn verify_apple_connection_access(
    window: WebviewWindow,
    service: AppleService,
) -> Result<u32, String> {
    if !trusted(&window) || matches!(service, AppleService::Location | AppleService::Photos) {
        return Err("Invalid native verification request.".into());
    }
    // An explicit read-only count; the native bridge rechecks the current TCC status.
    let count = tauri::async_runtime::spawn_blocking(move || unsafe {
        solum_apple_verify_container_count(service.id())
    })
    .await
    .map_err(|_| "Local access could not be checked.")?;
    u32::try_from(count).map_err(|_| "Local access could not be checked.".into())
}

/// Apple Events read preflight is deliberately not a permission or connector row.
#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum MailReadPreflight {
    TargetNotRunning,
    EventPermitted,
    ConsentRequired,
    NotPermitted,
    Unavailable,
}
fn mail_preflight(status: i32) -> MailReadPreflight {
    match status {
        1 => MailReadPreflight::TargetNotRunning,
        2 => MailReadPreflight::EventPermitted,
        3 => MailReadPreflight::ConsentRequired,
        4 => MailReadPreflight::NotPermitted,
        _ => MailReadPreflight::Unavailable,
    }
}
#[tauri::command]
pub async fn check_apple_mail_read_permission(
    window: WebviewWindow,
) -> Result<MailReadPreflight, String> {
    check_read_permission(window, solum_apple_mail_read_preflight).await
}

#[tauri::command]
pub async fn check_apple_notes_read_permission(
    window: WebviewWindow,
) -> Result<MailReadPreflight, String> {
    check_read_permission(window, solum_apple_notes_read_preflight).await
}

async fn check_read_permission(
    window: WebviewWindow,
    check: unsafe extern "C" fn() -> i32,
) -> Result<MailReadPreflight, String> {
    if !trusted(&window) || !window.is_focused().unwrap_or(false) {
        return Err("Invalid native caller.".into());
    }
    // SDK documents thread safety and warns against the main thread. This
    // status-only read never supplies askUserIfNeeded=true. No late result.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    let caller = window.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .spawn(move || {
            let answer = if std::time::Instant::now() >= deadline
                || !trusted(&caller)
                || !caller.is_focused().unwrap_or(false)
            {
                MailReadPreflight::Unavailable
            } else {
                mail_preflight(unsafe { check() })
            };
            let _ = tx.send(answer);
        })
        .map_err(|_| "Apple Events preflight unavailable.")?;
    let answer = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
    })
    .await
    .map_err(|_| "Apple Events preflight unavailable.")?
    .unwrap_or(MailReadPreflight::Unavailable);
    if std::time::Instant::now() >= deadline
        || !trusted(&window)
        || !window.is_focused().unwrap_or(false)
    {
        return Ok(MailReadPreflight::Unavailable);
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mail_preflight_is_not_a_connector_and_unknown_fails_closed() {
        assert_eq!(mail_preflight(1), MailReadPreflight::TargetNotRunning);
        assert_eq!(mail_preflight(2), MailReadPreflight::EventPermitted);
        assert_eq!(mail_preflight(3), MailReadPreflight::ConsentRequired);
        assert_eq!(mail_preflight(4), MailReadPreflight::NotPermitted);
        assert_eq!(mail_preflight(0), MailReadPreflight::Unavailable);
        assert_eq!(mail_preflight(-1), MailReadPreflight::Unavailable);
    }
    #[test]
    fn status_does_not_infer_read_permission() {
        assert_eq!(permission(AppleService::Calendar, 4), Permission::WriteOnly);
        assert_eq!(permission(AppleService::Contacts, 4), Permission::Limited);
        assert_eq!(permission(AppleService::Photos, 4), Permission::Limited);
        assert_eq!(permission(AppleService::Reminders, 4), Permission::Unknown);
        assert_eq!(permission(AppleService::Location, 4), Permission::Unknown);
        for service in AppleService::ALL {
            assert_eq!(permission(service, 0), Permission::NotAsked);
            assert_eq!(permission(service, 1), Permission::Restricted);
            assert_eq!(permission(service, 2), Permission::Denied);
            assert_eq!(permission(service, 3), Permission::Allowed);
            assert_eq!(permission(service, 99), Permission::Unknown);
        }
    }
}
