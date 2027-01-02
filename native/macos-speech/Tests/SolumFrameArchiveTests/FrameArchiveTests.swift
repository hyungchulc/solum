import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import SolumFrameArchive

final class FrameArchiveTests: XCTestCase {
    private let colors: [(Double, Double, Double)] = [(0.9, 0.2, 0.1), (0.1, 0.7, 0.2), (0.2, 0.3, 0.9)]

    // MARK: - The wire: what is not a request

    func testRefusesWhatIsNoRequest() async {
        let wrong = [
            "", "null", "[]", "{}", "{\"v\":1}", "{\"v\":1,\"op\":\"frameSize\",\"source\":\"/a.mp4\",}",
            "{\"v\":2,\"op\":\"frameSize\",\"source\":\"/a.mp4\"}",
            "{\"v\":\"1\",\"op\":\"frameSize\",\"source\":\"/a.mp4\"}",
            "{\"v\":true,\"op\":\"frameSize\",\"source\":\"/a.mp4\"}",
            "{\"v\":1.5,\"op\":\"frameSize\",\"source\":\"/a.mp4\"}",
            "{\"v\":1,\"op\":123,\"source\":\"/a.mp4\"}",
            "{\"v\":1,\"op\":\"movieFrames\",\"source\":\"/a.mp4\"}",
            "{\"v\":1,\"op\":\"frameSize\"}",
            "{\"v\":1,\"op\":\"frameSize\",\"source\":null}",
            "{\"v\":1,\"op\":\"frameSize\",\"source\":\"relative.mp4\"}",
            "{\"v\":1,\"op\":\"frameSize\",\"source\":\"/a\\u0000.mp4\"}",
            "{\"v\":1,\"op\":\"frameSize\",\"source\":\"/a.mp4\",\"extra\":true}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":320,\"height\":200,\"quality\":0.65,\"stills\":\"/a.png\"}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":320,\"height\":200,\"quality\":0.65,\"stills\":[]}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":320,\"height\":200,\"quality\":0.65,\"stills\":[\"relative.png\"]}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":1,\"height\":200,\"quality\":0.65,\"stills\":[\"/a.png\"]}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":16385,\"height\":200,\"quality\":0.65,\"stills\":[\"/a.png\"]}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":320.5,\"height\":200,\"quality\":0.65,\"stills\":[\"/a.png\"]}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":320,\"height\":200,\"quality\":1.1,\"stills\":[\"/a.png\"]}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":320,\"height\":200,\"quality\":-0.1,\"stills\":[\"/a.png\"]}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":320,\"height\":200,\"quality\":\"0.65\",\"stills\":[\"/a.png\"]}",
            "{\"v\":1,\"op\":\"write\",\"destination\":\"/a.mp4\",\"width\":true,\"height\":200,\"quality\":0.65,\"stills\":[\"/a.png\"]}",
            "{\"v\":1,\"op\":\"rewrite\",\"source\":\"/a.mp4\",\"destination\":\"/b.mp4\",\"keeping\":[-1],\"quality\":0.65}",
            "{\"v\":1,\"op\":\"rewrite\",\"source\":\"/a.mp4\",\"destination\":\"/b.mp4\",\"keeping\":[10000000],\"quality\":0.65}",
            "{\"v\":1,\"op\":\"rewrite\",\"source\":\"/a.mp4\",\"destination\":\"/b.mp4\",\"keeping\":[0,\"1\"],\"quality\":0.65}",
            "{\"v\":1,\"op\":\"rewrite\",\"source\":\"/a.mp4\",\"destination\":\"/b.mp4\",\"keeping\":\"0\",\"quality\":0.65}",
            "{\"v\":1,\"op\":\"rewrite\",\"source\":\"/a.mp4\",\"destination\":\"/b.mp4\",\"keeping\":[0],\"quality\":0.65,\"longSide\":1}",
            "{\"v\":1,\"op\":\"rewrite\",\"source\":\"/a.mp4\",\"destination\":\"/b.mp4\",\"keeping\":[0],\"quality\":0.65,\"longSide\":16385}",
            "{\"v\":1,\"op\":\"rewrite\",\"source\":\"/a.mp4\",\"destination\":\"/b.mp4\",\"keeping\":[0],\"quality\":0.65,\"longSide\":null}",
            "{\"v\":1,\"op\":\"rewrite\",\"source\":\"/a.mp4\",\"destination\":\"/b.mp4\",\"keeping\":[0],\"quality\":0.65,\"extra\":1}"
        ]
        for request in wrong {
            XCTAssertNil(FrameArchive.parse(Data(request.utf8)), request)
            let answer = await FrameArchive.answer(Data(request.utf8))
            XCTAssertNil(answer, request)
        }
        let garbage = await FrameArchive.answer(Data([0xFF, 0xFE, 0xFD]))
        XCTAssertNil(garbage)
        let padded = String(decoding: [UInt8](repeating: 0x20, count: 64 * 1024 + 1), as: UTF8.self)
        XCTAssertNil(FrameArchive.parse(Data(padded.utf8)))
    }

