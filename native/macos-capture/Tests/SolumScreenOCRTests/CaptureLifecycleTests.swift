import AppKit
import CoreText
import XCTest
@testable import SolumScreenOCR

@MainActor
private final class FakeWindowSource: WindowCaptureSource {
    var permission = true
    var context: ScreenCaptureContext?
    var calls = 0
    var image: CGImage
    var afterAcquire: (() async -> Void)?
    var contextReadCount = 0
    var beforeContextRead: ((Int) -> Void)?
    init(context: ScreenCaptureContext, image: CGImage) {
        self.context = context
        self.image = image
    }
    func hasPermission() -> Bool { permission }
    func currentContext() async throws -> ScreenCaptureContext? {
        contextReadCount += 1
        beforeContextRead?(contextReadCount)
        return context
    }
    func acquire(expected: ScreenCaptureContext, privacy: ScreenCapturePrivacy) async throws -> CGImage? {
        calls += 1
        await afterAcquire?()
        return image
    }
}

@MainActor
final class CaptureLifecycleTests: XCTestCase {
    private func context(_ name: String = "Editor", title: String = "Plan", identity: String = "window-1") -> ScreenCaptureContext {
        ScreenCaptureContext(activeApp: CaptureApp(name: name, bundleID: "example." + name.lowercased()),
            windowTitle: title, windowIdentity: identity, displayID: 1, visibleApps: [],
            visibleNotificationApps: [], visibleWindowTitles: [title], hasCompleteSourceInventory: true)
    }
    private func privacy(enabled: Bool = true) -> ScreenCapturePrivacy {
        ScreenCapturePrivacy(enabled: enabled, excludedApps: ["Bank"], excludedTitles: ["Private Browsing"],
            excludedNotificationApps: ["Authenticator"], excludedNotificationKeywords: ["verification code"])
    }
    private func image(_ message: String = "Synthetic project plan") throws -> CGImage {
        let canvas = try XCTUnwrap(CGContext(data: nil, width: 900, height: 180, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        canvas.setFillColor(CGColor(gray: 1, alpha: 1)); canvas.fill(CGRect(x: 0, y: 0, width: 900, height: 180))
        canvas.textPosition = CGPoint(x: 35, y: 70)
        CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: message,
            attributes: [.font: NSFont.systemFont(ofSize: 38), .foregroundColor: NSColor.black])), canvas)
        return try XCTUnwrap(canvas.makeImage())
    }

    func testExplicitStartAndPermissionAreRequiredBeforeAcquisition() async throws {
        let source = FakeWindowSource(context: context(), image: try image())
        let session = WindowCaptureSession(source: source)
        var frames: [CapturedWindowFrame] = []
        let before = await session.captureOnce()
        XCTAssertEqual(before, .skipped)
        XCTAssertEqual(source.calls, 0)
        source.permission = false
        XCTAssertFalse(session.start(privacy: privacy(), interval: nil) { frames.append($0) })
        let denied = await session.captureOnce()
        XCTAssertEqual(denied, .skipped)
        XCTAssertEqual(source.calls, 0)
        source.permission = true
        XCTAssertFalse(session.start(privacy: privacy(enabled: false), interval: nil) { frames.append($0) })
        XCTAssertTrue(session.start(privacy: privacy(), interval: nil) { frames.append($0) })
        let outcome = await session.captureOnce()
        XCTAssertEqual(outcome, .emitted)
        XCTAssertEqual(source.calls, 1)
        XCTAssertEqual(frames.count, 1)
        XCTAssertTrue(frames[0].ocr.text.contains("Synthetic project plan"))
        session.pause()
        let paused = await session.captureOnce()
        XCTAssertEqual(paused, .skipped)
        XCTAssertEqual(source.calls, 1)
    }

    func testPrivacyExclusionsAndContextChangesDiscardBeforeEmission() async throws {
        let source = FakeWindowSource(context: context("Bank"), image: try image())
        let session = WindowCaptureSession(source: source)
        var frames: [CapturedWindowFrame] = []
        XCTAssertTrue(session.start(privacy: privacy(), interval: nil) { frames.append($0) })
        let blocked = await session.captureOnce()
        XCTAssertEqual(blocked, .skipped)
        XCTAssertEqual(source.calls, 0, "excluded app must not reach image acquisition")
        source.context = context()
        source.afterAcquire = { source.context = self.context(title: "Private Browsing") }
        let changed = await session.captureOnce()
        XCTAssertEqual(changed, .skipped)
        XCTAssertEqual(source.calls, 1)
        XCTAssertTrue(frames.isEmpty, "a frame from a changed context cannot be handed off")
        source.context = context()
        source.afterAcquire = nil
        source.image = try image("Verification code example")
        let keyword = await session.captureOnce()
        XCTAssertEqual(keyword, .skipped)
        XCTAssertTrue(frames.isEmpty)
        session.pause()
    }

    func testContextChangeAfterOCRIsRefusedAndTimestampPrecedesFinalRecheck() async throws {
        let source = FakeWindowSource(context: context(), image: try image())
        let session = WindowCaptureSession(source: source)
        var frames: [CapturedWindowFrame] = []
        var recheckedAt: Date?
        source.beforeContextRead = { count in
            if count == 3 { recheckedAt = Date(); source.context = self.context(identity: "another-window") }
        }
        XCTAssertTrue(session.start(privacy: privacy(), interval: nil) { frames.append($0) })
        let changed = await session.captureOnce()
        XCTAssertEqual(changed, .skipped)
        XCTAssertTrue(frames.isEmpty)
        source.context = context()
        source.contextReadCount = 0
        source.beforeContextRead = { count in if count == 3 { recheckedAt = Date() } }
        let allowed = await session.captureOnce()
        XCTAssertEqual(allowed, .emitted)
        XCTAssertLessThanOrEqual(try XCTUnwrap(frames.first?.timestamp), try XCTUnwrap(recheckedAt))
        session.pause()
    }

    func testPeriodicCaptureStopsAfterPauseAndRejectsInvalidIntervals() async throws {
        let source = FakeWindowSource(context: context(), image: try image())
        let session = WindowCaptureSession(source: source)
        var frames = 0
        XCTAssertFalse(session.start(privacy: privacy(), interval: 0) { _ in frames += 1 })
        XCTAssertTrue(session.start(privacy: privacy(), interval: 1) { _ in frames += 1 })
        for _ in 0..<100 where frames == 0 { try await Task.sleep(for: .milliseconds(25)) }
        XCTAssertEqual(frames, 1)
        session.pause()
        let calls = source.calls
        try await Task.sleep(for: .milliseconds(1100))
        XCTAssertEqual(source.calls, calls, "paused timer must not start another capture")
    }

    func testPermissionRevocationDuringAcquisitionRefusesHandoff() async throws {
        let source = FakeWindowSource(context: context(), image: try image())
        let session = WindowCaptureSession(source: source)
        var frames = 0
        source.afterAcquire = { source.permission = false }
        XCTAssertTrue(session.start(privacy: privacy(), interval: nil) { _ in frames += 1 })
        let attempt = await session.captureOnce()
        XCTAssertEqual(attempt, .skipped)
        XCTAssertEqual(frames, 0)
        session.pause()
    }

    func testPauseInvalidatesInFlightFrameAndPreventsOverlap() async throws {
        let source = FakeWindowSource(context: context(), image: try image())
        let session = WindowCaptureSession(source: source)
        var frames: [CapturedWindowFrame] = []
        var suspended: CheckedContinuation<Void, Never>?
        source.afterAcquire = { await withCheckedContinuation { suspended = $0 } }
        XCTAssertTrue(session.start(privacy: privacy(), interval: nil) { frames.append($0) })
        let pending = Task { await session.captureOnce() }
        for _ in 0..<100 where suspended == nil { await Task.yield() }
        guard let suspended else { return XCTFail("fake capture did not suspend") }
        let duplicate = await session.captureOnce()
        XCTAssertEqual(duplicate, .busy)
        session.pause()
        suspended.resume()
        let old = await pending.value
        XCTAssertEqual(old, .skipped)
        XCTAssertEqual(source.calls, 1)
        XCTAssertTrue(frames.isEmpty)
    }
}
