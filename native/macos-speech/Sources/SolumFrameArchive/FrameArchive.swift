import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers
import VideoToolbox

/// Older screen memories keep their text and thumbnail rows, while full-size pixels move into
/// HEVC movies: one still per frame, frame i presented at i seconds. Screen content barely
/// changes between captures, so a movie needs roughly a sixth of the space of HEIC stills.
/// Movies are fragmented MPEG-4, with a keyframe every 30 frames and one fragment per 30 frames.
///
/// Ported from `hyungchulc/reprise` `ac7fc332` `Sources/RepriseCore/FrameArchive.swift` (1-297)
/// without its vault cipher: Solum keeps its workspace plaintext. Every movie is written beside
/// its destination as `.partial-<uuid>.mp4`, the last frame is read back to prove it decodes, and
/// only then is the movie moved into place with mode 0600, as Reprise's `FrameArchiver.writeMovie`
/// does (FrameArchive.swift:474-482). The one-request, one-answer JSON wire around this is in
/// `FrameArchiveWire.swift` (contract: `packages/core/src/timeline/archivePlan.ts`).
public enum FrameArchive {
    public static let balancedQuality = 0.65
    static let keyFrameInterval = 30

    public enum Failure: LocalizedError {
        case encoderUnavailable
        case writeFailed(String)
        case frameUnavailable
        public var errorDescription: String? {
            switch self {
            case .encoderUnavailable: return "HEVC encoding is unavailable on this Mac."
            case .writeFailed(let reason): return "Could not write the screen archive: \(reason)"
            case .frameUnavailable: return "The archived screen frame could not be decoded."
            }
        }
    }

    /// Pixel size from the image header, without decoding pixels.
    public static func pixelSize(of image: Data) -> CGSize? {
        guard let source = CGImageSourceCreateWithData(image as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width >= 2, height >= 2 else { return nil }
        return CGSize(width: width, height: height)
    }

    /// Encodes stills of one pixel size in order. Returns the indices of the stills that became
    /// frames 0, 1, 2...; unreadable stills are skipped and stay where they are.
    public static func write(_ stills: [URL], size: CGSize, to destination: URL, quality: Double) async throws -> [Int] {
        try await writeMovie(to: destination) { partial in
            try await encode(stills, size: size, to: partial, quality: quality)
        }
    }

    /// Re-encodes a movie without the frames of deleted memories, scaled down so its longer side is
    /// at most `longSide` pixels when given. Returns the kept frame times in their new order, so
    /// kept[i] is now frame i.
    public static func rewrite(_ movie: URL, keeping times: [Double], to destination: URL, quality: Double,
                               longSide: Int? = nil) async throws -> [Double] {
        try await writeMovie(to: destination) { partial in
            try await encodeRewrite(movie, keeping: times, to: partial, quality: quality, longSide: longSide)
        }
    }

    /// The pixel size of an archive movie's frames.
    public static func frameSize(of movie: URL) async throws -> CGSize {
        let asset = AVURLAsset(url: movie)
        guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw Failure.frameUnavailable }
        let size = try await track.load(.naturalSize)
        withExtendedLifetime(asset) {}
        return size
    }

    /// Reprise's `FrameArchive.write`: the stills that could be read at this size become frames in order.
    private static func encode(_ stills: [URL], size: CGSize, to destination: URL, quality: Double) async throws -> [Int] {
        let width = Int(size.width) & ~1, height = Int(size.height) & ~1
        let session = try Session(destination: destination, width: width, height: height, quality: quality)
        var written: [Int] = []
        do {
            for (index, still) in stills.enumerated() {
                try Task.checkCancellation()
                guard let buffer = autoreleasepool(invoking: { (try? Data(contentsOf: still)).flatMap { session.pixelBuffer(drawing: $0) } }) else { continue }
                try await session.append(buffer, frame: written.count)
                written.append(index)
            }
            guard !written.isEmpty else { throw Failure.writeFailed("No readable screen images.") }
            try await session.finish()
            return written
        } catch {
            session.cancel()
            throw error
        }
    }

