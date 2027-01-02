//! Single native-only owner for the bundled daemon, its derived secret and requests.
use crate::managed_transport::{self as transport, ApiRequest, Connection};
use futures_util::future::{AbortHandle, AbortRegistration, Abortable};
use serde::{Deserialize, Serialize};
use solum_managed_launch::{
    earlier_service, start_owned_authenticated_cancellable, waiting_restore, EarlierService,
    ManagedHttpToken, OwnedChild, ReceiptError, ShutdownError, ShutdownOutcome, StartProgress,
    StartStep, StartupError, WaitingRestore,
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    collections::{HashMap, VecDeque},
    fs,
    net::TcpListener,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};

const EXIT_GRACE: Duration = Duration::from_secs(3);
/// solumd itself gives up on a slow end after three seconds, or five while it starts.
const EARLIER_GRACE: Duration = Duration::from_secs(6);
// A cold launch on a busy machine can need more time. Keep receipt and proof strict.
// This is how long solumd may say nothing new, not how long the start may take.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(25);
const MAX_REQUESTS: usize = 16;
const MAX_CANCELLED: usize = 64;
const MAX_MEDIA: usize = 4;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum Reason {
    NotBundled,
    StartupFailed,
    WorkspaceUnavailable,
    PortUnavailable,
    LaunchTimeout,
    LaunchRejected,
    /// Another service still holds the workspace.
    AlreadyRunning,
    ChildExited,
    ChildStateUnknown,
    HealthUnavailable,
    HealthProofRejected,
    HealthResponseInvalid,
    HealthProofTimeout,
    HealthConnectUnavailable,
    HealthHandshakeUnavailable,
    HealthProofSetupUnavailable,
    HealthProvenStreamUnavailable,
    HealthProvenRequestFailed,
    HealthProvenStreamTimeout,
    HealthAdmissionRejected,
    HealthTimedOut,
    Exited,
    Unsupported,
}
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Starting,
    Ready,
    Unavailable,
}
#[derive(Serialize)]
pub struct StatusReply {
    state: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<Reason>,
    /// What the start is doing, or where it stopped.
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<ProgressReply>,
    #[serde(skip_serializing_if = "Option::is_none")]
    earlier: Option<EarlierReply>,
    #[serde(skip_serializing_if = "Option::is_none")]
    restore: Option<RestoreReply>,
}
impl StatusReply {
    fn unsupported() -> Self {
        Self {
            state: Status::Unavailable,
            reason: Some(Reason::Unsupported),
            progress: None,
            earlier: None,
            restore: None,
        }
    }
}
#[derive(Serialize)]
struct ProgressReply {
    step: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    done: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    percent: Option<u64>,
    /// How long this step has been going on.
    seconds: u64,
}
/// No number of a process: the window says only which start time it has shown.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EarlierReply {
    since: String,
    can_end: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoreReply {
    id: String,
    created_at: String,
}
/// What the user has asked for in the window of a start that did not succeed.
#[derive(Default)]
struct Orders {
    end: Option<EarlierService>,
    cancel_restore: Option<String>,
}
struct Slot {
    closed: bool,
    working: bool,
    status: Status,
    reason: Option<Reason>,
    child: Option<OwnedChild>,
    connection: Option<Connection>,
    /// With the moment when its step began.
    progress: Option<(StartProgress, Instant)>,
    earlier: Option<EarlierService>,
    restore: Option<WaitingRestore>,
    /// A restore to call off, asked for while the start was at it.
    call_off: Option<String>,
}
impl Default for Slot {
    fn default() -> Self {
        Self {
            closed: false,
            working: false,
            status: Status::Unavailable,
            reason: Some(Reason::NotBundled),
            child: None,
            connection: None,
            progress: None,
            earlier: None,
            restore: None,
            call_off: None,
        }
    }
}
#[derive(Clone, Hash, PartialEq, Eq)]
struct RequestKey {
    window: String,
    id: String,
}
#[derive(Default)]
struct Active {
    closed: bool,
    live: HashMap<RequestKey, AbortHandle>,
    early: VecDeque<(RequestKey, Instant)>,
}
#[derive(Default)]
struct Requests {
    active: Mutex<Active>,
    media: AtomicUsize,
}
struct Lease {
    owner: Arc<Requests>,
    key: RequestKey,
}
impl Drop for Lease {
    fn drop(&mut self) {
        self.owner
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .live
            .remove(&self.key);
    }
}
struct MediaLease(Arc<Requests>);
impl Drop for MediaLease {
    fn drop(&mut self) {
        self.0.media.fetch_sub(1, Ordering::AcqRel);
    }
}
impl Requests {
    fn begin(
        self: &Arc<Self>,
        key: RequestKey,
    ) -> Result<(Lease, AbortRegistration), &'static str> {
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        active
            .early
            .retain(|(_, at)| at.elapsed() < Duration::from_secs(60));
        if active.closed || active.early.iter().any(|(old, _)| old == &key) {
            return Err("The native request was stopped.");
        }
        if active.live.len() >= MAX_REQUESTS || active.live.contains_key(&key) {
            return Err("Too many native requests.");
        }
        let (handle, reg) = AbortHandle::new_pair();
        active.live.insert(key.clone(), handle);
        Ok((
            Lease {
                owner: self.clone(),
                key,
            },
            reg,
        ))
    }
    fn cancel(&self, key: RequestKey) {
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(handle) = active.live.get(&key) {
            handle.abort();
            return;
        }
        if active.closed {
            return;
        }
        active
            .early
            .retain(|(old, at)| old != &key && at.elapsed() < Duration::from_secs(60));
        if active.early.len() >= MAX_CANCELLED {
            active.early.pop_front();
        }
        active.early.push_back((key, Instant::now()));
    }
    fn close(&self) {
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        active.closed = true;
        for handle in active.live.values() {
            handle.abort();
        }
        active.early.clear();
    }
    fn media(self: &Arc<Self>) -> Result<MediaLease, &'static str> {
        if self.active.lock().unwrap_or_else(|e| e.into_inner()).closed {
            return Err("The native connection is closed.");
        }
        self.media
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < MAX_MEDIA).then_some(n + 1)
            })
            .map_err(|_| "Too many media requests.")?;
        Ok(MediaLease(self.clone()))
    }
}

/// Private owned-generation identity: Arc pointer cannot be replayed as a
/// PID, port, public readiness digest, renderer token or saved setting.
/// On Windows nothing asks for it yet: no capture, and no links or saved files (#759).
#[cfg_attr(windows, allow(dead_code))]
struct CaptureGeneration {
    token: Arc<ManagedHttpToken>,
    pid: u32,
}
#[cfg_attr(windows, allow(dead_code))]
impl CaptureGeneration {
    fn same(&self, other: &Self) -> bool {
        self.pid == other.pid && Arc::ptr_eq(&self.token, &other.token)
    }
    fn matches_slot(&self, slot: &Slot) -> bool {
        !slot.closed
            && slot.status == Status::Ready
            && slot.child.as_ref().is_some_and(|c| c.id() == self.pid)
            && slot
                .connection
                .as_ref()
                .is_some_and(|c| Arc::ptr_eq(&self.token, &c.token))
    }
}
#[derive(Default)]
pub(crate) struct ManagedDaemonHost {
    slot: Mutex<Slot>,
    finished: Condvar,
    cancelled: AtomicBool,
    /// Ends the start in progress: at the final exit, or to begin it again with an order.
    interrupted: AtomicBool,
    requests: Arc<Requests>,
}

impl ManagedDaemonHost {
    fn beginning(&self) -> bool {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if slot.closed
            || slot.working
            || slot.child.is_some()
            || slot.connection.is_some()
            || slot.status != Status::Unavailable
            || self.cancelled.load(Ordering::Acquire)
        {
            return false;
        }
        self.interrupted.store(false, Ordering::SeqCst);
        // The final exit sets this one first and the other after it, so it is seen here or there.
        if self.cancelled.load(Ordering::SeqCst) {
            return false;
        }
        slot.working = true;
        slot.status = Status::Starting;
        slot.reason = None;
        slot.progress = None;
        slot.earlier = None;
        slot.restore = None;
        slot.call_off = None;
        true
    }
    /// The news of the start in progress. A restore can be called off while it is only checked.
    fn advance(&self, news: StartProgress, restore: impl FnOnce() -> Option<WaitingRestore>) {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        let began = slot
            .progress
            .filter(|(before, _)| before.step == news.step)
            .map_or_else(Instant::now, |(_, began)| began);
        slot.progress = Some((news, began));
        if news.step != StartStep::Restore {
            slot.restore = None;
        } else if slot.restore.is_none() {
            slot.restore = restore();
        }
    }
    /// The restore to call off when the start that was at it has ended, for another start.
    fn begin_again(&self) -> Option<String> {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        let id = slot.call_off.take()?;
        slot.progress = None;
        slot.restore = None;
        self.interrupted.store(false, Ordering::SeqCst);
        // As in `beginning`.
        (!self.cancelled.load(Ordering::SeqCst)).then_some(id)
    }
    /// What the window can offer after a start that did not succeed.
    fn left_over(&self, earlier: Option<EarlierService>, restore: Option<WaitingRestore>) {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        slot.earlier = earlier;
        slot.restore = restore;
    }
    fn shown_earlier(&self, since: &str) -> Option<EarlierService> {
        let slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        slot.earlier
            .clone()
            .filter(|earlier| slot.status == Status::Unavailable && earlier.since() == since)
    }
    /// Whether a start is to be made for it. One that is at it already is ended,
    /// and then begins again by itself.
    fn call_off(&self, id: &str) -> bool {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if slot.restore.as_ref().map(|restore| restore.id.as_str()) != Some(id) {
            return false;
        }
        if slot.status == Status::Starting {
            slot.call_off = Some(id.to_owned());
            self.interrupted.store(true, Ordering::SeqCst);
        }
        slot.status == Status::Unavailable
    }
    fn last_step(&self) -> Option<StartStep> {
        let slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        slot.progress.map(|(progress, _)| progress.step)
    }
    fn admit(&self, child: OwnedChild, connection: Connection) -> bool {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if slot.closed || slot.child.is_some() {
            return false;
        }
        slot.child = Some(child);
        slot.connection = Some(connection);
        slot.status = Status::Ready;
        slot.reason = None;
        slot.progress = None;
        slot.restore = None;
        true
    }
    fn finished(&self, reason: Option<Reason>) {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        slot.working = false;
        if let Some(reason) = reason {
            slot.status = Status::Unavailable;
            slot.reason = Some(reason);
        }
        self.finished.notify_all();
    }
    fn connection(&self) -> Result<Connection, &'static str> {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if slot.closed || slot.status != Status::Ready {
            return Err("The verified local daemon is unavailable.");
        }
        match slot.child.as_mut().map(|child| child.try_wait()) {
            Some(Ok(None)) => {}
            Some(Err(_)) => {
                // A failed wait is not proof the old owned process is gone.
                // Keep ownership; only final shutdown may resolve it.
                slot.status = Status::Unavailable;
                slot.reason = Some(Reason::ChildStateUnknown);
                slot.connection = None;
                return Err("The verified local daemon state is unknown.");
            }
            _ => {
                slot.status = Status::Unavailable;
                slot.reason = Some(Reason::Exited);
                slot.connection = None;
                // Reap the previous owned child before releasing admission.
                // Here try_wait already established exit, or there is no child.
                let child = slot.child.take();
                drop(child);
                drop(slot);
                return Err("The verified local daemon exited.");
            }
        }
        slot.connection
            .clone()
            .ok_or("The verified local daemon is unavailable.")
    }
    #[cfg_attr(windows, allow(dead_code))]
    fn capture_generation(&self) -> Option<CaptureGeneration> {
        let before = self.connection().ok()?;
        let slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        let generation = CaptureGeneration {
            pid: slot.child.as_ref()?.id(),
            token: before.token,
        };
        generation.matches_slot(&slot).then_some(generation)
    }
    #[cfg_attr(windows, allow(dead_code))]
    fn capture_generation_current(&self, expected: &CaptureGeneration) -> bool {
        self.capture_generation()
            .is_some_and(|current| expected.same(&current))
    }
    /// Fixed native tray routes, using the same verified owned connection as IPC.
    pub(crate) fn tray_request(&self, endpoint: transport::TrayRequest) -> Option<String> {
        let connection = self.connection().ok()?;
        let reply =
            tauri::async_runtime::block_on(transport::tray_request(connection, endpoint)).ok()?;
        if reply.status != 200 {
            return None;
        }
        String::from_utf8(reply.body).ok()
    }
    fn status(&self) -> StatusReply {
        let _ = self.connection();
        let slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        StatusReply {
            state: slot.status,
            reason: slot.reason,
            progress: slot.progress.map(|(progress, began)| ProgressReply {
                step: progress.step.as_str(),
                done: progress.done,
                total: progress.total,
                percent: progress.percent,
                seconds: began.elapsed().as_secs(),
            }),
            earlier: slot.earlier.as_ref().map(|earlier| EarlierReply {
                since: earlier.since().to_owned(),
                can_end: earlier.can_end(),
            }),
            restore: slot.restore.as_ref().map(|restore| RestoreReply {
                id: restore.id.clone(),
                created_at: restore.created_at.clone(),
            }),
        }
    }
    /// Final exit closes admission, cancels in-flight native HTTP and ends only
    /// this child. A cancellable startup worker must finish dropping its child.
    pub(crate) fn close(&self) -> Option<Result<ShutdownOutcome, ShutdownError>> {
        self.cancelled.store(true, Ordering::SeqCst);
        self.interrupted.store(true, Ordering::SeqCst);
        self.requests.close();
        let child = {
            let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
            slot.closed = true;
            slot.status = Status::Unavailable;
            slot.reason = Some(Reason::Exited);
            slot.connection = None;
            let (mut slot, _) = self
                .finished
                .wait_timeout_while(
                    slot,
                    STARTUP_TIMEOUT + transport::STARTUP_HEALTH_TIMEOUT + EXIT_GRACE,
                    |slot| slot.working,
                )
                .unwrap_or_else(|e| e.into_inner());
            slot.child.take()
        };
        child.map(|mut child| child.shutdown_gracefully(EXIT_GRACE))
    }
}

