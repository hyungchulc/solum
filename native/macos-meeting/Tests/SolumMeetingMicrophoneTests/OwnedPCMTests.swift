import AVFoundation
import XCTest
@testable import SolumMeetingMicrophone

final class OwnedPCMTests: XCTestCase {
    func testAckMailboxPreservesOffsetsAndRequiresExactAcknowledgement() {
        let lease = UUID(), mailbox = PCMAckMailbox(lease: lease, limit: 8)
        let a = Data([1,0,2,0]), b = Data([3,0,4,0])
        XCTAssertTrue(mailbox.append(a)) // pre-ack data is not accepted
        XCTAssertNil(mailbox.peek())
        XCTAssertTrue(mailbox.activate())
        XCTAssertTrue(mailbox.append(a)); XCTAssertTrue(mailbox.append(b))
        XCTAssertEqual(mailbox.peek(), OwnedPCMChunk(lease: lease, offset: 0, bytes: a))
        XCTAssertEqual(mailbox.peek()?.offset, 0)
        XCTAssertTrue(mailbox.ack(offset: 0, count: 4))
        XCTAssertEqual(mailbox.peek(), OwnedPCMChunk(lease: lease, offset: 4, bytes: b))
        XCTAssertTrue(mailbox.ack(offset: 4, count: 4))
        XCTAssertTrue(mailbox.close(normal: true))
        XCTAssertFalse(mailbox.append(a))
    }
    func testOverflowWrongAckAndUnconfirmedStopArePartial() {
        let overflow = PCMAckMailbox(lease: UUID(), limit: 4)
        XCTAssertTrue(overflow.activate()); XCTAssertTrue(overflow.append(Data([0,0,0,0])))
        XCTAssertFalse(overflow.append(Data([1,0]))); XCTAssertFalse(overflow.close(normal: true))
        let wrong = PCMAckMailbox(lease: UUID())
        XCTAssertTrue(wrong.activate()); XCTAssertTrue(wrong.append(Data([0,0])))
        XCTAssertFalse(wrong.ack(offset: 1, count: 2)); XCTAssertFalse(wrong.close(normal: true))
        let pending = PCMAckMailbox(lease: UUID())
        XCTAssertTrue(pending.activate()); XCTAssertTrue(pending.append(Data([0,0])))
        XCTAssertFalse(pending.close(normal: true))
        let revoked = PCMAckMailbox(lease: UUID())
        XCTAssertTrue(revoked.activate()); XCTAssertTrue(revoked.fail()); XCTAssertFalse(revoked.fail())
        XCTAssertFalse(revoked.close(normal: true))
    }
    func testSyntheticPCMConverterEmits16kMonoSignedSamples() throws {
        let format = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48_000, channels: 2, interleaved: false))
        let converter = try XCTUnwrap(MeetingPCMConverter(input: format))
        let input = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 480))
        input.frameLength = 480
        for channel in 0..<2 {
            let samples = try XCTUnwrap(input.floatChannelData?[channel])
            for i in 0..<480 { samples[i] = 0.25 }
        }
        let bytes = try XCTUnwrap(converter.convert(input))
        XCTAssertFalse(bytes.isEmpty)
        XCTAssertEqual(bytes.count % 2, 0)
        // Streaming resampler may retain a small tail; no stereo payload.
        XCTAssertGreaterThan(bytes.count, 200)
        XCTAssertLessThanOrEqual(bytes.count, 384)
    }
}
