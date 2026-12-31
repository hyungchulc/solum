//! One Solum at a time on Linux. The first holds a lock and listens on a private socket. A second
//! start asks it to show its window, and ends. On a Mac the system does this.
use sha2::{Digest, Sha256};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, BufRead, BufReader, Read, Write},
    os::{
        fd::AsRawFd,
        unix::{
            ffi::OsStrExt,
            fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
            net::{UnixListener, UnixStream},
        },
    },
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const ANSWER: Duration = Duration::from_secs(2);
/// A first one that is just ending first waits for its solumd.
const PATIENCE: Duration = Duration::from_secs(15);
const PAUSE: Duration = Duration::from_millis(100);
const MAX_LINE: u64 = 600;

pub enum Start {
    /// This is the only one. It stays so for as long as this value lives, and not longer than the process.
    First(Instance),
    /// Another one runs. With `true` it has shown its window.
    Second(bool),
    /// Nothing could be locked here. The lock that solumd has on its workspace still holds.
    Unknown,
}

pub struct Instance {
    _lock: File,
    socket: PathBuf,
    listener: Mutex<Option<UnixListener>>,
    closing: Arc<AtomicBool>,
}

/// Before the window exists. `token` is what the desktop gave to this start, so that the window of
/// the first may come to the front.
pub fn claim() -> Start {
    let token = ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"]
        .into_iter()
        .find_map(|name| std::env::var(name).ok().filter(|value| valid_token(value)));
    let (Some(folder), Some(home)) = (folder(), std::env::var_os("HOME")) else {
        return Start::Unknown;
    };
    claim_in(&folder, Path::new(&home), token.as_deref(), PATIENCE)
}

fn claim_in(folder: &Path, home: &Path, token: Option<&str>, patience: Duration) -> Start {
    let home = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    // Of this home folder, because the workspace is in there.
    let name: String = Sha256::digest(home.as_os_str().as_bytes())[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let socket = folder.join(format!("solum-{name}.sock"));
    let Ok(lock) = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(folder.join(format!("solum-{name}.lock")))
    else {
        return Start::Unknown;
    };
    let deadline = Instant::now() + patience;
    loop {
        match locked(&lock) {
            Ok(true) => break,
            Ok(false) => {}
            Err(_) => return Start::Unknown,
        }
        if ask(&socket, token).is_ok() {
            return Start::Second(true);
        }
        // It is only just starting, or it is ending and gives the lock back.
        if Instant::now() >= deadline {
            return Start::Second(false);
        }
        thread::sleep(PAUSE);
    }
    // With the lock held, a socket that is still there is of one that has ended.
    let _ = fs::remove_file(&socket);
    match UnixListener::bind(&socket) {
        Ok(listener) => Start::First(Instance {
            _lock: lock,
            socket,
            listener: Mutex::new(Some(listener)),
            closing: Arc::default(),
        }),
        Err(_) => Start::Unknown,
    }
}

impl Instance {
    /// `show` gets the token of the start that asks, or nothing. It runs on a thread of its own.
    pub fn listen(&self, show: impl Fn(Option<String>) + Send + 'static) {
        let Some(listener) = self
            .listener
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        else {
            return;
        };
        let closing = self.closing.clone();
        thread::spawn(move || {
            for stream in listener.incoming() {
                if closing.load(Ordering::Acquire) {
                    break;
                }
                let Ok(stream) = stream else {
                    thread::sleep(PAUSE);
                    continue;
                };
                if let Ok(token) = hear(&stream) {
                    show(token);
                    let _ = (&stream).write_all(b"ok\n");
                }
            }
        });
    }
    /// From here on a second start waits for the end of this one, and is then the first.
    pub fn close(&self) {
        self.closing.store(true, Ordering::Release);
        let _ = fs::remove_file(&self.socket);
    }
}

/// `$XDG_RUNTIME_DIR`, or a folder of this user alone in the one for temporary files.
fn folder() -> Option<PathBuf> {
    if let Some(folder) = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from) {
        if private(&folder) {
            return Some(folder);
        }
    }
    // SAFETY: it has no arguments and cannot fail.
    let folder = std::env::temp_dir().join(format!("solum-{}", unsafe { libc::geteuid() }));
    let _ = DirBuilder::new().mode(0o700).create(&folder);
    private(&folder).then_some(folder)
}
fn private(folder: &Path) -> bool {
    folder.is_absolute()
        && fs::symlink_metadata(folder).is_ok_and(|meta| {
            // SAFETY: as above.
            meta.is_dir() && meta.uid() == unsafe { libc::geteuid() } && meta.mode() & 0o077 == 0
        })
}

