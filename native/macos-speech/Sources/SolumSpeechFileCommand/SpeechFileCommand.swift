import Darwin
import Foundation
import SolumAppleModel
import SolumFileReading
import SolumLocalSpeech
import SolumMovieFrames

@main
struct SpeechFileCommand {
    // The trusted launcher sends one request then closes stdin. It must also
    // enforce its own process deadline and treat a missing result as failure.
    // Nothing is accepted from argv, including a path or permission request,
    // but for the one word that asks Apple's model, for the frames of a movie or for what is in a file instead.
    @MainActor
    static func main() async {
        if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "movie-frames" {
            await movieFrames()
            return
        }
        if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "apple-model" {
            await appleModel()
            return
        }
        if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "read-file" {
            await readFile()
            return
        }
        let input = CommandLine.arguments.count == 1 ? readRequest(LocalSpeechFileBridge.maximumRequestBytes) : Data()
        let response = await LocalSpeechFileBridge.handle(input)
        // A broken/closed pipe is not success to the caller; no fallback log.
        do { try FileHandle.standardOutput.write(contentsOf: response) }
        catch { exit(1) }
    }

    private static func movieFrames() async {
        let input = readRequest(MovieFrames.maximumRequestBytes)
        do {
            let known = try await MovieFrames.answer(input) { try FileHandle.standardOutput.write(contentsOf: $0) }
            if !known { exit(1) }
        } catch { exit(1) }
    }

    private static func appleModel() async {
        let input = readRequest(AppleModel.maximumRequestBytes)
        do {
            let known = try await AppleModel.answer(input) { try FileHandle.standardOutput.write(contentsOf: $0) }
            if !known { exit(1) }
        } catch { exit(1) }
    }

    private static func readFile() async {
        let input = readRequest(FileReading.maximumRequestBytes, at: 1024 * 1024)
        do {
            let known = try await FileReading.answer(input) { try FileHandle.standardOutput.write(contentsOf: $0) }
            if !known { exit(1) }
        } catch { exit(1) }
    }

    private static func readRequest(_ limit: Int, at once: Int = 4096) -> Data {
        var input = Data()
        do {
            while let part = try FileHandle.standardInput.read(upToCount: min(once, limit + 1 - input.count)), !part.isEmpty {
                input.append(part)
                if input.count > limit { return Data() }
            }
            return input
        } catch { return Data() }
    }
}
