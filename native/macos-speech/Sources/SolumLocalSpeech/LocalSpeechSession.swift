import Foundation

/// Read-only view of the platform authorization. The library never asks for permission.
public enum SpeechAuthorizationState: Equatable, Sendable {
    case authorized, denied, restricted, notDetermined, unknown
}

public struct LocalSpeechCapability: Equatable, Sendable {
    public let available: Bool
    public let supportsOnDevice: Bool
    public init(available: Bool, supportsOnDevice: Bool) {
        self.available = available
        self.supportsOnDevice = supportsOnDevice
    }
}

/// Fixed failure codes, never an OS error's possibly sensitive path or text.
public enum LocalSpeechFailure: Equatable, Sendable {
    case authorization(SpeechAuthorizationState)
    case invalidLocale, invalidFile, invalidTimeout, unavailable, onDeviceUnsupported
    case busy, recognitionFailed, emptyTranscript, transcriptTooLarge
}

/// How much of a sound was understood, and how surely. Of two languages that the same
/// sound was heard in, the one that was spoken explains more of it with more certainty.
public struct LocalSpeechSureness: Equatable, Sendable {
    /// From 0 to 1, over all words, each by how long it took to say it.
    public let confidence: Double
    /// How long the words that were recognized took.
    public let spokenMillis: Int
    public init(confidence: Double = 0, spokenMillis: Int = 0) {
        self.confidence = confidence
        self.spokenMillis = spokenMillis
    }

    init(words: [(confidence: Double, seconds: Double)]) {
        let seconds = words.reduce(0) { $0 + max(0, $1.seconds) }
        // Without times, each word counts the same.
        let sure = words.reduce(0) { $0 + $1.confidence * (seconds > 0 ? max(0, $1.seconds) : 1) }
        let all = seconds > 0 ? seconds : Double(words.count)
        self.init(confidence: all > 0 ? min(1, max(0, sure / all)) : 0,
                  spokenMillis: Int(min(seconds, 86_400) * 1000))
    }
}

public enum LocalSpeechOutcome: Equatable, Sendable {
    case transcribed(String, LocalSpeechSureness = .init())
    case failed(LocalSpeechFailure)
    case cancelled
    case timedOut
}

enum LocalSpeechEvent: Equatable, Sendable {
    case partial
    case final(String, LocalSpeechSureness = .init())
    case failed
}

/// Internal test seam: production callers cannot supply an alternate backend.
/// The framework adapter independently sets requiresOnDeviceRecognition to true.
@MainActor
protocol LocalSpeechTask: AnyObject {
    func cancel()
}

@MainActor
protocol LocalSpeechBackend: AnyObject {
    var authorization: SpeechAuthorizationState { get }
    func capability(localeIdentifier: String) -> LocalSpeechCapability?
    /// Every language that there is a recognizer for, on this Mac or elsewhere.
    var knownLanguages: [String] { get }
    func startOnDevice(fileURL: URL, localeIdentifier: String,
                       onEvent: @escaping @MainActor (LocalSpeechEvent) -> Void) throws -> any LocalSpeechTask
}

/// One explicitly requested on-device file transcription at a time. The caller
/// owns the file, authorization UI, and any subsequent persistence. The file
/// must remain immutable and at the same canonical local path for the entire
/// task. No microphone, permission prompt, network/provider fallback, or log.
///
/// The timeout bounds the callback wait; it is not a hard real-time guarantee
/// for platform API calls. Cancellation is best effort at the OS, but never
/// permits a late callback to produce a second result or complete another task.
@MainActor
public final class LocalSpeechSession {
    // The cancellation handler can execute on any thread. Linearize the
    // cancellation request and terminal acceptance here, not when a main
    // actor cleanup task eventually runs. No lock is held across backend calls.
    private final class CancellationState: @unchecked Sendable {
        private let lock = NSLock()
        private var cancelled = false
        private var completed = false

        func request() {
            lock.lock()
            defer { lock.unlock() }
            if !completed { cancelled = true }
        }

        var isCancelled: Bool {
            lock.lock()
            defer { lock.unlock() }
            return cancelled
        }

        func terminal(_ proposed: LocalSpeechOutcome) -> LocalSpeechOutcome {
            lock.lock()
            defer { lock.unlock() }
            completed = true
            return cancelled ? .cancelled : proposed
        }
    }

