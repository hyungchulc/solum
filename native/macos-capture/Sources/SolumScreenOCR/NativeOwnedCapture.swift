import Foundation
import CoreGraphics

@MainActor
public protocol OwnedWindowCaptureSource: WindowCaptureSource {
    func acquireOwned(expected: ScreenCaptureContext, privacy: ScreenCapturePrivacy,
                      authorize: @MainActor () async -> Bool, secureAllowed: @MainActor () -> Bool) async throws -> CGImage?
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
public struct NativeWireSample: Codable, Equatable, Sendable {
    public let context: NativeWireContext
    public let text: String
    public let capturedAt: String
    public init(context:NativeWireContext,text:String,capturedAt:String){self.context=context;self.text=text;self.capturedAt=capturedAt}
}

/// No pixels, permission requests, external calls or writes are made without an explicit prepare + daemon grant.
@MainActor
public final class NativeOwnedCapture: NativeCaptureProtocolOwner {
    private let source: OwnedWindowCaptureSource
    private let secureState: @MainActor () -> NativeSecureFieldState
    private let currentAuthority: @MainActor () -> Bool
    private let securePermission: @MainActor () -> Bool
    private let switchWait: Duration
    private var prepared: (context:ScreenCaptureContext,secure:Bool)?
    private var reader = ScreenOCRSession()
    public init(source: OwnedWindowCaptureSource, secureState: @escaping @MainActor () -> NativeSecureFieldState,currentAuthority: @escaping @MainActor () -> Bool = {true}, securePermission: @escaping @MainActor () -> Bool = {true}, switchWait: Duration = .zero) {
        self.source=source; self.secureState=secureState;self.currentAuthority=currentAuthority
        self.securePermission=securePermission;self.switchWait=min(.seconds(4),max(.zero,switchWait))
    }
    public func permitted() -> Bool { currentAuthority() && source.hasPermission() && securePermission() }
    /// Explicit one-shot user can switch from the confirmation dialog back to
    /// their chosen app. Only metadata, after admitted writer authority, no
    /// automatic retry after an excluded/secure/unknown source is selected.
    private func contextAfterSwitch() async -> ScreenCaptureContext? {
        let clock=ContinuousClock(),deadline=clock.now.advanced(by:switchWait)
        while permitted() {
            do {
                if let context=try await source.currentContext() { return permitted() ? context : nil }
                guard permitted(),clock.now<deadline else{return nil}
                try await Task.sleep(for:.milliseconds(100))
            } catch{return nil}
        }
        return nil
    }
    public func prepare(policy: NativeWirePolicy) async -> NativeWireContext? {
        prepared=nil
        guard policy.enabled, permitted(), let context=await contextAfterSwitch(), permitted(),
              policy.privacy.preflight(context) else { reader=ScreenOCRSession();return nil }
        let secure=secureState().secureOrUnknown
        if !secure { prepared=(context,secure) }
        else { reader=ScreenOCRSession() }
        // Even an unknown/secure field is explicitly conveyed to the private owner, which retains only a count.
        return NativeWireContext(context, secure:secure)
    }
    public func capture(policy: NativeWirePolicy, authorize: @MainActor (NativeWireContext) async -> Bool) async -> NativeWireSample? {
        guard let before=prepared else{return nil}; prepared=nil
        let expected=before.context
        var secureEver=before.secure
        func secureAllowed() -> Bool {
            secureEver = secureState().secureOrUnknown || secureEver
            return !secureEver && self.currentAuthority()
        }
        var accepted=false
        defer { if !accepted { reader=ScreenOCRSession() } }
        guard policy.enabled, permitted(), secureAllowed(), policy.privacy.preflight(expected),
              (try? await source.currentContext()) == expected, permitted(), secureAllowed() else{return nil}
        do {
            guard let image=try await source.acquireOwned(expected:expected,privacy:policy.privacy,authorize:{
                guard self.permitted(), secureAllowed(),
                      let fresh=try? await self.source.currentContext(),fresh==expected,
                      self.permitted(),secureAllowed() else{return false}
                return await authorize(NativeWireContext(fresh,secure:secureEver))
            },secureAllowed:secureAllowed) else{return nil}
            let captured=Date()
            // Immediate check before any OCR, then again after potentially suspended work.
            guard permitted(), secureAllowed(), try await source.currentContext()==expected, permitted(), secureAllowed(),
                  case .accepted(let result)=try await reader.process(image,context:expected,privacy:policy.privacy),
                  permitted(),secureAllowed(),try await source.currentContext()==expected,permitted(),secureAllowed() else{return nil}
            let time=ISO8601DateFormatter();time.formatOptions=[.withInternetDateTime,.withFractionalSeconds];time.timeZone=TimeZone(secondsFromGMT:0)
            accepted=true
            return NativeWireSample(context:NativeWireContext(expected,secure:secureEver),text:result.text,capturedAt:time.string(from:captured))
        } catch { return nil }
    }
}
