//! What an earlier run has left in a workspace: a service that still holds it, and a restore that waits. Reads small
//! owned files only, and ends nothing but a process that is proved to be that service.
use serde::{de::DeserializeOwned, Deserialize};
#[cfg(unix)]
use std::os::unix::{ffi::OsStrExt, fs::OpenOptionsExt};
#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

/// To open a link itself and not what it leads to. On Unix also not to wait for a pipe.
#[cfg(unix)]
const NO_LINK: i32 = libc::O_NOFOLLOW | libc::O_NONBLOCK;
/// FILE_FLAG_OPEN_REPARSE_POINT
#[cfg(windows)]
const NO_LINK: u32 = 0x0020_0000;

const MAX_MARKER: u64 = 16 * 1024;
const MAX_STATE: u64 = 4 * 1024 * 1024;
/// solumd writes its marker after it has the challenge and the lock, and it may wait for both.
const MARKER_AFTER_START: i64 = 120;
/// The start times of the system are whole seconds in part, and rounded.
const ROUNDING: i64 = 2;
const TICK: Duration = Duration::from_millis(20);

/// `recovery/run.json`, as `beginRun` writes it. What else is in it does not matter here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunMarker {
    pid: i32,
    started_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreState {
    copy: String,
    step: String,
    backup: RestoreBackup,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreBackup {
    created_at: String,
}
#[derive(Deserialize)]
struct RecoveryJournal {
    step: String,
}

/// What the system says about a process now. A process that has ended and only waits for its parent is none.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Process {
    parent: i32,
    user: u32,
    /// In seconds since 1970.
    started: i64,
    /// The start as exactly as the system tells it. With the number, no other process has the same.
    exactly: u64,
    program: PathBuf,
}

/// The service that the run marker names. `process` is there only when it was proved to be one that this app may end.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EarlierService {
    since: String,
    owned: Option<(i32, Process)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// It was gone already, or the number belongs to something else now. Nothing was signalled.
    Gone,
    AfterTerm,
    AfterKill,
    /// Not proved to be the service, so nothing was signalled.
    NotOurs,
    /// It is still there.
    Failed,
}

/// The service that still holds this workspace, by the marker of its run. `node` and `entry` are the program files that
/// this app starts. None when there is no marker, or no process with that number.
pub fn earlier_service(workspace: &Path, node: &Path, entry: &Path) -> Option<EarlierService> {
    let marker: RunMarker = read_owned(workspace, "recovery", "run.json", MAX_MARKER)?;
    let marked = seconds(&marker.started_at)?;
    let process = system::process(marker.pid)?;
    // The number alone proves nothing: it can belong to something else by now. The start that the marker tells, the
    // program file, the script and the account must fit too. A service whose app is still open is not an earlier one.
    let ours = marker.pid > 1
        && process.parent == 1
        && process.user == user()
        && (-ROUNDING..=MARKER_AFTER_START).contains(&(marked - process.started))
        && node.canonicalize().ok().as_ref() == Some(&process.program)
        // Asked last, and once. macOS reads the arguments from the memory of the process, and that can wait for one that is
        // just being started, stopped or ended, and hold up everybody else who asks. A process that was running for a while
        // answers at once. It keeps its arguments, so what is asked again later is only whether it is still the same.
        && system::script(marker.pid).as_deref() == Some(entry);
    Some(EarlierService {
        since: marker.started_at,
        owned: ours.then_some((marker.pid, process)),
    })
}

impl EarlierService {
    /// When it began, as its marker says.
    pub fn since(&self) -> &str {
        &self.since
    }
    pub fn can_end(&self) -> bool {
        self.owned.is_some()
    }

