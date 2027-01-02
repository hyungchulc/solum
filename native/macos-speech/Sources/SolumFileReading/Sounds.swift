import AVFoundation
import Foundation

enum Sounds {
    private static let rate = 16_000.0
    private static let pieceBytes = 256 * 1024

    /// A film can name other files, and then those would be read in its place.
    private static func asset(_ path: String) -> AVURLAsset {
        AVURLAsset(url: URL(fileURLWithPath: path, isDirectory: false), options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
    }

    static func samples(of path: String, seconds most: Int, about: (FileReading.Facts) throws -> Void, give: (Data) throws -> Void) async throws {
        let asset = asset(path), film = !((try? await asset.loadTracks(withMediaType: .video)) ?? []).isEmpty
        let tracks = (try? await asset.loadTracks(withMediaType: .audio)) ?? []
        guard let track = tracks.first else {
            if film { try about(FileReading.Facts(seconds: try? await asset.load(.duration).seconds, film: true)); throw FileReading.Unread.silent }
            return try otherwise(path, seconds: most, about: about, give: give)
        }
        let length = (try? await asset.load(.duration).seconds) ?? 0
        let made = try? await asset.load(.creationDate)?.load(.dateValue)
        try about(FileReading.Facts(seconds: length.isFinite ? length : 0, film: film, made: made))
        guard let reader = try? AVAssetReader(asset: asset) else { throw FileReading.Unread.unreadable }
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false
        ])
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else { throw FileReading.Unread.unreadable }
        reader.add(output)
        reader.timeRange = CMTimeRange(start: .zero, duration: CMTime(seconds: Double(most), preferredTimescale: 600))
        guard reader.startReading() else { throw FileReading.Unread.unreadable }
        defer { reader.cancelReading() }
        var waiting = Data(), some = false
        while let buffer = output.copyNextSampleBuffer() {
            guard let block = CMSampleBufferGetDataBuffer(buffer) else { continue }
            let length = CMBlockBufferGetDataLength(block)
            guard length > 0 else { continue }
            var bytes = Data(count: length)
            guard bytes.withUnsafeMutableBytes({ CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: $0.baseAddress!) }) == noErr else { throw FileReading.Unread.unreadable }
            waiting.append(bytes)
            some = true
            if waiting.count >= pieceBytes { try give(waiting); waiting.removeAll(keepingCapacity: true) }
        }
        if !waiting.isEmpty { try give(waiting) }
        guard reader.status == .completed || some else { throw FileReading.Unread.unreadable }
        guard some else { throw FileReading.Unread.silent }
    }

    /// Ogg and a few others, which the first way does not open.
    private static func otherwise(_ path: String, seconds most: Int, about: (FileReading.Facts) throws -> Void, give: (Data) throws -> Void) throws {
        guard let file = try? AVAudioFile(forReading: URL(fileURLWithPath: path, isDirectory: false)),
              let wanted = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: file.processingFormat, to: wanted) else { throw FileReading.Unread.unreadable }
        // Without it only the first channel is heard.
        converter.downmix = true
        try about(FileReading.Facts(seconds: Double(file.length) / file.processingFormat.sampleRate, film: false))
        var given = 0, over = false
        while !over, given < most * Int(rate) * 2 {
            guard let output = AVAudioPCMBuffer(pcmFormat: wanted, frameCapacity: AVAudioFrameCount(pieceBytes / 2)) else { throw FileReading.Unread.unreadable }
            var failed: NSError?
            let status = converter.convert(to: output, error: &failed) { _, next in
                guard let input = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 16_384), (try? file.read(into: input)) != nil, input.frameLength > 0 else { next.pointee = .endOfStream; return nil }
                next.pointee = .haveData
                return input
            }
            over = status == .endOfStream || status == .error
            guard output.frameLength > 0, let samples = output.int16ChannelData else { continue }
            let bytes = Data(bytes: samples[0], count: Int(output.frameLength) * 2)
            try give(bytes)
            given += bytes.count
        }
        guard given > 0 else { throw FileReading.Unread.silent }
    }

    static func pictures(of path: String, at seconds: [Double], within bounds: FileReading.Bounds, give: (Data) throws -> Void) async throws {
        let generator = AVAssetImageGenerator(asset: asset(path))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: bounds.longest, height: bounds.longest)
        // Any picture from about then is good enough, and the nearest whole one is there at once.
        generator.requestedTimeToleranceBefore = CMTime(seconds: 5, preferredTimescale: 600)
        generator.requestedTimeToleranceAfter = CMTime(seconds: 5, preferredTimescale: 600)
        for second in seconds {
            let found = try? await generator.image(at: CMTime(seconds: second, preferredTimescale: 600))
            try give(found.flatMap { Pictures.jpeg($0.image, bytes: bounds.bytes) } ?? Data())
        }
    }
}
