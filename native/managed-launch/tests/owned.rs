#![cfg(unix)]
use sha2::{Digest, Sha256};
use solum_managed_launch::{
    start_owned, start_owned_authenticated_cancellable,
    start_owned_authenticated_with_writer_channel, ReceiptError, ShutdownError, ShutdownOutcome,
    StartStep, StartupError,
};
use std::{
    io::{Read, Write},
    os::{
        fd::FromRawFd,
        unix::{net::UnixStream, process::ExitStatusExt},
    },
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

const PORT: u16 = 47821;
const WAIT: Duration = Duration::from_secs(3);
static TERM_RECEIVED: AtomicBool = AtomicBool::new(false);

extern "C" fn note_term(_: libc::c_int) {
    TERM_RECEIVED.store(true, Ordering::Relaxed);
}

fn wait_for_term_and_exit() -> ! {
    while !TERM_RECEIVED.load(Ordering::Relaxed) {
        thread::sleep(Duration::from_millis(5));
    }
    // Prove the owner keeps draining during the graceful shutdown, not only
    // startup: both writes are larger than a pipe's capacity.
    std::io::stdout()
        .write_all(&vec![b'x'; 128 * 1024])
        .unwrap();
    std::io::stderr()
        .write_all(&vec![b'y'; 128 * 1024])
        .unwrap();
    std::process::exit(41);
}

// Run this ignored fixture in its own test binary, never a real daemon. It has
// no network, workspace, or persistent subprocesses. Optional markers and
// the short-lived descendant are isolated test fixtures.
#[test]
#[ignore]
fn synthetic_child() {
    let mode = match std::env::var("SOLUM_TEST_CHILD_MODE") {
        Ok(mode) => mode,
        Err(_) => return,
    };
    assert_eq!(std::env::var("SOLUM_MANAGED_LAUNCH").as_deref(), Ok("1"));
    if let Ok(path) = std::env::var("SOLUM_TEST_PID_FILE") {
        std::fs::write(path, std::process::id().to_string()).unwrap();
    }
    // The write end stays open, so there is no EOF after the challenge.
    assert_eq!(std::env::var("SOLUM_MANAGED_LIFELINE").as_deref(), Ok("1"));
    let mut challenge = [0u8; 65];
    std::io::stdin().read_exact(&mut challenge).unwrap();
    assert_eq!(challenge[64], b'\n');
    assert!(challenge[..64]
        .iter()
        .all(|c| b"0123456789abcdef".contains(c)));
    let digest: String = Sha256::digest(&challenge[..64])
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let emit = |pid| {
        // Newline separates test harness's ordinary prefix from our receipt.
        println!("\nSOLUM_MANAGED_READY {{\"version\":1,\"digest\":\"{digest}\",\"pid\":{pid},\"port\":{PORT}}}");
        std::io::stdout().flush().unwrap();
    };
    let say = |rest: &str| {
        println!("\nSOLUM_MANAGED_PROGRESS {{\"version\":1,\"digest\":\"{digest}\",{rest}}}");
        std::io::stdout().flush().unwrap();
    };
    if mode != "writer" {
        assert!(std::env::var("SOLUM_MANAGED_WRITER_FD").is_err());
    }
    match mode.as_str() {
        "writer" => {
            let fd: libc::c_int = std::env::var("SOLUM_MANAGED_WRITER_FD")
                .unwrap()
                .parse()
                .unwrap();
            assert!((64..=4096).contains(&fd));
            let mut stream = unsafe { UnixStream::from_raw_fd(fd) };
            stream.set_read_timeout(Some(WAIT)).unwrap();
            let key = Sha256::digest(
                [
                    b"solum-capture-writer-key-v1\0".as_slice(),
                    &challenge[..64],
                ]
                .concat(),
            );
            emit(std::process::id());
            let mut request = [0u8; 16];
            stream.read_exact(&mut request).unwrap();
            let proof = Sha256::digest([key.as_slice(), request.as_slice()].concat());
            stream.write_all(&proof).unwrap();
            let mut done = [0u8; 1];
            let _ = stream.read(&mut done);
            // Parent's revocation may close the stream before SIGTERM.
            thread::sleep(Duration::from_secs(30));
        }
        "silent" => thread::sleep(Duration::from_secs(30)),
        "advancing" => {
            for done in 0..25 {
                say(&format!(
                    "\"step\":\"restore\",\"done\":{done},\"total\":25"
                ));
                thread::sleep(Duration::from_millis(100));
            }
            emit(std::process::id());
            thread::sleep(Duration::from_secs(30));
        }
        "repeating" => loop {
            say("\"step\":\"restore\",\"done\":1,\"total\":25");
            thread::sleep(Duration::from_millis(100));
        },
        "quiet" => {
            say("\"step\":\"database\",\"quiet\":20");
            thread::sleep(Duration::from_millis(1800));
            emit(std::process::id());
            thread::sleep(Duration::from_secs(30));
        }
        "asked" => {
            // SAFETY: test-child-local disposition; handler only sets a flag.
            unsafe { libc::signal(libc::SIGTERM, note_term as *const () as libc::sighandler_t) };
            say("\"step\":\"open\"");
            while !TERM_RECEIVED.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(5));
            }
            std::fs::write(std::env::var("SOLUM_TEST_ASKED_FILE").unwrap(), b"fixture").unwrap();
            // Its end can take longer than anybody waits for it.
            thread::sleep(Duration::from_secs(30));
        }
        "lifeline" => {
            let dir = std::path::PathBuf::from(std::env::var("SOLUM_TEST_DESCENDANT_DIR").unwrap());
            // A program that the child starts has all that the child has, and
            // must not keep the lifeline open.
            Command::new(std::env::current_exe().unwrap())
                .args([
                    "--ignored",
                    "--exact",
                    "synthetic_descendant",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .spawn()
                .unwrap();
            emit(std::process::id());
            let mut rest = Vec::new();
            std::io::stdin().read_to_end(&mut rest).unwrap();
            assert!(rest.is_empty());
            std::fs::write(dir.join("ended"), b"fixture").unwrap();
            std::process::exit(0);
        }
        "stdout-limit" => {
            println!();
            for _ in 0..20 {
                println!("{}", "x".repeat(4095));
            }
            thread::sleep(Duration::from_secs(30));
        }
        "stderr-limit" => {
            let _ = std::io::stderr().write_all(&vec![b'x'; 128 * 1024]);
            thread::sleep(Duration::from_secs(30));
        }
        "wrong" => {
            emit(std::process::id() + 1);
            thread::sleep(Duration::from_secs(30));
        }
        "exit" => std::process::exit(17),
        "drain" => {
            emit(std::process::id());
            // Larger than pipe capacity on both streams; only an ongoing drain
            // permits us to reach the distinctive exit status.
            std::io::stdout()
                .write_all(&vec![b'x'; 512 * 1024])
                .unwrap();
            std::io::stderr()
                .write_all(&vec![b'y'; 512 * 1024])
                .unwrap();
            std::process::exit(23);
        }
        "term-exit" | "term-with-descendant" => {
            // SAFETY: test-child-local disposition; handler only sets a
            // lock-free atomic bool. Install before claiming readiness.
            assert_ne!(
                unsafe {
                    libc::signal(libc::SIGTERM, note_term as *const () as libc::sighandler_t)
                },
                libc::SIG_ERR
            );
            if mode == "term-with-descendant" {
                // Self-terminating fixture with inherited pipes. It can prove
                // the direct-child shutdown did not signal its process group.
                Command::new(std::env::current_exe().unwrap())
                    .args([
                        "--ignored",
                        "--exact",
                        "synthetic_descendant",
                        "--nocapture",
                        "--test-threads=1",
                    ])
                    .spawn()
                    .unwrap();
                // Wait until the descendant reached its fixture body before
                // publishing readiness, so the test is not scheduling-based.
                let dir =
                    std::path::PathBuf::from(std::env::var("SOLUM_TEST_DESCENDANT_DIR").unwrap());
                let deadline = Instant::now() + WAIT;
                while !dir.join("ready").exists() {
                    assert!(Instant::now() < deadline, "descendant was not ready");
                    thread::sleep(Duration::from_millis(5));
                }
            }
            emit(std::process::id());
            wait_for_term_and_exit();
        }
        "term-default" => {
            // SAFETY: test-child-local disposition, no process signalling.
            assert_ne!(
                unsafe { libc::signal(libc::SIGTERM, libc::SIG_DFL) },
                libc::SIG_ERR
            );
            emit(std::process::id());
            thread::sleep(Duration::from_secs(30));
        }
        "term-ignore" => {
            // SAFETY: test-child-local disposition, no process signalling.
            assert_ne!(
                unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) },
                libc::SIG_ERR
            );
            emit(std::process::id());
            thread::sleep(Duration::from_secs(30));
        }
        "ready" => {
            emit(std::process::id());
            thread::sleep(Duration::from_secs(30));
        }
        _ => panic!("unknown fixture mode"),
    }
}

