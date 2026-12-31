import Foundation

/// Why Apple's model on this Mac can answer now, or why it cannot. The raw values are part of the protocol.
enum ModelState: String {
    case ready, notBuilt, oldSystem, notEligible, switchedOff, notReady, language, unknown
}

/// What of the system the protocol needs, so that a test can stand in for it.
protocol OnDeviceModel {
    func state() -> ModelState
    /// How many tokens a request and its answer may take together. Nil where the system does not say.
    func window() async -> Int?
    /// How many tokens these texts take. Nil where the system cannot count.
    func count(instructions: String, prompt: String) async throws -> Int?
    /// Gives the whole text up to now, each time that there is more of it.
    func answer(instructions: String, prompt: String, each: (String) throws -> Void) async throws
}

/// One question to Apple's model on this Mac, over the pipes of whoever has started the program. It keeps nothing: each question
/// gets a session of its own, and the conversation is in Solum.
public enum AppleModel {
    public static let maximumRequestBytes = 1024 * 1024

    /// `[1,"state"]` or `[1,"answer","instructions","prompt"]`.
    enum Request: Decodable {
        case state
        case answer(instructions: String, prompt: String)
        init(from decoder: Decoder) throws {
            var fields = try decoder.unkeyedContainer()
            guard try fields.decode(Int.self) == 1 else { throw Invalid.request }
            switch try fields.decode(String.self) {
            case "state": self = .state
            case "answer": self = .answer(instructions: try fields.decode(String.self), prompt: try fields.decode(String.self))
            default: throw Invalid.request
            }
            guard fields.isAtEnd else { throw Invalid.request }
        }
    }
    enum Invalid: Error { case request }

    /// One line of the answer. What is nil is left out.
    struct Line: Encodable {
        var state: String?
        var window: Int?
        var input: Int?
        /// What comes after the text up to now.
        var more: String?
        /// The text from its start, for the case that the model has changed what was there.
        var text: String?
        var failed: String?
        var done: Bool?
        var output: Int?
    }

    /// Gives JSON, a line at a time. False when the request is not one, and then nothing is given.
    public static func answer(_ request: Data, give: (Data) throws -> Void) async throws -> Bool {
        try await answer(request, from: systemModel(), give: give)
    }

    static func answer(_ request: Data, from model: any OnDeviceModel, give: (Data) throws -> Void) async throws -> Bool {
        guard request.count <= maximumRequestBytes, let asked = try? JSONDecoder().decode(Request.self, from: request) else { return false }
        func say(_ line: Line) throws {
            var data = try JSONEncoder().encode(line)
            data.append(10)
            try give(data)
        }
        let state = model.state()
        guard case let .answer(instructions, prompt) = asked else {
            var line = Line(state: state.rawValue)
            if state == .ready { line.window = await model.window() }
            try say(line)
            return true
        }
        guard state == .ready else {
            try say(Line(failed: state.rawValue))
            return true
        }
        // Counting is only a help. Where it fails, the model itself says whether the text is too long.
        let window = await model.window()
        let input = try? await model.count(instructions: instructions, prompt: prompt)
        if let window, let input, input > window - window / 8 {
            try say(Line(window: window, input: input, failed: "tooLong"))
            return true
        }
        if window != nil || input != nil { try say(Line(window: window, input: input)) }
        var text = "", broken: Error?
        do {
            try await model.answer(instructions: instructions, prompt: prompt) { whole in
                let line = added(to: text, whole)
                text = whole
                guard let line else { return }
                // Nobody listens any more, which is no failure of the model.
                do { try say(line) } catch { broken = error; throw error }
            }
        } catch {
            if let broken { throw broken }
            try say(Line(failed: reason(of: error)))
            return true
        }
        var end = Line(done: true)
        if input != nil { end.output = try? await model.count(instructions: "", prompt: text) }
        try say(end)
        return true
    }

    /// Compares bytes and not characters, because a new letter can join the last one that was there.
    static func added(to before: String, _ whole: String) -> Line? {
        if before == whole && before.utf8.count == whole.utf8.count { return nil }
        guard whole.utf8.starts(with: before.utf8) else { return Line(text: whole) }
        return Line(more: String(decoding: whole.utf8.dropFirst(before.utf8.count), as: UTF8.self))
    }

    /// By the name of the case. macOS 27 has other types of errors than macOS 26, and a program that is built with an older SDK gets them too.
    static func reason(of error: Error) -> String {
        let name = Mirror(reflecting: error).children.first?.label ?? String(describing: error)
        switch name {
        case "exceededContextWindowSize", "contextSizeExceeded": return "tooLong"
        case "guardrailViolation", "refusal": return "declined"
        case "rateLimited", "concurrentRequests": return "busy"
        case "unsupportedLanguageOrLocale": return "languageOfText"
        case "assetsUnavailable": return ModelState.notReady.rawValue
        default: return "failed"
        }
    }

    private static func systemModel() -> any OnDeviceModel {
        #if canImport(FoundationModels)
        if #available(macOS 26.0, *) { return SystemModel() }
        return NoModel(why: .oldSystem)
        #else
        return NoModel(why: .notBuilt)
        #endif
    }
}

struct NoModel: OnDeviceModel {
    let why: ModelState
    func state() -> ModelState { why }
    func window() async -> Int? { nil }
    func count(instructions: String, prompt: String) async throws -> Int? { nil }
    func answer(instructions: String, prompt: String, each: (String) throws -> Void) async throws { throw AppleModel.Invalid.request }
}