    func testAcceptsTheContractBounds() throws {
        XCTAssertEqual(try parse(["v": 1, "op": "frameSize", "source": "/tmp/a.mp4"]),
                       .frameSize(FrameArchive.FrameSizeRequest(source: "/tmp/a.mp4")))
        XCTAssertEqual(try parse(["v": 1, "op": "write", "destination": "/tmp/a.mp4", "width": 2, "height": 16384,
                                  "quality": 1, "stills": ["/tmp/s.png"]]),
                       .write(FrameArchive.WriteRequest(destination: "/tmp/a.mp4", width: 2, height: 16384, quality: 1, stills: ["/tmp/s.png"])))
        XCTAssertEqual(try parse(["v": 1, "op": "write", "destination": "/tmp/a.mp4", "width": 1920, "height": 1080,
                                  "quality": 0, "stills": Array(repeating: "/tmp/s.png", count: 600)]),
                       .write(FrameArchive.WriteRequest(destination: "/tmp/a.mp4", width: 1920, height: 1080, quality: 0,
                                                         stills: Array(repeating: "/tmp/s.png", count: 600))))
        XCTAssertEqual(try parse(["v": 1, "op": "rewrite", "source": "/a.mp4", "destination": "/b.mp4",
                                  "keeping": [], "quality": 0.65]),
                       .rewrite(FrameArchive.RewriteRequest(source: "/a.mp4", destination: "/b.mp4", keeping: [], quality: 0.65, longSide: nil)))
        XCTAssertEqual(try parse(["v": 1, "op": "rewrite", "source": "/a.mp4", "destination": "/b.mp4",
                                  "keeping": Array(repeating: 9_999_999.5, count: 600), "quality": 0.65, "longSide": 1280]),
                       .rewrite(FrameArchive.RewriteRequest(source: "/a.mp4", destination: "/b.mp4",
                                                             keeping: Array(repeating: 9_999_999.5, count: 600), quality: 0.65, longSide: 1280)))
        let longest = "/" + String(repeating: "a", count: 4091) + ".png"
        XCTAssertEqual(longest.utf8.count, 4096)
        XCTAssertNotNil(FrameArchive.parse(try json(["v": 1, "op": "frameSize", "source": longest])))
        let tooLong = "/" + String(repeating: "a", count: 4092) + ".png"
        XCTAssertNil(FrameArchive.parse(try json(["v": 1, "op": "frameSize", "source": tooLong])))
        XCTAssertNil(FrameArchive.parse(try json(["v": 1, "op": "write", "destination": "/a.mp4", "width": 320, "height": 200,
                                                   "quality": 0.65, "stills": Array(repeating: "/s.png", count: 601)])))
        XCTAssertNil(FrameArchive.parse(try json(["v": 1, "op": "rewrite", "source": "/a.mp4", "destination": "/b.mp4",
                                                   "keeping": Array(repeating: 0, count: 601), "quality": 0.65])))
    }

    func testAnswersAnErrorForAMovieThatIsNotThere() async throws {
        let request = try json(["v": 1, "op": "frameSize", "source": "/tmp/solum-missing-\(UUID().uuidString).mp4"])
        let reply = await FrameArchive.answer(request)
        let answer = try XCTUnwrap(reply)
        XCTAssertLessThanOrEqual(answer.count, FrameArchive.maximumAnswerBytes)
        let object = try XCTUnwrap(try JSONSerialization.jsonObject(with: answer) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["v", "ok", "error"])
        XCTAssertEqual(object["v"] as? Int, 1)
        XCTAssertEqual(object["ok"] as? Bool, false)
        let message = try XCTUnwrap(object["error"] as? String)
        XCTAssertFalse(message.isEmpty)
        XCTAssertLessThanOrEqual(message.utf16.count, 1024)
    }