fn fake(mode: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args([
        "--ignored",
        "--exact",
        "synthetic_child",
        "--nocapture",
        "--test-threads=1",
    ]);
    command.env("SOLUM_TEST_CHILD_MODE", mode);
    command
}

#[test]
fn explicit_owned_writer_fd_preserves_readiness_and_revokes_extracted_channel() {
    let cancel = AtomicBool::new(false);
    let (mut child, _) = start_owned_authenticated_with_writer_channel(
        fake("writer"),
        PORT,
        WAIT,
        &cancel,
        &mut |_| (),
    )
    .unwrap();
    let channel = child.take_capture_writer_channel().unwrap();
    assert!(child.take_capture_writer_channel().is_none());
    let (mut stream, key, digest, live) = channel.into_parts();
    assert_eq!(digest.len(), 64);
    assert!(live.is_live());
    stream.set_read_timeout(Some(WAIT)).unwrap();
    let request = [42u8; 16];
    stream.write_all(&request).unwrap();
    let mut proof = [0u8; 32];
    stream.read_exact(&mut proof).unwrap();
    assert_eq!(
        proof.as_slice(),
        Sha256::digest([key.as_bytes().as_slice(), request.as_slice()].concat()).as_slice()
    );
    child.terminate().unwrap();
    assert!(!live.is_live());
    assert_eq!(stream.read(&mut [0u8; 1]).unwrap(), 0);
}
#[test]
fn normal_start_ignores_ambient_writer_hint_and_returns_no_channel() {
    let mut command = fake("ready");
    command.env("SOLUM_MANAGED_WRITER_FD", "777");
    let mut child = start_owned(&mut command, PORT, WAIT).unwrap();
    assert!(child.take_capture_writer_channel().is_none());
    child.terminate().unwrap();
}
#[test]
fn ready_owned_child_can_be_terminated_and_reaped() {
    let mut owned = start_owned(&mut fake("ready"), PORT, WAIT).unwrap();
    let pid = owned.id();
    assert!(pid > 0);
    assert!(owned.try_wait().unwrap().is_none());
    let status = owned.terminate().unwrap();
    assert_eq!(owned.try_wait().unwrap(), Some(status));
}