/// The system takes it back when the process ends, however it ends.
fn locked(lock: &File) -> io::Result<bool> {
    // SAFETY: a descriptor that `lock` keeps open.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
        return Ok(true);
    }
    let error = io::Error::last_os_error();
    match error.kind() {
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted => Ok(false),
        _ => Err(error),
    }
}

fn limited(stream: &UnixStream) -> io::Result<()> {
    stream.set_read_timeout(Some(ANSWER))?;
    stream.set_write_timeout(Some(ANSWER))
}
fn line(stream: &UnixStream) -> io::Result<String> {
    let mut line = String::new();
    BufReader::new(stream.take(MAX_LINE)).read_line(&mut line)?;
    match line.strip_suffix('\n') {
        Some(line) => Ok(line.to_owned()),
        None => Err(io::ErrorKind::InvalidData.into()),
    }
}
fn ask(socket: &Path, token: Option<&str>) -> io::Result<()> {
    let mut stream = UnixStream::connect(socket)?;
    limited(&stream)?;
    stream.write_all(format!("show {}\n", token.unwrap_or_default()).as_bytes())?;
    match line(&stream)?.as_str() {
        "ok" => Ok(()),
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}
fn hear(stream: &UnixStream) -> io::Result<Option<String>> {
    limited(stream)?;
    let line = line(stream)?;
    let token = line
        .strip_prefix("show ")
        .ok_or(io::ErrorKind::InvalidData)?;
    Ok(valid_token(token).then(|| token.to_owned()))
}
fn valid_token(token: &str) -> bool {
    !token.is_empty() && token.len() <= 512 && token.bytes().all(|byte| byte.is_ascii_graphic())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Self {
            let folder =
                std::env::temp_dir().join(format!("solum-instance-{name}-{}", std::process::id()));
            DirBuilder::new().mode(0o700).create(&folder).unwrap();
            Self(folder)
        }
        fn claim(&self, home: &str, token: Option<&str>, patience: Duration) -> Start {
            claim_in(&self.0, Path::new(home), token, patience)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    const SHORT: Duration = Duration::from_millis(300);

    #[test]
    fn a_second_start_shows_the_first_and_ends() {
        let scratch = Scratch::new("second");
        let Start::First(first) = scratch.claim("/home-a", None, SHORT) else {
            panic!("nobody was there");
        };
        // The first has not come so far that it can show anything.
        assert!(matches!(
            scratch.claim("/home-a", None, SHORT),
            Start::Second(false)
        ));
        let (shown, seen) = mpsc::channel();
        first.listen(move |token| shown.send(token).unwrap());
        assert_eq!(seen.recv_timeout(ANSWER).unwrap(), None);
        assert!(matches!(
            scratch.claim("/home-a", Some("token-1"), SHORT),
            Start::Second(true)
        ));
        assert_eq!(
            seen.recv_timeout(ANSWER).unwrap().as_deref(),
            Some("token-1")
        );
        // Another home folder has another workspace.
        assert!(matches!(
            scratch.claim("/home-b", None, SHORT),
            Start::First(_)
        ));
    }

    #[test]
    fn a_start_during_the_end_waits_and_is_then_the_first() {
        let scratch = Scratch::new("ending");
        let Start::First(first) = scratch.claim("/home-a", None, SHORT) else {
            panic!("nobody was there");
        };
        first.listen(|_| panic!("an ending one shows nothing"));
        first.close();
        let end = thread::spawn(move || {
            thread::sleep(SHORT);
            drop(first);
        });
        assert!(matches!(
            scratch.claim("/home-a", None, Duration::from_secs(10)),
            Start::First(_)
        ));
        end.join().unwrap();
    }

    #[test]
    fn what_a_dead_one_left_stops_nobody() {
        let scratch = Scratch::new("dead");
        let Start::First(dead) = scratch.claim("/home-a", None, SHORT) else {
            panic!("nobody was there");
        };
        let socket = dead.socket.clone();
        drop(dead);
        assert!(fs::symlink_metadata(&socket).is_ok());
        assert!(matches!(
            scratch.claim("/home-a", None, SHORT),
            Start::First(_)
        ));
    }

    #[test]
    fn only_a_folder_of_this_user_alone_and_plain_tokens() {
        let scratch = Scratch::new("private");
        assert!(private(&scratch.0));
        fs::set_permissions(
            &scratch.0,
            <fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o755),
        )
        .unwrap();
        assert!(!private(&scratch.0));
        assert!(!private(Path::new("relative")));
        assert!(valid_token("gnome-shell/Solum/1234-5_TIME99"));
        for bad in ["", "two words", "line\nbreak", &"a".repeat(513)] {
            assert!(!valid_token(bad), "{bad}");
        }
    }
}
