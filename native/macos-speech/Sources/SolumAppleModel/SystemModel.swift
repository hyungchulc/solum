#if canImport(FoundationModels)
import Foundation
import FoundationModels

/// Apple's own model. There is no other one behind it: nothing here can reach Private Cloud Compute or a service.
@available(macOS 26.0, *)
struct SystemModel: OnDeviceModel {
    private let model = SystemLanguageModel.default

    func state() -> ModelState {
        switch model.availability {
        case .available:
            // This program has no languages of its own, so the current locale could be an English one whatever the user has chosen.
            let language = Locale.preferredLanguages.first ?? Locale.current.identifier
            return model.supportsLocale(Locale(identifier: language)) ? .ready : .language
        case .unavailable(.deviceNotEligible): return .notEligible
        case .unavailable(.appleIntelligenceNotEnabled): return .switchedOff
        case .unavailable(.modelNotReady): return .notReady
        case .unavailable(_): return .unknown
        }
    }

    // Both numbers came with the SDK of macOS 26.4, which is the one of Swift 6.3.
    func window() async -> Int? {
        #if compiler(>=6.3)
        return model.contextSize
        #else
        return nil
        #endif
    }

    func count(instructions: String, prompt: String) async throws -> Int? {
        #if compiler(>=6.3)
        if #available(macOS 26.4, *) {
            let question = try await model.tokenCount(for: Prompt(prompt))
            if instructions.isEmpty { return question }
            let rules = try await model.tokenCount(for: Instructions(instructions))
            return rules + question
        }
        #endif
        return nil
    }

    func answer(instructions: String, prompt: String, each: (String) throws -> Void) async throws {
        let session = LanguageModelSession(model: model, instructions: instructions)
        for try await part in session.streamResponse(to: prompt) { try each(part.content) }
    }
}
#endif
