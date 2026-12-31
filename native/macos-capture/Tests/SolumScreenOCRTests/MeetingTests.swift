import XCTest
@testable import SolumScreenOCR

/// Nothing here opens a microphone, asks for a permission or takes the sound of a program.
final class MeetingTests: XCTestCase {
    func testAProgramAndItsHelpersAndNothingThatOnlyBeginsTheSame() {
        let wanted = ["us.zoom.xos", "com.google.Chrome"]
        for name in ["us.zoom.xos", "US.Zoom.XOS", "com.google.Chrome.helper", "com.google.chrome.helper.Renderer"] { XCTAssertTrue(MicrophoneUse.belongs(name, to: wanted), name) }
        for name in ["us.zoom", "us.zoom.xosx", "com.google.ChromeCanary", "dev.solum.app", ""] { XCTAssertFalse(MicrophoneUse.belongs(name, to: wanted), name) }
        XCTAssertFalse(MicrophoneUse.belongs("us.zoom.xos", to: []))
    }
    func testNamesNothingThatWasNotAskedFor() { XCTAssertEqual(MicrophoneUse.programs(of: []) ?? [], []) }
    @MainActor
    func testGivesTheNamesThatMacOSShowsOnlyForWhatWasAskedFor() {
        XCTAssertEqual(MicrophoneUse.names(of: []), [:])
        let names = MicrophoneUse.names(of: ["com.apple.finder", "dev.solum.not-there"])
        XCTAssertEqual(Array(names.keys), ["com.apple.finder"])
        XCTAssertTrue(names["com.apple.finder"]?.hasPrefix("Finder") == true)
    }
    func testSamplesAreWholeLittleEndianAndStayInTheirRange() {
        let values: [Float] = [0, 1, -1, 2, -2, 0.5, .nan, .infinity]
        XCTAssertEqual(values.map { CallSound.whole($0) }, [0, 32_767, -32_767, 32_767, -32_767, 16_384, 0, 0])
        XCTAssertEqual(CallSound.bytes([1, -2, 256]), Data([1, 0, 0xfe, 0xff, 0, 1]))
    }
    func testTheWire() throws {
        let request = try JSONDecoder().decode(MeetingRequest.self, from: Data(#"{"type":"look","id":3,"programs":["us.zoom.xos"]}"#.utf8))
        XCTAssertEqual([request.type, String(request.id), request.programs?.first], ["look", "3", "us.zoom.xos"])
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        XCTAssertEqual(String(decoding: try encoder.encode(MeetingPiece(at: 1600, pcm: "AAA=")), as: UTF8.self), #"{"at":1600,"pcm":"AAA=","type":"sound"}"#)
        XCTAssertEqual(String(decoding: try encoder.encode(MeetingEnd()), as: UTF8.self), #"{"type":"ended"}"#)
        XCTAssertEqual(String(decoding: try encoder.encode(MeetingReply(type: "signs", id: 3, permitted: false, awake: true, known: true, using: ["us.zoom.xos"])), as: UTF8.self),
            #"{"awake":true,"id":3,"known":true,"permitted":false,"type":"signs","using":["us.zoom.xos"]}"#)
    }
}
