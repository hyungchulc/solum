import AVFoundation
import Foundation

/// What is in a file that somebody has attached: the text of a PDF or a document, a picture as every model takes it and what is written in
/// it, and a sound as speech recognition wants it. A process reads one file and ends, so one that is built to do harm or takes too
/// long ends with it. The bytes come with the request wherever the system takes them like that, and then nothing of the file lies anywhere else.
public enum FileReading {
    static let maximumLineBytes = 16 * 1024
    public static let maximumRequestBytes = 256 * 1024 * 1024 + maximumLineBytes

    /// How large a picture may become, in points on its longer side and in bytes.
    struct Bounds: Equatable {
        let longest: Int
        let bytes: Int
    }
    /// A line with one of these, and behind it the bytes of the file where it has no path:
    /// - `[1,"readFile","picture",2000,1500000,true]`: a JPEG of it, and with `true` the words in it
    /// - `[1,"readFile","pdf",500,50]`: the text of so many pages, where so many of them may be looked at because they have none
    /// - `[1,"readFile","pages",2000,1500000,[1,3]]`: a JPEG of each of these pages
    /// - `[1,"readFile","document"]`: the text of a .doc or .rtf
    /// - `[1,"readFile","sound","/absolute/file.m4a",14400]`: its sound, at most so many seconds of it
    /// - `[1,"readFile","film","/absolute/file.mp4",1000,400000,[0.5,7]]`: a JPEG of each of these seconds
    enum Request: Decodable, Equatable {
        case picture(Bounds, words: Bool)
        case pdf(pages: Int, looked: Int)
        case pages(Bounds, [Int])
        case document
        case sound(path: String, seconds: Int)
        case film(path: String, Bounds, [Double])

        init(from decoder: Decoder) throws {
            var fields = try decoder.unkeyedContainer()
            guard try fields.decode(Int.self) == 1, try fields.decode(String.self) == "readFile" else { throw Invalid.request }
            func number(_ range: ClosedRange<Int>) throws -> Int {
                let value = try fields.decode(Int.self)
                guard range.contains(value) else { throw Invalid.request }
                return value
            }
            func bounds() throws -> Bounds { try Bounds(longest: number(64...4096), bytes: number(20_000...8_000_000)) }
            func path() throws -> String {
                let value = try fields.decode(String.self)
                guard value.hasPrefix("/"), !value.contains("\0"), !value.contains("//"), !value.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else { throw Invalid.request }
                return value
            }
            switch try fields.decode(String.self) {
            case "picture": self = try .picture(bounds(), words: fields.decode(Bool.self))
            case "pdf": self = try .pdf(pages: number(1...5000), looked: number(0...1000))
            case "pages":
                let bounds = try bounds(), pages = try fields.decode([Int].self)
                guard pages.count <= 50, pages.allSatisfy({ $0 > 0 }) else { throw Invalid.request }
                self = .pages(bounds, pages)
            case "document": self = .document
            case "sound": self = try .sound(path: path(), seconds: number(1...86_400))
            case "film":
                let path = try path(), bounds = try bounds(), seconds = try fields.decode([Double].self)
                guard seconds.count <= 50, seconds.allSatisfy({ $0.isFinite && $0 >= 0 && $0 < 10_000_000 }) else { throw Invalid.request }
                self = .film(path: path, bounds, seconds)
            default: throw Invalid.request
            }
            guard fields.isAtEnd else { throw Invalid.request }
        }
    }
    enum Invalid: Error { case request }

    /// Why a file was not read, or not further. Never words of the system, which can hold a path.
    enum Unread: String, Error {
        case unreadable, locked, tooLarge, silent
    }
    struct Facts: Encodable {
        var page: Int?
        var pages: Int?
        var text: String?
        /// The page has no text of its own, so what is on it was looked at.
        var looked: Bool?
        var seconds: Double?
        var film: Bool?
        /// When it was recorded, as far as the file says so.
        var made: Date?
        /// Comes last: `done`, or why not. Without it the answer was cut off.
        var end: String?
    }

    /// Gives the answer in parts: a letter for what it is, its length as four bytes, the lowest first, and the part. `F` is a JSON object, `J`
    /// a JPEG, empty where there is none, and `S` samples of 16 bits, one channel and 16 kHz. False when the request is not one, and then
    /// nothing is given.
    public static func answer(_ request: Data, give: (Data) throws -> Void) async throws -> Bool {
        let line = request.prefix(maximumLineBytes).firstIndex(of: 10) ?? request.endIndex
        guard request.count <= maximumRequestBytes, line - request.startIndex <= maximumLineBytes,
              let asked = try? JSONDecoder().decode(Request.self, from: request[request.startIndex..<line]) else { return false }
        let bytes = line < request.endIndex ? request[(line + 1)...] : Data()
        func part(_ letter: Character, _ content: Data) throws {
            var length = UInt32(content.count).littleEndian
            var part = Data([letter.asciiValue!])
            part.append(Data(bytes: &length, count: 4))
            part.append(content)
            try give(part)
        }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        func facts(_ facts: Facts) throws { try part("F", encoder.encode(facts)) }
        do {
            switch asked {
            case .picture(let bounds, let words):
                try part("J", Pictures.jpeg(of: bytes, within: bounds))
                if words { try facts(Facts(text: Pictures.words(in: bytes))) }
            case .pdf(let pages, let looked):
                try Pages.text(of: bytes, pages: pages, looked: looked, give: facts)
            case .pages(let bounds, let pages):
                try Pages.pictures(of: bytes, pages, within: bounds) { try part("J", $0) }
            case .document:
                try facts(Facts(text: Documents.text(of: bytes)))
            case .sound(let path, let seconds):
                try await Sounds.samples(of: path, seconds: seconds, about: facts) { try part("S", $0) }
            case .film(let path, let bounds, let seconds):
                try await Sounds.pictures(of: path, at: seconds, within: bounds) { try part("J", $0) }
            }
            try facts(Facts(end: "done"))
        } catch let error as Unread {
            try facts(Facts(end: error.rawValue))
        }
        return true
    }
}
