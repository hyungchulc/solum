import Foundation
import CoreGraphics

/// A still picture of one display.
public struct CapturedScreen {
    public let image: CGImage
    /// Rows at the top of the picture that belong to the menu bar: left out of the text and the stored picture.
    public let menuBarRows: Int
    public init(image: CGImage, menuBarRows: Int) { self.image = image; self.menuBarRows = menuBarRows }
}

/// What finds the display that is meant and takes its pixels. Nothing here stores or logs a frame.
@MainActor
public protocol OwnedDisplayCaptureSource: AnyObject {
    /// Only the permission of macOS.
    func screenAllowed() -> Bool
    /// The permission, and a screen that is awake and not locked.
    func hasPermission() -> Bool
    /// The display that is meant and what a picture of it would hold under `privacy`. Nil when nothing may be taken now.
    func currentContext(privacy: ScreenCapturePrivacy, for purpose: CapturePurpose) async throws -> ScreenCaptureContext?
    /// Asks `authorize` right before it asks macOS for the pixels.
    func acquireOwned(expected: ScreenCaptureContext, privacy: ScreenCapturePrivacy, for purpose: CapturePurpose,
                      authorize: @MainActor () async -> Bool, secureAllowed: @MainActor () -> Bool) async throws -> CapturedScreen?
}

public struct NativeWireApp: Codable, Equatable, Sendable {
    public let name: String
    public let bundleId: String
    init(_ app: CaptureApp) { name = app.name; bundleId = app.bundleID }
}
public struct NativeWireContext: Codable, Equatable, Sendable {
    public let activeApp: NativeWireApp
    public let windowTitle: String
    public let windowIdentity: String
    public let displayId: UInt32
    public let visibleApps: [NativeWireApp]
    public let visibleNotificationApps: [NativeWireApp]
    public let visibleWindowTitles: [String]
    public let hasCompleteSourceInventory: Bool
    public let secureFieldActive: Bool
    public init(_ context: ScreenCaptureContext, secure: Bool) {
        activeApp = NativeWireApp(context.activeApp); windowTitle=context.windowTitle;windowIdentity=context.windowIdentity
        displayId=context.displayID;visibleApps=context.visibleApps.map(NativeWireApp.init)
        visibleNotificationApps=context.visibleNotificationApps.map(NativeWireApp.init)
        visibleWindowTitles=context.visibleWindowTitles;hasCompleteSourceInventory=context.hasCompleteSourceInventory
        secureFieldActive=secure
    }
}
public struct NativeWirePolicy: Codable, Equatable, Sendable {
    public let enabled: Bool
    public let excludedApps, excludedTitles, excludedNotificationApps, excludedNotificationKeywords: [String]
    public let skipSecureFields: Bool
    public var privacy: ScreenCapturePrivacy {
        ScreenCapturePrivacy(enabled: enabled, excludedApps: excludedApps, excludedTitles: excludedTitles,
                             excludedNotificationApps: excludedNotificationApps, excludedNotificationKeywords: excludedNotificationKeywords)
    }
    /// For the text of a question (#954). The words keep what came in a notice, such as a code, out of the recording that nobody
    /// looks at. Who asks has the screen in front of them, and one such word anywhere on it would leave every question unanswered.
    var questionPrivacy: ScreenCapturePrivacy {
        ScreenCapturePrivacy(enabled: enabled, excludedApps: excludedApps, excludedTitles: excludedTitles,
                             excludedNotificationApps: excludedNotificationApps, excludedNotificationKeywords: [])
    }
}
/// The picture of one capture, sent as soon as the pixels are there and before the text is read, so that it is stored at once.
public struct NativeWireFrame: Codable, Equatable, Sendable {
    public let context: NativeWireContext
    public let capturedAt: String
    /// The picture as HEIC (JPEG for a question, #954) in Base64.
    public let picture: String
    public init(context: NativeWireContext, capturedAt: String, picture: String) {
        self.context = context; self.capturedAt = capturedAt; self.picture = picture
    }
}
public struct NativeWireSample: Codable, Equatable, Sendable {
    public let context: NativeWireContext
    public let text: String
    public let capturedAt: String
    /// The picture as HEIC (JPEG for a question, #954) in Base64. Missing when it could not be made small enough.
    public let picture: String?
    public init(context:NativeWireContext,text:String,capturedAt:String,picture:String?=nil){
        self.context=context;self.text=text;self.capturedAt=capturedAt;self.picture=picture
    }
}
public enum NativeCaptureOutcome: Sendable {
    case taken(NativeWireSample)
    /// The same window without a changed pixel, so there is nothing new to keep.
    case unchanged
    case skipped
    /// Everything allowed it, and macOS gave no picture or no text.
    case failed
}

/// No pixels, permission requests, external calls or writes are made without an explicit prepare + daemon grant.
@MainActor
public final class NativeOwnedCapture: NativeCaptureProtocolOwner {
    private let source: OwnedDisplayCaptureSource
    private let secureState: @MainActor () -> NativeSecureFieldState
    private let currentAuthority: @MainActor () -> Bool
    private let request: @MainActor () -> Void
    private var prepared: (context: ScreenCaptureContext, purpose: CapturePurpose)?
    private var reader = ScreenOCRSession()
    public init(source: OwnedDisplayCaptureSource, secureState: @escaping @MainActor () -> NativeSecureFieldState,
                currentAuthority: @escaping @MainActor () -> Bool = {true}, request: @escaping @MainActor () -> Void = {}) {
        self.source=source;self.secureState=secureState;self.currentAuthority=currentAuthority;self.request=request
    }
    public func permitted() -> Bool { currentAuthority() && source.screenAllowed() }
    public func ask() { if currentAuthority() && !source.screenAllowed() { request() } }
    public func warm() async throws {
        guard permitted() else { return }
        try await reader.warm()
    }
    private func ready() -> Bool { currentAuthority() && source.hasPermission() }

