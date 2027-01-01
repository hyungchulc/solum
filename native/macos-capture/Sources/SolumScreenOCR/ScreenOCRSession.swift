import CoreText
import CoreGraphics
import Foundation

/// Metadata supplied by a future native capturer; do not derive it from OCR text.
public struct CaptureApp: Equatable, Sendable {
    public let name: String
    public let bundleID: String
    public init(name: String, bundleID: String) {
        self.name = name
        self.bundleID = bundleID
    }
}

public struct ScreenCaptureContext: Equatable, Sendable {
    public let activeApp: CaptureApp
    public let windowTitle: String
    public let windowIdentity: String
    public let displayID: UInt32
    /// Apps whose pixels may be included in the frame, after any OS capture exclusions.
    public let visibleApps: [CaptureApp]
    public let visibleNotificationApps: [CaptureApp]
    public let visibleWindowTitles: [String]
    /// A native caller must explicitly confirm it has identified the potential sources.
    public let hasCompleteSourceInventory: Bool

    public init(activeApp: CaptureApp, windowTitle: String, windowIdentity: String, displayID: UInt32,
                visibleApps: [CaptureApp], visibleNotificationApps: [CaptureApp], visibleWindowTitles: [String],
                hasCompleteSourceInventory: Bool) {
        self.activeApp = activeApp
        self.windowTitle = windowTitle
        self.windowIdentity = windowIdentity
        self.displayID = displayID
        self.visibleApps = visibleApps
        self.visibleNotificationApps = visibleNotificationApps
        self.visibleWindowTitles = visibleWindowTitles
        self.hasCompleteSourceInventory = hasCompleteSourceInventory
    }

    /// Many titles change all the time, such as the one of a terminal at work, so a title alone makes no other window. A screen
    /// whose apps changed is another one: a window of an app that is in the picture, or one that was cut out, came or went.
    /// Whoever goes on after this asks the rules again with the title of now.
    public func isSameWindow(as other: Self) -> Bool {
        windowIdentity == other.windowIdentity && activeApp == other.activeApp && displayID == other.displayID &&
            visibleApps == other.visibleApps
    }
}

/// The host supplies its current rules. This library deliberately does not invent or persist defaults.
public struct ScreenCapturePrivacy: Equatable, Sendable {
    public let enabled: Bool
    public let excludedApps: [String]
    public let excludedTitles: [String]
    public let excludedNotificationApps: [String]
    public let excludedNotificationKeywords: [String]

    public init(enabled: Bool, excludedApps: [String], excludedTitles: [String],
                excludedNotificationApps: [String], excludedNotificationKeywords: [String]) {
        self.enabled = enabled
        self.excludedApps = excludedApps
        self.excludedTitles = excludedTitles
        self.excludedNotificationApps = excludedNotificationApps
        self.excludedNotificationKeywords = excludedNotificationKeywords
    }

    private func matches(_ rules: [String], _ values: [String]) -> Bool {
        for rule in rules {
            let needle = rule.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !needle.isEmpty else { continue }
            for value in values {
                let haystack = value.lowercased()
                if needle.range(of: "^[a-z0-9]{1,4}$", options: .regularExpression) != nil {
                    // Match short ASCII rules as whole words, as the daemon filter does.
                    let escaped = NSRegularExpression.escapedPattern(for: needle)
                    if haystack.range(of: "(?<!\\p{L})" + escaped + "(?!\\p{L})", options: .regularExpression) != nil { return true }
                } else if haystack.contains(needle) { return true }
            }
        }
        return false
    }

    /// Whether the rules leave this app out. The native source cuts its windows out of a display capture, and refuses
    /// the whole picture when it is the app in front.
    public func excludesApp(name: String, bundleID: String) -> Bool {
        matches(excludedApps, [name, bundleID])
    }

    /// Whether a window with this title is private. Such a window anywhere on the display in use stops the picture.
    public func excludesTitle(_ title: String) -> Bool {
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return matches(excludedTitles, [title])
    }

