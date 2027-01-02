import AVFoundation
import AppKit
import ImageIO
import PDFKit
import XCTest
@testable import SolumFileReading

/// With made-up files only, and without anything that macOS asks the user for.
final class FileReadingTests: XCTestCase {
    private struct Answer { var known = false, facts: [[String: Any]] = [], pictures: [Data] = [], samples = Data() }

    private func ask(_ line: String, _ bytes: Data = Data()) async throws -> Answer {
        var answer = Answer(), all = Data()
        answer.known = try await FileReading.answer(Data(line.utf8) + [10] + bytes) { all.append($0) }
        var rest = [UInt8](all)[...]
        while let letter = rest.first {
            let length = rest.dropFirst().prefix(4).enumerated().reduce(0) { $0 + Int($1.element) << (8 * $1.offset) }
            let part = Data(rest.dropFirst(5).prefix(length))
            XCTAssertEqual(part.count, length)
            switch letter {
            case UInt8(ascii: "F"): answer.facts.append(try XCTUnwrap(JSONSerialization.jsonObject(with: part) as? [String: Any]))
            case UInt8(ascii: "J"): answer.pictures.append(part)
            case UInt8(ascii: "S"): answer.samples.append(part)
            default: XCTFail("An unknown part")
            }
            rest = rest.dropFirst(5 + length)
        }
        return answer
    }
    private func end(_ answer: Answer) -> String? { answer.facts.last?["end"] as? String }

    func testRefusesWhatIsNoRequest() async throws {
        for wrong in ["", "{}", "[1,\"readFile\"]", "[2,\"readFile\",\"document\"]", "[1,\"movieFrames\",\"/a.mp4\",[0]]", "[1,\"readFile\",\"document\",1]", "[1,\"readFile\",\"page\"]",
                      "[1,\"readFile\",\"picture\",2000,1500000]", "[1,\"readFile\",\"picture\",90000,1500000,true]", "[1,\"readFile\",\"pages\",2000,1500000,[0]]",
                      "[1,\"readFile\",\"sound\",\"a.m4a\",60]", "[1,\"readFile\",\"sound\",\"/a/../b.m4a\",60]", "[1,\"readFile\",\"sound\",\"/a.m4a\",0]", "[1,\"readFile\",\"film\",\"/a.mp4\",1000,400000,[-1]]"] {
            let answer = try await ask(wrong)
            XCTAssertFalse(answer.known, wrong)
            XCTAssertTrue(answer.facts.isEmpty && answer.pictures.isEmpty)
        }
    }

    // MARK: Pictures

