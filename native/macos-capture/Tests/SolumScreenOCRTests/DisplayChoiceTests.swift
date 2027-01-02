import CoreGraphics
import XCTest
@testable import SolumScreenOCR

/// The display in use and what is on it, with made-up windows and displays only.
final class DisplayChoiceTests: XCTestCase {
    private let editor = CaptureApp(name: "Editor", bundleID: "example.editor")
    private let notes = CaptureApp(name: "Notes", bundleID: "example.notes")
    private let bank = CaptureApp(name: "Bank", bundleID: "example.bank")
    private let solum = CaptureApp(name: "Solum", bundleID: "dev.solum.app")
    private let privacy = ScreenCapturePrivacy(enabled: true, excludedApps: ["Bank", "1Password"],
        excludedTitles: ["Private Browsing"], excludedNotificationApps: ["Authenticator"], excludedNotificationKeywords: ["OTP"])

    private let first = ScreenDisplayInfo(id: 1, bounds: CGRect(x: 0, y: 0, width: 1440, height: 900))
    private let second = ScreenDisplayInfo(id: 2, bounds: CGRect(x: 1440, y: 0, width: 1920, height: 1080))

    private func window(_ id: CGWindowID, _ app: CaptureApp, pid: Int32, _ title: String, _ rect: CGRect) -> ScreenWindowInfo {
        ScreenWindowInfo(id: id, pid: pid, name: app.name, bundleID: app.bundleID, title: title, bounds: rect)
    }
    private func choose(_ windows: [ScreenWindowInfo], displays: [ScreenDisplayInfo]? = nil, pointer: CGPoint = CGPoint(x: -50, y: -50),
                        typed: Double = 1, pointed: Double = 10, for purpose: CapturePurpose = .timeline) -> DisplayCaptureChoice? {
        DisplayChooser.choose(windows: windows, displays: displays ?? [first], pointer: pointer, secondsSinceTyped: typed,
                              secondsSincePointer: pointed, privacy: privacy, ownPID: 900, epoch: 7, purpose: purpose, mainDisplayID: 1)
    }

    func testWindowsSideBySideAndBehindAreAllInOnePicture() throws {
        let windows = [
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(2, notes, pid: 102, "Budget", CGRect(x: 700, y: 50, width: 500, height: 400)),
            window(3, editor, pid: 101, "Plan notes", CGRect(x: 50, y: 300, width: 600, height: 300)),
        ]
        let choice = try XCTUnwrap(choose(windows))
        XCTAssertEqual(choice.displayID, 1)
        XCTAssertEqual(choice.activeApp, editor)
        XCTAssertEqual(choice.windowTitle, "Plan")
        XCTAssertEqual(choice.windowIdentity, "7:1:1")
        XCTAssertEqual(choice.anchorWindowID, 1)
        XCTAssertEqual(choice.visibleApps, [editor, notes])
        XCTAssertEqual(choice.visibleWindowTitles, ["Budget", "Plan", "Plan notes"])
        XCTAssertTrue(choice.cutOutPIDs.isEmpty)
    }

    func testAnExcludedAppBesideIsCutOutAndInFrontStopsEverything() throws {
        let side = [
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(4, bank, pid: 103, "Accounts", CGRect(x: 700, y: 50, width: 500, height: 400)),
        ]
        let beside = try XCTUnwrap(choose(side))
        XCTAssertEqual(beside.visibleApps, [editor])
        XCTAssertEqual(beside.visibleWindowTitles, ["Plan"])
        XCTAssertEqual(beside.cutOutPIDs, [103])
        // The same app in front, or one excluded by its bundle id: nothing is recorded.
        XCTAssertNil(choose([window(4, bank, pid: 103, "Accounts", CGRect(x: 50, y: 50, width: 600, height: 400))]))
        let vault = CaptureApp(name: "Vault", bundleID: "com.1password.mac")
        XCTAssertNil(choose([window(5, vault, pid: 106, "Vault", CGRect(x: 50, y: 50, width: 600, height: 400))]))
    }