/// Only the fixed staged resources relative to the app's canonical resource
/// directory. No alternate runtime/entry or workspace environmental override.
fn resource_file(root: &Path, parts: &[&str]) -> Option<PathBuf> {
    let root = root.canonicalize().ok()?;
    let mut path = root.clone();
    for (i, part) in parts.iter().enumerate() {
        path.push(part);
        let meta = fs::symlink_metadata(&path).ok()?;
        if meta.file_type().is_symlink() {
            return None;
        }
        if i + 1 == parts.len() {
            if !meta.is_file() {
                return None;
            }
        } else if !meta.is_dir() {
            return None;
        }
    }
    if path.canonicalize().ok()? != path || !path.starts_with(root) {
        return None;
    }
    Some(plain(path))
}
/// A real path has a form on Windows in which Node and the programs that it starts cannot work.
#[cfg(windows)]
fn plain(path: PathBuf) -> PathBuf {
    let short = path.to_str().and_then(crate::windows_session::plain);
    short.map_or(path, PathBuf::from)
}
#[cfg(unix)]
fn plain(path: PathBuf) -> PathBuf {
    path
}
fn bundled_paths(root: &Path) -> Option<(PathBuf, PathBuf)> {
    let program = if cfg!(windows) { "node.exe" } else { "node" };
    let node = resource_file(root, &["runtime", "bin", program])?;
    // Windows has no such mark.
    #[cfg(unix)]
    if fs::metadata(&node).ok()?.permissions().mode() & 0o111 == 0 {
        return None;
    }
    let entry = resource_file(root, &["daemon", "daemon", "dist", "server.js"])?;
    Some((node, entry))
}
/// Optional file-only speech helper from the exact bundled resource tree.
/// The daemon must still revalidate the owned executable/file before each launch.
/// Never inherit a path, probe PATH, or supply this capability for an old/incomplete bundle.
#[cfg(unix)]
pub(super) fn bundled_speech_path(root: &Path) -> Option<PathBuf> {
    bundled_helper(root, &["speech", "bin", "solum-local-speech-file"])
}
/// The part that looks at the screen, the same way. solumd starts it, and it looks itself who has started it.
/// The one that hears a call lies beside it, and solumd finds it there.
#[cfg(target_os = "macos")]
fn bundled_capture_path(root: &Path) -> Option<PathBuf> {
    bundled_helper(root, &["capture", "bin", "solum-native-screen"])
}
#[cfg(unix)]
fn bundled_helper(root: &Path, parts: &[&str]) -> Option<PathBuf> {
    use std::{io::Read, os::unix::fs::{MetadataExt, OpenOptionsExt}};
    let path = resource_file(root, parts)?;
    let file = fs::OpenOptions::new().read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.permissions().mode() & 0o111 == 0
        || meta.permissions().mode() & 0o022 != 0
        || !(32..=64 * 1024 * 1024).contains(&meta.len())
    {
        return None;
    }
    let mut header = [0u8; 32];
    (&file).read_exact(&mut header).ok()?;
    let cpu = if cfg!(target_arch = "aarch64") { 0x0100000c_u32 }
        else if cfg!(target_arch = "x86_64") { 0x01000007_u32 }
        else { return None; };
    if u32::from_le_bytes(header[0..4].try_into().ok()?) != 0xfeedfacf
        || u32::from_le_bytes(header[4..8].try_into().ok()?) != cpu
        || u32::from_le_bytes(header[12..16].try_into().ok()?) != 2
    {
        return None;
    }
    let current = fs::symlink_metadata(&path).ok()?;
    if !current.is_file() || current.dev() != meta.dev() || current.ino() != meta.ino()
        || current.len() != meta.len() || current.mtime() != meta.mtime()
        || current.mtime_nsec() != meta.mtime_nsec() || current.ctime() != meta.ctime()
        || current.ctime_nsec() != meta.ctime_nsec()
        || current.permissions().mode() != meta.permissions().mode()
        || path.canonicalize().ok()? != path
    {
        return None;
    }
    Some(path)
}

#[cfg(target_os = "macos")]
fn configure_bundled_capture(command: &mut Command, root: &Path) {
    command.env_remove("SOLUM_CAPTURE_HELPER");
    if let Some(helper) = bundled_capture_path(root) {
        command.env("SOLUM_CAPTURE_HELPER", helper);
    }
}
/// There is none for Windows.
#[cfg(windows)]
fn bundled_speech_path(_root: &Path) -> Option<PathBuf> {
    None
}

fn configure_bundled_speech(command: &mut Command, root: &Path) {
    command.env_remove("SOLUM_SPEECH_HELPER");
    if let Some(helper) = bundled_speech_path(root) {
        command.env("SOLUM_SPEECH_HELPER", helper);
    }
}

pub(crate) fn workspace(home: &Path) -> Option<PathBuf> {
    let home = home.canonicalize().ok()?;
    if !home.is_absolute() || !home.is_dir() {
        return None;
    }
    let path = plain(home).join(".solum");
    match fs::symlink_metadata(&path) {
        Ok(meta) if !meta.file_type().is_symlink() && meta.is_dir() => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        _ => return None,
    }
    Some(path)
}
// Finder launches do not inherit an interactive shell PATH. Use known install
// locations without executing login startup scripts or accepting inherited PATH.
#[cfg(unix)]
fn managed_cli_path(home: &Path) -> Option<std::ffi::OsString> {
    let mut path = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/usr/sbin"),
        PathBuf::from("/sbin"),
    ];
    #[cfg(target_os = "linux")]
    path.push(PathBuf::from("/snap/bin"));
    path.push(home.join(".local/bin"));
    path.push(home.join(".grok/bin"));
    path.push(home.join(".cargo/bin"));
    std::env::join_paths(path).ok()
}

#[cfg(unix)]
fn valid_username(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
}

/// Resolve the process's effective OS account, not inherited USER/LOGNAME.
/// Only the non-secret account name is copied; do not inspect any auth files.
#[cfg(unix)]
fn effective_username() -> Option<String> {
    let mut record = std::mem::MaybeUninit::<libc::passwd>::uninit();
    let mut result = std::ptr::null_mut();
    let mut buffer = [0u8; 16 * 1024];
    // POSIX getpwuid_r writes the record and its strings into caller-owned storage.
    let code = unsafe {
        libc::getpwuid_r(
            libc::geteuid(),
            record.as_mut_ptr(),
            buffer.as_mut_ptr().cast(),
            buffer.len(),
            &mut result,
        )
    };
    if code != 0 || result != record.as_mut_ptr() {
        return None;
    }
    let address = unsafe { record.assume_init() }.pw_name as usize;
    let offset = address.checked_sub(buffer.as_ptr() as usize)?;
    let tail = buffer.get(offset..)?;
    let end = tail.iter().position(|byte| *byte == 0)?;
    let name = std::str::from_utf8(&tail[..end]).ok()?;
    valid_username(name).then(|| name.to_owned())
}

#[cfg(unix)]
fn configure_daemon_env(
    command: &mut Command,
    home: &Path,
    work: &Path,
    port: u16,
    username: Option<&str>,
) -> Option<()> {
    command
        .env_clear()
        .env("HOME", home)
        .env("PATH", managed_cli_path(home)?)
        .env("SOLUM_PORT", port.to_string())
        .env("SOLUM_WORKSPACE_DIR", work)
        .env("SOLUM_HOST", "127.0.0.1");
    if let Some(name) = username.filter(|name| valid_username(name)) {
        command.env("USER", name).env("LOGNAME", name);
    }
    Some(())
}

/// On Windows the launcher gives solumd what is set here and nothing else.
#[cfg(windows)]
fn configure_daemon_env(command: &mut Command, home: &Path, work: &Path, port: u16) -> Option<()> {
    command
        .env_clear()
        .env("SOLUM_PORT", port.to_string())
        .env("SOLUM_WORKSPACE_DIR", work)
        .env("SOLUM_HOST", "127.0.0.1");
    let path = std::env::var_os("PATH").unwrap_or_default();
    crate::windows_session::pass_on(
        command,
        plain(home.to_owned()).to_str()?,
        std::env::split_paths(&path).map(PathBuf::into_os_string),
        |name| std::env::var_os(name),
    );
    Some(())
}

/// Where Ollama answers, when the person has set that for the apps of this computer (`launchctl setenv
/// OLLAMA_HOST …` on a Mac). solumd counts every other computer as one that things leave to. An address
/// with a name or a password in it stays out, and so does one that solumd could not read (`ollamaUrl` in
/// providers.ts). Ollama is then asked on this computer, as when nothing is set.
fn ollama_host(value: Option<std::ffi::OsString>) -> Option<String> {
    let value = value?.into_string().ok()?;
    let value = value.trim();
    let plain = |byte: u8| byte.is_ascii_graphic() && byte != b'@';
    if value.len() > 255 || !value.bytes().all(plain) {
        return None;
    }
    let address = match value.split_once("://") {
        Some((scheme, rest))
            if ["http", "https"]
                .iter()
                .any(|known| scheme.eq_ignore_ascii_case(known)) =>
        {
            rest
        }
        Some(_) => return None,
        None => value,
    };
    let address = address.split('/').next().unwrap_or_default();
    is_host_and_port(address).then(|| value.to_owned())
}

/// A name or an address with or without a port, or the port alone, which means this computer.
fn is_host_and_port(address: &str) -> bool {
    use std::net::{Ipv4Addr, Ipv6Addr};
    if address.is_empty() || address.parse::<Ipv6Addr>().is_ok() {
        return !address.is_empty();
    }
    let (host, port) = match address.strip_prefix('[').map(|rest| rest.split_once(']')) {
        Some(Some((host, port))) if host.parse::<Ipv6Addr>().is_ok() => ("", port),
        Some(_) => return false,
        None => address.split_at(address.find(':').unwrap_or(address.len())),
    };
    let digits = |text: &str| text.bytes().all(|byte| byte.is_ascii_digit());
    let is_port = |text: &str| digits(text) && (text.is_empty() || text.parse::<u16>().is_ok());
    // What ends in a number is read as an address of four numbers, never as a name.
    let last = host
        .trim_end_matches('.')
        .rsplit('.')
        .next()
        .unwrap_or_default();
    let is_number =
        !last.is_empty() && (digits(last) || last.starts_with("0x") || last.starts_with("0X"));
    (port.is_empty() || port.strip_prefix(':').is_some_and(is_port))
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._".contains(&byte))
        && (!is_number || host.parse::<Ipv4Addr>().is_ok())
}

fn launch(
    root: &Path,
    home: &Path,
    host: &ManagedDaemonHost,
    orders: Orders,
) -> Result<(OwnedChild, u16, ManagedHttpToken), Reason> {
    let interrupted = &host.interrupted;
    let (node, entry) = bundled_paths(root).ok_or(Reason::NotBundled)?;
    let work = workspace(home).ok_or(Reason::WorkspaceUnavailable)?;
    // It proves again that this is the service that the user saw. What cannot
    // be ended still holds the workspace, and the start below says so.
    if let Some(earlier) = orders.end {
        earlier.end(EARLIER_GRACE);
    }
    // An ephemeral allocation is not a reservation after drop. A racing
    // listener makes child bind/receipt fail; never adopt it. Each later
    // connection also requires proof before sending credential/data.
    let lease = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| Reason::PortUnavailable)?;
    let port = lease
        .local_addr()
        .map_err(|_| Reason::PortUnavailable)?
        .port();
    drop(lease);
    if interrupted.load(Ordering::SeqCst) {
        return Err(Reason::StartupFailed);
    }
    let mut command = Command::new(node);
    command.arg(&entry).current_dir(plain(root.to_owned()));
    #[cfg(unix)]
    let configured = {
        let username = effective_username();
        configure_daemon_env(&mut command, home, &work, port, username.as_deref())
    };
    #[cfg(windows)]
    let configured = configure_daemon_env(&mut command, home, &work, port);
    configured.ok_or(Reason::StartupFailed)?;
    #[cfg(target_os = "linux")]
    crate::linux_session::pass_on(&mut command);
    #[cfg(target_os = "macos")]
    if let Some(language) = crate::mac_language::preferred() {
        command.env(crate::mac_language::PASSED_AS, language);
    }
    configure_bundled_speech(&mut command, root);
    crate::apple_calendar::configure(&mut command, std::env::current_exe().ok());
    if let Some(address) = ollama_host(std::env::var_os("OLLAMA_HOST")) {
        command.env("OLLAMA_HOST", address);
    }
    #[cfg(target_os = "macos")]
    configure_bundled_capture(&mut command, root);
    if let Some(id) = orders.cancel_restore {
        // solumd calls it off before anything else, or does not start.
        command.env("SOLUM_CANCEL_RESTORE", id);
    }
    let mut news = |progress| host.advance(progress, || waiting_restore(&work));
    let (child, token) = start_owned_authenticated_cancellable(
        &mut command,
        port,
        STARTUP_TIMEOUT,
        interrupted,
        &mut news,
    )
    .map_err(|error| launch_reason(error, host.last_step()))?;
    Ok((child, port, token))
}

fn launch_reason(error: StartupError, last: Option<StartStep>) -> Reason {
    match error {
        // It waits for the lock for some seconds and ends when it does not get
        // it. The end of its output can be seen before its exit.
        StartupError::Exited | StartupError::Receipt(ReceiptError::MissingReceipt)
            if last == Some(StartStep::Lock) =>
        {
            Reason::AlreadyRunning
        }
        StartupError::Timeout => Reason::LaunchTimeout,
        StartupError::Receipt(_) => Reason::LaunchRejected,
        StartupError::Exited => Reason::ChildExited,
        _ => Reason::StartupFailed,
    }
}

fn health_reason(error: transport::StartupHealthError) -> Reason {
    use transport::{StartupHealthError as E, StartupHealthStop as S, TransportError as T};
    match error {
        E::Halted(S::Cancelled) => Reason::Exited,
        E::Halted(S::ChildExited) => Reason::ChildExited,
        E::Halted(S::ChildUnknown) => Reason::ChildStateUnknown,
        E::Transport(T::ProofFailed) => Reason::HealthProofRejected,
        E::Transport(T::InvalidResponse | T::TooLarge) => Reason::HealthResponseInvalid,
        E::Transport(T::ProofTimedOut) => Reason::HealthProofTimeout,
        E::Transport(T::ConnectTransient | T::ConnectFailed) => Reason::HealthConnectUnavailable,
        E::Transport(T::HandshakeFailed) => Reason::HealthHandshakeUnavailable,
        E::Transport(T::ProofSetupFailed) => Reason::HealthProofSetupUnavailable,
        E::Transport(T::PostProofClosed) => Reason::HealthProvenStreamUnavailable,
        E::Transport(T::PostProofFailed) => Reason::HealthProvenRequestFailed,
        E::Transport(T::PostProofTimedOut) => Reason::HealthProvenStreamTimeout,
        E::Transport(T::TimedOut) => Reason::HealthTimedOut,
        E::Transport(T::InvalidRequest) => Reason::HealthUnavailable,
    }
}

pub fn start_for_app(app: &tauri::App) {
    if !tauri::is_dev() {
        start_for_handle(app.handle(), Orders::default());
    }
}

/// Shared initialization and explicit retry: only one worker can admit a
/// fresh owned child. No caller supplies paths, credentials, or port.
fn start_for_handle(app: &tauri::AppHandle, orders: Orders) {
    let host = app.state::<ManagedDaemonHost>();
    if !host.beginning() {
        return;
    }
    let root = app.path().resource_dir().ok();
    let home = app.path().home_dir().ok();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let host = handle.state::<ManagedDaemonHost>();
        let mut reason = attempt(&host, root.as_deref(), home.as_deref(), orders);
        // Child drop/reap in there completes before another attempt.
        while reason.is_some() {
            let Some(id) = host.begin_again() else { break };
            let orders = Orders {
                end: None,
                cancel_restore: Some(id),
            };
            reason = attempt(&host, root.as_deref(), home.as_deref(), orders);
        }
        if let (Some(reason), Some(root), Some(home)) = (reason, &root, &home) {
            if let Some(work) = workspace(home) {
                let earlier = bundled_paths(root)
                    .filter(|_| reason == Reason::AlreadyRunning)
                    .and_then(|(node, entry)| earlier_service(&work, &node, &entry));
                host.left_over(earlier, waiting_restore(&work));
            }
        }
        #[cfg(target_os = "macos")]
        if reason.is_none() {
            crate::app_update::service_answered(&handle);
        }
        // Child drop/reap above completes before retry admission is reopened.
        host.finished(reason);
    });
}

