//! What solumd needs to know of the session on Windows: the folders in which programs are looked for, and the settings without
//! which neither Windows' own tools nor an AI program work. Compiled everywhere for its tests, so it takes paths as text.
use std::{ffi::OsString, process::Command};

/// solumd starts with an empty environment. No key and no token is among these.
const PASSED: [&str; 33] = [
    // Where Windows is. Without them PowerShell is not found, and with it the Credential Manager.
    "SystemRoot",
    "SystemDrive",
    "windir",
    "ComSpec",
    "PATHEXT",
    // The person, and where their programs keep what they need.
    "USERNAME",
    "USERDOMAIN",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "ProgramData",
    "ALLUSERSPROFILE",
    "PUBLIC",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "CommonProgramFiles",
    "CommonProgramFiles(x86)",
    "CommonProgramW6432",
    "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_ARCHITEW6432",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "LANG",
    "TZ",
    // The way to the internet, for the programs that solumd starts.
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
];

/// `path` is the PATH of this app, taken apart.
pub fn pass_on(
    command: &mut Command,
    home: &str,
    path: impl IntoIterator<Item = OsString>,
    value: impl Fn(&str) -> Option<OsString>,
) {
    for name in PASSED {
        if let Some(value) = value(name).filter(|value| !value.is_empty()) {
            command.env(name, value);
        }
    }
    let folder = |name| value(name).and_then(|value| value.into_string().ok());
    let known = [
        folder("APPDATA").map(|roaming| format!("{roaming}\\npm")),
        folder("LOCALAPPDATA").map(|local| format!("{local}\\Microsoft\\WinGet\\Links")),
        Some(format!("{home}\\.local\\bin")),
    ];
    command
        .env("USERPROFILE", home)
        .env("PATH", folders(path, known.into_iter().flatten()));
}

/// The PATH of the person, which an app gets from the desktop on Windows, and after it the folders into which npm, WinGet and
/// Claude Code install, for a program that came after the last sign-in. A folder that is not named from its drive on would mean
/// another one in each place, and is left out.
fn folders(
    path: impl IntoIterator<Item = OsString>,
    known: impl IntoIterator<Item = String>,
) -> String {
    let mut found: Vec<String> = Vec::new();
    let named = path.into_iter().filter_map(|one| one.into_string().ok());
    for one in named.chain(known) {
        let same = |other: &String| {
            let plain = |text: &str| text.trim_end_matches('\\').to_lowercase();
            plain(other) == plain(&one)
        };
        if absolute(&one) && !one.contains([';', '"', '\0']) && !found.iter().any(same) {
            found.push(one);
        }
    }
    found.join(";")
}

/// From a drive on, or on another computer.
fn absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    let slash = |at: usize| matches!(bytes.get(at), Some(b'\\' | b'/'));
    bytes.first().is_some_and(u8::is_ascii_alphabetic) && bytes.get(1) == Some(&b':') && slash(2)
        || path.starts_with("\\\\") && !path.starts_with("\\\\.") && !path.starts_with("\\\\?")
}

/// `\\?\C:\…` as `C:\…`. Rust gives a real path in the first form, and neither Node nor the programs that it starts can work in
/// it. None when the short form could mean something else or is too long for Windows.
pub fn plain(path: &str) -> Option<String> {
    let rest = path.strip_prefix("\\\\?\\")?;
    let short = match rest.strip_prefix("UNC\\") {
        Some(share) => format!("\\\\{share}"),
        None => rest.to_owned(),
    };
    // Only in the long form a name can end with a dot or a space.
    let kept = short
        .split('\\')
        .all(|name| !name.ends_with(['.', ' ']) && !name.contains('/'));
    (absolute(&short) && kept && short.encode_utf16().count() < 240).then_some(short)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solumd_gets_the_session_and_nothing_else() {
        let mut command = Command::new("fixture");
        command.env_clear();
        let path = [r"C:\Windows\system32", r"C:\Program Files\nodejs\"].map(OsString::from);
        pass_on(&mut command, r"C:\Users\Some Body", path, |name| {
            Some(match name {
                "SystemRoot" => r"C:\Windows".into(),
                "APPDATA" => r"C:\Users\Some Body\AppData\Roaming".into(),
                "LOCALAPPDATA" => r"C:\Users\Some Body\AppData\Local".into(),
                "TEMP" => "".into(),
                _ => return None,
            })
        });
        let given: Vec<_> = command
            .get_envs()
            .map(|(name, value)| (name.to_str().unwrap(), value.unwrap().to_str().unwrap()))
            .collect();
        assert_eq!(
            given,
            [
                ("APPDATA", r"C:\Users\Some Body\AppData\Roaming"),
                ("LOCALAPPDATA", r"C:\Users\Some Body\AppData\Local"),
                (
                    "PATH",
                    r"C:\Windows\system32;C:\Program Files\nodejs\;C:\Users\Some Body\AppData\Roaming\npm;C:\Users\Some Body\AppData\Local\Microsoft\WinGet\Links;C:\Users\Some Body\.local\bin"
                ),
                ("SystemRoot", r"C:\Windows"),
                ("USERPROFILE", r"C:\Users\Some Body"),
            ]
        );
        for name in ["PATH", "HOME", "NODE_OPTIONS", "OPENAI_API_KEY", "PSModulePath"] {
            assert!(!PASSED.contains(&name), "{name}");
        }
    }

    #[test]
    fn only_folders_that_mean_one_place_are_searched_and_each_once() {
        let of = |path: &[&str], known: &[&str]| {
            folders(
                path.iter().map(OsString::from),
                known.iter().map(|one| one.to_string()),
            )
        };
        assert_eq!(
            of(
                &["", ".", "bin", r"\tools", "C:", "C:tools", r"%APPDATA%\npm", r"D:\a;b", r"\\.\pipe", r"D:\Tools"],
                &[r"d:\tools\", r"C:\Users\me\.local\bin"]
            ),
            r"D:\Tools;C:\Users\me\.local\bin"
        );
        assert_eq!(of(&[r"\\server\share\bin", "E:/bin"], &[]), r"\\server\share\bin;E:/bin");
        assert_eq!(of(&[], &[]), "");
    }

    #[test]
    fn a_real_path_is_given_in_the_form_that_programs_take() {
        for (long, short) in [
            (r"\\?\C:\Program Files\Solum\node.exe", Some(r"C:\Program Files\Solum\node.exe")),
            (r"\\?\UNC\server\share\Solum", Some(r"\\server\share\Solum")),
            (r"C:\Solum", None),
            (r"\\?\Volume{1}\Solum", None),
            (r"\\?\C:\ends with a dot.\Solum", None),
            (r"\\?\C:\has/slash", None),
        ] {
            assert_eq!(plain(long).as_deref(), short, "{long}");
        }
        assert_eq!(plain(&format!(r"\\?\C:\{}", "a".repeat(240))), None);
    }
}
