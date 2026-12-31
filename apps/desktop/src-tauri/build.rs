fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/apple_connections.m");
        println!("cargo:rerun-if-changed=src/apple_location.m");
        println!("cargo:rerun-if-changed=src/speech_permission.m");
        println!("cargo:rerun-if-changed=src/native_capture_consent.m");
        println!("cargo:rerun-if-changed=src/desktop_actions.m");
        println!("cargo:rerun-if-changed=src/quick_write.m");
        println!("cargo:rerun-if-changed=src/login_item.m");
        println!("cargo:rerun-if-changed=src/app_update.m");
        println!("cargo:rerun-if-changed=src/desktop_download.c");
        cc::Build::new().file("src/desktop_download.c").compile("solum_desktop_download");
        cc::Build::new()
            .file("src/apple_connections.m")
            .file("src/apple_location.m")
            .file("src/speech_permission.m")
            .file("src/native_capture_consent.m")
            .file("src/desktop_actions.m")
            .file("src/quick_write.m")
            .file("src/login_item.m")
            .file("src/app_update.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("solum_apple_connections");
        let capture_verifier = "../../../native/macos-capture-attestation";
        for file in ["host-preload.c", "code-profile-security.h", "code-profile-policy.h"] {
            println!("cargo:rerun-if-changed={capture_verifier}/{file}");
        }
        cc::Build::new().file(format!("{capture_verifier}/host-preload.c"))
            .compile("solum_capture_preload");
        for framework in ["Foundation", "AppKit", "Contacts", "EventKit", "CoreLocation", "Photos", "CoreServices", "Speech", "CoreGraphics", "ApplicationServices", "Carbon", "ServiceManagement", "Security"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rerun-if-changed=src/desktop_download.c");
        cc::Build::new().file("src/desktop_download.c").compile("solum_desktop_download");
    }
    tauri_build::build()
}
