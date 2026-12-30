//! Where this Mac is, once, for one press of the user in the focused main window of the packaged app (#490).
//! It never asks for the permission: that is `request_apple_connection_permission`, after a press of its own.
//! Only the window gets the answer, over the app's own IPC. No socket, no file and no other window has a way to it.
use crate::position::{
    permission, refusal, whereabouts, LocationPermission, Nowhere, RawPosition, Whereabouts,
};
use serde::Serialize;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::WebviewWindow;

extern "C" {
    fn solum_apple_permission_status(service: i32) -> i32;
    fn solum_apple_permission_pending(service: i32) -> i32;
    fn solum_location_services_on() -> i32;
    fn solum_location_full() -> i32;
    fn solum_location_start(exact: i32) -> i32;
    fn solum_location_stop();
    fn solum_location_result(position: *mut RawPosition) -> i32;
}

/// `LocationID` in apple_connections.m.
const LOCATION: i32 = 3;
const LOOK: Duration = Duration::from_secs(20);
const UNAVAILABLE: &str = "The location of this Mac is unavailable.";
static LOOKING: AtomicBool = AtomicBool::new(false);

fn trusted(window: &WebviewWindow) -> bool {
    !tauri::is_dev()
        && window.label() == "main"
        && window.url().ok().is_some_and(|url| {
            url.scheme() == "tauri"
                && url.host_str() == Some("localhost")
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
        })
}
fn focused(window: &WebviewWindow) -> bool {
    trusted(window) && window.is_focused().unwrap_or(false)
}

/// On the main thread, and not at all when that comes too late.
async fn on_main<T: Send + 'static>(
    window: &WebviewWindow,
    action: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let deadline = Instant::now() + Duration::from_secs(3);
    let expired = Arc::new(AtomicBool::new(false));
    let guard = expired.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            if !guard.load(Ordering::Acquire) && Instant::now() < deadline {
                let _ = tx.send(action());
            }
        })
        .map_err(|_| UNAVAILABLE)?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = rx.recv_timeout(deadline.saturating_duration_since(Instant::now()));
        if result.is_err() {
            expired.store(true, Ordering::Release);
        }
        result
    })
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(|_| UNAVAILABLE.into())
}

async fn now_allowed() -> Result<LocationPermission, String> {
    tauri::async_runtime::spawn_blocking(|| unsafe {
        permission(
            solum_location_services_on() == 1,
            solum_apple_permission_status(LOCATION),
        )
    })
    .await
    .map_err(|_| UNAVAILABLE.into())
}

#[derive(Serialize)]
pub struct LocationState {
    permission: LocationPermission,
    /// Whether macOS would give the exact position. Missing while it gives none.
    full: Option<bool>,
    pending: bool,
}

/// Asks the user nothing, and looks up no position.
#[tauri::command]
pub async fn apple_location_state(window: WebviewWindow) -> Result<LocationState, String> {
    if !trusted(&window) {
        return Err(UNAVAILABLE.into());
    }
    let permission = now_allowed().await?;
    let full = if permission == LocationPermission::Allowed {
        match on_main(&window, || unsafe { solum_location_full() }).await? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    } else {
        None
    };
    Ok(LocationState {
        permission,
        full,
        pending: unsafe { solum_apple_permission_pending(LOCATION) } != 0,
    })
}

/// Lets the next one in, also after an error.
struct Turn;
impl Drop for Turn {
    fn drop(&mut self) {
        LOOKING.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn apple_location_once(
    window: WebviewWindow,
    exact: bool,
) -> Result<Whereabouts, String> {
    if !focused(&window) {
        return Err(UNAVAILABLE.into());
    }
    if LOOKING.swap(true, Ordering::AcqRel) {
        return Err("Solum is looking up the position already.".into());
    }
    let _turn = Turn;
    if let Some(why) = refusal(now_allowed().await?) {
        return Ok(Whereabouts::Nowhere(why));
    }
    let caller = window.clone();
    let started = on_main(&window, move || {
        if focused(&caller) {
            unsafe { solum_location_start(i32::from(exact)) }
        } else {
            -1
        }
    })
    .await;
    let answer = match started {
        Ok(1) => wait(exact).await,
        Ok(_) => Err(UNAVAILABLE.into()),
        Err(failure) => Err(failure),
    };
    // Whatever came of it, nothing of it stays, however late the main thread gets to it. The next start comes after it there.
    let _ = window.run_on_main_thread(|| unsafe { solum_location_stop() });
    answer
}

async fn wait(exact: bool) -> Result<Whereabouts, String> {
    let deadline = Instant::now() + LOOK;
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut raw = RawPosition::default();
        match unsafe { solum_location_result(&mut raw) } {
            0 => continue,
            1 => {
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| UNAVAILABLE)?
                    .as_millis() as u64;
                return Ok(whereabouts(raw, exact, now));
            }
            // It was taken back in between, or only macOS knows why. The permission itself says which.
            3 => {
                return Ok(Whereabouts::Nowhere(
                    refusal(now_allowed().await?).unwrap_or(Nowhere::Denied),
                ))
            }
            _ => return Ok(Whereabouts::Nowhere(Nowhere::Unknown)),
        }
    }
    Ok(Whereabouts::Nowhere(Nowhere::Timeout))
}
