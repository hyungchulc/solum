import AppKit
import SolumScreenOCR

/// The part of the Mac app that looks at the screen, and under its other name sees who uses the microphone and hears a call app. solumd starts it and talks to it over the pipes that it was started with.
/// Started by anything else or under another name, it ends before it has asked macOS for anything.
@main struct NativeCaptureCommand {
    @MainActor static func main() async {
        guard let helper=CaptureHelper(arguments:Array(CommandLine.arguments.dropFirst())),
              let parent=NativeCaptureParentIdentity.verify(helper) else{exit(3)}
        // ScreenCaptureKit needs the connection to the window server that this makes. No icon in the Dock and no menu.
        _=NSApplication.shared.setActivationPolicy(.prohibited)
        if helper == .meeting {await runMeetingProtocol(currentAuthority:{parent.current()});return}
        await runOwnedCaptureProtocol(NativeOwnedCapture(source:MacDisplayCaptureSource(),secureState:{NativeSecureFieldProbe.read()},
            currentAuthority:{parent.current()},request:{_=CGRequestScreenCaptureAccess()}))
    }
}
