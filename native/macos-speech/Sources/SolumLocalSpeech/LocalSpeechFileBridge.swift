import Foundation

/// One explicit native caller-owned file request, with no provider selection or
/// permission request. The transport does not establish ownership of the file:
/// its trusted caller must maintain the file's consent, identity and lifetime.
/// The other request names no file: which languages this Mac recognizes by itself.
@MainActor
public enum LocalSpeechFileBridge {
    public nonisolated static let maximumRequestBytes = 8 * 1024
    public nonisolated static let maximumResponseBytes = 2 * 1024 * 1024

    // Fixed-length tuple avoids unknown/duplicate object keys and keeps the
    // on-device operation explicit; never accept a request for another mode.
    private struct Request: Decodable {
        let filePath: String
        let localeIdentifier: String
        let timeoutMillis: Int
        init(from decoder: Decoder) throws {
            var fields = try decoder.unkeyedContainer()
            guard try fields.decode(Int.self) == 1,
                  try fields.decode(String.self) == "transcribeOnDevice" else { throw InvalidRequest.invalid }
            filePath = try fields.decode(String.self)
            localeIdentifier = try fields.decode(String.self)
            timeoutMillis = try fields.decode(Int.self)
            guard fields.isAtEnd, (1...120_000).contains(timeoutMillis),
                  filePath.hasPrefix("/"), !filePath.contains("\0"), !filePath.hasSuffix("/"),
                  !filePath.contains("//"),
                  !filePath.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else {
                throw InvalidRequest.invalid
            }
        }
    }
    private struct LanguagesRequest: Decodable {
        /// Those that the caller knows of. The ones that the user prefers on this Mac come after them.
        let wanted: [String]
        init(from decoder: Decoder) throws {
            var fields = try decoder.unkeyedContainer()
            guard try fields.decode(Int.self) == 1,
                  try fields.decode(String.self) == "spokenLanguages" else { throw InvalidRequest.invalid }
            wanted = try fields.decode([String].self)
            guard fields.isAtEnd, wanted.count <= 8, wanted.allSatisfy(LocalSpeechSession.validLocale) else { throw InvalidRequest.invalid }
        }
    }
    private enum InvalidRequest: Error { case invalid }

    private struct Response: Encodable {
        let version = 1
        let status: String
        let code: String?
        let text: String?
        let confidence: Double?
        let spokenMs: Int?
        let languages: [String]?
        init(_ status: String, code: String? = nil, text: String? = nil, sureness: LocalSpeechSureness? = nil, languages: [String]? = nil) {
            self.status = status
            self.code = code
            self.text = text
            confidence = sureness.map { ($0.confidence * 1000).rounded() / 1000 }
            spokenMs = sureness?.spokenMillis
            self.languages = languages
        }
    }

    /// Return exactly one UTF-8 JSON object with terminal LF. Only a successful
    /// local transcript contains text. No error includes caller paths or OS text.
    /// The optional session is the same policy-gated LocalSpeechSession (its
    /// alternative backend initializer remains internal, only for tests).
    public static func handle(_ bytes: Data, session: LocalSpeechSession? = nil,
                              preferred: [String] = Locale.preferredLanguages) async -> Data {
        guard !bytes.isEmpty, bytes.count <= maximumRequestBytes,
              !bytes.contains(0), String(data: bytes, encoding: .utf8) != nil else {
            return encoded(Response("failed", code: "invalidRequest"))
        }
        if let request = try? JSONDecoder().decode(LanguagesRequest.self, from: bytes) {
            return languages(request.wanted + preferred, session ?? LocalSpeechSession())
        }
        guard let request = try? JSONDecoder().decode(Request.self, from: bytes) else {
            return encoded(Response("failed", code: "invalidRequest"))
        }
        let url = URL(fileURLWithPath: request.filePath, isDirectory: false)
        guard url.path == request.filePath else { return encoded(Response("failed", code: "invalidRequest")) }
        let speech = session ?? LocalSpeechSession()
        let result = await speech.transcribe(fileURL: url, localeIdentifier: request.localeIdentifier,
                                              timeout: .milliseconds(request.timeoutMillis))
        switch result {
        case .transcribed(let text, let sureness): return encoded(Response("transcribed", text: text, sureness: sureness))
        case .failed(let error): return encoded(Response("failed", code: failureCode(error)))
        case .cancelled: return encoded(Response("cancelled"))
        case .timedOut: return encoded(Response("timedOut"))
        }
    }

    private static func languages(_ wanted: [String], _ speech: LocalSpeechSession) -> Data {
        let authorization = speech.authorization
        guard authorization == .authorized else { return encoded(Response("failed", code: failureCode(.authorization(authorization)))) }
        let found = speech.languages(wanted)
        return encoded(found.isEmpty ? Response("failed", code: failureCode(.onDeviceUnsupported)) : Response("languages", languages: found))
    }

    private static func encoded(_ response: Response) -> Data {
        if var bytes = try? JSONEncoder().encode(response), bytes.count < maximumResponseBytes {
            bytes.append(10)
            return bytes
        }
        // Defensive fallback: no unexpected encoding error or content escapes.
        return Data("{\"version\":1,\"status\":\"failed\",\"code\":\"responseTooLarge\"}\n".utf8)
    }

    private static func failureCode(_ error: LocalSpeechFailure) -> String {
        switch error {
        case .authorization(let state):
            switch state {
            case .authorized: return "authorizationUnknown"
            case .denied: return "authorizationDenied"
            case .restricted: return "authorizationRestricted"
            case .notDetermined: return "authorizationNotDetermined"
            case .unknown: return "authorizationUnknown"
            }
        case .invalidLocale: return "invalidLocale"
        case .invalidFile: return "invalidFile"
        case .invalidTimeout: return "invalidTimeout"
        case .unavailable: return "unavailable"
        case .onDeviceUnsupported: return "onDeviceUnsupported"
        case .busy: return "busy"
        case .recognitionFailed: return "recognitionFailed"
        case .emptyTranscript: return "emptyTranscript"
        case .transcriptTooLarge: return "transcriptTooLarge"
        }
    }
}
