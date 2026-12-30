//! What the session of the desktop gives to Solum on Linux: the few settings that solumd needs of
//! it, and whether a tray is there.
use gtk::{gio, glib::prelude::*};
use std::{ffi::CStr, process::Command};

/// solumd starts with an empty environment. Without these the keyring looks absent, and a sign-in
/// in the browser cannot open one. No key and no token is among them.
const PASSED: [&str; 34] = [
    // The bus of the session, where the keyring answers, and the screen.
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_RUNTIME_DIR",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    // How xdg-open finds the browser. One from a snap is only in XDG_DATA_DIRS.
    "XDG_CURRENT_DESKTOP",
    "XDG_SESSION_DESKTOP",
    "XDG_SESSION_TYPE",
    "DESKTOP_SESSION",
    "GNOME_DESKTOP_SESSION_ID",
    "KDE_FULL_SESSION",
    "KDE_SESSION_VERSION",
    "BROWSER",
    "XDG_DATA_DIRS",
    "XDG_CONFIG_DIRS",
    // Where the programs of the person keep their settings.
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "SHELL",
    "LANG",
    "LANGUAGE",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    // The way to the internet, for the programs that solumd starts.
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "all_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
];

pub fn pass_on(command: &mut Command) {
    pass_on_from(command, |name| std::env::var_os(name));
}
fn pass_on_from(command: &mut Command, value: impl Fn(&str) -> Option<std::ffi::OsString>) {
    for name in PASSED {
        if let Some(value) = value(name).filter(|value| !value.is_empty()) {
            command.env(name, value);
        }
    }
}

/// Whether the library for tray icons is there. The crate that uses it ends the program when it is
/// not, so ask first. The names and their order are those of libappindicator-sys.
pub fn tray_library() -> bool {
    [
        c"libayatana-appindicator3.so.1",
        c"libappindicator3.so.1",
        c"libayatana-appindicator3.so",
        c"libappindicator3.so",
    ]
    .into_iter()
    .any(loads)
}
fn loads(name: &CStr) -> bool {
    // SAFETY: a constant name with its end. The library stays loaded, for the tray icon.
    !unsafe { libc::dlopen(name.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL) }.is_null()
}

/// Whether something on this desktop shows tray icons now. GNOME has nothing without an extension,
/// and an icon that nobody shows cannot bring a hidden window back.
pub fn tray_host() -> bool {
    let answer = || {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
        bus.call_sync(
            Some("org.kde.StatusNotifierWatcher"),
            "/StatusNotifierWatcher",
            "org.freedesktop.DBus.Properties",
            "Get",
            Some(
                &(
                    "org.kde.StatusNotifierWatcher",
                    "IsStatusNotifierHostRegistered",
                )
                    .to_variant(),
            ),
            None,
            gio::DBusCallFlags::NO_AUTO_START,
            500,
            gio::Cancellable::NONE,
        )
        .ok()?
        .try_child_value(0)?
        .as_variant()?
        .get::<bool>()
    };
    answer().unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_session_is_passed_on_and_nothing_else() {
        let mut command = Command::new("/nonexistent-fixture");
        command.env_clear();
        pass_on_from(&mut command, |name| match name {
            "DBUS_SESSION_BUS_ADDRESS" => Some("unix:path=/run/user/1000/bus".into()),
            "WAYLAND_DISPLAY" => Some("".into()),
            "LANG" => Some("ko_KR.UTF-8".into()),
            _ => None,
        });
        let given: Vec<_> = command.get_envs().collect();
        assert_eq!(
            given,
            [
                (
                    "DBUS_SESSION_BUS_ADDRESS".as_ref(),
                    Some("unix:path=/run/user/1000/bus".as_ref())
                ),
                ("LANG".as_ref(), Some("ko_KR.UTF-8".as_ref())),
            ]
        );
        for name in [
            "PATH",
            "HOME",
            "LD_LIBRARY_PATH",
            "LD_PRELOAD",
            "NODE_OPTIONS",
            "SSH_AUTH_SOCK",
        ] {
            assert!(!PASSED.contains(&name), "{name}");
        }
    }

    #[test]
    fn a_missing_library_is_an_answer_and_not_an_end() {
        assert!(!loads(c"libsolum-fixture-that-is-not-there.so.1"));
    }
}
