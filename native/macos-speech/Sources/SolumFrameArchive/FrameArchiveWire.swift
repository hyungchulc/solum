import CoreFoundation
import CoreGraphics
import Foundation

/// The one-request, one-answer JSON wire of the `frame-archive` helper. The contract is
/// `packages/core/src/timeline/archivePlan.ts` (`FRAME_ARCHIVE_COMMAND`, Slice 1 of Reprise port #4):
/// one UTF-8 JSON object of at most 64 KiB on stdin, one UTF-8 JSON object of at most 64 KiB on
/// stdout. What is not a request gets no answer at all (the command exits 1); a request that cannot
/// be carried out gets `{"v":1,"ok":false,"error":"..."}`. Only the destination and its temporary
/// `.partial-<uuid>.mp4` beside it are written, and answers carry indices or sizes, never pictures.
extension FrameArchive {
    /// argv word for the helper, as `movie-frames` is for `MovieFrames` (archivePlan.ts: FRAME_ARCHIVE_COMMAND).
    public static let command = "frame-archive"
    public static let wireVersion = 1
    /// As `MovieFrames.maximumRequestBytes` (MovieFrames.swift:9).
    public static let maximumRequestBytes = 64 * 1024
    public static let maximumAnswerBytes = 64 * 1024
    /// A movie never holds more frames than one batch (`FrameArchiver.batchFrames`, FrameArchive.swift:318).
    public static let maximumStills = 600
    public static let maximumKeeping = 600
    /// As MovieFrames' offset bound `$0 >= 0 && $0 < 10_000_000` (MovieFrames.swift:24).
    public static let maximumOffsetSeconds = 10_000_000.0
    /// Wire guard, not in Reprise: no real display comes near this.
    public static let maximumDimension = 16_384
    /// Wire guard, not in Reprise.
    public static let maximumPathBytes = 4096
    static let maximumErrorLength = 1024

    struct WriteRequest: Equatable {
        let destination: String
        let width: Int
        let height: Int
        let quality: Double
        let stills: [String]
    }

    struct RewriteRequest: Equatable {
        let source: String
        let destination: String
        let keeping: [Double]
        let quality: Double
        let longSide: Int?
    }

    struct FrameSizeRequest: Equatable {
        let source: String
    }

    enum Request: Equatable {
        case write(WriteRequest)
        case rewrite(RewriteRequest)
        case frameSize(FrameSizeRequest)
    }

    /// Reads the request a helper gets on stdin: strict fields, or nil (no answer, exit 1).
    static func parse(_ data: Data) -> Request? {
        guard !data.isEmpty, let text = String(data: data, encoding: .utf8), text.utf8.count <= maximumRequestBytes,
              !hasTrailingComma(text),
              let root = try? JSONSerialization.jsonObject(with: data, options: []),
              let object = root as? [String: Any] else { return nil }
        guard let version = integer(object["v"]), version == wireVersion, let op = object["op"] as? String else { return nil }
        switch op {
        case "write":
            guard Set(object.keys) == ["v", "op", "destination", "width", "height", "quality", "stills"],
                  let destination = object["destination"] as? String, isValidPath(destination),
                  let width = integer(object["width"]), width >= 2, width <= maximumDimension,
                  let height = integer(object["height"]), height >= 2, height <= maximumDimension,
                  let quality = number(object["quality"]), quality >= 0, quality <= 1,
                  let rawStills = object["stills"] as? [Any], !rawStills.isEmpty, rawStills.count <= maximumStills else { return nil }
            var stills: [String] = []
            stills.reserveCapacity(rawStills.count)
            for item in rawStills {
                guard let path = item as? String, isValidPath(path) else { return nil }
                stills.append(path)
            }
            return .write(WriteRequest(destination: destination, width: width, height: height, quality: quality, stills: stills))
        case "rewrite":
            let hasLongSide = object.keys.contains("longSide")
            let allowed: Set<String> = hasLongSide ? ["v", "op", "source", "destination", "keeping", "quality", "longSide"]
                                                   : ["v", "op", "source", "destination", "keeping", "quality"]
            guard Set(object.keys) == allowed,
                  let source = object["source"] as? String, isValidPath(source),
                  let destination = object["destination"] as? String, isValidPath(destination),
                  let quality = number(object["quality"]), quality >= 0, quality <= 1,
                  let rawKeeping = object["keeping"] as? [Any], rawKeeping.count <= maximumKeeping else { return nil }
            var longSide: Int?
            if hasLongSide {
                guard let value = integer(object["longSide"]), value >= 2, value <= maximumDimension else { return nil }
                longSide = value
            }
            var keeping: [Double] = []
            keeping.reserveCapacity(rawKeeping.count)
            for item in rawKeeping {
                guard let offset = number(item), offset >= 0, offset < maximumOffsetSeconds else { return nil }
                keeping.append(offset)
            }
            return .rewrite(RewriteRequest(source: source, destination: destination, keeping: keeping, quality: quality, longSide: longSide))
        case "frameSize":
            guard Set(object.keys) == ["v", "op", "source"],
                  let source = object["source"] as? String, isValidPath(source) else { return nil }
            return .frameSize(FrameSizeRequest(source: source))
        default:
            return nil
        }
    }

