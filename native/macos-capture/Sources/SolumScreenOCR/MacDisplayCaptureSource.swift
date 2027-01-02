import AppKit
import CoreGraphics
import ScreenCaptureKit

/// Display-only ScreenCaptureKit backend, as Reprise records the screen: the whole display in use, below the menu bar,
/// with Solum, Notification Center and the excluded apps cut out of the picture. Audio is never taken.
/// The display is chosen by `DisplayChooser`: the one with the focused window, or the one where somebody has scrolled
/// or clicked since the last key. Nothing is recorded while Solum is in front, while a password field is active, while
/// a window with an excluded title is anywhere on the display, or after five minutes without a key or the mouse.
/// A picture for a question is of the display that was asked for, with Solum's own ordinary windows in it.
@MainActor
public final class MacDisplayCaptureSource: OwnedDisplayCaptureSource {
    private struct Selection {
        let context: ScreenCaptureContext
        let displayBounds: CGRect
        let anchorBounds: CGRect?
        let cutOutPIDs: Set<pid_t>
        let solumWindowIDs: [CGWindowID]
    }

    private var epoch: UInt64 = 0
    private var sleeping = false
    private var sessionActive = true
    private var observers: [NSObjectProtocol] = []

    public init() {
        let center = NSWorkspace.shared.notificationCenter
        func observe(_ name: Notification.Name, update: @escaping @MainActor (MacDisplayCaptureSource) -> Void) {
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

    public func currentContext(privacy: ScreenCapturePrivacy, for purpose: CapturePurpose) async throws -> ScreenCaptureContext? {
        selection(privacy: privacy, for: purpose)?.context
    }

    /// The display that is meant and the ordinary windows on it, from the window server's front-to-back list. CoreGraphics is
    /// asked instead of NSWorkspace, whose answer can be an old one in a process without windows. `DisplayChooser` decides
    /// which display and which apps remain; never falls back to another window or to the whole screen without them.
    private func selection(privacy: ScreenCapturePrivacy, for purpose: CapturePurpose) -> Selection? {
        guard hasPermission() else { return nil }
        let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: UInt32.max)!)
        guard purpose != .timeline || !DisplayChooser.isIdle(secondsSinceInput: Double(idle)),
              let raw = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        let ownPID = ProcessInfo.processInfo.processIdentifier
        var windows: [ScreenWindowInfo] = []
        for entry in raw {
            guard (entry[kCGWindowLayer as String] as? Int) == 0,
                  (entry[kCGWindowAlpha as String] as? Double ?? 1) > 0,
                  let pid = entry[kCGWindowOwnerPID as String] as? Int32, pid != ownPID,
                  let windowID = entry[kCGWindowNumber as String] as? CGWindowID,
                  let bounds = (entry[kCGWindowBounds as String] as? NSDictionary).flatMap({ CGRect(dictionaryRepresentation: $0) }),
                  !bounds.isEmpty,
                  let running = NSRunningApplication(processIdentifier: pid), running.activationPolicy == .regular,
                  let name = running.localizedName, let bundleID = running.bundleIdentifier, !name.isEmpty, !bundleID.isEmpty,
                  bundleID != "com.apple.loginwindow", bundleID != "com.apple.ScreenSaver.Engine" else { continue }
            let title = entry[kCGWindowName as String] as? String ?? ""
            windows.append(ScreenWindowInfo(id: windowID, pid: pid, name: name, bundleID: bundleID, title: title, bounds: bounds))
        }

        var count: UInt32 = 0
        var ids = [CGDirectDisplayID](repeating: 0, count: 16)
        guard CGGetActiveDisplayList(UInt32(ids.count), &ids, &count) == .success else { return nil }
        let displays = ids.prefix(Int(count)).map { ScreenDisplayInfo(id: $0, bounds: CGDisplayBounds($0)) }
        let pointer = CGEvent(source: nil)?.location ?? .zero
        let typed = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown)
        let pointerEvents: [CGEventType] = [.scrollWheel, .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseDragged]
        let pointed = pointerEvents.map { CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) }.min() ?? .infinity
        guard let choice = DisplayChooser.choose(windows: windows, displays: displays, pointer: pointer,
                                                 secondsSinceTyped: Double(typed), secondsSincePointer: Double(pointed),
                                                 privacy: privacy, ownPID: ownPID, epoch: epoch, purpose: purpose) else { return nil }
        let context = ScreenCaptureContext(activeApp: choice.activeApp, windowTitle: choice.windowTitle,
            windowIdentity: choice.windowIdentity, displayID: choice.displayID, visibleApps: choice.visibleApps,
            visibleNotificationApps: [], visibleWindowTitles: choice.visibleWindowTitles, hasCompleteSourceInventory: true)
        return Selection(context: context, displayBounds: choice.displayBounds, anchorBounds: choice.anchorBounds,
                         cutOutPIDs: choice.cutOutPIDs, solumWindowIDs: choice.solumWindowIDs)
    }

    /// The daemon's final grant is requested after selecting the display, just before capturing it.
    public func acquireOwned(expected: ScreenCaptureContext, privacy: ScreenCapturePrivacy, for purpose: CapturePurpose,
                             authorize: @MainActor () async -> Bool,
                             secureAllowed: @MainActor () -> Bool) async throws -> CapturedScreen? {
        guard privacy.preflight(expected), let initial = selection(privacy: privacy, for: purpose), initial.context.isSameWindow(as: expected) else { return nil }
        let shareable = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        try Task.checkCancellation()
        guard let current = selection(privacy: privacy, for: purpose), current.context.isSameWindow(as: expected),
              let display = shareable.displays.first(where: { $0.displayID == current.context.displayID }),
              privacy.preflight(current.context) else { return nil }
        // Solum (its Timeline and Quick Ask too), Notification Center and every app the rules exclude are left out of the
        // picture. An excluded app with a window on this display that macOS does not let us cut out stops the whole picture.
        // Only its ordinary windows come back for a question, so that nothing it shows over the screen is ever in one.
        let ownPID = ProcessInfo.processInfo.processIdentifier
        let cutOut = shareable.applications.filter { app in
            app.processID == ownPID || app.bundleIdentifier == DisplayChooser.solumBundleID ||
                app.bundleIdentifier == DisplayChooser.notificationCenterBundleID ||
                privacy.excludesApp(name: app.applicationName, bundleID: app.bundleIdentifier)
        }
        guard current.cutOutPIDs.isSubset(of: Set(cutOut.map { $0.processID })) else { return nil }
        let filter = SCContentFilter(display: display, excludingApplications: cutOut,
                                     exceptingWindows: shareable.windows.filter { current.solumWindowIDs.contains($0.windowID) })
        let scale: CGFloat
        if #available(macOS 14.2, *) { scale = CGFloat(filter.pointPixelScale) }
        else if let screen = NSScreen.screens.first(where: { Self.displayID(of: $0) == display.displayID }) { scale = screen.backingScaleFactor }
        else { scale = 2 }
        let configuration = SCStreamConfiguration()
        // Every pixel of the display. CapturePicture makes the file fit the pipe.
        configuration.width = max(1, Int((current.displayBounds.width * scale).rounded()))
        configuration.height = max(1, Int((current.displayBounds.height * scale).rounded()))
        configuration.captureResolution = .best
        configuration.showsCursor = false
        configuration.capturesAudio = false
        configuration.queueDepth = 3
        configuration.shouldBeOpaque = true
        try Task.checkCancellation()
        func stillInFront() -> Bool {
            guard hasPermission(), let now = selection(privacy: privacy, for: purpose)?.context else { return false }
            return now.isSameWindow(as: expected) && privacy.preflight(now) && secureAllowed()
        }
        guard stillInFront(), await authorize(), stillInFront() else { return nil }
        try Task.checkCancellation()
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
        let rows = menuBarRows(displayID: display.displayID, displayBounds: current.displayBounds,
                               anchorBounds: current.anchorBounds, imageHeight: image.height)
        return CapturedScreen(image: image, menuBarRows: rows)
    }

    /// Image rows under the display's menu bar, or none when a full-screen window covers the top edge.
    private func menuBarRows(displayID: CGDirectDisplayID, displayBounds: CGRect, anchorBounds: CGRect?, imageHeight: Int) -> Int {
        let coversTop = anchorBounds.map { $0.minY <= displayBounds.minY + 0.5 } ?? false
        let screen = NSScreen.screens.first(where: { Self.displayID(of: $0) == displayID })
        let menuBar = screen.map { max(0, $0.frame.maxY - $0.visibleFrame.maxY) } ?? 0
        return DisplayChooser.menuBarRowCount(menuBarPoints: menuBar, pointHeight: displayBounds.height,
                                              imageHeight: imageHeight, coveredByFullScreenWindow: coversTop)
    }

    private static func displayID(of screen: NSScreen) -> CGDirectDisplayID? {
        (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
    }
}
