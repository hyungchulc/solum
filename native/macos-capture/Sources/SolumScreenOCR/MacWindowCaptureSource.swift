import AppKit
import CoreGraphics
import ScreenCaptureKit

/// Foreground-window-only ScreenCaptureKit backend.
/// Deliberately does not capture a whole display or audio: independent-window filtering avoids
/// unrelated overlay/window pixels, a narrower scope until display privacy is verified.
@MainActor
public final class MacWindowCaptureSource: OwnedWindowCaptureSource {
    private struct Selection {
        let context: ScreenCaptureContext
        let pid: pid_t
        let windowID: CGWindowID
    }

    private var epoch: UInt64 = 0
    private var sleeping = false
    private var sessionActive = true
    private var observers: [NSObjectProtocol] = []

    public init() {
        let center = NSWorkspace.shared.notificationCenter
        func observe(_ name: Notification.Name, update: @escaping @MainActor (MacWindowCaptureSource) -> Void) {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.epoch &+= 1
                    update(self)
                }
            })
        }
        observe(NSWorkspace.didActivateApplicationNotification) { _ in }
        observe(NSWorkspace.willSleepNotification) { $0.sleeping = true }
        observe(NSWorkspace.screensDidSleepNotification) { $0.sleeping = true }
        observe(NSWorkspace.didWakeNotification) { $0.sleeping = false }
        observe(NSWorkspace.screensDidWakeNotification) { $0.sleeping = false }
        observe(NSWorkspace.sessionDidResignActiveNotification) { $0.sessionActive = false }
        observe(NSWorkspace.sessionDidBecomeActiveNotification) { $0.sessionActive = true }
    }

    deinit {
        for observer in observers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    }

    /// Only what macOS allows. A locked or sleeping screen is no missing permission.
    public func screenAllowed() -> Bool { CGPreflightScreenCaptureAccess() }

    public func hasPermission() -> Bool {
        !sleeping && sessionActive && !Self.locked() && CGPreflightScreenCaptureAccess()
    }

    /// Nothing without a session on the screen. macOS adds the second key while the screen is locked.
    nonisolated static func locked() -> Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return true }
        let onConsole = (session["kCGSSessionOnConsoleKey"] as? NSNumber)?.boolValue ?? true
        return !onConsole || (session["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue == true
    }

    public func currentContext() async throws -> ScreenCaptureContext? {
        selection()?.context
    }

    /// CoreGraphics lists the windows on the screen from front to back, so the first ordinary one is the window in front. It is asked
    /// instead of NSWorkspace, whose answer can be an old one in a process without windows. Never falls back to another window.
    private func selection() -> Selection? {
        guard hasPermission(),
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
              let window = windows.first(where: {
                  ($0[kCGWindowLayer as String] as? Int) == 0 && ($0[kCGWindowAlpha as String] as? Double ?? 1) > 0
              }),
              let pid = window[kCGWindowOwnerPID as String] as? Int32,
              pid != ProcessInfo.processInfo.processIdentifier,
              let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular,
              let name = app.localizedName, let bundleID = app.bundleIdentifier,
              !name.isEmpty, !bundleID.isEmpty,
              bundleID != "dev.solum.app", bundleID != "com.apple.loginwindow",
              bundleID != "com.apple.ScreenSaver.Engine",
              let windowID = window[kCGWindowNumber as String] as? CGWindowID,
              let title = window[kCGWindowName as String] as? String, !title.isEmpty,
              let bounds = (window[kCGWindowBounds as String] as? NSDictionary)
                  .flatMap({ CGRect(dictionaryRepresentation: $0) }), !bounds.isEmpty else { return nil }

        var count: UInt32 = 0
        var ids = [CGDirectDisplayID](repeating: 0, count: 16)
        guard CGGetActiveDisplayList(UInt32(ids.count), &ids, &count) == .success else { return nil }
        let displays = ids.prefix(Int(count))
        let overlap = { (id: CGDirectDisplayID) -> CGFloat in
            let area = CGDisplayBounds(id).intersection(bounds)
            return area.isNull ? 0 : area.width * area.height
        }
        guard let display = displays.max(by: { overlap($0) < overlap($1) }), overlap(display) > 0 else { return nil }

        let sourceApp = CaptureApp(name: name, bundleID: bundleID)
        // This inventory is only for a desktopIndependentWindow capture, not a display capture.
        let identity = "\(epoch):\(pid):\(windowID)"
        let context = ScreenCaptureContext(activeApp: sourceApp, windowTitle: title, windowIdentity: identity,
            displayID: display, visibleApps: [sourceApp], visibleNotificationApps: [],
            visibleWindowTitles: [title], hasCompleteSourceInventory: true)
        return Selection(context: context, pid: pid, windowID: windowID)
    }

    /// The daemon's final grant is requested after selecting the OS window, just before capturing it.
    public func acquireOwned(expected: ScreenCaptureContext, privacy: ScreenCapturePrivacy,
                             authorize: @MainActor () async -> Bool,
                             secureAllowed: @MainActor () -> Bool) async throws -> CGImage? {
        guard privacy.preflight(expected), let initial = selection(), initial.context.isSameWindow(as: expected) else { return nil }
        let shareable = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        try Task.checkCancellation()
        guard let current = selection(), current.context.isSameWindow(as: expected),
              let window = shareable.windows.first(where: {
                  $0.windowID == current.windowID && $0.owningApplication?.processID == current.pid &&
                  $0.isOnScreen
              }), privacy.preflight(current.context) else { return nil }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let configuration = SCStreamConfiguration()
        // The pixel dimensions use the window's backing scale where available. Limit memory use.
        let scale: CGFloat
        if #available(macOS 14.2, *) { scale = CGFloat(filter.pointPixelScale) } else { scale = 2 }
        let width = window.frame.width * scale, height = window.frame.height * scale
        let limit = min(1, 3840 / max(width, height, 1))
        configuration.width = max(1, Int((width * limit).rounded()))
        configuration.height = max(1, Int((height * limit).rounded()))
        configuration.showsCursor = false
        configuration.capturesAudio = false
        // JPEG knows no transparency: without these, the corners and the shadow turn black.
        configuration.ignoreShadowsSingleWindow = true
        configuration.shouldBeOpaque = true
        try Task.checkCancellation()
        func stillInFront() -> Bool {
            guard hasPermission(), let now = selection()?.context else { return false }
            return now.isSameWindow(as: expected) && privacy.preflight(now) && secureAllowed()
        }
        guard stillInFront(), await authorize(), stillInFront() else { return nil }
        try Task.checkCancellation()
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
    }
}
