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
#[cfg(target_os = "macos")]
const DRAW: &str = "tray-draw";
const CAPTURE: &str = "tray-capture";
const INCOGNITO: &str = "tray-incognito";
const END_RECORDING: &str = "tray-end-recording";
/// Where no key works in every app, as under Wayland, this is the way to a quick note.
#[cfg(not(target_os = "macos"))]
const NOTE: &str = "tray-note";
const UPDATES: &str = "tray-updates";
const QUIT: &str = "tray-quit";
/// So many seconds a click on "Go incognito" or "End the recording" has, until the window is shown.
const CLICK_LOOKS: usize = 6;
const POLL: Duration = Duration::from_secs(2);
const HTTP_TIMEOUT: Duration = Duration::from_millis(800);
const DAEMON: &str = "127.0.0.1:47821";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayLabels {
    pub status_idle: String,
    pub capture_settings: String,
    pub status_waiting: String,
    pub status_permission: String,
    pub status_recording: String,
    pub status_capturing: String,
    pub status_agents: String,
    pub status_paused: String,
    pub status_offline: String,
    pub open: String,
    pub timeline: String,
    pub draw: String,
    pub note: String,
    pub pause: String,
    pub resume: String,
    pub end_recording: String,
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

/// Capture of the screen. It goes on beside a meeting or an agent.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Capture {
    /// Not switched on. That needs what the settings say about it, so the menu cannot do it.
    Off,
    Paused,
    Waiting,
    #[serde(skip)]
    Permission,
    Recording,
}

/// What the mole in the menu bar does. While agents work it is under the ground and looks for something. Its eyes are closed while capture is paused, in incognito, or while the service does not answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Face {
    Idle,
    Recording,
    /// It looks at the screen. Before the agents, because that has to be seen at all times.
    Watching,
    Permission,
    Agents,
    Asleep,
}

