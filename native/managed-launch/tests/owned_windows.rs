//! What only Windows does: the wish to end comes through the pipe, and everything that the child has started ends with it.
//! The start, its limits and the reading of both streams are the same code as in `owned.rs`.
#![cfg(windows)]
use sha2::{Digest, Sha256};
use solum_managed_launch::{start_owned, OwnedChild, ReceiptError, ShutdownOutcome, StartupError};
use std::{
    io::{BufRead, Read, Write},
    os::windows::io::{AsRawHandle, RawHandle},
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

const PORT: u16 = 47821;
/// Windows is slower to start a program than Unix, above all on a runner.
const WAIT: Duration = Duration::from_secs(10);
/// The standard library gives a new process everything inheritable, also what another test has made so at that moment.
static INHERITABLE: Mutex<()> = Mutex::new(());

#[link(name = "kernel32")]
extern "system" {
    fn SetHandleInformation(handle: RawHandle, mask: u32, flags: u32) -> i32;
    fn GetConsoleWindow() -> RawHandle;
}
#[link(name = "user32")]
extern "system" {
    fn IsWindowVisible(window: RawHandle) -> i32;
}

fn again(name: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args([
        "--ignored",
        "--exact",
        name,
        "--nocapture",
        "--test-threads=1",
    ]);
    command
}
fn fake(mode: &str, dir: &Path) -> Command {
    let mut command = again("synthetic_child");
    // Only what is set here goes along.
    command
        .envs(std::env::vars_os())
        .env("SOLUM_TEST_CHILD_MODE", mode)
        .env("SOLUM_TEST_DIR", dir);
    command
}
fn there(file: PathBuf, time: Duration) -> bool {
    let deadline = Instant::now() + time;
    while !file.exists() {
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(10));
    }
    true
}

/// Started by the tests below, never by itself.
#[test]
#[ignore]
fn synthetic_child() {
    let Ok(mode) = std::env::var("SOLUM_TEST_CHILD_MODE") else {
        return;
    };
    let dir = PathBuf::from(std::env::var("SOLUM_TEST_DIR").unwrap());
    let note = |name: &str| std::fs::write(dir.join(name), b"fixture").unwrap();
    assert_eq!(std::env::var("SOLUM_MANAGED_LAUNCH").as_deref(), Ok("1"));
    assert_eq!(std::env::var("SOLUM_MANAGED_LIFELINE").as_deref(), Ok("1"));
    let mut challenge = [0u8; 65];
    let mut input = std::io::stdin().lock();
    input.read_exact(&mut challenge).unwrap();
    let digest: String = Sha256::digest(&challenge[..64])
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let ready = |pid: u32| {
        println!("\nSOLUM_MANAGED_READY {{\"version\":1,\"digest\":\"{digest}\",\"pid\":{pid},\"port\":{PORT}}}");
        std::io::stdout().flush().unwrap();
    };
    if mode == "wrong" {
        ready(std::process::id() + 1);
        thread::sleep(Duration::from_secs(30));
    }
    if mode == "silent" {
        thread::sleep(Duration::from_secs(30));
    }
    // SAFETY: plain queries. There is no window, or one that nobody sees.
    assert_eq!(unsafe { IsWindowVisible(GetConsoleWindow()) }, 0);
    // A program of the child, such as a model program, that would go on for long.
    again("synthetic_descendant").spawn().unwrap();
    assert!(there(dir.join("descendant"), WAIT));
    ready(std::process::id());
    let mut order = String::new();
    input.read_line(&mut order).unwrap();
    match mode.as_str() {
        "asked" => {
            assert_eq!(order, "quit\n");
            // More than a pipe holds, so somebody reads until the end.
            std::io::stdout()
                .write_all(&vec![b'x'; 128 * 1024])
                .unwrap();
            std::io::stderr()
                .write_all(&vec![b'y'; 128 * 1024])
                .unwrap();
            std::process::exit(41);
        }
        "stuck" => thread::sleep(Duration::from_secs(30)),
        "left" => {
            // The owner is gone. There is still time to end in order.
            assert_eq!(order, "");
            thread::sleep(Duration::from_millis(700));
            note("ended");
            std::process::exit(0);
        }
        _ => panic!("unknown fixture mode"),
    }
}