    /// Reprise's `FrameArchive.rewrite`, minus the vault: walks the source frames in order and
    /// keeps the ones whose whole second is in `times`.
    private static func encodeRewrite(_ movie: URL, keeping times: [Double], to destination: URL, quality: Double,
                                      longSide: Int?) async throws -> [Double] {
        let asset = AVURLAsset(url: movie)
        guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw Failure.frameUnavailable }
        let size = try await track.load(.naturalSize)
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else { throw Failure.frameUnavailable }
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? Failure.frameUnavailable }
        let scale = longSide.map { min(1, Double($0) / Double(max(size.width, size.height))) } ?? 1
        let session = try Session(destination: destination, width: Int(size.width * scale) & ~1,
                                  height: Int(size.height * scale) & ~1, quality: quality)
        let wanted = Set(times.map { Int($0.rounded()) })
        var kept: [Double] = []
        do {
            while let sample = output.copyNextSampleBuffer() {
                try Task.checkCancellation()
                let frame = Int(CMSampleBufferGetPresentationTimeStamp(sample).seconds.rounded())
                guard wanted.contains(frame), let decoded = CMSampleBufferGetImageBuffer(sample) else { continue }
                guard let buffer = session.fitted(decoded) else { throw Failure.writeFailed("A frame could not be resized.") }
                try await session.append(buffer, frame: kept.count)
                kept.append(Double(frame))
            }
            guard reader.status == .completed else { throw reader.error ?? Failure.frameUnavailable }
            guard !kept.isEmpty else { throw Failure.writeFailed("No frames remain.") }
            try await session.finish()
            withExtendedLifetime(asset) {}
            return kept
        } catch {
            reader.cancelReading()
            session.cancel()
            throw error
        }
    }

    /// Writes beside the destination, proves the last frame decodes, then moves it into place
    /// (Reprise `FrameArchiver.writeMovie`, FrameArchive.swift:474-482).
    private static func writeMovie<T: Collection>(to destination: URL, _ encode: (URL) async throws -> T) async throws -> T {
        let folder = destination.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let partial = folder.appendingPathComponent(".partial-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: partial) }
        let frames = try await encode(partial)
        _ = try await FrameReader(movie: partial).image(at: Double(frames.count - 1))
        try FileManager.default.moveItem(at: partial, to: destination)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: destination.path)
        return frames
    }

    /// One HEVC movie being written; keyframes every 30 frames bound the decode for any frame,
    /// and each 30-frame fragment is written into the destination as the encoder hands it over.
    private final class Session {
        let writer: AVAssetWriter
        let input: AVAssetWriterInput
        let adaptor: AVAssetWriterInputPixelBufferAdaptor
        let output: SegmentFile
        let width: Int
        let height: Int
        private var transfer: VTPixelTransferSession?

        init(destination: URL, width: Int, height: Int, quality: Double) throws {
            guard width >= 2, height >= 2 else { throw Failure.writeFailed("Invalid frame size.") }
            self.width = width; self.height = height
            var color: [String: Any] = [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                                        AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                                        AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2]
            // Pixels are drawn in sRGB; tag them as such where the system can say so.
            if #available(macOS 15, *) { color[AVVideoTransferFunctionKey] = AVVideoTransferFunction_IEC_sRGB }
            let settings: [String: Any] = [
                AVVideoCodecKey: AVVideoCodecType.hevc, AVVideoWidthKey: width, AVVideoHeightKey: height,
                AVVideoColorPropertiesKey: color,
                AVVideoCompressionPropertiesKey: [AVVideoQualityKey: min(1, max(0.3, quality.isFinite ? quality : balancedQuality)),
                                                  AVVideoMaxKeyFrameIntervalKey: keyFrameInterval,
                                                  AVVideoAllowFrameReorderingKey: false,
                                                  AVVideoExpectedSourceFrameRateKey: 1]
            ]
            writer = AVAssetWriter(contentType: UTType.mpeg4Movie)
            writer.outputFileTypeProfile = .mpeg4AppleHLS
            writer.preferredOutputSegmentInterval = CMTime(value: CMTimeValue(keyFrameInterval), timescale: 1)
            writer.initialSegmentStartTime = .zero
            output = try SegmentFile(destination: destination)
            writer.delegate = output
            guard writer.canApply(outputSettings: settings, forMediaType: .video) else { output.cancel(); throw Failure.encoderUnavailable }
            input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
            input.expectsMediaDataInRealTime = false
            adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height])
            guard writer.canAdd(input) else { output.cancel(); throw Failure.encoderUnavailable }
            writer.add(input)
            guard writer.startWriting() else {
                output.cancel()
                throw Failure.writeFailed(writer.error?.localizedDescription ?? "Writer did not start.")
            }
            writer.startSession(atSourceTime: .zero)
        }

        func pixelBuffer(drawing still: Data) -> CVPixelBuffer? {
            guard let source = CGImageSourceCreateWithData(still as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCache: false] as CFDictionary),
                  image.width & ~1 == width, image.height & ~1 == height else { return nil }
            var created: CVPixelBuffer?
            if let pool = adaptor.pixelBufferPool { CVPixelBufferPoolCreatePixelBuffer(nil, pool, &created) }
            else { CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &created) }
            guard let buffer = created, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
            CVPixelBufferLockBaseAddress(buffer, [])
            defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
            guard let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8,
                                          bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: space,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
            // An odd edge loses one pixel instead of resampling the whole screen.
            context.draw(image, in: CGRect(x: 0, y: height - image.height, width: image.width, height: image.height))
            return buffer
        }

        /// A decoded frame at this movie's size: same-size frames pass through, larger ones are
        /// averaged down so small text stays as legible as the size allows.
        func fitted(_ buffer: CVPixelBuffer) -> CVPixelBuffer? {
            guard CVPixelBufferGetWidth(buffer) != width || CVPixelBufferGetHeight(buffer) != height else { return buffer }
            if transfer == nil {
                VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer)
                if let transfer { VTSessionSetProperty(transfer, key: kVTPixelTransferPropertyKey_DownsamplingMode, value: kVTDownsamplingMode_Average) }
            }
            var scaled: CVPixelBuffer?
            if let pool = adaptor.pixelBufferPool { CVPixelBufferPoolCreatePixelBuffer(nil, pool, &scaled) }
            else { CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &scaled) }
            guard let transfer, let scaled, VTPixelTransferSessionTransferImage(transfer, from: buffer, to: scaled) == noErr else { return nil }
            return scaled
        }

        deinit { if let transfer { VTPixelTransferSessionInvalidate(transfer) } }

        func append(_ buffer: CVPixelBuffer, frame: Int) async throws {
            while !input.isReadyForMoreMediaData {
                guard writer.status == .writing else { throw Failure.writeFailed(writer.error?.localizedDescription ?? "Encoder stopped.") }
                try await Task.sleep(for: .milliseconds(10))
            }
            guard adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 1)) else {
                throw Failure.writeFailed(writer.error?.localizedDescription ?? "Frame was not accepted.")
            }
        }

        func finish() async throws {
            input.markAsFinished()
            await writer.finishWriting()
            guard writer.status == .completed else { throw Failure.writeFailed(writer.error?.localizedDescription ?? "Movie did not finish.") }
            try output.finish()
        }

        func cancel() {
            if writer.status == .writing { writer.cancelWriting() }
            output.cancel()
        }
    }

    /// Receives the encoder's fragments on its own queue and writes them in order to the partial movie.
    private final class SegmentFile: NSObject, AVAssetWriterDelegate, @unchecked Sendable {
        private let handle: FileHandle
        private let lock = NSLock()
        private var failure: Error?
        private var closed = false

        init(destination: URL) throws {
            guard FileManager.default.createFile(atPath: destination.path, contents: nil, attributes: [.posixPermissions: 0o600]) else {
                throw Failure.writeFailed("Could not create the partial movie.")
            }
            handle = try FileHandle(forWritingTo: destination)
        }

        func assetWriter(_ assetWriter: AVAssetWriter, didOutputSegmentData segmentData: Data, segmentType: AVAssetSegmentType, segmentReport: AVAssetSegmentReport?) {
            lock.lock(); defer { lock.unlock() }
            guard failure == nil, !closed else { return }
            do { try handle.write(contentsOf: segmentData) } catch { failure = error }
        }

        func finish() throws {
            lock.lock(); defer { lock.unlock() }
            guard !closed else { return }
            closed = true
            defer { try? handle.close() }
            if let failure { throw Failure.writeFailed(failure.localizedDescription) }
            try handle.synchronize()
        }

        func cancel() {
            lock.lock(); defer { lock.unlock() }
            guard !closed else { return }
            closed = true
            try? handle.close()
        }
    }
}

/// Exact-frame decoder for one archive movie. AVAssetImageGenerator decodes from the previous keyframe.
public final class FrameReader: @unchecked Sendable {
    private let source: Result<(AVURLAsset, AVAssetImageGenerator), Error>

    public init(movie: URL, maxPixels: Int = 0) {
        source = Result {
            let asset = AVURLAsset(url: movie)
            let generator = AVAssetImageGenerator(asset: asset)
            generator.requestedTimeToleranceBefore = .zero
            generator.requestedTimeToleranceAfter = .zero
            if maxPixels > 0 { generator.maximumSize = CGSize(width: maxPixels, height: maxPixels) }
            return (asset, generator)
        }
    }

    public func image(at offset: Double) async throws -> CGImage {
        let (_, generator) = try source.get()
        let (image, actual) = try await generator.image(at: CMTime(seconds: offset, preferredTimescale: 600))
        guard abs(actual.seconds - offset) < 0.5 else { throw FrameArchive.Failure.frameUnavailable }
        return image
    }
}
