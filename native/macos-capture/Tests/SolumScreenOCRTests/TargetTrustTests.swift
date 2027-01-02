import XCTest
import SolumAXTrust
@testable import SolumScreenOCR

@MainActor final class TargetTrustTests: XCTestCase {
    typealias Probe = NativeSecureFieldProbe
    let editor = Probe.App(pid: 7, bundleID: "example.editor")

    func testSecureInputRequiresNoPermissionOrAXRead() async {
        for scope in [SolumAXTrust.none, .some, .allowed, .unknown] {
            let result = Probe.read(secureInput: { true }, trust: { _ in XCTFail(); return scope },
                                    front: { XCTFail(); return nil }, focus: { _ in XCTFail(); return .nothing })
            XCTAssertEqual(result, .secure)
        }
        let withoutAX = Probe.read(secureInput: { false }, trust: { _ in .none },
                                   front: { XCTFail(); return nil }, focus: { _ in XCTFail(); return .nothing })
        XCTAssertEqual(withoutAX, .clear)
    }

    func testNoControlReadOrCaptureWhenOnlyAnotherAppIsAllowed() async {
        for scope in [SolumAXTrust.some, .unknown] {
            let result = Probe.read(secureInput: { false }, trust: { _ in scope }, front: { self.editor },
                                    focus: { _ in XCTFail(); return .nothing })
            XCTAssertTrue(result.secureOrUnknown)
        }
    }

    func testSolumInFrontIsNoPasswordFieldUnlessSecureInputIsOn() async {
        let solum = Probe.App(pid: 9, bundleID: DisplayChooser.solumBundleID)
        for scope in [SolumAXTrust.some, .allowed] {
            func read(secure: @escaping () -> Bool) -> NativeSecureFieldState {
                Probe.read(secureInput: secure, trust: { bundle in XCTAssertNil(bundle); return scope }, front: { solum },
                           focus: { _ in XCTFail("its web view may be too slow to answer"); return .noAnswer })
            }
            XCTAssertEqual(read { false }, .clear)
            var asked = 0
            XCTAssertEqual(read { asked += 1; return asked > 1 }, .secure, "a password field of its own")
        }
    }

    func testPartialGrantNeedsAPositiveAnswerFromTheSameApp() async {
        for scope in [SolumAXTrust.some, .allowed] {
            var allowed = true
            var front = editor
            func check(_ focus: () -> Probe.Focus) -> NativeSecureFieldState {
                Probe.read(secureInput: { false }, trust: { bundle in
                    guard let bundle else { return scope }
                    XCTAssertEqual(bundle, self.editor.bundleID)
                    return allowed ? .allowed : .some
                }, front: { front }, focus: { pid in
                    XCTAssertEqual(pid, self.editor.pid)
                    return focus()
                })
            }
            let safe = Probe.Focus.control(role: "AXTextField", subrole: nil)
            XCTAssertEqual(check { safe }, .clear)
            XCTAssertEqual(check { .control(role: "AXTextField", subrole: "AXSecureTextField") }, .secure)
            XCTAssertEqual(check { .nothing }, scope == .some ? .unknown : .clear)
            XCTAssertEqual(check { .noAnswer }, .unknown)
            XCTAssertEqual(check { front = Probe.App(pid: 8, bundleID: nil); return safe }, .unknown)
            front = editor
            XCTAssertEqual(check { allowed = false; return safe }, .unknown)
        }
    }
}
