//! The question before a link opens or a file is saved, and the opening, with GTK. On a Mac
//! `desktop_actions` does the same with AppKit.
use crate::desktop_actions::{review_copy, trusted};
use gtk::{glib, prelude::*};
use std::{
    cell::Cell,
    path::PathBuf,
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;

const UNAVAILABLE: &str = "Desktop action unavailable.";
const REVIEW: Duration = Duration::from_secs(120);

/// Shows a question with a title, its detail, a no and a yes. `answered` hears once what it was, and a
/// no when nobody answers. It comes later: waiting for it here would stop the whole window.
pub fn ask(
    parent: &gtk::ApplicationWindow,
    [title, detail, cancel, confirm]: [&str; 4],
    answered: impl FnOnce(bool) + 'static,
) {
    let dialog = gtk::MessageDialog::new(
        Some(parent),
        gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
        gtk::MessageType::Question,
        gtk::ButtonsType::None,
        title,
    );
    dialog.set_secondary_text(Some(detail));
    dialog.add_button(cancel, gtk::ResponseType::Cancel);
    dialog.add_button(confirm, gtk::ResponseType::Accept);
    // Return does not confirm by accident.
    dialog.set_default_response(gtk::ResponseType::Cancel);
    let answered = Cell::new(Some(answered));
    dialog.connect_response(move |dialog, response| {
        dialog.hide();
        if let Some(answered) = answered.take() {
            answered(response == gtk::ResponseType::Accept);
        }
        // SAFETY: nothing here uses the dialog after its answer.
        unsafe { dialog.destroy() };
    });
    let weak = dialog.downgrade();
    glib::timeout_add_local_once(REVIEW, move || {
        if let Some(dialog) = weak.upgrade() {
            dialog.response(gtk::ResponseType::Cancel);
        }
    });
    dialog.present();
}

/// Shows the window of the desktop for a folder. `answered` hears once which one was picked, and nothing when it was closed.
pub fn choose_folder(
    parent: &gtk::ApplicationWindow,
    start: &str,
    answered: impl FnOnce(Option<PathBuf>) + 'static,
) {
    let chooser = gtk::FileChooserNative::new(
        None,
        Some(parent),
        gtk::FileChooserAction::SelectFolder,
        None,
        None,
    );
    chooser.set_modal(true);
    chooser.set_create_folders(true);
    if start.starts_with('/') {
        chooser.set_current_folder(start);
    }
    let answered = Cell::new(Some(answered));
    // GTK itself does not keep it, so the answer does.
    let kept = Cell::new(Some(chooser.clone()));
    chooser.connect_response(move |chooser, response| {
        if let Some(answered) = answered.take() {
            answered(
                (response == gtk::ResponseType::Accept)
                    .then(|| chooser.filename())
                    .flatten(),
            );
        }
        kept.take();
    });
    chooser.show();
}

pub async fn review(
    window: &WebviewWindow,
    detail: String,
    save: bool,
    language: &str,
) -> Result<bool, String> {
    let (title, cancel, confirm) = review_copy(language, save);
    let (tx, rx) = mpsc::sync_channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let parent = owner.gtk_window().ok().filter(|_| trusted(&owner));
            let Some(parent) = parent else {
                let _ = tx.send(false);
                return;
            };
            ask(&parent, [title, &detail, cancel, confirm], move |yes| {
                let _ = tx.try_send(yes);
            });
        })
        .map_err(|_| UNAVAILABLE)?;
    let owner = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let accepted = rx.recv_timeout(REVIEW + Duration::from_secs(5))?;
        // The desktop gives the focus back a moment after the dialog is gone, and the step that
        // follows asks for it.
        let deadline = Instant::now() + Duration::from_secs(2);
        while accepted && !trusted(&owner) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(accepted)
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
    .map_err(|_: mpsc::RecvTimeoutError| UNAVAILABLE.to_owned())
}

pub async fn open(
    window: &WebviewWindow,
    url: String,
    current: impl FnOnce() -> bool + Send + 'static,
) -> Result<(), String> {
    let (tx, rx) = mpsc::sync_channel(1);
    let owner = window.clone();
    let deadline = Instant::now() + Duration::from_secs(3);
    window
        .run_on_main_thread(move || {
            let opened = Instant::now() < deadline
                && trusted(&owner)
                && current()
                && owner.gtk_window().is_ok_and(|parent| {
                    gtk::show_uri_on_window(Some(&parent), &url, gtk::current_event_time()).is_ok()
                });
            let _ = tx.send(opened);
        })
        .map_err(|_| UNAVAILABLE)?;
    let opened =
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(10)))
            .await;
    match opened {
        Ok(Ok(true)) => Ok(()),
        _ => Err(UNAVAILABLE.into()),
    }
}