    /// SIGTERM, and SIGKILL when it is still there after `grace`, such as a stopped process. The proof is made again
    /// right before each of the two. Between that and the signal nothing can be held, so only a process that ended and
    /// whose number was given away within microseconds could be missed.
    pub fn end(&self, grace: Duration) -> Ended {
        let Some((pid, proved)) = &self.owned else {
            return Ended::NotOurs;
        };
        let there = || system::process(*pid).as_ref() == Some(proved);
        let gone_within = |time: Duration| {
            let deadline = Instant::now() + time;
            while there() {
                if Instant::now() >= deadline {
                    return false;
                }
                thread::sleep(TICK);
            }
            true
        };
        if !there() {
            return Ended::Gone;
        }
        if !signal(*pid, false) {
            return if there() { Ended::Failed } else { Ended::Gone };
        }
        if gone_within(grace) {
            return Ended::AfterTerm;
        }
        // It was proved again at the end of the wait.
        signal(*pid, true);
        if gone_within(Duration::from_secs(5)) {
            Ended::AfterKill
        } else {
            Ended::Failed
        }
    }
}

#[cfg(unix)]
fn user() -> u32 {
    // SAFETY: no arguments, cannot fail.
    unsafe { libc::geteuid() }
}
/// SIGTERM, or SIGKILL by force.
#[cfg(unix)]
fn signal(pid: i32, force: bool) -> bool {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // SAFETY: a positive number above 1 that was proved just now, never a group.
    unsafe { libc::kill(pid, signal) == 0 }
}
/// Windows proves no process here yet, so there is none to end.
#[cfg(windows)]
fn user() -> u32 {
    0
}
#[cfg(windows)]
fn signal(_: i32, _: bool) -> bool {
    false
}

/// A restore that is prepared and has moved nothing yet, so that it can still be called off.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WaitingRestore {
    pub id: String,
    /// When the backup was made.
    pub created_at: String,
}

pub fn waiting_restore(workspace: &Path) -> Option<WaitingRestore> {
    let state: RestoreState = read_owned(workspace, "restore", "state.json", MAX_STATE)?;
    // Solum itself restores after damage. That one is not the user's to call off, and it would only come again.
    let journal =
        read_owned::<RecoveryJournal>(workspace, "", ".recovery-journal.json", MAX_MARKER);
    let id = state.copy.strip_prefix("ready-")?;
    let named = id.len() == 36 && id.bytes().all(|c| c == b'-' || c.is_ascii_hexdigit());
    if state.step != "ready" || !named || journal.is_some_and(|journal| journal.step != "done") {
        return None;
    }
    seconds(&state.backup.created_at)?;
    Some(WaitingRestore {
        id: state.copy,
        created_at: state.backup.created_at,
    })
}

