//! The display that somebody looks at.

/// The pointer comes in pixels of the main display. A Mac and GTK look a display up by points, Windows by pixels.
fn lookup(pointer: (f64, f64), main_scale: f64) -> (f64, f64) {
    let scale = if cfg!(windows) || main_scale <= 0.0 { 1.0 } else { main_scale };
    (pointer.0 / scale, pointer.1 / scale)
}

/// The display under the pointer, or else the main one.
pub fn under_pointer(app: &tauri::AppHandle) -> Option<tauri::Monitor> {
    let main = app.primary_monitor().ok().flatten();
    let scale = main.as_ref().map_or(1.0, |display| display.scale_factor());
    app.cursor_position()
        .ok()
        .and_then(|at| {
            let (x, y) = lookup((at.x, at.y), scale);
            app.monitor_from_point(x, y).ok().flatten()
        })
        .or(main)
}

/// Puts a window where `position` and `size` say in the pixels of a display with this scale. The window itself would read
/// them with the scale of the display on which it still stands.
#[cfg(target_os = "macos")]
pub fn place(
    window: &tauri::WebviewWindow,
    scale: f64,
    position: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
) -> tauri::Result<()> {
    window.set_size(size.to_logical::<f64>(scale))?;
    window.set_position(position.to_logical::<f64>(scale))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_pointer_is_looked_up_in_the_units_of_the_displays() {
        // 800, 500 on a main display with two pixels for a point, which ends at 1440. In pixels that is on the one beside it.
        let found = lookup((1600.0, 1000.0), 2.0);
        assert_eq!(found, if cfg!(windows) { (1600.0, 1000.0) } else { (800.0, 500.0) });
        assert_eq!(lookup((800.0, 500.0), 0.0), (800.0, 500.0));
    }
}
