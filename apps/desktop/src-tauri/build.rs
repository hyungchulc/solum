fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/apple_connections.m");
        println!("cargo:rerun-if-changed=src/native_capture_consent.m");
        cc::Build::new()
            .file("src/apple_connections.m")
            .file("src/native_capture_consent.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("solum_apple_connections");
        for framework in ["Foundation", "AppKit", "Contacts", "EventKit", "CoreLocation", "Photos", "CoreServices"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
