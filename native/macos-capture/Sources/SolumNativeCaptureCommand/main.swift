import SolumScreenOCR

// Production capture is deliberately not armed by a command-line flag or by
// possession of inherited pipe descriptors. Test fixture is a separate target.
@main struct NativeCaptureCommand {
    @MainActor static func main() async {
        guard CommandLine.arguments.dropFirst().elementsEqual(["--owned-capture-v2"]),
              let parent=NativeCaptureParentIdentity.verifyInherited(),parent.current() else{return}
        // Even a signed direct peer is only identity, not recording consent.
        // Until the native host proves its retained child and binds its direct
        // user action to a fresh session/receipt, do not instantiate a source,
        // inspect TCC/AX, read metadata or enter the old v1 protocol.
        return
    }
}