/// One launch with its receipt and proof. None when the child was admitted.
fn attempt(
    host: &ManagedDaemonHost,
    root: Option<&Path>,
    home: Option<&Path>,
    orders: Orders,
) -> Option<Reason> {
    let result = match (root, home) {
        (Some(root), Some(home)) => launch(root, home, host, orders),
        (None, _) => Err(Reason::NotBundled),
        (_, None) => Err(Reason::WorkspaceUnavailable),
    };
    let (mut child, port, token) = match result {
        Ok(started) => started,
        Err(reason) => return Some(reason),
    };
    let connection = Connection {
        port,
        token: Arc::new(token),
    };
    let health = tauri::async_runtime::block_on(transport::startup_health_retry(
        connection.clone(),
        || {
            if host.cancelled.load(Ordering::Acquire) {
                return Err(transport::StartupHealthStop::Cancelled);
            }
            match child.try_wait() {
                Ok(None) => Ok(()),
                Ok(Some(_)) => Err(transport::StartupHealthStop::ChildExited),
                Err(_) => Err(transport::StartupHealthStop::ChildUnknown),
            }
        },
    ));
    match health {
        Ok(()) => {
            if host.cancelled.load(Ordering::Acquire) {
                Some(Reason::Exited)
            } else if host.admit(child, connection) {
                None
            } else {
                Some(Reason::HealthAdmissionRejected)
            }
        }
        Err(error) => Some(health_reason(error)),
    }
}


/// The windows of the app that may ask through the shared connection. Quick write is only on a Mac.
#[cfg(target_os = "macos")]
fn allowed_window(label: &str) -> bool {
    matches!(
        label,
        "main" | "quick-capture" | crate::native_timeline::LABEL | crate::quick_write::LABEL
    )
}
#[cfg(not(target_os = "macos"))]
fn allowed_window(label: &str) -> bool {
    matches!(label, "main" | "quick-capture" | crate::native_timeline::LABEL)
}

/// A window that is never let to ask for a recording or one of its files: the Timeline, Quick Ask and Quick write.
#[cfg(target_os = "macos")]
fn without_media(label: &str) -> bool {
    matches!(label, crate::native_timeline::LABEL | crate::quick_write::LABEL)
}
#[cfg(not(target_os = "macos"))]
fn without_media(label: &str) -> bool {
    label == crate::native_timeline::LABEL
}

/// Quick write has limits of its own on what it may ask. There is no such window except on a Mac.
#[cfg(target_os = "macos")]
fn quick_write_refuses(window: &WebviewWindow, request: &NativeRequest) -> bool {
    window.label() == crate::quick_write::LABEL
        && !crate::quick_write::allows(&request.method, &request.path)
}
#[cfg(not(target_os = "macos"))]
fn quick_write_refuses(_window: &WebviewWindow, _request: &NativeRequest) -> bool {
    false
}

