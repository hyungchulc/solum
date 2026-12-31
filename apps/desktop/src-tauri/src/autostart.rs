//! Launch at login on Linux (#759): one file of this user in the folder that every desktop reads at login. It says what
//! the system would do, not what Solum was asked for, so an entry that was switched off or that starts another program
//! reads as off.
use std::{
    fs,
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

const NAME: &str = "dev.solum.app.desktop";
const LONGEST: u64 = 64 * 1024;

pub struct Autostart {
    folder: PathBuf,
    /// None for a program whose path no such file can hold.
    exec: Option<String>,
}

/// Quoted as the Desktop Entry Specification says. What would have to be escaped twice, or cannot stand there at all, is
/// refused.
fn exec(program: &Path) -> Option<String> {
    let path = program.to_str().filter(|_| program.is_absolute())?;
    let plain = !path
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '`' | '$' | '\\' | '='));
    plain.then(|| format!("\"{}\"", path.replace('%', "%%")))
}

impl Autostart {
    pub fn new(config: &Path, program: &Path) -> Self {
        Self {
            folder: config.join("autostart"),
            exec: exec(program),
        }
    }
    pub fn status(&self) -> &'static str {
        use io::Read;
        let Some(exec) = &self.exec else {
            return "unsupported";
        };
        let file = match fs::File::open(self.folder.join(NAME)) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return "disabled",
            Err(_) => return "unknown",
        };
        let mut text = String::new();
        if file.take(LONGEST).read_to_string(&mut text).is_err() {
            return "unknown";
        }
        if starts(&text, exec) {
            "enabled"
        } else {
            "disabled"
        }
    }
    pub fn set(&self, enabled: bool) -> io::Result<()> {
        let path = self.folder.join(NAME);
        if !enabled {
            return match fs::remove_file(path) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
                _ => Ok(()),
            };
        }
        let exec = self.exec.as_ref().ok_or(io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(&self.folder)?;
        // Written beside it and then moved there, so that a login in between finds the whole file or none.
        let new = self.folder.join(format!(".{NAME}.{}", std::process::id()));
        let written = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o644)
            .open(&new)
            .and_then(|mut file| {
                write!(
                    file,
                    "[Desktop Entry]\nType=Application\nName=Solum\nExec={exec}\nTerminal=false\n"
                )?;
                file.sync_all()
            })
            .and_then(|()| fs::rename(&new, path));
        if written.is_err() {
            let _ = fs::remove_file(&new);
        }
        written
    }
}

/// Whether a desktop starts this program by that file. Desktops switch an entry off with one of two lines.
fn starts(text: &str, exec: &str) -> bool {
    let mut lines = text.lines().map(str::trim);
    if !lines.any(|line| line == "[Desktop Entry]") {
        return false;
    }
    let mut right = false;
    for line in lines.take_while(|line| !line.starts_with('[')) {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        match (key.trim(), value.trim()) {
            ("Hidden", "true") | ("X-GNOME-Autostart-enabled", "false") => return false,
            ("Exec", value) => right = value == exec,
            _ => {}
        }
    }
    right
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Folder(PathBuf);
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn scratch(name: &str) -> Folder {
        let path =
            std::env::temp_dir().join(format!("solum-autostart-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir(&path).unwrap();
        Folder(path)
    }

    #[test]
    fn on_is_one_file_and_off_is_none() {
        let config = scratch("on");
        let login = Autostart::new(&config.0, Path::new("/opt/My 100% Solum/solum-desktop"));
        assert_eq!(login.status(), "disabled");
        // Off when it is off already, before there is a folder.
        login.set(false).unwrap();
        login.set(true).unwrap();
        login.set(true).unwrap();
        assert_eq!(login.status(), "enabled");
        let files: Vec<_> = fs::read_dir(config.0.join("autostart"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(files, [NAME]);
        let text = fs::read_to_string(config.0.join("autostart").join(NAME)).unwrap();
        assert!(text.contains("\nExec=\"/opt/My 100%% Solum/solum-desktop\"\n"));
        login.set(false).unwrap();
        assert_eq!(login.status(), "disabled");
        assert!(!config.0.join("autostart").join(NAME).exists());
    }
    #[test]
    fn what_the_system_switched_off_reads_as_off_and_can_be_switched_on_again() {
        let config = scratch("off");
        let login = Autostart::new(&config.0, Path::new("/usr/bin/solum-desktop"));
        login.set(true).unwrap();
        let path = config.0.join("autostart").join(NAME);
        let on = fs::read_to_string(&path).unwrap();
        for off in ["Hidden=true\n", "X-GNOME-Autostart-enabled=false\n"] {
            fs::write(&path, format!("{on}{off}")).unwrap();
            assert_eq!(login.status(), "disabled");
            login.set(true).unwrap();
            assert_eq!(login.status(), "enabled");
        }
        // A line of another group is no line of this one.
        fs::write(&path, format!("{on}[Desktop Action x]\nHidden=true\nExec=other\n")).unwrap();
        assert_eq!(login.status(), "enabled");
        // The program was moved: at login nothing of this one would start.
        let moved = Autostart::new(&config.0, Path::new("/opt/solum-desktop"));
        assert_eq!(moved.status(), "disabled");
        fs::write(&path, "").unwrap();
        assert_eq!(login.status(), "disabled");
        fs::write(&path, [0xff, 0xfe]).unwrap();
        assert_eq!(login.status(), "unknown");
    }
    #[test]
    fn a_path_that_the_file_cannot_hold_is_never_written() {
        let config = scratch("path");
        for path in ["relative", "/a\"b", "/a$b", "/a`b", "/a\\b", "/a=b", "/a\nHidden=true"] {
            let login = Autostart::new(&config.0, Path::new(path));
            assert_eq!(login.status(), "unsupported", "{path}");
            assert!(login.set(true).is_err(), "{path}");
        }
        assert!(!config.0.join("autostart").exists());
    }
}
