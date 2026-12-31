#![cfg(unix)]
use solum_managed_launch::{earlier_service, waiting_restore, Ended};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const WAIT: Duration = Duration::from_secs(5);
/// The first argument of the stand-in, where solumd has its script.
const SCRIPT: &str = "synthetic_service";

/// Stands for solumd: does nothing until a signal ends it. Ends by itself when a test was cut off.
#[test]
#[ignore]
fn synthetic_service() {
    if std::env::var("SOLUM_TEST_SERVICE").is_ok() {
        // As solumd, which has a handler of its own. Linux ends a stopped process that has none at once.
        // SAFETY: the handler does nothing, and this process has nothing else.
        unsafe { libc::signal(libc::SIGTERM, heard as *const () as libc::sighandler_t) };
        if let Some(path) = std::env::var_os("SOLUM_TEST_READY") {
            fs::write(path, b"fixture").unwrap();
        }
        thread::sleep(Duration::from_secs(30));
    }
}

extern "C" fn heard(_: libc::c_int) {
    // SAFETY: async-signal-safe.
    unsafe { libc::_exit(0) };
}

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        let name = format!("solum-fake-workspace-{:032x}", u128::from_ne_bytes(random));
        let dir = std::env::temp_dir().join(name);
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
    fn write(&self, name: &str, text: &str) {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    fn mark(&self, pid: i32, started: SystemTime) {
        self.write(
            "recovery/run.json",
            &format!(
                "{{\"pid\":{pid},\"startedAt\":\"{}\",\"safeMode\":false,\"uncleanShutdown\":false}}\n",
                iso(started)
            ),
        );
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn iso(time: SystemTime) -> String {
    let seconds = time.duration_since(UNIX_EPOCH).unwrap().as_secs() as i64;
    let days = seconds / 86_400 + 719_468;
    let era = days / 146_097;
    let day = days - era * 146_097;
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let rest = day - (365 * year + year / 4 - year / 100);
    let shifted = (5 * rest + 2) / 153;
    let month = if shifted < 10 {
        shifted + 3
    } else {
        shifted - 9
    };
    let year = year + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{:02}T{:02}:{:02}:{:02}.000Z",
        rest - (153 * shifted + 2) / 5 + 1,
        seconds / 3600 % 24,
        seconds / 60 % 60,
        seconds % 60
    )
}

/// One stand-in at a time. A Mac of GitHub froze as a whole, within a few rounds, whenever the test that stops its stand-in
/// ran beside the one that starts another process of the same program. Without either of the two it went on for a thousand.
static ONE: Mutex<()> = Mutex::new(());

/// A service whose own parent has ended, as solumd after a crash of the app.
struct Orphan(i32, #[allow(dead_code)] MutexGuard<'static, ()>);
impl Orphan {
    fn new() -> Self {
        // A test that failed has ended its stand-in too.
        let one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
        let scratch = Scratch::new();
        let ready = scratch.0.join("ready");
        let output = Command::new("/bin/sh")
            .args(["-c", "\"$0\" \"$@\" >/dev/null 2>&1 & echo $!"])
            .arg(std::env::current_exe().unwrap())
            .args([SCRIPT, "--ignored", "--exact", "--test-threads=1"])
            .env("SOLUM_TEST_SERVICE", "1")
            .env("SOLUM_TEST_READY", &ready)
            .stdin(Stdio::null())
            .output()
            .unwrap();
        let text = String::from_utf8(output.stdout).unwrap();
        let orphan = Self(text.trim().parse().unwrap(), one);
        // The shell is a moment before its program, and macOS looks at a program that was just built before it lets it run.
        let deadline = Instant::now() + Duration::from_secs(20);
        while !ready.exists() {
            assert!(Instant::now() < deadline, "the stand-in did not start");
            thread::sleep(Duration::from_millis(5));
        }
        orphan
    }
    fn signal(&self, signal: i32) {
        // SAFETY: only the stand-in that this test has started.
        assert_eq!(unsafe { libc::kill(self.0, signal) }, 0);
    }
}
impl Drop for Orphan {
    fn drop(&mut self) {
        // SAFETY: as above. One that has ended is no error.
        unsafe { libc::kill(self.0, libc::SIGKILL) };
    }
}

fn program() -> PathBuf {
    std::env::current_exe().unwrap().canonicalize().unwrap()
}

#[test]
fn ends_a_service_of_an_earlier_app() {
    let (scratch, orphan) = (Scratch::new(), Orphan::new());
    let now = SystemTime::now();
    scratch.mark(orphan.0, now);
    let found = earlier_service(&scratch.0, &program(), Path::new(SCRIPT)).unwrap();
    assert!(found.can_end());
    assert_eq!(found.since(), iso(now));
    assert_eq!(found.end(WAIT), Ended::AfterTerm);
    // Pressed twice, or gone in the meantime.
    assert_eq!(found.end(WAIT), Ended::Gone);
    assert_eq!(
        earlier_service(&scratch.0, &program(), Path::new(SCRIPT)),
        None
    );
}

#[test]
fn kills_one_that_cannot_end_by_itself() {
    let (scratch, orphan) = (Scratch::new(), Orphan::new());
    scratch.mark(orphan.0, SystemTime::now());
    orphan.signal(libc::SIGSTOP);
    let found = earlier_service(&scratch.0, &program(), Path::new(SCRIPT)).unwrap();
    let began = Instant::now();
    assert_eq!(found.end(Duration::from_millis(300)), Ended::AfterKill);
    assert!(began.elapsed() >= Duration::from_millis(300));
}

#[test]
fn never_ends_another_process_with_the_same_number() {
    let (scratch, orphan) = (Scratch::new(), Orphan::new());
    let now = SystemTime::now();
    let refused = |program: &Path, script: &str| {
        let found = earlier_service(&scratch.0, program, Path::new(script)).unwrap();
        assert!(!found.can_end());
        assert_eq!(found.end(Duration::from_millis(50)), Ended::NotOurs);
        orphan.signal(0);
    };
    // The number was given away again after the run that the marker tells of.
    scratch.mark(orphan.0, now - Duration::from_secs(3600));
    refused(&program(), SCRIPT);
    scratch.mark(orphan.0, now + Duration::from_secs(3600));
    refused(&program(), SCRIPT);
    // Another program, or the same one with another script, such as solum-mcp or a daemon that somebody started.
    scratch.mark(orphan.0, now);
    refused(Path::new("/bin/sh"), SCRIPT);
    refused(&program(), "/somewhere/else/server.js");
    // Its app is still open.
    let mut child = Command::new(program())
        .args([SCRIPT, "--ignored", "--exact", "--test-threads=1"])
        .env("SOLUM_TEST_SERVICE", "1")
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    scratch.mark(child.id() as i32, SystemTime::now());
    let found = earlier_service(&scratch.0, &program(), Path::new(SCRIPT)).unwrap();
    let running = child.try_wait().unwrap().is_none();
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(running && !found.can_end());
}

#[test]
fn a_marker_that_makes_no_sense_names_nobody() {
    let scratch = Scratch::new();
    let look = || earlier_service(&scratch.0, &program(), Path::new(SCRIPT));
    assert_eq!(look(), None);
    let me = std::process::id();
    for text in [
        "".to_string(),
        "{".to_string(),
        format!("{{\"pid\":{me}}}"),
        format!("{{\"pid\":{me},\"startedAt\":\"yesterday\"}}"),
        format!("{{\"pid\":{me},\"startedAt\":\"2026-13-01T00:00:00.000Z\"}}"),
        "{\"pid\":-1,\"startedAt\":\"2026-12-01T00:00:00.000Z\"}".to_string(),
        "{\"pid\":0,\"startedAt\":\"2026-12-01T00:00:00.000Z\"}".to_string(),
        "x".repeat(17 * 1024),
    ] {
        scratch.write("recovery/run.json", &text);
        assert_eq!(look(), None, "{text}");
    }
    let real = scratch.0.join("elsewhere.json");
    let text = format!("{{\"pid\":{me},\"startedAt\":\"2026-12-01T00:00:00.000Z\"}}");
    fs::write(&real, text).unwrap();
    fs::remove_file(scratch.0.join("recovery/run.json")).unwrap();
    std::os::unix::fs::symlink(&real, scratch.0.join("recovery/run.json")).unwrap();
    assert_eq!(look(), None);
}

#[test]
fn tells_only_a_restore_that_has_moved_nothing_yet() {
    let scratch = Scratch::new();
    assert_eq!(waiting_restore(&scratch.0), None);
    let id = "ready-0f8fad5b-d9cb-469f-a165-70867728950e";
    let state = |copy: &str, step: &str| {
        format!("{{\"backup\":{{\"name\":\"solum-backup-x\",\"createdAt\":\"2026-12-01T09:30:00.000Z\",\"bytes\":1}},\"copy\":\"{copy}\",\"aside\":\"before-restore-x\",\"step\":\"{step}\"}}")
    };
    scratch.write("restore/state.json", &state(id, "ready"));
    let found = waiting_restore(&scratch.0).unwrap();
    assert_eq!(
        (found.id.as_str(), found.created_at.as_str()),
        (id, "2026-12-01T09:30:00.000Z")
    );
    for step in ["setting_aside", "moving_in", "done"] {
        scratch.write("restore/state.json", &state(id, step));
        assert_eq!(waiting_restore(&scratch.0), None, "{step}");
    }
    scratch.write("restore/state.json", &state("../../elsewhere", "ready"));
    assert_eq!(waiting_restore(&scratch.0), None);
    // Solum's own restore after damage is not the user's to call off here.
    scratch.write("restore/state.json", &state(id, "ready"));
    scratch.write(
        ".recovery-journal.json",
        "{\"version\":1,\"step\":\"moved\"}",
    );
    assert_eq!(waiting_restore(&scratch.0), None);
    scratch.write(
        ".recovery-journal.json",
        "{\"version\":1,\"step\":\"done\"}",
    );
    assert!(waiting_restore(&scratch.0).is_some());
}
