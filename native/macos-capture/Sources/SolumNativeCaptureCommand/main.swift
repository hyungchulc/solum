import SolumScreenOCR

// Production capture is deliberately not armed by a command-line flag or by
// possession of inherited pipe descriptors. Test fixture is a separate target.
@main struct NativeCaptureCommand {
    @MainActor static func main() async {
        guard CommandLine.arguments.dropFirst().elementsEqual(["--owned-capture-v2"]),
              let parent=NativeCaptureParentIdentity.verifyInherited(),parent.current() else{return}
        // The authenticated v2 stream is diagnostic only: it has no native
        // source or writer bridge, never checks TCC/AX, and reports unavailable.
        // Do not enter the old v1 protocol or instantiate a capture source.
        await runOwnedCaptureV2(parent:parent)
    }
}
