//! Calendar and Reminders of this Mac for solumd (#143, #144). macOS gives this permission to an app, so solumd starts the program
//! of the app once more with `--apple-calendar`, writes one question as JSON to it and reads one answer. No window opens, and it ends.
//! What is asked and what the answer means is in packages/core/src/calendar/macServer.ts and macRows.ts.
use std::{
    ffi::{OsStr, OsString},
    io::{Read, Write},
    path::{Path, PathBuf},
};

/// The same word is in macServer.ts.
const ASKED: &str = "--apple-calendar";
/// Where solumd learns which program to start.
pub const PROGRAM: &str = "SOLUM_APPLE_CALENDAR";
/// A question holds the ids of a calendar, or the notes of one event.
const MOST_QUESTION: u64 = 8 * 1024 * 1024;
/// The number in macServer.ts for a question that nobody can answer.
const DAMAGED: &str = r#"{"code":7}"#;

/// The node that solumd runs in, for the program of the app at `app`: both are in one bundle.
fn own_node(app: &Path) -> Option<PathBuf> {
    let contents = app.parent()?.parent()?;
    (app.parent()?.file_name()? == "MacOS" && contents.file_name()? == "Contents")
        .then(|| contents.join("Resources/runtime/bin/node"))
}

/// Only the node of this very app gets an answer. Whoever else starts the app like this, such as with `open`, would otherwise read the
/// calendar with a permission that the user gave to Solum. Which script runs in that node is not looked at, so a program that already
/// runs as this user can get past it: see docs/apple-connections.md.
fn from_solumd(app: Option<PathBuf>, parent: Option<PathBuf>) -> bool {
    let real = |path: PathBuf| path.canonicalize().ok();
    match (app.and_then(real), parent.and_then(real)) {
        (Some(app), Some(parent)) => own_node(&app).and_then(real) == Some(parent),
        _ => false,
    }
}

fn is_asked(mut args: impl Iterator<Item = OsString>) -> bool {
    args.nth(1).as_deref() == Some(OsStr::new(ASKED))
}

/// True when this start was only for a question, which is answered then. The app does not open.
pub fn answered() -> bool {
    if !is_asked(std::env::args_os()) {
        return false;
    }
    let mut question = Vec::new();
    let whole = from_solumd(std::env::current_exe().ok(), parent_program())
        && std::io::stdin()
            .take(MOST_QUESTION + 1)
            .read_to_end(&mut question)
            .is_ok()
        && question.len() as u64 <= MOST_QUESTION;
    let said = whole.then(|| answer(question)).flatten();
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(said.as_deref().unwrap_or(DAMAGED.as_bytes()));
    let _ = out.flush();
    true
}

#[cfg(target_os = "macos")]
fn parent_program() -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length =
        unsafe { libc::proc_pidpath(libc::getppid(), path.as_mut_ptr().cast(), path.len() as u32) };
    path.truncate(usize::try_from(length).ok().filter(|length| *length > 0)?);
    Some(OsString::from_vec(path).into())
}
#[cfg(not(target_os = "macos"))]
fn parent_program() -> Option<PathBuf> {
    None
}

#[cfg(target_os = "macos")]
fn answer(question: Vec<u8>) -> Option<Vec<u8>> {
    use std::ffi::{c_char, CStr, CString};
    extern "C" {
        fn solum_apple_calendar_answer(question: *const c_char) -> *mut c_char;
    }
    let question = CString::new(question).ok()?;
    let said = unsafe { solum_apple_calendar_answer(question.as_ptr()) };
    if said.is_null() {
        return None;
    }
    let bytes = unsafe { CStr::from_ptr(said) }.to_bytes().to_vec();
    unsafe { libc::free(said.cast()) };
    Some(bytes)
}
#[cfg(not(target_os = "macos"))]
fn answer(_question: Vec<u8>) -> Option<Vec<u8>> {
    None
}

/// Tells solumd which program it can ask. Only on a Mac, and only from the packaged app.
pub fn configure(command: &mut std::process::Command, app: Option<PathBuf>) {
    command.env_remove(PROGRAM);
    if let Some(app) = app
        .filter(|_| cfg!(target_os = "macos"))
        .filter(|app| own_node(app).is_some_and(|node| node.is_file()))
    {
        command.env(PROGRAM, app);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_the_one_word_asks() {
        let args = |list: &[&str]| {
            is_asked(
                list.iter()
                    .map(OsString::from)
                    .collect::<Vec<_>>()
                    .into_iter(),
            )
        };
        assert!(args(&["Solum", "--apple-calendar"]));
        assert!(!args(&["Solum"]));
        assert!(!args(&["Solum", "--background", "--apple-calendar"]));
        assert!(!args(&["--apple-calendar"]));
    }

    #[test]
    fn nobody_but_the_node_of_this_app_gets_an_answer() {
        let root =
            std::env::temp_dir().join(format!("solum-apple-calendar-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let make = |path: &str| {
            let path = root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"fixture").unwrap();
            path
        };
        let app = make("Solum.app/Contents/MacOS/Solum");
        let node = make("Solum.app/Contents/Resources/runtime/bin/node");
        let other = make("Other.app/Contents/Resources/runtime/bin/node");
        assert!(from_solumd(Some(app.clone()), Some(node.clone())));
        assert!(!from_solumd(Some(app.clone()), Some(other)));
        assert!(!from_solumd(Some(app.clone()), None));
        assert!(!from_solumd(Some(app.clone()), Some(root.join("gone"))));
        assert!(!from_solumd(None, Some(node.clone())));
        // A build that is not in a bundle has no node of its own.
        assert!(!from_solumd(Some(make("target/debug/solum")), Some(node)));

        let mut command = std::process::Command::new("fixture");
        command.env(PROGRAM, "/untrusted");
        configure(&mut command, Some(app.clone()));
        let given = command
            .get_envs()
            .find(|(key, _)| *key == PROGRAM)
            .unwrap()
            .1
            .map(OsStr::to_owned);
        assert_eq!(
            given,
            cfg!(target_os = "macos").then(|| app.into_os_string())
        );
        fs::remove_dir_all(&root).unwrap();
    }
}
