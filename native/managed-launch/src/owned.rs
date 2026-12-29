//! Bounded startup on Unix (macOS/Linux); no app or daemon command selection.
use crate::{LaunchChallenge, ReceiptError, ReceiptState};
use std::{
    io::{self, Read, Write},
    os::fd::AsRawFd,
    process::{Child, Command, ExitStatus, Stdio},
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
    Drain,
}

/// Owns exactly the child spawned for this attempt. Dropping it directly
/// terminates/reaps that child and stops its pipe readers. It does not kill
/// process groups or any unrelated process, nor implement graceful shutdown.
pub struct OwnedChild {
    child: Child,
    stop: Arc<AtomicBool>,
    drain: Option<JoinHandle<()>>,
}

impl OwnedChild {
    pub fn id(&self) -> u32 {
        self.child.id()
    }

    /// A receipt was observed at startup; liveness is only a point-in-time check.
    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }

    /// Force-stop and reap only this child. Graceful shutdown is future app work.
    pub fn terminate(&mut self) -> io::Result<ExitStatus> {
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
            self.stop_drain();
        }
        result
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

fn drain<R: Read>(pipe: &mut Option<R>, buf: &mut [u8]) {
    if read_once(pipe, buf).is_err() {
        *pipe = None;
    }
}

/// Spawn the supplied command with managed-launch environment and fresh
/// piped stdin/stdout/stderr. The caller selects the vetted binary, arguments,
/// environment, workspace and requested port. This function sends the challenge,
/// closes stdin, waits for an exact receipt and checks this child's liveness.
/// It never probes or claims ownership of an existing listener.
///
/// The deadline bounds startup polling and output consumption. OS process
/// spawn/kill/wait calls themselves are not a hard real-time guarantee.
/// After success, one nonblocking reader thread continues discarding bounded
/// chunks from both pipes until EOF or owner termination. No logs are retained.
pub fn start_owned(
    command: &mut Command,
    port: u16,
    timeout: Duration,
) -> Result<OwnedChild, StartupError> {
    if port == 0 || timeout.is_zero() {
        return Err(StartupError::InvalidExpectation);
    }
    let deadline = Instant::now()
        .checked_add(timeout)
        .ok_or(StartupError::InvalidExpectation)?;
    let challenge = LaunchChallenge::new().map_err(|_| StartupError::Random)?;
    let child = command
        .env("SOLUM_MANAGED_LAUNCH", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| StartupError::Spawn)?;
    // All failure paths after spawn drop this owner, not just normal success.
    let mut owned = OwnedChild {
        child,
        stop: Arc::new(AtomicBool::new(false)),
        drain: None,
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
    drop(input); // Mandatory EOF, not a persistent stdin control channel.
    let mut matcher = challenge
        .expect_receipt(owned.id(), port)
        .map_err(StartupError::Receipt)?;
    let mut buf = [0; CHUNK];
    let mut stderr_seen = 0;

    loop {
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
                            drain(&mut stdout, &mut buf);
                            drain(&mut stderr, &mut buf);
                            thread::sleep(TICK);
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
            return Ok(owned);
        }
        thread::sleep(TICK.min(deadline.saturating_duration_since(Instant::now())));
    }
}
