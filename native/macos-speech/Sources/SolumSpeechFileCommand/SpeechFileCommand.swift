import Darwin
import Foundation
import SolumLocalSpeech

@main
struct SpeechFileCommand {
    // The trusted launcher sends one request then closes stdin. It must also
    // enforce its own process deadline and treat a missing result as failure.
    // Nothing is accepted from argv, including a path or permission request.
    @MainActor
    static func main() async {
        let input = CommandLine.arguments.count == 1 ? readRequest() : Data()
        let response = await LocalSpeechFileBridge.handle(input)
        // A broken/closed pipe is not success to the caller; no fallback log.
        do { try FileHandle.standardOutput.write(contentsOf: response) }
        catch { exit(1) }
    }

    private static func readRequest() -> Data {
        let limit = LocalSpeechFileBridge.maximumRequestBytes
        var input = Data()
        do {
            while let part = try FileHandle.standardInput.read(upToCount: min(4096, limit + 1 - input.count)), !part.isEmpty {
                input.append(part)
                if input.count > limit { return Data() }
            }
            return input
        } catch { return Data() }
    }
}
