import AppKit
import CoreText
import XCTest
@testable import SolumScreenOCR

final class CapturePrivacyTests: XCTestCase {
    private let editor = CaptureApp(name: "Editor", bundleID: "example.editor")
    private let bank = CaptureApp(name: "Bank", bundleID: "example.bank")
    private let rules = ScreenCapturePrivacy(enabled: true, excludedApps: ["Bank", "1Password"],
        excludedTitles: ["Private Browsing"], excludedNotificationApps: ["Authenticator"],
        excludedNotificationKeywords: ["OTP", "verification code", "인증번호"])

    private func context(title: String = "Plan", visible: [CaptureApp] = [], notifications: [CaptureApp] = [], visibleTitles: [String] = [],
                         inventory: Bool = true, identity: String = "test-window") -> ScreenCaptureContext {
        ScreenCaptureContext(activeApp: editor, windowTitle: title, windowIdentity: identity, displayID: 1,
            visibleApps: visible, visibleNotificationApps: notifications, visibleWindowTitles: visibleTitles, hasCompleteSourceInventory: inventory)
    }

    private func image(_ message: String) throws -> CGImage {
        let canvas = try XCTUnwrap(CGContext(data: nil, width: 1000, height: 220, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        canvas.setFillColor(CGColor(gray: 1, alpha: 1)); canvas.fill(CGRect(x: 0, y: 0, width: 1000, height: 220))
        canvas.textPosition = CGPoint(x: 45, y: 100)
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: message,
            attributes: [.font: NSFont.systemFont(ofSize: 43), .foregroundColor: NSColor.black]))
        CTLineDraw(line, canvas)
        return try XCTUnwrap(canvas.makeImage())
    }

    func testPreflightRequiresCompleteInventoryAndRejectsExcludedSources() {
        XCTAssertTrue(rules.preflight(context()))
        XCTAssertFalse(rules.preflight(context(visible: [bank])))
        XCTAssertFalse(rules.preflight(context(title: "Private Browsing")))
        XCTAssertFalse(rules.preflight(context(visibleTitles: ["Private Browsing - background"])))
        XCTAssertFalse(rules.preflight(context(notifications: [CaptureApp(name: "Authenticator", bundleID: "example.auth")])))
        XCTAssertFalse(rules.preflight(context(inventory: false)))
        XCTAssertFalse(rules.preflight(context(identity: "")))
        XCTAssertFalse(rules.preflight(context(visible: [CaptureApp(name: "", bundleID: "")])))
        let off = ScreenCapturePrivacy(enabled: false, excludedApps: [], excludedTitles: [],
            excludedNotificationApps: [], excludedNotificationKeywords: [])
        XCTAssertFalse(off.preflight(context()))
    }

    func testAWindowWithoutATitleIsAllowedAndTheRulesTellAppsAndTitlesApart() {
        XCTAssertTrue(rules.preflight(context(title: "")))
        XCTAssertTrue(rules.excludesApp(name: "Bank", bundleID: "example.bank"))
        XCTAssertTrue(rules.excludesApp(name: "Something", bundleID: "com.agilebits.onepassword"))
        XCTAssertFalse(rules.excludesApp(name: "Editor", bundleID: "example.editor"))
        XCTAssertTrue(rules.excludesTitle("Private Browsing - Shop"))
        XCTAssertFalse(rules.excludesTitle(""))
        XCTAssertFalse(rules.excludesTitle("Plan"))
    }

    func testPostOCRFilterMatchesShortRulesAsWordsAndSupportsKorean() {
        XCTAssertTrue(rules.permitsRecognizedText("footprint report"))
        XCTAssertFalse(rules.permitsRecognizedText("Your OTP is invented"))
        XCTAssertFalse(rules.permitsRecognizedText("Verification code example"))
        XCTAssertFalse(rules.permitsRecognizedText("인증번호 예시"))
    }

    func testBlockedFrameResetsIncrementalOCRAndNeverEmitsItsText() async throws {
        let session = ScreenOCRSession()
        let normal = try image("Quarterly plan")
        guard case .accepted(let first) = try await session.process(normal, context: context(), privacy: rules) else {
            return XCTFail("Expected allowed synthetic image")
        }
        XCTAssertTrue(first.text.contains("Quarterly plan"), first.text)
        XCTAssertNil(first.changedAreas)
        guard case .accepted(let unchanged) = try await session.process(normal, context: context(), privacy: rules) else {
            return XCTFail("Expected unchanged synthetic image")
        }
        XCTAssertEqual(unchanged.changedAreas, [])
        if case .accepted = try await session.process(normal, context: context(visible: [bank]), privacy: rules) {
            XCTFail("A visible excluded app must be refused")
        }
        guard case .accepted(let resumed) = try await session.process(normal, context: context(), privacy: rules) else {
            return XCTFail("Expected resumed synthetic image")
        }
        XCTAssertNil(resumed.changedAreas, "Denied frame must clear prior text/tiles")
        if case .accepted = try await session.process(image("Verification code example"), context: context(), privacy: rules) {
            XCTFail("A configured notification keyword in OCR must prevent emission")
        }
        guard case .accepted(let resumedAgain) = try await session.process(normal, context: context(), privacy: rules) else {
            return XCTFail("Expected resumed synthetic image")
        }
        XCTAssertNil(resumedAgain.changedAreas)
    }
}
