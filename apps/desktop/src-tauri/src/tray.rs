//! Menu bar and notification-area icon. The menu shows live state and the
//! quick actions. Closing the main window hides it while this icon stays.
use serde::Deserialize;
use serde_json::Value;
use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    Manager,
};

const TRAY: &str = "solum";
const STATUS: &str = "tray-status";
const OPEN: &str = "tray-open";
const TIMELINE: &str = "tray-timeline";
const CAPTURE: &str = "tray-capture";
const INCOGNITO: &str = "tray-incognito";
/// Where no key works in every app, as under Wayland, this is the way to a quick note.
#[cfg(not(target_os = "macos"))]
const NOTE: &str = "tray-note";
#[cfg(target_os = "macos")]
const CAPTURE_ONCE: &str = "tray-capture-one-window";
const UPDATES: &str = "tray-updates";
/// The same in the menu of the app, right below what it says about itself.
#[cfg(target_os = "macos")]
const APP_UPDATES: &str = "app-updates";
const QUIT: &str = "tray-quit";
/// So many seconds a click on "Go incognito" has, until the window is shown.
const INCOGNITO_LOOKS: usize = 6;
const POLL: Duration = Duration::from_secs(2);
const HTTP_TIMEOUT: Duration = Duration::from_millis(800);
const DAEMON: &str = "127.0.0.1:47821";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayLabels {
    pub status_idle: String,
    pub status_recording: String,
    pub status_agents: String,
    pub status_paused: String,
    pub status_offline: String,
    pub open: String,
    pub timeline: String,
    pub note: String,
    pub pause: String,
    pub resume: String,
    pub incognito: String,
    pub enter_incognito: String,
    pub leave_incognito: String,
    pub updates: String,
    pub quit: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LiveState {
    Idle,
    Recording,
    Agents,
}

/// What the mole in the menu bar does. While agents work it is under the ground and looks for something. Its eyes are closed while capture is paused, in incognito, or while the service does not answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Face {
    Idle,
    Recording,
    Agents,
    Asleep,
}

