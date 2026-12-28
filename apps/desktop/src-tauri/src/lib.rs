use serde::Serialize;
#[cfg(desktop)]
mod timeline_shortcut;

const DAEMON_URL: &str = "http://127.0.0.1:47821";

#[derive(Serialize)]
pub struct RuntimeInfo {
    pub app_name: String,
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub daemon_url: String,
}

#[tauri::command]
fn get_runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        app_name: "Solum".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        daemon_url: DAEMON_URL.to_string(),
    }
}

fn nonempty_env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|value| !value.is_empty())
}

#[tauri::command]
fn default_workspace_dir() -> String {
    let home = nonempty_env("HOME")
        .or_else(|| nonempty_env("USERPROFILE"))
        .unwrap_or_else(|| ".".to_string());
    std::path::Path::new(&home)
        .join(".solum")
        .to_string_lossy()
        .into_owned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .manage(timeline_shortcut::ShortcutState::default())
        .setup(timeline_shortcut::setup);
    builder
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            default_workspace_dir,
            timeline_shortcut::set_timeline_shortcut,
            timeline_shortcut::set_timeline_visible
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
