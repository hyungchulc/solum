// Fixed, reversible first-run window presentation. The trusted main renderer
// keeps its existing IPC authority; no new webview, OS preference or saved size.
use std::sync::Mutex;
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Clone, Copy)]
struct Snapshot {
    window_token: usize,
    size: PhysicalSize<u32>,
    position: PhysicalPosition<i32>,
    maximized: bool,
    min: Option<LogicalSize<f64>>,
    max: Option<LogicalSize<f64>>,
}
static BEFORE: Mutex<Option<Snapshot>> = Mutex::new(None);

fn compact_size(width: f64, height: f64) -> LogicalSize<f64> {
    LogicalSize::new(
        860.0_f64.min((width - 24.0).max(320.0)),
        660.0_f64.min((height - 24.0).max(320.0)),
    )
}
fn apply_snapshot(window: &WebviewWindow, old: Snapshot) -> Result<(), String> {
    window
        .set_min_size(old.min)
        .map_err(|_| "Setup window unavailable")?;
    window
        .set_max_size(old.max)
        .map_err(|_| "Setup window unavailable")?;
    // If the person deliberately entered native fullscreen during setup, do not exit their Space.
    if window
        .is_fullscreen()
        .map_err(|_| "Setup window unavailable")?
    {
        return Ok(());
    }
    if window
        .is_maximized()
        .map_err(|_| "Setup window unavailable")?
    {
        window
            .unmaximize()
            .map_err(|_| "Setup window unavailable")?;
    }
    window
        .set_size(old.size)
        .map_err(|_| "Setup window unavailable")?;
    window
        .set_position(old.position)
        .map_err(|_| "Setup window unavailable")?;
    if old.maximized {
        window.maximize().map_err(|_| "Setup window unavailable")?;
    }
    Ok(())
}
fn mode(window: &WebviewWindow, active: bool) -> Result<(), String> {
    // This function runs on the main thread, with one process-local snapshot.
    let mut before = BEFORE.lock().map_err(|_| "Setup window unavailable")?;
    let window_token = window.ns_window().map_err(|_| "Setup window unavailable")? as usize;
    // A destroyed/recreated main window cannot inherit the old window geometry.
    if before.is_some_and(|old| old.window_token != window_token) {
        *before = None;
    }
    if !active {
        if let Some(old) = *before {
            apply_snapshot(window, old)?;
            *before = None;
        }
        return Ok(());
    }
    if before.is_some() {
        return Ok(());
    }
    // Do not disrupt an existing OS fullscreen Space. The app still displays
    // the standalone centered setup shell inside it.
    if window
        .is_fullscreen()
        .map_err(|_| "Setup window unavailable")?
    {
        return Ok(());
    }
    let config = window
        .app_handle()
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == "main")
        .ok_or("Setup window unavailable")?;
    let logical_pair =
        |w: Option<f64>, h: Option<f64>| w.zip(h).map(|(w, h)| LogicalSize::new(w, h));
    let old = Snapshot {
        window_token,
        size: window
            .inner_size()
            .map_err(|_| "Setup window unavailable")?,
        position: window
            .outer_position()
            .map_err(|_| "Setup window unavailable")?,
        maximized: window
            .is_maximized()
            .map_err(|_| "Setup window unavailable")?,
        min: logical_pair(config.min_width, config.min_height),
        max: logical_pair(config.max_width, config.max_height),
    };
    let monitor = window
        .current_monitor()
        .map_err(|_| "Setup window unavailable")?
        .ok_or("Setup window unavailable")?;
    let logical = monitor
        .work_area()
        .size
        .to_logical::<f64>(monitor.scale_factor());
    let target = compact_size(logical.width, logical.height);
    let minimum = LogicalSize::new(560.0_f64.min(target.width), 480.0_f64.min(target.height));
    *before = Some(old);
    let result = (|| {
        if old.maximized {
            window
                .unmaximize()
                .map_err(|_| "Setup window unavailable")?;
        }
        window
            .set_max_size::<LogicalSize<f64>>(None)
            .map_err(|_| "Setup window unavailable")?;
        window
            .set_min_size(Some(minimum))
            .map_err(|_| "Setup window unavailable")?;
        window
            .set_size(target)
            .map_err(|_| "Setup window unavailable")?;
        window.center().map_err(|_| "Setup window unavailable")?;
        Ok(())
    })();
    if result.is_err() && apply_snapshot(window, old).is_ok() {
        *before = None;
    }
    result
}
#[tauri::command]
pub async fn setup_window_mode(window: WebviewWindow, active: bool) -> Result<(), String> {
    let owned = window.url().ok().is_some_and(|url| {
        (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
            || (matches!(url.scheme(), "http" | "https")
                && url.host_str() == Some("tauri.localhost")
                && url.port().is_none())
            || (tauri::is_dev()
                && url.scheme() == "http"
                && url.host_str() == Some("127.0.0.1")
                && url.port() == Some(1420))
    });
    if window.label() != "main" || !owned {
        return Err("Setup window unavailable".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(mode(&target, active));
        })
        .map_err(|_| "Setup window unavailable")?;
    rx.recv().map_err(|_| "Setup window unavailable")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fits_compact_size_in_display_work_area() {
        assert_eq!(compact_size(1440.0, 900.0), LogicalSize::new(860.0, 660.0));
        assert_eq!(compact_size(800.0, 600.0), LogicalSize::new(776.0, 576.0));
    }
}