    // MARK: - Encoding, rewriting and reading frames

    func testWritesStillsAsAnHEVCMovie() async throws {
        let root = try temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let stills = root.appendingPathComponent("stills")
        try FileManager.default.createDirectory(at: stills, withIntermediateDirectories: true)
        let first = stills.appendingPathComponent("a.png"), second = stills.appendingPathComponent("b.png"), third = stills.appendingPathComponent("c.png")
        try writeStill(color: colors[0], width: 320, height: 200, to: first)
        try writeStill(color: colors[1], width: 320, height: 200, to: second)
        try writeStill(color: colors[2], width: 320, height: 200, to: third)
        let wrongSize = stills.appendingPathComponent("small.png")
        try writeStill(color: colors[0], width: 160, height: 100, to: wrongSize)
        let missing = stills.appendingPathComponent("missing.png")
        XCTAssertEqual(try FrameArchive.pixelSize(of: Data(contentsOf: first)), CGSize(width: 320, height: 200))
        XCTAssertNil(FrameArchive.pixelSize(of: Data([0, 1, 2, 3])))

        // Missing, unreadable and other-size stills are skipped; the rest keep their order.
        let destination = root.appendingPathComponent("archive/2027-01-02/movie.mp4")
        let written = try await attempt {
            try await FrameArchive.write([first, missing, second, wrongSize, third],
                                         size: CGSize(width: 320, height: 200), to: destination, quality: FrameArchive.balancedQuality)
        }
        XCTAssertEqual(written, [0, 2, 4])
        XCTAssertTrue(FileManager.default.fileExists(atPath: destination.path))
        XCTAssertEqual(try permissions(destination), 0o600)
        XCTAssertEqual(try permissions(destination.deletingLastPathComponent()), 0o700)
        let beside = try FileManager.default.contentsOfDirectory(atPath: destination.deletingLastPathComponent().path)
        XCTAssertFalse(beside.contains { $0.hasPrefix(".partial-") }, "\(beside)")

        let size = try await FrameArchive.frameSize(of: destination)
        XCTAssertEqual(size, CGSize(width: 320, height: 200))
        let movie = try await samples(of: destination)
        XCTAssertEqual(movie.subtype, kCMVideoCodecType_HEVC)
        XCTAssertEqual(movie.times.map { $0.rounded() }, [0, 1, 2])

        let reader = FrameReader(movie: destination)
        for (offset, color) in [(0.0, colors[0]), (1.0, colors[1]), (2.0, colors[2])] {
            try assertColor(try await reader.image(at: offset), matches: color)
        }
        do {
            _ = try await reader.image(at: 9)
            XCTFail("The movie ends at frame 2")
        } catch {
            // No frame at 9 seconds.
        }
    }

    func testRewritesKeepingFramesAndScalesDown() async throws {
        let root = try temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let movie = root.appendingPathComponent("original.mp4")
        try await makeMovie(colors, at: movie)

        let reduced = root.appendingPathComponent("small/reduced.mp4")
        let kept = try await attempt {
            try await FrameArchive.rewrite(movie, keeping: [0.0, 2.0], to: reduced, quality: FrameArchive.balancedQuality, longSide: 160)
        }
        XCTAssertEqual(kept, [0, 2])
        XCTAssertTrue(FileManager.default.fileExists(atPath: movie.path), "The old movie stays until the caller removes it")
        XCTAssertEqual(try permissions(reduced), 0o600)
        let reducedSize = try await FrameArchive.frameSize(of: reduced)
        XCTAssertEqual(reducedSize, CGSize(width: 160, height: 100))
        let reducedSamples = try await samples(of: reduced)
        XCTAssertEqual(reducedSamples.subtype, kCMVideoCodecType_HEVC)
        XCTAssertEqual(reducedSamples.times.map { $0.rounded() }, [0, 1])
        let reader = FrameReader(movie: reduced)
        try assertColor(try await reader.image(at: 0), matches: colors[0])
        try assertColor(try await reader.image(at: 1), matches: colors[2])
        let beside = try FileManager.default.contentsOfDirectory(atPath: reduced.deletingLastPathComponent().path)
        XCTAssertEqual(beside, ["reduced.mp4"])

        let sameSize = root.appendingPathComponent("same.mp4")
        let one = try await FrameArchive.rewrite(movie, keeping: [1.0], to: sameSize, quality: FrameArchive.balancedQuality)
        XCTAssertEqual(one, [1])
        let sameSizeFrames = try await FrameArchive.frameSize(of: sameSize)
        XCTAssertEqual(sameSizeFrames, CGSize(width: 320, height: 200))
        try assertColor(try await FrameReader(movie: sameSize).image(at: 0), matches: colors[1])
    }

