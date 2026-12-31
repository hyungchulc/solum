//! Dormant direct-host private transport for capture v2. The signed helper
//! still has no production source/authority. No IPC command, TCC, actual
//! native helper launch or production consent issuer is wired. Every failure
//! invalidates the session and drops only its owned child.
#![allow(dead_code)]
use super::native_capture_identity::VerifiedCapturePackage;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::{c_char, CString, OsStr},
    io::{self, Read, Write},
    net::Shutdown,
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::{ffi::OsStrExt, net::UnixStream},
    },
    path::Path,
    ptr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

const MAX_LINE: usize = 128 * 1024;
const FRESHNESS: Duration = Duration::from_secs(15);
const REQUEST_ID_LIMIT: u64 = 9_007_199_254_740_991;

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "capture v2 transport rejected")
}
fn expired() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "capture v2 deadline")
}
fn check_errno(result: libc::c_int) -> io::Result<()> {
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(result))
    }
}
fn hex(value: &[u8]) -> String {
    value.iter().map(|b| format!("{b:02x}")).collect()
}
fn valid_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn nonce() -> String {
    let mut bytes = [0u8; 32];
    // macOS system CSPRNG, no environment/credential input.
    unsafe { libc::arc4random_buf(bytes.as_mut_ptr().cast(), bytes.len()) };
    hex(&bytes)
}
fn digest(values: &[&str]) -> String {
    hex(&Sha256::digest(values.join("\0").as_bytes()))
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    pub(super) workspace: String,
    pub(super) generation: String,
    pub(super) policy: String,
}
impl Binding {
    // The future trusted bridge supplies actual canonical policy bytes and
    // current workspace/generation, never a renderer-supplied digest.
    pub(super) fn from_canonical(workspace: &[u8], generation: &[u8], policy: &[u8]) -> Self {
        fn hash(domain: &[u8], value: &[u8]) -> String {
            let mut hash = Sha256::new();
            hash.update(domain);
            hash.update([0]);
            hash.update(value);
            hex(&hash.finalize())
        }
        Self {
            workspace: hash(b"solum-capture-workspace-v2", workspace),
            generation: hash(b"solum-capture-generation-v2", generation),
            policy: hash(b"solum-capture-policy-v2", policy),
        }
    }
    fn valid(&self) -> bool {
        [&self.workspace, &self.generation, &self.policy]
            .iter()
            .all(|x| valid_hex(x))
    }
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AppSource {
    pub(super) name: String,
    pub(super) bundle_id: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Context {
    pub(super) active_app: AppSource,
    pub(super) window_title: String,
    pub(super) window_identity: String,
    pub(super) display_id: u64,
    pub(super) visible_apps: Vec<AppSource>,
    pub(super) visible_notification_apps: Vec<AppSource>,
    pub(super) visible_window_titles: Vec<String>,
    pub(super) has_complete_source_inventory: bool,
    pub(super) secure_field_active: bool,
}
impl Context {
    pub(super) fn digest(&self) -> io::Result<String> {
        if !self.has_complete_source_inventory
            || self.secure_field_active
            || self.display_id == 0
            || self.display_id > 9_007_199_254_740_991
            || self.window_title.trim().is_empty()
            || self.window_identity.trim().is_empty()
            || self
                .visible_window_titles
                .iter()
                .any(|s| s.trim().is_empty())
            || std::iter::once(&self.active_app)
                .chain(self.visible_apps.iter())
                .chain(self.visible_notification_apps.iter())
                .any(|a| {
                    a.name.trim().is_empty()
                        || a.bundle_id.trim().is_empty()
                        || a.bundle_id.eq_ignore_ascii_case("dev.solum.app")
                })
        {
            return Err(invalid());
        }
        let pair = |a: &AppSource| [a.name.clone(), a.bundle_id.clone()];
        let bytes = serde_json::to_vec(&(
            pair(&self.active_app),
            &self.window_title,
            &self.window_identity,
            self.display_id,
            self.visible_apps.iter().map(pair).collect::<Vec<_>>(),
            self.visible_notification_apps
                .iter()
                .map(pair)
                .collect::<Vec<_>>(),
            &self.visible_window_titles,
            self.has_complete_source_inventory,
            self.secure_field_active,
        ))
        .map_err(|_| invalid())?;
        if bytes.len() > 64 * 1024 {
            return Err(invalid());
        }
        let mut hash = Sha256::new();
        hash.update(b"solum-capture-writer-context-v1\0");
        hash.update(&bytes);
        Ok(hex(&hash.finalize()))
    }
}

const MAX_CONTEXT_BYTES: usize = 64 * 1024;
const MAX_SAMPLE_BYTES: usize = 7 * 1024 * 1024;
const MAX_TYPED_WIRE: usize = 10 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ActualSample {
    pub(super) context: Context,
    pub(super) text: String,
    pub(super) captured_at: String,
}
fn decode_typed<T: for<'de> Deserialize<'de>>(encoded: &str, limit: usize) -> io::Result<T> {
    if encoded.len() > limit.div_ceil(3) * 4 {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if bytes.len() > limit || STANDARD.encode(&bytes) != encoded {
        return Err(invalid());
    }
    let value: T = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    // Swift emits sorted compact UTF-8 JSON. Reconstruct that exact form
    // independently; typed decode above rejects duplicate/unknown keys.
    let parsed: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    let mut canonical = Vec::new();
    canonical_json(&parsed, &mut canonical)?;
    if canonical != bytes {
        return Err(invalid());
    }
    Ok(value)
}
fn canonical_json(v: &serde_json::Value, out: &mut Vec<u8>) -> io::Result<()> {
    match v {
        serde_json::Value::Object(map) => {
            out.push(b'{');
            let mut keys: Vec<_> = map.keys().collect();
            keys.sort();
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                out.extend(serde_json::to_vec(k).map_err(|_| invalid())?);
                out.push(b':');
                canonical_json(&map[*k], out)?;
            }
            out.push(b'}');
        }
        serde_json::Value::Array(values) => {
            out.push(b'[');
            for (i, x) in values.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                canonical_json(x, out)?;
            }
            out.push(b']');
        }
        _ => out.extend(serde_json::to_vec(v).map_err(|_| invalid())?),
    }
    Ok(())
}
fn context_payload(encoded: &str, claimed: &str) -> io::Result<Context> {
    let value: Context = decode_typed(encoded, MAX_CONTEXT_BYTES)?;
    if !valid_hex(claimed) || value.digest()? != claimed {
        return Err(invalid());
    }
    Ok(value)
}
fn sample_payload(encoded: &str, expected: &Context, claimed: &str) -> io::Result<ActualSample> {
    let value: ActualSample = decode_typed(encoded, MAX_SAMPLE_BYTES)?;
    let stamp = value.captured_at.as_bytes();
    let separators = [
        (4, b'-'),
        (7, b'-'),
        (10, b'T'),
        (13, b':'),
        (16, b':'),
        (19, b'.'),
        (23, b'Z'),
    ];
    if stamp.len() != 24
        || stamp.iter().enumerate().any(|(i, b)| {
            separators
                .iter()
                .find(|(j, _)| *j == i)
                .map_or(!b.is_ascii_digit(), |(_, c)| b != c)
        })
        || value.context != *expected
        || value.context.digest()? != claimed
        || value.text.trim().is_empty()
        || value
            .text
            .len()
            .saturating_add(value.context.window_title.len())
            > 1024 * 1024
    {
        return Err(invalid());
    }
    Ok(value)
}
/// One-use direct native user note. Cannot be constructed by renderer or wire,
/// and must be created by the explicit native review. No saved preference restores it.
pub(super) struct Consent {
    binding: Binding,
    issued: Instant,
    revoked: Arc<AtomicBool>,
}
impl Consent {
    fn current(&self) -> bool {
        self.binding.valid()
            && self.issued.elapsed() <= FRESHNESS
            && !self.revoked.load(Ordering::Acquire)
    }
}

#[derive(Debug, PartialEq, Eq)]
struct ReviewPolicy {
    interval: u64,
    excluded_apps: usize,
    excluded_notifications: usize,
    excluded_keywords: usize,
    scrub: bool,
}
fn review_policy(binding: &Binding, canonical: &str) -> Option<ReviewPolicy> {
    if !binding.valid() || canonical.len() > 64 * 1024 {
        return None;
    }
    let mut h = Sha256::new();
    h.update(b"solum-capture-policy-v2\0");
    h.update(canonical.as_bytes());
    if hex(&h.finalize()) != binding.policy {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(canonical).ok()?;
    let a = value.as_array()?;
    if a.len() != 8
        || a[0].as_u64()? > 9_007_199_254_740_991
        || a[1].as_bool() != Some(true)
        || a[6].as_bool() != Some(true)
    {
        return None;
    }
    let interval = a[2].as_u64()?;
    if !(1..=86400).contains(&interval) {
        return None;
    }
    let count = |v: &serde_json::Value| -> Option<usize> {
        let list = v.as_array()?;
        if list.len() > 4096
            || list
                .iter()
                .any(|s| s.as_str().is_none_or(|v| v.len() > 4096))
        {
            None
        } else {
            Some(list.len())
        }
    };
    Some(ReviewPolicy {
        interval,
        excluded_apps: count(&a[3])?,
        excluded_notifications: count(&a[4])?,
        excluded_keywords: count(&a[5])?,
        scrub: a[7].as_bool()?,
    })
}
struct NativeReviewCopy {
    title: String,
    message: String,
    cancel: &'static str,
    confirm: &'static str,
}
fn review_copy(policy: &ReviewPolicy, language: &str) -> NativeReviewCopy {
    let (i, a, n, k) = (
        policy.interval,
        policy.excluded_apps,
        policy.excluded_notifications,
        policy.excluded_keywords,
    );
    match language{
        "ko"=>NativeReviewCopy{title:"이 Mac에서 화면 텍스트를 한 번 캡처할까요?".into(),message:format!("화면 픽셀은 이 Mac의 메모리에서 OCR로 분석되고 텍스트만 저장됩니다. 이미지, 동영상, 오디오를 저장하거나 전송하지 않습니다. macOS 화면 기록 및 손쉬운 사용 권한이 별도로 필요할 수 있습니다.\n\n설정된 간격: {i}초 (이번에는 한 번만 캡처). 제외 앱 {a}개, 알림 앱 {n}개, 제외 알림 키워드 {k}개. 보안 입력은 캡처하지 않습니다. 비밀정보 제거: {}.\n\n동의 후 4초 안에 원하는 앱으로 전환하세요. 반복 캡처하지 않습니다.",if policy.scrub{"켜짐"}else{"꺼짐"}),cancel:"취소",confirm:"한 번 캡처"},
        "ja"=>NativeReviewCopy{title:"この Mac で画面テキストを一度収集しますか？".into(),message:format!("画面ピクセルをこの Mac のメモリで OCR 分析し、テキストのみを保存します。画像・動画・音声は保存または送信しません。macOS の画面収録・アクセシビリティ許可が別途必要な場合があります。\n\n設定された間隔: {i} 秒（今回は一度だけ）。除外アプリ {a}、通知アプリ {n}、除外通知キーワード {k}。セキュア入力は収集しません。機密情報の除去: {}。\n\n同意後 4 秒以内に対象のアプリに切り替えてください。繰り返し収集はしません。",if policy.scrub{"オン"}else{"オフ"}),cancel:"キャンセル",confirm:"一度収集"},
        "zh-Hans"=>NativeReviewCopy{title:"要在这台 Mac 上截取一次屏幕文字吗？".into(),message:format!("屏幕像素只在这台 Mac 的内存中由 OCR 分析，仅存储文字。不会存储或发送图像、视频或音频。可能还需要另外给予 macOS 的屏幕录制和辅助功能权限。\n\n设置的间隔：{i} 秒（这次只截取一次）。排除的 App：{a} 个；通知 App：{n} 个；通知关键词：{k} 个。安全输入绝不会被截取。清除机密信息：{}。\n\n确认后，请在 4 秒内切换到你想截取的 App。不会重复截取。",if policy.scrub{"开启"}else{"关闭"}),cancel:"取消",confirm:"截取一次"},
        "zh-Hant"=>NativeReviewCopy{title:"要在這部 Mac 上擷取一次螢幕文字嗎？".into(),message:format!("螢幕像素只在這部 Mac 的記憶體中以 OCR 分析，只儲存文字。不會儲存或傳送影像、影片或音訊。可能還需要另外給予 macOS 的螢幕錄製和輔助使用權限。\n\n設定的間隔：{i} 秒（這次只擷取一次）。排除的 App：{a} 個；通知 App：{n} 個；通知關鍵字：{k} 個。安全輸入絕不會被擷取。清除機密資訊：{}。\n\n確認後，請在 4 秒內切換到你想擷取的 App。不會重複擷取。",if policy.scrub{"開啟"}else{"關閉"}),cancel:"取消",confirm:"擷取一次"},
        "es"=>NativeReviewCopy{title:"¿Capturar una vez el texto de la pantalla en este Mac?".into(),message:format!("Los píxeles de la pantalla se analizan con OCR solo en la memoria de este Mac; únicamente se guarda el texto. No se guardan ni se envían imágenes, video ni audio. Puede que hagan falta por separado los permisos de macOS de grabación de pantalla y de accesibilidad.\n\nIntervalo configurado: {i} segundos (esta vez, una sola captura). Apps excluidas: {a}; apps de notificaciones: {n}; palabras clave de notificaciones: {k}. La entrada segura nunca se captura. Eliminación de secretos: {}.\n\nDespués de confirmar, cambia a la app que quieras en menos de 4 segundos. No se repite la captura.",if policy.scrub{"activada"}else{"desactivada"}),cancel:"Cancelar",confirm:"Capturar una vez"},
        "pt-BR"=>NativeReviewCopy{title:"Capturar o texto da tela uma vez neste Mac?".into(),message:format!("Os pixels da tela são analisados por OCR só na memória deste Mac; apenas o texto é guardado. Nenhuma imagem, vídeo ou áudio é guardado ou enviado. As permissões do macOS de Gravação de Tela e Acessibilidade podem ser necessárias à parte.\n\nIntervalo configurado: {i} segundos (desta vez, uma única captura). Apps excluídos: {a}; apps de notificação: {n}; palavras-chave de notificação: {k}. A entrada segura nunca é capturada. Remoção de segredos: {}.\n\nDepois de confirmar, mude para o app desejado em até 4 segundos. A captura não se repete.",if policy.scrub{"ativada"}else{"desativada"}),cancel:"Cancelar",confirm:"Capturar uma vez"},
        "fr"=>NativeReviewCopy{title:"Capturer une fois le texte à l’écran sur ce Mac ?".into(),message:format!("Les pixels de l’écran sont analysés par OCR uniquement dans la mémoire de ce Mac ; seul le texte est enregistré. Aucune image, vidéo ou piste audio n’est enregistrée ni envoyée. Les autorisations macOS d’enregistrement de l’écran et d’accessibilité peuvent être nécessaires séparément.\n\nIntervalle configuré : {i} secondes (une seule capture cette fois). Apps exclues : {a} ; apps de notification : {n} ; mots-clés de notification : {k}. La saisie sécurisée n’est jamais capturée. Suppression des secrets : {}.\n\nAprès avoir confirmé, passez à l’app voulue dans les 4 secondes. La capture ne se répète pas.",if policy.scrub{"activée"}else{"désactivée"}),cancel:"Annuler",confirm:"Capturer une fois"},
        "de"=>NativeReviewCopy{title:"Bildschirmtext auf diesem Mac einmal aufnehmen?".into(),message:format!("Die Bildpunkte des Bildschirms werden nur im Speicher dieses Mac per OCR ausgewertet; gespeichert wird nur Text. Bilder, Videos oder Ton werden weder gespeichert noch gesendet. Die macOS-Berechtigungen für Bildschirmaufnahme und Bedienungshilfen können zusätzlich nötig sein.\n\nEingestellter Abstand: {i} Sekunden (diesmal nur eine Aufnahme). Ausgeschlossene Apps: {a}; Apps für Mitteilungen: {n}; Stichwörter in Mitteilungen: {k}. Sichere Eingaben werden nie aufgenommen. Entfernen von Geheimnissen: {}.\n\nWechsle nach dem Bestätigen innerhalb von 4 Sekunden zur gewünschten App. Die Aufnahme wiederholt sich nicht.",if policy.scrub{"an"}else{"aus"}),cancel:"Abbrechen",confirm:"Einmal aufnehmen"},
        "sv"=>NativeReviewCopy{title:"Vill du läsa av skärmens text en gång på den här datorn?".into(),message:format!("Skärmens bildpunkter analyseras med OCR bara i datorns minne. Bara text sparas. Inga bilder, videor eller ljud sparas eller skickas. De separata macOS-behörigheterna för skärminspelning och hjälpmedel kan också behövas.\n\nInställt intervall: {i} sekunder (bara en gång nu). Undantagna appar: {a}. Appar för notiser: {n}. Ord i notiser: {k}. Säker inmatning läses aldrig av. Borttagning av hemligheter: {}.\n\nByt till appen du vill läsa av inom 4 sekunder efter att du har bekräftat. Det upprepas inte.",if policy.scrub{"på"}else{"av"}),cancel:"Avbryt",confirm:"Läs av en gång"},
        _=>NativeReviewCopy{title:"Capture screen text once on this Mac?".into(),message:format!("Screen pixels are analysed locally in memory for OCR; only text is stored on this Mac. No images, video or audio are stored or sent. macOS Screen Recording and Accessibility permissions may be required separately.\n\nConfigured interval: {i} seconds (one capture only). Excluded apps: {a}; notification apps: {n}; notification keywords: {k}. Secure input is never captured. Secret scrubbing: {}.\n\nAfter confirming, switch to your intended app within 4 seconds. No repeated capture.",if policy.scrub{"on"}else{"off"}),cancel:"Cancel",confirm:"Capture once"},
    }
}
extern "C" {
    fn solum_capture_permissions_ready() -> bool;
    fn solum_capture_confirm_text_only(
        title: *const c_char,
        message: *const c_char,
        cancel: *const c_char,
        confirm: *const c_char,
    ) -> bool;
}
fn native_review(copy: &NativeReviewCopy) -> bool {
    if unsafe { !solum_capture_permissions_ready() } { return false; }
    let Ok(title) = CString::new(copy.title.as_str()) else {
        return false;
    };
    let Ok(message) = CString::new(copy.message.as_str()) else {
        return false;
    };
    let Ok(cancel) = CString::new(copy.cancel) else {
        return false;
    };
    let Ok(confirm) = CString::new(copy.confirm) else {
        return false;
    };
    unsafe {
        solum_capture_confirm_text_only(
            title.as_ptr(),
            message.as_ptr(),
            cancel.as_ptr(),
            confirm.as_ptr(),
        )
    }
}
fn confirm_review(
    binding: &Binding,
    canonical: &str,
    language: &str,
    mut current: impl FnMut() -> bool,
    prompt: impl FnOnce(&NativeReviewCopy) -> bool,
) -> bool {
    if !current() {
        return false;
    }
    let Some(policy) = review_policy(binding, canonical) else {
        return false;
    };
    if !prompt(&review_copy(&policy, language)) {
        return false;
    }
    current()
}
/// Real native AppKit confirmation over an authenticated exact policy offer.
/// The opaque review intent is retained from the successful native extraction;
/// only the verified native menu path can issue it, after independent writer readiness.
/// Must run from native main event, never renderer, no TCC request here.
pub(super) fn review_native_consent(
    intent: super::managed_daemon::NativeCaptureGestureIntent,
    host: &super::managed_daemon::ManagedDaemonHost,
    binding: &Binding,
    canonical: &str,
    language: &str,
) -> Option<Consent> {
    if !confirm_review(
        binding,
        canonical,
        language,
        || intent.review_current(host, &binding.generation),
        native_review,
    ) {
        return None;
    }
    Some(Consent {
        binding: binding.clone(),
        issued: Instant::now(),
        revoked: intent.into_revocation(),
    })
}

struct SpawnActions(libc::posix_spawn_file_actions_t);
impl Drop for SpawnActions {
    fn drop(&mut self) {
        unsafe {
            libc::posix_spawn_file_actions_destroy(&mut self.0);
        }
    }
}
struct SpawnAttrs(libc::posix_spawnattr_t);
impl Drop for SpawnAttrs {
    fn drop(&mut self) {
        unsafe {
            libc::posix_spawnattr_destroy(&mut self.0);
        }
    }
}
struct OwnedChild {
    pid: libc::pid_t,
    reaped: bool,
}
impl OwnedChild {
    fn live(&mut self) -> bool {
        if self.reaped {
            return false;
        }
        loop {
            match unsafe { libc::waitpid(self.pid, ptr::null_mut(), libc::WNOHANG) } {
                0 => return true,
                seen if seen == self.pid => {
                    self.reaped = true;
                    return false;
                }
                _ if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted => continue,
                _ => {
                    self.reaped = true;
                    return false;
                } // uncertainty: never signal an unowned PID
            }
        }
    }
}
impl Drop for OwnedChild {
    fn drop(&mut self) {
        if !self.live() {
            return;
        }
        // Exact unreaped direct child only. Never process groups, PID lookup,
        // shell or a caller-provided signal target.
        unsafe {
            libc::kill(self.pid, libc::SIGKILL);
        }
        let deadline = Instant::now() + Duration::from_millis(500);
        while self.live() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        if !self.reaped {
            // Ownership moves to a no-signal waiter if the kernel has not
            // reaped within the bounded drop interval.
            let pid = self.pid;
            self.reaped = true;
            std::thread::spawn(move || loop {
                let result = unsafe { libc::waitpid(pid, ptr::null_mut(), 0) };
                if result == pid || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted
                {
                    break;
                }
            });
        }
    }
}
struct OwnedSocket {
    stream: UnixStream,
    child: OwnedChild,
    resumed: bool,
}
impl OwnedSocket {
    fn resume(&mut self) -> io::Result<()> {
        if self.resumed || !self.child.live() {
            return Err(invalid());
        }
        if unsafe { libc::kill(self.child.pid, libc::SIGCONT) } != 0 {
            return Err(io::Error::last_os_error());
        }
        self.resumed = true;
        if !self.child.live() {
            return Err(invalid());
        }
        Ok(())
    }
}
impl Drop for OwnedSocket {
    fn drop(&mut self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

/// Fixed AF_UNIX pair; no listener, name, reconnection or inherited env.
/// Internal seam: production caller uses only canonical signed package helper
/// and literal v2 flag; tests use the test binary's isolated fixture entry.
fn spawn_owned(path: &Path, args: &[&OsStr], env: &[&OsStr]) -> io::Result<OwnedSocket> {
    let (parent, child) = UnixStream::pair()?;
    // Duplicate above stdio + protocol fd even when parent/child occupied fd3.
    let duplicate = unsafe { libc::fcntl(child.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 4) };
    if duplicate < 0 {
        return Err(io::Error::last_os_error());
    }
    let duplicate = unsafe { OwnedFd::from_raw_fd(duplicate) };
    // No SIGPIPE to the native host if the peer exits.
    let on: libc::c_int = 1;
    if unsafe {
        libc::setsockopt(
            parent.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_NOSIGPIPE,
            (&on as *const libc::c_int).cast(),
            std::mem::size_of_val(&on) as libc::socklen_t,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    let path = CString::new(path.as_os_str().as_bytes()).map_err(|_| invalid())?;
    let argv: Vec<CString> = std::iter::once(Ok(path.clone()))
        .chain(args.iter().map(|a| CString::new(a.as_bytes())))
        .collect::<Result<_, _>>()
        .map_err(|_| invalid())?;
    let envp: Vec<CString> = env
        .iter()
        .map(|a| CString::new(a.as_bytes()))
        .collect::<Result<_, _>>()
        .map_err(|_| invalid())?;
    let argv: Vec<_> = argv
        .iter()
        .map(|x| x.as_ptr().cast_mut())
        .chain(std::iter::once(ptr::null_mut()))
        .collect();
    let envp: Vec<_> = envp
        .iter()
        .map(|x| x.as_ptr().cast_mut())
        .chain(std::iter::once(ptr::null_mut()))
        .collect();
    unsafe {
        let mut actions = ptr::null_mut();
        check_errno(libc::posix_spawn_file_actions_init(&mut actions))?;
        let mut actions = SpawnActions(actions);
        let null = b"/dev/null\0";
        for fd in 0..3 {
            check_errno(libc::posix_spawn_file_actions_addopen(
                &mut actions.0,
                fd,
                null.as_ptr().cast(),
                libc::O_RDWR,
                0,
            ))?;
        }
        check_errno(libc::posix_spawn_file_actions_adddup2(
            &mut actions.0,
            duplicate.as_raw_fd(),
            3,
        ))?;
        let mut attr = ptr::null_mut();
        check_errno(libc::posix_spawnattr_init(&mut attr))?;
        let mut attr = SpawnAttrs(attr);
        check_errno(libc::posix_spawnattr_setflags(
            &mut attr.0,
            (libc::POSIX_SPAWN_CLOEXEC_DEFAULT | libc::POSIX_SPAWN_START_SUSPENDED)
                as libc::c_short,
        ))?;
        let mut pid = 0;
        check_errno(libc::posix_spawn(
            &mut pid,
            path.as_ptr(),
            &actions.0,
            &attr.0,
            argv.as_ptr(),
            envp.as_ptr(),
        ))?;
        if pid <= 0 {
            return Err(invalid());
        }
        drop(child);
        Ok(OwnedSocket {
            stream: parent,
            child: OwnedChild { pid, reaped: false },
            resumed: false,
        })
    }
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or_else(expired)
}
fn write_frame<T: Serialize>(
    stream: &mut UnixStream,
    deadline: Instant,
    frame: &T,
) -> io::Result<()> {
    write_frame_guarded(stream, deadline, frame, || true)
}
fn write_frame_guarded<T: Serialize>(
    stream: &mut UnixStream,
    deadline: Instant,
    frame: &T,
    mut current: impl FnMut() -> bool,
) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(frame).map_err(|_| invalid())?;
    if bytes.len() > MAX_LINE || bytes.iter().any(|b| !(32..=126).contains(b) || *b == b'\\') {
        return Err(invalid());
    }
    bytes.push(b'\n');
    stream.set_write_timeout(Some(Duration::from_millis(50)))?;
    let mut offset = 0;
    while offset < bytes.len() {
        if !current() {
            return Err(invalid());
        }
        remaining(deadline)?;
        match stream.write(&bytes[offset..]) {
            Ok(0) => return Err(invalid()),
            Ok(n) => offset += n,
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::Interrupted
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                ) =>
            {
                continue
            }
            Err(e) => return Err(e),
        }
    }
    if !current() {
        return Err(invalid());
    }
    remaining(deadline)?;
    Ok(())
}
fn read_frame<T: for<'de> Deserialize<'de>>(
    stream: &mut UnixStream,
    deadline: Instant,
    current: impl FnMut() -> bool,
) -> io::Result<T> {
    read_frame_limited(stream, deadline, MAX_LINE, current)
}
fn read_frame_limited<T: for<'de> Deserialize<'de>>(
    stream: &mut UnixStream,
    deadline: Instant,
    limit: usize,
    mut current: impl FnMut() -> bool,
) -> io::Result<T> {
    let mut bytes = Vec::new();
    stream.set_read_timeout(Some(Duration::from_millis(50)))?;
    let mut chunk = [0u8; 8192];
    loop {
        if !current() {
            return Err(invalid());
        }
        remaining(deadline)?;
        let size = match stream.read(&mut chunk) {
            Ok(0) => return Err(invalid()),
            Ok(n) => n,
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::Interrupted
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                ) =>
            {
                continue
            }
            Err(e) => return Err(e),
        };
        let data = &chunk[..size];
        let newline = data.iter().position(|b| *b == b'\n');
        let end = newline.unwrap_or(size);
        // One exact serial packet, no buffered follow-on request. Ordinary
        // ASCII envelope only; inner JSON lives in bounded canonical Base64.
        if newline.is_some() && end + 1 != size
            || bytes.len().saturating_add(end) > limit
            || data[..end]
                .iter()
                .any(|b| !(32..=126).contains(b) || *b == b'\\')
        {
            return Err(invalid());
        }
        bytes.extend_from_slice(&data[..end]);
        if newline.is_some() {
            break;
        }
    }
    if !current() {
        return Err(invalid());
    }
    remaining(deadline)?;
    serde_json::from_slice(&bytes).map_err(|_| invalid())
}
#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum Hello {
    #[serde(rename = "hello", rename_all = "camelCase")]
    Hello { version: u8, helper_nonce: String },
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Admit<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    version: u8,
    helper_nonce: &'a str,
    host_nonce: &'a str,
    workspace: &'a str,
    generation: &'a str,
    policy: &'a str,
    explicit_consent: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Admitted {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    session: String,
    workspace: String,
    generation: String,
    policy: String,
}
#[derive(Serialize)]
struct StatusRequest<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    version: u8,
    session: &'a str,
    workspace: &'a str,
    generation: &'a str,
    policy: &'a str,
    id: u64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StatusResponse {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    id: u64,
    available: bool,
}
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub(super) struct HelperProcessGeneration {
    pub(super) pid: u32,
    pub(super) start_seconds: u64,
    pub(super) start_micros: u64,
}
impl HelperProcessGeneration {
    fn retained(child: &mut OwnedChild) -> Option<Self> {
        if !child.live() {
            return None;
        }
        let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        let received = unsafe {
            libc::proc_pidinfo(
                child.pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        if received != size {
            return None;
        }
        let info = unsafe { info.assume_init() };
        if info.pbi_pid != child.pid as u32
            || info.pbi_ppid != unsafe { libc::getpid() } as u32
            || info.pbi_start_tvsec == 0
            || info.pbi_start_tvsec > 9_007_199_254_740_991
            || info.pbi_start_tvusec > 999999
            || !child.live()
        {
            return None;
        }
        Some(Self {
            pid: info.pbi_pid,
            start_seconds: info.pbi_start_tvsec,
            start_micros: info.pbi_start_tvusec,
        })
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum TypedStage {
    Dormant,
    Available,
    Prepared,
    Challenged,
    Finished,
}
#[derive(Serialize)]
struct BoundPacket<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    version: u8,
    session: &'a str,
    workspace: &'a str,
    generation: &'a str,
    policy: &'a str,
    id: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TypedPrepareRequest<'a> {
    #[serde(flatten)]
    base: BoundPacket<'a>,
    policy_base64: &'a str,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TypedPreparedReply {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    id: u64,
    context: String,
    context_base64: String,
}
#[derive(Serialize)]
struct TypedCaptureRequest<'a> {
    #[serde(flatten)]
    base: BoundPacket<'a>,
    #[serde(rename = "preparedID")]
    prepared_id: u64,
    context: &'a str,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TypedChallengeReply {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    id: u64,
    session: String,
    nonce: String,
    context: String,
    context_base64: String,
}
#[derive(Serialize)]
struct TypedGrantRequest<'a> {
    #[serde(flatten)]
    base: BoundPacket<'a>,
    nonce: &'a str,
    context: &'a str,
    allowed: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TypedCompletedReply {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    id: u64,
    session: String,
    context: String,
    sample_base64: String,
}
pub(super) struct PreparedHelperContext {
    pub(super) id: u64,
    pub(super) digest: String,
    pub(super) context: Context,
}
pub(super) struct FreshHelperChallenge {
    pub(super) id: u64,
    pub(super) nonce: String,
    pub(super) digest: String,
    pub(super) context: Context,
}
/// Opaque native helper admission receipt. Constructed only after exact
/// same-stream proof and retained child verification; never from a renderer
/// payload or plain digest. It is not Clone/Serialize and not a capture grant.
pub(super) struct VerifiedHelperReceipt {
    binding: Binding,
    session: String,
    helper_nonce: String,
    host_nonce: String,
    generation: HelperProcessGeneration,
}
impl VerifiedHelperReceipt {
    pub(super) fn binding(&self) -> &Binding {
        &self.binding
    }
    pub(super) fn session(&self) -> &str {
        &self.session
    }
    pub(super) fn generation(&self) -> HelperProcessGeneration {
        self.generation
    }
    pub(super) fn nonces(&self) -> (&str, &str) {
        (&self.helper_nonce, &self.host_nonce)
    }
}
/// Owning session; not an acquisition authority. Production is dormant and
/// status can only say unavailable. No prepare, capture, grant or sample path.
pub(super) struct DormantSession<V> {
    socket: OwnedSocket,
    consent: Consent,
    receipt: VerifiedHelperReceipt,
    writer_claimed: bool,
    typed_stage: TypedStage,
    id: u64,
    verified: V,
}
impl<V: FnMut(u32, &Binding) -> bool> DormantSession<V> {
    fn check(
        socket: &mut OwnedSocket,
        consent: &Consent,
        verified: &mut impl FnMut(u32, &Binding) -> bool,
    ) -> io::Result<()> {
        if !consent.current()
            || !socket.child.live()
            || !verified(socket.child.pid as u32, &consent.binding)
            || !socket.child.live()
            || !consent.current()
        {
            return Err(invalid());
        }
        Ok(())
    }
    fn admit(mut socket: OwnedSocket, consent: Consent, mut verified: V) -> io::Result<Self> {
        let deadline = consent.issued + FRESHNESS;
        Self::check(&mut socket, &consent, &mut verified)?;
        let generation =
            HelperProcessGeneration::retained(&mut socket.child).ok_or_else(invalid)?;
        let Hello::Hello {
            version,
            helper_nonce,
        } = read_frame(&mut socket.stream, deadline, || consent.current())?;
        if version != 2 || !valid_hex(&helper_nonce) {
            return Err(invalid());
        }
        let host_nonce = nonce();
        if host_nonce == helper_nonce {
            return Err(invalid());
        }
        let b = &consent.binding;
        let session = digest(&[
            "solum-capture-session-v2",
            &helper_nonce,
            &host_nonce,
            &b.workspace,
            &b.generation,
            &b.policy,
        ]);
        Self::check(&mut socket, &consent, &mut verified)?;
        let b = &consent.binding;
        write_frame(
            &mut socket.stream,
            deadline,
            &Admit {
                kind: "admit",
                version: 2,
                helper_nonce: &helper_nonce,
                host_nonce: &host_nonce,
                workspace: &b.workspace,
                generation: &b.generation,
                policy: &b.policy,
                explicit_consent: true,
            },
        )?;
        let response: Admitted = read_frame(&mut socket.stream, deadline, || consent.current())?;
        if response.kind != "admitted"
            || response.version != 2
            || response.session != session
            || response.workspace != b.workspace
            || response.generation != b.generation
            || response.policy != b.policy
        {
            return Err(invalid());
        }
        Self::check(&mut socket, &consent, &mut verified)?;
        if HelperProcessGeneration::retained(&mut socket.child) != Some(generation) {
            return Err(invalid());
        }
        let receipt = VerifiedHelperReceipt {
            binding: consent.binding.clone(),
            session,
            helper_nonce,
            host_nonce,
            generation,
        };
        Ok(Self {
            socket,
            consent,
            receipt,
            writer_claimed: false,
            typed_stage: TypedStage::Dormant,
            id: 0,
            verified,
        })
    }
    /// Future writer composition may borrow only the receipt of this still
    /// live verified helper/consent. Borrowed opaque evidence is not an
    /// acquisition authority; writer independently revalidates the digest.
    /// Lightweight wait-boundary check; full dynamic signed-package/identity
    /// checks run immediately before and after admission via receipt_if_current.
    fn invalidate_receipt(&mut self) {
        self.consent.revoked.store(true, Ordering::Release);
        let _ = self.socket.stream.shutdown(Shutdown::Both);
    }
    pub(super) fn receipt_liveness(&mut self) -> bool {
        if self.consent.current()
            && HelperProcessGeneration::retained(&mut self.socket.child)
                == Some(self.receipt.generation)
        {
            true
        } else {
            self.invalidate_receipt();
            false
        }
    }
    pub(super) fn receipt_if_current(&mut self) -> io::Result<&VerifiedHelperReceipt> {
        if let Err(e) = Self::check(&mut self.socket, &self.consent, &mut self.verified) {
            self.invalidate_receipt();
            return Err(e);
        }
        if !self.receipt_liveness() {
            return Err(invalid());
        }
        Ok(&self.receipt)
    }
    /// One opaque helper admission receipt can be linked to a writer offer
    /// once; mismatch, lost reply or timeout never permits another claim.
    pub(super) fn claim_writer_receipt(&mut self) -> io::Result<&VerifiedHelperReceipt> {
        if self.writer_claimed {
            self.invalidate_receipt();
            return Err(invalid());
        }
        self.writer_claimed = true;
        self.receipt_if_current()
    }
    fn next_id(&mut self) -> io::Result<u64> {
        let id = self
            .id
            .checked_add(1)
            .filter(|n| *n <= REQUEST_ID_LIMIT)
            .ok_or_else(invalid)?;
        self.id = id;
        Ok(id)
    }
    fn bound_packet<'a>(
        kind: &'static str,
        id: u64,
        b: &'a Binding,
        session: &'a str,
    ) -> BoundPacket<'a> {
        BoundPacket {
            kind,
            version: 2,
            session,
            workspace: &b.workspace,
            generation: &b.generation,
            policy: &b.policy,
            id,
        }
    }
    fn typed_roundtrip<Q: Serialize, R: for<'de> Deserialize<'de>>(
        &mut self,
        request: &Q,
        limit: usize,
        mut writer_live: impl FnMut() -> bool,
    ) -> io::Result<R> {
        if self.receipt_if_current().is_err() || !writer_live() {
            self.invalidate_receipt();
            return Err(invalid());
        }
        let deadline = self.consent.issued + FRESHNESS;
        let expected = self.receipt.generation;
        let result = {
            let consent = &self.consent;
            let (stream, child) = (&mut self.socket.stream, &mut self.socket.child);
            let mut current = || {
                consent.current()
                    && HelperProcessGeneration::retained(child) == Some(expected)
                    && writer_live()
            };
            write_frame_guarded(stream, deadline, request, &mut current)
                .and_then(|_| read_frame_limited(stream, deadline, limit, &mut current))
        };
        if result.is_err() || !writer_live() || self.receipt_if_current().is_err() {
            self.invalidate_receipt();
            return Err(invalid());
        }
        result
    }
    pub(super) fn status_available(
        &mut self,
        writer_live: impl FnMut() -> bool,
    ) -> io::Result<bool> {
        if self.typed_stage != TypedStage::Dormant {
            self.invalidate_receipt();
            return Err(invalid());
        }
        let id = self.next_id()?;
        let b = self.receipt.binding.clone();
        let session = self.receipt.session.clone();
        let response: StatusResponse = self.typed_roundtrip(
            &Self::bound_packet("status", id, &b, &session),
            MAX_LINE,
            writer_live,
        )?;
        if response.kind != "status" || response.version != 2 || response.id != id {
            self.invalidate_receipt();
            return Err(invalid());
        }
        self.typed_stage = if response.available {
            TypedStage::Available
        } else {
            TypedStage::Finished
        };
        Ok(response.available)
    }
    pub(super) fn prepare_typed(
        &mut self,
        canonical_policy: &str,
        writer_live: impl FnMut() -> bool,
    ) -> io::Result<PreparedHelperContext> {
        if self.typed_stage != TypedStage::Available
            || !self.writer_claimed
            || review_policy(&self.receipt.binding, canonical_policy).is_none()
        {
            self.invalidate_receipt();
            return Err(invalid());
        }
        let id = self.next_id()?;
        let b = self.receipt.binding.clone();
        let session = self.receipt.session.clone();
        let policy_base64 = STANDARD.encode(canonical_policy.as_bytes());
        let response: TypedPreparedReply = self.typed_roundtrip(
            &TypedPrepareRequest {
                base: Self::bound_packet("prepare", id, &b, &session),
                policy_base64: &policy_base64,
            },
            MAX_LINE,
            writer_live,
        )?;
        if response.kind != "prepared" || response.version != 2 || response.id != id {
            self.invalidate_receipt();
            return Err(invalid());
        }
        let context = match context_payload(&response.context_base64, &response.context) {
            Ok(v) => v,
            Err(e) => {
                self.invalidate_receipt();
                return Err(e);
            }
        };
        self.typed_stage = TypedStage::Prepared;
        Ok(PreparedHelperContext {
            id,
            digest: response.context,
            context,
        })
    }
    pub(super) fn capture_challenge(
        &mut self,
        prepared: &PreparedHelperContext,
        writer_live: impl FnMut() -> bool,
    ) -> io::Result<FreshHelperChallenge> {
        if self.typed_stage != TypedStage::Prepared
            || prepared.id != self.id
            || !prepared
                .context
                .digest()
                .is_ok_and(|v| v == prepared.digest)
        {
            self.invalidate_receipt();
            return Err(invalid());
        }
        let id = self.next_id()?;
        let b = self.receipt.binding.clone();
        let session = self.receipt.session.clone();
        let response: TypedChallengeReply = self.typed_roundtrip(
            &TypedCaptureRequest {
                base: Self::bound_packet("capture", id, &b, &session),
                prepared_id: prepared.id,
                context: &prepared.digest,
            },
            MAX_LINE,
            writer_live,
        )?;
        if response.kind != "challenge"
            || response.version != 2
            || response.id != id
            || response.session != session
            || response.context != prepared.digest
            || !valid_hex(&response.nonce)
            || response.nonce == self.receipt.helper_nonce
            || response.nonce == self.receipt.host_nonce
            || response.nonce == session
        {
            self.invalidate_receipt();
            return Err(invalid());
        }
        let context = match context_payload(&response.context_base64, &response.context) {
            Ok(v) => v,
            Err(e) => {
                self.invalidate_receipt();
                return Err(e);
            }
        };
        if context != prepared.context {
            self.invalidate_receipt();
            return Err(invalid());
        }
        self.typed_stage = TypedStage::Challenged;
        Ok(FreshHelperChallenge {
            id,
            nonce: response.nonce,
            digest: response.context,
            context,
        })
    }
    /// Only opaque writer revalidation proof authorizes this exact single
    /// acquisition. State consumed before any bytes; no retry on ambiguity.
    pub(super) fn grant_sample(
        &mut self,
        challenge: &FreshHelperChallenge,
        proof: &super::native_capture_writer_bridge::WriterPixelGrant,
        writer_live: impl FnMut() -> bool,
    ) -> io::Result<ActualSample> {
        if self.typed_stage != TypedStage::Challenged
            || challenge.id != self.id
            || !challenge
                .context
                .digest()
                .is_ok_and(|v| v == challenge.digest)
            || !proof.matches(&self.receipt.binding, &self.receipt.session, challenge)
        {
            self.invalidate_receipt();
            return Err(invalid());
        }
        self.typed_stage = TypedStage::Finished;
        let b = self.receipt.binding.clone();
        let session = self.receipt.session.clone();
        let response: TypedCompletedReply = self.typed_roundtrip(
            &TypedGrantRequest {
                base: Self::bound_packet("grant", challenge.id, &b, &session),
                nonce: &challenge.nonce,
                context: &challenge.digest,
                allowed: true,
            },
            MAX_TYPED_WIRE,
            writer_live,
        )?;
        if response.kind != "completed"
            || response.version != 2
            || response.id != challenge.id
            || response.session != session
            || response.context != challenge.digest
        {
            self.invalidate_receipt();
            return Err(invalid());
        }
        match sample_payload(
            &response.sample_base64,
            &challenge.context,
            &challenge.digest,
        ) {
            Ok(v) => Ok(v),
            Err(e) => {
                self.invalidate_receipt();
                Err(e)
            }
        }
    }
    #[cfg(test)]
    pub(crate) fn synthetic_revocation(&self) -> Arc<AtomicBool> {
        self.consent.revoked.clone()
    }
    /// Consumes the dormant session; no retry, no successful availability,
    /// no operation may be sent after an invalid identity or reply.
    pub(super) fn unavailable(mut self) -> io::Result<()> {
        if self.status_available(|| true)? {
            self.invalidate_receipt();
            return Err(invalid());
        }
        Ok(())
    }
}
/// Native-only once-launch, after trusted consent and independent authenticated
/// writer readiness. No renderer route may construct a
/// Consent or supply arbitrary path/identity/daemon generation. The bridge's
/// callback must independently bind the same current native-owned daemon.
pub(super) fn launch_verified_once<'a>(
    package: &'a VerifiedCapturePackage,
    consent: Consent,
    mut bridge_current: impl FnMut(&Binding) -> bool + 'a,
) -> io::Result<DormantSession<impl FnMut(u32, &Binding) -> bool + 'a>> {
    if !consent.current() || !bridge_current(&consent.binding) || !package.unchanged() {
        return Err(invalid());
    }
    let mut child = spawn_owned(package.helper(), &[OsStr::new("--owned-capture-v2")], &[])?;
    // Suspended before user code runs; a replaced path cannot execute until
    // exact live helper signing identity, unchanged package and bridge agree.
    if !child.child.live()
        || !package.child_verified(child.child.pid as u32)
        || !child.child.live()
        || !bridge_current(&consent.binding)
        || !consent.current()
    {
        return Err(invalid());
    }
    child.resume()?;
    DormantSession::admit(child, consent, move |pid, binding| {
        bridge_current(binding) && package.child_verified(pid)
    })
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::{json, Value};
    const MARKER: &str = "SOLUM_SYNTHETIC_CAPTURE_CHILD";
    fn binding() -> Binding {
        Binding::from_canonical(
            b"fixture workspace",
            b"owned generation",
            b"canonical policy",
        )
    }
    fn consent() -> Consent {
        Consent {
            binding: binding(),
            issued: Instant::now(),
            revoked: Arc::new(AtomicBool::new(false)),
        }
    }
    fn fixture_suspended(mode: &str) -> OwnedSocket {
        fixture_suspended_with_binding(mode, None)
    }
    fn fixture_suspended_with_binding(mode: &str, expected: Option<&Binding>) -> OwnedSocket {
        // Own exact test binary only; no actual packaged helper/permission.
        let path = std::env::current_exe().unwrap();
        let env = format!("{MARKER}={mode}");
        let bound = expected.map(|b| {
            format!(
                "SOLUM_SYNTHETIC_CAPTURE_BINDING={}",
                serde_json::to_string(b).unwrap()
            )
        });
        let mut child_env = vec![OsStr::new(&env)];
        if let Some(value) = &bound {
            child_env.push(OsStr::new(value));
        }
        spawn_owned(
            &path,
            &[
                OsStr::new("--exact"),
                OsStr::new("native_capture_transport::tests::synthetic_child"),
                OsStr::new("--test-threads=1"),
            ],
            &child_env,
        )
        .unwrap()
    }
    fn fixture(mode: &str) -> OwnedSocket {
        let mut child = fixture_suspended(mode);
        child.resume().unwrap();
        child
    }
    /// Cross-component test uses a real synthetic fd3 peer to issue opaque
    /// receipt for the writer's exact offer binding; no raw production seam.
    pub(crate) fn synthetic_session_for_binding(
        expected: Binding,
    ) -> DormantSession<impl FnMut(u32, &Binding) -> bool> {
        let mut child = fixture_suspended_with_binding("ok", Some(&expected));
        child.resume().unwrap();
        let pid = child.child.pid as u32;
        let c = Consent {
            binding: expected.clone(),
            ..consent()
        };
        DormantSession::admit(child, c, move |p, b| p == pid && *b == expected).unwrap()
    }
    pub(crate) fn swift_typed_fixture(
        path: &Path,
        expected: Binding,
        changed: bool,
    ) -> DormantSession<impl FnMut(u32, &Binding) -> bool> {
        let canonical = path.canonicalize().unwrap();
        assert_eq!(
            canonical.file_name().and_then(|v| v.to_str()),
            Some("NativeCaptureFixture")
        );
        assert!(canonical
            .to_string_lossy()
            .contains("/native/macos-capture/.build/"));
        let mode = if changed {
            "--synthetic-owned-capture-v2-changed-test"
        } else {
            "--synthetic-owned-capture-v2-test"
        };
        let mut child = spawn_owned(&canonical, &[OsStr::new(mode)], &[]).unwrap();
        child.resume().unwrap();
        let pid = child.child.pid as u32;
        let c = Consent {
            binding: expected.clone(),
            ..consent()
        };
        DormantSession::admit(child, c, move |p, b| p == pid && *b == expected).unwrap()
    }
    #[test]
    fn synthetic_child() {
        let Ok(mode) = std::env::var(MARKER) else {
            return;
        };
        // Inherited fd3 is the only private protocol stream.
        let mut stream = unsafe { UnixStream::from_raw_fd(3) };
        if let Some(fd) = mode
            .strip_prefix("closed-fd-")
            .and_then(|s| s.parse::<libc::c_int>().ok())
        {
            assert_eq!(unsafe { libc::fcntl(fd, libc::F_GETFD) }, -1);
            assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::EBADF));
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        let helper_nonce = "ab".repeat(32);
        if mode == "duplicate" {
            stream.write_all(format!("{{\"type\":\"hello\",\"version\":2,\"version\":2,\"helperNonce\":\"{helper_nonce}\"}}\n").as_bytes()).unwrap();
            return;
        }
        if mode == "unknown" {
            write_frame(
                &mut stream,
                deadline,
                &json!({"type":"hello","version":2,"helperNonce":helper_nonce,"extra":true}),
            )
            .unwrap();
            return;
        }
        if mode == "stall" {
            std::thread::sleep(Duration::from_secs(3));
            return;
        }
        write_frame(
            &mut stream,
            deadline,
            &json!({"type":"hello","version":2,"helperNonce":helper_nonce}),
        )
        .unwrap();
        let Ok(admit): io::Result<Value> = read_frame(&mut stream, deadline, || true) else {
            return;
        };
        assert_eq!(admit["type"], "admit");
        assert_eq!(admit["version"], 2);
        assert_eq!(admit["explicitConsent"], true);
        assert_eq!(admit["helperNonce"], helper_nonce);
        let host = admit["hostNonce"].as_str().unwrap();
        let b = std::env::var("SOLUM_SYNTHETIC_CAPTURE_BINDING")
            .ok()
            .map(|s| serde_json::from_str::<Binding>(&s).unwrap())
            .unwrap_or_else(binding);
        assert!(valid_hex(host) && host != helper_nonce);
        assert_eq!(admit["workspace"], b.workspace);
        assert_eq!(admit["generation"], b.generation);
        assert_eq!(admit["policy"], b.policy);
        let session = digest(&[
            "solum-capture-session-v2",
            &helper_nonce,
            host,
            &b.workspace,
            &b.generation,
            &b.policy,
        ]);
        let mut response = json!({"type":"admitted","version":2,"session":session,"workspace":b.workspace,"generation":b.generation,"policy":b.policy});
        if mode == "wrong-receipt" {
            response["session"] = json!("00".repeat(32));
        }
        if mode == "wrong-generation" {
            response["generation"] = json!("00".repeat(32));
        }
        write_frame(&mut stream, deadline, &response).unwrap();
        let Ok(status): io::Result<Value> = read_frame(&mut stream, deadline, || true) else {
            return;
        };
        assert_eq!(status["type"], "status");
        assert_eq!(status["id"], 1);
        assert_eq!(status["session"], session);
        assert_eq!(status["workspace"], b.workspace);
        assert_eq!(status["generation"], b.generation);
        assert_eq!(status["policy"], b.policy);
        write_frame(
            &mut stream,
            deadline,
            &json!({"type":"status","version":2,"id":1,"available":mode=="false-available"}),
        )
        .unwrap();
        // Retain child until host completes its final identity check, then EOF.
        let _ = read_frame::<Value>(&mut stream, deadline, || true);
    }
    #[test]
    fn suspended_child_cannot_speak_and_unrelated_inherited_fd_is_closed() {
        let (fixture_fd, _peer) = UnixStream::pair().unwrap();
        // Test-owned non-CLOEXEC fd; the spawn policy must close it anyway.
        let fd = unsafe { libc::fcntl(fixture_fd.as_raw_fd(), libc::F_DUPFD, 100) };
        assert!(fd >= 100);
        let _unrelated = unsafe { OwnedFd::from_raw_fd(fd) };
        let mut child = fixture_suspended(&format!("closed-fd-{fd}"));
        child
            .stream
            .set_read_timeout(Some(Duration::from_millis(50)))
            .unwrap();
        let mut one = [0u8; 1];
        assert!(matches!(
            child.stream.read(&mut one).unwrap_err().kind(),
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
        ));
        child.resume().unwrap();
        assert!(child.resume().is_err());
        let session = DormantSession::admit(child, consent(), |_, _| true).unwrap();
        assert!(session.unavailable().is_ok());
    }
    #[test]
    fn native_review_policy_uses_exact_offer_and_explicit_confirmation_only() {
        let canonical = "[7,true,5,[\"app\"],[\"notice\"],[\"keyword\"],true,true]";
        let bound = Binding::from_canonical(b"workspace", b"generation", canonical.as_bytes());
        let mut checked = 0;
        assert!(confirm_review(
            &bound,
            canonical,
            "ko",
            || {
                checked += 1;
                true
            },
            |copy| {
                assert!(copy.message.contains("5초") && copy.message.contains("1개"));
                assert_eq!(copy.cancel, "취소");
                true
            }
        ));
        assert_eq!(checked, 2);
        let policy = review_policy(&bound, canonical).unwrap();
        let mut titles = std::collections::HashSet::new();
        for language in [
            "en", "ko", "ja", "zh-Hans", "zh-Hant", "es", "pt-BR", "fr", "de", "sv",
        ] {
            let copy = review_copy(&policy, language);
            assert!(copy.message.contains('5') && copy.message.contains("OCR"));
            assert_eq!(copy.message.matches("\n\n").count(), 2);
            assert_ne!(copy.cancel, copy.confirm);
            assert!(titles.insert(copy.title), "{language}");
        }
        assert_eq!(review_copy(&policy, "it").cancel, "Cancel");
        assert!(!confirm_review(&bound, canonical, "en", || true, |_| false));
        let mut checks = 0;
        assert!(!confirm_review(
            &bound,
            canonical,
            "en",
            || {
                checks += 1;
                checks == 1
            },
            |_| true
        ));
        assert!(!confirm_review(
            &bound,
            "[7,true,6,[],[],[],true,true]",
            "en",
            || true,
            |_| panic!("different policy must not prompt")
        ));
        let insecure = "[7,true,5,[],[],[],false,true]";
        assert!(!confirm_review(
            &Binding::from_canonical(b"w", b"g", insecure.as_bytes()),
            insecure,
            "en",
            || true,
            |_| panic!("secure clear must be mandatory")
        ));
    }
    #[test]
    fn verified_helper_receipt_is_exact_and_only_borrowed_while_current() {
        let c = consent();
        let revoked = c.revoked.clone();
        let mut session = DormantSession::admit(fixture("ok"), c, |_, _| true).unwrap();
        let receipt = session.receipt_if_current().unwrap();
        assert_eq!(*receipt.binding(), binding());
        let (helper, host) = receipt.nonces();
        assert_ne!(helper, host);
        assert_eq!(
            receipt.session(),
            digest(&[
                "solum-capture-session-v2",
                helper,
                host,
                &receipt.binding().workspace,
                &receipt.binding().generation,
                &receipt.binding().policy
            ])
        );
        revoked.store(true, Ordering::Release);
        assert!(session.receipt_if_current().is_err());
    }
    #[test]
    fn actual_owned_fd3_child_admits_and_only_reports_dormant() {
        let child = fixture("ok");
        let pid = child.child.pid as u32;
        let session =
            DormantSession::admit(child, consent(), move |p, b| p == pid && *b == binding())
                .unwrap();
        assert!(session.unavailable().is_ok());
    }
    #[test]
    fn rejects_wrong_reply_unknown_duplicate_and_false_availability() {
        for mode in ["duplicate", "unknown", "wrong-receipt", "wrong-generation"] {
            assert!(
                DormantSession::admit(fixture(mode), consent(), |_, _| true).is_err(),
                "{mode}"
            );
        }
        let session =
            DormantSession::admit(fixture("false-available"), consent(), |_, _| true).unwrap();
        assert!(session.unavailable().is_err());
    }
    #[test]
    fn exact_live_authority_rechecked_and_revoked_while_waiting() {
        let c = consent();
        let revoked = c.revoked.clone();
        let session = DormantSession::admit(fixture("ok"), c, |_, _| true).unwrap();
        revoked.store(true, Ordering::Release);
        assert!(session.unavailable().is_err());
        let c = consent();
        let r = c.revoked.clone();
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            r.store(true, Ordering::Release);
        });
        let start = Instant::now();
        assert!(DormantSession::admit(fixture("stall"), c, |_, _| true).is_err());
        thread.join().unwrap();
        assert!(start.elapsed() < Duration::from_secs(2));
        let c = Consent {
            issued: Instant::now() - FRESHNESS,
            ..consent()
        };
        assert!(DormantSession::admit(fixture("stall"), c, |_, _| panic!(
            "expired note never verifies"
        ))
        .is_err());
        let mut count = 0;
        assert!(DormantSession::admit(fixture("ok"), consent(), |_, _| {
            count += 1;
            count == 1
        })
        .is_err());
    }
    #[test]
    fn known_cross_language_receipt_and_fresh_challenge() {
        let result = digest(&[
            "solum-capture-session-v2",
            &"ab".repeat(32),
            &"cd".repeat(32),
            &"01".repeat(32),
            &"02".repeat(32),
            &"03".repeat(32),
        ]);
        assert_eq!(
            result,
            "516b714c47652ff7d103f3eafc79aa89a4cb8870f7b4417864a10084caff2f30"
        );
        let a = nonce();
        let b = nonce();
        assert!(valid_hex(&a) && valid_hex(&b));
        assert_ne!(a, b);
        let token = "ab".repeat(32);
        for frame in [
            format!("{{\"type\":\"hello\",\"version\":2,\"version\":2,\"helperNonce\":\"{token}\"}}"),
            format!("{{\"type\":\"hello\",\"version\":2,\"helperNonce\":\"{token}\",\"extra\":true}}"),
            format!("{{\"type\":\"hello\",\"type\":\"hello\",\"version\":2,\"helperNonce\":\"{token}\"}}"),
        ] { assert!(serde_json::from_str::<Hello>(&frame).is_err()); }
    }
    #[test]
    fn typed_payload_rejects_malformed_duplicate_context_and_wrong_sample_binding() {
        let context = serde_json::json!({"activeApp":{"bundleId":"example.fixture","name":"Fixture"},"displayId":1,"hasCompleteSourceInventory":true,
            "secureFieldActive":false,"visibleApps":[],"visibleNotificationApps":[],"visibleWindowTitles":[],"windowIdentity":"fixture:1","windowTitle":"Invented"});
        let mut bytes = Vec::new();
        canonical_json(&context, &mut bytes).unwrap();
        let typed: Context = serde_json::from_slice(&bytes).unwrap();
        let digest = typed.digest().unwrap();
        let encoded = STANDARD.encode(&bytes);
        assert_eq!(context_payload(&encoded, &digest).unwrap(), typed);
        assert!(context_payload(&format!("{encoded}="), &digest).is_err());
        assert!(context_payload(&encoded, &"00".repeat(32)).is_err());
        let duplicate = String::from_utf8(bytes.clone())
            .unwrap()
            .replace("\"displayId\":1", "\"displayId\":1,\"displayId\":1");
        assert!(context_payload(&STANDARD.encode(duplicate.as_bytes()), &digest).is_err());
        let mut secure = context.clone();
        secure["secureFieldActive"] = serde_json::json!(true);
        let mut b = Vec::new();
        canonical_json(&secure, &mut b).unwrap();
        assert!(context_payload(&STANDARD.encode(b), &digest).is_err());
        let sample = serde_json::json!({"context":context,"text":"invented","capturedAt":"2026-01-01T00:00:00.000Z"});
        let mut b = Vec::new();
        canonical_json(&sample, &mut b).unwrap();
        assert!(sample_payload(&STANDARD.encode(&b), &typed, &digest).is_ok());
        let mut wrong = sample.clone();
        wrong["context"]["windowIdentity"] = serde_json::json!("other");
        let mut b = Vec::new();
        canonical_json(&wrong, &mut b).unwrap();
        assert!(sample_payload(&STANDARD.encode(&b), &typed, &digest).is_err());
        let mut wrong = sample;
        wrong["capturedAt"] = serde_json::json!("malformed");
        let mut b = Vec::new();
        canonical_json(&wrong, &mut b).unwrap();
        assert!(sample_payload(&STANDARD.encode(&b), &typed, &digest).is_err());
    }
    #[test]
    fn typed_frame_absolute_deadline_and_revocation_reject_late_payload() {
        let (mut reader, mut writer) = UnixStream::pair().unwrap();
        let late = Instant::now() - Duration::from_millis(1);
        writer.write_all(b"{}\n").unwrap();
        assert!(
            read_frame_limited::<serde_json::Value>(&mut reader, late, MAX_TYPED_WIRE, || true)
                .is_err()
        );
        let (mut reader, _writer) = UnixStream::pair().unwrap();
        let started = Instant::now();
        assert!(read_frame_limited::<serde_json::Value>(
            &mut reader,
            started + Duration::from_secs(2),
            MAX_TYPED_WIRE,
            || started.elapsed() < Duration::from_millis(60)
        )
        .is_err());
        assert!(started.elapsed() < Duration::from_secs(1));
    }
    #[test]
    fn strict_wire_rejects_escapes_cr_overlong_before_decode() {
        for bytes in [
            b"{\"type\":\"hello\\u0022\"}\n".to_vec(),
            b"{}\r\n".to_vec(),
            vec![b'a'; MAX_LINE + 1],
        ] {
            let (mut reader, mut writer) = UnixStream::pair().unwrap();
            let worker = std::thread::spawn(move || {
                let _ = writer.write_all(&bytes);
            });
            assert!(read_frame::<Value>(
                &mut reader,
                Instant::now() + Duration::from_secs(2),
                || true
            )
            .is_err());
            drop(reader);
            worker.join().unwrap();
        }
    }
}
