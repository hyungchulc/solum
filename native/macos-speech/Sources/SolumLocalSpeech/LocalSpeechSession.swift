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

public enum LocalSpeechOutcome: Equatable, Sendable {
    case transcribed(String)
    case failed(LocalSpeechFailure)
    case cancelled
    case timedOut
}

enum LocalSpeechEvent: Equatable, Sendable {
    case partial
    case final(String)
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
    private struct Pending {
        let id: UUID
        let continuation: CheckedContinuation<LocalSpeechOutcome, Never>
        let deadline: ContinuousClock.Instant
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

    public func cancelActive() {
        if let id = pending?.id { finish(id, .cancelled) }
    }

    public func transcribe(fileURL: URL, localeIdentifier: String,
                           timeout: Duration = .seconds(60)) async -> LocalSpeechOutcome {
        if Task.isCancelled { return .cancelled }
        guard pending == nil else { return .failed(.busy) }
        guard timeout > .zero, timeout <= .seconds(120) else { return .failed(.invalidTimeout) }
        let authorization = backend.authorization
        guard authorization == .authorized else { return .failed(.authorization(authorization)) }
        guard Self.validLocale(localeIdentifier) else { return .failed(.invalidLocale) }
        guard let capability = backend.capability(localeIdentifier: localeIdentifier) else { return .failed(.unavailable) }
        guard capability.supportsOnDevice else { return .failed(.onDeviceUnsupported) }
        guard capability.available else { return .failed(.unavailable) }
        guard let file = Self.checkedLocalFile(fileURL) else { return .failed(.invalidFile) }

        let id = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                guard !Task.isCancelled else { continuation.resume(returning: .cancelled); return }
                guard pending == nil else { continuation.resume(returning: .failed(.busy)); return }
                // Recheck authorization and local capability just before handing the
                // caller-owned file to the backend. No permission request is made.
                let liveAuthorization = backend.authorization
                guard liveAuthorization == .authorized else {
                    continuation.resume(returning: .failed(.authorization(liveAuthorization))); return
                }
                guard let live = backend.capability(localeIdentifier: localeIdentifier) else {
                    continuation.resume(returning: .failed(.unavailable)); return
                }
                guard live.supportsOnDevice else {
                    continuation.resume(returning: .failed(.onDeviceUnsupported)); return
                }
                guard live.available else {
                    continuation.resume(returning: .failed(.unavailable)); return
                }
                guard Self.checkedLocalFile(file) != nil else {
                    continuation.resume(returning: .failed(.invalidFile)); return
                }
                guard !Task.isCancelled else { continuation.resume(returning: .cancelled); return }
                let deadline = ContinuousClock.now + timeout
                pending = Pending(id: id, continuation: continuation, deadline: deadline)
                pending?.timer = Task { @MainActor [weak self] in
                    do { try await ContinuousClock().sleep(until: deadline) } catch { return }
                    self?.finish(id, .timedOut)
                }
                do {
                    let task = try backend.startOnDevice(fileURL: file, localeIdentifier: localeIdentifier) { [weak self] event in
                        self?.receive(id, event)
                    }
                    // A backend may synchronously emit a terminal callback before
                    // returning its handle. Never attach it to a later operation.
                    if pending?.id == id { pending?.task = task }
                    else { task.cancel() }
                } catch {
                    finish(id, .failed(.recognitionFailed))
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(id, .cancelled) }
        }
    }

    private func receive(_ id: UUID, _ event: LocalSpeechEvent) {
        guard let current = pending, current.id == id else { return }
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
        case .final(let text):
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
            finish(id, .transcribed(text))
        }
    }

    private func finish(_ id: UUID, _ outcome: LocalSpeechOutcome) {
        guard let current = pending, current.id == id else { return }
        // Clear ownership before cancelling: cancel itself can synchronously
        // generate an error callback. The continuation is completed once.
        pending = nil
        current.timer?.cancel()
        if case .transcribed = outcome {} else { current.task?.cancel() }
        current.continuation.resume(returning: outcome)
    }

    private static func validLocale(_ identifier: String) -> Bool {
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
