fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/app_icon.m");
        println!("cargo:rerun-if-changed=src/apple_calendar.m");
        println!("cargo:rerun-if-changed=src/apple_connections.m");
        println!("cargo:rerun-if-changed=src/apple_location.m");
        println!("cargo:rerun-if-changed=src/choose_path.m");
        println!("cargo:rerun-if-changed=src/speech_permission.m");
        println!("cargo:rerun-if-changed=src/device_permissions.m");
        println!("cargo:rerun-if-changed=src/microphone_permission.m");
        println!("cargo:rerun-if-changed=src/desktop_actions.m");
        println!("cargo:rerun-if-changed=src/quick_write.m");
        let ax_trust = "../../../native/macos-capture/Sources/SolumAXTrust";
        println!("cargo:rerun-if-changed={ax_trust}");
        println!("cargo:rerun-if-changed=src/login_item.m");
        println!("cargo:rerun-if-changed=src/app_update.m");
        println!("cargo:rerun-if-changed=src/desktop_download.c");
        cc::Build::new().file("src/desktop_download.c").compile("solum_desktop_download");
        cc::Build::new()
            .file("src/app_icon.m")
            .file("src/apple_calendar.m")
            .file("src/apple_connections.m")
            .file("src/apple_location.m")
            .file("src/choose_path.m")
            .file("src/speech_permission.m")
            .file("src/device_permissions.m")
            .file("src/microphone_permission.m")
            .file("src/desktop_actions.m")
            .include(format!("{ax_trust}/include"))
            .file(format!("{ax_trust}/SolumAXTrust.m"))
            .file("src/quick_write.m")
            .file("src/login_item.m")
            .file("src/app_update.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("solum_apple_connections");
        for framework in ["Foundation", "AppKit", "Contacts", "EventKit", "CoreLocation", "Photos", "CoreServices", "Speech", "AVFoundation", "UserNotifications", "CoreGraphics", "ApplicationServices", "Carbon", "ServiceManagement", "Security"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rerun-if-changed=src/desktop_download.c");
        cc::Build::new().file("src/desktop_download.c").compile("solum_desktop_download");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        // Tauri gives its manifest only to the app. Without it Windows loads the old common controls, where a function that
        // the menus need is missing, and then no program of `cargo test` starts (STATUS_ENTRYPOINT_NOT_FOUND). So the same
        // manifest goes here to everything that is linked, and Tauri adds none, because two of them do not link.
        let manifest = std::env::current_dir().unwrap().join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
        tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
            .expect("error while running tauri-build");
    } else {
        tauri_build::build()
    }
}