    func testAnswersOverTheWire() async throws {
        let root = try temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let stills = root.appendingPathComponent("stills")
        try FileManager.default.createDirectory(at: stills, withIntermediateDirectories: true)
        let first = stills.appendingPathComponent("a.png"), second = stills.appendingPathComponent("b.png")
        try writeStill(color: colors[0], width: 320, height: 200, to: first)
        try writeStill(color: colors[1], width: 320, height: 200, to: second)
        let movie = root.appendingPathComponent("archive/day/movie.mp4")

        let askWrite: [String: Any] = ["v": 1, "op": "write", "destination": movie.path, "width": 320, "height": 200,
                                       "quality": 0.65, "stills": [first.path, second.path]]
        let written = try await answerObject(askWrite)
        if written["ok"] as? Bool == false, let message = written["error"] as? String, message.contains("HEVC encoding is unavailable") {
            throw XCTSkip("HEVC encoding is unavailable on this runner: \(message)")
        }
        XCTAssertEqual(Set(written.keys), ["v", "ok", "op", "written"])
        XCTAssertEqual(written["v"] as? Int, 1)
        XCTAssertEqual(written["ok"] as? Bool, true)
        XCTAssertEqual(written["op"] as? String, "write")
        XCTAssertEqual(written["written"] as? [Int], [0, 1])

        let sized = try await answerObject(["v": 1, "op": "frameSize", "source": movie.path])
        XCTAssertEqual(Set(sized.keys), ["v", "ok", "op", "width", "height"])
        XCTAssertEqual(sized["ok"] as? Bool, true)
        XCTAssertEqual(sized["op"] as? String, "frameSize")
        XCTAssertEqual(sized["width"] as? Int, 320)
        XCTAssertEqual(sized["height"] as? Int, 200)

        let rewritten = root.appendingPathComponent("archive/day/kept.mp4")
        let kept = try await answerObject(["v": 1, "op": "rewrite", "source": movie.path, "destination": rewritten.path,
                                           "keeping": [1], "quality": 0.65])
        XCTAssertEqual(Set(kept.keys), ["v", "ok", "op", "kept"])
        XCTAssertEqual(kept["kept"] as? [Int], [1])

        // Keeping nothing is an error answer, and no file is left behind.
        let nothing = root.appendingPathComponent("archive/day/none.mp4")
        let empty = try await answerObject(["v": 1, "op": "rewrite", "source": movie.path, "destination": nothing.path,
                                            "keeping": [], "quality": 0.65])
        XCTAssertEqual(Set(empty.keys), ["v", "ok", "error"])
        XCTAssertEqual(empty["ok"] as? Bool, false)
        XCTAssertTrue((empty["error"] as? String)?.contains("No frames remain") == true)
        XCTAssertFalse(FileManager.default.fileExists(atPath: nothing.path))

        // No readable still at all is an error answer too, and writes nothing.
        let unread = root.appendingPathComponent("archive/day/unread.mp4")
        let failed = try await answerObject(["v": 1, "op": "write", "destination": unread.path, "width": 320, "height": 200,
                                             "quality": 0.65, "stills": [stills.appendingPathComponent("gone.png").path]])
        XCTAssertEqual(failed["ok"] as? Bool, false)
        XCTAssertTrue((failed["error"] as? String)?.contains("No readable screen images") == true)
        XCTAssertFalse(FileManager.default.fileExists(atPath: unread.path))
        let left = try FileManager.default.contentsOfDirectory(atPath: unread.deletingLastPathComponent().path)
        XCTAssertFalse(left.contains { $0.hasPrefix(".partial-") }, "\(left)")
    }