    /// The display now, if the rules allow it with the titles that it has now.
    private func stillAllowed(_ expected: ScreenCaptureContext, _ policy: NativeWirePolicy, _ purpose: CapturePurpose) async -> Bool {
        guard ready(), let now=try? await source.currentContext(privacy: policy.privacy, for: purpose), now.isSameWindow(as:expected) else{return false}
        return ready() && policy.privacy.preflight(now)
    }
    /// What was read for the Timeline is compared with its next picture. A question has a reader of its own and leaves that one alone.
    private func forget(_ purpose: CapturePurpose) { if purpose == .timeline { reader=ScreenOCRSession() } }
    public func prepare(policy: NativeWirePolicy, for purpose: CapturePurpose = .timeline) async -> NativeWireContext? {
        prepared=nil
        guard policy.enabled, ready(), let context=try? await source.currentContext(privacy: policy.privacy, for: purpose), ready(),
              policy.privacy.preflight(context) else { forget(purpose);return nil }
        let secure=secureState().secureOrUnknown
        if secure && policy.skipSecureFields { forget(purpose) } else { prepared=(context,purpose) }
        // A password field is told, because solumd keeps a number of how often that happened, and nothing else.
        return NativeWireContext(context, secure:secure)
    }
    /// `fresh` when solumd did not keep the last one, so that a screen without a change since is not left out for good.
    /// `frame` sends the picture at once, right after the pixels are checked and before the text is read; when it answers false,
    /// nothing is read from the screen. The returned sample carries the text only (no picture), and only when it was read.
    /// The picture is HEIC at 0.85 for the Timeline and JPEG for a question.
    public func capture(policy: NativeWirePolicy, fresh: Bool, authorize: @MainActor (NativeWireContext) async -> Bool,
                        frame: @MainActor (NativeWireFrame) -> Bool) async -> NativeCaptureOutcome {
        guard let (expected,purpose)=prepared else{return .skipped}; prepared=nil
        let question=purpose != .timeline
        if fresh { forget(purpose) }
        let reader=question ? ScreenOCRSession() : self.reader
        var secureEver=false
        func secureAllowed() -> Bool {
            secureEver = secureState().secureOrUnknown || secureEver
            return (!secureEver || !policy.skipSecureFields) && self.currentAuthority()
        }
        func allowed() async -> Bool {
            guard secureAllowed(), await stillAllowed(expected,policy,purpose) else{return false}
            return secureAllowed()
        }
        var kept=false
        defer { if !kept { forget(purpose) } }
        guard policy.enabled, await allowed() else{return .skipped}
        do {
            guard let screen=try await source.acquireOwned(expected:expected,privacy:policy.privacy,for:purpose,authorize:{
                guard await allowed() else{return false}
                return await authorize(NativeWireContext(expected,secure:secureEver))
            },secureAllowed:secureAllowed) else{return .skipped}
            let image=screen.image
            let captured=Date()
            // Immediate check before any OCR, then again after potentially suspended work.
            guard await allowed() else{return .skipped}
            // Nothing new: the screen below the menu bar is the one the last text and picture were taken of.
            if await reader.isUnchanged(image, context: expected, privacy: policy.privacy, ignoringTopRows: screen.menuBarRows) {
                kept=true
                return .unchanged
            }
            let time=ISO8601DateFormatter();time.formatOptions=[.withInternetDateTime,.withFractionalSeconds];time.timeZone=TimeZone(secondsFromGMT:0)
            let at=time.string(from:captured),context=NativeWireContext(expected,secure:secureEver)
            // The picture goes before the text is read, so that it is stored or drawn on while macOS still reads the text.
            let picture=question ? CapturePicture.jpeg(image,cutTop:screen.menuBarRows) : CapturePicture.heic(image,cutTop:screen.menuBarRows)
            if let picture, !frame(NativeWireFrame(context:context,capturedAt:at,picture:picture.base64EncodedString())) { return .skipped }
            if question {
                guard picture != nil else{return .skipped}
                // It was allowed when it was taken. By now the overlay that shows it is in front, so the screen is not asked again.
                // A text that could not be read leaves the picture without one.
                let read=try? await reader.process(image,context:expected,privacy:policy.questionPrivacy,ignoringTopRows:screen.menuBarRows)
                guard currentAuthority() else{return .skipped}
                var text=""
                if case .accepted(let result)=read { text=result.text }
                return .taken(NativeWireSample(context:context,text:text,capturedAt:at))
            }
            guard case .accepted(let result)=try await reader.process(image,context:expected,privacy:policy.privacy,ignoringTopRows:screen.menuBarRows),
                  await allowed() else{return .skipped}
            kept=true
            if let areas=result.changedAreas, areas.isEmpty { return .unchanged }
            return .taken(NativeWireSample(context:NativeWireContext(expected,secure:secureEver),text:result.text,capturedAt:at))
        } catch is CancellationError { return .skipped } catch { return ready() ? .failed : .skipped }
    }
}
