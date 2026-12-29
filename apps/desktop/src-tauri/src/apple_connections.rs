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
}

impl AppleService {
    const ALL: [Self; 4] = [
        Self::Contacts,
        Self::Calendar,
        Self::Reminders,
        Self::Location,
    ];
    fn id(self) -> i32 {
        match self {
            Self::Contacts => 0,
            Self::Calendar => 1,
            Self::Reminders => 2,
            Self::Location => 3,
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
        4 if service == AppleService::Contacts => Permission::Limited,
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
    fn solum_apple_permission_status(service: i32) -> i32;
    fn solum_apple_permission_pending(service: i32) -> i32;
    fn solum_apple_request_permission(service: i32) -> i32;
    fn solum_apple_verify_container_count(service: i32) -> i32;
}

fn trusted(window: &WebviewWindow) -> bool {
    !tauri::is_dev()
        && window.label() == "main"
        && window.url().ok().is_some_and(|url| {
            ((url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                || (matches!(url.scheme(), "http" | "https")
                    && url.host_str() == Some("tauri.localhost")))
                && url.port().is_none()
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

#[tauri::command]
pub async fn request_apple_connection_permission(
    window: WebviewWindow,
    service: AppleService,
) -> Result<(), String> {
    if !trusted(&window) {
        return Err("Invalid native caller.".into());
    }
    // Marshal to the app main run loop; callback contains only an integer result.
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let _ = tx.send(unsafe { solum_apple_request_permission(service.id()) });
        })
        .map_err(|_| "Apple permission request unavailable.")?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(3))
    })
    .await
    .map_err(|_| "Apple permission request unavailable.")?
    .map_err(|_| "Apple permission request unavailable.")?;
    match result {
        0 | 1 => Ok(()),
        -2 => Err("This app bundle is missing the required Apple permission description.".into()),
        _ => Err("Apple permission request unavailable.".into()),
    }
}

#[tauri::command]
pub async fn verify_apple_connection_access(
    window: WebviewWindow,
    service: AppleService,
) -> Result<u32, String> {
    if !trusted(&window) || service == AppleService::Location {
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn status_does_not_infer_read_permission() {
        assert_eq!(permission(AppleService::Calendar, 4), Permission::WriteOnly);
        assert_eq!(permission(AppleService::Contacts, 4), Permission::Limited);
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
