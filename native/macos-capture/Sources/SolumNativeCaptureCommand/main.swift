import AppKit
import SolumScreenOCR

/// The part of the Mac app that looks at the screen. solumd starts it and talks to it over the pipes that it was started with.
/// Started by anything else, it ends before it has asked macOS for anything.
@main struct NativeCaptureCommand {
    @MainActor static func main() async {
        guard CommandLine.arguments.dropFirst().elementsEqual(["--owned-capture-v3"]),
              let parent=NativeCaptureParentIdentity.verify() else{exit(3)}
        // ScreenCaptureKit needs the connection to the window server that this makes. No icon in the Dock and no menu.
        _=NSApplication.shared.setActivationPolicy(.prohibited)
        await runOwnedCaptureProtocol(NativeOwnedCapture(source:MacWindowCaptureSource(),secureState:{NativeSecureFieldProbe.read()},
            currentAuthority:{parent.current()},request:{_=CGRequestScreenCaptureAccess()}))
    }
}