    private struct Pending {
        let id: UUID
        let continuation: CheckedContinuation<LocalSpeechOutcome, Never>
        let deadline: ContinuousClock.Instant
        let cancellation: CancellationState
        var task: (any LocalSpeechTask)?
        var timer: Task<Void, Never>?
    }

    private let backend: any LocalSpeechBackend
    private var pending: Pending?
    private static let maximumFileBytes = 256 * 1024 * 1024
    private static let maximumTranscriptBytes = 256 * 1024

    init(backend: any LocalSpeechBackend) {
        self.backend = backend
    }

    public convenience init() { self.init(backend: AppleLocalSpeechBackend()) }

    public var authorization: SpeechAuthorizationState { backend.authorization }

    public var isRecognizing: Bool { pending != nil }

    /// Checks only the requested locale's current local recognition capability.
    /// Unknown authorization never constructs a recognizer.
    public func capability(localeIdentifier: String) -> LocalSpeechCapability? {
        guard backend.authorization == .authorized, Self.validLocale(localeIdentifier) else { return nil }
        return backend.capability(localeIdentifier: localeIdentifier)
    }

    /// Of the languages that somebody may speak, best first, those that this Mac recognizes
    /// by itself now, at most three. Empty also without the permission of macOS.
    public func languages(_ wanted: [String]) -> [String] {
        guard backend.authorization == .authorized else { return [] }
        let known = backend.knownLanguages.map { $0.replacingOccurrences(of: "_", with: "-") }.sorted()
        var found: [String] = []
        for tag in wanted where found.count < 3 {
            guard let language = Self.recognizer(for: tag, among: known), !found.contains(language),
                  let can = backend.capability(localeIdentifier: language), can.available, can.supportsOnDevice else { continue }
            found.append(language)
        }
        return found
    }

    /// A Mac in Korea that is set to English prefers en-KR, which no recognizer has. Then it is
    /// the one for the region where most people write the language like that, such as en-US.
    nonisolated static func recognizer(for tag: String, among known: [String]) -> String? {
        if let same = known.first(where: { $0.caseInsensitiveCompare(tag) == .orderedSame }) { return same }
        func written(_ tag: String) -> Locale.Language { Locale.Language(identifier: Locale.Language(identifier: tag).maximalIdentifier) }
        let wanted = written(tag)
        let alike = known.filter { written($0).languageCode == wanted.languageCode && written($0).script == wanted.script }
        let usual = written(Locale.Language(languageCode: wanted.languageCode, script: wanted.script, region: nil).minimalIdentifier).region
        return alike.first { written($0).region == usual } ?? alike.first
    }

    public func cancelActive() {
        if let id = pending?.id { finish(id, .cancelled) }
    }

