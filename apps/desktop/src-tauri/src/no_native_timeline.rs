//! What the shared connection asks about the Timeline and Quick Ask windows, on a system without
//! them. Such a window never exists here, so none can be trusted, shown or closing.
use tauri::WebviewWindow;

pub const LABEL: &str = "native-timeline";
pub fn owns(_window: &WebviewWindow) -> bool {
    false
}
pub fn presented(_window: &WebviewWindow) -> bool {
    false
}
pub fn preparing(_window: &WebviewWindow) -> bool {
    false
}
pub fn closing(_window: &WebviewWindow) -> bool {
    false
}
