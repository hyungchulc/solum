import Foundation
import CoreGraphics

/// A still picture of the display in use.
public struct CapturedScreen {
    public let image: CGImage
    /// Rows at the top of the picture that belong to the menu bar: left out of the text and the stored picture.
    public let menuBarRows: Int
    public init(image: CGImage, menuBarRows: Int) { self.image = image; self.menuBarRows = menuBarRows }
}

/// What finds the display in use and takes its pixels. Nothing here stores or logs a frame.
@MainActor
public protocol OwnedDisplayCaptureSource: AnyObject {
    /// Only the permission of macOS.
    func screenAllowed() -> Bool
    /// The permission, and a screen that is awake and not locked.
    func hasPermission() -> Bool
    /// The display in use and what a picture of it would hold under `privacy`. Nil when nothing is recorded now.
    func currentContext(privacy: ScreenCapturePrivacy) async throws -> ScreenCaptureContext?
    /// Asks `authorize` right before it asks macOS for the pixels.
    func acquireOwned(expected: ScreenCaptureContext, privacy: ScreenCapturePrivacy,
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
}
/// The picture of one capture, sent as soon as the pixels are there and before the text is read, so that it is stored at once.
public struct NativeWireFrame: Codable, Equatable, Sendable {
    public let context: NativeWireContext
    public let capturedAt: String
    /// The picture as HEIC (JPEG for the frozen screen of #954) in Base64.
    public let picture: String
    public init(context: NativeWireContext, capturedAt: String, picture: String) {
        self.context = context; self.capturedAt = capturedAt; self.picture = picture
    }
}
public struct NativeWireSample: Codable, Equatable, Sendable {
    public let context: NativeWireContext
    public let text: String
    public let capturedAt: String
    /// The picture as HEIC (JPEG for the frozen screen of #954) in Base64. Missing when it could not be made small enough.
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
}

/// No pixels, permission requests, external calls or writes are made without an explicit prepare + daemon grant.
@MainActor
public final class NativeOwnedCapture: NativeCaptureProtocolOwner {
    private let source: OwnedDisplayCaptureSource
    private let secureState: @MainActor () -> NativeSecureFieldState
    private let currentAuthority: @MainActor () -> Bool
    private let request: @MainActor () -> Void
    private var prepared: ScreenCaptureContext?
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

    /// The display in use now, if the rules allow it with the titles that it has now.
    private func stillAllowed(_ expected: ScreenCaptureContext, _ policy: NativeWirePolicy) async -> Bool {
        guard ready(), let now=try? await source.currentContext(privacy: policy.privacy), now.isSameWindow(as:expected) else{return false}
        return ready() && policy.privacy.preflight(now)
    }
    public func prepare(policy: NativeWirePolicy) async -> NativeWireContext? {
        prepared=nil
        guard policy.enabled, ready(), let context=try? await source.currentContext(privacy: policy.privacy), ready(),
              policy.privacy.preflight(context) else { reader=ScreenOCRSession();return nil }
        let secure=secureState().secureOrUnknown
        if secure && policy.skipSecureFields { reader=ScreenOCRSession() } else { prepared=context }
        // A password field is told, because solumd keeps a number of how often that happened, and nothing else.
        return NativeWireContext(context, secure:secure)
    }
    /// `fresh` when solumd did not keep the last one, so that a screen without a change since is not left out for good.
    /// `picture` is the format solumd asked for: HEIC at 0.85 for a stored capture, JPEG for the frozen screen of #954.
    /// `frame` sends the picture at once, right after the pixels are checked and before the text is read; when it answers false,
    /// nothing is read from the screen. The returned sample carries the text only (no picture), and only when it was read.
    public func capture(policy: NativeWirePolicy, fresh: Bool, picture format: CapturePictureFormat = .heic,
                        authorize: @MainActor (NativeWireContext) async -> Bool,
                        frame: @MainActor (NativeWireFrame) -> Bool) async -> NativeCaptureOutcome {
        guard let expected=prepared else{return .skipped}; prepared=nil
        if fresh { reader=ScreenOCRSession() }
        var secureEver=false
        func secureAllowed() -> Bool {
            secureEver = secureState().secureOrUnknown || secureEver
            return (!secureEver || !policy.skipSecureFields) && self.currentAuthority()
        }
        var kept=false
        defer { if !kept { reader=ScreenOCRSession() } }
        guard policy.enabled, secureAllowed(), await stillAllowed(expected,policy), secureAllowed() else{return .skipped}
        do {
            guard let screen=try await source.acquireOwned(expected:expected,privacy:policy.privacy,authorize:{
                guard secureAllowed(), await self.stillAllowed(expected,policy), secureAllowed() else{return false}
                return await authorize(NativeWireContext(expected,secure:secureEver))
            },secureAllowed:secureAllowed) else{return .skipped}
            let image=screen.image
            let captured=Date()
            // Immediate check before any OCR, then again after potentially suspended work.
            guard secureAllowed(), await stillAllowed(expected,policy), secureAllowed() else{return .skipped}
            // Nothing new: the screen below the menu bar is the one the last text and picture were taken of.
            if await reader.isUnchanged(image, context: expected, privacy: policy.privacy, ignoringTopRows: screen.menuBarRows) {
                kept=true
                return .unchanged
            }
            let time=ISO8601DateFormatter();time.formatOptions=[.withInternetDateTime,.withFractionalSeconds];time.timeZone=TimeZone(secondsFromGMT:0)
            let at=time.string(from:captured)
            // The picture goes before the text is read, so that it is stored while macOS still reads the text.
            let picture=format == .jpeg ? CapturePicture.jpeg(image,cutTop:screen.menuBarRows) : CapturePicture.heic(image,cutTop:screen.menuBarRows)
            if let picture,
               !frame(NativeWireFrame(context:NativeWireContext(expected,secure:secureEver),capturedAt:at,picture:picture.base64EncodedString())) {
                return .skipped
            }
            guard case .accepted(let result)=try await reader.process(image,context:expected,privacy:policy.privacy,ignoringTopRows:screen.menuBarRows),
                  secureAllowed(), await stillAllowed(expected,policy), secureAllowed() else{return .skipped}
            kept=true
            if let areas=result.changedAreas, areas.isEmpty { return .unchanged }
            return .taken(NativeWireSample(context:NativeWireContext(expected,secure:secureEver),text:result.text,capturedAt:at))
        } catch { return .skipped }
    }
}
