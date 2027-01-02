//! The window of the system in which somebody picks a folder, or a file too, for a field that holds
//! its path. The page hears only what was picked there.
use crate::desktop_actions::{trusted, ActionGuard};
use std::sync::mpsc::{sync_channel, SyncSender};
use tauri::WebviewWindow;

const UNAVAILABLE: &str = "Desktop action unavailable.";

/// `None` when the window was closed without a choice.
#[tauri::command]
pub async fn choose_path(
    window: WebviewWindow,
    start: String,
    files: bool,
) -> Result<Option<String>, String> {
    let _guard = ActionGuard::acquire().ok_or(UNAVAILABLE)?;
    // Only main has such a field.
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    let (picked, answer) = sync_channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            if trusted(&owner) {
                show(&owner, &start, files, picked);
            }
        })
        .map_err(|_| UNAVAILABLE)?;
    // It may stay open for as long as somebody looks for the folder. Where it could not be shown, nobody is left to answer.
    tauri::async_runtime::spawn_blocking(move || answer.recv())
        .await
        .map_err(|_| UNAVAILABLE.to_owned())?
        .map_err(|_| UNAVAILABLE.to_owned())
}

#[cfg(target_os = "macos")]
fn show(owner: &WebviewWindow, start: &str, files: bool, picked: SyncSender<Option<String>>) {
    use std::ffi::{c_char, c_void, CStr, CString};
    type Picked = SyncSender<Option<String>>;
    extern "C" {
        fn solum_choose_path(
            window: *mut c_void,
            start: *const c_char,
            files: bool,
            context: *mut c_void,
            done: extern "C" fn(*mut c_void, *const c_char),
        ) -> bool;
    }
    extern "C" fn done(context: *mut c_void, path: *const c_char) {
        // SAFETY: `context` is the box from below, and AppKit calls this once. The text is there until this returns.
        let (picked, path) = unsafe {
            let text = (!path.is_null()).then(|| CStr::from_ptr(path));
            (Box::from_raw(context.cast::<Picked>()), text)
        };
        let _ = picked.try_send(path.map(|path| path.to_string_lossy().into_owned()));
    }
    let (Ok(window), Ok(start)) = (owner.ns_window(), CString::new(start)) else {
        return;
    };
    let context = Box::into_raw(Box::new(picked));
    // SAFETY: on the main thread, with the window of `owner`. When it was not shown, `done` is never called.
    unsafe {
        if !solum_choose_path(window, start.as_ptr(), files, context.cast(), done) {
            drop(Box::from_raw(context));
        }
    }
}

#[cfg(target_os = "linux")]
fn show(owner: &WebviewWindow, start: &str, files: bool, picked: SyncSender<Option<String>>) {
    // GTK has no window for both, and the page does not ask for one.
    if files {
        return;
    }
    if let Ok(parent) = owner.gtk_window() {
        crate::linux_dialog::choose_folder(&parent, start, move |path| {
            let _ = picked.try_send(path.map(|path| path.to_string_lossy().into_owned()));
        });
    }
}
