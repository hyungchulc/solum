//! Puts a downloaded update in the place of this app, and brings the version from before back (#134). solumd looks for updates, gets
//! and checks the file; what is replaced here has solumd in it, so the app does this step. Only on a Mac. What it decides is plain
//! code that is tested on every Unix; the rest is a call of the system each, at the end of this file and in `app_update.m`.
//!
//! Beside the app are, for as long as they are needed, `.Solum-new` with what comes out of the download and `.Solum-before`, which is
//! the app from before the last update. The two change places in one step of the file system, so there is no moment without an app.
//! `updates/install.json` in the workspace says how far it is, for a start after a stop at any point.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::CString,
    fs, io,
    io::{Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
};

const APP_ID: &str = "dev.solum.app";
const NEW: &str = ".Solum-new";
/// Without `.app` at its end, so that no search and no double click starts the old one.
const BEFORE: &str = ".Solum-before";
/// What the archive of a release has in it, and nothing beside it.
const INSIDE: &str = "Solum.app";

/// Why it did not go on, as the window knows it. Never a path or a word of the system.
pub type Refusal = &'static str;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Step {
    /// Written right before the two change places.
    Installing,
    /// The new one has started, and its service has not answered yet.
    Trying,
    Healthy,
    /// The two did not change places. The app is as it was.
    Failed,
    GoingBack,
    WentBack,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Journal {
    pub step: Step,
    pub from: String,
    pub to: String,
    /// The newest form of a database that `from` can read, see `DATA_FORMAT` in core.
    pub data_format: u32,
    /// The name of the backup from right before the update.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup: Option<String>,
}

/// `major.minor.patch`, as the signed list has it. It becomes a part of a file name.
fn is_version(text: &str) -> bool {
    text.len() <= 100
        && text.split('.').count() == 3
        && text
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}
fn is_backup(name: &str) -> bool {
    name.starts_with("solum-backup-")
        && name.len() <= 60
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The app that this program is in, when it is one.
fn bundle_of(program: &Path) -> Option<PathBuf> {
    let macos = program.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    (macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && bundle.extension().is_some_and(|end| end == "app"))
    .then(|| bundle.to_owned())
}

/// Whether the app can be replaced where it is. An app that was opened from its disk image, or from the downloads before it was moved,
/// runs from a place that is read-only and gone tomorrow.
pub fn place(program: &Path) -> Result<PathBuf, Refusal> {
    let program = program.canonicalize().map_err(|_| "not-packaged")?;
    let bundle = bundle_of(&program).ok_or("not-packaged")?;
    let parent = bundle.parent().ok_or("not-packaged")?;
    if bundle
        .components()
        .any(|part| part.as_os_str() == "AppTranslocation")
        || read_only(parent)
    {
        return Err("read-only");
    }
    if !writable(parent) || !writable(&bundle) {
        return Err("no-rights");
    }
    Ok(bundle)
}
fn c_path(path: &Path) -> Option<CString> {
    CString::new(path.as_os_str().as_bytes()).ok()
}
fn read_only(path: &Path) -> bool {
    let Some(path) = c_path(path) else {
        return true;
    };
    let mut found = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // Fills the caller's record, or says that it has not.
    unsafe {
        libc::statvfs(path.as_ptr(), found.as_mut_ptr()) != 0
            || found.assume_init().f_flag & libc::ST_RDONLY != 0
    }
}
fn writable(path: &Path) -> bool {
    c_path(path).is_some_and(|path| unsafe { libc::access(path.as_ptr(), libc::W_OK) } == 0)
}

/// One text of an `Info.plist` in its usual form as XML. One in another form has no answer, and then nothing is replaced.
fn plist_text(plist: &str, key: &str) -> Option<String> {
    let after = plist
        .split_once(&format!("<key>{key}</key>"))?
        .1
        .trim_start();
    let text = after.strip_prefix("<string>")?.split_once("</string>")?.0;
    (!text.contains(['<', '&'])).then(|| text.trim().to_owned())
}
fn info_of(bundle: &Path) -> Option<String> {
    fs::read_to_string(bundle.join("Contents/Info.plist")).ok()
}
fn version_of(bundle: &Path) -> Option<String> {
    if !is_folder(bundle) {
        return None;
    }
    plist_text(&info_of(bundle)?, "CFBundleShortVersionString")
}
/// Itself, and not a link to one.
fn is_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|info| info.is_dir())
}
/// Whether a system of this version runs an app that asks for at least that one.
fn runs_on(least: Option<&str>, system: &str) -> bool {
    let numbers = |text: &str| -> Option<Vec<u32>> {
        let mut all: Vec<u32> = text
            .split('.')
            .map(|part| part.parse().ok())
            .collect::<Option<_>>()?;
        all.resize(3, 0);
        Some(all)
    };
    match least.map(numbers) {
        None => true,
        Some(least) => {
            matches!((least, numbers(system)), (Some(least), Some(system)) if system >= least)
        }
    }
}