    public func transcribe(fileURL: URL, localeIdentifier: String,
                           timeout: Duration = .seconds(60)) async -> LocalSpeechOutcome {
        let id = UUID()
        let cancellation = CancellationState()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                func reject(_ proposed: LocalSpeechOutcome) {
                    continuation.resume(returning: cancellation.terminal(proposed))
                }
                guard !Task.isCancelled, !cancellation.isCancelled else { reject(.cancelled); return }
                guard pending == nil else { reject(.failed(.busy)); return }
                guard timeout > .zero, timeout <= .seconds(120) else { reject(.failed(.invalidTimeout)); return }
                let authorization = backend.authorization
                guard authorization == .authorized else { reject(.failed(.authorization(authorization))); return }
                guard Self.validLocale(localeIdentifier) else { reject(.failed(.invalidLocale)); return }
                guard let capability = backend.capability(localeIdentifier: localeIdentifier) else {
                    reject(.failed(.unavailable)); return
                }
                guard capability.supportsOnDevice else { reject(.failed(.onDeviceUnsupported)); return }
                guard capability.available else { reject(.failed(.unavailable)); return }
                guard let file = Self.checkedLocalFile(fileURL) else { reject(.failed(.invalidFile)); return }
                guard !Task.isCancelled, !cancellation.isCancelled else { reject(.cancelled); return }
                // Recheck authorization and local capability just before handing the
                // caller-owned file to the backend. No permission request is made.
                let liveAuthorization = backend.authorization
                guard liveAuthorization == .authorized else { reject(.failed(.authorization(liveAuthorization))); return }
                guard let live = backend.capability(localeIdentifier: localeIdentifier) else {
                    reject(.failed(.unavailable)); return
                }
                guard live.supportsOnDevice else { reject(.failed(.onDeviceUnsupported)); return }
                guard live.available else { reject(.failed(.unavailable)); return }
                guard Self.checkedLocalFile(file) != nil else { reject(.failed(.invalidFile)); return }
                guard !Task.isCancelled, !cancellation.isCancelled else { reject(.cancelled); return }
                let deadline = ContinuousClock.now + timeout
                pending = Pending(id: id, continuation: continuation, deadline: deadline, cancellation: cancellation)
                pending?.timer = Task { @MainActor [weak self] in
                    do { try await ContinuousClock().sleep(until: deadline) } catch { return }
                    self?.finish(id, .timedOut)
                }
                guard !cancellation.isCancelled else { finish(id, .cancelled); return }
                do {
                    let task = try backend.startOnDevice(fileURL: file, localeIdentifier: localeIdentifier) { [weak self] event in
                        self?.receive(id, event)
                    }
                    // A backend may synchronously emit a terminal callback before
                    // returning its handle. Never attach it to a later operation.
                    if pending?.id == id {
                        pending?.task = task
                        if cancellation.isCancelled { finish(id, .cancelled) }
                    } else { task.cancel() }
                } catch {
                    finish(id, .failed(.recognitionFailed))
                }
            }
        } onCancel: {
            cancellation.request()
            Task { @MainActor [weak self] in self?.finish(id, .cancelled) }
        }
    }

    private func receive(_ id: UUID, _ event: LocalSpeechEvent) {
        guard let current = pending, current.id == id else { return }
        guard !current.cancellation.isCancelled else { finish(id, .cancelled); return }
        // A delayed timer (e.g. a busy main actor) cannot make a callback
        // observed after the actual deadline win a race with the timeout.
        guard ContinuousClock.now < current.deadline else {
            finish(id, .timedOut); return
        }
        switch event {
        case .partial:
            return
        case .failed:
            finish(id, .failed(.recognitionFailed))
        case .final(let text, let sureness):
            let authorization = backend.authorization
            guard authorization == .authorized else {
                finish(id, .failed(.authorization(authorization))); return
            }
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                finish(id, .failed(.emptyTranscript)); return
            }
            guard text.utf8.count <= Self.maximumTranscriptBytes else {
                finish(id, .failed(.transcriptTooLarge)); return
            }
            finish(id, .transcribed(text, sureness))
        }
    }

    private func finish(_ id: UUID, _ outcome: LocalSpeechOutcome) {
        guard let current = pending, current.id == id else { return }
        // Clear ownership before cancelling: cancel itself can synchronously
        // generate an error callback. The continuation is completed once.
        let accepted = current.cancellation.terminal(outcome)
        pending = nil
        current.timer?.cancel()
        if case .transcribed = accepted {} else { current.task?.cancel() }
        current.continuation.resume(returning: accepted)
    }

    nonisolated static func validLocale(_ identifier: String) -> Bool {
        !identifier.isEmpty && identifier.utf8.count <= 100 &&
            identifier.utf8.allSatisfy { (65...90).contains($0) || (97...122).contains($0) ||
                (48...57).contains($0) || $0 == 45 || $0 == 95 }
    }

    static func checkedLocalFile(_ url: URL) -> URL? {
        guard url.isFileURL, url.host == nil || url.host == "",
              url.query == nil, url.fragment == nil, !url.hasDirectoryPath,
              url.path.hasPrefix("/") else { return nil }
        let standard = url.standardizedFileURL
        guard standard.path == url.path,
              standard.resolvingSymlinksInPath().path == standard.path else { return nil }
        do {
            // Start with a fresh URL rather than a caller's possibly cached
            // resource values (including the local-volume fact).
            let fresh = URL(fileURLWithPath: standard.path, isDirectory: false)
            let values = try fresh.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .volumeIsLocalKey, .fileSizeKey])
            guard values.isRegularFile == true, values.isSymbolicLink == false,
                  values.volumeIsLocal == true, let bytes = values.fileSize,
                  bytes > 0, bytes <= maximumFileBytes else { return nil }
            return fresh
        } catch {
            return nil
        }
    }
}