    // MARK: - Helpers

    /// Runs an encoder step, skipping the test on a runner without an HEVC encoder as Reprise's tests do.
    private func attempt<T>(_ body: () async throws -> T) async throws -> T {
        do {
            return try await body()
        } catch let error as FrameArchive.Failure {
            if case .encoderUnavailable = error { throw XCTSkip("HEVC encoding is unavailable on this runner: \(error.localizedDescription)") }
            throw error
        }
    }

    private func temporaryRoot() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("solum-frame-archive-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    private func json(_ object: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: object, options: [])
    }

    private func parse(_ object: [String: Any]) throws -> FrameArchive.Request {
        try XCTUnwrap(FrameArchive.parse(try json(object)))
    }

    private func answerObject(_ request: [String: Any]) async throws -> [String: Any] {
        let reply = await FrameArchive.answer(try json(request))
        let answer = try XCTUnwrap(reply, "No answer to \(String(describing: request["op"]))")
        XCTAssertLessThanOrEqual(answer.count, FrameArchive.maximumAnswerBytes)
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: answer) as? [String: Any])
    }

    private func permissions(_ url: URL) throws -> Int {
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        let mode = try XCTUnwrap(attributes[.posixPermissions] as? NSNumber)
        return mode.intValue & 0o777
    }

    private func makeMovie(_ colors: [(Double, Double, Double)], at movie: URL) async throws {
        let stills = try temporaryRoot()
        defer { try? FileManager.default.removeItem(at: stills) }
        var urls: [URL] = []
        for (index, color) in colors.enumerated() {
            let url = stills.appendingPathComponent("still-\(index).png")
            try writeStill(color: color, width: 320, height: 200, to: url)
            urls.append(url)
        }
        let written = try await attempt {
            try await FrameArchive.write(urls, size: CGSize(width: 320, height: 200), to: movie, quality: FrameArchive.balancedQuality)
        }
        XCTAssertEqual(written, Array(colors.indices))
    }

    private func samples(of movie: URL) async throws -> (subtype: FourCharCode?, times: [Double]) {
        let asset = AVURLAsset(url: movie)
        guard let track = try await asset.loadTracks(withMediaType: .video).first else { return (nil, []) }
        // The compressed pass-through carries the codec, but also segment markers with no time.
        var subtype: FourCharCode?
        let codecReader = try AVAssetReader(asset: asset)
        let codecOutput = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        if codecReader.canAdd(codecOutput) {
            codecReader.add(codecOutput)
            if codecReader.startReading() {
                while let sample = codecOutput.copyNextSampleBuffer() {
                    guard let description = CMSampleBufferGetFormatDescription(sample) else { continue }
                    subtype = CMFormatDescriptionGetMediaSubType(description)
                    break
                }
            }
            codecReader.cancelReading()
        }
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
        guard reader.canAdd(output) else { return (subtype, []) }
        reader.add(output)
        guard reader.startReading() else { return (subtype, []) }
        defer { reader.cancelReading() }
        var times: [Double] = []
        while let sample = output.copyNextSampleBuffer() {
            let time = CMSampleBufferGetPresentationTimeStamp(sample)
            guard CMSampleBufferGetImageBuffer(sample) != nil, time.isNumeric else { continue }
            times.append(time.seconds)
        }
        return (subtype, times)
    }

    private func writeStill(color: (Double, Double, Double), width: Int, height: Int, to url: URL) throws {
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(try XCTUnwrap(CGColor(colorSpace: space, components: [color.0, color.1, color.2, 1])))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let image = try XCTUnwrap(context.makeImage())
        let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
    }

    private func assertColor(_ image: CGImage, matches color: (Double, Double, Double), accuracy: Double = 0.08,
                             file: StaticString = #filePath, line: UInt = #line) throws {
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB), file: file, line: line)
        var pixel = [UInt8](repeating: 0, count: 4)
        guard let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: space,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            XCTFail("No bitmap context", file: file, line: line)
            return
        }
        context.interpolationQuality = .medium
        context.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        for (channel, expected) in [color.0, color.1, color.2].enumerated() {
            XCTAssertEqual(Double(pixel[channel]) / 255, expected, accuracy: accuracy, "channel \(channel)", file: file, line: line)
        }
    }
}
