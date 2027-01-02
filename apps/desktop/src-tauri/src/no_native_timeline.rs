//! What the shared connection asks about the Timeline and Quick Ask windows, on a system without
//! them. Such a window never exists here, so none can be trusted, shown or closing.
use tauri::WebviewWindow;

pub const LABEL: &str = "native-timeline";
pub fn owns(_window: &WebviewWindow) -> bool {
    false
}
/// Only links and files that are saved ask this, and they are not on Windows yet (#759).
#[cfg(target_os = "linux")]
pub fn presented(_window: &WebviewWindow) -> bool {
    false
}
pub fn preparing(_window: &WebviewWindow) -> bool {
    false
}
pub fn closing(_window: &WebviewWindow) -> bool {
    false
}
pub fn over_the_screen() -> bool {
    false
}
pub fn current_opening(_opening: Option<u64>) -> bool {
    false
}
