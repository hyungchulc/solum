// Adapted from Reprise by the same author; covered by the Solum License in the repository root.
// Source: hyungchulc/reprise at ac7fc332b4d579930fe757f8b393285ab9345fb6.
import Foundation

/// Language hints for screen text. Recognition detects each block's language itself; the chosen
/// languages only guide it, with Chinese, Japanese and Korean first because their models also
/// read Latin letters.
public enum ScreenTextLanguages {
    static let wideScripts: Set<String> = ["ko", "ja", "zh", "yue"]
    public static func hints(_ languages: [String]) -> [String] {
        func wide(_ code: String) -> Bool { wideScripts.contains(String(code.prefix { $0 != "-" }).lowercased()) }
        return languages.filter(wide) + languages.filter { !wide($0) }
    }
}
