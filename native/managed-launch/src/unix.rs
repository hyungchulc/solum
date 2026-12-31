//! A child of its own on macOS and Linux.
use std::{
    io,
    os::fd::AsRawFd,
    process::{ChildStderr, ChildStdout, Command, Stdio},
};

pub type Process = std::process::Child;
pub type Input = std::process::ChildStdin;
type Pipes = (Input, ChildStdout, ChildStderr);

/// The pipes come as a result of their own, so that the caller owns the child already when they fail.
pub fn spawn(command: &mut Command) -> io::Result<(Process, io::Result<Pipes>)> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let pipes = pipes(&mut child);
    Ok((child, pipes))
}

fn pipes(child: &mut Process) -> io::Result<Pipes> {
    let missing = || io::Error::from(io::ErrorKind::BrokenPipe);
    let input = child.stdin.take().ok_or_else(missing)?;
    let output = child.stdout.take().ok_or_else(missing)?;
    let errors = child.stderr.take().ok_or_else(missing)?;
    nonblocking(&input)?;
    nonblocking(&output)?;
    nonblocking(&errors)?;
    Ok((input, output, errors))
}

/// SIGTERM to exactly this child. False when it could not be sent.
pub fn ask(child: &Process, _input: Option<&mut Input>) -> bool {
    let Ok(pid) = libc::pid_t::try_from(child.id()) else {
        return false;
    };
    // SAFETY: this is a positive PID of the still-unreaped direct child
    // exclusively owned by the caller. No other code here can reap it
    // between its try_wait and this signal. Never use zero/-PID.
    pid > 0 && unsafe { libc::kill(pid, libc::SIGTERM) } == 0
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
