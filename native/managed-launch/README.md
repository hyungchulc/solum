# Managed daemon receipt matcher

This small, independent Rust library implements the launcher side of the
opt-in protocol documented in [daemon packaging](../../docs/daemon-packaging.md).
The matcher itself does not start a process; the owned-child helper below runs a caller-supplied command.

The future launcher must:

1. Generate a new `LaunchChallenge` for each launch (OS randomness, failure
   stops that launch). Start only its own child with `SOLUM_MANAGED_LAUNCH=1`,
   redirected stdin/stdout, and the intended port. Send `challenge.frame()`
   within the daemon's five-second challenge deadline, and keep stdin open with
   `SOLUM_MANAGED_LIFELINE=1` for as long as the owner lives.
2. Consume the challenge with `expect_receipt(child.id(), requested_port)`.
   Feed only that child's stdout bytes to the matcher, and report EOF via
   `end()`. The parser limits pre-match output to 64 KiB and each line
   to 4096 bytes, so never retains unbounded startup logs. It matches a
   newline-terminated v1 receipt against the SHA-256 of the 64 ASCII
   hexadecimal bytes (not the newline), child PID and port. Invalid
   receipts are terminal; regular stdout lines are not proof of readiness.
3. Separately enforce a deadline on silence (the matcher intentionally owns
   no clock or I/O; `take_progress` gives what is new), and verify that the very same child handle is still
   running before accepting `Matched`. Continue draining stdout/stderr
   even after matching. EOF, early child exit, pipe error, timeout or a
   matcher error means failure, and cleanup may terminate only the owned
   child. `Matched` describes a receipt, not live service health.

Use one challenge once; never log it. No receipt claims HTTP authentication,
ongoing supervision, resource integrity, installation or signing. Those
remain separate integration work under #20.

Test the pure protocol implementation without Tauri, a live daemon, app
permissions or a real workspace:

```sh
cargo test --manifest-path native/managed-launch/Cargo.toml --locked
```

## Owned child startup

The separate `start_owned(&mut Command, port, timeout)` helper is available on
Unix and Windows. What follows is said of Unix; the differences of Windows are
in a section of their own below. The caller supplies an
already selected, verified executable, arguments, environment, workspace and
port. The helper overwrites its three standard streams and the managed-launch
environment flags, sends a fresh challenge, keeps stdin open, matches the
receipt before the deadline, and checks the owned child handle. It does not
probe an existing listener. It discards stderr (at most 64 KiB observed before
matching), and the matcher bounds stdout. Nonblocking pipe reads allow the
deadline to progress even if the child stops writing.

On success, the returned `OwnedChild` keeps the direct child handle and one
reader thread that drains bounded chunks from stdout and stderr without
retaining output. Poll `try_wait` for point-in-time liveness. If desired,
`terminate` force-stops and reaps the direct child. The explicit
`shutdown_gracefully(grace)` sends SIGTERM to the positive PID of that direct
child only (a grace greater than zero, at most 30 seconds), continues draining
both pipes, and waits for exit. If the grace expires, it enters the existing
force/reap fallback. Its sanitized result distinguishes `AlreadyExited`,
`AfterTerm` and `ForceFallback`, each with the actual exit status; the last
means the fallback path completed, not necessarily that SIGKILL was delivered
if the child exited at the deadline. Errors do not include child output,
paths or launch arguments. Invalid bounds perform no wait or signal. A
signal/wait/force error leaves the owner available for force cleanup or Drop.

The owner must have exclusive reaping responsibility: do not install an
independent waitpid/SIGCHLD reaper or automatic child reaping. The unreaped
direct child reserves its PID between the liveness check and SIGTERM. Dropping
the owner always attempts force cleanup and stops the readers, including on
startup failure. No process-group/descendant cleanup is implemented. OS
spawn/kill/wait themselves do not provide hard real-time timing guarantees.

## Windows

`owned.rs` has the start, its limits and the order of the end for all systems.
`windows.rs` has only what the system does differently, and `windows_text.rs`
the command line and the environment, whose tests run everywhere.

- The command must name an absolute program file. The child gets the
  environment that is set on the command and nothing of the owner's. It gets no
  window, and inherits only its three standard streams.
- `shutdown_gracefully` writes the line `quit` to the child's stdin, because
  Windows has no SIGTERM. `AfterTerm` means that the child ended after it.
- A job object holds the child and everything that it starts. `terminate`, the
  force fallback and the end of the child end all of it. The owner has one
  handle to the job and the child, without knowing it, another one that nothing
  can inherit. So the job outlives an owner that has crashed until the child
  has ended, and not longer.
- The functions of the system are declared by hand, because this package has no
  crate for them. The declarations follow Microsoft's documentation.
- `earlier_service` proves nothing here yet and so never offers to end one.

## When the owner dies, and long starts

The write end of the child's stdin stays open in the owner and carries nothing
after the challenge (on Windows only the wish to end). When the owner is gone, for whatever reason, the kernel
closes it, and the child ends by itself. Only the owner has the write end (it is
close-on-exec, or not inheritable), so nothing that the child starts can keep it open.

`timeout` bounds silence, not the whole start. Each line `SOLUM_MANAGED_PROGRESS`
of this launch that says something new begins it again, and such lines do not
count as output. A line that repeats the one before counts and is no news. A step
can ask for a longer silence, at most 30 minutes.

## An earlier service

`earlier_service(workspace, node, entry)` reads `recovery/run.json` and tells the
process that it names. It may be ended (`can_end`) only when all of this fits: the
number, a start within two minutes before the time in the marker, the program
file, the script as first argument, the effective user, and a parent that is
gone (PID 1). `end` proves it again right before SIGTERM and before SIGKILL. macOS
has no handle for a process that is not a child, so between the proof and the
signal there are some microseconds that nothing can close. On other systems than
macOS and Linux nothing is ever proved or ended.

`waiting_restore(workspace)` tells a restore that has moved nothing yet.

Authentication and installation remain separate work.

The tests use the test executable itself as a disposable fake child, no actual
daemon or external process/service, and verify startup receipt, timeout and
failure, output bounds, continuous drain, and direct-child reaping. Shutdown
tests additionally cover real SIGTERM/default and handled exits, a child
ignoring SIGTERM, invalid bounds, previously exited children, and a
self-terminating descendant holding the inherited pipe descriptors.