    func testAPrivateWindowAnywhereOnTheDisplayStopsThePicture() throws {
        let onFirst = [
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(2, notes, pid: 102, "Private Browsing - Shop", CGRect(x: 700, y: 50, width: 500, height: 400)),
        ]
        XCTAssertNil(choose(onFirst))
        // On the other display it does not stop the one in use.
        let displays = [first, second]
        let onSecond = [
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(2, notes, pid: 102, "Private Browsing - Shop", CGRect(x: 1640, y: 50, width: 500, height: 400)),
        ]
        XCTAssertNotNil(choose(onSecond, displays: displays, typed: 1, pointed: 10))
        // A private window of an excluded app stops it too.
        XCTAssertNil(choose(onFirst + [window(4, bank, pid: 103, "Private Browsing", CGRect(x: 100, y: 100, width: 200, height: 200))]))
    }

    func testSolumIsNeverInAPictureOfTheTimeline() throws {
        XCTAssertNil(choose([window(1, solum, pid: 104, "Solum", CGRect(x: 50, y: 50, width: 600, height: 400))]))
        let beside = try XCTUnwrap(choose([
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(2, solum, pid: 104, "Solum", CGRect(x: 700, y: 50, width: 500, height: 400)),
        ]))
        XCTAssertEqual(beside.visibleApps, [editor])
        XCTAssertEqual(beside.visibleWindowTitles, ["Plan"])
        XCTAssertEqual(beside.cutOutPIDs, [104])
        XCTAssertTrue(beside.solumWindowIDs.isEmpty)
    }

    func testAQuestionMayBeAboutSolumItself() throws {
        let inFront = try XCTUnwrap(choose([
            window(2, solum, pid: 104, "Solum", CGRect(x: 50, y: 50, width: 900, height: 700)),
            window(1, editor, pid: 101, "Plan", CGRect(x: 700, y: 50, width: 600, height: 400)),
        ], for: .question()))
        XCTAssertEqual(inFront.activeApp, solum)
        XCTAssertEqual(inFront.windowTitle, "Solum")
        XCTAssertEqual(inFront.visibleApps, [solum, editor])
        XCTAssertEqual(inFront.solumWindowIDs, [2])
        XCTAssertTrue(inFront.cutOutPIDs.isEmpty)
        // Beside another app it is in the picture too, because nothing on the screen may jump when the picture takes its place.
        let beside = try XCTUnwrap(choose([
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(2, solum, pid: 104, "Solum", CGRect(x: 700, y: 50, width: 500, height: 400)),
        ], for: .question()))
        XCTAssertEqual(beside.activeApp, editor)
        XCTAssertEqual(beside.solumWindowIDs, [2])
        // Only its windows on the display that is taken.
        let elsewhere = try XCTUnwrap(choose([
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(2, solum, pid: 104, "Solum", CGRect(x: 1700, y: 50, width: 500, height: 400)),
        ], displays: [first, second], for: .question(at: CGPoint(x: 720, y: 450))))
        XCTAssertTrue(elsewhere.solumWindowIDs.isEmpty)
    }

