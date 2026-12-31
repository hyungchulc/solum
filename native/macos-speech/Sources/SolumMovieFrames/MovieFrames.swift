import AVFoundation
import CoreGraphics
import Foundation
import ImageIO

/// Single frames out of one movie, as JPEG. Reprise keeps its old screens in such movies, one frame per second.
/// The caller owns the file and removes it afterwards. Nothing is written but the answer.
public enum MovieFrames {
    public static let maximumRequestBytes = 64 * 1024
    static let maximumOffsets = 500

    /// `[1,"movieFrames","/absolute/movie.mp4",[0,1,2]]`, with the offsets in seconds.
    struct Request: Decodable {
        let filePath: String
        let offsets: [Double]
        init(from decoder: Decoder) throws {
            var fields = try decoder.unkeyedContainer()
            guard try fields.decode(Int.self) == 1, try fields.decode(String.self) == "movieFrames" else { throw Invalid.request }
            filePath = try fields.decode(String.self)
            offsets = try fields.decode([Double].self)
            guard fields.isAtEnd, filePath.hasPrefix("/"), !filePath.contains("\0"),
                  offsets.count <= MovieFrames.maximumOffsets,
                  offsets.allSatisfy({ $0.isFinite && $0 >= 0 && $0 < 10_000_000 }) else { throw Invalid.request }
        }
    }
    enum Invalid: Error { case request }

    /// Gives one answer for each offset, in their order: the length of the JPEG as four bytes, the lowest first, and the JPEG.
    /// A frame that cannot be read has the length 0. False when the request is not one, and then nothing is given.
    public static func answer(_ request: Data, give: (Data) throws -> Void) async throws -> Bool {
        guard request.count <= maximumRequestBytes, let asked = try? JSONDecoder().decode(Request.self, from: request) else { return false }
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: URL(fileURLWithPath: asked.filePath)))
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = .zero
        for offset in asked.offsets {
            let picture = await frame(generator, at: offset) ?? Data()
            var length = UInt32(picture.count).littleEndian
            var part = Data(bytes: &length, count: 4)
            part.append(picture)
            try give(part)
        }
        return true
    }

    private static func frame(_ generator: AVAssetImageGenerator, at offset: Double) async -> Data? {
        guard let found = try? await generator.image(at: CMTime(seconds: offset, preferredTimescale: 600)),
              // Another frame would be another screen.
              abs(found.actualTime.seconds - offset) < 0.5 else { return nil }
        return jpeg(found.image)
    }

    private static func jpeg(_ image: CGImage) -> Data? {
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output as CFMutableData, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? output as Data : nil
    }
}