#[test]
#[ignore]
fn synthetic_descendant() {
    let Ok(dir) = std::env::var("SOLUM_TEST_DIR").map(PathBuf::from) else {
        return;
    };
    std::fs::write(dir.join("descendant"), b"fixture").unwrap();
    if there(dir.join("release"), Duration::from_secs(30)) {
        std::fs::write(dir.join("survived"), b"fixture").unwrap();
    }
}

/// Stands for the app: owns one child and does nothing until it is ended.
#[test]
#[ignore]
fn synthetic_parent() {
    let Ok(dir) = std::env::var("SOLUM_TEST_DIR").map(PathBuf::from) else {
        return;
    };
    let _owned = start(&mut fake("left", &dir));
    std::fs::write(dir.join("owns"), b"fixture").unwrap();
    thread::sleep(Duration::from_secs(30));
}

fn start(command: &mut Command) -> OwnedChild {
    start_owned(command, PORT, WAIT).unwrap()
}
/// A program that is still there writes a file as soon as it is let go.
fn nothing_is_left(dir: &Path) {
    assert!(dir.join("descendant").exists());
    std::fs::write(dir.join("release"), b"go").unwrap();
    assert!(!there(dir.join("survived"), Duration::from_secs(1)));
}

#[test]
fn it_ends_in_order_when_it_is_asked_and_takes_along_what_it_has_started() {
    let scratch = Scratch::new();
    let mut child = start(&mut fake("asked", &scratch.0));
    let Ok(ShutdownOutcome::AfterTerm(status)) = child.shutdown_gracefully(WAIT) else {
        panic!("it did not end by itself");
    };
    assert_eq!(status.code(), Some(41));
    nothing_is_left(&scratch.0);
}

#[test]
fn one_that_does_not_end_is_ended_with_all_that_it_has_started() {
    let scratch = Scratch::new();
    let mut child = start(&mut fake("stuck", &scratch.0));
    let began = Instant::now();
    let grace = Duration::from_millis(300);
    let ended = child.shutdown_gracefully(grace);
    assert!(
        matches!(ended, Ok(ShutdownOutcome::ForceFallback(_))),
        "{ended:?}"
    );
    assert!(began.elapsed() >= grace && began.elapsed() < WAIT);
    nothing_is_left(&scratch.0);
}

#[test]
fn an_owner_that_drops_it_leaves_nothing() {
    let scratch = Scratch::new();
    drop(start(&mut fake("stuck", &scratch.0)));
    nothing_is_left(&scratch.0);
}

#[test]
fn an_owner_that_was_ended_leaves_time_for_an_orderly_end_and_then_nothing() {
    let scratch = Scratch::new();
    let mut parent = {
        let _alone = INHERITABLE.lock();
        let mut parent = again("synthetic_parent");
        parent.env("SOLUM_TEST_DIR", &scratch.0).spawn().unwrap()
    };
    let owns = there(scratch.0.join("owns"), WAIT * 2);
    let early = there(scratch.0.join("ended"), Duration::from_millis(1500));
    // As the Task Manager does it: nothing of the parent can still run.
    parent.kill().unwrap();
    parent.wait().unwrap();
    assert!(owns, "the parent did not start its child");
    assert!(!early, "the child ended although its owner was there");
    assert!(
        there(scratch.0.join("ended"), WAIT),
        "the child was cut off"
    );
    // The last handle to the job goes with the child.
    thread::sleep(Duration::from_millis(500));
    nothing_is_left(&scratch.0);
}