pub fn face(snapshot: &Snapshot) -> Face {
    match (snapshot.live, snapshot.capture) {
        (LiveState::Recording, _) => Face::Recording,
        (_, Capture::Recording) => Face::Watching,
        (_, Capture::Permission) => Face::Permission,
        (LiveState::Agents, _) => Face::Agents,
        (LiveState::Idle, Capture::Off | Capture::Waiting) if snapshot.reachable && !snapshot.incognito => Face::Idle,
        (LiveState::Idle, _) => Face::Asleep,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Snapshot {
    pub live: LiveState,
    pub capture: Capture,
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
            capture: Capture::Off,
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
    capture_settings: String,
    status_waiting: String,
    status_permission: String,
    status_recording: String,
    status_capturing: String,
    status_agents: String,
    status_paused: String,
    status_offline: String,
    open: String,
    timeline: String,
    draw: String,
    note: String,
    pause: String,
    resume: String,
    end_recording: String,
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
            "sv" => 9,
            _ => 0,
        };
        let text = |texts: [&str; 10]| texts[at].to_string();
        Self {
            status_permission: text([
                "Recording needs your permission",
                "화면 기록 권한이 필요합니다",
                "画面収録には許可が必要です",
                "录制屏幕需要你的许可",
                "錄製螢幕需要你的許可",
                "Se necesita permiso para grabar",
                "É preciso permitir a gravação",
                "Autorisation requise pour enregistrer",
                "Für die Aufnahme ist deine Erlaubnis nötig",
                "Inspelning kräver ditt tillstånd",
            ]),
            status_waiting: text([
                "Waiting",
                "대기 중",
                "待機中",
                "正在等待",
                "等待中",
                "En espera",
                "Aguardando",
                "En attente",
                "Wartet",
                "Väntar",
            ]),
            capture_settings: text([
                "Open the settings for it",
                "관련 설정 열기",
                "関連する設定を開く",
                "打开相关设置",
                "打開相關設定",
                "Abrir los ajustes para esto",
                "Abrir os ajustes para isto",
                "Ouvrir les réglages correspondants",
                "Einstellungen dafür öffnen",
                "Öppna inställningarna för det",
            ]),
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
                "Vilar",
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
                "Spelar in",
            ]),
            status_capturing: text([
                "Recording the screen",
                "화면 기록 중",
                "画面を記録中",
                "正在记录屏幕",
                "正在記錄螢幕",
                "Grabando la pantalla",
                "Gravando a tela",
                "Enregistrement de l’écran",
                "Bildschirm wird aufgezeichnet",
                "Spelar in skärmen",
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
                "Agenter som arbetar",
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
                "Inspelningen är pausad",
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
                "Inte ansluten",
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
                "Öppna Solum",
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
                "Öppna Tidslinje",
            ]),
            draw: text([
                "Draw and ask",
                "그려서 묻기",
                "描いて質問",
                "圈画提问",
                "圈畫提問",
                "Dibujar y preguntar",
                "Desenhar e perguntar",
                "Dessiner et demander",
                "Zeichnen und fragen",
                "Rita och fråga",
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
                "Skriv en anteckning eller uppgift",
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
                "Pausa inspelningen",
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
                "Återuppta inspelningen",
            ]),
            end_recording: text([
                "End the recording",
                "녹음 끝내기",
                "録音を終了",
                "结束录音",
                "結束錄音",
                "Terminar la grabación",
                "Encerrar a gravação",
                "Terminer l’enregistrement",
                "Aufzeichnung beenden",
                "Avsluta inspelningen",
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
                "Gå in i inkognitoläge",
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
                "Lämna inkognitoläget",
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
                "Sök efter uppdateringar",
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
                "Avsluta Solum",
            ]),
        }
    }

    fn from_input(input: TrayLabelInput) -> Option<Self> {
        let labels = Self {
            status_idle: input.status_idle,
            capture_settings: input.capture_settings,
            status_waiting: input.status_waiting,
            status_permission: input.status_permission,
            status_recording: input.status_recording,
            status_capturing: input.status_capturing,
            status_agents: input.status_agents,
            status_paused: input.status_paused,
            status_offline: input.status_offline,
            open: input.open,
            timeline: input.timeline,
            draw: input.draw,
            note: input.note,
            pause: input.pause,
            resume: input.resume,
            end_recording: input.end_recording,
            incognito: input.incognito,
            enter_incognito: input.enter_incognito,
            leave_incognito: input.leave_incognito,
            updates: input.updates,
            quit: input.quit,
        };
        let fields = [
            &labels.status_idle,
            &labels.capture_settings,
            &labels.status_waiting,
            &labels.status_permission,
            &labels.status_recording,
            &labels.status_capturing,
            &labels.status_agents,
            &labels.status_paused,
            &labels.status_offline,
            &labels.open,
            &labels.timeline,
            &labels.draw,
            &labels.note,
            &labels.pause,
            &labels.resume,
            &labels.end_recording,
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
            LiveState::Idle => match snapshot.capture {
                Capture::Recording => &self.status_capturing,
                // Nothing is captured in incognito, whatever the switch for it says.
                _ if snapshot.incognito => return self.incognito.clone(),
                Capture::Paused => &self.status_paused,
                Capture::Permission => &self.status_permission,
                Capture::Waiting => &self.status_waiting,
                Capture::Off => &self.status_idle,
            },
        };
        let mut text = live.clone();
        // Whatever else goes on, it is always said that the screen is being recorded.
        if snapshot.capture == Capture::Recording && snapshot.live != LiveState::Idle {
            text = format!("{text} · {}", self.status_capturing);
        }
        if snapshot.capture == Capture::Permission && snapshot.live != LiveState::Idle {
            text = format!("{text} · {}", self.status_permission);
        }
        if snapshot.incognito {
            text = format!("{} · {text}", self.incognito);
        }
        text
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
        match snapshot.capture {
            Capture::Permission => &self.capture_settings,
            Capture::Recording | Capture::Waiting => &self.pause,
            Capture::Off | Capture::Paused => &self.resume,
        }
    }
}

impl Snapshot {
    fn can_control_capture(&self) -> bool {
        self.reachable && self.capture != Capture::Off
    }