#[test]
fn drains_both_streams_after_receipt_until_child_finishes() {
    let mut owned = start_owned(&mut fake("drain"), PORT, WAIT).unwrap();
    let deadline = Instant::now() + WAIT;
    loop {
        if let Some(status) = owned.try_wait().unwrap() {
            assert_eq!(status.code(), Some(23));
            break;
        }
        assert!(Instant::now() < deadline, "child starved on a pipe");
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn timeout_cleans_up_owned_child() {
    let mut random = [0; 16];
    getrandom::fill(&mut random).unwrap();
    let path = std::env::temp_dir().join(format!(
        "solum-fake-child-{:032x}.pid",
        u128::from_ne_bytes(random)
    ));
    let mut command = fake("silent");
    command.env("SOLUM_TEST_PID_FILE", &path);
    let start = Instant::now();
    let result = start_owned(&mut command, PORT, Duration::from_secs(1));
    let pid_text = std::fs::read_to_string(&path);
    let _ = std::fs::remove_file(&path);
    assert!(matches!(result, Err(StartupError::Timeout)));
    assert!(start.elapsed() < WAIT);
    assert_reaped(pid_text.unwrap().parse().unwrap());
}

#[test]
fn a_start_that_goes_on_outlives_the_limit_on_silence() {
    let cancel = AtomicBool::new(false);
    let mut seen = Vec::new();
    let start = Instant::now();
    let (mut child, _) = start_owned_authenticated_cancellable(
        &mut fake("advancing"),
        PORT,
        Duration::from_secs(1),
        &cancel,
        &mut |news| seen.push(news),
    )
    .unwrap();
    assert!(start.elapsed() > Duration::from_secs(2));
    child.terminate().unwrap();
    assert!(seen.iter().all(|news| news.step == StartStep::Restore));
    assert_eq!(seen.last().unwrap().done, Some(24));
}

#[test]
fn the_same_progress_again_is_silence() {
    let start = Instant::now();
    let result = start_owned(&mut fake("repeating"), PORT, Duration::from_secs(1));
    assert!(matches!(result, Err(StartupError::Timeout)));
    assert!(start.elapsed() < WAIT);
}

#[test]
fn a_step_can_ask_for_a_longer_silence() {
    let mut child = start_owned(&mut fake("quiet"), PORT, Duration::from_secs(1)).unwrap();
    child.terminate().unwrap();
}

#[test]
fn a_start_that_is_called_off_is_asked_to_end_first() {
    let scratch = Scratch::new();
    let asked = scratch.0.join("asked");
    let mut command = fake("asked");
    command.env("SOLUM_TEST_ASKED_FILE", &asked);
    let cancel = AtomicBool::new(false);
    let start = Instant::now();
    let result = start_owned_authenticated_cancellable(
        &mut command,
        PORT,
        Duration::from_secs(10),
        &cancel,
        &mut |_| cancel.store(true, Ordering::Release),
    );
    assert!(matches!(result, Err(StartupError::Cancelled)));
    assert!(asked.exists());
    assert!(start.elapsed() < Duration::from_secs(5));
}

/// Stands for the app: owns one child and does nothing until it is killed.
#[test]
#[ignore]
fn synthetic_parent() {
    let Ok(dir) = std::env::var("SOLUM_TEST_DESCENDANT_DIR") else {
        return;
    };
    let _owned = start_owned(&mut fake("lifeline"), PORT, WAIT).unwrap();
    std::fs::write(std::path::Path::new(&dir).join("owns"), b"fixture").unwrap();
    thread::sleep(Duration::from_secs(30));
}

#[test]
fn a_killed_owner_ends_its_child_and_a_living_one_does_not() {
    let scratch = Scratch::new();
    let mut parent = Command::new(std::env::current_exe().unwrap())
        .args([
            "--ignored",
            "--exact",
            "synthetic_parent",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("SOLUM_TEST_DESCENDANT_DIR", &scratch.0)
        .spawn()
        .unwrap();
    let there = |name: &str, time: Duration| {
        let deadline = Instant::now() + time;
        while !scratch.0.join(name).exists() {
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(5));
        }
        true
    };
    let owns = there("owns", WAIT) && there("ready", WAIT);
    let early = there("ended", Duration::from_millis(500));
    // SIGKILL, so nothing of the parent can still run.
    parent.kill().unwrap();
    parent.wait().unwrap();
    assert!(owns, "the parent did not start its child");
    assert!(!early, "the child ended although its owner was there");
    // The descendant goes on for up to WAIT and holds what it inherited.
    assert!(there("ended", Duration::from_secs(2)));
    assert!(!scratch.0.join("done").exists());
    std::fs::write(scratch.0.join("release"), b"go").unwrap();
    assert!(there("done", WAIT));
}

struct Scratch(std::path::PathBuf);
impl Scratch {
    fn new() -> Self {
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        let name = format!("solum-fake-owner-{:032x}", u128::from_ne_bytes(random));
        let dir = std::env::temp_dir().join(name);
        std::fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn assert_reaped(pid: u32) {
    let mut status = 0;
    // SAFETY: waitpid receives only our known direct child PID, a valid local
    // status pointer, and WNOHANG. This never signals another process.
    assert_eq!(
        unsafe { libc::waitpid(pid as libc::pid_t, &mut status, libc::WNOHANG) },
        -1
    );
    assert_eq!(
        std::io::Error::last_os_error().raw_os_error(),
        Some(libc::ECHILD)
    );
}

#[test]
fn dropping_owner_reaps_child() {
    let owned = start_owned(&mut fake("ready"), PORT, WAIT).unwrap();
    let pid = owned.id();
    drop(owned);
    assert_reaped(pid);
}

#[test]
fn invalid_or_missing_receipt_never_returns_an_owner() {
    assert!(matches!(
        start_owned(&mut fake("wrong"), PORT, WAIT),
        Err(StartupError::Receipt(ReceiptError::IdentityMismatch))
    ));
    assert!(matches!(
        start_owned(&mut fake("exit"), PORT, WAIT),
        Err(StartupError::Exited | StartupError::Receipt(ReceiptError::MissingReceipt))
    ));
}

#[test]
fn rejects_pre_match_output_floods() {
    assert!(matches!(
        start_owned(&mut fake("stdout-limit"), PORT, WAIT),
        Err(StartupError::Receipt(ReceiptError::OutputLimit))
    ));
    assert!(matches!(
        start_owned(&mut fake("stderr-limit"), PORT, WAIT),
        Err(StartupError::StderrLimit)
    ));
}

#[test]
fn invalid_expectation_is_refused_before_spawn() {
    assert!(matches!(
        start_owned(&mut fake("ready"), 0, WAIT),
        Err(StartupError::InvalidExpectation)
    ));
    assert!(matches!(
        start_owned(&mut fake("ready"), PORT, Duration::ZERO),
        Err(StartupError::InvalidExpectation)
    ));
}

#[test]
#[ignore]
fn synthetic_descendant() {
    let Ok(path) = std::env::var("SOLUM_TEST_DESCENDANT_DIR") else {
        return;
    };
    let dir = std::path::PathBuf::from(path);
    std::fs::write(dir.join("ready"), b"fixture").unwrap();
    let deadline = Instant::now() + WAIT;
    while Instant::now() < deadline {
        if dir.join("release").exists() {
            std::fs::write(dir.join("done"), b"fixture").unwrap();
            return;
        }
        thread::sleep(Duration::from_millis(5));
    }
    // Self-terminates even if the parent test is interrupted.
}

#[test]
fn graceful_term_drains_and_preserves_exit_status() {
    let mut owned = start_owned(&mut fake("term-exit"), PORT, WAIT).unwrap();
    let pid = owned.id();
    let ShutdownOutcome::AfterTerm(status) = owned.shutdown_gracefully(WAIT).unwrap() else {
        panic!("expected direct child to exit on SIGTERM");
    };
    assert_eq!(status.code(), Some(41));
    assert_eq!(owned.try_wait().unwrap(), Some(status));
    assert_reaped(pid);
    assert_eq!(
        owned.shutdown_gracefully(WAIT).unwrap(),
        ShutdownOutcome::AlreadyExited(status)
    );
}

#[test]
fn ignored_term_uses_bounded_force_fallback() {
    let mut owned = start_owned(&mut fake("term-ignore"), PORT, WAIT).unwrap();
    let pid = owned.id();
    let grace = Duration::from_millis(150);
    let began = Instant::now();
    let ShutdownOutcome::ForceFallback(status) = owned.shutdown_gracefully(grace).unwrap() else {
        panic!("expected force fallback");
    };
    assert!(began.elapsed() >= grace);
    assert!(began.elapsed() < WAIT);
    assert_eq!(status.signal(), Some(libc::SIGKILL));
    assert_reaped(pid);
}

#[test]
fn invalid_grace_does_not_signal_child() {
    let mut owned = start_owned(&mut fake("term-exit"), PORT, WAIT).unwrap();
    for grace in [Duration::ZERO, Duration::from_secs(31), Duration::MAX] {
        assert_eq!(
            owned.shutdown_gracefully(grace),
            Err(ShutdownError::InvalidGrace)
        );
        assert!(owned.try_wait().unwrap().is_none());
    }
    assert!(
        matches!(owned.shutdown_gracefully(WAIT).unwrap(), ShutdownOutcome::AfterTerm(s) if s.code() == Some(41))
    );
}

#[test]
fn already_exited_child_needs_no_signal() {
    let mut owned = start_owned(&mut fake("drain"), PORT, WAIT).unwrap();
    let deadline = Instant::now() + WAIT;
    let status = loop {
        if let Some(status) = owned.try_wait().unwrap() {
            break status;
        }
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(5));
    };
    assert_eq!(status.code(), Some(23));
    assert_eq!(
        owned.shutdown_gracefully(WAIT).unwrap(),
        ShutdownOutcome::AlreadyExited(status)
    );
    assert_reaped(owned.id());
}

#[test]
fn graceful_shutdown_does_not_signal_descendant_or_wait_for_pipe_eof() {
    let mut random = [0; 16];
    getrandom::fill(&mut random).unwrap();
    let dir = std::env::temp_dir().join(format!(
        "solum-fake-descendant-{:032x}",
        u128::from_ne_bytes(random)
    ));
    std::fs::create_dir(&dir).unwrap();
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(dir.clone());
    let mut command = fake("term-with-descendant");
    command.env("SOLUM_TEST_DESCENDANT_DIR", &dir);
    let mut owned = start_owned(&mut command, PORT, WAIT).unwrap();
    let began = Instant::now();
    assert!(
        matches!(owned.shutdown_gracefully(WAIT).unwrap(), ShutdownOutcome::AfterTerm(s) if s.code() == Some(41))
    );
    assert!(began.elapsed() < WAIT);
    assert_reaped(owned.id());
    // The descendant cannot finish until now. It retains the stdout/stderr
    // pipe handles until it exits, but owner cleanup must already have returned.
    assert!(!dir.join("done").exists());
    std::fs::write(dir.join("release"), b"go").unwrap();
    let deadline = Instant::now() + WAIT;
    while !dir.join("done").exists() {
        assert!(
            Instant::now() < deadline,
            "descendant did not survive direct-child shutdown"
        );
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn default_term_signal_exits_without_force() {
    let mut owned = start_owned(&mut fake("term-default"), PORT, WAIT).unwrap();
    let pid = owned.id();
    assert!(
        matches!(owned.shutdown_gracefully(WAIT).unwrap(), ShutdownOutcome::AfterTerm(s) if s.signal() == Some(libc::SIGTERM))
    );
    assert_reaped(pid);
}