pub fn face(snapshot: &Snapshot) -> Face {
    match snapshot.live {
        LiveState::Recording => Face::Recording,
        LiveState::Agents => Face::Agents,
        LiveState::Idle
            if snapshot.reachable && snapshot.capture_enabled && !snapshot.incognito =>
        {
            Face::Idle
        }
        LiveState::Idle => Face::Asleep,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Snapshot {
    pub live: LiveState,
    pub capture_enabled: bool,
    pub reachable: bool,
    pub incognito: bool,
    /// How many notices nobody has seen yet. None while the service does not know it.
    pub waiting: Option<i64>,
    workspace: Option<String>,
}

impl Snapshot {
    fn unknown() -> Self {
        Self {
            live: LiveState::Idle,
            capture_enabled: false,
            reachable: false,
            incognito: false,
            waiting: None,
            workspace: None,
        }
    }

    /// A service that does not answer has not left incognito, and what waited still waits.
    fn after(mut self, before: &Self) -> Self {
        if !self.reachable {
            self.incognito = before.incognito;
            self.workspace = before.workspace.clone();
        }
        self.waiting = self.waiting.or(before.waiting);
        self
    }
}

/// Whether the window is behind what the menu shows. A window that nobody looks at hardly looks by itself, and after the
/// service was away it waits longer and longer before it does.
pub fn page_behind(before: &Snapshot, now: &Snapshot) -> bool {
    now.reachable
        && before.workspace.is_some()
        && (!before.reachable
            || before.incognito != now.incognito
            || before.waiting.is_some() && before.waiting != now.waiting)
}

/// What to put on the icon in the Dock, if it has to change. `Some(None)` takes the number away.
pub fn badge_change(shown: Option<i64>, waiting: Option<i64>) -> Option<Option<i64>> {
    waiting
        .filter(|_| shown != waiting)
        .map(|count| (count > 0).then_some(count))
}

pub struct TrayHost {
    active: AtomicBool,
    stop: AtomicBool,
    labels: Mutex<TrayLabels>,
    snapshot: Mutex<Snapshot>,
    shown_face: Mutex<Option<Face>>,
    shown_badge: Mutex<Option<i64>>,
    shown_title: Mutex<Option<String>>,
    /// One look at a time, so that an earlier answer is never painted over a later one.
    reading: Mutex<()>,
}

impl Default for TrayHost {
    fn default() -> Self {
        Self {
            active: AtomicBool::new(false),
            stop: AtomicBool::new(false),
            labels: Mutex::new(TrayLabels::fallback(&system_locale())),
            snapshot: Mutex::new(Snapshot::unknown()),
            shown_face: Mutex::new(None),
            shown_badge: Mutex::new(None),
            shown_title: Mutex::new(None),
            reading: Mutex::new(()),
        }
    }
}

/// The menu bar icon is decoded and replaced only when the face changes.
pub fn icon_changed(shown: Option<Face>, next: Face) -> bool {
    shown != Some(next)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayLabelInput {
    status_idle: String,
    status_recording: String,
    status_agents: String,
    status_paused: String,
    status_offline: String,
    open: String,
    timeline: String,
    note: String,
    pause: String,
    resume: String,
    incognito: String,
    enter_incognito: String,
    leave_incognito: String,
    updates: String,
    quit: String,
}

pub fn keeps_running(app: &tauri::AppHandle) -> bool {
    let active = app
        .try_state::<TrayHost>()
        .is_some_and(|host| host.active.load(Ordering::SeqCst));
    // An icon that this desktop does not show cannot bring the window back.
    #[cfg(target_os = "linux")]
    let active = active && crate::linux_session::tray_host();
    active
}

pub fn show_main(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

/// For a second start. A desktop lets a window come to the front with the token that it gave to that start.
#[cfg(target_os = "linux")]
pub fn show_main_for(app: &tauri::AppHandle, token: Option<String>) {
    use gtk::prelude::GtkWindowExt;
    let window = app
        .get_webview_window("main")
        .and_then(|main| main.gtk_window().ok());
    if let (Some(window), Some(token)) = (window, token) {
        window.set_startup_id(&token);
    }
    show_main(app);
}

impl TrayLabels {
    fn fallback(locale: &str) -> Self {
        // In the order of `LANGUAGES` in packages/core/src/languages.ts.
        let at = match locale {
            "ko" => 1,
            "ja" => 2,
            "zh-Hans" => 3,
            "zh-Hant" => 4,
            "es" => 5,
            "pt-BR" => 6,
            "fr" => 7,
            "de" => 8,
            _ => 0,
        };
        let text = |texts: [&str; 9]| texts[at].to_string();
        Self {
            status_idle: text([
                "Idle",
                "대기 중",
                "待機中",
                "空闲",
                "閒置",
                "Inactivo",
                "Inativo",
                "Inactif",
                "Bereit",
            ]),
            status_recording: text([
                "Recording",
                "녹음 중",
                "録音中",
                "正在录音",
                "錄音中",
                "Grabando",
                "Gravando",
                "Enregistrement",
                "Aufzeichnung",
            ]),
            status_agents: text([
                "Running agents",
                "에이전트 실행 중",
                "エージェント実行中",
                "智能体正在运行",
                "代理程式執行中",
                "Agentes en ejecución",
                "Agentes em execução",
                "Agents en cours",
                "Laufende Agenten",
            ]),
            status_paused: text([
                "Capture paused",
                "캡처 일시 정지됨",
                "キャプチャ一時停止中",
                "截屏已暂停",
                "擷取已暫停",
                "Captura en pausa",
                "Captura pausada",
                "Capture en pause",
                "Aufnahme pausiert",
            ]),
            status_offline: text([
                "Not connected",
                "연결되지 않음",
                "未接続",
                "未连接",
                "未連線",
                "No conectado",
                "Não conectado",
                "Non connecté",
                "Nicht verbunden",
            ]),
            open: text([
                "Open Solum",
                "Solum 열기",
                "Solum を開く",
                "打开 Solum",
                "打開 Solum",
                "Abrir Solum",
                "Abrir o Solum",
                "Ouvrir Solum",
                "Solum öffnen",
            ]),
            timeline: text([
                "Open Timeline",
                "타임라인 열기",
                "タイムラインを開く",
                "打开时间线",
                "打開時間軸",
                "Abrir Cronología",
                "Abrir a Linha do tempo",
                "Ouvrir la chronologie",
                "Zeitleiste öffnen",
            ]),
            note: text([
                "Write a note or a task",
                "메모나 할 일 쓰기",
                "ノートかタスクを書く",
                "写笔记或任务",
                "寫筆記或任務",
                "Escribir una nota o una tarea",
                "Escrever uma nota ou tarefa",
                "Écrire une note ou une tâche",
                "Notiz oder Aufgabe schreiben",
            ]),
            pause: text([
                "Pause capture",
                "캡처 일시 정지",
                "キャプチャを一時停止",
                "暂停截屏",
                "暫停擷取",
                "Pausar la captura",
                "Pausar captura",
                "Mettre la capture en pause",
                "Aufnahme pausieren",
            ]),
            resume: text([
                "Resume capture",
                "캡처 재개",
                "キャプチャを再開",
                "继续截屏",
                "繼續擷取",
                "Reanudar la captura",
                "Retomar captura",
                "Reprendre la capture",
                "Aufnahme fortsetzen",
            ]),
            incognito: text([
                "Incognito",
                "시크릿",
                "シークレット",
                "无痕",
                "無痕",
                "Incógnito",
                "Anônimo",
                "Incognito",
                "Inkognito",
            ]),
            enter_incognito: text([
                "Go incognito",
                "시크릿 시작",
                "シークレットを開始",
                "进入无痕模式",
                "進入無痕模式",
                "Entrar en modo incógnito",
                "Entrar no modo anônimo",
                "Passer en mode incognito",
                "Inkognito-Modus starten",
            ]),
            leave_incognito: text([
                "Leave incognito",
                "시크릿 끝내기",
                "シークレットを終了",
                "退出无痕模式",
                "離開無痕模式",
                "Salir del modo incógnito",
                "Sair do modo anônimo",
                "Quitter le mode incognito",
                "Inkognito-Modus beenden",
            ]),
            updates: text([
                "Check for updates",
                "업데이트 확인",
                "アップデートを確認",
                "检查更新",
                "檢查更新",
                "Buscar actualizaciones",
                "Buscar atualizações",
                "Rechercher des mises à jour",
                "Nach Updates suchen",
            ]),
            quit: text([
                "Quit Solum",
                "Solum 종료",
                "Solum を終了",
                "退出 Solum",
                "結束 Solum",
                "Salir de Solum",
                "Encerrar o Solum",
                "Quitter Solum",
                "Solum beenden",
            ]),
        }
    }

    fn from_input(input: TrayLabelInput) -> Option<Self> {
        let labels = Self {
            status_idle: input.status_idle,
            status_recording: input.status_recording,
            status_agents: input.status_agents,
            status_paused: input.status_paused,
            status_offline: input.status_offline,
            open: input.open,
            timeline: input.timeline,
            note: input.note,
            pause: input.pause,
            resume: input.resume,
            incognito: input.incognito,
            enter_incognito: input.enter_incognito,
            leave_incognito: input.leave_incognito,
            updates: input.updates,
            quit: input.quit,
        };
        let fields = [
            &labels.status_idle,
            &labels.status_recording,
            &labels.status_agents,
            &labels.status_paused,
            &labels.status_offline,
            &labels.open,
            &labels.timeline,
            &labels.note,
            &labels.pause,
            &labels.resume,
            &labels.incognito,
            &labels.enter_incognito,
            &labels.leave_incognito,
            &labels.updates,
            &labels.quit,
        ];
        fields
            .iter()
            .all(|value| !value.trim().is_empty() && value.len() <= 80)
            .then_some(labels)
    }

    fn status_text(&self, snapshot: &Snapshot) -> String {
        let live = match snapshot.live {
            LiveState::Recording => &self.status_recording,
            LiveState::Agents => &self.status_agents,
            // The service did not answer, so nobody can say that it only has nothing to do.
            LiveState::Idle if !snapshot.reachable => &self.status_offline,
            // Nothing is captured in incognito, whatever the switch for it says.
            LiveState::Idle if snapshot.incognito => return self.incognito.clone(),
            LiveState::Idle if !snapshot.capture_enabled => &self.status_paused,
            LiveState::Idle => &self.status_idle,
        };
        if snapshot.incognito {
            format!("{} · {live}", self.incognito)
        } else {
            live.clone()
        }
    }

    /// Beside the icon for as long as it is on, so that nobody has to open the menu to see it.
    fn title(&self, snapshot: &Snapshot) -> Option<String> {
        snapshot.incognito.then(|| self.incognito.clone())
    }

    fn incognito_text(&self, snapshot: &Snapshot) -> &str {
        if snapshot.incognito {
            &self.leave_incognito
        } else {
            &self.enter_incognito
        }
    }

    fn capture_text(&self, snapshot: &Snapshot) -> &str {
        if snapshot.capture_enabled {
            &self.pause
        } else {
            &self.resume
        }
    }
}

pub fn live_state(recording: bool, agents: bool) -> LiveState {
    if recording {
        LiveState::Recording
    } else if agents {
        LiveState::Agents
    } else {
        LiveState::Idle
    }
}

pub fn recording_active(body: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return false;
    };
    value
        .get("recording")
        .and_then(|recording| recording.get("alive"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub fn agents_running(body: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return false;
    };
    value
        .get("agents")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|agent| agent.get("tasks").and_then(Value::as_array))
        .flatten()
        .any(|task| task.get("state").and_then(Value::as_str) == Some("claimed"))
}

pub fn capture_enabled(body: &str) -> Option<bool> {
    let value = serde_json::from_str::<Value>(body).ok()?;
    value
        .pointer("/settings/connections/repriseCaptureEnabled")
        .and_then(Value::as_bool)
}

pub fn http_body(response: &str) -> Option<String> {
    let (head, body) = response.split_once("\r\n\r\n")?;
    let status = head.lines().next()?;
    if !(status.starts_with("HTTP/1.1 200") || status.starts_with("HTTP/1.0 200")) {
        return None;
    }
    let chunked = head.lines().any(|line| {
        line.to_ascii_lowercase().starts_with("transfer-encoding:")
            && line.to_ascii_lowercase().contains("chunked")
    });
    if chunked {
        decode_chunked(body)
    } else {
        Some(body.to_string())
    }
}

fn decode_chunked(body: &str) -> Option<String> {
    let mut rest = body.as_bytes();
    let mut out = Vec::new();
    loop {
        let split = rest.windows(2).position(|pair| pair == b"\r\n")?;
        let size =
            usize::from_str_radix(std::str::from_utf8(&rest[..split]).ok()?.trim(), 16).ok()?;
        rest = &rest[split + 2..];
        if size == 0 {
            return String::from_utf8(out).ok();
        }
        if rest.len() < size + 2 || &rest[size..size + 2] != b"\r\n" {
            return None;
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size + 2..];
    }
}

fn system_locale() -> String {
    let raw = std::env::var("LC_ALL")
        .or_else(|_| std::env::var("LC_MESSAGES"))
        .or_else(|_| std::env::var("LANG"))
        .unwrap_or_default();
    locale_for(&raw).into()
}

/// The language of the app for a locale such as `zh_TW.UTF-8`.
fn locale_for(raw: &str) -> &'static str {
    let raw = raw.to_ascii_lowercase().replace('_', "-");
    let traditional = ["zh-hant", "zh-tw", "zh-hk", "zh-mo"];
    if traditional.iter().any(|tag| raw.starts_with(tag)) {
        return "zh-Hant";
    }
    match raw.get(..2).unwrap_or_default() {
        "ko" => "ko",
        "ja" => "ja",
        "zh" => "zh-Hans",
        "es" => "es",
        "pt" => "pt-BR",
        "fr" => "fr",
        "de" => "de",
        _ => "en",
    }
}

fn valid_workspace(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 128
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn daemon_request(
    app: &tauri::AppHandle,
    method: &str,
    path: &str,
    body: Option<&str>,
    workspace: Option<&str>,
) -> Option<String> {
    if !tauri::is_dev() {
        use crate::managed_transport::TrayRequest;
        let endpoint = match (method, path, body, workspace) {
            ("GET", "/api/tray-status", None, None) => TrayRequest::Status,
            ("POST", "/api/reprise/toggle", Some(payload), Some(key))
                if valid_workspace(key) =>
            {
                let enabled = match payload {
                    r#"{"enabled":true}"# => true,
                    r#"{"enabled":false}"# => false,
                    _ => return None,
                };
                TrayRequest::Capture {
                    workspace: key.into(),
                    enabled,
                }
            }
            _ => return None,
        };
        return app
            .try_state::<crate::managed_daemon::ManagedDaemonHost>()?
            .tray_request(endpoint);
    }
    // Only explicit Tauri development uses the manually started dev daemon.
    plain_request(method, path, body, workspace)
}

fn plain_request(
    method: &str,
    path: &str,
    body: Option<&str>,
    workspace: Option<&str>,
) -> Option<String> {
    let mut stream = connect()?;
    let payload = body.unwrap_or("");
    let scope = match workspace {
        Some(key) if valid_workspace(key) => format!("X-Solum-Workspace: {key}\r\n"),
        Some(_) => return None,
        None => String::new(),
    };
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:47821\r\nConnection: close\r\nX-Solum-Request: 1\r\n{scope}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = String::new();
    stream
        .take(64 * 1024 + 1)
        .read_to_string(&mut response)
        .ok()?;
    if response.len() > 64 * 1024 {
        return None;
    }
    http_body(&response)
}
fn connect() -> Option<TcpStream> {
    let addr: SocketAddr = DAEMON.parse().ok()?;
    let stream = TcpStream::connect_timeout(&addr, HTTP_TIMEOUT).ok()?;
    stream.set_read_timeout(Some(HTTP_TIMEOUT)).ok()?;
    stream.set_write_timeout(Some(HTTP_TIMEOUT)).ok()?;
    Some(stream)
}

fn snapshot_from_body(body: &str) -> Option<Snapshot> {
    let value: Value = serde_json::from_str(body).ok()?;
    let workspace = value.get("workspace")?.as_str()?;
    if !valid_workspace(workspace) {
        return None;
    }
    Some(Snapshot {
        live: live_state(
            value.get("recording")?.as_bool()?,
            value.get("agents")?.as_bool()?,
        ),
        // Only a Mac captures, so nothing is paused elsewhere, whatever the workspace brings along.
        capture_enabled: value.get("captureEnabled")?.as_bool()? || cfg!(not(target_os = "macos")),
        reachable: true,
        incognito: value.get("incognito")?.as_bool()?,
        waiting: value
            .get("waiting")
            .and_then(Value::as_i64)
            .filter(|count| *count >= 0),
        workspace: Some(workspace.into()),
    })
}
fn read_snapshot(app: &tauri::AppHandle) -> Snapshot {
    daemon_request(app, "GET", "/api/tray-status", None, None)
        .as_deref()
        .and_then(snapshot_from_body)
        .unwrap_or_else(Snapshot::unknown)
}

fn icon_bytes(face: Face) -> &'static [u8] {
    // A Mac colors a template itself. Elsewhere the bar can be light or dark, so there the mole brings its own ground.
    #[cfg(target_os = "macos")]
    {
        match face {
            Face::Idle => include_bytes!("../icons/tray-template@2x.png"),
            Face::Recording => include_bytes!("../icons/tray-template-recording@2x.png"),
            Face::Agents => include_bytes!("../icons/tray-template-agents@2x.png"),
            Face::Asleep => include_bytes!("../icons/tray-template-paused@2x.png"),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        match face {
            Face::Idle => include_bytes!("../icons/tray-color.png"),
            Face::Recording => include_bytes!("../icons/tray-color-recording.png"),
            Face::Agents => include_bytes!("../icons/tray-color-agents.png"),
            Face::Asleep => include_bytes!("../icons/tray-color-paused.png"),
        }
    }
}

fn load_icon(face: Face) -> Result<Image<'static>, String> {
    Image::from_bytes(icon_bytes(face)).map_err(|error| error.to_string())
}

struct TrayMenu {
    status: MenuItem<tauri::Wry>,
    open: MenuItem<tauri::Wry>,
    timeline: MenuItem<tauri::Wry>,
    #[cfg(not(target_os = "macos"))]
    note: MenuItem<tauri::Wry>,
    capture: MenuItem<tauri::Wry>,
    #[cfg(target_os = "macos")]
    capture_once: Option<MenuItem<tauri::Wry>>,
    incognito: MenuItem<tauri::Wry>,
    updates: MenuItem<tauri::Wry>,
    #[cfg(target_os = "macos")]
    app_updates: Option<MenuItem<tauri::Wry>>,
    quit: MenuItem<tauri::Wry>,
}

/// A round dot in the blue of the bell, for a taskbar that takes no number.
#[cfg(any(target_os = "windows", test))]
fn dot() -> Image<'static> {
    const SIZE: i32 = 32;
    let from_middle =
        |at: i32| (2 * (at % SIZE) + 1 - SIZE).pow(2) + (2 * (at / SIZE) + 1 - SIZE).pow(2);
    let rgba = (0..SIZE * SIZE)
        .flat_map(|at| {
            if from_middle(at) <= SIZE * SIZE {
                [0x25, 0x63, 0xeb, 0xff]
            } else {
                [0; 4]
            }
        })
        .collect();
    Image::new_owned(rgba, SIZE as u32, SIZE as u32)
}

/// The service refuses it in incognito as well.
#[cfg(any(target_os = "macos", test))]
fn may_capture_once(snapshot: &Snapshot) -> bool {
    snapshot.reachable && snapshot.capture_enabled && !snapshot.incognito
}

fn build_menu(
    app: &tauri::AppHandle,
    labels: &TrayLabels,
    snapshot: &Snapshot,
) -> Result<(Menu<tauri::Wry>, TrayMenu), String> {
    let status = MenuItem::with_id(
        app,
        STATUS,
        labels.status_text(snapshot),
        false,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let open = MenuItem::with_id(app, OPEN, &labels.open, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let timeline = MenuItem::with_id(app, TIMELINE, &labels.timeline, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let capture = MenuItem::with_id(
        app,
        CAPTURE,
        labels.capture_text(snapshot),
        snapshot.reachable,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let incognito = MenuItem::with_id(
        app,
        INCOGNITO,
        labels.incognito_text(snapshot),
        snapshot.reachable,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let updates = MenuItem::with_id(app, UPDATES, &labels.updates, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let quit = MenuItem::with_id(app, QUIT, &labels.quit, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let separator = PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    let capture_once = if !tauri::is_dev() && crate::native_capture_identity::capture_profile_configured() {
        let label = match system_locale().as_str() {
            "ko" => "화면 텍스트 한 번 캡처…", "ja" => "画面テキストを一度収集…",
            "zh-Hans" => "截取一次屏幕文字…", "zh-Hant" => "擷取一次螢幕文字…",
            "es" => "Capturar el texto de la pantalla una vez…", "pt-BR" => "Capturar o texto da tela uma vez…",
            "fr" => "Capturer une fois le texte à l’écran…", "de" => "Bildschirmtext einmal aufnehmen…",
            _ => "Capture screen text once…",
        };
        Some(MenuItem::with_id(app, CAPTURE_ONCE, label,
            may_capture_once(snapshot), None::<&str>)
            .map_err(|error| error.to_string())?)
    } else { None };
    #[cfg(target_os = "macos")]
    let menu = if let Some(once) = &capture_once {
        Menu::with_items(app, &[&status, &separator, &open, &timeline, &capture, once, &incognito, &separator, &updates, &quit])
    } else {
        Menu::with_items(app, &[&status, &separator, &open, &timeline, &capture, &incognito, &separator, &updates, &quit])
    }.map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let note = MenuItem::with_id(app, NOTE, &labels.note, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    // Without the switch for the capture, which only a Mac has.
    #[cfg(not(target_os = "macos"))]
    let menu = Menu::with_items(
        app,
        &[
            &status, &separator, &open, &timeline, &note, &incognito, &separator, &updates, &quit,
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok((
        menu,
        TrayMenu {
            status,
            open,
            timeline,
            #[cfg(not(target_os = "macos"))]
            note,
            capture,
            #[cfg(target_os = "macos")]
            capture_once,
            incognito,
            updates,
            #[cfg(target_os = "macos")]
            app_updates: app_menu_item(app, labels),
            quit,
        },
    ))
}

/// In the menu with the name of the app at the top of the screen. The rest of that menu is what Tauri makes.
#[cfg(target_os = "macos")]
fn app_menu_item(app: &tauri::AppHandle, labels: &TrayLabels) -> Option<MenuItem<tauri::Wry>> {
    let first = app.menu()?.items().ok()?.into_iter().next()?;
    let item = MenuItem::with_id(app, APP_UPDATES, &labels.updates, true, None::<&str>).ok()?;
    first.as_submenu()?.insert(&item, 1).ok()?;
    Some(item)
}

fn apply_menu(menu: &TrayMenu, labels: &TrayLabels, snapshot: &Snapshot) {
    let _ = menu.status.set_text(labels.status_text(snapshot));
    let _ = menu.open.set_text(&labels.open);
    let _ = menu.timeline.set_text(&labels.timeline);
    #[cfg(not(target_os = "macos"))]
    let _ = menu.note.set_text(&labels.note);
    let _ = menu.capture.set_text(labels.capture_text(snapshot));
    let _ = menu.capture.set_enabled(snapshot.reachable);
    #[cfg(target_os = "macos")]
    if let Some(once) = &menu.capture_once {
        let _ = once.set_enabled(may_capture_once(snapshot));
    }
    let _ = menu.incognito.set_text(labels.incognito_text(snapshot));
    let _ = menu.incognito.set_enabled(snapshot.reachable);
    let _ = menu.updates.set_text(&labels.updates);
    #[cfg(target_os = "macos")]
    if let Some(updates) = &menu.app_updates {
        let _ = updates.set_text(&labels.updates);
    }
    let _ = menu.quit.set_text(&labels.quit);
}

/// Apply an already-read snapshot, or show the last one again. Callers must not do daemon I/O here.
fn apply_tray(app: &tauri::AppHandle, read: Option<Snapshot>) {
    let Some(host) = app.try_state::<TrayHost>() else {
        return;
    };
    if host.stop.load(Ordering::SeqCst) {
        return;
    }
    let labels = host
        .labels
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let (before, snapshot) = {
        let mut shown = host
            .snapshot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let before = shown.clone();
        if let Some(read) = read {
            *shown = read.after(&before);
        }
        (before, shown.clone())
    };
    if let Some(main) = app.get_webview_window("main") {
        let mut shown = host
            .shown_badge
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // A window that was hidden comes back to the taskbar of Windows without it, so there it is set each time.
        let known = shown.filter(|_| cfg!(not(target_os = "windows")));
        if let Some(badge) = badge_change(known, snapshot.waiting) {
            #[cfg(not(target_os = "windows"))]
            let painted = main.set_badge_count(badge);
            // The taskbar takes no number, only a small picture.
            #[cfg(target_os = "windows")]
            let painted = main.set_overlay_icon(badge.map(|_| dot()));
            if painted.is_ok() {
                *shown = snapshot.waiting;
            }
        }
        if page_behind(&before, &snapshot) {
            let _ = main.eval("window.dispatchEvent(new Event('solum:tray-refresh'))");
        }
    }
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_tooltip(Some(format!("Solum — {}", labels.status_text(&snapshot))));
        let title = labels.title(&snapshot);
        let mut shown_title = host
            .shown_title
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if *shown_title != title && tray.set_title(title.as_deref()).is_ok() {
            *shown_title = title;
        }
        let mut shown = host
            .shown_face
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let next = face(&snapshot);
        if icon_changed(*shown, next) {
            if let Ok(icon) = load_icon(next) {
                let _ = tray.set_icon(Some(icon));
                #[cfg(target_os = "macos")]
                let _ = tray.set_icon_as_template(true);
                *shown = Some(next);
            }
        }
    }
    if let Some(menu) = app.try_state::<Mutex<TrayMenu>>() {
        let menu = menu.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_menu(&menu, &labels, &snapshot);
    }
}

/// Read daemon state on the calling thread, then update the tray on the UI thread.
fn publish_snapshot(app: &tauri::AppHandle) -> Option<Snapshot> {
    let host = app.try_state::<TrayHost>()?;
    let _reading = host
        .reading
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let snapshot = read_snapshot(app);
    let (handle, read) = (app.clone(), snapshot.clone());
    let _ = app.run_on_main_thread(move || apply_tray(&handle, Some(read)));
    Some(snapshot)
}

/// The window does it, by the same way as its own switches: there somebody is asked before anything is discarded, and is told what
/// had to end. What it is asked for goes along, because it can be behind the menu.
fn switch_incognito(app: &tauri::AppHandle, snapshot: &Snapshot) {
    if !snapshot.reachable {
        return;
    }
    let on = !snapshot.incognito;
    if !on {
        show_main(app);
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(format!(
            "window.dispatchEvent(new CustomEvent('solum:tray-incognito',{{detail:{on}}}))"
        ));
    }
    if !on {
        return;
    }
    let handle = app.clone();
    thread::spawn(move || {
        // A window that is not ready does not answer, as in Setup. Then it has to be seen that nothing was switched on.
        for _ in 0..INCOGNITO_LOOKS {
            thread::sleep(Duration::from_secs(1));
            if publish_snapshot(&handle).is_none_or(|now| now.reachable && now.incognito) {
                return;
            }
        }
        let target = handle.clone();
        let _ = handle.run_on_main_thread(move || show_main(&target));
    });
}

fn toggle_capture(app: &tauri::AppHandle, snapshot: Snapshot) {
    let Some(host) = app.try_state::<TrayHost>() else {
        return;
    };
    if host.stop.load(Ordering::SeqCst) {
        return;
    }
    let Some(workspace) = snapshot.workspace.as_deref().filter(|_| snapshot.reachable) else {
        return;
    };
    let body = if snapshot.capture_enabled {
        r#"{"enabled":false}"#
    } else {
        r#"{"enabled":true}"#
    };
    let success = daemon_request(
        app,
        "POST",
        "/api/reprise/toggle",
        Some(body),
        Some(workspace),
    )
    .is_some();
    if success {
        let refresh = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(main) = refresh.get_webview_window("main") {
                let _ = main.eval("window.dispatchEvent(new Event('solum:tray-refresh'))");
            }
        });
    }
    // Refresh only; never retry the mutation or switch workspace silently.
    publish_snapshot(app);
}

fn handle_menu(app: &tauri::AppHandle, id: &str) {
    match id {
        OPEN => show_main(app),
        TIMELINE => {
            #[cfg(target_os = "macos")]
            if !tauri::is_dev() {
                if crate::native_timeline::show(app).is_err() {
                    eprintln!("Timeline overlay unavailable");
                }
                return;
            }
            show_main(app);
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.eval("window.dispatchEvent(new Event('solum:tray-open-timeline'))");
            }
        }
        #[cfg(not(target_os = "macos"))]
        NOTE => {
            // The page knows whether Setup is done, and opens the small window as its own button does.
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.eval("window.dispatchEvent(new Event('solum:tray-open-note'))");
            }
        }
        CAPTURE => {
            // Capture the exact workspace and label state at the user click, not later
            // on the worker after a restore or a poll has changed the displayed workspace.
            let Some(snapshot) = app
                .try_state::<TrayHost>()
                .and_then(|host| host.snapshot.lock().ok().map(|snapshot| snapshot.clone()))
            else {
                return;
            };
            let handle = app.clone();
            thread::spawn(move || toggle_capture(&handle, snapshot));
        }
        INCOGNITO => {
            // What the menu said at the click counts, as for the capture.
            let shown = app
                .try_state::<TrayHost>()
                .and_then(|host| host.snapshot.lock().ok().map(|snapshot| snapshot.clone()));
            if let Some(snapshot) = shown {
                switch_incognito(app, &snapshot);
            }
        }
        #[cfg(target_os = "macos")]
        CAPTURE_ONCE => {
            // Distinct direct native menu event: never issued by the Pause/Resume
            // preference toggle, renderer or API, and the modal still confirms.
            if tauri::is_dev() || !crate::native_capture_identity::capture_profile_configured() {
                return;
            }
            let snapshot = app.try_state::<TrayHost>()
                .and_then(|host| host.snapshot.lock().ok().map(|snapshot| snapshot.clone()));
            let Some(snapshot) = snapshot.filter(may_capture_once) else { return; };
            let Some(workspace) = snapshot.workspace else { return; };
            // Explicitly bring up the main app for its native consent dialog.
            // The review explains switching to the intended app afterward.
            show_main(app);
            crate::managed_daemon::capture_once_from_tray(app, workspace, system_locale());
        }
        UPDATES => check_for_updates(app),
        #[cfg(target_os = "macos")]
        APP_UPDATES => check_for_updates(app),
        QUIT => app.exit(0),
        _ => {}
    }
}

/// The window shows what comes of it, so the page asks as its own button does.
fn check_for_updates(app: &tauri::AppHandle) {
    show_main(app);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval("window.dispatchEvent(new Event('solum:check-updates'))");
    }
}

pub fn setup(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(TrayHost::default());
    let poll = app.handle().clone();
    // Also without an icon here: the number in the Dock and the window follow it too.
    thread::spawn(move || loop {
        let stop = poll
            .try_state::<TrayHost>()
            .is_none_or(|host| host.stop.load(Ordering::SeqCst));
        if stop {
            break;
        }
        // Daemon reads stay on this thread. The UI thread only paints the result.
        publish_snapshot(&poll);
        thread::sleep(POLL);
    });
    show_icon(app)
}

fn show_icon(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "linux")]
    if !crate::linux_session::tray_library() {
        return Err("the library for tray icons is missing".into());
    }
    let handle = app.handle().clone();
    let host = app.state::<TrayHost>();
    let labels = host
        .labels
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let snapshot = Snapshot::unknown();
    let (menu, items) = build_menu(&handle, &labels, &snapshot)?;
    let shown = face(&snapshot);
    let icon = load_icon(shown)?;
    let builder = TrayIconBuilder::with_id(TRAY)
        .menu(&menu)
        .tooltip("Solum")
        .show_menu_on_left_click(true)
        .icon(icon)
        .on_menu_event(|app, event| handle_menu(app, event.id().as_ref()));
    #[cfg(target_os = "macos")]
    let builder = builder
        .icon_as_template(true)
        .autosave_name("dev.solum.app.tray");
    builder.build(app)?;
    *host
        .shown_face
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(shown);
    host.active.store(true, Ordering::SeqCst);
    app.manage(Mutex::new(items));
    Ok(())
}

pub fn shutdown(app: &tauri::AppHandle) {
    if let Some(host) = app.try_state::<TrayHost>() {
        host.stop.store(true, Ordering::SeqCst);
        host.active.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn set_tray_labels(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    labels: TrayLabelInput,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Tray labels belong to the main window".into());
    }
    let Some(next) = TrayLabels::from_input(labels) else {
        return Err("Tray labels were empty or too long".into());
    };
    let Some(host) = app.try_state::<TrayHost>() else {
        return Ok(());
    };
    *host
        .labels
        .lock()
        .map_err(|_| "Tray labels are unavailable".to_string())? = next;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || apply_tray(&handle, None));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot() -> Snapshot {
        Snapshot {
            live: LiveState::Idle,
            capture_enabled: true,
            reachable: true,
            incognito: false,
            waiting: Some(0),
            workspace: Some("fixture".into()),
        }
    }

    #[test]
    fn recording_wins_over_running_agents() {
        assert_eq!(live_state(true, true), LiveState::Recording);
        assert_eq!(live_state(false, true), LiveState::Agents);
        assert_eq!(live_state(false, false), LiveState::Idle);
    }

    #[test]
    fn reads_live_state_from_daemon_json() {
        assert!(recording_active(
            r#"{"recording":{"recordId":"m1","alive":true}}"#
        ));
        assert!(!recording_active(r#"{"recording":{"alive":false}}"#));
        assert!(!recording_active(r#"{"recording":null}"#));
        assert!(agents_running(
            r#"{"agents":[{"tasks":[{"state":"waiting"},{"state":"claimed"}]}]}"#
        ));
        assert!(!agents_running(
            r#"{"agents":[{"tasks":[{"state":"done"}]}]}"#
        ));
        assert_eq!(
            capture_enabled(r#"{"settings":{"connections":{"repriseCaptureEnabled":true}}}"#),
            Some(true)
        );
        assert_eq!(capture_enabled("{}"), None);
    }

    #[test]
    fn status_and_capture_labels_follow_the_snapshot() {
        let labels = TrayLabels::fallback("en");
        let paused = Snapshot {
            live: LiveState::Idle,
            capture_enabled: false,
            ..snapshot()
        };
        assert_eq!(labels.status_text(&paused), "Capture paused");
        assert_eq!(labels.capture_text(&paused), "Resume capture");
        assert_eq!(labels.status_text(&Snapshot::unknown()), "Not connected");
        assert_eq!(labels.status_text(&Snapshot { capture_enabled: true, ..paused.clone() }), "Idle");
        let recording = Snapshot {
            live: LiveState::Recording,
            capture_enabled: true,
            ..snapshot()
        };
        assert_eq!(labels.status_text(&recording), "Recording");
        assert_eq!(labels.capture_text(&recording), "Pause capture");
        let agents = Snapshot {
            live: LiveState::Agents,
            capture_enabled: true,
            ..snapshot()
        };
        assert_eq!(labels.status_text(&agents), "Running agents");
    }

    #[test]
    fn incognito_is_seen_beside_the_icon_and_in_the_menu() {
        let labels = TrayLabels::fallback("en");
        let off = snapshot();
        assert_eq!(labels.title(&off), None);
        assert_eq!(labels.incognito_text(&off), "Go incognito");
        assert!(may_capture_once(&off));
        let on = Snapshot {
            incognito: true,
            ..off.clone()
        };
        assert_eq!(labels.title(&on).as_deref(), Some("Incognito"));
        assert_eq!(labels.incognito_text(&on), "Leave incognito");
        assert_eq!(labels.status_text(&on), "Incognito");
        assert_eq!((face(&off), face(&on)), (Face::Idle, Face::Asleep));
        assert!(!may_capture_once(&on));
        let paused = Snapshot {
            capture_enabled: false,
            ..on.clone()
        };
        assert_eq!(labels.status_text(&paused), "Incognito");
        let agents = Snapshot {
            live: LiveState::Agents,
            ..on
        };
        assert_eq!(labels.status_text(&agents), "Incognito · Running agents");
    }

    #[test]
    fn a_service_that_is_away_changes_neither_incognito_nor_the_number() {
        let labels = TrayLabels::fallback("en");
        let on = Snapshot {
            incognito: true,
            waiting: Some(4),
            ..snapshot()
        };
        let away = Snapshot::unknown().after(&on);
        assert!(away.incognito && !away.reachable);
        assert_eq!(away.waiting, Some(4));
        assert_eq!(labels.status_text(&away), "Incognito · Not connected");
        // It has just started again and has not counted yet.
        let back = Snapshot {
            waiting: None,
            ..on.clone()
        }
        .after(&away);
        assert_eq!(back.waiting, Some(4));
        // What it says itself always counts.
        let left = snapshot().after(&away);
        assert!(!left.incognito);
        assert_eq!(left.waiting, Some(0));
        assert!(!Snapshot::unknown().after(&Snapshot::unknown()).incognito);
    }

    #[test]
    fn the_number_is_set_only_when_it_changes_and_goes_at_zero() {
        assert_eq!(badge_change(None, None), None);
        assert_eq!(badge_change(None, Some(0)), Some(None));
        assert_eq!(badge_change(Some(0), Some(2)), Some(Some(2)));
        assert_eq!(badge_change(Some(2), Some(2)), None);
        assert_eq!(badge_change(Some(2), None), None);
        assert_eq!(badge_change(Some(2), Some(0)), Some(None));
        assert_eq!(badge_change(Some(0), Some(0)), None);
    }

    #[test]
    fn the_dot_is_round() {
        let dot = dot();
        let alpha = |x: usize, y: usize| dot.rgba()[(y * 32 + x) * 4 + 3];
        assert_eq!((dot.width(), dot.height()), (32, 32));
        assert_eq!(dot.rgba().len(), 4096);
        for (x, y) in [(0, 0), (31, 0), (0, 31), (31, 31)] {
            assert_eq!(alpha(x, y), 0);
        }
        for (x, y) in [(16, 16), (16, 0), (0, 16), (31, 16)] {
            assert_eq!(alpha(x, y), 255);
        }
    }

    #[test]
    fn the_window_looks_again_when_the_menu_knows_more() {
        let start = Snapshot::unknown();
        let known = snapshot();
        // The window has just read everything itself.
        assert!(!page_behind(&start, &known));
        assert!(!page_behind(&known, &known));
        let away = Snapshot::unknown().after(&known);
        assert!(!page_behind(&known, &away));
        assert!(page_behind(&away, &known));
        let on = Snapshot {
            incognito: true,
            ..known.clone()
        };
        assert!(page_behind(&known, &on));
        assert!(page_behind(&on, &known));
        let more = Snapshot {
            waiting: Some(1),
            ..known.clone()
        };
        assert!(page_behind(&known, &more));
        let uncounted = Snapshot {
            waiting: None,
            ..known.clone()
        };
        assert!(!page_behind(&uncounted, &known));
        let agents = Snapshot {
            live: LiveState::Agents,
            ..known.clone()
        };
        assert!(!page_behind(&known, &agents));
    }

    #[test]
    fn fallback_labels_are_localized() {
        assert_eq!(TrayLabels::fallback("ko").leave_incognito, "시크릿 끝내기");
        assert_eq!(TrayLabels::fallback("de").incognito, "Inkognito");
        assert_eq!(TrayLabels::fallback("ko").open, "Solum 열기");
        assert_eq!(TrayLabels::fallback("ja").quit, "Solum を終了");
        assert_eq!(TrayLabels::fallback("zh-Hans").open, "打开 Solum");
        assert_eq!(TrayLabels::fallback("zh-Hant").open, "打開 Solum");
        assert_eq!(TrayLabels::fallback("es").quit, "Salir de Solum");
        assert_eq!(TrayLabels::fallback("pt-BR").quit, "Encerrar o Solum");
        assert_eq!(TrayLabels::fallback("fr").timeline, "Ouvrir la chronologie");
        assert_eq!(TrayLabels::fallback("ko").updates, "업데이트 확인");
        assert_eq!(TrayLabels::fallback("de").pause, "Aufnahme pausieren");
        assert_eq!(TrayLabels::fallback("sv").timeline, "Open Timeline");
        assert_eq!(TrayLabels::fallback("en").pause, "Pause capture");
    }

    #[test]
    fn system_locales_find_the_language_of_the_app() {
        for (raw, locale) in [
            ("ko_KR.UTF-8", "ko"),
            ("ja_JP.UTF-8", "ja"),
            ("zh_CN.UTF-8", "zh-Hans"),
            ("zh_SG", "zh-Hans"),
            ("zh-Hans-HK", "zh-Hans"),
            ("zh_TW.UTF-8", "zh-Hant"),
            ("zh_HK", "zh-Hant"),
            ("zh_MO", "zh-Hant"),
            ("es_MX.UTF-8", "es"),
            ("pt_PT.UTF-8", "pt-BR"),
            ("fr_CA", "fr"),
            ("de_AT@euro", "de"),
            ("sv_SE.UTF-8", "en"),
            ("C", "en"),
            ("", "en"),
        ] {
            assert_eq!(locale_for(raw), locale, "{raw}");
        }
    }

    #[test]
    fn rejects_blank_or_oversized_labels() {
        let blank = TrayLabelInput {
            status_idle: "Idle".into(),
            status_recording: "Recording".into(),
            status_agents: "Running agents".into(),
            status_paused: " ".into(),
            status_offline: "Not connected".into(),
            open: "Open Solum".into(),
            timeline: "Open Timeline".into(),
            note: "Write a note or a task".into(),
            pause: "Pause capture".into(),
            resume: "Resume capture".into(),
            incognito: "Incognito".into(),
            enter_incognito: "Go incognito".into(),
            leave_incognito: "Leave incognito".into(),
            updates: "Check for updates".into(),
            quit: "Quit Solum".into(),
        };
        assert!(TrayLabels::from_input(blank).is_none());
    }

    #[test]
    fn scoped_snapshot_requires_complete_state() {
        let snapshot = snapshot_from_body(
            r#"{"workspace":"key-1","recording":true,"agents":false,"captureEnabled":true,"incognito":true,"waiting":3}"#,
        )
        .unwrap();
        assert_eq!(snapshot.workspace.as_deref(), Some("key-1"));
        assert!(snapshot.reachable && snapshot.capture_enabled);
        assert_eq!(snapshot.live, LiveState::Recording);
        assert!(snapshot.incognito);
        assert_eq!(snapshot.waiting, Some(3));
        let unknown = snapshot_from_body(
            r#"{"workspace":"key-1","recording":false,"agents":false,"captureEnabled":true,"incognito":false}"#,
        )
        .unwrap();
        assert_eq!(unknown.waiting, None);
        // Never "not incognito" because an answer says nothing of it.
        assert!(snapshot_from_body(
            r#"{"workspace":"key-1","recording":false,"agents":false,"captureEnabled":true}"#
        )
        .is_none());
        assert!(snapshot_from_body(
            r#"{"workspace":"../wrong","recording":false,"agents":false,"captureEnabled":true,"incognito":false}"#
        )
        .is_none());
        assert!(snapshot_from_body(r#"{"workspace":"key-1","captureEnabled":true}"#).is_none());
    }

    #[test]
    fn http_body_keeps_only_a_successful_response() {
        let ok = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"recording\":null}";
        assert_eq!(http_body(ok).as_deref(), Some("{\"recording\":null}"));
        assert_eq!(
            http_body("HTTP/1.1 403 Forbidden\r\n\r\n{\"error\":\"no\"}"),
            None
        );
        let chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{\"ok\"\r\n1\r\n}\r\n0\r\n\r\n";
        assert_eq!(http_body(chunked).as_deref(), Some("{\"ok\"}"));
    }

    #[test]
    fn icon_is_replaced_only_when_the_face_changes() {
        assert!(icon_changed(None, Face::Idle));
        assert!(!icon_changed(Some(Face::Idle), Face::Idle));
        assert!(icon_changed(Some(Face::Idle), Face::Recording));
        assert!(icon_changed(Some(Face::Idle), Face::Asleep));
        assert!(!icon_changed(Some(Face::Agents), Face::Agents));
    }

    #[test]
    fn the_mole_sleeps_only_when_nothing_runs_and_nothing_is_seen() {
        let at = |live, capture_enabled, reachable| {
            face(&Snapshot {
                live,
                capture_enabled,
                reachable,
                ..snapshot()
            })
        };
        assert_eq!(at(LiveState::Idle, true, true), Face::Idle);
        assert_eq!(at(LiveState::Idle, false, true), Face::Asleep);
        assert_eq!(face(&Snapshot::unknown()), Face::Asleep);
        // A recording goes on while capture of the screen is paused.
        assert_eq!(at(LiveState::Recording, false, true), Face::Recording);
        assert_eq!(at(LiveState::Agents, false, true), Face::Agents);
    }

    #[test]
    fn every_face_has_a_picture_of_its_own() {
        let faces = [Face::Idle, Face::Recording, Face::Agents, Face::Asleep];
        for (index, face) in faces.iter().enumerate() {
            let icon = load_icon(*face).unwrap();
            let size = if cfg!(target_os = "macos") { 44 } else { 32 };
            assert_eq!((icon.width(), icon.height()), (size, size));
            // The eyes of a template are holes: something in the middle of the head is see-through.
            if cfg!(target_os = "macos") {
                let head: Vec<u8> = (16..28)
                    .flat_map(|y| (14..31).map(move |x| (y * 44 + x) * 4 + 3))
                    .map(|at| icon.rgba()[at])
                    .collect();
                assert!(head.contains(&0) && head.contains(&255));
            }
            for other in &faces[index + 1..] {
                assert_ne!(icon_bytes(*face), icon_bytes(*other));
            }
        }
    }
}