    /// Runs one request and gives the one JSON answer; nil when the bytes are not a request.
    public static func answer(_ request: Data) async -> Data? {
        guard let parsed = parse(request) else { return nil }
        do {
            switch parsed {
            case .write(let ask):
                let stills = ask.stills.map { URL(fileURLWithPath: $0) }
                let written = try await write(stills, size: CGSize(width: ask.width, height: ask.height),
                                              to: URL(fileURLWithPath: ask.destination), quality: ask.quality)
                return answerObject(["v": wireVersion, "ok": true, "op": "write", "written": written])
            case .rewrite(let ask):
                let kept = try await rewrite(URL(fileURLWithPath: ask.source), keeping: ask.keeping,
                                             to: URL(fileURLWithPath: ask.destination), quality: ask.quality, longSide: ask.longSide)
                guard kept.allSatisfy({ $0.isFinite && $0 >= 0 && $0 < maximumOffsetSeconds && $0 == $0.rounded() }) else {
                    throw Failure.frameUnavailable
                }
                return answerObject(["v": wireVersion, "ok": true, "op": "rewrite", "kept": kept.map { Int($0) }])
            case .frameSize(let ask):
                let size = try await frameSize(of: URL(fileURLWithPath: ask.source))
                guard let width = Int(exactly: size.width), let height = Int(exactly: size.height),
                      width >= 2, width <= maximumDimension, height >= 2, height <= maximumDimension else {
                    throw Failure.frameUnavailable
                }
                return answerObject(["v": wireVersion, "ok": true, "op": "frameSize", "width": width, "height": height])
            }
        } catch {
            return answerObject(["v": wireVersion, "ok": false, "error": errorText(error)])
        }
    }

    /// JSONSerialization on this system accepts a trailing comma before `}` or `]`, while
    /// JavaScript's `JSON.parse` (which the contract's parser uses) does not; refuse it here.
    private static func hasTrailingComma(_ text: String) -> Bool {
        var inString = false, escaped = false, afterComma = false
        for character in text {
            if inString {
                if escaped { escaped = false }
                else if character == "\\" { escaped = true }
                else if character == "\"" { inString = false }
                continue
            }
            switch character {
            case "\"":
                inString = true
                afterComma = false
            case " ", "\n", "\r", "\t": continue
            case ",": afterComma = true
            case "}", "]":
                if afterComma { return true }
                afterComma = false
            default: afterComma = false
            }
        }
        return false
    }

    private static func isValidPath(_ value: String) -> Bool {
        value.hasPrefix("/") && !value.contains("\0") && value.utf8.count <= maximumPathBytes
    }

    private static func isBoolean(_ value: Any) -> Bool {
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) == CFBooleanGetTypeID()
    }

    private static func number(_ value: Any?) -> Double? {
        guard let value, !isBoolean(value), let number = value as? NSNumber else { return nil }
        let double = number.doubleValue
        return double.isFinite ? double : nil
    }

    private static func integer(_ value: Any?) -> Int? {
        guard let double = number(value), double == double.rounded(.towardZero), abs(double) <= 2_147_483_647 else { return nil }
        return Int(double)
    }

    private static func errorText(_ error: Error) -> String {
        let described = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        let text = described.isEmpty ? "The frame archive operation failed." : described
        let clipped = String(decoding: Array(text.utf16.prefix(maximumErrorLength)), as: UTF16.self)
        return clipped.isEmpty ? "The frame archive operation failed." : clipped
    }

    private static func answerObject(_ object: [String: Any]) -> Data? {
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object, options: []),
              data.count <= maximumAnswerBytes else { return nil }
        return data
    }
}
