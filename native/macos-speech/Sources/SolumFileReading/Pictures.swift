import CoreGraphics
import Foundation
import ImageIO
import Vision

enum Pictures {
    /// A small file can unpack to more than a computer has room for. The largest photo of a phone has a sixth of this.
    private static let maximumPixels = 300_000_000

    /// The right way up and with nothing but the picture in it: not where it was taken, not when, and not with what.
    static func jpeg(of data: Data, within bounds: FileReading.Bounds) throws -> Data {
        guard let picture = jpeg(try upright(data, longest: bounds.longest), bytes: bounds.bytes) else { throw FileReading.Unread.unreadable }
        return picture
    }

    static func words(in data: Data) throws -> String { words(in: try upright(data, longest: 4000)) }

    private static func upright(_ data: Data, longest: Int) throws -> CGImage {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary), CGImageSourceGetCount(source) > 0 else { throw FileReading.Unread.unreadable }
        let index = CGImageSourceGetPrimaryImageIndex(source)
        guard let size = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any],
              let width = size[kCGImagePropertyPixelWidth] as? Int, let height = size[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0 else { throw FileReading.Unread.unreadable }
        guard width <= maximumPixels / height else { throw FileReading.Unread.tooLarge }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: longest]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary), let flat = onWhite(image, scale: 1) else { throw FileReading.Unread.unreadable }
        return flat
    }

    /// A JPEG has nothing that is clear, and without this it becomes black.
    private static func onWhite(_ image: CGImage, scale: Double) -> CGImage? {
        let width = max(1, Int(Double(image.width) * scale)), height = max(1, Int(Double(image.height) * scale)), all = CGRect(x: 0, y: 0, width: width, height: height)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(all)
        context.interpolationQuality = .high
        context.draw(image, in: all)
        return context.makeImage()
    }

    static func jpeg(_ image: CGImage, bytes most: Int) -> Data? {
        var image = image
        while true {
            for quality in [0.85, 0.7, 0.5] {
                let output = NSMutableData()
                guard let destination = CGImageDestinationCreateWithData(output as CFMutableData, "public.jpeg" as CFString, 1, nil) else { return nil }
                CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
                guard CGImageDestinationFinalize(destination) else { return nil }
                if output.length <= most { return output as Data }
            }
            guard min(image.width, image.height) > 32, let smaller = onWhite(image, scale: 0.7) else { return nil }
            image = smaller
        }
    }

    /// What somebody would read in it, a line for each line. Only this Mac looks at it.
    static func words(in image: CGImage) -> String {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.automaticallyDetectsLanguage = true
        if let supported = try? request.supportedRecognitionLanguages() { request.recognitionLanguages = languages(supported: supported, preferred: Locale.preferredLanguages) }
        guard (try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])) != nil else { return "" }
        return lines((request.results ?? []).compactMap { found in found.topCandidates(1).first.map { ($0.string, found.boundingBox) } })
    }

    /// The ones of this Mac first, because Vision asks for the likeliest in front, and then the others that Solum speaks. One with letters of
    /// its own goes before one that is written in Latin letters: with Korean in front Vision reads "토요 시장 · Saturday market", and with
    /// English in front "E91 Saturday market".
    static func languages(supported: [String], preferred: [String]) -> [String] {
        func script(_ language: String) -> Locale.Script? { Locale.Language(identifier: Locale.Language(identifier: language).maximalIdentifier).script }
        let others = ["ko", "en", "ja", "zh-Hans", "zh-Hant", "es", "fr", "de", "pt", "it", "ru"]
        var chosen: [String] = []
        for wanted in preferred.filter({ script($0) != .latin }) + preferred + others {
            let same = supported.filter { Locale.Language(identifier: $0).languageCode == Locale.Language(identifier: wanted).languageCode }
            // Chinese is written in two ways. All others have only one here, whatever the country is.
            guard let found = same.first(where: { script($0) == script(wanted) }) ?? same.first, !chosen.contains(found) else { continue }
            chosen.append(found)
        }
        return chosen
    }

    /// Words that stand beside each other, as in a table, are one line with tabs in it.
    static func lines(_ found: [(text: String, box: CGRect)]) -> String {
        var lines: [[(text: String, box: CGRect)]] = []
        for word in found {
            if let last = lines.last?.last, abs(last.box.midY - word.box.midY) < min(last.box.height, word.box.height) / 2, word.box.minX >= last.box.maxX { lines[lines.count - 1].append(word) }
            else { lines.append([word]) }
        }
        return lines.map { $0.map(\.text).joined(separator: "\t") }.joined(separator: "\n")
    }
}
