import AppKit
import SolumScreenOCR

/// The part of the Mac app that looks at the screen, and in its other role sees who uses the microphone and hears a call app. solumd starts it and talks to it over the pipes that it was started with.
/// Started by anything else, it ends before it has asked macOS for anything.
@main struct NativeCaptureCommand {
    @MainActor static func main() async {
        let role=Array(CommandLine.arguments.dropFirst())
        guard role==["--owned-capture-v3"] || role==["--meeting-v1"],
              let parent=NativeCaptureParentIdentity.verify() else{exit(3)}
        // ScreenCaptureKit needs the connection to the window server that this makes. No icon in the Dock and no menu.
        _=NSApplication.shared.setActivationPolicy(.prohibited)
        if role==["--meeting-v1"] {await runMeetingProtocol(currentAuthority:{parent.current()});return}
        await runOwnedCaptureProtocol(NativeOwnedCapture(source:MacDisplayCaptureSource(),secureState:{NativeSecureFieldProbe.read()},
            currentAuthority:{parent.current()},request:{_=CGRequestScreenCaptureAccess()}))
    }
}
