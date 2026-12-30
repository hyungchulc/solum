import AppKit
import AVFoundation
import CoreGraphics

public struct NativeMicrophoneStop: Sendable, Equatable {
    public let lease: UUID
    /// The graph stopped and all accepted PCM was confirmed; false is partial.
    public let complete: Bool
}

public enum NativeMicrophoneFailure: Error {
    case unavailable, unsupportedSystemAudio, staleLease, preparationFailed, startFailed
}

/// Real macOS microphone source, intentionally not registered in the app.
/// The trusted host must supply an exact verified meeting lease and a
/// thread-safe, nonblocking gate including explicit device opt-in, verified
/// joined/ended source identity, unlocked session and visible Stop indicator.
/// No requestAuthorization, screen/system audio, user path or network call.
@MainActor
public final class MacMeetingMicrophone {
    private var engine: AVAudioEngine?
    private var mailbox: PCMAckMailbox?
    private var lease: UUID?
    private var lastStop: NativeMicrophoneStop?
    private var gate: (@Sendable () -> Bool)?
    private var onInterruption: (@Sendable (UUID) -> Void)?
    private var interruptionNotified = false
    private var observers: [NSObjectProtocol] = []
    private var configuration: NSObjectProtocol?
    private var activationDeadline: Task<Void,Never>?

    public init() {}
    public static func alreadyAuthorized() -> Bool {
        AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
    }
    private static func onConsole() -> Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
              session[kCGSessionOnConsoleKey as String] as? Bool == true,
              session["CGSSessionScreenIsLocked"] as? Bool != true else { return false }
        // The host gate independently requires known active/unlocked state.
        return true
    }
    public func start(lease requested: UUID, includesSystemAudio: Bool,
                      trustedGate: @escaping @Sendable () -> Bool,
                      onInterruption: @escaping @Sendable (UUID) -> Void) throws {
        guard !includesSystemAudio else { throw NativeMicrophoneFailure.unsupportedSystemAudio }
        guard lease == nil, Self.alreadyAuthorized(), Self.onConsole(), trustedGate() else { throw NativeMicrophoneFailure.unavailable }
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard let converter = MeetingPCMConverter(input: format) else { throw NativeMicrophoneFailure.preparationFailed }
        let mailbox = PCMAckMailbox(lease: requested)
        self.engine = engine; self.mailbox = mailbox; self.lease = requested; self.gate = trustedGate; self.lastStop = nil
        self.onInterruption = onInterruption; self.interruptionNotified = false
        let fault: @Sendable () -> Void = { [weak self] in
            // No private audio/log/path or OS error is surfaced here.
            Task { @MainActor [weak self] in _ = self?.stop(lease: requested, normal: false) }
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: nil) { buffer, _ in
            // Consent/source revocation is checked even while waiting for the
            // startup acknowledgement, when no sample may be retained.
            guard trustedGate() else { if mailbox.fail() { fault() }; return }
            guard mailbox.isAccepting() else { return } // start is not an acknowledgement
            guard let bytes = converter.convert(buffer) else { if mailbox.fail() { fault() }; return }
            if !bytes.isEmpty, !mailbox.append(bytes) { fault() }
        }
        observeInterruptions(engine: engine, lease: requested)
        do {
            guard Self.alreadyAuthorized(), Self.onConsole(), trustedGate() else { throw NativeMicrophoneFailure.unavailable }
            engine.prepare()
            try engine.start()
            guard engine.isRunning, Self.alreadyAuthorized(), Self.onConsole(), trustedGate() else {
                throw NativeMicrophoneFailure.startFailed
            }
            // An abandoned startup never leaves an unacknowledged input open.
            activationDeadline = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                guard let self, self.lease == requested, self.mailbox?.isAccepting() != true else { return }
                _ = self.stop(lease: requested, normal: false)
            }
        } catch {
            _ = stop(lease: requested, normal: false)
            throw NativeMicrophoneFailure.startFailed
        }
    }

    /// Host calls only after existing owned lease policy accepts startup.
    public func activate(lease requested: UUID) -> Bool {
        guard lease == requested, engine?.isRunning == true, Self.alreadyAuthorized(), Self.onConsole(), gate?() == true else {
            if lease == requested { _ = stop(lease: requested, normal: false) }
            return false
        }
        guard mailbox?.activate() == true else {
            _ = stop(lease: requested, normal: false); return false
        }
        activationDeadline?.cancel(); activationDeadline = nil
        return true
    }
    /// The host writes this chunk through the matching One DB lease before ack.
    /// Repeated next() returns the same bytes and offset until confirmed.
    public func next(lease requested: UUID) -> OwnedPCMChunk? {
        guard lease == requested else { return nil }
        guard Self.alreadyAuthorized(), Self.onConsole(), gate?() == true else {
            _ = stop(lease: requested, normal: false); return nil
        }
        return mailbox?.peek()
    }
    public func acknowledge(lease requested: UUID, offset: UInt64, count: Int) -> Bool {
        guard lease == requested else { return false }
        guard Self.alreadyAuthorized(), Self.onConsole(), gate?() == true,
              mailbox?.ack(offset: offset, count: count) == true else {
            _ = stop(lease: requested, normal: false); return false
        }
        return true
    }
    /// Exact stale leases cannot stop a later source. A normal stop with an
    /// unacknowledged mailbox is partial; no final PCM is silently invented.
    public func stop(lease requested: UUID, normal: Bool) -> NativeMicrophoneStop? {
        if lease != requested { return lastStop?.lease == requested ? lastStop : nil }
        guard let engine, let mailbox else { return nil }
        activationDeadline?.cancel(); activationDeadline = nil
        let complete = mailbox.close(normal: normal && Self.alreadyAuthorized() && Self.onConsole())
        // Notify the trusted host even when native stop confirmation is not yet
        // available. This closes its recording admission before any late sample.
        let notify = !normal && !interruptionNotified ? onInterruption : nil
        if !normal { interruptionNotified = true }
        engine.stop()
        if let notify { Task { notify(requested) } }
        guard !engine.isRunning else { return nil } // uncertain stop blocks another start
        engine.inputNode.removeTap(onBus: 0)
        clearObservers()
        self.engine = nil; self.mailbox = nil; self.lease = nil; self.gate = nil; self.onInterruption = nil
        let receipt = NativeMicrophoneStop(lease: requested, complete: complete)
        lastStop = receipt
        return receipt
    }
    private func observeInterruptions(engine: AVAudioEngine, lease: UUID) {
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in _ = self?.stop(lease: lease, normal: false) }
            })
        }
        configuration = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            Task { @MainActor in _ = self?.stop(lease: lease, normal: false) }
        }
    }
    private func clearObservers() {
        for item in observers { NSWorkspace.shared.notificationCenter.removeObserver(item) }
        observers.removeAll()
        if let configuration { NotificationCenter.default.removeObserver(configuration); self.configuration = nil }
    }
    deinit {
        activationDeadline?.cancel()
        engine?.stop()
        for item in observers { NSWorkspace.shared.notificationCenter.removeObserver(item) }
        if let configuration { NotificationCenter.default.removeObserver(configuration) }
    }
}
