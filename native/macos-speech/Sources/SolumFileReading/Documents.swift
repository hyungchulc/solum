import AppKit
import Foundation

enum Documents {
    private static let kinds: [(start: [UInt8], type: NSAttributedString.DocumentType)] = [(Array("{\\rtf".utf8), .rtf), ([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], .docFormat)]

    /// Only these two. For a page of the web the system would fetch what the page names.
    static func text(of data: Data) throws -> String {
        guard let kind = kinds.first(where: { data.starts(with: $0.start) }),
              let document = try? NSAttributedString(data: data, options: [.documentType: kind.type], documentAttributes: nil) else { throw FileReading.Unread.unreadable }
        return lines(of: document)
    }

    /// A row of a table is a line with tabs. The system gives every cell as a paragraph of its own.
    static func lines(of document: NSAttributedString) -> String {
        struct Cell { let table: NSTextTable, row: Int, column: Int }
        var lines: [String] = [], last: Cell?
        let all = document.string as NSString
        all.enumerateSubstrings(in: NSRange(location: 0, length: all.length), options: .byParagraphs) { said, range, whole, _ in
            // Without the signs for a picture in the text, and with the mark of a list as somebody would type it.
            let text = (said ?? "").replacingOccurrences(of: "\u{fffc}", with: "").replacingOccurrences(of: "^\t([^\t]{1,8})\t *", with: "$1 ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            let style = document.attribute(.paragraphStyle, at: min(whole.location, all.length - 1), effectiveRange: nil) as? NSParagraphStyle
            let cell = style?.textBlocks.compactMap { $0 as? NSTextTableBlock }.last.map { Cell(table: $0.table, row: $0.startingRow, column: $0.startingColumn) }
            if let cell, let before = last, before.table === cell.table, before.row == cell.row, !lines.isEmpty { lines[lines.count - 1] += (before.column == cell.column ? " " : "\t") + text }
            else { lines.append(text) }
            last = cell
        }
        return lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
