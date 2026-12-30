import Foundation
import AVFoundation

public struct OwnedPCMChunk: Sendable, Equatable {
    public let lease: UUID
    public let offset: UInt64
    public let bytes: Data
}

/// Bounded, acknowledged mailbox. The audio callback never waits for UI/IPC.
/// A rejected/missing acknowledgement cannot silently become a complete WAV.
final class PCMAckMailbox: @unchecked Sendable {
    private let lock = NSLock()
    private let lease: UUID
    private let limit: Int
    private var pending: [OwnedPCMChunk] = []
    private var bytes = 0
    private var nextOffset: UInt64 = 0
    private var active = false
    private var closed = false
    private var failed = false

    init(lease: UUID, limit: Int = 512 * 1024) { self.lease = lease; self.limit = limit }
    func activate() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard !active, !closed, !failed else { return false }
        active = true; return true
    }
    func isAccepting() -> Bool {
        lock.lock(); defer { lock.unlock() }
        return active && !closed && !failed
    }
    /// Returns false upon first or later fault; no overflow/drop-as-success.
    func append(_ data: Data) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard !closed, !failed else { return false }
        guard active else { return true } // pre-ack samples are never kept
        guard !data.isEmpty, data.count % 2 == 0, data.count <= limit - bytes,
              pending.count < 128, nextOffset <= UInt64.max - UInt64(data.count) else {
            failed = true; return false
        }
        pending.append(OwnedPCMChunk(lease: lease, offset: nextOffset, bytes: data))
        bytes += data.count; nextOffset += UInt64(data.count)
        return true
    }
    func peek() -> OwnedPCMChunk? {
        lock.lock(); defer { lock.unlock() }
        return active && !closed && !failed ? pending.first : nil
    }
    func ack(offset: UInt64, count: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard active, !closed, !failed, let first = pending.first,
              first.offset == offset, first.bytes.count == count else { failed = true; return false }
        bytes -= first.bytes.count; pending.removeFirst(); return true
    }
    /// True only for the first fault, so the tap schedules at most one stop.
    func fail() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard !failed, !closed else { return false }
        failed = true; return true
    }
    func close(normal: Bool) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let complete = normal && active && !closed && !failed && pending.isEmpty
        active = false; closed = true
        pending.removeAll(); bytes = 0
        return complete
    }
}

/// Owned streaming converter: native input format -> 16 kHz mono signed PCM16.
/// No audio device is used for synthetic converter tests.
final class MeetingPCMConverter: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let output: AVAudioFormat
    private let lock = NSLock()
    init?(input: AVAudioFormat) {
        guard input.sampleRate >= 8_000, input.sampleRate <= 192_000,
              input.channelCount >= 1, input.channelCount <= 8,
              let output = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: input, to: output) else { return nil }
        self.converter = converter; self.output = output
        converter.primeMethod = .none
    }
    func convert(_ input: AVAudioPCMBuffer) -> Data? {
        lock.lock(); defer { lock.unlock() }
        guard input.frameLength > 0, input.frameLength <= 8192, input.format == converter.inputFormat else { return nil }
        let frames = ceil(Double(input.frameLength) * 16_000 / input.format.sampleRate) + 64
        guard frames <= 32_768, let buffer = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: AVAudioFrameCount(frames)) else { return nil }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: buffer, error: &error) { _, inStatus in
            if supplied { inStatus.pointee = .noDataNow; return nil }
            supplied = true; inStatus.pointee = .haveData; return input
        }
        guard error == nil, status == .haveData || status == .inputRanDry else { return nil }
        if buffer.frameLength == 0 { return Data() } // valid resampler buffering
        guard let samples = buffer.int16ChannelData?[0] else { return nil }
        return Data(bytes: samples, count: Int(buffer.frameLength) * 2)
    }
}
