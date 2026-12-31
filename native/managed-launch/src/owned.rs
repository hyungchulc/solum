//! Bounded startup and direct-child shutdown on Unix (macOS/Linux); no app or daemon command selection.
use crate::{
    CaptureWriterKey, LaunchChallenge, ManagedHttpToken, ReceiptError, ReceiptState, StartProgress,
};
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read, Write},
    net::Shutdown,
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::{net::UnixStream, process::CommandExt},
    },
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const CHUNK: usize = 8192;
const STDERR_LIMIT: usize = 64 * 1024;
const TICK: Duration = Duration::from_millis(5);
/// How often a stream is read in a row before the other one has its turn.
const TURN: usize = 64;
const MAX_GRACE: Duration = Duration::from_secs(30);
/// For a start that is called off. It has nothing to finish.
const CANCEL_GRACE: Duration = Duration::from_millis(500);
/// The longest silence that a step can ask for.
const MAX_QUIET: Duration = Duration::from_secs(30 * 60);

/// Errors contain no child output, command arguments, paths or launch challenge.
#[derive(Debug, PartialEq, Eq)]
pub enum StartupError {
    InvalidExpectation,
    Random,
    Spawn,
    Pipe,
    Receipt(ReceiptError),
    StderrLimit,
    Exited,
    Timeout,
    Cancelled,
    Drain,
}

/// Sanitized outcome of an explicit direct-child shutdown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShutdownOutcome {
    AlreadyExited(ExitStatus),
    /// The child exited after SIGTERM was sent, before force fallback.
    AfterTerm(ExitStatus),
    /// The grace period expired and the force/reap fallback completed. The
    /// child may have exited on its own just as that fallback began.
    ForceFallback(ExitStatus),
}

/// No child output, paths, command arguments or launch challenge in errors.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShutdownError {
    InvalidGrace,
    Wait,
    Signal,
    Force,
}