pub(crate) fn trusted_window(window: &WebviewWindow) -> bool {
    if !allowed_window(window.label()) || tauri::is_dev()
    {
        return false;
    }
    if window.label() == crate::native_timeline::LABEL && !crate::native_timeline::owns(window) {
        return false;
    }
    window.url().ok().is_some_and(|url| {
        (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
            || (matches!(url.scheme(), "http" | "https")
                && url.host_str() == Some("tauri.localhost")
                && url.port().is_none())
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeRequest {
    request_id: String,
    method: String,
    path: String,
    body: Option<String>,
    workspace: Option<String>,
    confirmed: Option<bool>,
}
/// How much of the conversation a window wants: so many of the last turns, or all since one of them with some more before it.
fn part_query(query: &str) -> bool {
    let mut names = ["last", "from", "more"].into_iter();
    query.starts_with("last=")
        && query.split('&').all(|pair| {
            pair.split_once('=').is_some_and(|(name, count)| {
                // In this order, so that none comes twice.
                names.by_ref().any(|known| known == name)
                    && (1..=15).contains(&count.len())
                    && count.bytes().all(|b| b.is_ascii_digit())
            })
        })
}
// A distinct timeline webview receives only minimal context and capture history.
fn canonical_timeline_request(request: &NativeRequest) -> bool {
    let Some(_workspace) = request
        .workspace
        .as_deref()
        .filter(|w| transport::valid_workspace(w))
    else {
        return false;
    };
    if request.confirmed != Some(true) || !transport::valid_api_path(&request.path) {
        return false;
    }
    let call = request
        .path
        .strip_prefix("/api/home/calls/")
        .filter(|id| transport::valid_request_id(id));
    // The picture of the open question about a picture of the screen going outside this computer (#520): a read only.
    let call_picture = request
        .path
        .strip_prefix("/api/home/calls/")
        .and_then(|rest| rest.strip_suffix("/picture"))
        .filter(|id| transport::valid_request_id(id));
    // A message that waits for its turn.
    let next = request
        .path
        .strip_prefix("/api/home/next/")
        .filter(|id| transport::valid_request_id(id));
    let next_send = request
        .path
        .strip_prefix("/api/home/next/")
        .and_then(|rest| rest.strip_suffix("/send"))
        .filter(|id| transport::valid_request_id(id));
    if matches!(request.path.as_str(), "/api/home/conversation" | "/api/home/models") {
        return request.method == "GET" && request.body.is_none();
    }
    if let Some(query) = request.path.strip_prefix("/api/home/conversation?") {
        return request.method == "GET" && request.body.is_none() && part_query(query);
    }
    if let Some(query) = request.path.strip_prefix("/api/home/live?") {
        return request.method == "GET" && request.body.is_none() && live_query(query);
    }
    if (call.is_some() || next.is_some()) && request.method == "DELETE" {
        return request.body.is_none();
    }
    if call_picture.is_some() && request.method == "GET" {
        return request.body.is_none();
    }
    // Only a moment can bring pictures: of the part that was marked, and of the whole screen beside it. solumd takes 1.5 MB
    // of each, which is 2 MB in Base64.
    let most = if request.path == "/api/home/moment" { 4 * 1024 * 1024 } else { 128 * 1024 };
    let Some(body) = request.body.as_deref().filter(|b| b.len() <= most) else {
        return false;
    };
    let Ok(serde_json::Value::Object(fields)) = serde_json::from_str(body) else {
        return false;
    };
    let revision = || {
        fields
            .get("expectedRevision")
            .and_then(|v| v.as_u64())
            .is_some_and(|n| n <= 9_007_199_254_740_991)
    };
    let text = |key: &str, max: usize| {
        fields
            .get(key)
            .and_then(|v| v.as_str())
            .is_some_and(|s| s.len() <= max)
    };
    let ids = |key: &str| {
        fields
            .get(key)
            .and_then(|v| v.as_array())
            .is_some_and(|items| {
                items.len() <= 64
                    && items
                        .iter()
                        .all(|v| v.as_str().is_some_and(transport::valid_request_id))
            })
    };
    let model_id = |key: &str| {
        fields
            .get(key)
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
    };
    let effort = || fields.get("effort").and_then(|v| v.as_str())
        .is_some_and(|value| matches!(value, "low" | "medium" | "high" | "xhigh" | "max"));
    let boolean = |key: &str| fields.get(key).is_some_and(|v| v.is_boolean());
    let optional = |key: &str, checked: bool| !fields.contains_key(key) || checked;
    // The five answers to the question about a picture of the screen going to a model outside this computer (#520).
    let picture_choice = |key: &str| {
        fields
            .get(key)
            .and_then(|v| v.as_str())
            .is_some_and(|value| matches!(value, "always" | "this_time" | "text_only" | "local_only" | "never"))
    };
    // The box around what was drawn, from 0 to 1 of the picture.
    let region = || {
        fields
            .get("region")
            .and_then(|v| v.as_object())
            .is_some_and(|r| {
                r.len() == 4
                    && ["x", "y", "width", "height"].iter().all(|key| {
                        r.get(*key)
                            .and_then(|v| v.as_f64())
                            .is_some_and(|n| (0.0..=1.0).contains(&n))
                    })
            })
    };
    let base64 = |key: &str| {
        fields.get(key).and_then(|v| v.as_str()).is_some_and(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        })
    };
    match (request.method.as_str(), request.path.as_str()) {
        ("PATCH", "/api/home/draft") => {
            revision()
                && text("value", 64 * 1024)
                && boolean("onDevice")
                && optional("attachmentIds", ids("attachmentIds"))
                && optional(
                    "modelId",
                    fields.get("modelId").is_some_and(|v| v.is_null()) || model_id("modelId"),
                )
                && optional("effort", fields.get("effort").is_some_and(|v| v.is_null()) || effort())
                && optional("privateMode", boolean("privateMode"))
                && fields.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "value" | "onDevice" | "attachmentIds" | "expectedRevision" | "modelId" | "effort" | "privateMode"
                    )
                })
        }
        ("POST", "/api/home/ask") => {
            revision() && text("message",64*1024) && fields["message"].as_str().is_some_and(|s|!s.trim().is_empty())
            && ids("attachmentIds") && optional("onDevice",boolean("onDevice")) && optional("modelId",model_id("modelId")) && optional("effort",effort())
            && optional("privateMode",boolean("privateMode"))
            // The same help as on Home: solumd checks the web, and the grant against the tools that are on. No arbitrary source ID.
            && optional("web",model_id("web")) && optional("tools",model_id("tools")) && optional("toolsGrant",text("toolsGrant",256))
            // The small Quick Ask window says that the question came from it, so its answer gets no personal touch (#952).
            && optional("quick",boolean("quick"))
            && fields.keys().all(|k|matches!(k.as_str(),"message"|"attachmentIds"|"onDevice"|"modelId"|"effort"|"expectedRevision"|"privateMode"|"web"|"tools"|"toolsGrant"|"quick"))
        }
        ("PUT", "/api/home/private-mode") => fields.len() == 1 && boolean("on"),
        ("POST", "/api/home/moment") => {
            fields
                .get("id")
                .and_then(|v| v.as_str())
                .is_some_and(transport::valid_request_id)
                && optional("region", region())
                && optional("picture", fields.contains_key("region") && base64("picture"))
                && optional("whole", fields.contains_key("picture") && base64("whole"))
                && fields
                    .keys()
                    .all(|k| matches!(k.as_str(), "id" | "region" | "picture" | "whole"))
        }
        ("POST", "/api/home/cancel") => {
            fields.len() == 1
                && fields
                    .get("id")
                    .and_then(|v| v.as_str())
                    .is_some_and(transport::valid_request_id)
        }
        ("PUT", _) if next.is_some() => {
            revision()
                && fields.len() == 2
                && text("message", 64 * 1024)
                && fields["message"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty())
        }
        ("POST", _) if next_send.is_some() => fields.is_empty(),
        ("POST", _) if call.is_some() => {
            boolean("approved")
                && optional("always", boolean("always"))
                && optional("warned", boolean("warned"))
                && optional(
                    "covers",
                    fields
                        .get("covers")
                        .and_then(|v| v.as_str())
                        .is_some_and(|v| matches!(v, "any" | "recipients")),
                )
                && optional("pictureChoice", picture_choice("pictureChoice"))
                && fields
                    .keys()
                    .all(|k| matches!(k.as_str(), "approved" | "always" | "warned" | "covers" | "pictureChoice"))
        }
        _ => false,
    }
}
// That something in the overlay failed: a short kind and a place in the code, of
// no workspace. Nothing else fits, so no message or draft can go along.
fn fault_note(request: &NativeRequest) -> bool {
    if request.method != "POST"
        || request.path != "/api/recovery/errors"
        || request.workspace.is_some()
        || request.confirmed != Some(true)
    {
        return false;
    }
    let Some(body) = request.body.as_deref().filter(|b| b.len() <= 512) else {
        return false;
    };
    let Ok(serde_json::Value::Object(fields)) = serde_json::from_str(body) else {
        return false;
    };
    fields.len() == 2
        && ["kind", "place"].iter().all(|key| {
            fields.get(*key).and_then(|v| v.as_str()).is_some_and(|s| {
                !s.is_empty()
                    && s.len() <= 128
                    && s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || "_$.:-".contains(c))
            })
        })
}
/// The switch that an empty Timeline shows: how it is, on, and the question of macOS.
/// To pause or to switch off is somewhere else.
fn capture_switch(request: &NativeRequest) -> bool {
    if !request
        .workspace
        .as_deref()
        .is_some_and(transport::valid_workspace)
    {
        return false;
    }
    let confirmed = request.confirmed == Some(true);
    match (
        request.method.as_str(),
        request.path.as_str(),
        request.body.as_deref(),
    ) {
        ("GET", "/api/capture", None) => true,
        ("PATCH", "/api/capture", Some(r#"{"on":true}"#)) => confirmed,
        ("POST", "/api/capture/permission", Some(r#"{"ask":true}"# | r#"{"ask":false}"#)) => {
            confirmed
        }
        // One picture of the screen for a mark (#954).
        ("POST", SCREEN_PICTURE, Some(body)) => confirmed && picture_of_screen(body),
        ("DELETE", _, None) => confirmed && lets_go_of_picture(request),
        _ => false,
    }
}
const SCREEN_PICTURE: &str = "/api/capture/freeze";
/// Whether macOS may be asked for it, and the point that says which display is meant.
fn picture_of_screen(body: &str) -> bool {
    let point = |at: &serde_json::Value| {
        at.as_object().is_some_and(|at| {
            at.len() == 2 && ["x", "y"].iter().all(|side| at.get(*side).is_some_and(|v| v.is_number()))
        })
    };
    body.len() <= 200
        && serde_json::from_str::<serde_json::Value>(body).is_ok_and(|body| {
            body.as_object().is_some_and(|fields| {
                fields.get("ask").is_some_and(|v| v.is_boolean())
                    && fields.len() == 1 + usize::from(fields.get("at").is_some_and(point))
            })
        })
}
/// One that nobody asked about.
fn lets_go_of_picture(request: &NativeRequest) -> bool {
    request.method == "DELETE"
        && request
            .path
            .strip_prefix("/api/capture/freeze/")
            .is_some_and(transport::valid_request_id)
}

/// What private mode would take out of the words in the field. solumd answers it by itself and sends nothing.
fn private_preview(request: &NativeRequest) -> bool {
    request.method == "POST"
        && request.workspace.as_deref().is_some_and(transport::valid_workspace)
        && request
            .body
            .as_deref()
            .filter(|body| body.len() <= 128 * 1024)
            .and_then(|body| serde_json::from_str::<serde_json::Value>(body).ok())
            .is_some_and(|body| {
                body.as_object()
                    .is_some_and(|fields| fields.len() == 1 && fields.get("text").is_some_and(|v| v.as_str().is_some()))
            })
}
/// The text of one running turn, and how much of it the window has already.
fn live_query(query: &str) -> bool {
    let Some((turn, after)) = query
        .strip_prefix("turn=")
        .and_then(|rest| rest.split_once("&after="))
    else {
        return false;
    };
    transport::valid_request_id(turn)
        && (1..=15).contains(&after.len())
        && after.bytes().all(|b| b.is_ascii_digit())
}
/// What a note or a change that an answer has made is now, and its Undo. solumd takes that back only while the record is just as the
/// answer left it. Nothing else of a record.
fn answer_receipt(request: &NativeRequest) -> bool {
    if request.confirmed.unwrap_or(false)
        || !request.workspace.as_deref().is_some_and(transport::valid_workspace)
    {
        return false;
    }
    let Some(rest) = request.path.strip_prefix("/api/records/") else {
        return false;
    };
    let id = transport::valid_request_id;
    let parts: Vec<&str> = rest.split('/').collect();
    match (request.method.as_str(), parts.as_slice(), request.body.as_deref()) {
        ("GET", [record, look], None) => {
            id(record) && look.strip_prefix("saved-note?receipt=").is_some_and(id)
        }
        ("GET", [record, "changes", receipt], None) => id(record) && id(receipt),
        ("POST", [record, "saved-note", "undo"], Some(body)) => {
            id(record)
                && serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|body| {
                    body.as_object().is_some_and(|fields| {
                        fields.len() == 1
                            && fields.get("receipt").and_then(|v| v.as_str()).is_some_and(id)
                    })
                })
        }
        ("POST", [record, "changes", receipt, "undo"], Some("{}")) => id(record) && id(receipt),
        _ => false,
    }
}
/// The rules that an answer was written with, by their numbers.
fn rules_of_answer(query: &str) -> bool {
    query.len() <= 512
        && query
            .split(',')
            .all(|n| (1..=15).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
}
/// One whole WAV of at most two minutes, base64: the same bound that solumd reads for a spoken message.
const SPOKEN_BYTES: usize = 44 + 120 * 32_000;
const SPOKEN_REQUEST_BYTES: usize = (SPOKEN_BYTES + 2) / 3 * 4 + 1024;

/// A language as speech recognition names it, such as `ko-KR`, or `auto` where the Mac finds it out by itself.
fn spoken_language_name(value: &str) -> bool {
    if value == "auto" {
        return true;
    }
    let bytes = value.as_bytes();
    let Some(split) = bytes.iter().position(|b| *b == b'-') else {
        return false;
    };
    let (language, region) = bytes.split_at(split);
    (2..=3).contains(&language.len())
        && language.iter().all(|b| b.is_ascii_lowercase())
        && region.len() == 3
        && region[0] == b'-'
        && region[1..].iter().all(|b| b.is_ascii_uppercase())
}
/// Whether this Mac recognizes a language by itself (#954). No sound, no other field.
fn speech_language(request: &NativeRequest) -> bool {
    if request.method != "POST"
        || request.confirmed != Some(true)
        || !request
            .workspace
            .as_deref()
            .is_some_and(transport::valid_workspace)
    {
        return false;
    }
    let Some(body) = request.body.as_deref().filter(|b| b.len() <= 512) else {
        return false;
    };
    let Ok(serde_json::Value::Object(fields)) = serde_json::from_str(body) else {
        return false;
    };
    fields.len() == 1
        && fields
            .get("language")
            .and_then(|v| v.as_str())
            .is_some_and(spoken_language_name)
}
/// The words of one sound that Draw and ask heard itself (#954): its language and a WAV in Base64, as Home sends them.
fn speech_sound(request: &NativeRequest) -> bool {
    if request.method != "POST"
        || request.confirmed != Some(true)
        || !request
            .workspace
            .as_deref()
            .is_some_and(transport::valid_workspace)
    {
        return false;
    }
    let Some(body) = request
        .body
        .as_deref()
        .filter(|b| b.len() <= SPOKEN_REQUEST_BYTES)
    else {
        return false;
    };
    let Ok(serde_json::Value::Object(fields)) = serde_json::from_str(body) else {
        return false;
    };
    fields.len() == 2
        && fields
            .get("language")
            .and_then(|v| v.as_str())
            .is_some_and(spoken_language_name)
        && fields
            .get("wavBase64")
            .and_then(|v| v.as_str())
            .is_some_and(|sound| {
                !sound.is_empty()
                    && sound
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
            })
}
/// A file for the question: it goes to solumd as on Home, into no record, and what was read in it comes back.
fn attached_file(request: &NativeRequest) -> bool {
    if request.confirmed.unwrap_or(false)
        || !request.workspace.as_deref().is_some_and(transport::valid_workspace)
    {
        return false;
    }
    let fields = |most: usize| {
        request
            .body
            .as_deref()
            .filter(|body| body.len() <= most)
            .and_then(|body| serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(body).ok())
    };
    let text = |fields: &serde_json::Map<String, serde_json::Value>, key: &str, right: &dyn Fn(&str) -> bool| {
        fields.get(key).and_then(|v| v.as_str()).is_some_and(right)
    };
    let name = |s: &str| s.len() <= 1024;
    let base64 = |s: &str| s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
    if request.path == "/api/upload" {
        return request.method == "POST"
            && fields(transport::BODY_LIMIT).is_some_and(|fields| {
                fields.len() == 4
                    && text(&fields, "name", &name)
                    && text(&fields, "mimeType", &name)
                    && text(&fields, "kind", &|kind| matches!(kind, "file" | "image" | "folder"))
                    && (text(&fields, "contentBase64", &base64) || text(&fields, "pieces", &transport::valid_request_id))
            });
    }
    // One that is larger than a request comes in pieces first.
    if request.path == "/api/upload/pieces" {
        return request.method == "POST"
            && fields(8192).is_some_and(|fields| {
                fields.len() == 2 && text(&fields, "name", &name) && fields.get("bytes").is_some_and(|v| v.is_u64())
            });
    }
    if let Some(id) = request.path.strip_prefix("/api/upload/pieces/") {
        return transport::valid_request_id(id)
            && match request.method.as_str() {
                "DELETE" => request.body.is_none(),
                "POST" => fields(transport::BODY_LIMIT).is_some_and(|fields| {
                    fields.len() == 2
                        && fields.get("offset").is_some_and(|v| v.is_u64())
                        && text(&fields, "contentBase64", &base64)
                }),
                _ => false,
            };
    }
    let Some((id, what)) = request
        .path
        .strip_prefix("/api/attachments/")
        .and_then(|rest| rest.split_once('/'))
    else {
        return false;
    };
    transport::valid_request_id(id)
        && match (request.method.as_str(), what) {
            ("GET", "reading" | "text" | "image") | ("DELETE", "reading") => request.body.is_none(),
            // Once more, maybe in another language than the one that was heard.
            ("POST", "reading") => fields(512).is_some_and(|fields| {
                fields
                    .iter()
                    .all(|(key, value)| key == "language" && value.as_str().is_some_and(spoken_language_name))
            }),
            _ => false,
        }
}
fn timeline_request(request: &NativeRequest) -> bool {
    if request.path == "/api/search/words" {
        return moment_search(request);
    }
    if request.path == "/api/recovery/errors" {
        return fault_note(request);
    }
    if request.path.starts_with("/api/records/") {
        return answer_receipt(request);
    }
    if request.path.starts_with("/api/home/") {
        return canonical_timeline_request(request);
    }
    if request.path.starts_with("/api/capture") {
        return capture_switch(request);
    }
    if request.path == "/api/private-mode/try" {
        return private_preview(request);
    }
    // A question about the screen is spoken through the same speech helper as Home (#954), and only with the fields that takes.
    if request.path == "/api/speech/language" {
        return speech_language(request);
    }
    if request.path == "/api/speech" {
        return speech_sound(request);
    }
    if request.path == "/api/upload" || request.path.starts_with("/api/upload/pieces") || request.path.starts_with("/api/attachments/") {
        return attached_file(request);
    }
    if request.method != "GET"
        || request.body.is_some()
        || request.confirmed.unwrap_or(false)
        || !transport::valid_api_path(&request.path)
    {
        return false;
    }
    let path = request.path.split('?').next().unwrap_or_default();
    if path == "/api/timeline/context" {
        return request.workspace.is_none() && request.path == path;
    }
    if request.workspace.is_none() {
        return false;
    }
    if matches!(
        path,
        "/api/timeline" | "/api/timeline/lines" | "/api/timeline/overview"
    ) {
        return true;
    }
    // Which tools the user has switched on, for the grant that goes with a question.
    if path == "/api/mcp/servers" {
        return request.path == path;
    }
    if let Some(ids) = request.path.strip_prefix("/api/harness/versions?ids=") {
        return rules_of_answer(ids);
    }
    if let Some(id) = path.strip_prefix("/api/timeline/picture/") {
        return request.path == path && transport::valid_request_id(id);
    }
    false
}
/// `picture`: without one of the screen this opening has nothing to show.
fn timeline_phase_allows(
    request: &NativeRequest,
    visible: bool,
    preparing: bool,
    closing: bool,
    picture: bool,
) -> bool {
    if fault_note(request) {
        // It can fail before it is shown and while it closes, too.
        true
    } else if closing {
        // Only the final revisioned draft flush can outlive dismissal, and letting go of a picture.
        request.method == "PATCH" && request.path == "/api/home/draft" || lets_go_of_picture(request)
    } else if preparing || !visible {
        preparing && (request.method == "GET" || picture && request.path == SCREEN_PICTURE)
    } else {
        true
    }
}
/// Words to find a moment by. Only in captures, which this window has anyway, and never kept: solumd would keep the words with `save`.
fn moment_search(request: &NativeRequest) -> bool {
    request.method == "POST"
        && !request.confirmed.unwrap_or(false)
        && request.workspace.as_deref().is_some_and(transport::valid_workspace)
        && request
            .body
            .as_deref()
            .filter(|body| body.len() <= 8 * 1024)
            .and_then(|body| serde_json::from_str::<serde_json::Value>(body).ok())
            .is_some_and(|body| {
                body.as_object().is_some_and(|fields| {
                    fields.len() == 3
                        && fields.get("type").and_then(|v| v.as_str()) == Some("capture")
                        && fields.get("save").and_then(|v| v.as_bool()) == Some(false)
                        && fields.get("query").and_then(|v| v.as_str()).is_some_and(|s| !s.trim().is_empty())
                })
            })
}
#[cfg(target_os = "macos")]
pub fn timeline_ready(app: &tauri::AppHandle) -> bool {
    app.try_state::<ManagedDaemonHost>()
        .is_some_and(|host| host.connection().is_ok())
}
#[cfg(target_os = "macos")]
pub async fn verify_timeline_workspace(app: &tauri::AppHandle, expected: &str) -> bool {
    if !transport::valid_workspace(expected) {
        return false;
    }
    let Some(host) = app.try_state::<ManagedDaemonHost>() else {
        return false;
    };
    let Ok(connection) = host.connection() else {
        return false;
    };
    let Ok(reply) = transport::request(
        connection,
        ApiRequest {
            method: "GET".into(),
            path: "/api/timeline/context".into(),
            body: None,
            workspace: None,
            confirmed: false,
        },
    )
    .await
    else {
        return false;
    };
    reply.status == 200
        && serde_json::from_slice::<serde_json::Value>(&reply.body)
            .ok()
            .and_then(|v| {
                v.get("workspaceKey")
                    .and_then(|w| w.as_str())
                    .map(str::to_owned)
            })
            .as_deref()
            == Some(expected)
}
#[cfg(target_os = "macos")]
pub fn cancel_timeline(app: &tauri::AppHandle) {
    if let Some(host) = app.try_state::<ManagedDaemonHost>() {
        let active = host
            .requests
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for (key, handle) in &active.live {
            if key.window == crate::native_timeline::LABEL {
                handle.abort();
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeReply {
    status: u16,
    content_type: Option<String>,
    body: String,
}

#[tauri::command]
pub fn managed_daemon_status(
    window: WebviewWindow,
    host: tauri::State<'_, ManagedDaemonHost>,
) -> StatusReply {
    if !trusted_window(&window) {
        return StatusReply::unsupported();
    }
    host.status()
}
/// Explicit user retry from packaged main only. Polling remains read-only.
#[tauri::command]
pub fn managed_daemon_retry(app: tauri::AppHandle, window: WebviewWindow) -> StatusReply {
    if window.label() != "main" || !trusted_window(&window) {
        return StatusReply::unsupported();
    }
    let host = app.state::<ManagedDaemonHost>();
    // Status notices and reaps a departed child before considering admission.
    if host.status().state == Status::Unavailable {
        start_for_handle(&app, Orders::default());
    }
    host.status()
}
/// The user's press on ending the service of an earlier Solum. It counts only
/// for the one that the window has shown, by its start time, and only while
/// that is still proved to be ours. The window names no process.
#[tauri::command]
pub fn managed_daemon_end_earlier(
    app: tauri::AppHandle,
    window: WebviewWindow,
    since: String,
) -> StatusReply {
    if window.label() != "main" || !trusted_window(&window) {
        return StatusReply::unsupported();
    }
    let host = app.state::<ManagedDaemonHost>();
    if let Some(earlier) = host.shown_earlier(&since) {
        let orders = Orders {
            end: Some(earlier),
            cancel_restore: None,
        };
        start_for_handle(&app, orders);
    }
    host.status()
}
/// The user's press on calling off the restore that the window has shown, also
/// while it is only checked. solumd does it at its next start.
#[tauri::command]
pub fn managed_daemon_cancel_restore(
    app: tauri::AppHandle,
    window: WebviewWindow,
    id: String,
) -> StatusReply {
    if window.label() != "main" || !trusted_window(&window) {
        return StatusReply::unsupported();
    }
    let host = app.state::<ManagedDaemonHost>();
    if host.call_off(&id) {
        let orders = Orders {
            end: None,
            cancel_restore: Some(id),
        };
        start_for_handle(&app, orders);
    }
    host.status()
}
/// The error that solumd ended with, from the file that it leaves in the fixed
/// workspace. It has only a kind, a place in the code, a version and a time.
/// The window checks each of them again before it shows one.
#[tauri::command]
pub fn managed_daemon_last_error(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Option<serde_json::Value> {
    if window.label() != "main" || !trusted_window(&window) {
        return None;
    }
    last_error(&workspace(&app.path().home_dir().ok()?)?)
}
fn last_error(work: &Path) -> Option<serde_json::Value> {
    use std::io::Read;
    // A link itself is opened, not what it leads to.
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    #[cfg(unix)]
    let no_link = libc::O_NOFOLLOW | libc::O_NONBLOCK;
    #[cfg(windows)]
    use std::os::windows::fs::OpenOptionsExt;
    #[cfg(windows)]
    let no_link = 0x0020_0000; // FILE_FLAG_OPEN_REPARSE_POINT
    let folder = work.join("recovery");
    if !fs::symlink_metadata(&folder).ok()?.is_dir() {
        return None;
    }
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(no_link)
        .open(folder.join("last-error.json"))
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    file.take(4096).read_to_string(&mut text).ok()?;
    serde_json::from_str(&text).ok()
}
// No general loopback HTTP route and no renderer-supplied confirmation or
// destination path. A dedicated native GUI review binds this exact action to
// the focused packaged main and still-current owned daemon/workspace.
// Not on Windows yet (#759).
#[cfg(unix)]
async fn desktop_generation(window:&WebviewWindow,workspace:&str)->Result<CaptureGeneration,String>{
    if !crate::desktop_actions::trusted(window){return Err("Invalid native caller.".into())}
    let app=window.app_handle();
    let host=app.state::<ManagedDaemonHost>();
    let Some(generation)=host.capture_generation()else{return Err("Desktop action unavailable.".into())};
    if !transport::valid_workspace(workspace){return Err("Desktop action unavailable.".into())}
    let connection=host.connection().map_err(str::to_owned)?;
    let reply=transport::request(connection,ApiRequest{method:"GET".into(),path:"/api/desktop/context".into(),body:None,workspace:Some(workspace.into()),confirmed:true})
        .await.map_err(|_|"Desktop action unavailable.")?;
    if reply.status!=200 || serde_json::from_slice::<serde_json::Value>(&reply.body).ok()
        .and_then(|v|v.get("workspaceKey").and_then(|w|w.as_str()).map(str::to_owned)).as_deref()!=Some(workspace)
        ||!host.capture_generation_current(&generation)||!crate::desktop_actions::trusted(window){return Err("Desktop action unavailable.".into())}
    Ok(generation)
}
#[cfg(unix)]
async fn desktop_current(window:&WebviewWindow,workspace:&str,generation:&CaptureGeneration)->bool{
    desktop_generation(window,workspace).await.is_ok_and(|now|now.same(generation))
}
#[cfg(unix)]
#[tauri::command]
pub async fn desktop_open_link(window:WebviewWindow,workspace:String,address:String,language:String)->Result<bool,String>{
    use crate::desktop_actions as desktop;
    let _guard=desktop::ActionGuard::acquire().ok_or("Desktop action unavailable.")?;
    let url=desktop::safe_link(&address).ok_or("Invalid desktop link.")?;
    let generation=desktop_generation(&window,&workspace).await?;
    if !desktop::review(&window,url.clone(),false,&language).await?{return Ok(false)}
    if !desktop_current(&window,&workspace,&generation).await{return Err("Desktop action unavailable.".into())}
    let app=window.app_handle().clone();
    desktop::open(&window,url,move||app.state::<ManagedDaemonHost>().capture_generation_current(&generation)).await?;
    Ok(true)
}
#[cfg(unix)]
#[tauri::command]
pub async fn desktop_save_file(window:WebviewWindow,workspace:String,name:String,content_base64:String,language:String)->Result<Option<String>,String>{
    use crate::desktop_actions as desktop;
    let _guard=desktop::ActionGuard::acquire().ok_or("Desktop action unavailable.")?;
    // Only main has something to save.
    if window.label()!="main"{return Err("Invalid native caller.".into())}
    let bytes=desktop::decode(&name,&content_base64).ok_or("Invalid or oversized download.")?;
    let generation=desktop_generation(&window,&workspace).await?;
    save_reviewed(&window,&workspace,name,bytes,&language,generation).await
}
/// The same for a file that solumd holds, by its id. It can be large, so its bytes never pass through the page.
#[cfg(unix)]
#[tauri::command]
pub async fn desktop_save_held(window:WebviewWindow,workspace:String,name:String,download:String,language:String)->Result<Option<String>,String>{
    use crate::desktop_actions as desktop;
    let _guard=desktop::ActionGuard::acquire().ok_or("Desktop action unavailable.")?;
    if window.label()!="main"{return Err("Invalid native caller.".into())}
    if !desktop::valid_name(&name){return Err("Invalid or oversized download.".into())}
    let generation=desktop_generation(&window,&workspace).await?;
    let connection=window.app_handle().state::<ManagedDaemonHost>().connection().map_err(str::to_owned)?;
    let bytes=transport::download(connection,&download,&workspace).await.map_err(|_|"Desktop action unavailable.")?;
    save_reviewed(&window,&workspace,name,bytes,&language,generation).await
}
/// Asks, and writes only after a yes, while the workspace is still the one that the file is of.
#[cfg(unix)]
async fn save_reviewed(window:&WebviewWindow,workspace:&str,name:String,bytes:Vec<u8>,language:&str,generation:CaptureGeneration)->Result<Option<String>,String>{
    use crate::desktop_actions as desktop;
    let detail=format!("{name} ({} bytes)",bytes.len());
    if !desktop::review(window,detail,true,language).await?{return Ok(None)}
    if !desktop_current(window,workspace,&generation).await{return Err("Desktop action unavailable.".into())}
    let folder=window.app_handle().path().download_dir().map_err(|_|"Unsafe Downloads folder.")?;
    let app=window.app_handle().clone();
    let saved=tauri::async_runtime::spawn_blocking(move||{
        if !app.state::<ManagedDaemonHost>().capture_generation_current(&generation){return Err("Desktop action unavailable.".into())}
        desktop::save(&folder,&name,&bytes)
    })
        .await.map_err(|_|"Download outcome uncertain.")??;
    Ok(Some(saved))
}
/// Only this request is refused. The connection of the window is fine, and daemonConnection.ts knows these words.
const NOT_THIS_WINDOW: &str = "This window may not ask for that.";
#[tauri::command]
pub async fn managed_daemon_request(
    window: WebviewWindow,
    host: tauri::State<'_, ManagedDaemonHost>,
    request: NativeRequest,
    opening: Option<u64>,
) -> Result<NativeReply, String> {
    let timeline = window.label() == crate::native_timeline::LABEL;
    if !trusted_window(&window) || !transport::valid_request_id(&request.request_id) {
        return Err("Invalid native caller or request.".into());
    }
    if timeline
        && (!crate::native_timeline::current_opening(opening)
            || !timeline_phase_allows(
                &request,
                window.is_visible().unwrap_or(false),
                crate::native_timeline::preparing(&window),
                crate::native_timeline::closing(&window),
                crate::native_timeline::over_the_screen(),
            ))
    {
        return Err(NOT_THIS_WINDOW.into());
    }
    if (timeline && !timeline_request(&request)) || quick_write_refuses(&window, &request) {
        return Err(NOT_THIS_WINDOW.into());
    }
    let key = RequestKey {
        window: window.label().to_owned(),
        id: request.request_id,
    };
    let (_lease, reg) = host.requests.begin(key).map_err(str::to_owned)?;
    // Parking cancels registered requests. Also close the gap before registration.
    if timeline && !crate::native_timeline::current_opening(opening) {
        return Err(NOT_THIS_WINDOW.into());
    }
    let connection = host.connection().map_err(str::to_owned)?;
    let input = ApiRequest {
        method: request.method,
        path: request.path,
        body: request.body,
        workspace: request.workspace,
        confirmed: request.confirmed.unwrap_or(false),
    };
    let reply = Abortable::new(transport::request(connection, input), reg)
        .await
        .map_err(|_| "The native request was stopped. Whether it finished is unknown.".to_owned())?
        .map_err(|e| e.message().to_owned())?;
    let body =
        String::from_utf8(reply.body).map_err(|_| "Invalid daemon response text.".to_owned())?;
    Ok(NativeReply {
        status: reply.status,
        content_type: reply.content_type,
        body,
    })
}
#[tauri::command]
pub fn managed_daemon_cancel(
    window: WebviewWindow,
    host: tauri::State<'_, ManagedDaemonHost>,
    request_id: String,
) {
    if trusted_window(&window) && transport::valid_request_id(&request_id) {
        host.requests.cancel(RequestKey {
            window: window.label().to_owned(),
            id: request_id,
        })
    }
}
#[derive(Serialize)]
pub struct MediaReady {
    url: String,
}
#[tauri::command]
pub async fn managed_daemon_media_ready(
    window: WebviewWindow,
    host: tauri::State<'_, ManagedDaemonHost>,
    attachment: String,
    workspace: String,
) -> Result<MediaReady, String> {
    if !trusted_window(&window)
        || without_media(window.label())
    {
        return Err("Invalid native caller.".into());
    }
    let _lease = host.requests.media().map_err(str::to_owned)?;
    let connection = host.connection().map_err(str::to_owned)?;
    let reply = transport::media(connection, &attachment, &workspace, Some("bytes=0-0"))
        .await
        .map_err(|e| e.message().to_owned())?;
    if reply.status != 206 || !audio_type(reply.content_type.as_deref()) {
        return Err("The recording is unavailable.".into());
    }
    Ok(MediaReady {
        url: format!(
            "solum-media://localhost/attachments/{attachment}/audio?workspace={workspace}"
        ),
    })
}
fn audio_type(value: Option<&str>) -> bool {
    value.is_some_and(|kind| {
        matches!(
            kind,
            "audio/wav"
                | "audio/mpeg"
                | "audio/ogg"
                | "audio/flac"
                | "audio/mp4"
                | "audio/webm"
                | "audio/aac"
        )
    })
}
fn parse_media_uri(uri: &tauri::http::Uri) -> Option<(String, String)> {
    if uri.scheme_str() != Some("solum-media") || uri.authority()?.as_str() != "localhost" {
        return None;
    }
    let path = uri
        .path()
        .strip_prefix("/attachments/")?
        .strip_suffix("/audio")?;
    if !transport::valid_attachment(path) {
        return None;
    }
    let work = uri.query()?.strip_prefix("workspace=")?;
    if !transport::valid_workspace(work) {
        return None;
    }
    Some((path.to_owned(), work.to_owned()))
}
fn empty_response(status: u16) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Cache-Control", "no-store")
        .body(Vec::new())
        .unwrap()
}
pub fn media_protocol(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let label = ctx.webview_label().to_owned();
    if !app
        .get_webview_window(&label)
        .is_some_and(|w| trusted_window(&w) && !without_media(w.label()))
        || request.method() != tauri::http::Method::GET
        || !request.body().is_empty()
    {
        responder.respond(empty_response(403));
        return;
    }
    let Some((attachment, workspace)) = parse_media_uri(request.uri()) else {
        responder.respond(empty_response(400));
        return;
    };
    if request.headers().get_all("range").iter().count() > 1
        || request
            .headers()
            .get("range")
            .is_some_and(|value| value.to_str().is_err())
    {
        responder.respond(empty_response(416));
        return;
    }
    let range = request
        .headers()
        .get("range")
        .and_then(|h| h.to_str().ok())
        .map(str::to_owned);
    tauri::async_runtime::spawn(async move {
        let host = app.state::<ManagedDaemonHost>();
        let Ok(_lease) = host.requests.media() else {
            responder.respond(empty_response(429));
            return;
        };
        let Ok(connection) = host.connection() else {
            responder.respond(empty_response(503));
            return;
        };
        match transport::media(connection, &attachment, &workspace, range.as_deref()).await {
            Ok(reply) if reply.status == 416 => {
                let mut builder = tauri::http::Response::builder()
                    .status(416)
                    .header("Cache-Control", "no-store");
                if let Some(range) = reply.content_range {
                    builder = builder.header("Content-Range", range);
                }
                responder.respond(
                    builder
                        .body(Vec::new())
                        .unwrap_or_else(|_| empty_response(416)),
                );
            }
            Ok(reply)
                if matches!(reply.status, 200 | 206)
                    && audio_type(reply.content_type.as_deref()) =>
            {
                let mut builder = tauri::http::Response::builder()
                    .status(reply.status)
                    .header("Cache-Control", "no-store")
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Type", reply.content_type.unwrap())
                    .header("Content-Length", reply.body.len().to_string());
                if let Some(range) = reply.content_range {
                    builder = builder.header("Content-Range", range);
                }
                if let Some(ranges) = reply.accept_ranges {
                    builder = builder.header("Accept-Ranges", ranges);
                }
                responder.respond(
                    builder
                        .body(reply.body)
                        .unwrap_or_else(|_| empty_response(502)),
                );
            }
            Ok(reply) if matches!(reply.status, 403 | 404 | 409 | 415) => {
                responder.respond(empty_response(reply.status))
            }
            _ => responder.respond(empty_response(502)),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    #[cfg(unix)]
    use std::thread;

    #[test]
    #[ignore = "spawned by native lifecycle tests"]
    fn fake_child() {
        // The write end stays open for as long as the owner lives, so there is no EOF.
        let mut frame = [0u8; 65];
        std::io::stdin().read_exact(&mut frame).unwrap();
        let digest: String = Sha256::digest(&frame[..64])
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        println!("\nSOLUM_MANAGED_READY {{\"version\":1,\"digest\":\"{digest}\",\"pid\":{},\"port\":43217}}",std::process::id());
        std::io::stdout().flush().unwrap();
        // The wish to end is a signal on Unix, and a line on Windows.
        #[cfg(windows)]
        assert_eq!(std::io::stdin().read(&mut [0u8; 16]).unwrap_or(0), 5);
        #[cfg(unix)]
        thread::sleep(Duration::from_secs(15));
    }
    fn child() -> (OwnedChild, ManagedHttpToken) {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.env_clear().args([
            "--exact",
            "managed_daemon::tests::fake_child",
            "--ignored",
            "--nocapture",
        ]);
        start_owned_authenticated_cancellable(
            &mut command,
            43217,
            Duration::from_secs(4),
            &AtomicBool::new(false),
            &mut |_| (),
        )
        .unwrap()
    }
    #[cfg(unix)]
    #[test]
    fn daemon_env_adds_only_valid_effective_identity() {
        use std::ffi::{OsStr, OsString};
        let home = Path::new("/Users/fixture");
        let work = home.join(".solum");
        for identity in [Some("fixture-user"), None, Some("bad/name"), Some("a\nb")] {
            let mut command = Command::new("/nonexistent-fixture");
            configure_daemon_env(&mut command, home, &work, 12345, identity).unwrap();
            let env: std::collections::BTreeMap<_, _> = command
                .get_envs()
                .filter_map(|(name, value)| value.map(|value| (name.to_owned(), value.to_owned())))
                .collect();
            assert_eq!(
                env.get(OsStr::new("HOME")),
                Some(&home.as_os_str().to_owned())
            );
            assert_eq!(
                env.get(OsStr::new("SOLUM_WORKSPACE_DIR")),
                Some(&work.as_os_str().to_owned())
            );
            assert_eq!(
                env.get(OsStr::new("SOLUM_PORT")),
                Some(&OsString::from("12345"))
            );
            assert_eq!(
                env.get(OsStr::new("SOLUM_HOST")),
                Some(&OsString::from("127.0.0.1"))
            );
            assert_eq!(env.get(OsStr::new("PATH")), managed_cli_path(home).as_ref());
            if identity == Some("fixture-user") {
                assert_eq!(
                    env.get(OsStr::new("USER")),
                    Some(&OsString::from("fixture-user"))
                );
                assert_eq!(
                    env.get(OsStr::new("LOGNAME")),
                    Some(&OsString::from("fixture-user"))
                );
                assert_eq!(env.len(), 7);
            } else {
                assert_eq!(env.len(), 5);
            }
        }
        assert!(!valid_username(""));
        assert!(!valid_username(&"a".repeat(256)));
    }

    #[test]
    fn passes_on_only_a_plain_address_of_ollama() {
        let read = |value: &str| ollama_host(Some(value.into()));
        for address in [
            "0.0.0.0",
            "192.0.2.4:11434",
            "http://studio.local:11434",
            "[::1]:11434",
            "studio",
            "3090box",
            "HTTPS://studio.local/",
            // Only a port, and all addresses of this computer.
            ":11434",
            "http://:11434",
            "::",
            "[::]",
            "[::]:11434",
            "::1",
            "fd00::7",
        ] {
            assert_eq!(read(address).as_deref(), Some(address));
        }
        assert_eq!(read(" 192.0.2.4 ").as_deref(), Some("192.0.2.4"));
        for refused in [
            "",
            "  ",
            "http://me:secret@studio.local",
            "a b",
            "a\nb",
            "ä.local",
            "http://",
            "http:///x",
            "ftp://studio.local",
            "studio:port",
            "studio:99999",
            "studio:+1",
            "a:b:c",
            "[::1",
            "[studio]:1",
            "[::1]11434",
            "::1:x",
            "192.0.2.4.5",
            "999.0.2.4",
            "studio.0x1",
            "stu|dio",
            "\"0.0.0.0\"",
            "studio?a=b",
        ] {
            assert_eq!(read(refused), None, "{refused}");
        }
        assert_eq!(read(&"a".repeat(256)), None);
        assert_eq!(ollama_host(None), None);
    }

    #[cfg(unix)]
    #[test]
    fn managed_cli_path_includes_known_install_locations() {
        let home = Path::new("/Users/test");
        let path = managed_cli_path(home).unwrap();
        let entries: Vec<_> = std::env::split_paths(&path).collect();
        for expected in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/Users/test/.local/bin",
            "/Users/test/.grok/bin",
            "/Users/test/.cargo/bin",
        ] {
            assert!(entries.contains(&PathBuf::from(expected)));
        }
        assert!(entries.iter().all(|entry| entry.is_absolute()));
    }

    #[cfg(unix)]
    #[test]
    fn staged_resources_and_workspace_reject_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let scratch = std::env::temp_dir().join(format!(
            "solum-managed-fixture-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&scratch).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(scratch.clone());
        let root = scratch.join("resources");
        let home = scratch.join("home");
        fs::create_dir_all(root.join("runtime/bin")).unwrap();
        fs::create_dir_all(root.join("daemon/daemon/dist")).unwrap();
        fs::create_dir(&home).unwrap();
        let node = root.join("runtime/bin/node");
        let entry = root.join("daemon/daemon/dist/server.js");
        fs::write(&node, b"fixture only").unwrap();
        fs::write(&entry, b"fixture only").unwrap();
        assert!(bundled_paths(&root).is_none());
        fs::set_permissions(&node, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(bundled_paths(&root).is_some());
        assert!(bundled_speech_path(&root).is_none());
        let mut command = Command::new(&node);
        command.env("SOLUM_SPEECH_HELPER", "/untrusted-fixture");
        configure_bundled_speech(&mut command, &root);
        assert!(command.get_envs().any(|(key, value)| key == "SOLUM_SPEECH_HELPER" && value.is_none()));
        let speech = root.join("speech/bin/solum-local-speech-file");
        fs::create_dir_all(speech.parent().unwrap()).unwrap();
        let mut header = [0u8; 32];
        header[0..4].copy_from_slice(&0xfeedfacf_u32.to_le_bytes());
        let cpu = if cfg!(target_arch = "aarch64") { 0x0100000c_u32 } else { 0x01000007_u32 };
        header[4..8].copy_from_slice(&cpu.to_le_bytes());
        header[12..16].copy_from_slice(&2_u32.to_le_bytes());
        fs::write(&speech, header).unwrap();
        #[cfg(target_os = "macos")]
        {
            let capture = root.join("capture/bin/solum-native-screen");
            command.env("SOLUM_CAPTURE_HELPER", "/untrusted-fixture");
            configure_bundled_capture(&mut command, &root);
            assert!(command.get_envs().any(|(key, value)| key == "SOLUM_CAPTURE_HELPER" && value.is_none()));
            fs::create_dir_all(capture.parent().unwrap()).unwrap();
            fs::write(&capture, header).unwrap();
            fs::set_permissions(&capture, fs::Permissions::from_mode(0o722)).unwrap();
            assert!(bundled_capture_path(&root).is_none());
            fs::set_permissions(&capture, fs::Permissions::from_mode(0o700)).unwrap();
            configure_bundled_capture(&mut command, &root);
            let canonical = capture.canonicalize().unwrap();
            assert!(command.get_envs().any(|(key, value)| key == "SOLUM_CAPTURE_HELPER" && value == Some(canonical.as_os_str())));
        }
        fs::set_permissions(&speech, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(bundled_speech_path(&root).is_none());
        fs::set_permissions(&speech, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(bundled_speech_path(&root), speech.canonicalize().ok());
        configure_bundled_speech(&mut command, &root);
        let canonical = speech.canonicalize().unwrap();
        assert!(command.get_envs().any(|(key, value)| key == "SOLUM_SPEECH_HELPER" && value == Some(canonical.as_os_str())));
        header[12..16].copy_from_slice(&8_u32.to_le_bytes()); // not a main executable
        fs::write(&speech, header).unwrap();
        assert!(bundled_speech_path(&root).is_none());
        fs::remove_file(&speech).unwrap();
        symlink(&node, &speech).unwrap();
        assert!(bundled_speech_path(&root).is_none());
        configure_bundled_speech(&mut command, &root);
        assert!(command.get_envs().any(|(key, value)| key == "SOLUM_SPEECH_HELPER" && value.is_none()));
        fs::remove_file(&entry).unwrap();
        symlink(&node, &entry).unwrap();
        assert!(bundled_paths(&root).is_none());
        assert_eq!(
            workspace(&home),
            Some(home.canonicalize().unwrap().join(".solum"))
        );
        symlink(&root, home.join(".solum")).unwrap();
        assert!(workspace(&home).is_none());
    }
    #[test]
    fn media_uri_is_narrow_and_not_a_proxy_url() {
        fn parse(value: &str) -> Option<(String, String)> {
            parse_media_uri(&value.parse().unwrap())
        }
        assert_eq!(
            parse("solum-media://localhost/attachments/id_1/audio?workspace=work-2"),
            Some(("id_1".into(), "work-2".into()))
        );
        for value in [
            "solum-media://localhost:1/attachments/id/audio?workspace=work",
            "solum-media://localhost/attachments/%2f/audio?workspace=work",
            "solum-media://localhost/attachments/id/audio?workspace=work&extra=x",
            "solum-media://other/attachments/id/audio?workspace=work",
            "http://localhost/attachments/id/audio?workspace=work",
        ] {
            assert!(parse(value).is_none(), "{value}");
        }
    }
    #[test]
    fn explicit_retry_admits_at_most_one_new_worker_after_failure() {
        let host = ManagedDaemonHost::default();
        assert!(host.beginning());
        assert_eq!(host.status().state, Status::Starting);
        assert!(!host.beginning());
        host.finished(Some(Reason::LaunchTimeout));
        assert_eq!(host.status().reason, Some(Reason::LaunchTimeout));
        assert!(host.beginning());
        assert!(!host.beginning());
        host.finished(Some(Reason::HealthUnavailable));
        assert!(host.close().is_none());
        assert!(!host.beginning());
    }

    fn step(step: StartStep, done: u64) -> StartProgress {
        StartProgress {
            step,
            done: Some(done),
            total: Some(100),
            percent: Some(done),
            bytes: None,
            quiet: None,
        }
    }
    fn waiting() -> Option<WaitingRestore> {
        Some(WaitingRestore {
            id: "ready-fixture".into(),
            created_at: "2026-12-01T09:30:00.000Z".into(),
        })
    }
    #[test]
    fn a_start_tells_its_step_and_a_restore_can_be_called_off_only_while_it_is_checked() {
        let host = ManagedDaemonHost::default();
        assert!(host.beginning());
        assert!(host.status().progress.is_none());
        host.advance(step(StartStep::Restore, 14), waiting);
        host.advance(step(StartStep::Restore, 15), || panic!("read once"));
        let status = host.status();
        let progress = status.progress.unwrap();
        assert_eq!((progress.step, progress.percent), ("restore", Some(15)));
        assert_eq!(status.restore.unwrap().id, "ready-fixture");
        // Another one than the window has shown.
        assert!(!host.call_off("ready-other"));
        assert!(!host.interrupted.load(Ordering::SeqCst));
        // The start in progress is ended and begins again by itself.
        assert!(!host.call_off("ready-fixture"));
        assert!(host.interrupted.load(Ordering::SeqCst));
        assert_eq!(host.begin_again().as_deref(), Some("ready-fixture"));
        assert!(!host.interrupted.load(Ordering::SeqCst));
        assert_eq!(host.begin_again(), None);
        // From here on it moves the workspace.
        host.advance(step(StartStep::Restore, 99), waiting);
        host.advance(step(StartStep::Exchange, 0), || panic!("not asked"));
        assert!(host.status().restore.is_none());
        assert!(!host.call_off("ready-fixture"));
        host.finished(Some(Reason::LaunchTimeout));
        host.left_over(None, waiting());
        let status = host.status();
        assert_eq!(status.progress.unwrap().step, "exchange");
        assert!(status.restore.is_some());
        // Now it needs a start of its own.
        assert!(host.call_off("ready-fixture"));
        assert!(host.beginning());
        let status = host.status();
        assert!(status.progress.is_none() && status.restore.is_none());
    }
    #[test]
    fn a_final_exit_wins_over_an_order_to_begin_again() {
        let host = ManagedDaemonHost::default();
        assert!(host.beginning());
        host.advance(step(StartStep::Restore, 1), waiting);
        assert!(!host.call_off("ready-fixture"));
        host.cancelled.store(true, Ordering::SeqCst);
        assert_eq!(host.begin_again(), None);
        host.finished(Some(Reason::StartupFailed));
        assert!(!host.beginning());
        assert!(host.close().is_none());
    }
    #[test]
    fn still_running_is_told_apart_from_ended_during_the_start() {
        let missing = || StartupError::Receipt(ReceiptError::MissingReceipt);
        for (error, last, reason) in [
            (
                StartupError::Exited,
                Some(StartStep::Lock),
                Reason::AlreadyRunning,
            ),
            (missing(), Some(StartStep::Lock), Reason::AlreadyRunning),
            (
                StartupError::Exited,
                Some(StartStep::Open),
                Reason::ChildExited,
            ),
            (StartupError::Exited, None, Reason::ChildExited),
            (missing(), None, Reason::LaunchRejected),
            (
                StartupError::Timeout,
                Some(StartStep::Lock),
                Reason::LaunchTimeout,
            ),
        ] {
            assert_eq!(launch_reason(error, last), reason);
        }
    }

    #[test]
    fn readiness_reason_distinguishes_coarse_stages() {
        use transport::{StartupHealthError as E, TransportError as T};
        for (error, reason) in [
            (T::ConnectFailed, Reason::HealthConnectUnavailable),
            (T::HandshakeFailed, Reason::HealthHandshakeUnavailable),
            (T::ProofSetupFailed, Reason::HealthProofSetupUnavailable),
            (T::PostProofClosed, Reason::HealthProvenStreamUnavailable),
            (T::PostProofTimedOut, Reason::HealthProvenStreamTimeout),
            (T::PostProofFailed, Reason::HealthProvenRequestFailed),
            (T::ProofFailed, Reason::HealthProofRejected),
            (T::InvalidResponse, Reason::HealthResponseInvalid),
        ] {
            assert_eq!(health_reason(E::Transport(error)), reason);
        }
    }

    #[test]
    fn retry_never_replaces_ready_owned_child() {
        let host = ManagedDaemonHost::default();
        let (owned, token) = child();
        let pid = owned.id();
        assert!(host.beginning());
        assert!(host.admit(
            owned,
            Connection {
                port: 43217,
                token: Arc::new(token)
            }
        ));
        host.finished(None);
        assert_eq!(host.status().state, Status::Ready);
        assert!(!host.beginning());
        assert_eq!(host.slot.lock().unwrap().child.as_ref().unwrap().id(), pid);
        assert!(host.close().is_some());
    }
    #[test]
    fn inert_host_closes_and_rejects_late_own_child() {
        let host = ManagedDaemonHost::default();
        assert!(host.close().is_none());
        let (candidate, token) = child();
        assert!(!host.admit(
            candidate,
            Connection {
                port: 43217,
                token: Arc::new(token)
            }
        ));
        assert!(host.close().is_none());
    }
    #[test]
    fn only_retained_child_and_admission_close() {
        let host = ManagedDaemonHost::default();
        let (original, token) = child();
        let pid = original.id();
        assert!(host.admit(
            original,
            Connection {
                port: 43217,
                token: Arc::new(token)
            }
        ));
        let (extra, token) = child();
        assert!(!host.admit(
            extra,
            Connection {
                port: 43217,
                token: Arc::new(token)
            }
        ));
        assert_eq!(host.slot.lock().unwrap().child.as_ref().unwrap().id(), pid);
        assert!(matches!(
            host.close(),
            Some(Ok(ShutdownOutcome::AfterTerm(_)))
        ));
        assert!(host.connection().is_err());
        assert!(host.close().is_none());
    }
    #[test]
    fn cancellation_is_window_bound_and_early_cancel_is_consumed() {
        let requests = Arc::new(Requests::default());
        let key = |window: &str| RequestKey {
            window: window.into(),
            id: "inert".into(),
        };
        requests.cancel(key("main"));
        assert!(requests.begin(key("main")).is_err());
        let (lease, reg) = requests.begin(key("quick-capture")).unwrap();
        requests.cancel(key("main"));
        let waiting = Abortable::new(std::future::pending::<()>(), reg);
        assert!(!waiting.is_aborted());
        requests.cancel(key("quick-capture"));
        assert!(waiting.is_aborted());
        drop(lease);
        requests.close();
        assert!(requests.begin(key("other")).is_err());
    }
    #[test]
    fn cancelled_start_never_spawns() {
        let mut command = Command::new("/nonexistent/fixture");
        let result = start_owned_authenticated_cancellable(
            &mut command,
            43217,
            Duration::from_secs(1),
            &AtomicBool::new(true),
            &mut |_| (),
        );
        assert!(matches!(
            result,
            Err(solum_managed_launch::StartupError::Cancelled)
        ));
    }
}

#[cfg(test)]
mod timeline_scope_tests {
    use super::*;
    /// timelineSearch.test.tsx holds what the timeline asks for against the same file.
    #[test]
    fn a_moment_is_found_only_in_captures_and_its_words_are_not_kept() {
        let list: serde_json::Value =
            serde_json::from_str(include_str!("../tests/timeline-search-requests.json")).unwrap();
        let request = |body: Option<String>| NativeRequest {
            request_id: "fixture".into(),
            method: "POST".into(),
            path: "/api/search/words".into(),
            body,
            workspace: Some("fixture".into()),
            confirmed: None,
        };
        let items = list.as_array().unwrap();
        assert!(!items.is_empty());
        for item in items {
            let word = |key: &str| item.get(key).and_then(|v| v.as_str()).unwrap();
            let mut ask = request(Some(word("body").into()));
            ask.method = word("method").into();
            ask.path = word("path").into();
            assert!(timeline_request(&ask));
            assert!(timeline_phase_allows(&ask, true, false, false, false));
            // Not while the window opens or closes.
            assert!(!timeline_phase_allows(&ask, false, true, false, false));
            assert!(!timeline_phase_allows(&ask, true, false, true, false));
            ask.workspace = None;
            assert!(!timeline_request(&ask));
        }
        for body in [
            r#"{"query":"x","save":false}"#,
            r#"{"type":"note","query":"x","save":false}"#,
            r#"{"type":"capture","query":"x","save":true}"#,
            r#"{"type":"capture","query":"x"}"#,
            r#"{"type":"capture","query":" ","save":false}"#,
            r#"{"type":"capture","query":"x","save":false,"limit":5000}"#,
            r#"{"type":"capture","query":["x"],"save":false}"#,
        ] {
            assert!(!timeline_request(&request(Some(body.into()))), "{body}");
        }
        assert!(!timeline_request(&request(None)));
        let long = format!(r#"{{"type":"capture","query":"{}","save":false}}"#, "x".repeat(8 * 1024));
        assert!(!timeline_request(&request(Some(long))));
        for path in [
            "/api/search",
            "/api/search/session",
            "/api/search/ask",
            "/api/searches",
            "/api/search?all=1",
        ] {
            let mut ask = request(Some(r#"{"type":"capture","query":"x","save":false}"#.into()));
            ask.path = path.into();
            assert!(!timeline_request(&ask), "{path}");
        }
    }
    #[test]
    fn timeline_canonical_routes_are_exact_workspace_confirmed_and_bounded() {
        let mut request = NativeRequest {
            request_id: "fixture".into(),
            method: "GET".into(),
            path: "/api/home/conversation".into(),
            body: None,
            workspace: Some("fixture".into()),
            confirmed: Some(true),
        };
        assert!(timeline_request(&request));
        request.confirmed = None;
        assert!(!timeline_request(&request));
        request.confirmed = Some(true);
        request.workspace = None;
        assert!(!timeline_request(&request));
        request.workspace = Some("fixture".into());
        for path in [
            "/api/home/conversation?last=50",
            "/api/home/conversation?last=50&from=1234",
            "/api/home/conversation?last=50&from=1234&more=50",
        ] {
            request.path = path.into();
            assert!(timeline_request(&request), "{path}");
        }
        for path in [
            "/api/home/conversation?other=1",
            "/api/home/conversation?",
            "/api/home/conversation?from=1",
            "/api/home/conversation?last=",
            "/api/home/conversation?last=x",
            "/api/home/conversation?last=1&last=2",
            "/api/home/conversation?last=1&more=2&from=3",
            "/api/home/conversation?last=1&other=1",
        ] {
            request.path = path.into();
            assert!(!timeline_request(&request), "{path}");
        }
        request.path = "/api/home/models".into();
        assert!(timeline_request(&request));
        request.path = "/api/home/models?refresh=1".into();
        assert!(!timeline_request(&request));
        request.path = "/api/home/models".into();
        request.confirmed = None;
        assert!(!timeline_request(&request));
        request.confirmed = Some(true);
        request.body = Some("{}".into());
        assert!(!timeline_request(&request));
        request.method = "PATCH".into();
        request.path = "/api/home/draft".into();
        request.body = Some(
            r#"{"value":"fixture","onDevice":true,"attachmentIds":[],"expectedRevision":0}"#.into(),
        );
        assert!(timeline_request(&request));
        request.body = Some(
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"modelId":"auto"}"#.into(),
        );
        assert!(timeline_request(&request));
        request.body = Some(
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"modelId":null}"#.into(),
        );
        assert!(timeline_request(&request));
        for value in ["low", "medium", "high", "xhigh", "max"] {
            request.body=Some(format!(r#"{{"value":"fixture","onDevice":true,"expectedRevision":0,"modelId":"auto","effort":"{value}"}}"#));
            assert!(timeline_request(&request));
        }
        request.body=Some(r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"modelId":null,"effort":null}"#.into());
        assert!(timeline_request(&request));
        for bad in [
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"modelId":5}"#,
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"modelId":{"id":"auto"}}"#,
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"modelId":""}"#,
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"selection":{"modelId":"auto"}}"#,
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"effort":"ultra"}"#,
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"effort":1}"#,
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"effort":{}}"#,
        ] {
            request.body = Some(bad.into());
            assert!(!timeline_request(&request));
        }
        request.body = Some(
            r#"{"value":"fixture","onDevice":true,"expectedRevision":0,"workspaceKey":"other"}"#
                .into(),
        );
        assert!(!timeline_request(&request));
        request.method = "POST".into();
        request.path = "/api/home/ask".into();
        request.body = Some(
            r#"{"message":"fixture","onDevice":true,"attachmentIds":[],"expectedRevision":1}"#
                .into(),
        );
        assert!(timeline_request(&request));
        request.body = Some(r#"{"message":"fixture","onDevice":true,"attachmentIds":[],"expectedRevision":1,"quick":true}"#.into());
        assert!(timeline_request(&request));
        request.body = Some(r#"{"message":"fixture","onDevice":true,"attachmentIds":[],"expectedRevision":1}"#.into());
        for invalid in ["null", "6", "\"ultra\"", "{}"]{
            request.body=Some(format!(r#"{{"message":"fixture","onDevice":true,"attachmentIds":[],"expectedRevision":1,"effort":{invalid}}}"#));
            assert!(!timeline_request(&request));
        }
        for bad in [r#""conversationId":"wrong""#, r#""localSearchSessionId":"wrong""#, r#""web":true"#, r#""tools":"""#, r#""toolsGrant":1"#, r#""privateMode":"yes""#, r#""quick":"yes""#] {
            request.body=Some(format!(r#"{{"message":"fixture","onDevice":true,"attachmentIds":[],"expectedRevision":1,{bad}}}"#));
            assert!(!timeline_request(&request), "{bad}");
        }
        request.path = "/api/home/moment".into();
        request.body = Some(r#"{"id":"12345678-1234-4234-8234-123456789abc"}"#.into());
        assert!(timeline_request(&request));
        for bad in [r#"{"id":"../settings"}"#, r#"{"id":"a","all":true}"#, "{}"] {
            request.body = Some(bad.into());
            assert!(!timeline_request(&request));
        }
        for marked in [
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0.5,"width":1,"height":0.25}}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0.5,"width":1,"height":0.25},"picture":"/9j/4AAQ+w=="}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0.5,"width":1,"height":0.25},"picture":"/9j/4AAQ+w==","whole":"/9j/4AAQ+w=="}"#,
        ] {
            request.body = Some(marked.into());
            assert!(timeline_request(&request));
        }
        for bad in [
            r#"{"region":{"x":0,"y":0,"width":1,"height":1}}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":null}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1}}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1.5,"height":1}}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1,"height":1,"text":"other"}}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","picture":"/9j/"}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1,"height":1},"picture":"../settings"}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1,"height":1},"picture":5}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1,"height":1},"whole":"/9j/"}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1,"height":1},"picture":"/9j/","whole":"../settings"}"#,
            r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1,"height":1},"path":"/tmp"}"#,
        ] {
            request.body = Some(bad.into());
            assert!(!timeline_request(&request));
        }
        let marked = |size: usize| format!(r#"{{"id":"12345678-1234-4234-8234-123456789abc","region":{{"x":0,"y":0,"width":1,"height":1}},"picture":"{0}","whole":"{0}"}}"#, "A".repeat(size));
        // 1.5 MB in Base64 is what solumd still takes of each of the two.
        request.body = Some(marked(1_500_000_usize.div_ceil(3) * 4));
        assert!(timeline_request(&request));
        request.body = Some(marked(2 * 1024 * 1024));
        assert!(!timeline_request(&request));
        // The others keep their smaller limit.
        request.path = "/api/home/cancel".into();
        request.body = Some(r#"{"id":"12345678-1234-4234-8234-123456789abc","region":{"x":0,"y":0,"width":1,"height":1}}"#.into());
        assert!(!timeline_request(&request));
        request.path = "/api/home/ask".into();
        request.body = Some(format!(r#"{{"message":"fixture","attachmentIds":[],"expectedRevision":1{}}}"#, " ".repeat(128 * 1024)));
        assert!(!timeline_request(&request));
        request.path = "/api/home/reset".into();
        assert!(!timeline_request(&request));
        request.path = "/api/chat".into();
        assert!(!timeline_request(&request));
        request.path = "/api/search/session".into();
        assert!(!timeline_request(&request));
        request.path = "/api/home/calls/12345678-1234-4234-8234-123456789abc".into();
        request.body = Some(r#"{"approved":true}"#.into());
        assert!(timeline_request(&request));
        request.method = "DELETE".into();
        request.body = None;
        assert!(timeline_request(&request));
        request.path.push_str("/other");
        assert!(!timeline_request(&request));
    }
    #[test]
    fn timeline_answers_the_picture_question_and_reads_only_the_picture_of_that_question() {
        const ID: &str = "12345678-1234-4234-8234-123456789abc";
        let mut request = NativeRequest {
            request_id: "fixture".into(),
            method: "POST".into(),
            path: format!("/api/home/calls/{ID}"),
            body: Some(r#"{"approved":true}"#.into()),
            workspace: Some("fixture".into()),
            confirmed: Some(true),
        };
        // The five answers of the picture question, and only those.
        for choice in ["always", "this_time", "text_only", "local_only", "never"] {
            request.body = Some(format!(r#"{{"approved":true,"pictureChoice":"{choice}"}}"#));
            assert!(timeline_request(&request), "{choice}");
        }
        for bad in [
            r#"{"approved":true,"pictureChoice":""}"#,
            r#"{"approved":true,"pictureChoice":"yes"}"#,
            r#"{"approved":true,"pictureChoice":"ask"}"#,
            r#"{"approved":true,"pictureChoice":"always "}"#,
            r#"{"approved":true,"pictureChoice":1}"#,
            r#"{"approved":true,"pictureChoice":null}"#,
            r#"{"approved":true,"pictureChoice":"always","other":true}"#,
            r#"{"pictureChoice":"always"}"#,
        ] {
            request.body = Some(bad.into());
            assert!(!timeline_request(&request), "{bad}");
        }
        // The picture of the open question: a read only, with no body, no query, and the question's own id.
        request.method = "GET".into();
        request.path = format!("/api/home/calls/{ID}/picture");
        request.body = None;
        assert!(timeline_request(&request));
        request.body = Some("{}".into());
        assert!(!timeline_request(&request));
        request.body = None;
        request.confirmed = None;
        assert!(!timeline_request(&request));
        request.confirmed = Some(true);
        request.workspace = None;
        assert!(!timeline_request(&request));
        request.workspace = Some("fixture".into());
        for path in [
            format!("/api/home/calls/{ID}/picture?x=1"),
            "/api/home/calls/../picture".to_owned(),
            "/api/home/calls/abc/picture".to_owned(),
            format!("/api/home/calls/{ID}/picture/other"),
            format!("/api/home/calls/{ID}"),
            "/api/attachments/12345678-1234-4234-8234-123456789abc/image".to_owned(),
        ] {
            request.path = path.clone();
            assert!(!timeline_request(&request), "{path}");
        }
        request.path = format!("/api/home/calls/{ID}/picture");
        for method in ["POST", "DELETE", "PATCH", "PUT"] {
            request.method = method.into();
            request.body = if method == "DELETE" { None } else { Some("{}".into()) };
            assert!(!timeline_request(&request), "{method}");
        }
    }
    #[test]
    fn timeline_reaches_one_waiting_message_and_the_text_of_one_turn() {
        const ID: &str = "12345678-1234-4234-8234-123456789abc";
        let ask = |method: &str, path: String, body: Option<&str>| {
            timeline_request(&NativeRequest {
                request_id: "fixture".into(),
                method: method.into(),
                path,
                body: body.map(str::to_owned),
                workspace: Some("fixture".into()),
                confirmed: Some(true),
            })
        };
        let next = format!("/api/home/next/{ID}");
        let changed = r#"{"message":"fixture","expectedRevision":1}"#;
        assert!(ask("PUT", next.clone(), Some(changed)));
        for bad in [
            r#"{"message":" ","expectedRevision":1}"#,
            r#"{"message":"fixture"}"#,
            r#"{"message":"fixture","expectedRevision":1,"onDevice":false}"#,
            "{}",
        ] {
            assert!(!ask("PUT", next.clone(), Some(bad)), "{bad}");
        }
        assert!(ask("DELETE", next.clone(), None));
        assert!(!ask("DELETE", next.clone(), Some("{}")));
        assert!(!ask("GET", next.clone(), None));
        assert!(!ask("POST", next.clone(), Some("{}")));
        assert!(ask("POST", format!("{next}/send"), Some("{}")));
        assert!(!ask(
            "POST",
            format!("{next}/send"),
            Some(r#"{"onDevice":false}"#)
        ));
        assert!(!ask("DELETE", format!("{next}/send"), None));
        assert!(!ask("PUT", "/api/home/next/other".into(), Some(changed)));
        assert!(ask(
            "GET",
            format!("/api/home/live?turn={ID}&after=0"),
            None
        ));
        for bad in [
            "turn=other&after=0".to_owned(),
            format!("turn={ID}"),
            format!("turn={ID}&after="),
            format!("turn={ID}&after=-1"),
            format!("turn={ID}&after=1&all=1"),
            format!("after=1&turn={ID}"),
        ] {
            assert!(!ask("GET", format!("/api/home/live?{bad}"), None), "{bad}");
        }
        assert!(!ask("GET", "/api/home/live".into(), None));
        assert!(!ask(
            "POST",
            format!("/api/home/live?turn={ID}&after=0"),
            Some("{}")
        ));
    }
    #[test]
    fn closing_overlay_cannot_send_or_decide_even_if_hide_is_in_flight() {
        let mut request = NativeRequest {
            request_id: "fixture".into(),
            method: "POST".into(),
            path: "/api/home/ask".into(),
            body: None,
            workspace: Some("fixture".into()),
            confirmed: Some(true),
        };
        assert!(!timeline_phase_allows(&request, true, false, true, false));
        assert!(!timeline_phase_allows(&request, false, true, false, false));
        assert!(timeline_phase_allows(&request, true, false, false, false));
        request.path = "/api/home/calls/12345678-1234-4234-8234-123456789abc".into();
        assert!(!timeline_phase_allows(&request, false, false, true, false));
        request.method = "GET".into();
        request.path = "/api/timeline/context".into();
        assert!(!timeline_phase_allows(&request, false, false, true, false));
        assert!(!timeline_phase_allows(&request, false, false, false, false));
        assert!(timeline_phase_allows(&request, false, true, false, false));
        request.method = "PATCH".into();
        request.path = "/api/home/draft".into();
        assert!(timeline_phase_allows(&request, false, false, true, false));
        assert!(!timeline_phase_allows(&request, false, true, false, false));
    }
    #[test]
    fn a_picture_of_the_screen_is_taken_before_the_window_shows_and_let_go_of_while_it_closes() {
        let ask = |method: &str, path: &str, body: Option<&str>| NativeRequest {
            request_id: "fixture".into(),
            method: method.into(),
            path: path.into(),
            body: body.map(str::to_owned),
            workspace: Some("fixture".into()),
            confirmed: Some(true),
        };
        let take = ask("POST", SCREEN_PICTURE, Some(r#"{"ask":false,"at":{"x":-720.5,"y":450}}"#));
        assert!(timeline_request(&take));
        assert!(timeline_phase_allows(&take, true, true, false, true));
        // Not for the Timeline or Quick Ask, which show something else, and no other question either.
        assert!(!timeline_phase_allows(&take, true, true, false, false));
        let moment = ask("POST", "/api/home/moment", None);
        assert!(!timeline_phase_allows(&moment, true, true, false, true));
        assert!(!timeline_phase_allows(&take, false, false, false, true));
        assert!(!timeline_phase_allows(&take, true, false, true, true));
        let drop = ask("DELETE", "/api/capture/freeze/12345678-1234-4234-8234-123456789abc", None);
        assert!(timeline_request(&drop));
        assert!(timeline_phase_allows(&drop, false, false, true, true));
        for bad in [
            r#"{}"#,
            r#"{"ask":1}"#,
            r#"{"ask":false,"at":null}"#,
            r#"{"ask":false,"at":{"x":1}}"#,
            r#"{"ask":false,"at":{"x":1,"y":"2"}}"#,
            r#"{"ask":false,"at":{"x":1,"y":2,"z":3}}"#,
            r#"{"ask":false,"at":{"x":1,"y":2},"all":true}"#,
            r#"{"at":{"x":1,"y":2}}"#,
        ] {
            assert!(!timeline_request(&ask("POST", SCREEN_PICTURE, Some(bad))), "{bad}");
        }
        for path in ["/api/capture/freeze", "/api/capture/freeze/all", "/api/capture/freeze/../x"] {
            assert!(!timeline_request(&ask("DELETE", path, None)), "{path}");
        }
    }
    #[test]
    fn overlay_may_note_a_fault_without_a_message_in_every_phase() {
        let note = |body: &str| NativeRequest {
            request_id: "fixture".into(),
            method: "POST".into(),
            path: "/api/recovery/errors".into(),
            body: Some(body.into()),
            workspace: None,
            confirmed: Some(true),
        };
        let good = r#"{"kind":"TypeError","place":"index-A1b_2.js:1:234"}"#;
        for (visible, preparing, closing) in [
            (true, false, false),
            (false, true, false),
            (false, false, true),
        ] {
            assert!(timeline_phase_allows(
                &note(good),
                visible,
                preparing,
                closing,
                false
            ));
        }
        assert!(timeline_request(&note(good)));
        for bad in [
            r#"{"kind":"TypeError"}"#,
            r#"{"kind":"TypeError","place":"a.js:1:2","message":"fixture"}"#,
            r#"{"kind":"TypeError","place":"some words"}"#,
            r#"{"kind":"","place":"a.js:1:2"}"#,
        ] {
            assert!(!timeline_request(&note(bad)), "{bad}");
        }
        let mut request = note(good);
        request.confirmed = None;
        assert!(!timeline_request(&request));
        request = note(good);
        request.workspace = Some("fixture".into());
        assert!(!timeline_request(&request));
        request = note(good);
        request.method = "DELETE".into();
        assert!(!timeline_request(&request));
    }
    /// overlayRequests.test.tsx holds what the window asks for against the same file.
    #[test]
    fn everything_that_the_overlay_asks_for_is_let_through_and_no_more_of_it() {
        let list: serde_json::Value =
            serde_json::from_str(include_str!("../tests/overlay-requests.json")).unwrap();
        let list = list.as_array().unwrap();
        assert!(list.len() > 8);
        for item in list {
            let word = |key: &str| item.get(key).and_then(|v| v.as_str());
            let path = word("path").unwrap();
            let ask = |body: Option<String>, workspace: bool| {
                timeline_request(&NativeRequest {
                    request_id: "fixture".into(),
                    method: word("method").unwrap().into(),
                    path: path.into(),
                    body,
                    workspace: workspace.then(|| "fixture".into()),
                    confirmed: item.get("confirmed").and_then(|v| v.as_bool()),
                })
            };
            let context = path == "/api/timeline/context";
            let body = word("body").map(str::to_owned);
            assert!(ask(body.clone(), !context), "{path}");
            assert!(!ask(body.clone(), context), "{path}");
            let more = match &body {
                Some(body) => body.replacen('{', r#"{"workspaceKey":"other","#, 1),
                None => "{}".into(),
            };
            assert!(!ask(Some(more), !context), "{path}");
        }
    }
    #[test]
    fn a_question_about_the_screen_reaches_the_speech_helper_only_with_its_two_fields() {
        let ask = |method: &str, path: &str, body: Option<&str>, confirmed: Option<bool>, workspace: Option<&str>| {
            timeline_request(&NativeRequest {
                request_id: "fixture".into(),
                method: method.into(),
                path: path.into(),
                body: body.map(str::to_owned),
                workspace: workspace.map(str::to_owned),
                confirmed,
            })
        };
        let ws = Some("fixture");
        // Whether this Mac knows a language: one field only.
        assert!(ask("POST", "/api/speech/language", Some(r#"{"language":"ko-KR"}"#), Some(true), ws));
        assert!(ask("POST", "/api/speech/language", Some(r#"{"language":"auto"}"#), Some(true), ws));
        for bad in [
            r#"{"language":"ko"}"#,
            r#"{"language":"automatic"}"#,
            r#"{"language":"KO-kr"}"#,
            r#"{"language":"ko-KRx"}"#,
            r#"{"language":"ko-KR","extra":1}"#,
            r#"{"language":7}"#,
            r#"{}"#,
        ] {
            assert!(!ask("POST", "/api/speech/language", Some(bad), Some(true), ws), "{bad}");
        }
        assert!(!ask("POST", "/api/speech/language", Some(r#"{"language":"ko-KR"}"#), None, ws));
        assert!(!ask("POST", "/api/speech/language", Some(r#"{"language":"ko-KR"}"#), Some(true), None));
        assert!(!ask("GET", "/api/speech/language", Some(r#"{"language":"ko-KR"}"#), Some(true), ws));
        // One sound: its language and Base64 only.
        let sound = r#"{"language":"ko-KR","wavBase64":"UklGRg=="}"#;
        assert!(ask("POST", "/api/speech", Some(sound), Some(true), ws));
        assert!(ask("POST", "/api/speech", Some(r#"{"language":"auto","wavBase64":"UklGRg=="}"#), Some(true), ws));
        for bad in [
            r#"{"language":"ko-KR"}"#,
            r#"{"wavBase64":"UklGRg=="}"#,
            r#"{"language":"ko-KR","wavBase64":""}"#,
            r#"{"language":"ko-KR","wavBase64":"Ukl GRg=="}"#,
            r#"{"language":"ko-KR","wavBase64":"UklGRg==","extra":1}"#,
        ] {
            assert!(!ask("POST", "/api/speech", Some(bad), Some(true), ws), "{bad}");
        }
        assert!(!ask("POST", "/api/speech", Some(sound), Some(true), None));
        assert!(!ask("POST", "/api/speech", Some(sound), None, ws));
        let too_big = format!(r#"{{"language":"ko-KR","wavBase64":"{}"}}"#, "A".repeat(SPOKEN_REQUEST_BYTES));
        assert!(!ask("POST", "/api/speech", Some(&too_big), Some(true), ws));
        // The other paths of the app keep their own rules: the speech helper is not a way into anything else.
        assert!(!ask("GET", "/api/speech", None, None, ws));
        assert!(!ask("POST", "/api/speech/setup", None, Some(true), ws));
    }
    #[test]
    fn a_file_for_a_question_goes_into_no_record_and_only_what_was_read_in_it_comes_back() {
        const ID: &str = "12345678-1234-4234-8234-123456789abc";
        let ask = |method: &str, path: &str, body: Option<&str>, confirmed: Option<bool>, workspace: Option<&str>| {
            timeline_request(&NativeRequest {
                request_id: "fixture".into(),
                method: method.into(),
                path: path.into(),
                body: body.map(str::to_owned),
                workspace: workspace.map(str::to_owned),
                confirmed,
            })
        };
        let ws = Some("fixture");
        let file = r#"{"name":"A.pdf","mimeType":"","kind":"file","contentBase64":"JVBERg=="}"#;
        assert!(ask("POST", "/api/upload", Some(file), None, ws));
        // Nothing is in it.
        assert!(ask("POST", "/api/upload", Some(&file.replace("JVBERg==", "")), None, ws));
        for bad in [
            file.replace('{', r#"{"recordId":"fixture","#),
            file.replace('{', r#"{"incognito":"fixture","#),
            file.replace(r#""kind":"file""#, r#""kind":"audio""#),
            file.replace(r#""kind":"file","#, ""),
            file.replace("JVBERg==", "JVBE Rg=="),
            file.replace(r#""A.pdf""#, "7"),
        ] {
            assert!(!ask("POST", "/api/upload", Some(&bad), None, ws), "{bad}");
        }
        let too_big = file.replace("JVBERg==", &"A".repeat(transport::BODY_LIMIT));
        assert!(!ask("POST", "/api/upload", Some(&too_big), None, ws));
        assert!(!ask("POST", "/api/upload", Some(file), Some(true), ws));
        assert!(!ask("POST", "/api/upload", Some(file), None, None));
        assert!(!ask("DELETE", &format!("/api/upload/{ID}"), None, None, ws));

        // A large one comes in pieces, and the id of those stands in place of its bytes.
        let (begin, piece, whole) = (r#"{"name":"A.mov","bytes":90000000}"#, r#"{"offset":8388608,"contentBase64":"AA=="}"#, format!("/api/upload/pieces/{ID}"));
        assert!(ask("POST", "/api/upload/pieces", Some(begin), None, ws));
        assert!(ask("POST", &whole, Some(piece), None, ws));
        assert!(ask("DELETE", &whole, None, None, ws));
        assert!(ask("POST", "/api/upload", Some(&file.replace(r#""contentBase64":"JVBERg==""#, &format!(r#""pieces":"{ID}""#))), None, ws));
        for (path, bad) in [
            ("/api/upload/pieces", r#"{"name":"A.mov","bytes":-1}"#),
            ("/api/upload/pieces", r#"{"name":"A.mov","bytes":"9"}"#),
            ("/api/upload/pieces", r#"{"name":"A.mov","bytes":9,"incognito":"fixture"}"#),
            (whole.as_str(), r#"{"offset":0.5,"contentBase64":"AA=="}"#),
            (whole.as_str(), r#"{"offset":0,"contentBase64":"A A="}"#),
            (whole.as_str(), r#"{"offset":0}"#),
            ("/api/upload/pieces/other", piece),
            ("/api/upload/pieces-of", begin),
            ("/api/upload", r#"{"name":"A.mov","mimeType":"","kind":"file","pieces":"../A.mov"}"#),
        ] {
            assert!(!ask("POST", path, Some(bad), None, ws), "{path} {bad}");
        }
        assert!(!ask("GET", &whole, None, None, ws));
        assert!(!ask("POST", "/api/upload/pieces", Some(begin), Some(true), ws));
        assert!(!ask("POST", "/api/upload/pieces", Some(begin), None, None));

        let of = |what: &str| format!("/api/attachments/{ID}/{what}");
        for what in ["reading", "text", "image"] {
            assert!(ask("GET", &of(what), None, None, ws), "{what}");
            assert!(!ask("GET", &of(what), None, None, None), "{what}");
            assert!(!ask("GET", &format!("/api/attachments/other/{what}"), None, None, ws), "{what}");
        }
        assert!(ask("DELETE", &of("reading"), None, None, ws));
        assert!(ask("POST", &of("reading"), Some(r#"{"language":"auto"}"#), None, ws));
        for bad in [r#"{"language":"ko"}"#, r#"{"language":"ko-KR","path":"/etc"}"#, "[]"] {
            assert!(!ask("POST", &of("reading"), Some(bad), None, ws), "{bad}");
        }
        assert!(!ask("GET", &of("audio"), None, None, ws));
        assert!(!ask("DELETE", &of("text"), None, None, ws));
        assert!(!ask("DELETE", &format!("/api/attachments/{ID}"), None, None, ws));
        assert!(!ask("GET", &of("text/more"), None, None, ws));
    }
    #[test]
    fn overlay_takes_back_what_an_answer_did_and_reaches_nothing_else_of_a_record() {
        const ID: &str = "12345678-1234-4234-8234-123456789abc";
        let ask = |method: &str, path: String, body: Option<String>, confirmed: Option<bool>| {
            timeline_request(&NativeRequest {
                request_id: "fixture".into(),
                method: method.into(),
                path,
                body,
                workspace: Some("fixture".into()),
                confirmed,
            })
        };
        let receipt = format!(r#"{{"receipt":"{ID}"}}"#);
        let undo = format!("/api/records/{ID}/saved-note/undo");
        assert!(ask("POST", undo.clone(), Some(receipt.clone()), None));
        for body in [None, Some("{}".into()), Some(r#"{"receipt":"other"}"#.into())] {
            assert!(!ask("POST", undo.clone(), body, None));
        }
        assert!(!ask("POST", undo.clone(), Some(receipt.clone()), Some(true)));
        for (method, path) in [
            ("GET", format!("/api/records/{ID}")),
            ("DELETE", format!("/api/records/{ID}")),
            ("PATCH", format!("/api/records/{ID}")),
            ("GET", format!("/api/records/{ID}/history")),
            ("GET", format!("/api/records/{ID}/saved-note")),
            ("GET", format!("/api/records/{ID}/saved-note?receipt={ID}&all=1")),
            ("GET", format!("/api/records/{ID}/changes/{ID}/undo")),
            ("POST", format!("/api/records/{ID}/changes/{ID}")),
            ("POST", format!("/api/records/{ID}/todos/undo")),
            ("GET", "/api/harness/versions".into()),
            ("GET", "/api/harness/versions?ids=7&scope=chat".into()),
            ("GET", "/api/harness/versions?ids=".into()),
            ("POST", "/api/harness/versions/7/restore".into()),
        ] {
            let body = (method != "GET").then(|| receipt.clone());
            assert!(!ask(method, path.clone(), body, None), "{method} {path}");
        }
        for covers in [r#""all""#, "true", "null"] {
            let body = format!(r#"{{"approved":true,"always":true,"covers":{covers}}}"#);
            assert!(!ask("POST", format!("/api/home/calls/{ID}"), Some(body), Some(true)), "{covers}");
        }
    }
    #[test]
    fn an_empty_timeline_can_switch_the_capture_on_and_nothing_else_of_it() {
        let asks = |method: &str, path: &str, body: Option<&str>, confirmed: Option<bool>| {
            timeline_request(&NativeRequest {
                request_id: "fixture".into(),
                method: method.into(),
                path: path.into(),
                body: body.map(Into::into),
                workspace: Some("fixture".into()),
                confirmed,
            })
        };
        let yes = Some(true);
        assert!(asks("GET", "/api/capture", None, None));
        assert!(asks("PATCH", "/api/capture", Some(r#"{"on":true}"#), yes));
        assert!(asks("POST", "/api/capture/permission", Some(r#"{"ask":true}"#), yes));
        assert!(asks("POST", "/api/capture/permission", Some(r#"{"ask":false}"#), yes));
        for (method, path, body, confirmed) in [
            ("PATCH", "/api/capture", Some(r#"{"on":true}"#), None),
            ("PATCH", "/api/capture", Some(r#"{"on":false}"#), yes),
            ("PATCH", "/api/capture", Some(r#"{"paused":false}"#), yes),
            ("PATCH", "/api/capture", Some(r#"{"on":true,"paused":false}"#), yes),
            ("POST", "/api/capture/permission", None, yes),
            ("GET", "/api/capture/permission", None, None),
            ("DELETE", "/api/capture", None, yes),
        ] {
            assert!(!asks(method, path, body, confirmed), "{method} {path} {body:?}");
        }
    }
    #[test]
    fn timeline_has_only_history_reads() {
        let read = |path: &str, workspace: bool| NativeRequest {
            request_id: "fixture".into(),
            method: "GET".into(),
            path: path.into(),
            body: None,
            workspace: workspace.then(|| "fixture".into()),
            confirmed: None,
        };
        for path in [
            "/api/timeline",
            "/api/timeline?around=2026-01-01",
            "/api/timeline/lines?at=2026-01-01",
            "/api/timeline/overview?around=2026-01-01&span=4400000",
            "/api/timeline/picture/12345678-1234-4234-8234-123456789abc",
        ] {
            assert!(timeline_request(&read(path, true)), "{path}")
        }
        assert!(timeline_request(&read("/api/timeline/context", false)));
        for path in [
            "/api/bootstrap",
            "/api/settings",
            "/api/attachments/12345678-1234-4234-8234-123456789abc/audio",
            "/api/timeline/context?ignored=1",
            "/api/timeline/picture/../settings",
            "/api/mcp/servers?all=1",
            "/api/mcp/servers/12345678-1234-4234-8234-123456789abc",
            "/api/timeline/picture/abc",
        ] {
            assert!(!timeline_request(&read(path, true)), "{path}")
        }
        assert!(!timeline_request(&read("/api/timeline", false)));
        let mut mutation = read("/api/timeline", true);
        mutation.method = "POST".into();
        assert!(!timeline_request(&mutation));
    }
}
