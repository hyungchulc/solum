#[cfg(target_os = "macos")]
mod app_icon;
// Its texts and entries are tested on every system.
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod app_menu;
// Its decisions are tested on every Unix.
#[cfg(any(target_os = "macos", all(test, unix)))]
mod app_update;
mod apple_calendar;
#[cfg(target_os = "macos")]
mod apple_connections;
#[cfg(target_os = "macos")]
mod apple_location;
#[cfg(target_os = "linux")]
mod autostart;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod choose_path;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod desktop_actions;
#[cfg(target_os = "linux")]
mod linux_dialog;
#[cfg(target_os = "linux")]
mod linux_instance;
#[cfg(target_os = "linux")]
mod linux_media;
#[cfg(target_os = "linux")]
mod linux_session;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod login_item;
#[cfg(desktop)]
mod managed_daemon;
#[cfg(desktop)]
mod managed_transport;
// Its decisions are tested on every system.
#[cfg(any(target_os = "macos", test))]
mod mac_language;
#[cfg(target_os = "macos")]
mod media_permissions;
#[cfg(target_os = "macos")]
mod speech_permission;
#[cfg(target_os = "macos")]
mod device_permissions;
#[cfg(desktop)]
mod displays;
#[cfg(desktop)]
mod native_captions;
#[cfg(desktop)]
mod native_shortcuts;
#[cfg(target_os = "macos")]
mod native_timeline;
// The Timeline and Quick Ask windows are only on a Mac. No window elsewhere is ever one of them.
#[cfg(all(desktop, not(target_os = "macos")))]
#[path = "no_native_timeline.rs"]
mod native_timeline;
#[cfg(target_os = "macos")]
mod onboarding_window;
#[cfg(any(target_os = "macos", test))]
mod position;
#[cfg(target_os = "macos")]
mod quick_ask_apps;
#[cfg(any(target_os = "macos", test))]
mod quick_ask_size;
// Its decisions are tested on every system.
#[cfg(any(target_os = "macos", test))]
mod quick_write;
// Its decisions are tested on every system.
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod timeline_dock;
#[cfg(desktop)]
mod tray;
// What it decides is tested on every system.
#[cfg(any(windows, test))]
mod windows_session;
use serde::Serialize;
#[cfg(desktop)]
use tauri::Manager;
use tauri_plugin_notification::NotificationExt;

const DAEMON_URL: &str = "http://127.0.0.1:47821";

#[derive(Serialize)]
pub struct RuntimeInfo {
    pub app_name: String,
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub daemon_url: Option<String>,
}

#[tauri::command]
fn get_runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        app_name: "Solum".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        daemon_url: tauri::is_dev().then(|| DAEMON_URL.to_string()),
    }
}

fn nonempty_env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|value| !value.is_empty())
}

#[tauri::command]
fn default_workspace_dir(window: tauri::WebviewWindow) -> Result<String, String> {
    if matches!(
        window.label(),
        "native-timeline" | "captions-overlay" | "quick-write"
    ) {
        return Err("Unavailable".into());
    }
    let home = nonempty_env("HOME")
        .or_else(|| nonempty_env("USERPROFILE"))
        .unwrap_or_else(|| ".".to_string());
    Ok(std::path::Path::new(&home)
        .join(".solum")
        .to_string_lossy()
        .into_owned())
}

// Generic OS text is fixed in the native boundary. Webview callers cannot pass a notice body,
// path, author, usage amount, or summary, even accidentally.
fn generic_notice_body(locale: &str) -> &'static str {
    match locale {
        "ko" => "새 알림이 있습니다. Solum에서 확인하세요.",
        "ja" => "新しいお知らせがあります。Solum で確認してください。",
        "zh-Hans" => "有新的提醒。请在 Solum 中查看。",
        "zh-Hant" => "有新的通知。請在 Solum 中查看。",
        "es" => "Hay avisos nuevos. Abre Solum para verlos.",
        "pt-BR" => "Há avisos novos. Abra o Solum para vê-los.",
        "fr" => "Il y a de nouvelles notifications. Ouvrez Solum pour les consulter.",
        "de" => "Es gibt neue Mitteilungen. Öffne Solum, um sie anzusehen.",
        "sv" => "Det finns nya notiser. Öppna Solum för att se dem.",
        _ => "New notices are available. Open Solum to review them.",
    }
}

#[tauri::command]
fn show_generic_notice(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    locale: String,
    id: i32,
) -> Result<(), String> {
    if matches!(
        window.label(),
        "native-timeline" | "captions-overlay" | "quick-write"
    ) {
        return Err("Unavailable".into());
    }
    app.notification()
        .builder()
        // Comes back with a click, so that the window knows which of its notifications it was.
        .id(id)
        .title("Solum")
        .body(generic_notice_body(&locale))
        .show()
        .map_err(|_| "System notification could not be shown".to_string())
}

