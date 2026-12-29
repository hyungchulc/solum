import SolumScreenOCR

// Inert unless explicitly launched by the local daemon owner. Never asks for permission itself.
@main struct NativeCaptureCommand {
    @MainActor static func main() async {
        guard CommandLine.arguments.dropFirst().elementsEqual(["--owned-capture-v1"]) else { return }
        let owner=NativeOwnedCapture(source:MacWindowCaptureSource(),secureState:NativeSecureFieldProbe.read)
        await runOwnedCaptureProtocol(owner)
    }
}