    /// Of a meeting, also while it is paused.
    fn can_end_recording(&self) -> bool {
        self.reachable && self.live == LiveState::Recording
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
    #[cfg(target_os = "macos")]
    if let Some(language) = crate::mac_language::preferred() {
        return locale_for(language).into();
    }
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
        "sv" => "sv",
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
            ("PATCH", "/api/capture", Some(payload), Some(key)) if valid_workspace(key) => {
                let paused = match payload {
                    r#"{"paused":true}"# => true,
                    r#"{"paused":false}"# => false,
                    _ => return None,
                };
                TrayRequest::Capture {
                    workspace: key.into(),
                    paused,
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
        capture: match serde_json::from_value(value.get("capture")?.clone()).ok()? {
            Capture::Waiting if value.get("captureWait").and_then(Value::as_str) == Some("permission") => Capture::Permission,
            other => other,
        },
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
            Face::Permission => include_bytes!("../icons/tray-template-permission@2x.png"),
            Face::Watching => include_bytes!("../icons/tray-template-capture@2x.png"),
            Face::Agents => include_bytes!("../icons/tray-template-agents@2x.png"),
            Face::Asleep => include_bytes!("../icons/tray-template-paused@2x.png"),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        match face {
            // Only the Mac app looks at the screen.
            Face::Idle | Face::Watching => include_bytes!("../icons/tray-color.png"),
            Face::Recording => include_bytes!("../icons/tray-color-recording.png"),
            Face::Agents => include_bytes!("../icons/tray-color-agents.png"),
            Face::Asleep | Face::Permission => include_bytes!("../icons/tray-color-paused.png"),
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
    #[cfg(target_os = "macos")]
    draw: MenuItem<tauri::Wry>,
    #[cfg(not(target_os = "macos"))]
    note: MenuItem<tauri::Wry>,
    capture: MenuItem<tauri::Wry>,
    end_recording: MenuItem<tauri::Wry>,
    incognito: MenuItem<tauri::Wry>,
    updates: MenuItem<tauri::Wry>,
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
        snapshot.can_control_capture(),
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let end_recording = MenuItem::with_id(
        app,
        END_RECORDING,
        &labels.end_recording,
        snapshot.can_end_recording(),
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
    let draw = MenuItem::with_id(app, DRAW, &labels.draw, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    let menu = Menu::with_items(
        app,
        &[
            &status, &end_recording, &separator, &open, &timeline, &draw, &capture, &incognito, &separator, &updates, &quit,
        ],
    )
    .map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let note = MenuItem::with_id(app, NOTE, &labels.note, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    // Without the switch for the capture, which only a Mac has.
    #[cfg(not(target_os = "macos"))]
    let menu = Menu::with_items(
        app,
        &[
            &status, &end_recording, &separator, &open, &timeline, &note, &incognito, &separator, &updates, &quit,
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok((
        menu,
        TrayMenu {
            status,
            open,
            timeline,
            #[cfg(target_os = "macos")]
            draw,
            #[cfg(not(target_os = "macos"))]
            note,
            capture,
            end_recording,
            incognito,
            updates,
            quit,
        },
    ))
}

fn apply_menu(menu: &TrayMenu, labels: &TrayLabels, snapshot: &Snapshot) {
    let _ = menu.status.set_text(labels.status_text(snapshot));
    let _ = menu.open.set_text(&labels.open);
    let _ = menu.timeline.set_text(&labels.timeline);
    #[cfg(target_os = "macos")]
    let _ = menu.draw.set_text(&labels.draw);
    #[cfg(not(target_os = "macos"))]
    let _ = menu.note.set_text(&labels.note);
    let _ = menu.capture.set_text(labels.capture_text(snapshot));
    let _ = menu.capture.set_enabled(snapshot.can_control_capture());
    let _ = menu.end_recording.set_text(&labels.end_recording);
    let _ = menu.end_recording.set_enabled(snapshot.can_end_recording());
    let _ = menu.incognito.set_text(labels.incognito_text(snapshot));
    let _ = menu.incognito.set_enabled(snapshot.reachable);
    let _ = menu.updates.set_text(&labels.updates);
    let _ = menu.quit.set_text(&labels.quit);
}

#[cfg(any(target_os = "macos", test))]
fn reset_overlay(before: &Snapshot, now: &Snapshot) -> bool {
    before.workspace.is_some()
        && (before.workspace != now.workspace
            || before.incognito != now.incognito
            || before.reachable && !now.reachable)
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
    #[cfg(target_os = "macos")]
    if reset_overlay(&before, &snapshot) {
        crate::native_timeline::invalidate(app, "workspace");
    }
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
        for _ in 0..CLICK_LOOKS {
            thread::sleep(Duration::from_secs(1));
            if publish_snapshot(&handle).is_none_or(|now| now.reachable && now.incognito) {
                return;
            }
        }
        let target = handle.clone();
        let _ = handle.run_on_main_thread(move || show_main(&target));
    });
}

/// The window has the microphone and what of the recording is not kept yet, so it ends it, as with its own button.
fn end_recording(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval("window.dispatchEvent(new Event('solum:tray-end-recording'))");
    }
    let handle = app.clone();
    thread::spawn(move || {
        // Another window can have begun it, or it is still being kept. Then it has to be seen that it goes on.
        for _ in 0..CLICK_LOOKS {
            thread::sleep(Duration::from_secs(1));
            if publish_snapshot(&handle)
                .is_none_or(|now| now.reachable && !now.can_end_recording())
            {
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
    // It only pauses and goes on. What was never switched on stays off.
    let body = match snapshot.capture {
        Capture::Off | Capture::Permission => return,
        Capture::Paused => r#"{"paused":false}"#,
        Capture::Waiting | Capture::Recording => r#"{"paused":true}"#,
    };
    let success = daemon_request(
        app,
        "PATCH",
        "/api/capture",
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
        // The menu itself is a window of Solum and so never in the picture.
        #[cfg(target_os = "macos")]
        DRAW => {
            if tauri::is_dev() || crate::native_timeline::show_freeze(app).is_err() {
                eprintln!("Draw and ask unavailable");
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
            if snapshot.capture == Capture::Permission {
                show_main(app);
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.eval("window.dispatchEvent(new Event('solum:capture-settings'))");
                }
                return;
            }
            let handle = app.clone();
            thread::spawn(move || toggle_capture(&handle, snapshot));
        }
        END_RECORDING => end_recording(app),
        INCOGNITO => {
            // What the menu said at the click counts, as for the capture.
            let shown = app
                .try_state::<TrayHost>()
                .and_then(|host| host.snapshot.lock().ok().map(|snapshot| snapshot.clone()));
            if let Some(snapshot) = shown {
                switch_incognito(app, &snapshot);
            }
        }
        UPDATES => check_for_updates(app),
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
            capture: Capture::Off,
            reachable: true,
            incognito: false,
            waiting: Some(0),
            workspace: Some("fixture".into()),
        }
    }

    #[test]
    fn overlay_privacy_changes_discard_even_a_parked_window() {
        let before = snapshot();
        let mut now = before.clone();
        assert!(!reset_overlay(&Snapshot::unknown(), &now));
        now.waiting = Some(1);
        assert!(!reset_overlay(&before, &now));
        now.incognito = true;
        assert!(reset_overlay(&before, &now));
        assert!(reset_overlay(&now, &before));
        now = snapshot();
        now.workspace = Some("replacement".into());
        assert!(reset_overlay(&before, &now));
        assert!(reset_overlay(&before, &Snapshot::unknown().after(&before)));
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
    }

    #[test]
    fn permission_has_its_own_face_and_opens_settings_instead_of_pausing() {
        let seen = snapshot_from_body(
            r#"{"workspace":"key-1","recording":false,"agents":false,"capture":"waiting","captureWait":"permission","incognito":false}"#,
        ).unwrap();
        let labels = TrayLabels::fallback("en");
        assert_eq!(face(&seen), Face::Permission);
        assert_eq!(labels.status_text(&seen), "Recording needs your permission");
        assert_eq!(labels.capture_text(&seen), "Open the settings for it");
        assert!(seen.can_control_capture());
    }

    #[test]
    fn status_and_capture_labels_follow_the_snapshot() {
        let labels = TrayLabels::fallback("en");
        let seen = |live, capture| {
            let snapshot = Snapshot { live, capture, ..snapshot() };
            (labels.status_text(&snapshot), labels.capture_text(&snapshot).to_string(), snapshot.can_control_capture())
        };
        let is = |status: &str, item: &str, can: bool| (status.to_string(), item.to_string(), can);
        assert_eq!(seen(LiveState::Idle, Capture::Off), is("Idle", "Resume capture", false));
        assert_eq!(seen(LiveState::Idle, Capture::Paused), is("Capture paused", "Resume capture", true));
        assert_eq!(seen(LiveState::Idle, Capture::Waiting), is("Waiting", "Pause capture", true));
        assert_eq!(seen(LiveState::Idle, Capture::Recording), is("Recording the screen", "Pause capture", true));
        assert_eq!(seen(LiveState::Agents, Capture::Paused), is("Running agents", "Resume capture", true));
        assert_eq!(seen(LiveState::Agents, Capture::Recording), is("Running agents · Recording the screen", "Pause capture", true));
        assert_eq!(seen(LiveState::Recording, Capture::Recording), is("Recording · Recording the screen", "Pause capture", true));
        assert_eq!(labels.status_text(&Snapshot::unknown()), "Not connected");
        assert!(!Snapshot::unknown().can_control_capture());
    }

    #[test]
    fn incognito_is_seen_beside_the_icon_and_in_the_menu() {
        let labels = TrayLabels::fallback("en");
        let off = snapshot();
        assert_eq!(labels.title(&off), None);
        assert_eq!(labels.incognito_text(&off), "Go incognito");
        let on = Snapshot {
            incognito: true,
            ..off.clone()
        };
        assert_eq!(labels.title(&on).as_deref(), Some("Incognito"));
        assert_eq!(labels.incognito_text(&on), "Leave incognito");
        assert_eq!(labels.status_text(&on), "Incognito");
        assert_eq!((face(&off), face(&on)), (Face::Idle, Face::Asleep));
        let paused = Snapshot {
            capture: Capture::Paused,
            ..on.clone()
        };
        assert_eq!(labels.status_text(&paused), "Incognito");
        let agents = Snapshot {
            live: LiveState::Agents,
            ..on
        };
        assert_eq!(labels.status_text(&agents), "Incognito · Running agents");
        // Should the screen still be recorded, both are said.
        let still = Snapshot {
            capture: Capture::Recording,
            ..paused
        };
        assert_eq!(labels.status_text(&still), "Incognito · Recording the screen");
        assert_eq!(face(&still), Face::Watching);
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
        assert_eq!(TrayLabels::fallback("ko").draw, "그려서 묻기");
        assert_eq!(TrayLabels::fallback("ko").updates, "업데이트 확인");
        assert_eq!(TrayLabels::fallback("de").pause, "Aufnahme pausieren");
        assert_eq!(TrayLabels::fallback("sv").timeline, "Öppna Tidslinje");
        assert_eq!(TrayLabels::fallback("sv").updates, "Sök efter uppdateringar");
        assert_eq!(TrayLabels::fallback("it").timeline, "Open Timeline");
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
            ("sv_SE.UTF-8", "sv"),
            ("it_IT.UTF-8", "en"),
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
            capture_settings: "Open the settings for it".into(),
            status_waiting: "Waiting".into(),
            status_permission: "Recording needs your permission".into(),
            status_recording: "Recording".into(),
            status_capturing: "Recording the screen".into(),
            status_agents: "Running agents".into(),
            status_paused: " ".into(),
            status_offline: "Not connected".into(),
            open: "Open Solum".into(),
            timeline: "Open Timeline".into(),
            draw: "Draw and ask".into(),
            note: "Write a note or a task".into(),
            pause: "Pause capture".into(),
            resume: "Resume capture".into(),
            end_recording: "End the recording".into(),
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
            r#"{"workspace":"key-1","recording":true,"agents":false,"capture":"recording","incognito":true,"waiting":3}"#,
        )
        .unwrap();
        assert_eq!(snapshot.workspace.as_deref(), Some("key-1"));
        assert!(snapshot.reachable && snapshot.capture == Capture::Recording);
        assert_eq!(snapshot.live, LiveState::Recording);
        assert!(snapshot.can_end_recording());
        assert!(snapshot.incognito);
        assert_eq!(snapshot.waiting, Some(3));
        let unknown = snapshot_from_body(
            r#"{"workspace":"key-1","recording":false,"agents":false,"capture":"off","incognito":false}"#,
        )
        .unwrap();
        assert_eq!(unknown.waiting, None);
        assert!(!unknown.can_end_recording());
        // Never "not incognito" because an answer says nothing of it.
        assert!(snapshot_from_body(
            r#"{"workspace":"key-1","recording":false,"agents":false,"capture":"recording"}"#
        )
        .is_none());
        assert!(snapshot_from_body(
            r#"{"workspace":"../wrong","recording":false,"agents":false,"capture":"recording","incognito":false}"#
        )
        .is_none());
        assert!(snapshot_from_body(r#"{"workspace":"key-1","capture":"recording","incognito":false}"#).is_none());
        assert!(snapshot_from_body(
            r#"{"workspace":"key-1","recording":false,"agents":false,"capture":"something","incognito":false}"#
        )
        .is_none());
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
        let at = |live, capture, reachable| {
            face(&Snapshot {
                live,
                capture,
                reachable,
                ..snapshot()
            })
        };
        assert_eq!(at(LiveState::Idle, Capture::Off, true), Face::Idle);
        assert_eq!(at(LiveState::Idle, Capture::Waiting, true), Face::Idle);
        assert_eq!(at(LiveState::Idle, Capture::Paused, true), Face::Asleep);
        assert_eq!(at(LiveState::Idle, Capture::Off, false), Face::Asleep);
        assert_eq!(face(&Snapshot::unknown()), Face::Asleep);
        // A recording goes on while capture of the screen is paused.
        assert_eq!(at(LiveState::Recording, Capture::Paused, true), Face::Recording);
        assert_eq!(at(LiveState::Agents, Capture::Paused, true), Face::Agents);
        // That the screen is recorded is seen whatever else works.
        assert_eq!(at(LiveState::Idle, Capture::Recording, true), Face::Watching);
        assert_eq!(at(LiveState::Agents, Capture::Recording, true), Face::Watching);
    }

    #[test]
    fn every_face_has_a_picture_of_its_own() {
        let mut faces = vec![Face::Idle, Face::Recording, Face::Agents, Face::Asleep];
        if cfg!(target_os = "macos") {
            faces.push(Face::Watching);
            faces.push(Face::Permission);
        }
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