/// Exact private inherited stream, key and generation. No serializer,
/// clone or public HTTP use. Owner keeps a separate shutdown handle even
/// after taking this once, so child shutdown invalidates the same stream.
#[derive(Clone)]
pub struct CaptureWriterLiveness(Arc<AtomicBool>);
impl CaptureWriterLiveness {
    pub fn is_live(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
}
pub struct OwnedCaptureWriterChannel {
    stream: UnixStream,
    key: CaptureWriterKey,
    launch_digest: String,
    live: Arc<AtomicBool>,
}
impl OwnedCaptureWriterChannel {
    pub fn launch_digest(&self) -> &str {
        &self.launch_digest
    }
    pub fn into_parts(self) -> (UnixStream, CaptureWriterKey, String, CaptureWriterLiveness) {
        (
            self.stream,
            self.key,
            self.launch_digest,
            CaptureWriterLiveness(self.live),
        )
    }
}
struct WriterRevocation {
    stream: UnixStream,
    live: Arc<AtomicBool>,
}
impl Drop for WriterRevocation {
    fn drop(&mut self) {
        self.live.store(false, Ordering::Release);
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

/// Owns exactly the child spawned for this attempt. Dropping it directly
/// force-terminates/reaps that child and stops its pipe readers. It does not
/// signal process groups or unrelated processes.
pub struct OwnedChild {
    child: Child,
    /// The write end of the child's stdin. It stays open for as long as this
    /// process lives, so its end tells the child that its owner is gone, also
    /// after a crash or SIGKILL. Nothing is written after the challenge. Only
    /// this process has the write end, so nothing that the child starts can
    /// keep it open.
    lifeline: Option<ChildStdin>,
    stop: Arc<AtomicBool>,
    drain: Option<JoinHandle<()>>,
    writer: Option<OwnedCaptureWriterChannel>,
    writer_revocation: Option<WriterRevocation>,
}

impl OwnedChild {
    pub fn id(&self) -> u32 {
        self.child.id()
    }

    /// A receipt was observed at startup; liveness is only a point-in-time check.
    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let result = self.child.try_wait();
        if !matches!(result, Ok(None)) {
            self.revoke_writer();
        }
        result
    }
    /// After authenticated readiness and native owner admission only. Not
    /// exposed to renderer; extracting twice fails, child retains revoker.
    pub fn take_capture_writer_channel(&mut self) -> Option<OwnedCaptureWriterChannel> {
        if !matches!(self.try_wait(), Ok(None)) {
            return None;
        }
        self.writer.take()
    }
    fn revoke_writer(&mut self) {
        self.writer_revocation.take();
        self.writer.take();
    }

    /// Force-stop and reap only this child.
    pub fn terminate(&mut self) -> io::Result<ExitStatus> {
        self.revoke_writer();
        let result = (|| {
            if let Some(status) = self.child.try_wait()? {
                return Ok(status);
            }
            if let Err(error) = self.child.kill() {
                return self.child.try_wait()?.ok_or(error);
            }
            self.child.wait()
        })();
        if result.is_ok() {
            self.lifeline.take();
            self.stop_drain();
        }
        result
    }

    /// Ask the owned direct child to stop using SIGTERM, allow a bounded
    /// grace period (greater than zero, at most 30 seconds), then fall back
    /// to force-stop/reap. Reader threads keep draining until the child exits.
    ///
    /// Requires exclusive reaping ownership of the child; callers must not
    /// use an independent waitpid/SIGCHLD reaper or auto-reap children. A
    /// live or exited-but-unreaped child reserves its PID until this owner
    /// waits, so a positive direct-child PID cannot be reused in the gap
    /// between try_wait and kill. No process group is signalled.
    ///
    /// Invalid bounds cause no signal or wait. A signal/wait/force error
    /// leaves the owner available for explicit force cleanup or Drop. OS
    /// signal/kill/wait calls are not hard real-time guarantees.
    pub fn shutdown_gracefully(
        &mut self,
        grace: Duration,
    ) -> Result<ShutdownOutcome, ShutdownError> {
        if grace.is_zero() || grace > MAX_GRACE {
            return Err(ShutdownError::InvalidGrace);
        }
        self.revoke_writer();
        let deadline = Instant::now()
            .checked_add(grace)
            .ok_or(ShutdownError::InvalidGrace)?;
        if let Some(status) = self.child.try_wait().map_err(|_| ShutdownError::Wait)? {
            self.stop_drain();
            return Ok(ShutdownOutcome::AlreadyExited(status));
        }
        let pid: libc::pid_t = self
            .child
            .id()
            .try_into()
            .map_err(|_| ShutdownError::Signal)?;
        if pid <= 0 {
            return Err(ShutdownError::Signal);
        }
        // SAFETY: this is a positive PID of the still-unreaped direct child
        // exclusively owned by self.child. No other code here can reap it
        // between try_wait above and this signal. Never use zero/-PID.
        if unsafe { libc::kill(pid, libc::SIGTERM) } != 0 {
            if let Some(status) = self.child.try_wait().map_err(|_| ShutdownError::Wait)? {
                self.stop_drain();
                return Ok(ShutdownOutcome::AlreadyExited(status));
            }
            return Err(ShutdownError::Signal);
        }
        loop {
            if let Some(status) = self.child.try_wait().map_err(|_| ShutdownError::Wait)? {
                self.stop_drain();
                return Ok(ShutdownOutcome::AfterTerm(status));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return self
                    .terminate()
                    .map(ShutdownOutcome::ForceFallback)
                    .map_err(|_| ShutdownError::Force);
            }
            thread::sleep(TICK.min(remaining));
        }
    }

    fn stop_drain(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(drain) = self.drain.take() {
            let _ = drain.join();
        }
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        let _ = self.terminate();
        // Even if the operating system refused termination, no reader thread
        // should remain detached from its dropped owner.
        self.stop_drain();
    }
}

// Only change the status flags on the parent-owned pipe endpoints. Reading
// must not block when a child (or a descendant holding a pipe) goes silent.
fn nonblocking(pipe: &impl AsRawFd) -> io::Result<()> {
    let fd = pipe.as_raw_fd();
    // SAFETY: the caller owns the live descriptor for both fcntl calls.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: F_SETFL expects the integer status flags for the live descriptor.
    if unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

enum ReadState {
    Data(usize),
    Pending,
    Eof,
}

fn read_once<R: Read>(pipe: &mut Option<R>, buf: &mut [u8]) -> io::Result<ReadState> {
    let Some(reader) = pipe.as_mut() else {
        return Ok(ReadState::Eof);
    };
    match reader.read(buf) {
        Ok(0) => {
            *pipe = None;
            Ok(ReadState::Eof)
        }
        Ok(size) => Ok(ReadState::Data(size)),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
            ) =>
        {
            Ok(ReadState::Pending)
        }
        Err(error) => Err(error),
    }
}

/// Reads what is there. A pipe of macOS can be as small as half a kilobyte
/// when the system has many, so one piece for each tick would hold up a child
/// that writes much. False when the stream has nothing more for now.
fn drain<R: Read>(pipe: &mut Option<R>, buf: &mut [u8]) -> bool {
    for _ in 0..TURN {
        match read_once(pipe, buf) {
            Ok(ReadState::Data(_)) => {}
            Ok(ReadState::Pending | ReadState::Eof) => return false,
            Err(_) => {
                *pipe = None;
                return false;
            }
        }
    }
    true
}

/// Spawn the supplied command with managed-launch environment and fresh
/// piped stdin/stdout/stderr. The caller selects the vetted binary, arguments,
/// environment, workspace and requested port. This function sends the challenge,
/// keeps stdin open as the sign that the owner lives, waits for an exact receipt
/// and checks this child's liveness.
/// It never probes or claims ownership of an existing listener.
///
/// The timeout bounds silence, not the whole start: each new progress line of
/// the child begins it again. OS process
/// spawn/kill/wait calls themselves are not a hard real-time guarantee.
/// After success, one nonblocking reader thread continues discarding bounded
/// chunks from both pipes until EOF or owner termination. No logs are retained.
pub fn start_owned(
    command: &mut Command,
    port: u16,
    timeout: Duration,
) -> Result<OwnedChild, StartupError> {
    start_owned_authenticated(command, port, timeout).map(|(child, _token)| child)
}

/// As start_owned, additionally returns the secret in native memory for HTTP.
/// A failed receipt or failed child launch yields no token.
pub fn start_owned_authenticated(
    command: &mut Command,
    port: u16,
    timeout: Duration,
) -> Result<(OwnedChild, ManagedHttpToken), StartupError> {
    start_owned_with_cancel(command, port, timeout, None, &mut |_| (), None)
}

/// Native owner can end an admission in progress before exiting its event loop,
/// and hears what the child says about its start.
pub fn start_owned_authenticated_cancellable(
    command: &mut Command,
    port: u16,
    timeout: Duration,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(StartProgress),
) -> Result<(OwnedChild, ManagedHttpToken), StartupError> {
    start_owned_with_cancel(command, port, timeout, Some(cancel), progress, None)
}
/// Optional writer socket for an explicitly capture-profile native build.
/// Consume Command: the retained pre_exec closure cannot be reused after
/// its reserved descriptor has closed. The ordinary stdin/receipt
/// protocol stays unchanged. Descriptor hint is not proof or key.
pub fn start_owned_authenticated_with_writer_channel(
    mut command: Command,
    port: u16,
    timeout: Duration,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(StartProgress),
) -> Result<(OwnedChild, ManagedHttpToken), StartupError> {
    if cancel.load(Ordering::Acquire) {
        return Err(StartupError::Cancelled);
    }
    let (parent, child) = UnixStream::pair().map_err(|_| StartupError::Pipe)?;
    // Reserve a vacant high fd before spawning; no dup2 over Rust's
    // stdio/error pipe or another descriptor. Child retains only this
    // explicitly cleared descriptor; parent copy remains CLOEXEC.
    let fd = unsafe { libc::fcntl(child.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 64) };
    if fd < 0 {
        return Err(StartupError::Pipe);
    }
    let inherited = unsafe { OwnedFd::from_raw_fd(fd) };
    if fd > 4096 {
        return Err(StartupError::Pipe);
    }
    drop(child);
    command.env("SOLUM_MANAGED_WRITER_FD", fd.to_string());
    // SAFETY: post-fork closure is exactly one async-signal-safe fcntl,
    // no allocator, locks, formatting, IO or arbitrary descriptor lookup.
    unsafe {
        command.pre_exec(move || {
            if libc::fcntl(inherited.as_raw_fd(), libc::F_SETFD, 0) < 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        });
    }
    let result = start_owned_with_cancel(
        &mut command,
        port,
        timeout,
        Some(cancel),
        progress,
        Some(parent),
    );
    drop(command); // closes parent copy of inherited endpoint on every path
    result
}

fn start_owned_with_cancel(
    command: &mut Command,
    port: u16,
    timeout: Duration,
    cancel: Option<&AtomicBool>,
    progress: &mut dyn FnMut(StartProgress),
    writer_stream: Option<UnixStream>,
) -> Result<(OwnedChild, ManagedHttpToken), StartupError> {
    let cancelled = || cancel.is_some_and(|flag| flag.load(Ordering::Acquire));
    if cancelled() {
        return Err(StartupError::Cancelled);
    }
    if port == 0 || timeout.is_zero() {
        return Err(StartupError::InvalidExpectation);
    }
    let mut deadline = Instant::now()
        .checked_add(timeout)
        .ok_or(StartupError::InvalidExpectation)?;
    let challenge = LaunchChallenge::new().map_err(|_| StartupError::Random)?;
    let token = challenge.http_token();
    let writer_key = writer_stream
        .as_ref()
        .map(|_| challenge.capture_writer_key());
    let launch_digest = writer_stream.as_ref().map(|_| {
        Sha256::digest(&challenge.frame()[..64])
            .iter()
            .map(|x| format!("{x:02x}"))
            .collect::<String>()
    });
    if writer_stream.is_none() {
        command.env_remove("SOLUM_MANAGED_WRITER_FD");
    }
    if cancelled() {
        return Err(StartupError::Cancelled);
    }
    let child = command
        .env("SOLUM_MANAGED_LAUNCH", "1")
        .env("SOLUM_MANAGED_LIFELINE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| StartupError::Spawn)?;
    // All failure paths after spawn drop this owner, not just normal success.
    let mut owned = OwnedChild {
        child,
        lifeline: None,
        stop: Arc::new(AtomicBool::new(false)),
        drain: None,
        writer: None,
        writer_revocation: None,
    };
    let mut input = owned.child.stdin.take().ok_or(StartupError::Pipe)?;
    let mut stdout = Some(owned.child.stdout.take().ok_or(StartupError::Pipe)?);
    let mut stderr = Some(owned.child.stderr.take().ok_or(StartupError::Pipe)?);
    nonblocking(&input).map_err(|_| StartupError::Pipe)?;
    nonblocking(stdout.as_ref().unwrap()).map_err(|_| StartupError::Pipe)?;
    nonblocking(stderr.as_ref().unwrap()).map_err(|_| StartupError::Pipe)?;
    input
        .write_all(challenge.frame())
        .map_err(|_| StartupError::Pipe)?;
    // No EOF and no control channel: the open end only says that we are here.
    owned.lifeline = Some(input);
    let mut matcher = challenge
        .expect_receipt(owned.id(), port)
        .map_err(StartupError::Receipt)?;
    let mut buf = [0; CHUNK];
    let mut stderr_seen = 0;

    loop {
        if cancelled() {
            // Asked first, so that the child can note that this is no crash.
            let _ = owned.shutdown_gracefully(CANCEL_GRACE);
            return Err(StartupError::Cancelled);
        }
        if Instant::now() >= deadline {
            return Err(StartupError::Timeout);
        }
        if owned.try_wait().map_err(|_| StartupError::Pipe)?.is_some() {
            return Err(StartupError::Exited);
        }

        // Always drain both streams, even if either is producing lots of output.
        if let ReadState::Data(size) =
            read_once(&mut stderr, &mut buf).map_err(|_| StartupError::Pipe)?
        {
            stderr_seen += size;
            if stderr_seen > STDERR_LIMIT {
                return Err(StartupError::StderrLimit);
            }
        }

        let state = match read_once(&mut stdout, &mut buf).map_err(|_| StartupError::Pipe)? {
            ReadState::Data(size) => matcher.push(&buf[..size]).map_err(StartupError::Receipt)?,
            ReadState::Eof => matcher.end().map_err(StartupError::Receipt)?,
            ReadState::Pending => ReceiptState::Pending,
        };
        if let Some(news) = matcher.take_progress() {
            let silence = timeout.max(news.quiet.unwrap_or_default().min(MAX_QUIET));
            deadline = Instant::now()
                .checked_add(silence)
                .ok_or(StartupError::InvalidExpectation)?;
            progress(news);
        }
        if state == ReceiptState::Matched {
            // A receipt already read with EOF or an exited child is not ready.
            if matches!(
                read_once(&mut stdout, &mut buf).map_err(|_| StartupError::Pipe)?,
                ReadState::Eof
            ) {
                return Err(StartupError::Exited);
            }
            let stop = Arc::clone(&owned.stop);
            owned.drain = Some(
                thread::Builder::new()
                    .name("solum-child-drain".into())
                    .spawn(move || {
                        let mut buf = [0; CHUNK];
                        while !stop.load(Ordering::Acquire)
                            && (stdout.is_some() || stderr.is_some())
                        {
                            let more = drain(&mut stdout, &mut buf);
                            if !(drain(&mut stderr, &mut buf) || more) {
                                thread::sleep(TICK);
                            }
                        }
                    })
                    .map_err(|_| StartupError::Drain)?,
            );
            if Instant::now() >= deadline {
                return Err(StartupError::Timeout);
            }
            if owned.try_wait().map_err(|_| StartupError::Pipe)?.is_some() {
                return Err(StartupError::Exited);
            }
            if cancelled() {
                return Err(StartupError::Cancelled);
            }
            if let (Some(stream), Some(key), Some(launch_digest)) =
                (writer_stream, writer_key, launch_digest)
            {
                let live = Arc::new(AtomicBool::new(true));
                owned.writer_revocation = Some(WriterRevocation {
                    stream: stream.try_clone().map_err(|_| StartupError::Pipe)?,
                    live: Arc::clone(&live),
                });
                owned.writer = Some(OwnedCaptureWriterChannel {
                    stream,
                    key,
                    launch_digest,
                    live,
                });
            }
            return Ok((owned, token));
        }
        thread::sleep(TICK.min(deadline.saturating_duration_since(Instant::now())));
    }
}