    func testTheRulesHoldForAQuestionToo() throws {
        let plan = window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400))
        let accounts = window(4, bank, pid: 103, "Accounts", CGRect(x: 700, y: 50, width: 500, height: 400))
        XCTAssertNil(choose([accounts, plan], for: .question()), "an excluded app in front")
        let beside = try XCTUnwrap(choose([plan, accounts], for: .question()))
        XCTAssertEqual(beside.visibleApps, [editor])
        XCTAssertEqual(beside.cutOutPIDs, [103])
        XCTAssertNil(choose([plan, window(2, notes, pid: 102, "Private Browsing - Shop", CGRect(x: 700, y: 50, width: 500, height: 400))], for: .question()),
                     "a private window behind another one")
        let hidden = ScreenCapturePrivacy(enabled: true, excludedApps: ["Solum"], excludedTitles: [], excludedNotificationApps: [], excludedNotificationKeywords: [])
        XCTAssertNil(DisplayChooser.choose(windows: [window(2, solum, pid: 104, "Solum", CGRect(x: 50, y: 50, width: 600, height: 400))], displays: [first],
            pointer: .zero, secondsSinceTyped: 1, secondsSincePointer: 10, privacy: hidden, ownPID: 900, epoch: 7, purpose: .question(), mainDisplayID: 1))
    }

    func testAQuestionIsAboutTheDisplayWhereItIsAsked() throws {
        let displays = [first, second]
        let windows = [
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            // It reaches over the edge and is not the one on top of the first display.
            window(3, bank, pid: 103, "Accounts", CGRect(x: 1400, y: 500, width: 400, height: 300)),
            window(2, notes, pid: 102, "Feed", CGRect(x: 1640, y: 50, width: 600, height: 500)),
        ]
        // The key was pressed in the editor, and the overlay opens where the pointer is.
        let pointer = CGPoint(x: 1900, y: 700)
        let under = choose(Array(windows[0...0] + windows[2...2]), displays: displays, pointer: pointer, for: .question())
        XCTAssertEqual(under?.displayID, 2)
        XCTAssertEqual(under?.activeApp, notes)
        // The display that the overlay was opened on counts more than where the pointer went since.
        let said = try XCTUnwrap(choose(windows, displays: displays, pointer: pointer, for: .question(at: CGPoint(x: 720, y: 450))))
        XCTAssertEqual(said.displayID, 1)
        XCTAssertEqual(said.activeApp, editor)
        XCTAssertEqual(said.cutOutPIDs, [103])
        // A display that is gone meanwhile.
        XCTAssertEqual(choose(windows, displays: [first], pointer: CGPoint(x: 9, y: 9), for: .question(at: CGPoint(x: 5000, y: 5000)))?.displayID, 1)
    }

    func testAnEmptyDesktopCanBeAskedAbout() throws {
        XCTAssertNil(choose([]))
        let desktop = try XCTUnwrap(choose([], for: .question()))
        XCTAssertEqual(desktop.displayID, 1)
        XCTAssertEqual(desktop.activeApp, CaptureApp(name: "Finder", bundleID: "com.apple.finder"))
        XCTAssertNil(desktop.anchorBounds, "nothing covers the menu bar")
        XCTAssertTrue(desktop.visibleApps.isEmpty)
    }

    func testNotificationCenterIsAlwaysCutOutAndNeverDecidesTheFrontApp() throws {
        let center = CaptureApp(name: "Notification Center", bundleID: DisplayChooser.notificationCenterBundleID)
        let noticed = try XCTUnwrap(choose([
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(9, center, pid: 105, "Banner", CGRect(x: 900, y: 0, width: 400, height: 100)),
        ]))
        XCTAssertEqual(noticed.activeApp, editor)
        XCTAssertEqual(noticed.visibleApps, [editor])
        XCTAssertEqual(noticed.visibleWindowTitles, ["Plan"])
        XCTAssertNil(choose([window(9, center, pid: 105, "Banner", CGRect(x: 900, y: 0, width: 400, height: 100))]))
        // A notification center window in front does not change the active app.
        let onTop = try XCTUnwrap(choose([
            window(9, center, pid: 105, "Banner", CGRect(x: 900, y: 0, width: 400, height: 100)),
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
        ]))
        XCTAssertEqual(onTop.activeApp, editor)
    }

    func testAWindowWithoutATitleIsStillRecorded() throws {
        let choice = try XCTUnwrap(choose([window(1, editor, pid: 101, "", CGRect(x: 50, y: 50, width: 600, height: 400))]))
        XCTAssertEqual(choice.windowTitle, "")
        XCTAssertEqual(choice.windowIdentity, "7:1:1")
        XCTAssertEqual(choice.visibleApps, [editor])
        XCTAssertTrue(choice.visibleWindowTitles.isEmpty)
    }

    func testTheDisplayWhereThePersonScrollsOrClicksIsRecorded() throws {
        let displays = [first, second]
        let windows = [
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(2, notes, pid: 102, "Feed", CGRect(x: 1640, y: 50, width: 600, height: 500)),
        ]
        // Typing in the editor: the display of the focused window.
        let typing = try XCTUnwrap(choose(windows, displays: displays, pointer: CGPoint(x: 1700, y: 200), typed: 1, pointed: 10))
        XCTAssertEqual(typing.displayID, 1)
        XCTAssertEqual(typing.activeApp, editor)
        // Only scrolling on the other display, more recently than the last key: the window under the pointer.
        let scrolling = try XCTUnwrap(choose(windows, displays: displays, pointer: CGPoint(x: 1700, y: 200), typed: 40, pointed: 1))
        XCTAssertEqual(scrolling.displayID, 2)
        XCTAssertEqual(scrolling.activeApp, notes)
        XCTAssertEqual(scrolling.windowTitle, "Feed")
        XCTAssertEqual(scrolling.windowIdentity, "7:2:2")
        // A pointer that only moved is not enough.
        let moved = try XCTUnwrap(choose(windows, displays: displays, pointer: CGPoint(x: 1700, y: 200), typed: 1, pointed: 1))
        XCTAssertEqual(moved.displayID, 1)
        // With no window in front on the pointer's display and nobody typing: the pointer's display.
        let pointerOnly = try XCTUnwrap(DisplayChooser.choose(windows: [windows[1]], displays: displays, pointer: CGPoint(x: 1700, y: 200),
            secondsSinceTyped: 10, secondsSincePointer: 10, privacy: privacy, ownPID: 900, epoch: 7, mainDisplayID: 1))
        XCTAssertEqual(pointerOnly.displayID, 2)
    }

    func testScrollingOverAnotherAppOnTheOtherDisplayRecordsThatApp() throws {
        let displays = [first, second]
        // The pointer is over Solum on the other display: Solum is not recorded, and the focused window stays.
        let windows = [
            window(1, editor, pid: 101, "Plan", CGRect(x: 50, y: 50, width: 600, height: 400)),
            window(2, solum, pid: 104, "Solum", CGRect(x: 1640, y: 50, width: 600, height: 500)),
        ]
        let choice = try XCTUnwrap(choose(windows, displays: displays, pointer: CGPoint(x: 1700, y: 200), typed: 40, pointed: 1))
        XCTAssertEqual(choice.displayID, 1)
        XCTAssertEqual(choice.activeApp, editor)
    }

    func testFiveMinutesWithoutInputIsIdle() {
        XCTAssertFalse(DisplayChooser.isIdle(secondsSinceInput: 0))
        XCTAssertFalse(DisplayChooser.isIdle(secondsSinceInput: 300))
        XCTAssertTrue(DisplayChooser.isIdle(secondsSinceInput: 300.5))
        XCTAssertTrue(DisplayChooser.isIdle(secondsSinceInput: .infinity))
    }

    func testTheMenuBarIsCutOffUnlessAFullScreenWindowCoversIt() {
        // 900 pt high display at 2x: 1800 px. A 24 pt menu bar is 48 rows.
        XCTAssertEqual(DisplayChooser.menuBarRowCount(menuBarPoints: 24, pointHeight: 900, imageHeight: 1800, coveredByFullScreenWindow: false), 48)
        XCTAssertEqual(DisplayChooser.menuBarRowCount(menuBarPoints: 24, pointHeight: 900, imageHeight: 1800, coveredByFullScreenWindow: true), 0)
        // No menu bar (hidden), no rows.
        XCTAssertEqual(DisplayChooser.menuBarRowCount(menuBarPoints: 0, pointHeight: 900, imageHeight: 1800, coveredByFullScreenWindow: false), 0)
        // Odd pixel heights round up to the next row, and never eat the whole picture.
        XCTAssertEqual(DisplayChooser.menuBarRowCount(menuBarPoints: 24, pointHeight: 900, imageHeight: 1001, coveredByFullScreenWindow: false), 27)
        XCTAssertEqual(DisplayChooser.menuBarRowCount(menuBarPoints: 900, pointHeight: 900, imageHeight: 10, coveredByFullScreenWindow: false), 9)
    }
}
