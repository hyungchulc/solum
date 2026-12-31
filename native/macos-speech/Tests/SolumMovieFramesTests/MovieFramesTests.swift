import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import XCTest
@testable import SolumMovieFrames

/// With a small movie of made-up colours, one frame per second as in Reprise.
final class MovieFramesTests: XCTestCase {
    private func answers(_ request: String) async throws -> (known: Bool, pictures: [Data]) {
        var pictures: [Data] = []
        let known = try await MovieFrames.answer(Data(request.utf8)) { part in
            let bytes = [UInt8](part)
            let length = Int(bytes[0]) | Int(bytes[1]) << 8 | Int(bytes[2]) << 16 | Int(bytes[3]) << 24
            XCTAssertEqual(length, part.count - 4)
            pictures.append(Data(bytes.dropFirst(4)))
        }
        return (known, pictures)
    }

    func testRefusesWhatIsNoRequest() async throws {
        for wrong in ["", "{}", "[1,\"transcribeOnDevice\",\"/a.mp4\",[0]]", "[2,\"movieFrames\",\"/a.mp4\",[0]]", "[1,\"movieFrames\",\"a.mp4\",[0]]",
                      "[1,\"movieFrames\",\"/a.mp4\",[-1]]", "[1,\"movieFrames\",\"/a.mp4\",[0],1]"] {
            let (known, pictures) = try await answers(wrong)
            XCTAssertFalse(known, wrong)
            XCTAssertTrue(pictures.isEmpty)
        }
    }

    func testGivesOneAnswerForEachFrameAlsoWhenThereIsNone() async throws {
        let movie = FileManager.default.temporaryDirectory.appendingPathComponent("solum-frames-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: movie) }
        try await write(shades: [20, 120, 220], to: movie)
        let (known, pictures) = try await answers("[1,\"movieFrames\",\"\(movie.path)\",[2,0,90]]")
        XCTAssertTrue(known)
        XCTAssertEqual(pictures.count, 3)
        XCTAssertGreaterThan(try shade(pictures[0]), 180)
        XCTAssertLessThan(try shade(pictures[1]), 70)
        XCTAssertTrue(pictures[2].isEmpty)
        let missing = try await answers("[1,\"movieFrames\",\"\(movie.path).gone.mp4\",[0,1]]")
        XCTAssertTrue(missing.known)
        XCTAssertEqual(missing.pictures, [Data(), Data()])
    }

    /// How light the middle of a picture is.
    private func shade(_ picture: Data) throws -> Int {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(picture as CFData, nil))
        XCTAssertEqual(CGImageSourceGetType(source) as String?, "public.jpeg")
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(image.width, 320)
        let context = try XCTUnwrap(CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        let pixel = try XCTUnwrap(context.data)
        return Int(pixel.load(as: UInt8.self))
    }

    private func write(shades: [UInt8], to url: URL) async throws {
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 320, AVVideoHeightKey: 240])
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        writer.add(input)
        XCTAssertTrue(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        for (index, shade) in shades.enumerated() {
            var created: CVPixelBuffer?
            CVPixelBufferCreate(nil, 320, 240, kCVPixelFormatType_32BGRA, nil, &created)
            let buffer = try XCTUnwrap(created)
            CVPixelBufferLockBaseAddress(buffer, [])
            memset(CVPixelBufferGetBaseAddress(buffer), Int32(shade), CVPixelBufferGetDataSize(buffer))
            CVPixelBufferUnlockBaseAddress(buffer, [])
            while !input.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 10_000_000) }
            XCTAssertTrue(adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(index), timescale: 1)))
        }
        input.markAsFinished()
        writer.endSession(atSourceTime: CMTime(value: CMTimeValue(shades.count), timescale: 1))
        await writer.finishWriting()
        XCTAssertEqual(writer.status, .completed)
    }
}
