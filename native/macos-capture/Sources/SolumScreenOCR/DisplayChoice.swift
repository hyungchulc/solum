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

/// What a picture is taken for.
public enum CapturePurpose: Equatable, Sendable {
    /// Kept in the Timeline: the display in use, never with Solum in it.
    case timeline
    /// One picture that somebody has asked for with a key, to draw on it and ask (#954): the display that holds this point,
    /// or the one under the pointer. Solum's own ordinary windows are part of it, as everything else that is there.
    case question(at: CGPoint? = nil)
}

/// A display and what a picture of it would hold. Every app that is cut out (Solum, Notification Center and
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
    /// Solum's windows that belong to the picture all the same. Empty for a picture of the Timeline.
    public let solumWindowIDs: [CGWindowID]
}

/// Which display is meant and what is on it, taken from the window server's front-to-back list, as Reprise's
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

    /// The app in front and the display in use. Nil while Solum, its Timeline or Quick Ask is in front.
    private static func inUse(_ windows: [ScreenWindowInfo], displays: [ScreenDisplayInfo], pointer: CGPoint,
                              secondsSinceTyped: Double, secondsSincePointer: Double,
                              mainDisplayID: CGDirectDisplayID) -> (window: ScreenWindowInfo, display: ScreenDisplayInfo)? {
        guard let front = windows.first, front.bundleID != solumBundleID else { return nil }
        let pointerDisplay = displays.first { $0.bounds.contains(pointer) }
        let focusDisplay = display(of: front.bounds, among: displays)
        // The pointer counts when the person has scrolled or clicked more recently than they typed. A pointer that only moved is not enough.
        let pointerInUse = focusDisplay == nil || secondsSincePointer + 1 < secondsSinceTyped
        // Several displays: scrolling or clicking on another one, over a window of another app, records that display.
        if displays.count > 1, let pointerDisplay, pointerDisplay.id != focusDisplay?.id, pointerInUse,
           let underPointer = windows.first(where: { $0.bounds.contains(pointer) }),
           underPointer.pid != front.pid, underPointer.bundleID != solumBundleID {
            return (underPointer, pointerDisplay)
        }
        return (front, focusDisplay ?? pointerDisplay ?? displays.first { $0.id == mainDisplayID } ?? displays[0])
    }

    /// The display that somebody asks about, and the window on top there. An empty desktop belongs to the Finder.
    private static func asked(_ windows: [ScreenWindowInfo], displays: [ScreenDisplayInfo], at point: CGPoint,
                              pointer: CGPoint, mainDisplayID: CGDirectDisplayID) -> (window: ScreenWindowInfo, display: ScreenDisplayInfo) {
        let chosen = displays.first { $0.bounds.contains(point) } ?? displays.first { $0.bounds.contains(pointer) }
            ?? displays.first { $0.id == mainDisplayID } ?? displays[0]
        let top = windows.first { display(of: $0.bounds, among: displays)?.id == chosen.id }
        return (top ?? ScreenWindowInfo(id: kCGNullWindowID, pid: 0, name: "Finder", bundleID: "com.apple.finder", title: "", bounds: .null), chosen)
    }

    /// `windows` are ordinary windows of regular apps, front to back. Nil when nothing may be taken: an excluded app is in
    /// front, a window with an excluded title is anywhere on the display, or, for the Timeline, Solum is in front.
    public static func choose(windows: [ScreenWindowInfo], displays: [ScreenDisplayInfo], pointer: CGPoint,
                              secondsSinceTyped: Double, secondsSincePointer: Double,
                              privacy: ScreenCapturePrivacy, ownPID: pid_t, epoch: UInt64, purpose: CapturePurpose = .timeline,
                              mainDisplayID: CGDirectDisplayID = CGMainDisplayID()) -> DisplayCaptureChoice? {
        guard !displays.isEmpty else { return nil }
        // Notification Center (where every banner is drawn) is never a source and never decides which app is in front.
        let ordinary = windows.filter { !$0.bounds.isEmpty && !$0.name.isEmpty && !$0.bundleID.isEmpty &&
            $0.bundleID != notificationCenterBundleID && $0.pid != ownPID }
        let found: (window: ScreenWindowInfo, display: ScreenDisplayInfo)?
        let withSolum: Bool
        switch purpose {
        case .timeline:
            withSolum = false
            found = inUse(ordinary, displays: displays, pointer: pointer, secondsSinceTyped: secondsSinceTyped,
                          secondsSincePointer: secondsSincePointer, mainDisplayID: mainDisplayID)
        case .question(let point):
            withSolum = true
            found = asked(ordinary, displays: displays, at: point ?? pointer, pointer: pointer, mainDisplayID: mainDisplayID)
        }
        // An excluded app in front stops the whole picture.
        guard let (active, chosen) = found, !privacy.excludesApp(name: active.name, bundleID: active.bundleID) else { return nil }

        let onDisplay = ordinary.filter { overlap($0.bounds, chosen.bounds) > 0 }
        // A private window anywhere on the display stops the whole picture, also behind another window.
        if onDisplay.contains(where: { privacy.excludesTitle($0.title) }) { return nil }

        func cutOut(_ window: ScreenWindowInfo) -> Bool {
            (window.bundleID == solumBundleID && !withSolum) || privacy.excludesApp(name: window.name, bundleID: window.bundleID)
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
            anchorBounds: active.bounds.isNull ? nil : active.bounds, visibleApps: apps, visibleWindowTitles: titles,
            cutOutPIDs: cutOutPIDs, solumWindowIDs: shown.filter { $0.bundleID == solumBundleID }.map { $0.id })
    }

    private static func trimmed(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
