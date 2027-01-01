import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation
import ScreenCaptureKit

/// The sound of one program through ScreenCaptureKit, and no picture: no output for the screen is ever added. It ends by itself when the
/// screen is locked, when the permission is gone, and after a gap such as sleep. It never takes the sound of the whole computer instead.
final class CallSound: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    static let rate = 16_000
    /// A tenth of a second goes out at once.
    static let piece = rate / 10

    private let queue = DispatchQueue(label: "solum.call-sound")
    private let sound: @Sendable (Int, Data) -> Void
    private let ended: @Sendable () -> Void
    private var running: SCStream?
    // Only on the queue.
    private var first: CMTime?
    private var next = 0
    private var waiting: [Int16] = []
    private var checked = 0
    private var over = false

    init(sound: @escaping @Sendable (Int, Data) -> Void, ended: @escaping @Sendable () -> Void) {
        self.sound = sound
        self.ended = ended
    }

    func start(programs: [String]) async -> Bool {
        guard CGPreflightScreenCaptureAccess(), !MacDisplayCaptureSource.locked(),
              let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false),
              let display = content.displays.first else { return false }
        let apps = content.applications.filter { MicrophoneUse.belongs($0.bundleIdentifier, to: programs) }
        guard !apps.isEmpty else { return false }
        let filter = SCContentFilter(display: display, including: apps, exceptingWindows: [])
        let configuration = SCStreamConfiguration()
        // There has to be a size. Nobody gets these pictures.
        configuration.width = 2
        configuration.height = 2
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        configuration.showsCursor = false
        configuration.capturesAudio = true
        configuration.excludesCurrentProcessAudio = true
        configuration.sampleRate = Self.rate
        configuration.channelCount = 1
        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        running = stream
        do {
            try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
            try await stream.startCapture()
            return true
        } catch { return false }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { queue.async { self.end() } }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, !over, sampleBuffer.isValid else { return }
        guard let samples = Self.samples(sampleBuffer) else { end(); return }
        let time = sampleBuffer.presentationTimeStamp
        guard time.isNumeric else { return }
        if first == nil { first = time }
        let place = Int(((time - first!).seconds * Double(Self.rate)).rounded())
        // Small differences are only how the clock is rounded. After a longer one, what comes keeps its own time.
        let expected = next + waiting.count
        if place > expected + 5 * Self.rate { end(); return }
        if abs(place - expected) > Self.piece { flush(); next = max(place, next) }
        waiting.append(contentsOf: samples)
        if waiting.count >= Self.piece { flush() }
        checked += samples.count
        if checked >= Self.rate {
            checked = 0
            if MacDisplayCaptureSource.locked() || !CGPreflightScreenCaptureAccess() { end() }
        }
    }

    private func flush() {
        guard !waiting.isEmpty else { return }
        sound(next, Self.bytes(waiting))
        next += waiting.count
        waiting.removeAll(keepingCapacity: true)
    }

    private func end() {
        guard !over else { return }
        over = true
        running?.stopCapture { _ in }
        ended()
    }

    static func bytes(_ samples: [Int16]) -> Data {
        var out = Data(capacity: samples.count * 2)
        for sample in samples { withUnsafeBytes(of: sample.littleEndian) { out.append(contentsOf: $0) } }
        return out
    }
    static func whole(_ value: Float) -> Int16 {
        guard value.isFinite else { return 0 }
        return Int16((max(-1, min(1, value)) * 32_767).rounded())
    }

    /// Nil when it is not what was asked for: one channel of floating point numbers at this rate.
    private static func samples(_ buffer: CMSampleBuffer) -> [Int16]? {
        guard let format = buffer.formatDescription?.audioStreamBasicDescription, format.mSampleRate == Double(rate), format.mChannelsPerFrame == 1,
              format.mFormatID == kAudioFormatLinearPCM, format.mFormatFlags & kAudioFormatFlagIsFloat != 0, format.mBitsPerChannel == 32 else { return nil }
        return try? buffer.withAudioBufferList { list, _ -> [Int16] in
            guard let one = list.first, let data = one.mData else { return [] }
            let values = UnsafeBufferPointer(start: data.assumingMemoryBound(to: Float.self), count: Int(one.mDataByteSize) / MemoryLayout<Float>.size)
            return values.map(whole)
        }
    }
}