/// No links, no devices, no more than `most` bytes.
fn read_owned<T: DeserializeOwned>(
    workspace: &Path,
    folder: &str,
    name: &str,
    most: u64,
) -> Option<T> {
    let folder = workspace.join(folder);
    if !fs::symlink_metadata(&folder).ok()?.is_dir() {
        return None;
    }
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(NO_LINK)
        .open(folder.join(name))
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > most {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(most).read_to_end(&mut bytes).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Seconds since 1970 of a time as `Date#toISOString` writes it, and nothing else.
fn seconds(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let form = b"0000-00-00T00:00:00.000Z";
    let fits = |(have, want): (&u8, &u8)| match want {
        b'0' => have.is_ascii_digit(),
        _ => have == want,
    };
    if bytes.len() != form.len() || !bytes.iter().zip(form).all(fits) {
        return None;
    }
    let number = |from: usize, to: usize| text[from..to].parse::<i64>().ok();
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if !(1970..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    // Days of the Gregorian calendar, with the year beginning in March.
    let shifted = if month > 2 { year } else { year - 1 };
    let month = (month + 9) % 12;
    let days = 365 * shifted + shifted / 4 - shifted / 100 + shifted / 400;
    let days = days + (153 * month + 2) / 5 + day - 1 - 719_468;
    Some(((days * 24 + hour) * 60 + minute) * 60 + second)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
mod system {
    use super::*;
    use std::{ffi::OsStr, os::unix::fs::MetadataExt};

    pub fn process(pid: i32) -> Option<Process> {
        let dir = PathBuf::from(format!("/proc/{pid}"));
        let stat = fs::read_to_string(dir.join("stat")).ok()?;
        // The name in brackets can hold anything, also a bracket.
        let fields: Vec<&str> = stat[stat.rfind(')')? + 1..].split_whitespace().collect();
        if matches!(*fields.first()?, "Z" | "X") {
            return None;
        }
        let ticks: i64 = fields.get(19)?.parse().ok()?;
        // SAFETY: a plain query.
        let rate = unsafe { libc::sysconf(libc::_SC_CLK_TCK) } as i64;
        let system = fs::read_to_string("/proc/stat").ok()?;
        let boot: i64 = system
            .lines()
            .find_map(|line| line.strip_prefix("btime "))?
            .trim()
            .parse()
            .ok()?;
        Some(Process {
            parent: fields.get(1)?.parse().ok()?,
            user: fs::metadata(&dir).ok()?.uid(),
            started: boot + ticks.checked_div(rate)?,
            exactly: ticks as u64,
            program: fs::read_link(dir.join("exe")).ok()?,
        })
    }

    /// Its first argument.
    pub fn script(pid: i32) -> Option<PathBuf> {
        let line = fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        let script = line.split(|byte| *byte == 0).nth(1)?;
        Some(OsStr::from_bytes(script).into())
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use std::{ffi::OsStr, mem};

    /// PROC_PIDPATHINFO_MAXSIZE of <sys/proc_info.h>.
    const PATH_BYTES: usize = 4096;

    pub fn process(pid: i32) -> Option<Process> {
        let mut info = mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
        let size = mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        // SAFETY: the system writes at most `size` bytes into a record of that size.
        let got = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        if got != size {
            return None;
        }
        // SAFETY: zeroed before, and filled by the system.
        let info = unsafe { info.assume_init() };
        // 5 is SZOMB of <sys/proc.h>.
        if info.pbi_pid != pid as u32 || info.pbi_status == 5 {
            return None;
        }
        let mut path = vec![0u8; PATH_BYTES];
        // SAFETY: the buffer is as large as we say.
        let length =
            unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
        path.truncate(usize::try_from(length).ok().filter(|length| *length > 0)?);
        Some(Process {
            parent: info.pbi_ppid as i32,
            user: info.pbi_uid,
            started: info.pbi_start_tvsec as i64,
            exactly: info.pbi_start_tvusec,
            program: OsStr::from_bytes(&path).into(),
        })
    }

    /// Its first argument. `KERN_PROCARGS2` gives the number of arguments, the program, some zeros and then each argument with a zero after it.
    pub fn script(pid: i32) -> Option<PathBuf> {
        let mut most: libc::c_int = 0;
        let mut size = mem::size_of::<libc::c_int>();
        let mut name = [libc::CTL_KERN, libc::KERN_ARGMAX];
        // SAFETY: the names and the sizes belong to the buffers that they come with.
        let asked = unsafe {
            libc::sysctl(
                name.as_mut_ptr(),
                2,
                (&mut most as *mut libc::c_int).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        if asked != 0 || !(1..=16 * 1024 * 1024).contains(&most) {
            return None;
        }
        let mut bytes = vec![0u8; most as usize];
        let mut size = bytes.len();
        let mut name = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
        // SAFETY: as above.
        let asked = unsafe {
            libc::sysctl(
                name.as_mut_ptr(),
                3,
                bytes.as_mut_ptr().cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        if asked != 0 || size > bytes.len() {
            return None;
        }
        bytes.truncate(size);
        let rest = bytes.get(mem::size_of::<libc::c_int>()..)?;
        let rest = &rest[rest.iter().position(|byte| *byte == 0)?..];
        let rest = &rest[rest.iter().position(|byte| *byte != 0)?..];
        let script = rest.split(|byte| *byte == 0).nth(1)?;
        Some(OsStr::from_bytes(script).into())
    }
}

/// Nothing can be proved here, so nothing is ended.
#[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
mod system {
    use super::*;

    pub fn process(_: i32) -> Option<Process> {
        None
    }
    pub fn script(_: i32) -> Option<PathBuf> {
        None
    }
}
