#![cfg(unix)]
use sha2::{Digest, Sha256};
use solum_managed_launch::{start_owned, ReceiptError, StartupError};
use std::{
    io::{Read, Write},
    process::Command,
    thread,
    time::{Duration, Instant},
};

const PORT: u16 = 47821;
const WAIT: Duration = Duration::from_secs(3);

// Run this ignored fixture in its own test binary, never a real daemon. It has
// no network, workspace, filesystem side effects or persistent subprocesses.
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
    let mut challenge = Vec::new();
    std::io::stdin().read_to_end(&mut challenge).unwrap();
    assert_eq!(challenge.len(), 65);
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
    match mode.as_str() {
        "silent" => thread::sleep(Duration::from_secs(30)),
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
