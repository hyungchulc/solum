//! The language that the person has chosen for the Mac. macOS gives a program that is started from the Finder no
//! `LANG`, so without this the menu bar and solumd, which has an empty environment anyway, would speak English.
#[cfg(target_os = "macos")]
use std::{process::Command, sync::OnceLock};

/// What solumd reads. It is no `LANG`, because the programs that solumd starts and reads would answer in that language.
#[cfg(target_os = "macos")]
pub const PASSED_AS: &str = "SOLUM_LANGUAGE";

/// The first of the languages in the System Settings. It stays for as long as the app runs, as in every other app.
#[cfg(target_os = "macos")]
pub fn preferred() -> Option<&'static str> {
    static FOUND: OnceLock<Option<String>> = OnceLock::new();
    FOUND
        .get_or_init(|| {
            let list = Command::new("/usr/bin/defaults")
                .args(["read", "-g", "AppleLanguages"])
                .output()
                .ok()?;
            first_of(&String::from_utf8_lossy(&list.stdout))
        })
        .as_deref()
}

/// `defaults` writes one language in each line, between brackets, with a comma behind it, and in quotes when it has a hyphen.
fn first_of(list: &str) -> Option<String> {
    let first = list
        .split(['(', ')', ',', '\n'])
        .map(|part| part.trim().trim_matches('"'))
        .find(|part| !part.is_empty())?;
    let tag = first.len() <= 35
        && first
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
    tag.then(|| first.to_owned())
}

#[cfg(test)]
mod tests {
    use super::first_of;

    #[test]
    fn the_first_language_of_the_list_counts() {
        for (list, first) in [
            ("(\n    \"ko-KR\",\n    \"en-KR\"\n)\n", Some("ko-KR")),
            ("(\n    \"zh-Hant-TW\"\n)\n", Some("zh-Hant-TW")),
            ("(\n    ja,\n    en\n)\n", Some("ja")),
            ("(\n)\n", None),
            ("", None),
            ("(\n    \"ko KR; x\"\n)\n", None),
        ] {
            assert_eq!(first_of(list).as_deref(), first, "{list}");
        }
    }
}