    /// The left half is dark and the right half is light, with words on the light one.
    private func image(_ width: Int, _ height: Int, words: String = "") throws -> CGImage {
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(CGColor(gray: 0.1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width / 2, height: height))
        context.setFillColor(CGColor(gray: 0.95, alpha: 1))
        context.fill(CGRect(x: width / 2, y: 0, width: width - width / 2, height: height))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        (words as NSString).draw(in: NSRect(x: width / 2 + 20, y: 20, width: width / 2 - 40, height: height - 60), withAttributes: [.font: NSFont.systemFont(ofSize: 48), .foregroundColor: NSColor.black])
        NSGraphicsContext.restoreGraphicsState()
        return try XCTUnwrap(context.makeImage())
    }
    private func file(_ image: CGImage, _ type: String, _ properties: [CFString: Any] = [:]) throws -> Data {
        let output = NSMutableData(), destination = try XCTUnwrap(CGImageDestinationCreateWithData(output as CFMutableData, type as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return output as Data
    }
    private func opened(_ picture: Data) throws -> (image: CGImage, properties: [CFString: Any]) {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(picture as CFData, nil))
        XCTAssertEqual(CGImageSourceGetType(source) as String?, "public.jpeg")
        return (try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil)), try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]))
    }
    /// How light the picture is at a place, from 0 to 255.
    private func light(_ image: CGImage, _ x: Double, _ y: Double) throws -> Int {
        let context = try XCTUnwrap(CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 1, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.draw(image, in: CGRect(x: -x * Double(image.width), y: -(1 - y) * Double(image.height), width: Double(image.width), height: Double(image.height)))
        return Int(try XCTUnwrap(context.data).load(as: UInt8.self))
    }

    func testMakesAnUprightPictureWithoutItsPlaceOfAnyKind() async throws {
        let place: [CFString: Any] = [kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 37.5, kCGImagePropertyGPSLatitudeRef: "N", kCGImagePropertyGPSLongitude: 127, kCGImagePropertyGPSLongitudeRef: "E"], kCGImagePropertyOrientation: 6]
        for type in ["public.jpeg", "public.heic", "public.tiff", "public.png"] {
            let answer = try await ask("[1,\"readFile\",\"picture\",300,1500000,false]", file(image(600, 400), type, place))
            XCTAssertEqual(end(answer), "done", type)
            let (picture, properties) = try opened(XCTUnwrap(answer.pictures.first))
            // Lies on its left side in the file, so what was on the left is on top.
            XCTAssertEqual([picture.width, picture.height], [200, 300], type)
            XCTAssertLessThan(try light(picture, 0.5, 0.2), 60, type)
            XCTAssertGreaterThan(try light(picture, 0.5, 0.8), 200, type)
            XCTAssertNil(properties[kCGImagePropertyGPSDictionary], type)
        }
    }

    func testStaysWithinItsBoundsAndIsWhiteWhereNothingIs() async throws {
        let context = try XCTUnwrap(CGContext(data: nil, width: 1200, height: 800, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        for x in stride(from: 600, to: 1200, by: 3) { for y in stride(from: 0, to: 800, by: 3) { context.setFillColor(CGColor(red: .random(in: 0...1), green: .random(in: 0...1), blue: .random(in: 0...1), alpha: 1)); context.fill(CGRect(x: x, y: y, width: 3, height: 3)) } }
        let answer = try await ask("[1,\"readFile\",\"picture\",2000,60000,false]", file(XCTUnwrap(context.makeImage()), "public.png"))
        let picture = try XCTUnwrap(answer.pictures.first)
        XCTAssertLessThanOrEqual(picture.count, 60_000)
        XCTAssertGreaterThan(try light(opened(picture).image, 0.2, 0.5), 240)
    }

    func testReadsWhatIsWrittenInAPicture() async throws {
        let answer = try await ask("[1,\"readFile\",\"picture\",2000,1500000,true]", file(image(1400, 500, words: "Opening hours\n영업시간 9시"), "public.png"))
        let text = try XCTUnwrap(answer.facts.first?["text"] as? String)
        XCTAssertTrue(text.contains("Opening hours"), text)
        XCTAssertTrue(text.contains("영업시간"), text)
    }

    func testSaysWhenItIsNoPicture() async throws {
        let answer = try await ask("[1,\"readFile\",\"picture\",2000,1500000,true]", Data("no picture".utf8))
        XCTAssertTrue(answer.known)
        XCTAssertEqual(end(answer), "unreadable")
        XCTAssertTrue(answer.pictures.isEmpty)
    }

    func testPutsTheLanguagesOfThisMacFirst() {
        let supported = ["en-US", "fr-FR", "zh-Hans", "zh-Hant", "ko-KR", "ja-JP"]
        XCTAssertEqual(Pictures.languages(supported: supported, preferred: ["ja-KR", "en-KR"]), ["ja-JP", "en-US", "ko-KR", "zh-Hans", "zh-Hant", "fr-FR"])
        XCTAssertEqual(Pictures.languages(supported: supported, preferred: ["fr-CH", "en-US", "ko-US"]), ["ko-KR", "fr-FR", "en-US", "ja-JP", "zh-Hans", "zh-Hant"])
        XCTAssertEqual(Pictures.languages(supported: supported, preferred: ["zh-TW"]).first, "zh-Hant")
        XCTAssertEqual(Pictures.languages(supported: ["en-US"], preferred: ["ko-KR"]), ["en-US"])
    }

    func testJoinsWordsBesideEachOtherWithATab() {
        let found = [("Date", CGRect(x: 0.1, y: 0.8, width: 0.1, height: 0.04)), ("Cost", CGRect(x: 0.5, y: 0.805, width: 0.1, height: 0.04)), ("May 2", CGRect(x: 0.1, y: 0.7, width: 0.1, height: 0.04)), ("32", CGRect(x: 0.5, y: 0.7, width: 0.1, height: 0.04))]
        XCTAssertEqual(Pictures.lines(found), "Date\tCost\nMay 2\t32")
    }

    // MARK: PDF and documents

    private func pdf(_ pages: [(CGContext, CGRect) throws -> Void], _ options: [CFString: Any] = [:]) throws -> Data {
        let output = NSMutableData(), consumer = try XCTUnwrap(CGDataConsumer(data: output as CFMutableData))
        var box = CGRect(x: 0, y: 0, width: 595, height: 842)
        let context = try XCTUnwrap(CGContext(consumer: consumer, mediaBox: &box, options as CFDictionary))
        for page in pages { context.beginPDFPage(nil); try page(context, box); context.endPDFPage() }
        context.closePDF()
        return output as Data
    }
    private func write(_ text: String) -> (CGContext, CGRect) -> Void {
        { context, box in
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
            (text as NSString).draw(in: box.insetBy(dx: 60, dy: 60), withAttributes: [.font: NSFont.systemFont(ofSize: 18)])
            NSGraphicsContext.restoreGraphicsState()
        }
    }

    func testReadsEachPageOfAPdfAndLooksAtOneThatIsAPicture() async throws {
        let data = try pdf([write("The rent is 300 and the paper is 45."), { [self] context, box in context.draw(try image(1400, 500, words: "Total 5,500"), in: CGRect(x: 0, y: 400, width: box.width, height: 212)) }, { _, _ in }])
        let answer = try await ask("[1,\"readFile\",\"pdf\",500,50]", data), pages = answer.facts.dropFirst().dropLast()
        XCTAssertEqual(answer.facts.first?["pages"] as? Int, 3)
        XCTAssertEqual(pages.map { $0["page"] as? Int }, [1, 2, 3])
        XCTAssertEqual(pages.map { $0["looked"] as? Bool }, [nil, true, nil])
        XCTAssertEqual(pages.first?["text"] as? String, "The rent is 300 and the paper is 45.")
        XCTAssertTrue((pages.dropFirst().first?["text"] as? String)?.contains("5,500") == true)
        XCTAssertEqual(pages.last?["text"] as? String, "")
        XCTAssertEqual(end(answer), "done")

        let few = try await ask("[1,\"readFile\",\"pdf\",1,0]", data)
        XCTAssertEqual(few.facts.compactMap { $0["page"] as? Int }, [1])

        let pictures = try await ask("[1,\"readFile\",\"pages\",1000,1500000,[2,9]]", data).pictures
        XCTAssertEqual(pictures.count, 2)
        XCTAssertEqual(try opened(pictures[0]).image.height, 1000)
        XCTAssertTrue(pictures[1].isEmpty)
    }

    func testReadsWhatSomebodyHasFilledIn() async throws {
        let document = try XCTUnwrap(PDFDocument(data: pdf([write("Name and city of the visitor")]))), page = try XCTUnwrap(document.page(at: 0))
        let field = PDFAnnotation(bounds: CGRect(x: 60, y: 300, width: 200, height: 30), forType: .widget, withProperties: nil)
        field.widgetFieldType = .text
        field.fieldName = "City"
        field.widgetStringValue = "강릉"
        page.addAnnotation(field)
        let answer = try await ask("[1,\"readFile\",\"pdf\",500,50]", XCTUnwrap(document.dataRepresentation()))
        XCTAssertTrue((answer.facts[1]["text"] as? String)?.hasSuffix("City: 강릉") == true)
    }

    func testSaysWhenAPdfHasAPassword() async throws {
        let locked = try pdf([write("Secret")], [kCGPDFContextUserPassword: "made-up", kCGPDFContextOwnerPassword: "made-up too"])
        let answer = try await ask("[1,\"readFile\",\"pdf\",500,50]", locked), damaged = try await ask("[1,\"readFile\",\"pdf\",500,50]", Data("%PDF-1.7 no more".utf8))
        XCTAssertEqual(end(answer), "locked")
        XCTAssertEqual(end(damaged), "unreadable")
    }

    func testTakesSignsWithoutAMeaningForNoText() {
        XCTAssertEqual(Pages.readable("\u{f0a1}\u{f0a2} \u{f0a3}"), "")
        XCTAssertEqual(Pages.readable(" 가나다 \u{f0a1} "), "가나다 \u{f0a1}")
    }

    func testReadsDocAndRtfWithTheirTables() async throws {
        let table = NSTextTable(), text = NSMutableAttributedString(string: "Plan\n")
        table.numberOfColumns = 2
        for (index, cell) in ["Day", "Cost", "May 2", "32"].enumerated() {
            let style = NSMutableParagraphStyle()
            style.textBlocks = [NSTextTableBlock(table: table, startingRow: index / 2, rowSpan: 1, startingColumn: index % 2, columnSpan: 1)]
            text.append(NSAttributedString(string: cell + "\n", attributes: [.paragraphStyle: style]))
        }
        text.append(NSAttributedString(string: "끝\n", attributes: [.paragraphStyle: NSParagraphStyle.default]))
        for type in [NSAttributedString.DocumentType.rtf, .docFormat] {
            let answer = try await ask("[1,\"readFile\",\"document\"]", text.data(from: NSRange(location: 0, length: text.length), documentAttributes: [.documentType: type]))
            XCTAssertEqual(answer.facts.first?["text"] as? String, "Plan\nDay\tCost\nMay 2\t32\n끝", type.rawValue)
        }
        // The system would take it as a page of the web, and ask for the picture in it.
        let page = try await ask("[1,\"readFile\",\"document\"]", Data("<html><img src='http://127.0.0.1:9/a.png'>Hello</html>".utf8))
        XCTAssertEqual(end(page), "unreadable")
    }

    // MARK: Sound

    private func temporary(_ name: String) -> URL { FileManager.default.temporaryDirectory.appendingPathComponent("solum-read-\(UUID().uuidString)-\(name)") }

    func testGivesTheSoundAsSpeechRecognitionWantsIt() async throws {
        for (name, settings) in [("two.wav", [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 2, AVLinearPCMBitDepthKey: 16]), ("one.m4a", [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1])] as [(String, [String: Any])] {
            let url = temporary(name)
            defer { try? FileManager.default.removeItem(at: url) }
            try autoreleasepool {
                let file = try AVAudioFile(forWriting: url, settings: settings), format = file.processingFormat
                let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 88_200))
                buffer.frameLength = 88_200
                // Only on the last channel, so that it is gone when nobody mixes them.
                for index in 0..<88_200 { for channel in 0..<Int(format.channelCount) { buffer.floatChannelData![channel][index] = channel == Int(format.channelCount) - 1 ? sin(Float(index) * 0.05) * 0.8 : 0 } }
                try file.write(from: buffer)
            }
            let answer = try await ask("[1,\"readFile\",\"sound\",\"\(url.path)\",60]")
            XCTAssertEqual(end(answer), "done", name)
            XCTAssertEqual(answer.facts.first?["seconds"] as? Double ?? 0, 2, accuracy: 0.1, name)
            XCTAssertEqual(answer.facts.first?["film"] as? Bool, false)
            // A WAV does not know when it was made.
            let made = (answer.facts.first?["made"] as? String).map { ISO8601DateFormatter().date(from: $0)?.timeIntervalSinceNow ?? .infinity }
            XCTAssertEqual(made.map { abs($0) < 60 }, name == "one.m4a" ? true : nil, name)
            XCTAssertEqual(Double(answer.samples.count) / 32_000, 2, accuracy: 0.1, name)
            let loudest = answer.samples.withUnsafeBytes { $0.bindMemory(to: Int16.self).map { abs(Int($0)) }.max() ?? 0 }
            XCTAssertGreaterThan(loudest, 8_000, name)
            let first = try await ask("[1,\"readFile\",\"sound\",\"\(url.path)\",1]")
            XCTAssertEqual(Double(first.samples.count) / 32_000, 1, accuracy: 0.1, name)
        }
    }

    func testSaysWhenThereIsNoSound() async throws {
        let url = temporary("words.mp3")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("no sound".utf8).write(to: url)
        let wrong = try await ask("[1,\"readFile\",\"sound\",\"\(url.path)\",60]"), gone = try await ask("[1,\"readFile\",\"sound\",\"\(url.path).gone\",60]")
        XCTAssertEqual(end(wrong), "unreadable")
        XCTAssertEqual(end(gone), "unreadable")
        let film = try await ask("[1,\"readFile\",\"film\",\"\(url.path)\",1000,400000,[0,1]]")
        XCTAssertEqual(film.pictures, [Data(), Data()])
    }
}
