import CoreGraphics
import Foundation

/// A capture backend must identify the intended window and recheck the current policy
/// immediately before acquiring its pixels; it must not store or log a frame.
@MainActor
public protocol WindowCaptureSource: AnyObject {
    func hasPermission() -> Bool
    func currentContext() async throws -> ScreenCaptureContext?
    func acquire(expected: ScreenCaptureContext, privacy: ScreenCapturePrivacy) async throws -> CGImage?
}

public struct CapturedWindowFrame {
    public let image: CGImage
    public let context: ScreenCaptureContext
    public let ocr: ScreenOCRFrame
    /// Approximate acquisition-completion time; not delayed by subsequent OCR.
    public let timestamp: Date
}

public enum CaptureAttempt: Equatable, Sendable {
    case emitted, skipped, busy
}

/// Explicitly armed, optionally periodic, single-flight acquisition of an in-memory window frame.
/// No background service is registered by construction. This class neither grants permission
/// nor persists pixels/metadata; its onFrame callback is the synchronous handoff boundary.
@MainActor
public final class WindowCaptureSession {
    private let source: WindowCaptureSource
    private var privacy: ScreenCapturePrivacy?
    private var onFrame: ((CapturedWindowFrame) -> Void)?
    private var loop: Task<Void, Never>?
    private var generation: UInt64 = 0
    private var ocr = ScreenOCRSession()
    private var busy = false

    public var isActive: Bool { privacy != nil }
    public var isCapturing: Bool { busy }

    public init(source: WindowCaptureSource) {
        self.source = source
    }

    deinit { loop?.cancel() }

    /// Nil interval arms manual capture only; 1...300 seconds runs periodically.
    /// Changing policy replaces the generation and the OCR cache, invalidating in-flight work.
    /// This is opt-in and never presents an OS permission dialog.
    @discardableResult
    public func start(privacy: ScreenCapturePrivacy, interval: TimeInterval?,
                      onFrame: @escaping (CapturedWindowFrame) -> Void) -> Bool {
        pause()
        guard privacy.enabled, source.hasPermission() else { return false }
        if let interval, !interval.isFinite || !(1...300).contains(interval) { return false }
        self.privacy = privacy
        self.onFrame = onFrame
        if let interval {
            let token = generation
            loop = Task { @MainActor [weak self] in
                while !Task.isCancelled {
                    if let owner = self, owner.generation == token, owner.isActive {
                        _ = await owner.captureOnce()
                    } else { break }
                    // Do not keep the session alive across the sleep.
                    do { try await Task.sleep(for: .seconds(interval)) } catch { break }
                }
            }
        }
        return true
    }

    /// In-flight OS calls may not be cancellable. Invalidate their generation immediately;
    /// no new handoff can occur after this call and the next generation waits until they finish.
    public func pause() {
        generation &+= 1
        loop?.cancel()
        loop = nil
        privacy = nil
        onFrame = nil
        ocr = ScreenOCRSession()
    }

    private func stillAllowed(_ token: UInt64) -> Bool {
        generation == token && isActive && !Task.isCancelled && source.hasPermission()
    }

    private func discard(_ token: UInt64) -> CaptureAttempt {
        if generation == token { ocr = ScreenOCRSession() }
        return .skipped
    }

    @discardableResult
    public func captureOnce() async -> CaptureAttempt {
        guard let privacy, let onFrame else { return .skipped }
        guard !busy else { return .busy }
        let token = generation
        guard stillAllowed(token) else { return discard(token) }
        let reader = ocr
        busy = true
        defer { busy = false }
        do {
            guard let context = try await source.currentContext(), stillAllowed(token),
                  privacy.preflight(context) else { return discard(token) }
            guard let image = try await source.acquire(expected: context, privacy: privacy) else { return discard(token) }
            let acquiredAt = Date()
            guard stillAllowed(token), try await source.currentContext() == context,
                  stillAllowed(token) else { return discard(token) }
            guard case .accepted(let reading) = try await reader.process(image, context: context, privacy: privacy),
                  stillAllowed(token), try await source.currentContext() == context,
                  stillAllowed(token) else { return discard(token) }
            // No suspension between final policy/generation checks and handoff.
            // A downstream asynchronous writer must revalidate independently before persistence.
            onFrame(CapturedWindowFrame(image: image, context: context, ocr: reading, timestamp: acquiredAt))
            return .emitted
        } catch {
            return discard(token)
        }
    }
}
