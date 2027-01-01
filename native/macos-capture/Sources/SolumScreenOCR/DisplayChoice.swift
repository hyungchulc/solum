import CoreGraphics
import Foundation

/// One ordinary window as CoreGraphics lists it on screen, from front to back.
public struct ScreenWindowInfo: Equatable, Sendable {
    public let id: CGWindowID
    public let pid: pid_t
    public let name: String
    public let bundleID: String
    public let title: String
    public let bounds: CGRect
    public init(id: CGWindowID, pid: pid_t, name: String, bundleID: String, title: String, bounds: CGRect) {
        self.id = id; self.pid = pid; self.name = name; self.bundleID = bundleID; self.title = title; self.bounds = bounds
    }
}

public struct ScreenDisplayInfo: Equatable, Sendable {
    public let id: CGDirectDisplayID
    public let bounds: CGRect
    public init(id: CGDirectDisplayID, bounds: CGRect) { self.id = id; self.bounds = bounds }
}

/// The display in use and what a picture of it would hold. Every app that is cut out (Solum, Notification Center and
/// the apps the rules exclude) is missing from `visibleApps` and `visibleWindowTitles`, and its process is in `cutOutPIDs`.
public struct DisplayCaptureChoice: Equatable, Sendable {
    public let displayID: CGDirectDisplayID
    public let displayBounds: CGRect
    public let activeApp: CaptureApp
    public let activePID: pid_t
    public let windowTitle: String
    public let windowIdentity: String
    public let anchorWindowID: CGWindowID
    public let anchorBounds: CGRect?
    public let visibleApps: [CaptureApp]
    public let visibleWindowTitles: [String]
    public let cutOutPIDs: Set<pid_t>
}

/// Which display is in use and what is on it, taken from the window server's front-to-back list, as Reprise's
/// `CaptureEngine.activeContext()` does. Pure: no window, permission or clock is read here, so tests use made-up screens.
public enum DisplayChooser {
    public static let solumBundleID = "dev.solum.app"
    public static let notificationCenterBundleID = "com.apple.notificationcenterui"
    /// After this many seconds without a key or the mouse nothing is taken. The first one brings it back.
    public static let idleAfter: Double = 300

    public static func isIdle(secondsSinceInput: Double) -> Bool { !(secondsSinceInput <= idleAfter) }

    /// Rows of the picture that belong to the menu bar. None when a full-screen window covers the top edge.
    public static func menuBarRowCount(menuBarPoints: CGFloat, pointHeight: CGFloat, imageHeight: Int,
                                       coveredByFullScreenWindow: Bool) -> Int {
        guard !coveredByFullScreenWindow, menuBarPoints > 0, pointHeight > 0, imageHeight > 1 else { return 0 }
        let rows = Int((menuBarPoints / pointHeight * CGFloat(imageHeight)).rounded(.up))
        return min(max(0, rows), imageHeight - 1)
    }

    private static func overlap(_ a: CGRect, _ b: CGRect) -> CGFloat {
        let area = a.intersection(b)
        return area.isNull ? 0 : area.width * area.height
    }

    private static func display(of rect: CGRect, among displays: [ScreenDisplayInfo]) -> ScreenDisplayInfo? {
        var best: ScreenDisplayInfo?
        var bestArea: CGFloat = 0
        for display in displays {
            let area = overlap(display.bounds, rect)
            if area > bestArea { best = display; bestArea = area }
        }
        return best
    }

    /// `windows` are ordinary windows of regular apps, front to back. Nil when nothing is recorded: Solum is in front,
    /// an excluded app is in front, or a window with an excluded title is anywhere on the display in use.
    public static func choose(windows: [ScreenWindowInfo], displays: [ScreenDisplayInfo], pointer: CGPoint,
                              secondsSinceTyped: Double, secondsSincePointer: Double,
                              privacy: ScreenCapturePrivacy, ownPID: pid_t, epoch: UInt64,
                              mainDisplayID: CGDirectDisplayID = CGMainDisplayID()) -> DisplayCaptureChoice? {
        guard !displays.isEmpty else { return nil }
        // Notification Center (where every banner is drawn) is never a source and never decides which app is in front.
        let ordinary = windows.filter { !$0.bounds.isEmpty && !$0.name.isEmpty && !$0.bundleID.isEmpty &&
            $0.bundleID != notificationCenterBundleID && $0.pid != ownPID }
        guard let front = ordinary.first else { return nil }
        // Nothing while Solum, its Timeline or Quick Ask is in front.
        if front.bundleID == solumBundleID || front.pid == ownPID { return nil }

        let pointerDisplay = displays.first { $0.bounds.contains(pointer) }
        let focusDisplay = display(of: front.bounds, among: displays)
        // The pointer counts when the person has scrolled or clicked more recently than they typed. A pointer that only moved is not enough.
        let pointerInUse = focusDisplay == nil || secondsSincePointer + 1 < secondsSinceTyped
        let underPointer = ordinary.first { $0.bounds.contains(pointer) }
        var active = front
        var chosen = focusDisplay ?? pointerDisplay ?? displays.first { $0.id == mainDisplayID } ?? displays[0]
        // Several displays: scrolling or clicking on another one, over a window of another app, records that display.
        if displays.count > 1, let pointerDisplay, pointerDisplay.id != focusDisplay?.id, pointerInUse,
           let underPointer, underPointer.pid != front.pid, underPointer.bundleID != solumBundleID {
            active = underPointer
            chosen = pointerDisplay
        }

        // An excluded app in front stops the whole picture.
        if active.bundleID == solumBundleID || active.pid == ownPID ||
            privacy.excludesApp(name: active.name, bundleID: active.bundleID) { return nil }

        let onDisplay = ordinary.filter { overlap($0.bounds, chosen.bounds) > 0 }
        // A private window anywhere on the display stops the whole picture, also behind another window.
        if onDisplay.contains(where: { privacy.excludesTitle($0.title) }) { return nil }

        func cutOut(_ window: ScreenWindowInfo) -> Bool {
            window.bundleID == solumBundleID || privacy.excludesApp(name: window.name, bundleID: window.bundleID)
        }
        // Beside or behind another app an excluded app is cut out; only what remains is in the picture.
        let shown = onDisplay.filter { !cutOut($0) }
        var apps: [CaptureApp] = []
        for window in shown {
            let app = CaptureApp(name: window.name, bundleID: window.bundleID)
            if !apps.contains(app) { apps.append(app) }
        }
        apps.sort { ($0.bundleID, $0.name) < ($1.bundleID, $1.name) }
        var titles: [String] = []
        for window in shown {
            let title = trimmed(window.title)
            guard !title.isEmpty, !titles.contains(title) else { continue }
            titles.append(title)
        }
        titles.sort()
        let cutOutPIDs = Set(onDisplay.filter(cutOut).map { $0.pid })
        let identity = "\(epoch):\(chosen.id):\(active.id)"
        return DisplayCaptureChoice(displayID: chosen.id, displayBounds: chosen.bounds,
            activeApp: CaptureApp(name: active.name, bundleID: active.bundleID), activePID: active.pid,
            windowTitle: trimmed(active.title), windowIdentity: identity, anchorWindowID: active.id,
            anchorBounds: active.bounds, visibleApps: apps, visibleWindowTitles: titles, cutOutPIDs: cutOutPIDs)
    }

    private static func trimmed(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
