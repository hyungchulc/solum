import Foundation
import Speech

/// Native file recognition adapter. Never invokes requestAuthorization,
/// AVAudioEngine, microphone capture, or any alternate recognizer/provider.
/// If Apple cannot recognize locally the operation fails instead of falling back.
@MainActor
final class AppleLocalSpeechBackend: LocalSpeechBackend {
    init() {}

    var authorization: SpeechAuthorizationState {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: return .authorized
        case .denied: return .denied
        case .restricted: return .restricted
        case .notDetermined: return .notDetermined
        @unknown default: return .unknown
        }
    }

    private func recognizer(_ identifier: String) -> SFSpeechRecognizer? {
        guard authorization == .authorized,
              let recognizer = SFSpeechRecognizer(locale: Locale(identifier: identifier)) else { return nil }
        // A recognizer for a different locale is not an acceptable fallback.
        let canonical = { (value: String) in value.replacingOccurrences(of: "-", with: "_").lowercased() }
        guard canonical(recognizer.locale.identifier) == canonical(identifier) else { return nil }
        return recognizer
    }

    func capability(localeIdentifier: String) -> LocalSpeechCapability? {
        guard let recognizer = recognizer(localeIdentifier) else { return nil }
        return LocalSpeechCapability(available: recognizer.isAvailable,
                                     supportsOnDevice: recognizer.supportsOnDeviceRecognition)
    }

    var knownLanguages: [String] { SFSpeechRecognizer.supportedLocales().map(\.identifier) }

    func startOnDevice(fileURL: URL, localeIdentifier: String,
                              onEvent: @escaping @MainActor (LocalSpeechEvent) -> Void) throws -> any LocalSpeechTask {
        guard authorization == .authorized,
              let recognizer = recognizer(localeIdentifier),
              recognizer.supportsOnDeviceRecognition, recognizer.isAvailable,
              let file = LocalSpeechSession.checkedLocalFile(fileURL) else {
            throw NativeSpeechError.unavailable
        }
        let request = SFSpeechURLRecognitionRequest(url: file)
        // This literal is a required privacy invariant, not a preference.
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        let task = recognizer.recognitionTask(with: request) { result, error in
            let event: LocalSpeechEvent
            // An error is terminal even if a vendor callback supplies a result
            // with it. Do not expose the vendor error or a partial transcript.
            if error != nil { event = .failed }
            else if let result, result.isFinal {
                let words = result.bestTranscription
                event = .final(words.formattedString, .init(words: words.segments.map { (Double($0.confidence), $0.duration) }))
            }
            else { return }
            Task { @MainActor in onEvent(event) }
        }
        return AppleSpeechTask(recognizer: recognizer, task: task)
    }
}

private enum NativeSpeechError: Error { case unavailable }

@MainActor
private final class AppleSpeechTask: LocalSpeechTask {
    // Keep the recognizer alive for its recognition task.
    private let recognizer: SFSpeechRecognizer
    private let task: SFSpeechRecognitionTask

    init(recognizer: SFSpeechRecognizer, task: SFSpeechRecognitionTask) {
        self.recognizer = recognizer
        self.task = task
    }

    func cancel() { task.cancel() }
}