#[cfg(test)]
mod tests {
    use super::generic_notice_body;
    #[test]
    fn generic_notice_body_is_fixed_and_localized() {
        assert_eq!(
            generic_notice_body("ko"),
            "새 알림이 있습니다. Solum에서 확인하세요."
        );
        assert_eq!(
            generic_notice_body("ja"),
            "新しいお知らせがあります。Solum で確認してください。"
        );
        assert_eq!(
            generic_notice_body("en"),
            "New notices are available. Open Solum to review them."
        );
        let mut seen = std::collections::HashSet::new();
        for locale in [
            "en", "ko", "ja", "zh-Hans", "zh-Hant", "es", "pt-BR", "fr", "de", "sv",
        ] {
            let body = generic_notice_body(locale);
            assert!(body.contains("Solum") && seen.insert(body), "{locale}");
        }
        assert_eq!(
            generic_notice_body("secret-page-name"),
            generic_notice_body("en")
        );
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // solumd asks for the calendar of this Mac. No window opens for that.
    if apple_calendar::answered() {
        return;
    }
    // Development has no solumd of its own, so more than one window may be there.
    #[cfg(target_os = "linux")]
    let instance = if tauri::is_dev() {
        None
    } else {
        match linux_instance::claim() {
            linux_instance::Start::First(instance) => Some(instance),
            linux_instance::Start::Unknown => None,
            linux_instance::Start::Second(shown) => {
                if !shown {
                    eprintln!("Solum is running already, but its window does not answer.");
                }
                return;
            }
        }
    };
    let builder = tauri::Builder::default().plugin(tauri_plugin_notification::init());
    #[cfg(desktop)]
    let builder = builder
        .register_asynchronous_uri_scheme_protocol("solum-media", managed_daemon::media_protocol);
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(app_menu::build)
        .on_menu_event(|app, event| app_menu::pressed(app, event.id().as_ref()));
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(linux_media::plugin());
    #[cfg(target_os = "macos")]
    let builder = if tauri::is_dev() {
        builder
    } else {
        builder.on_permission_request(media_permissions::on_request)
    };
    #[cfg(desktop)]
    let builder = builder
        .manage(native_shortcuts::NativeShortcuts::default())
        .setup(|app| {
            native_shortcuts::setup(app)?;
            #[cfg(target_os = "macos")]
            native_timeline::setup(app.handle());
            #[cfg(target_os = "linux")]
            if let Some(instance) = instance {
                let handle = app.handle().clone();
                instance.listen(move |token| {
                    let first = handle.clone();
                    let _ = handle.run_on_main_thread(move || tray::show_main_for(&first, token));
                });
                app.manage(instance);
            }
            // It says which version runs before anything else of it does.
            #[cfg(target_os = "macos")]
            app_update::began(app.handle());
            managed_daemon::start_for_app(app);
            if let Err(error) = tray::setup(app) {
                eprintln!("Tray icon could not start: {error}");
            }
            Ok(())
        })
        .on_window_event(native_shortcuts::on_window_event);
    // The state starts empty; setup may admit only a verified, directly owned child.
    #[cfg(desktop)]
    let builder = builder.manage(managed_daemon::ManagedDaemonHost::default());
    builder
        .invoke_handler(tauri::generate_handler![
            #[cfg(desktop)]
            managed_daemon::managed_daemon_status,
            #[cfg(desktop)]
            managed_daemon::managed_daemon_retry,
            #[cfg(desktop)]
            managed_daemon::managed_daemon_end_earlier,
            #[cfg(desktop)]
            managed_daemon::managed_daemon_cancel_restore,
            #[cfg(desktop)]
            managed_daemon::managed_daemon_last_error,
            #[cfg(desktop)]
            managed_daemon::managed_daemon_request,
            #[cfg(desktop)]
            managed_daemon::managed_daemon_cancel,
            #[cfg(desktop)]
            managed_daemon::managed_daemon_media_ready,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            managed_daemon::desktop_open_link,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            managed_daemon::desktop_save_file,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            managed_daemon::desktop_save_held,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            choose_path::choose_path,
            #[cfg(target_os = "macos")]
            apple_connections::apple_connection_permissions,
            #[cfg(target_os = "macos")]
            speech_permission::request_speech_recognition,
            #[cfg(target_os = "macos")]
            device_permissions::device_permission_status,
            #[cfg(target_os = "macos")]
            device_permissions::device_permission_action,
            #[cfg(target_os = "macos")]
            device_permissions::request_mail_automation,
            #[cfg(target_os = "macos")]
            device_permissions::request_notes_automation,
            #[cfg(target_os = "macos")]
            device_permissions::reopen_for_permissions,
            #[cfg(target_os = "macos")]
            media_permissions::microphone_permission,
            #[cfg(target_os = "macos")]
            media_permissions::request_microphone_permission,
            #[cfg(target_os = "macos")]
            apple_connections::check_apple_mail_read_permission,
            #[cfg(target_os = "macos")]
            apple_connections::check_apple_notes_read_permission,
            #[cfg(target_os = "macos")]
            apple_connections::request_apple_connection_permission,
            #[cfg(target_os = "macos")]
            apple_connections::open_apple_permission_settings,
            #[cfg(target_os = "macos")]
            apple_connections::verify_apple_connection_access,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            login_item::login_item_status,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            login_item::set_login_item,
            #[cfg(target_os = "macos")]
            apple_location::apple_location_state,
            #[cfg(target_os = "macos")]
            apple_location::apple_location_once,
            #[cfg(target_os = "macos")]
            app_update::update_place,
            #[cfg(target_os = "macos")]
            app_update::update_stage,
            #[cfg(target_os = "macos")]
            app_update::update_install,
            #[cfg(target_os = "macos")]
            app_update::update_go_back,
            get_runtime_info,
            default_workspace_dir,
            show_generic_notice,
            #[cfg(desktop)]
            native_shortcuts::set_quick_capture_shortcut,
            #[cfg(desktop)]
            native_shortcuts::set_timeline_shortcut,
            #[cfg(desktop)]
            native_shortcuts::set_freeze_shortcut,
            #[cfg(target_os = "macos")]
            native_shortcuts::set_quick_ask_shortcut,
            #[cfg(target_os = "macos")]
            native_shortcuts::set_quick_write_shortcut,
            #[cfg(target_os = "macos")]
            quick_write::app_in_front,
            #[cfg(target_os = "macos")]
            quick_write::quick_write_events,
            #[cfg(target_os = "macos")]
            quick_write::quick_write_read,
            #[cfg(target_os = "macos")]
            quick_write::quick_write_show,
            #[cfg(target_os = "macos")]
            quick_write::quick_write_insert,
            #[cfg(target_os = "macos")]
            quick_write::quick_write_copy,
            #[cfg(target_os = "macos")]
            quick_write::quick_write_close,
            #[cfg(target_os = "macos")]
            quick_write::quick_write_accessibility,
            #[cfg(target_os = "macos")]
            quick_write::quick_write_settings,
            #[cfg(desktop)]
            native_shortcuts::set_captions_shortcut,
            #[cfg(desktop)]
            native_shortcuts::set_answer_shortcut,
            #[cfg(desktop)]
            native_captions::update_captions_overlay,
            #[cfg(desktop)]
            native_captions::fit_captions_overlay,
            #[cfg(desktop)]
            native_captions::act_captions_overlay,
            #[cfg(desktop)]
            native_captions::drag_captions_overlay,
            #[cfg(desktop)]
            native_shortcuts::open_quick_capture,
            #[cfg(desktop)]
            native_shortcuts::hide_quick_capture,
            #[cfg(target_os = "macos")]
            native_timeline::open_timeline_overlay,
            #[cfg(target_os = "macos")]
            native_timeline::open_quick_ask_overlay,
            #[cfg(target_os = "macos")]
            native_timeline::open_freeze_overlay,
            #[cfg(target_os = "macos")]
            native_timeline::resize_quick_ask,
            #[cfg(target_os = "macos")]
            quick_ask_apps::quick_ask_apps,
            #[cfg(target_os = "macos")]
            quick_ask_apps::launch_quick_ask_app,
            #[cfg(target_os = "macos")]
            app_icon::app_icon,
            #[cfg(target_os = "macos")]
            native_timeline::close_timeline_overlay,
            #[cfg(target_os = "macos")]
            native_timeline::ready_timeline_overlay,
            #[cfg(target_os = "macos")]
            native_timeline::expand_timeline_home,
            #[cfg(target_os = "macos")]
            native_timeline::finish_timeline_close,
            #[cfg(desktop)]
            tray::set_tray_labels,
            #[cfg(target_os = "macos")]
            app_menu::set_app_menu_language,
            #[cfg(target_os = "macos")]
            onboarding_window::setup_window_mode
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                tray::show_main(app);
            }
            if matches!(event, tauri::RunEvent::Exit) {
                #[cfg(desktop)]
                tray::shutdown(app);
                #[cfg(target_os = "macos")]
                quick_write::shutdown();
                #[cfg(target_os = "macos")]
                native_timeline::invalidate(app, "shutdown");
                #[cfg(target_os = "linux")]
                if let Some(instance) = app.try_state::<linux_instance::Instance>() {
                    instance.close();
                }
                #[cfg(desktop)]
                // ExitRequested may be cancelled; close admission only at final exit.
                if let Some(host) = app.try_state::<managed_daemon::ManagedDaemonHost>() {
                    let ended = host.close();
                    if let Some(Err(error)) = &ended {
                        // Sanitized enum; child logs, arguments and paths are never printed.
                        eprintln!("Managed daemon shutdown did not complete: {error:?}");
                    }
                    // Nothing runs from the bundle any more but this program itself.
                    #[cfg(target_os = "macos")]
                    app_update::finish(app, !matches!(ended, Some(Err(_))));
                }
            }
        });
}
