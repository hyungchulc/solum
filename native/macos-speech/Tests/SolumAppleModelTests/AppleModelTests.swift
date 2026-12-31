import Foundation
import XCTest
@testable import SolumAppleModel

/// No test asks the real model.
private struct FakeModel: OnDeviceModel {
    var now = ModelState.ready
    var most: Int? = 4096
    var tokens: Int? = 100
    var parts: [String] = []
    var failure: Error?
    func state() -> ModelState { now }
    func window() async -> Int? { most }
    func count(instructions: String, prompt: String) async throws -> Int? { tokens }
    func answer(instructions: String, prompt: String, each: (String) throws -> Void) async throws {
        for part in parts { try each(part) }
        if let failure { throw failure }
    }
}
private enum Newer: Error { case contextSizeExceeded(Int), rateLimited(Int), somethingNew }
private enum Older: Error { case exceededContextWindowSize(Int), guardrailViolation(Int), refusal(Int, Int), assetsUnavailable(Int), unsupportedLanguageOrLocale(Int), concurrentRequests }
private struct Closed: Error {}

final class AppleModelTests: XCTestCase {
    private func lines(_ request: String, _ model: FakeModel) async throws -> [NSDictionary]? {
        var all = Data()
        guard try await AppleModel.answer(Data(request.utf8), from: model, give: { all.append($0) }) else { return nil }
        return try all.split(separator: 10).map { try XCTUnwrap(try JSONSerialization.jsonObject(with: Data($0)) as? NSDictionary) }
    }

    private func check(_ said: [NSDictionary]?, _ expected: [[String: Any]], line: UInt = #line) {
        XCTAssertEqual(said, expected.map { $0 as NSDictionary }, line: line)
    }

    func testSaysTheStateAndTheWindowOnlyWhenItIsReady() async throws {
        let ready = try await lines(#"[1,"state"]"#, FakeModel())
        check(ready, [["state": "ready", "window": 4096]])
        for state in [ModelState.notBuilt, .oldSystem, .notEligible, .switchedOff, .notReady, .language, .unknown] {
            let said = try await lines(#"[1,"state"]"#, FakeModel(now: state))
            check(said, [["state": state.rawValue]])
            let asked = try await lines(#"[1,"answer","r","q"]"#, FakeModel(now: state, parts: ["never"]))
            check(asked, [["failed": state.rawValue]])
        }
    }

    func testRefusesWhatIsNoRequest() async throws {
        for request in ["", "{}", "[1]", #"[2,"state"]"#, #"[1,"state",1]"#, #"[1,"answer","r"]"#, #"[1,"answer","r","q","more"]"#, #"[1,"other"]"#] {
            let said = try await lines(request, FakeModel(parts: ["never"]))
            XCTAssertNil(said, request)
        }
        let long = "[1,\"answer\",\"\",\"" + String(repeating: "a", count: AppleModel.maximumRequestBytes) + "\"]"
        let said = try await lines(long, FakeModel())
        XCTAssertNil(said)
    }

    func testGivesOnlyWhatIsNewOfTheText() async throws {
        let said = try await lines(#"[1,"answer","r","q"]"#, FakeModel(parts: ["안", "안녕", "안녕", "안녕 e", "안녕 e\u{301}", "Anders"]))
        check(said, [
            ["window": 4096, "input": 100], ["more": "안"], ["more": "녕"], ["more": " e"], ["more": "\u{301}"], ["text": "Anders"], ["done": true, "output": 100],
        ])
    }

    func testRefusesATextThatLeavesNoRoomForAnAnswer() async throws {
        let said = try await lines(#"[1,"answer","r","q"]"#, FakeModel(tokens: 3585, parts: ["never"]))
        check(said, [["failed": "tooLong", "window": 4096, "input": 3585]])
        let fits = try await lines(#"[1,"answer","r","q"]"#, FakeModel(tokens: 3584, parts: ["ok"]))
        check(fits.map { Array($0.suffix(1)) }, [["done": true, "output": 3584]])
        // An older system counts nothing, and the model says it itself.
        let unknown = try await lines(#"[1,"answer","r","q"]"#, FakeModel(most: nil, tokens: nil, failure: Older.exceededContextWindowSize(1)))
        check(unknown, [["failed": "tooLong"]])
    }

    func testNamesTheReasonsOfBothSystems() {
        let reasons: [(Error, String)] = [
            (Newer.contextSizeExceeded(1), "tooLong"), (Newer.rateLimited(1), "busy"), (Newer.somethingNew, "failed"), (Closed(), "failed"),
            (Older.guardrailViolation(1), "declined"), (Older.refusal(1, 2), "declined"), (Older.assetsUnavailable(1), "notReady"),
            (Older.unsupportedLanguageOrLocale(1), "languageOfText"), (Older.concurrentRequests, "busy"),
        ]
        for (error, reason) in reasons { XCTAssertEqual(AppleModel.reason(of: error), reason) }
    }

    func testEndsWhenNobodyListens() async throws {
        var given = 0
        do {
            _ = try await AppleModel.answer(Data(#"[1,"answer","r","q"]"#.utf8), from: FakeModel(parts: ["a", "ab", "abc"])) { _ in
                given += 1
                if given == 2 { throw Closed() }
            }
            XCTFail("It went on.")
        } catch { XCTAssertTrue(error is Closed) }
        XCTAssertEqual(given, 2)
    }

    /// Only the question whether it could answer, on whatever Mac runs the tests. The state differs, and it has to be one that solumd knows.
    func testAsksTheSystemWithoutAsking() async throws {
        var said = Data()
        let known = try await AppleModel.answer(Data(#"[1,"state"]"#.utf8)) { said.append($0) }
        XCTAssertTrue(known)
        let line = try XCTUnwrap(try JSONSerialization.jsonObject(with: said) as? [String: Any])
        let state = try XCTUnwrap(line["state"] as? String)
        XCTAssertNotNil(ModelState(rawValue: state), state)
    }
}