/// Reads its stdin as solumd does, and has started a program that has started another one that wants to stay. Node has a job of its own
/// for what it starts, which lets go what comes after that. The quotation marks go through the command line.
const SCRIPT: &str = r#"
const { spawn } = require("node:child_process"), { createHash } = require("node:crypto"), { existsSync, fstatSync, writeFileSync } = require("node:fs"), { join } = require("node:path");
const [dir, port] = process.argv.slice(1), middle = `require("node:child_process").spawn(process.execPath, ["-e", process.argv[2], process.argv[1]], { detached: true, windowsHide: true, stdio: "ignore" })`, wait = `const { existsSync, writeFileSync } = require("node:fs"); const [dir] = process.argv.slice(1);
  writeFileSync(dir + "/descendant", ""); setInterval(() => existsSync(dir + "/release") && writeFileSync(dir + "/survived", ""), 20);`;
let text = "";
if ([0, 1].some((fd) => (fstatSync(fd).mode & 0o170000) !== 0o010000)) process.exit(7);
process.stdin.on("data", (chunk) => {
  const first = text.length < 65;
  text += chunk;
  if (text.slice(65) === "quit\n") process.exit(5);
  if (!first || text.length < 65) return;
  spawn(process.execPath, ["-e", middle, dir, wait], { windowsHide: true, stdio: "ignore" });
  const digest = createHash("sha256").update(text.slice(0, 64)).digest("hex");
  const ready = () => existsSync(join(dir, "descendant")) ? console.log("SOLUM_MANAGED_READY " + JSON.stringify({ version: 1, digest, pid: process.pid, port: Number(port) })) : setTimeout(ready, 20);
  ready();
});
process.stdin.on("end", () => { writeFileSync(join(dir, "ended"), ""); process.exit(6); });
"#;

#[test]
fn a_real_node_reads_the_pipe_and_ends_in_order() {
    let scratch = Scratch::new();
    let name = format!("node{}", std::env::consts::EXE_SUFFIX);
    let path = std::env::var_os("PATH").unwrap();
    let node = std::env::split_paths(&path)
        .map(|folder| folder.join(&name))
        .find(|file| file.is_file())
        .expect("Node is needed for this test");
    let mut command = Command::new(node);
    command
        .args(["-e", SCRIPT])
        .arg(&scratch.0)
        .arg(PORT.to_string())
        .envs(std::env::vars_os());
    let mut child = start(&mut command);
    let ended = child.shutdown_gracefully(WAIT);
    let Ok(ShutdownOutcome::AfterTerm(status)) = ended else {
        panic!("{ended:?}");
    };
    assert_eq!(status.code(), Some(5));
    nothing_is_left(&scratch.0);
}

#[test]
fn only_its_own_streams_are_inherited() {
    let _alone = INHERITABLE.lock();
    let scratch = Scratch::new();
    let (mut reader, writer) = std::io::pipe().unwrap();
    // SAFETY: our own open handle. Now it is one that a new process would get by accident.
    assert_ne!(
        unsafe { SetHandleInformation(writer.as_raw_handle(), 1, 1) },
        0
    );
    let mut child = start(&mut fake("stuck", &scratch.0));
    drop(writer);
    let (told, ended) = std::sync::mpsc::channel();
    thread::spawn(move || told.send(reader.read(&mut [0]).unwrap()));
    let read = ended.recv_timeout(Duration::from_secs(2));
    assert!(child.try_wait().unwrap().is_none());
    drop(child);
    assert_eq!(read, Ok(0), "the child holds the other end");
}

#[test]
fn a_silent_or_a_wrong_one_is_no_start() {
    let scratch = Scratch::new();
    let start = |mode, time| start_owned(&mut fake(mode, &scratch.0), PORT, time).err();
    let silent = start("silent", Duration::from_secs(1));
    assert_eq!(silent, Some(StartupError::Timeout));
    let wrong = start("wrong", WAIT);
    let mismatch = StartupError::Receipt(ReceiptError::IdentityMismatch);
    assert_eq!(wrong, Some(mismatch));
    // A name alone could be found in some folder of the PATH.
    let named = start_owned(&mut Command::new("cmd.exe"), PORT, WAIT).err();
    assert_eq!(named, Some(StartupError::Spawn));
}

struct Scratch(PathBuf);
impl Scratch {
    /// With a space and other letters, because the name of a user can have them.
    fn new() -> Self {
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        let name = format!("solum owner 솔룸 {:032x}", u128::from_ne_bytes(random));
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
