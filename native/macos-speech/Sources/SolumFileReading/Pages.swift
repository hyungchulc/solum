import CoreGraphics
import Foundation
import PDFKit

enum Pages {
    /// More than any model takes of one file.
    private static let maximumText = 4 * 1024 * 1024
    /// A page with fewer letters than this has a number or a mark of the scanner on it, and everything else is in its picture.
    private static let fewLetters = 16

    private static func open(_ data: Data) throws -> PDFDocument {
        guard let document = PDFDocument(data: data) else { throw FileReading.Unread.unreadable }
        guard !document.isLocked else { throw FileReading.Unread.locked }
        return document
    }

    static func text(of data: Data, pages most: Int, looked mostLooked: Int, give: (FileReading.Facts) throws -> Void) throws {
        let document = try open(data)
        try give(FileReading.Facts(pages: document.pageCount))
        var looked = 0, length = 0
        for index in 0..<min(document.pageCount, most) where length < maximumText {
            try autoreleasepool {
                guard let page = document.page(at: index) else { return }
                var text = readable(page.string ?? ""), seen = false
                if text.filter({ $0.isLetter || $0.isNumber }).count < fewLetters, looked < mostLooked, let image = picture(of: page, longest: 2400), !isBlank(image) {
                    looked += 1
                    seen = true
                    text = Pictures.words(in: image)
                }
                text = ([text] + written(on: page)).filter { !$0.isEmpty }.joined(separator: "\n")
                length += text.utf8.count
                try give(FileReading.Facts(page: index + 1, text: text, looked: seen ? true : nil))
            }
        }
    }

    static func pictures(of data: Data, _ pages: [Int], within bounds: FileReading.Bounds, give: (Data) throws -> Void) throws {
        let document = try open(data)
        for number in pages {
            try autoreleasepool {
                let image = number <= document.pageCount ? document.page(at: number - 1).flatMap { picture(of: $0, longest: bounds.longest) } : nil
                try give(image.flatMap { Pictures.jpeg($0, bytes: bounds.bytes) } ?? Data())
            }
        }
    }

    /// Some programs leave out which letter a sign is, and then the text of the page is signs without a meaning.
    static func readable(_ text: String) -> String {
        let signs = text.unicodeScalars.filter { !$0.properties.isWhitespace }
        let meaningless = signs.filter { $0 == "\u{fffd}" || $0.properties.generalCategory == .privateUse || $0.properties.generalCategory == .control || $0.properties.generalCategory == .unassigned }
        return meaningless.count * 3 > signs.count ? "" : text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// What somebody has filled in or written on it. The text of a page does not have that.
    private static func written(on page: PDFPage) -> [String] {
        page.annotations.compactMap { note in
            let said = (note.type == "Widget" ? note.widgetStringValue : note.type == "FreeText" || note.type == "Text" ? note.contents : nil)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !said.isEmpty, said != "Off" else { return nil }
            return note.type == "Widget" ? "\(note.fieldName ?? ""): \(said)" : said
        }
    }

    private static func picture(of page: PDFPage, longest: Int) -> CGImage? {
        let size = page.bounds(for: .cropBox).size, turned = page.rotation % 180 != 0
        guard size.width > 0, size.height > 0, size.width.isFinite, size.height.isFinite else { return nil }
        let scale = Double(longest) / max(size.width, size.height), width = Int((turned ? size.height : size.width) * scale), height = Int((turned ? size.width : size.height) * scale)
        guard width > 0, height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.interpolationQuality = .high
        context.scaleBy(x: scale, y: scale)
        page.draw(with: .cropBox, to: context)
        return context.makeImage()
    }

    private static func isBlank(_ image: CGImage) -> Bool {
        let side = 64
        guard let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
        context.interpolationQuality = .medium
        context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
        guard let data = context.data else { return false }
        let pixels = UnsafeBufferPointer(start: data.assumingMemoryBound(to: UInt8.self), count: side * side)
        return Int(pixels.max() ?? 0) - Int(pixels.min() ?? 0) < 4
    }
}