    /// The native acquisition layer must check before asking ScreenCaptureKit for pixels.
    /// The OCR session rechecks the same boundary before it processes an in-memory frame.
    /// A window without a title is allowed: its title is empty, and its identity and app still name it.
    public func preflight(_ context: ScreenCaptureContext) -> Bool {
        guard enabled, context.hasCompleteSourceInventory,
              !context.windowIdentity.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        let all = [context.activeApp] + context.visibleApps + context.visibleNotificationApps
        guard all.allSatisfy({ !$0.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                               !$0.bundleID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else { return false }
        guard !all.contains(where: { excludesApp(name: $0.name, bundleID: $0.bundleID) }),
              !context.visibleWindowTitles.contains(where: excludesTitle),
              !excludesTitle(context.windowTitle),
              !context.visibleNotificationApps.contains(where: { matches(excludedNotificationApps, [$0.name, $0.bundleID]) }) else { return false }
        return true
    }

    /// Conservative fallback: if the image's text contains a configured notification keyword,
    /// reject the entire frame rather than emit/store possibly sensitive pixels or text.
    public func permitsRecognizedText(_ text: String) -> Bool {
        !matches(excludedNotificationKeywords, [text])
    }
}

public struct ScreenOCRFrame: Sendable {
    public let text: String
    /// Nil means full OCR. Empty means unchanged tiles; otherwise these are re-read pixel regions.
    public let changedAreas: [CGRect]?
}

public enum ScreenOCRResult: Sendable {
    case accepted(ScreenOCRFrame)
    case skipped
}

/// An on-device, in-memory OCR session. No capture, disk, network, or indexing side effects.
/// The owner of the native capture loop controls permission, source inventory and persistence.
public actor ScreenOCRSession {
    private var recognizer = TextRecognizer()
    private var previous: ScreenReading?
    private var previousContext: ScreenCaptureContext?
    private var previousPrivacy: ScreenCapturePrivacy?
    private var previousBand: Int?
    private var previousScaleLimit: Int?

    public init() {}

    /// Let Vision initialize before the first private frame and its short-lived authorization ticket.
    func warm() throws {
        let area = CGRect(x: 0, y: 0, width: 480, height: 96)
        guard let canvas = CGContext(data: nil, width: 480, height: 96, bitsPerComponent: 8, bytesPerRow: 0,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
        canvas.setFillColor(CGColor(gray: 1, alpha: 1))
        canvas.fill(area)
        let attributes = [kCTFontAttributeName as String: CTFontCreateWithName("Helvetica" as CFString, 38, nil)]
        let letters = CFAttributedStringCreate(nil, "Solum 123" as CFString, attributes as CFDictionary)!
        canvas.textPosition = CGPoint(x: 24, y: 30)
        CTLineDraw(CTLineCreateWithAttributedString(letters), canvas)
        guard let image = canvas.makeImage() else { return }
        _ = try TextRecognizer().readLines(in: image, area: area, languages: ["en-US", "ko-KR"])
    }

    public func reset() {
        previous = nil
        previousContext = nil
        previousPrivacy = nil
        previousBand = nil
        previousScaleLimit = nil
        recognizer = TextRecognizer()
    }

    /// Whether `image` is the same screen below the menu bar as the last one this session read, with nothing to read again.
    /// False when there is nothing to compare, when the rules of now refuse the screen, or when its pixels cannot be tiled.
    /// Lets a picture be stored at once without waiting for the text: an unchanged screen sends neither picture nor text.
    func isUnchanged(_ image: CGImage, context: ScreenCaptureContext, privacy: ScreenCapturePrivacy,
                     languages: [String] = ["en-US", "ko-KR"], ignoringTopRows: Int = 0, scaleLimit: Int = 2400) -> Bool {
        guard privacy.preflight(context), previousContext == context, previousPrivacy == privacy,
              previous?.languages == languages, previousBand == ignoringTopRows, previousScaleLimit == scaleLimit,
              let earlier = previous?.tiles else { return false }
        let pixels = image.dataProvider?.data.map { $0 as Data } ?? Data()
        guard let tiles = TileGrid(image, pixels: pixels, top: ignoringTopRows),
              let changes = tiles.changes(since: earlier) else { return false }
        return changes.isEmpty
    }

    public func process(_ image: CGImage, context: ScreenCaptureContext, privacy: ScreenCapturePrivacy,
                        languages: [String] = ["en-US", "ko-KR"], ignoringTopRows: Int = 0,
                        scaleLimit: Int = 2400) throws -> ScreenOCRResult {
        guard privacy.preflight(context) else { reset(); return .skipped }
        if previousContext != context || previousPrivacy != privacy || previous?.languages != languages ||
            previousBand != ignoringTopRows || previousScaleLimit != scaleLimit { reset() }
        let pixels = image.dataProvider?.data.map { $0 as Data } ?? Data()
        do {
            let reading = try recognizer.read(image, pixels: pixels, band: ignoringTopRows,
                                              languages: languages, display: context.displayID,
                                              previous: previous, scaleLimit: scaleLimit)
            let text = ScreenText.text(reading.lines)
            guard privacy.permitsRecognizedText(text) else { reset(); return .skipped }
            previous = reading
            previousContext = context
            previousPrivacy = privacy
            previousBand = ignoringTopRows
            previousScaleLimit = scaleLimit
            return .accepted(ScreenOCRFrame(text: text, changedAreas: reading.areas))
        } catch {
            reset()
            throw error
        }
    }

    /// Does not request permission, capture anything, or start a recording.
    public nonisolated static func hasScreenRecordingPermission() -> Bool {
        CGPreflightScreenCaptureAccess()
    }
}
