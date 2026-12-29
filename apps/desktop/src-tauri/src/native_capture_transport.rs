//! Dormant direct-host private transport for capture v2. The signed helper
//! still has no production source/writer bridge. No IPC command, TCC, actual
//! native helper launch or production consent issuer is wired. Every failure
//! invalidates the session and drops only its owned child.
#![allow(dead_code)]
use super::native_capture_identity::VerifiedCapturePackage;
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
/// One-use direct native user note. Cannot be constructed by renderer or wire,
/// and intentionally has no production constructor until native consent and
/// current private writer bridge are connected. No saved preference restores it.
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
        "ko"=>NativeReviewCopy{title:"이 Mac에서 화면 텍스트 캡처를 시작할까요?".into(),message:format!("화면 픽셀은 이 Mac의 메모리에서 OCR로 분석되고 텍스트만 저장됩니다. 이미지, 동영상, 오디오를 저장하거나 전송하지 않습니다. macOS 화면 기록 및 손쉬운 사용 권한이 별도로 필요할 수 있습니다.\n\n간격: {i}초. 제외 앱 {a}개, 알림 앱 {n}개, 제외 알림 키워드 {k}개. 보안 입력은 캡처하지 않습니다. 비밀정보 제거: {}.\n\n시작 후 언제든 중단할 수 있습니다.",if policy.scrub{"켜짐"}else{"꺼짐"}),cancel:"취소",confirm:"시작에 동의"},
        "ja"=>NativeReviewCopy{title:"この Mac で画面テキストの収集を開始しますか？".into(),message:format!("画面ピクセルをこの Mac のメモリで OCR 分析し、テキストのみを保存します。画像・動画・音声は保存または送信しません。macOS の画面収録・アクセシビリティ許可が別途必要な場合があります。\n\n間隔: {i} 秒。除外アプリ {a}、通知アプリ {n}、除外通知キーワード {k}。セキュア入力は収集しません。機密情報の除去: {}。\n\nいつでも停止できます。",if policy.scrub{"オン"}else{"オフ"}),cancel:"キャンセル",confirm:"開始に同意"},
        _=>NativeReviewCopy{title:"Start screen-text capture on this Mac?".into(),message:format!("Screen pixels are analysed locally in memory for OCR; only text is stored on this Mac. No images, video or audio are stored or sent. macOS Screen Recording and Accessibility permissions may be required separately.\n\nInterval: {i} seconds. Excluded apps: {a}; notification apps: {n}; notification keywords: {k}. Secure input is never captured. Secret scrubbing: {}.\n\nYou can stop at any time.",if policy.scrub{"on"}else{"off"}),cancel:"Cancel",confirm:"Agree to start"},
    }
}
extern "C" {
    fn solum_capture_confirm_text_only(
        title: *const c_char,
        message: *const c_char,
        cancel: *const c_char,
        confirm: *const c_char,
    ) -> bool;
}
fn native_review(copy: &NativeReviewCopy) -> bool {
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
/// no production issuer or caller exists until signed/source/authority verified.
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
    let mut bytes = serde_json::to_vec(frame).map_err(|_| invalid())?;
    if bytes.len() > MAX_LINE || bytes.iter().any(|b| !(32..=126).contains(b) || *b == b'\\') {
        return Err(invalid());
    }
    bytes.push(b'\n');
    let mut offset = 0;
    while offset < bytes.len() {
        stream.set_write_timeout(Some(remaining(deadline)?))?;
        let n = stream.write(&bytes[offset..])?;
        if n == 0 {
            return Err(invalid());
        }
        offset += n;
    }
    Ok(())
}
fn read_frame<T: for<'de> Deserialize<'de>>(
    stream: &mut UnixStream,
    deadline: Instant,
    mut current: impl FnMut() -> bool,
) -> io::Result<T> {
    let mut bytes = Vec::new();
    // A byte at a time cannot read past a frame into another identity phase.
    // The only current replies are bounded small fingerprint/control frames.
    loop {
        if !current() {
            return Err(invalid());
        }
        stream.set_read_timeout(Some(remaining(deadline)?.min(Duration::from_millis(50))))?;
        let mut b = [0u8; 1];
        match stream.read(&mut b) {
            Ok(1) => (),
            Ok(_) => return Err(invalid()),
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
        if b[0] == b'\n' {
            break;
        }
        if !(32..=126).contains(&b[0]) || b[0] == b'\\' || bytes.len() == MAX_LINE {
            return Err(invalid());
        }
        bytes.push(b[0]);
    }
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
    #[cfg(test)]
    pub(crate) fn synthetic_revocation(&self) -> Arc<AtomicBool> {
        self.consent.revoked.clone()
    }
    /// Consumes the dormant session; no retry, no successful availability,
    /// no operation may be sent after an invalid identity or reply.
    pub(super) fn unavailable(mut self) -> io::Result<()> {
        Self::check(&mut self.socket, &self.consent, &mut self.verified)?;
        let id = self
            .id
            .checked_add(1)
            .filter(|id| *id <= REQUEST_ID_LIMIT)
            .ok_or_else(invalid)?;
        let b = &self.consent.binding;
        let deadline = self.consent.issued + FRESHNESS;
        write_frame(
            &mut self.socket.stream,
            deadline,
            &StatusRequest {
                kind: "status",
                version: 2,
                session: self.receipt.session(),
                workspace: &b.workspace,
                generation: &b.generation,
                policy: &b.policy,
                id,
            },
        )?;
        let response: StatusResponse =
            read_frame(&mut self.socket.stream, deadline, || self.consent.current())?;
        if response.kind != "status"
            || response.version != 2
            || response.id != id
            || response.available
        {
            return Err(invalid());
        }
        Self::check(&mut self.socket, &self.consent, &mut self.verified)?;
        Ok(())
    }
}
/// Intentionally unreachable in production until trusted native consent issuer
/// and authenticated writer bridge exist. No renderer route may construct a
/// Consent or supply arbitrary path/identity/daemon generation. The bridge's
/// callback must independently bind the same current native-owned daemon.
fn launch_dormant<'a>(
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