/// What the system is asked for while a new version is made ready. Tests have a system of their own.
pub struct System<'a> {
    pub unpack: &'a dyn Fn(&Path, &Path) -> bool,
    /// Whether the code of an app is whole and signed by the maker of this one.
    pub same_maker: &'a dyn Fn(&Path) -> bool,
    pub version: &'a str,
}

/// Takes the new app out of the download, beside the app that runs, and checks it. Nothing of the running app is touched. Whatever is
/// wrong, nothing of it stays.
pub fn stage(
    bundle: &Path,
    archive: &Path,
    version: &str,
    sha256: &str,
    size: u64,
    system: &System,
) -> Result<PathBuf, Refusal> {
    let new = bundle.parent().ok_or("not-packaged")?.join(NEW);
    remove(&new).map_err(|_| "no-rights")?;
    let staged = unpacked(&new, archive, version, sha256, size, system);
    if staged.is_err() {
        let _ = remove(&new);
    }
    staged
}
fn unpacked(
    new: &Path,
    archive: &Path,
    version: &str,
    sha256: &str,
    size: u64,
    system: &System,
) -> Result<PathBuf, Refusal> {
    if !is_version(version) || !holds(archive, sha256, size) {
        return Err("not-the-file");
    }
    fs::DirBuilder::new()
        .mode(0o700)
        .create(new)
        .map_err(|_| "no-rights")?;
    if !(system.unpack)(archive, new) {
        return Err("not-unpacked");
    }
    let mut names = fs::read_dir(new)
        .map_err(|_| "not-unpacked")?
        .flatten()
        .map(|entry| entry.file_name());
    let app = new.join(INSIDE);
    if names.next().is_none_or(|name| name != INSIDE) || names.next().is_some() {
        return Err("not-the-app");
    }
    right(&app, version, system)?;
    Ok(app)
}
/// Whether this is the app that was announced, for this system and whole.
fn right(app: &Path, version: &str, system: &System) -> Result<(), Refusal> {
    if !is_folder(app) {
        return Err("not-the-app");
    }
    let info = info_of(app).ok_or("not-the-app")?;
    if plist_text(&info, "CFBundleIdentifier").as_deref() != Some(APP_ID)
        || plist_text(&info, "CFBundleShortVersionString").as_deref() != Some(version)
    {
        return Err("not-the-app");
    }
    if !runs_on(
        plist_text(&info, "LSMinimumSystemVersion").as_deref(),
        system.version,
    ) {
        return Err("newer-system");
    }
    if !(system.same_maker)(app) {
        return Err("signature");
    }
    Ok(())
}
/// solumd has checked this too. Between the two, another program of this user could have changed the file.
fn holds(archive: &Path, sha256: &str, size: u64) -> bool {
    let open = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(archive);
    let Ok(mut file) = open else { return false };
    if !file
        .metadata()
        .is_ok_and(|info| info.is_file() && info.len() == size)
    {
        return false;
    }
    let mut hash = Sha256::new();
    let mut piece = vec![0u8; 1 << 20];
    loop {
        match file.read(&mut piece) {
            Ok(0) => break,
            Ok(read) => hash.update(&piece[..read]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return false,
        }
    }
    hash.finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()
        == sha256
}
fn remove(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(info) if info.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

/// Two folders of one disk change places, in one step that is done or not done.
fn exchange(one: &Path, other: &Path) -> io::Result<()> {
    let wrong = || io::Error::from(io::ErrorKind::InvalidInput);
    let (one, other) = (
        c_path(one).ok_or_else(wrong)?,
        c_path(other).ok_or_else(wrong)?,
    );
    #[cfg(target_os = "macos")]
    let result =
        i64::from(unsafe { libc::renamex_np(one.as_ptr(), other.as_ptr(), libc::RENAME_SWAP) });
    #[cfg(not(target_os = "macos"))]
    let result = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            one.as_ptr(),
            libc::AT_FDCWD,
            other.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    } as i64;
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// The new version gets the place of the app, and the one from before is kept. An app that was kept until now goes. The new one is
/// checked once more, because it may have waited beside the app for hours, until a meeting was over.
pub fn put_in_place(
    work: &Path,
    bundle: &Path,
    staged: &Path,
    journal: &Journal,
    system: &System,
) -> bool {
    let Some(parent) = bundle.parent() else {
        return false;
    };
    let before = parent.join(BEFORE);
    let done = write(
        work,
        &Journal {
            step: Step::Installing,
            ..journal.clone()
        },
    )
    .is_ok()
        && right(staged, &journal.to, system).is_ok()
        && remove(&before).is_ok()
        && fs::rename(staged, &before).is_ok()
        && exchange(bundle, &before).is_ok();
    if !done {
        let _ = remove(&before);
        let _ = write(
            work,
            &Journal {
                step: Step::Failed,
                ..journal.clone()
            },
        );
    }
    let _ = remove(&parent.join(NEW));
    done
}
/// The other way. What did not work stands where the old one was, until the next start takes it away.
pub fn put_back(work: &Path, bundle: &Path, journal: &Journal) -> bool {
    let before = bundle.with_file_name(BEFORE);
    let done = write(
        work,
        &Journal {
            step: Step::GoingBack,
            ..journal.clone()
        },
    )
    .is_ok()
        && exchange(bundle, &before).is_ok();
    if !done {
        let _ = write(work, journal);
    }
    done
}

fn journal_file(work: &Path) -> PathBuf {
    work.join("updates").join("install.json")
}
pub fn read(work: &Path) -> Option<Journal> {
    let mut text = String::new();
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(journal_file(work))
        .ok()?;
    file.take(4096).read_to_string(&mut text).ok()?;
    let journal: Journal = serde_json::from_str(&text).ok()?;
    (is_version(&journal.from)
        && is_version(&journal.to)
        && journal.backup.as_deref().is_none_or(is_backup))
    .then_some(journal)
}
fn write(work: &Path, journal: &Journal) -> io::Result<()> {
    let file = journal_file(work);
    let part = file.with_extension("json.new");
    remove(&part)?;
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&part)?;
    out.write_all(&serde_json::to_vec(journal)?)?;
    out.sync_all()?;
    fs::rename(&part, &file)
}

/// What a start makes of the journal, and whether the app that is kept is of no use any more.
fn after_start(journal: &Journal, running: &str) -> (Option<Step>, bool) {
    let (is_new, is_old) = (running == journal.to, running == journal.from);
    match journal.step {
        Step::Installing if is_new => (Some(Step::Trying), false),
        // It was stopped before the two changed places. What is kept then is the new one.
        Step::Installing if is_old => (Some(Step::Failed), true),
        Step::GoingBack if is_old => (Some(Step::WentBack), true),
        Step::GoingBack if is_new => (Some(Step::Healthy), false),
        Step::Trying | Step::Healthy if is_new => (Some(journal.step), false),
        Step::Failed | Step::WentBack if is_old => (Some(journal.step), true),
        // Somebody has put another version here by hand, so nothing in the journal is about this app.
        _ => (None, true),
    }
}
/// At each start of the app, before its service. Gives what can be removed now, which takes a while.
pub fn started(work: &Path, bundle: &Path, running: &str) -> Vec<PathBuf> {
    let mut waste = vec![bundle.with_file_name(NEW)];
    let Some(journal) = read(work) else {
        // An app that is kept without a word about it cannot be offered. One of another workspace's user is not ours to remove.
        return waste;
    };
    let (step, useless) = after_start(&journal, running);
    if useless {
        waste.push(bundle.with_file_name(BEFORE));
    }
    match step {
        Some(step) if step != journal.step => drop(write(work, &Journal { step, ..journal })),
        Some(_) => {}
        None => drop(fs::remove_file(journal_file(work))),
    }
    waste
}
/// The service of the new version has answered.
pub fn healthy(work: &Path) {
    if let Some(journal) = read(work).filter(|journal| journal.step == Step::Trying) {
        let _ = write(
            work,
            &Journal {
                step: Step::Healthy,
                ..journal
            },
        );
    }
}

/// Which form the database of the workspace has, from the head of its file (byte 60, https://sqlite.org/fileformat.html). None when
/// there is no database, and an error when nobody can tell.
fn data_format(work: &Path) -> Result<Option<u32>, ()> {
    let mut file = match fs::File::open(work.join("solum.db")) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    let mut head = [0u8; 64];
    file.read_exact(&mut head).map_err(|_| ())?;
    if &head[..16] != b"SQLite format 3\0" {
        return Err(());
    }
    Ok(Some(u32::from_be_bytes([
        head[60], head[61], head[62], head[63],
    ])))
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Before {
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup: Option<String>,
    /// The workspace has a form by now that this version cannot read.
    pub too_old: bool,
}
/// The version to go back to, while it is really there.
pub fn before(work: &Path, bundle: &Path) -> Option<Before> {
    let journal =
        read(work).filter(|journal| matches!(journal.step, Step::Trying | Step::Healthy))?;
    if version_of(&bundle.with_file_name(BEFORE))? != journal.from {
        return None;
    }
    Some(Before {
        too_old: !matches!(data_format(work), Ok(form) if form.unwrap_or(0) <= journal.data_format),
        version: journal.from,
        backup: journal.backup,
    })
}

#[cfg(target_os = "macos")]
pub use native::*;
#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use std::{ffi::c_char, process::Command, sync::Mutex};
    use tauri::{AppHandle, Manager, WebviewWindow};

    extern "C" {
        fn solum_update_team(out: *mut c_char, size: usize) -> bool;
        fn solum_update_signed(path: *const c_char, requirement: *const c_char) -> bool;
        fn solum_update_system(out: *mut c_char, size: usize) -> bool;
    }
    fn text(fill: unsafe extern "C" fn(*mut c_char, usize) -> bool) -> Option<String> {
        let mut out = [0u8; 64];
        if !unsafe { fill(out.as_mut_ptr().cast(), out.len()) } {
            return None;
        }
        std::ffi::CStr::from_bytes_until_nul(&out)
            .ok()?
            .to_str()
            .ok()
            .map(str::to_owned)
    }
    /// Who has signed the app that runs. A build of one's own has nobody, and then there is nobody to compare a new one with.
    fn team() -> Option<String> {
        text(solum_update_team).filter(|team| {
            team.len() == 10
                && team
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        })
    }
    fn signed_by(app: &Path, team: &str) -> bool {
        let requirement = format!("anchor apple generic and identifier \"{APP_ID}\" and certificate leaf[subject.OU] = \"{team}\"");
        match (c_path(app), CString::new(requirement)) {
            (Some(path), Ok(requirement)) => unsafe {
                solum_update_signed(path.as_ptr(), requirement.as_ptr())
            },
            _ => false,
        }
    }
    fn unpack(archive: &Path, to: &Path) -> bool {
        Command::new("/usr/bin/ditto")
            .args(["-x", "-k"])
            .args([archive, to])
            .env_clear()
            .status()
            .is_ok_and(|status| status.success())
    }

    enum Order {
        Install {
            bundle: PathBuf,
            staged: PathBuf,
            journal: Journal,
            quiet: bool,
        },
        Back {
            bundle: PathBuf,
            journal: Journal,
        },
    }
    static STAGED: Mutex<Option<(String, PathBuf)>> = Mutex::new(None);
    /// What the end of the app does, once its service has ended.
    static ORDER: Mutex<Option<Order>> = Mutex::new(None);
    fn held<T>(place: &'static Mutex<T>) -> std::sync::MutexGuard<'static, T> {
        place
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn work_of(app: &AppHandle) -> Option<PathBuf> {
        crate::managed_daemon::workspace(&app.path().home_dir().ok()?)
    }
    fn here() -> Result<PathBuf, Refusal> {
        place(&std::env::current_exe().map_err(|_| "not-packaged")?)
    }
    fn allowed(window: &WebviewWindow) -> bool {
        window.label() == "main" && crate::managed_daemon::trusted_window(window)
    }

    pub fn began(app: &AppHandle) {
        if tauri::is_dev() {
            return;
        }
        if let (Some(work), Ok(bundle)) = (work_of(app), here()) {
            let waste = started(&work, &bundle, env!("CARGO_PKG_VERSION"));
            std::thread::spawn(move || {
                for path in waste {
                    let _ = remove(&path);
                }
            });
        }
    }
    pub fn service_answered(app: &AppHandle) {
        if let Some(work) = work_of(app) {
            healthy(&work);
        }
    }

    /// After the service has ended, and as the last thing that this app does. `ended` is false when it could not be ended: then nothing
    /// is replaced under it. Either way Solum opens again, because the user has not asked to quit.
    pub fn finish(app: &AppHandle, ended: bool) {
        let Some(order) = held(&ORDER).take() else {
            return;
        };
        let Some(work) = work_of(app) else { return };
        let (bundle, quiet) = match order {
            Order::Install {
                bundle,
                staged,
                journal,
                quiet,
            } => {
                // Asked again, and not kept from before the wait. Without an answer nothing is replaced.
                let known = team().zip(text(solum_update_system)).filter(|_| ended);
                if let Some((team, version)) = known {
                    let system = System {
                        unpack: &unpack,
                        same_maker: &|new| signed_by(new, &team),
                        version: &version,
                    };
                    put_in_place(&work, &bundle, &staged, &journal, &system);
                } else {
                    let _ = write(
                        &work,
                        &Journal {
                            step: Step::Failed,
                            ..journal
                        },
                    );
                }
                (bundle, quiet)
            }
            Order::Back { bundle, journal } => {
                if ended {
                    put_back(&work, &bundle, &journal);
                }
                (bundle, false)
            }
        };
        // The system starts it, so it is a program of its own and not a child of this one. `-n`, because this one is still there.
        let _ = Command::new("/usr/bin/open")
            .args(if quiet {
                &["-n", "-g"][..]
            } else {
                &["-n"][..]
            })
            .arg(&bundle)
            .status();
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Reply {
        /// Missing when an update can be put in place here.
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<Refusal>,
        #[serde(skip_serializing_if = "Option::is_none")]
        before: Option<Before>,
        /// How far the last update came.
        #[serde(skip_serializing_if = "Option::is_none")]
        step: Option<Step>,
        #[serde(skip_serializing_if = "Option::is_none")]
        to: Option<String>,
    }

    #[tauri::command]
    pub async fn update_place(app: AppHandle, window: WebviewWindow) -> Result<Reply, String> {
        if !allowed(&window) {
            return Err("Unavailable".into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            let place = here().and_then(|bundle| team().map(|_| bundle).ok_or("unsigned"));
            let work = work_of(&app);
            let journal = work.as_deref().and_then(read);
            Reply {
                before: match (&work, &place) {
                    (Some(work), Ok(bundle)) => before(work, bundle),
                    _ => None,
                },
                reason: place.err(),
                step: journal.as_ref().map(|journal| journal.step),
                to: journal.map(|journal| journal.to),
            }
        })
        .await
        .map_err(|_| "Unavailable".into())
    }

    /// Takes the new version out of the download that solumd has checked. The running app stays as it is.
    #[tauri::command]
    pub async fn update_stage(
        app: AppHandle,
        window: WebviewWindow,
        version: String,
        sha256: String,
        size: u64,
    ) -> Result<(), String> {
        if !allowed(&window) || !is_version(&version) {
            return Err("Unavailable".into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            *held(&STAGED) = None;
            let bundle = here()?;
            let team = team().ok_or("unsigned")?;
            let work = work_of(&app).ok_or("not-packaged")?;
            let archive = work.join("updates").join(format!("Solum-{version}.zip"));
            let system = System {
                unpack: &unpack,
                same_maker: &|new| signed_by(new, &team),
                version: &text(solum_update_system).ok_or("newer-system")?,
            };
            let staged = stage(&bundle, &archive, &version, &sha256, size, &system)?;
            *held(&STAGED) = Some((version, staged));
            Ok(())
        })
        .await
        .map_err(|_| "Unavailable".to_string())?
        .map_err(|reason: Refusal| reason.into())
    }

    /// Ends Solum, puts the staged version in its place and opens it. Only what `update_stage` has checked in this run.
    #[tauri::command]
    pub fn update_install(
        app: AppHandle,
        window: WebviewWindow,
        version: String,
        data_format: u32,
        backup: Option<String>,
        quiet: bool,
    ) -> Result<(), String> {
        if !allowed(&window) || backup.as_deref().is_some_and(|name| !is_backup(name)) {
            return Err("Unavailable".into());
        }
        let bundle = here()?;
        let staged = held(&STAGED)
            .take()
            .filter(|(staged, _)| *staged == version)
            .ok_or("not-the-file")?
            .1;
        *held(&ORDER) = Some(Order::Install {
            bundle,
            staged,
            journal: Journal {
                step: Step::Installing,
                from: env!("CARGO_PKG_VERSION").into(),
                to: version,
                data_format,
                backup,
            },
            quiet,
        });
        app.exit(0);
        Ok(())
    }

    /// The version from before the last update, also when the new one does not start.
    #[tauri::command]
    pub async fn update_go_back(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
        if !allowed(&window) {
            return Err("Unavailable".into());
        }
        let owner = app.clone();
        let order = tauri::async_runtime::spawn_blocking(move || {
            let bundle = here()?;
            let work = work_of(&owner).ok_or("not-packaged")?;
            let journal = read(&work).ok_or("no-version")?;
            if before(&work, &bundle).ok_or("no-version")?.too_old {
                return Err("newer-data");
            }
            let team = team().ok_or("unsigned")?;
            if !signed_by(&bundle.with_file_name(BEFORE), &team) {
                return Err("signature");
            }
            Ok(Order::Back { bundle, journal })
        })
        .await
        .map_err(|_| "Unavailable".to_string())?
        .map_err(|reason: Refusal| reason.to_string())?;
        *held(&ORDER) = Some(order);
        app.exit(0);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Disk(PathBuf);
    impl Drop for Disk {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    const OLD: &str = "1.4.0";
    const NEXT: &str = "1.5.0";
    const SYSTEM: System = System {
        unpack: &good,
        same_maker: &|_| true,
        version: "14.6",
    };
    fn disk(name: &str) -> Disk {
        let root =
            std::env::temp_dir().join(format!("solum-app-update-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("work/updates")).unwrap();
        fs::create_dir_all(root.join("Applications")).unwrap();
        let disk = Disk(root.canonicalize().unwrap());
        app(&disk.bundle(), OLD, "11.0");
        fs::write(disk.archive(), b"archive").unwrap();
        disk
    }
    impl Disk {
        fn bundle(&self) -> PathBuf {
            self.0.join("Applications/My Solum.app")
        }
        fn work(&self) -> PathBuf {
            self.0.join("work")
        }
        fn kept(&self) -> PathBuf {
            self.0.join("Applications/.Solum-before")
        }
        fn archive(&self) -> PathBuf {
            self.work().join("updates/Solum-1.5.0.zip")
        }
        fn names(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(self.0.join("Applications"))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }
        fn staged(&self) -> PathBuf {
            stage(
                &self.bundle(),
                &self.archive(),
                NEXT,
                &sha(b"archive"),
                7,
                &SYSTEM,
            )
            .unwrap()
        }
        fn database(&self, form: u32) {
            let mut head = [0u8; 100];
            head[..16].copy_from_slice(b"SQLite format 3\0");
            head[60..64].copy_from_slice(&form.to_be_bytes());
            fs::write(self.work().join("solum.db"), head).unwrap();
        }
    }
    fn app(at: &Path, version: &str, least: &str) {
        fs::create_dir_all(at.join("Contents/MacOS")).unwrap();
        fs::write(at.join("Contents/MacOS/solum-desktop"), version).unwrap();
        fs::write(at.join("Contents/Info.plist"), format!("<?xml version=\"1.0\"?>\n<plist version=\"1.0\"><dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>dev.solum.app</string>\n\t<key>CFBundleShortVersionString</key>\n\t<string>{version}</string>\n<key>LSMinimumSystemVersion</key><string>{least}</string></dict></plist>")).unwrap();
    }
    fn good(_: &Path, to: &Path) -> bool {
        app(&to.join("Solum.app"), NEXT, "13.0");
        true
    }
    fn sha(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
    fn journal(step: Step) -> Journal {
        Journal {
            step,
            from: OLD.into(),
            to: NEXT.into(),
            data_format: 1,
            backup: Some("solum-backup-20261231-120000".into()),
        }
    }

    #[test]
    fn only_an_app_in_a_place_that_can_change_is_replaced() {
        let disk = disk("place");
        let program = disk.bundle().join("Contents/MacOS/solum-desktop");
        assert_eq!(place(&program), Ok(disk.bundle()));
        // Such as a program from a build folder, or nothing at all.
        let loose = disk.0.join("solum-desktop");
        fs::write(&loose, "").unwrap();
        assert_eq!(place(&loose), Err("not-packaged"));
        assert_eq!(place(&disk.0.join("none")), Err("not-packaged"));
        // Where macOS runs an app that was never moved out of the downloads.
        let moved = disk.0.join("AppTranslocation/x/Solum.app");
        app(&moved, OLD, "11.0");
        assert_eq!(
            place(&moved.join("Contents/MacOS/solum-desktop")),
            Err("read-only")
        );
        assert!(read_only(Path::new("/nowhere/at all")) && !read_only(&disk.0));
        assert!(!writable(Path::new("/nowhere/at all")) && writable(&disk.0));
    }

    #[test]
    fn the_new_app_is_taken_out_beside_the_old_one() {
        let disk = disk("stage");
        let staged = disk.staged();
        assert_eq!(version_of(&staged).as_deref(), Some(NEXT));
        assert_eq!(version_of(&disk.bundle()).as_deref(), Some(OLD));
        assert_eq!(disk.names(), [".Solum-new", "My Solum.app"]);
    }

    #[test]
    fn whatever_is_wrong_with_the_new_app_leaves_nothing_of_it() {
        let disk = disk("wrong");
        let right = System {
            unpack: &good,
            same_maker: &|_| true,
            version: "14.6",
        };
        let sum = sha(b"archive");
        let with = |unpack: &dyn Fn(&Path, &Path) -> bool,
                    same_maker: &dyn Fn(&Path) -> bool,
                    version: &str| {
            stage(
                &disk.bundle(),
                &disk.archive(),
                NEXT,
                &sum,
                7,
                &System {
                    unpack,
                    same_maker,
                    version,
                },
            )
        };
        let yes = |_: &Path| true;
        for (result, reason) in [
            (
                stage(
                    &disk.bundle(),
                    &disk.archive(),
                    NEXT,
                    &sha(b"other"),
                    7,
                    &right,
                ),
                "not-the-file",
            ),
            (
                stage(&disk.bundle(), &disk.archive(), NEXT, &sum, 8, &right),
                "not-the-file",
            ),
            (
                stage(
                    &disk.bundle(),
                    &disk.0.join("none.zip"),
                    NEXT,
                    &sum,
                    7,
                    &right,
                ),
                "not-the-file",
            ),
            (
                stage(&disk.bundle(), &disk.archive(), "../x", &sum, 7, &right),
                "not-the-file",
            ),
            (with(&|_, _| false, &yes, "14.6"), "not-unpacked"),
            (with(&|_, _| true, &yes, "14.6"), "not-the-app"),
            (
                with(
                    &|zip, to| {
                        fs::write(to.join("more"), "").unwrap();
                        good(zip, to)
                    },
                    &yes,
                    "14.6",
                ),
                "not-the-app",
            ),
            (
                with(
                    &|_, to| {
                        std::os::unix::fs::symlink(disk.bundle(), to.join("Solum.app")).unwrap();
                        true
                    },
                    &yes,
                    "14.6",
                ),
                "not-the-app",
            ),
            // Another version than the signed list says.
            (
                with(
                    &|_, to| {
                        app(&to.join("Solum.app"), OLD, "13.0");
                        true
                    },
                    &yes,
                    "14.6",
                ),
                "not-the-app",
            ),
            (with(&good, &yes, "12.7.1"), "newer-system"),
            (with(&good, &|_| false, "14.6"), "signature"),
        ] {
            assert_eq!(result, Err(reason));
            assert_eq!(disk.names(), ["My Solum.app"], "{reason}");
        }
        std::os::unix::fs::symlink(disk.archive(), disk.0.join("link.zip")).unwrap();
        assert!(!holds(&disk.0.join("link.zip"), &sum, 7) && holds(&disk.archive(), &sum, 7));
    }

    #[test]
    fn an_update_and_the_way_back_change_the_two_apps_and_nothing_else() {
        let disk = disk("whole");
        disk.database(1);
        let staged = disk.staged();
        assert!(put_in_place(
            &disk.work(),
            &disk.bundle(),
            &staged,
            &journal(Step::Installing),
            &SYSTEM
        ));
        assert_eq!(version_of(&disk.bundle()).as_deref(), Some(NEXT));
        assert_eq!(version_of(&disk.kept()).as_deref(), Some(OLD));
        assert_eq!(disk.names(), [".Solum-before", "My Solum.app"]);

        // The new one starts. Until its service answers, the way back is there, and after that too.
        assert_eq!(
            started(&disk.work(), &disk.bundle(), NEXT),
            [disk.bundle().with_file_name(NEW)]
        );
        assert_eq!(read(&disk.work()).unwrap().step, Step::Trying);
        assert_eq!(before(&disk.work(), &disk.bundle()).unwrap().version, OLD);
        started(&disk.work(), &disk.bundle(), NEXT);
        healthy(&disk.work());
        assert_eq!(read(&disk.work()).unwrap().step, Step::Healthy);
        let kept = before(&disk.work(), &disk.bundle()).unwrap();
        assert_eq!(
            kept,
            Before {
                version: OLD.into(),
                backup: Some("solum-backup-20261231-120000".into()),
                too_old: false
            }
        );

        assert!(put_back(
            &disk.work(),
            &disk.bundle(),
            &read(&disk.work()).unwrap()
        ));
        assert_eq!(version_of(&disk.bundle()).as_deref(), Some(OLD));
        for path in started(&disk.work(), &disk.bundle(), OLD) {
            remove(&path).unwrap();
        }
        assert_eq!(read(&disk.work()).unwrap().step, Step::WentBack);
        assert_eq!(disk.names(), ["My Solum.app"]);
        assert_eq!(before(&disk.work(), &disk.bundle()), None);
    }

    #[test]
    fn a_stop_at_any_point_leaves_an_app_that_starts() {
        for stop in 0..4 {
            let disk = disk(&format!("stop{stop}"));
            let staged = disk.staged();
            // What `put_in_place` does, up to one of its steps.
            if stop > 0 {
                write(&disk.work(), &journal(Step::Installing)).unwrap();
            }
            if stop > 1 {
                fs::rename(&staged, disk.kept()).unwrap();
            }
            if stop > 2 {
                exchange(&disk.bundle(), &disk.kept()).unwrap();
            }
            let running = version_of(&disk.bundle()).unwrap();
            assert_eq!(running, if stop > 2 { NEXT } else { OLD });
            for path in started(&disk.work(), &disk.bundle(), &running) {
                remove(&path).unwrap();
            }
            let step = read(&disk.work()).map(|journal| journal.step);
            assert_eq!(
                step,
                [
                    None,
                    Some(Step::Failed),
                    Some(Step::Failed),
                    Some(Step::Trying)
                ][stop]
            );
            assert_eq!(disk.names().len(), if stop > 2 { 2 } else { 1 });
            // And the next try goes through.
            if stop < 3 {
                let staged = disk.staged();
                assert!(put_in_place(
                    &disk.work(),
                    &disk.bundle(),
                    &staged,
                    &journal(Step::Installing),
                    &SYSTEM
                ));
                assert_eq!(version_of(&disk.bundle()).as_deref(), Some(NEXT));
            }
        }
    }

    #[test]
    fn an_exchange_that_fails_leaves_the_app_and_says_so() {
        let disk = disk("fails");
        assert!(!put_in_place(
            &disk.work(),
            &disk.bundle(),
            &disk.0.join("no app"),
            &journal(Step::Installing),
            &SYSTEM
        ));
        assert_eq!(read(&disk.work()).unwrap().step, Step::Failed);
        assert_eq!(disk.names(), ["My Solum.app"]);
        // Without a word about it on the disk, nothing is replaced at all.
        let staged = disk.staged();
        fs::remove_dir_all(disk.work().join("updates")).unwrap();
        assert!(!put_in_place(
            &disk.work(),
            &disk.bundle(),
            &staged,
            &journal(Step::Installing),
            &SYSTEM
        ));
        assert_eq!(version_of(&disk.bundle()).as_deref(), Some(OLD));
        fs::create_dir_all(disk.work().join("updates")).unwrap();
        write(&disk.work(), &journal(Step::Healthy)).unwrap();
        assert!(!put_back(
            &disk.work(),
            &disk.bundle(),
            &journal(Step::Healthy)
        ));
        assert_eq!(read(&disk.work()).unwrap().step, Step::Healthy);
    }

    #[test]
    fn a_new_app_that_was_changed_while_it_waited_is_not_put_in_place() {
        // Between the unpacking and the exchange can be hours, while a meeting is recorded.
        let changes: [(&str, &dyn Fn(&Path)); 5] = [
            ("another version", &|new| app(new, OLD, "13.0")),
            ("another app", &|new| {
                let info = new.join("Contents/Info.plist");
                let text = fs::read_to_string(&info).unwrap();
                fs::write(&info, text.replace(APP_ID, "dev.other.app")).unwrap();
            }),
            ("its program", &|new| {
                fs::write(new.join("Contents/MacOS/solum-desktop"), "other").unwrap()
            }),
            ("a link", &|new| {
                fs::rename(new, new.with_extension("away")).unwrap();
                std::os::unix::fs::symlink(new.with_extension("away"), new).unwrap();
            }),
            ("gone", &|new| fs::remove_dir_all(new).unwrap()),
        ];
        // As the system sees it: every file is what was signed.
        let whole = |new: &Path| {
            fs::read(new.join("Contents/MacOS/solum-desktop")).is_ok_and(|text| text == b"1.5.0")
        };
        let system = System {
            same_maker: &whole,
            ..SYSTEM
        };
        for (what, change) in changes {
            let disk = disk(&format!("changed-{}", what.replace(' ', "-")));
            let staged = disk.staged();
            change(&staged);
            assert!(
                !put_in_place(
                    &disk.work(),
                    &disk.bundle(),
                    &staged,
                    &journal(Step::Installing),
                    &system
                ),
                "{what}"
            );
            assert_eq!(version_of(&disk.bundle()).as_deref(), Some(OLD), "{what}");
            assert_eq!(read(&disk.work()).unwrap().step, Step::Failed, "{what}");
            assert_eq!(disk.names(), ["My Solum.app"], "{what}");
            // And the next try takes it out of the download again.
            let staged = disk.staged();
            assert!(put_in_place(
                &disk.work(),
                &disk.bundle(),
                &staged,
                &journal(Step::Installing),
                &system
            ));
            assert_eq!(version_of(&disk.bundle()).as_deref(), Some(NEXT), "{what}");
        }
    }

    #[test]
    fn a_version_that_was_put_there_by_hand_ends_the_story() {
        for step in [
            Step::Installing,
            Step::Trying,
            Step::Healthy,
            Step::Failed,
            Step::GoingBack,
            Step::WentBack,
        ] {
            assert_eq!(after_start(&journal(step), "2.0.0"), (None, true));
        }
        assert_eq!(
            after_start(&journal(Step::GoingBack), NEXT),
            (Some(Step::Healthy), false)
        );
        let disk = disk("hand");
        write(&disk.work(), &journal(Step::Healthy)).unwrap();
        started(&disk.work(), &disk.bundle(), "2.0.0");
        assert_eq!(read(&disk.work()), None);
    }

    #[test]
    fn the_way_back_is_closed_when_the_old_version_cannot_read_the_workspace() {
        let disk = disk("form");
        app(&disk.kept(), OLD, "11.0");
        write(&disk.work(), &journal(Step::Healthy)).unwrap();
        let too_old = || before(&disk.work(), &disk.bundle()).unwrap().too_old;
        assert!(!too_old(), "there is no database yet");
        disk.database(1);
        assert!(!too_old());
        disk.database(2);
        assert!(too_old());
        fs::write(
            disk.work().join("solum.db"),
            "not a database, but long enough to have a head of its own, and more",
        )
        .unwrap();
        assert!(too_old());
        // It was moved away, or it is another version than the journal says.
        app(&disk.kept(), "1.3.0", "11.0");
        assert_eq!(before(&disk.work(), &disk.bundle()), None);
        fs::remove_dir_all(disk.kept()).unwrap();
        assert_eq!(before(&disk.work(), &disk.bundle()), None);
    }

    #[test]
    fn a_journal_that_somebody_changed_counts_for_nothing() {
        let disk = disk("journal");
        for text in [
            "",
            "{",
            "[]",
            r#"{"step":"healthy","from":"../1","to":"1.5.0","dataFormat":1}"#,
            r#"{"step":"healthy","from":"1.4.0","to":"1.5.0","dataFormat":1,"backup":"../x"}"#,
        ] {
            fs::write(disk.work().join("updates/install.json"), text).unwrap();
            assert_eq!(read(&disk.work()), None, "{text}");
        }
        write(&disk.work(), &journal(Step::GoingBack)).unwrap();
        assert_eq!(read(&disk.work()), Some(journal(Step::GoingBack)));
    }

    #[test]
    fn versions_and_systems_are_compared_as_numbers() {
        assert!(is_version("1.5.0") && is_version("10.0.123"));
        for text in [
            "",
            "1.5",
            "1.5.0.1",
            "v1.5.0",
            "1..0",
            "1.5.0-beta",
            "1.5.x",
        ] {
            assert!(!is_version(text), "{text}");
        }
        assert!(
            runs_on(None, "14.6")
                && runs_on(Some("14.0"), "14.0.0")
                && runs_on(Some("9.10"), "10.2")
                && runs_on(Some("13"), "26.1")
        );
        assert!(
            !runs_on(Some("14.7"), "14.6.9")
                && !runs_on(Some("x"), "14.6")
                && !runs_on(Some("14.0"), "")
        );
    }
}
