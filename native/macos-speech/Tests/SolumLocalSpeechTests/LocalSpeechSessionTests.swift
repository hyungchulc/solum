import Foundation
import XCTest
@testable import SolumLocalSpeech

@MainActor
private final class FakeTask: LocalSpeechTask {
    var cancelled = 0
    var onCancel: (() -> Void)?
    func cancel() { cancelled += 1; onCancel?() }
}

@MainActor
private final class FakeBackend: LocalSpeechBackend {
    var authorization: SpeechAuthorizationState = .authorized
    var supported = LocalSpeechCapability(available: true, supportsOnDevice: true)
    var knownLanguages = ["en-GB", "en_US", "ko-KR", "ja-JP", "zh-TW", "zh-CN", "zh-HK", "de-DE"]
    /// Recognized only with the help of a server.
    var elsewhere: Set<String> = []
    var capabilityCalls = 0
    var starts = 0
    var requestedURL: URL?
    var requestedLocale: String?
    var events: [@MainActor (LocalSpeechEvent) -> Void] = []
    var tasks: [FakeTask] = []
    var synchronousEvent: LocalSpeechEvent?
    var startFailure = false
    var beforeSynchronousEvent: (() -> Void)?
    var onCapability: (() -> Void)?
    func capability(localeIdentifier: String) -> LocalSpeechCapability? {
        capabilityCalls += 1
        let result = elsewhere.contains(localeIdentifier) ? .init(available: true, supportsOnDevice: false) : supported
        onCapability?()
        return result
    }
    func startOnDevice(fileURL: URL, localeIdentifier: String,
                       onEvent: @escaping @MainActor (LocalSpeechEvent) -> Void) throws -> any LocalSpeechTask {
        starts += 1
        requestedURL = fileURL
        requestedLocale = localeIdentifier
        if startFailure { throw NSError(domain: "synthetic private path", code: 1) }
        let task = FakeTask()
        task.onCancel = { onEvent(.failed) }
        tasks.append(task)
        events.append(onEvent)
        if let synchronousEvent { beforeSynchronousEvent?(); onEvent(synchronousEvent) }
        return task
    }
}

final class LocalSpeechSessionTests: XCTestCase {
    // This is never audio or a real recording, only an owned local file to
    // exercise the path gate. Every recognition call in this suite is fake.
    private func fixture() throws -> (URL, URL) {
        let base = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
        let dir = base.appendingPathComponent("solum-speech-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        let file = dir.appendingPathComponent("fixture.wav")
        try Data([1,2,3,4]).write(to: file)
        return (dir, file)
    }

    @MainActor
    private func waitForStart(_ backend: FakeBackend, count: Int = 1) async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while backend.starts < count {
            if ContinuousClock.now >= deadline { throw NSError(domain: "fixture timeout", code: 1) }
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    @MainActor
    func testAuthorizationGateDoesNotConstructRecognizerOrStart() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        for state in [SpeechAuthorizationState.notDetermined, .denied, .restricted, .unknown] {
            backend.authorization = state
            XCTAssertEqual(session.authorization, state)
            XCTAssertNil(session.capability(localeIdentifier: "en-US"))
            let result = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
            XCTAssertEqual(result, .failed(.authorization(state)))
        }
        XCTAssertEqual(backend.capabilityCalls, 0)
        XCTAssertEqual(backend.starts, 0)
    }

    @MainActor
    func testUnsupportedAndUnavailableNeverStart() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        backend.supported = .init(available: true, supportsOnDevice: false)
        let unsupported = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(unsupported, .failed(.onDeviceUnsupported))
        backend.supported = .init(available: false, supportsOnDevice: true)
        let unavailable = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(unavailable, .failed(.unavailable))
        XCTAssertEqual(backend.starts, 0)
    }

    @MainActor
    func testLocalFileGateRejectsRemoteMissingDirectorySymlinkAndEmptyFile() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let link = dir.appendingPathComponent("alias.wav")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: file)
        let empty = dir.appendingPathComponent("empty.wav")
        try Data().write(to: empty)
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        for url in [URL(string: "https://fixture.invalid/audio.wav")!,
                    URL(string: "file://fixture.invalid/audio.wav")!,
                    dir, dir.appendingPathComponent("missing.wav"), link, empty] {
            let result = await session.transcribe(fileURL: url, localeIdentifier: "en-US")
            XCTAssertEqual(result, .failed(.invalidFile), url.absoluteString)
        }
        XCTAssertEqual(backend.starts, 0)
    }

    @MainActor
    func testInvalidLocaleAndTimeoutPreventStart() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let invalid = await session.transcribe(fileURL: file, localeIdentifier: "")
        XCTAssertEqual(invalid, .failed(.invalidLocale))
        for timeout in [Duration.zero, .seconds(-1), .seconds(121)] {
            let result = await session.transcribe(fileURL: file, localeIdentifier: "en-US", timeout: timeout)
            XCTAssertEqual(result, .failed(.invalidTimeout))
        }
        XCTAssertEqual(backend.starts, 0)
    }

    @MainActor
    func testOnlyFinalCompletesAndLateCallbacksCannotCompleteNextTask() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let first = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        try await waitForStart(backend)
        XCTAssertTrue(session.isRecognizing)
        XCTAssertEqual(backend.requestedLocale, "en-US")
        XCTAssertEqual(backend.requestedURL?.path, file.path)
        backend.events[0](.partial)
        XCTAssertTrue(session.isRecognizing)
        let busy = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(busy, .failed(.busy))
        backend.events[0](.final("Synthetic result"))
        backend.events[0](.failed)
        let firstResult = await first.value
        XCTAssertEqual(firstResult, .transcribed("Synthetic result"))
        XCTAssertFalse(session.isRecognizing)
        let second = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        try await waitForStart(backend, count: 2)
        backend.events[0](.final("Old result"))
        XCTAssertTrue(session.isRecognizing)
        backend.events[1](.final("New result"))
        let secondResult = await second.value
        XCTAssertEqual(secondResult, .transcribed("New result"))
    }

    @MainActor
    func testCancellationCancelsOnceAndLateResultIgnored() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let task = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        try await waitForStart(backend)
        task.cancel()
        let result = await task.value
        XCTAssertEqual(result, .cancelled)
        XCTAssertEqual(backend.tasks[0].cancelled, 1)
        backend.events[0](.final("Late"))
        session.cancelActive()
        XCTAssertEqual(backend.tasks[0].cancelled, 1)
        XCTAssertFalse(session.isRecognizing)
    }

    @MainActor
    func testCancellationRequestBeatsSameActorFinalBeforeCleanupYields() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let task = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        try await waitForStart(backend)
        task.cancel()
        // The cancellation handler has run but its MainActor task cannot yet
        // run. A synchronous final callback must not expose a transcript.
        backend.events[0](.final("Must not complete"))
        XCTAssertFalse(session.isRecognizing)
        let outcome = await task.value
        XCTAssertEqual(outcome, .cancelled)
        XCTAssertEqual(backend.tasks[0].cancelled, 1)
    }

    @MainActor
    func testCancellationDuringCapabilityCheckNeverStartsBackend() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        backend.onCapability = {
            withUnsafeCurrentTask { $0?.cancel() }
        }
        let task = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        let outcome = await task.value
        XCTAssertEqual(outcome, .cancelled)
        XCTAssertEqual(backend.starts, 0)
        XCTAssertFalse(session.isRecognizing)
    }

    @MainActor
    func testCancellationDuringSynchronousStartDiscardsFinalAndCleansHandle() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        backend.synchronousEvent = .final("Must not complete")
        backend.beforeSynchronousEvent = {
            withUnsafeCurrentTask { $0?.cancel() }
        }
        let task = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        let outcome = await task.value
        XCTAssertEqual(outcome, .cancelled)
        XCTAssertEqual(backend.tasks[0].cancelled, 1)
        XCTAssertFalse(session.isRecognizing)
    }

    @MainActor
    func testAcceptedFinalBeforeCancellationRemainsSuccess() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let task = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        try await waitForStart(backend)
        backend.events[0](.final("First terminal result"))
        task.cancel()
        let outcome = await task.value
        XCTAssertEqual(outcome, .transcribed("First terminal result"))
        XCTAssertEqual(backend.tasks[0].cancelled, 0)
    }

    @MainActor
    func testExplicitCancelAndDeadlineReturnDistinctTerminalOutcomes() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let request = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        try await waitForStart(backend)
        session.cancelActive()
        let result = await request.value
        XCTAssertEqual(result, .cancelled)
        let deadline = await session.transcribe(fileURL: file, localeIdentifier: "en-US", timeout: .milliseconds(20))
        XCTAssertEqual(deadline, .timedOut)
        XCTAssertEqual(backend.tasks.map(\.cancelled), [1,1])
        backend.events[1](.final("Late"))
        XCTAssertFalse(session.isRecognizing)
    }

    @MainActor
    func testSynchronousCallbackAndStartFailureAreTerminal() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        backend.synchronousEvent = .final("Immediate")
        let immediate = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(immediate, .transcribed("Immediate"))
        XCTAssertFalse(session.isRecognizing)
        // The late-returned handle is cleaned up, even if cancel emits error.
        XCTAssertEqual(backend.tasks[0].cancelled, 1)
        backend.synchronousEvent = nil
        backend.startFailure = true
        let failed = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(failed, .failed(.recognitionFailed))
        XCTAssertFalse(session.isRecognizing)
    }

    @MainActor
    func testFinalWithoutTextOversizeAndRevokedAuthorizationFailClosed() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        backend.synchronousEvent = .final(" ")
        let empty = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(empty, .failed(.emptyTranscript))
        backend.synchronousEvent = .final(String(repeating: "x", count: 262_145))
        let oversized = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(oversized, .failed(.transcriptTooLarge))
        backend.synchronousEvent = nil
        let task = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        try await waitForStart(backend, count: 3)
        backend.authorization = .denied
        backend.events[2](.final("Should not emit"))
        let revoked = await task.value
        XCTAssertEqual(revoked, .failed(.authorization(.denied)))
        XCTAssertEqual(backend.tasks[2].cancelled, 1)
    }

    @MainActor
    func testCapabilityAndPermissionRecheckedBeforeStart() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        backend.onCapability = { backend.authorization = .notDetermined }
        let result = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(result, .failed(.authorization(.notDetermined)))
        XCTAssertEqual(backend.starts, 0)
    }

    @MainActor
    func testAlreadyCancelledRequestNeverTouchesBackend() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let task = Task { await session.transcribe(fileURL: file, localeIdentifier: "en-US") }
        task.cancel()
        let outcome = await task.value
        XCTAssertEqual(outcome, .cancelled)
        XCTAssertEqual(backend.capabilityCalls, 0)
        XCTAssertEqual(backend.starts, 0)
    }

    @MainActor
    func testCapabilityRevokedBeforeStartNeverPassesFileToBackend() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        backend.onCapability = { backend.supported = .init(available: true, supportsOnDevice: false) }
        let result = await session.transcribe(fileURL: file, localeIdentifier: "en-US")
        XCTAssertEqual(result, .failed(.onDeviceUnsupported))
        XCTAssertEqual(backend.capabilityCalls, 2)
        XCTAssertEqual(backend.starts, 0)
    }

    @MainActor
    func testLateSynchronousFinalCannotWinAgainstDelayedTimer() async throws {
        let (dir,file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        backend.synchronousEvent = .final("Late result")
        backend.beforeSynchronousEvent = { Thread.sleep(forTimeInterval: 0.03) }
        let result = await session.transcribe(fileURL: file, localeIdentifier: "en-US", timeout: .milliseconds(5))
        XCTAssertEqual(result, .timedOut)
        XCTAssertEqual(backend.tasks[0].cancelled, 1)
        XCTAssertFalse(session.isRecognizing)
    }

    func testSurenessCountsEachWordByItsTime() {
        XCTAssertEqual(LocalSpeechSureness(words: [(0.75, 3), (0.25, 1)]), .init(confidence: 0.625, spokenMillis: 4000))
        XCTAssertEqual(LocalSpeechSureness(words: [(0.75, 0), (0.5, 0)]), .init(confidence: 0.625, spokenMillis: 0))
        XCTAssertEqual(LocalSpeechSureness(words: []), .init())
    }

    func testRecognizerForAPreferredLanguage() {
        let known = ["en-GB", "en-US", "fr-CA", "ja-JP", "ko-KR", "pt-PT", "zh-CN", "zh-HK", "zh-TW"]
        for (wanted, language) in [("ko-KR", "ko-KR"), ("en-KR", "en-US"), ("en", "en-US"), ("en-gb", "en-GB"), ("zh-Hant-KR", "zh-TW"),
                                   ("zh-Hant-HK", "zh-TW"), ("zh-Hans-KR", "zh-CN"), ("fr-FR", "fr-CA"), ("pt-BR", "pt-PT")] {
            XCTAssertEqual(LocalSpeechSession.recognizer(for: wanted, among: known), language, wanted)
        }
        XCTAssertNil(LocalSpeechSession.recognizer(for: "sv-SE", among: known))
    }

    @MainActor
    func testLanguagesAreThreeAtMostAndOnlyThoseThatStayOnThisMac() async throws {
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        XCTAssertEqual(session.languages(["ko-KR", "ko-KR", "en-KR", "sv-SE", "ja-JP", "de-DE"]), ["ko-KR", "en-US", "ja-JP"])
        backend.elsewhere = ["ko-KR"]
        XCTAssertEqual(session.languages(["ko-KR", "en-US"]), ["en-US"])
        backend.authorization = .notDetermined
        backend.capabilityCalls = 0
        XCTAssertEqual(session.languages(["en-US"]), [])
        XCTAssertEqual(backend.capabilityCalls, 0)
    }

    @MainActor
    func testFileBridgeNamesTheLanguagesOfThisMac() async throws {
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        func ask(_ request: String) async throws -> [String: Any] {
            try bridgeResponse(await LocalSpeechFileBridge.handle(Data(request.utf8), session: session, preferred: ["en-KR", "ja-KR", "de-KR"]))
        }
        let found = try await ask("[1,\"spokenLanguages\",[\"ko-KR\"]]")
        XCTAssertEqual(found["languages"] as? [String], ["ko-KR", "en-US", "ja-JP"])
        XCTAssertEqual(Set(found.keys), ["version", "status", "languages"])
        for request in ["[1,\"spokenLanguages\"]", "[1,\"spokenLanguages\",[1]]", "[1,\"spokenLanguages\",[\"../a\"]]", "[1,\"spokenLanguages\",[],1]"] {
            let refused = try await ask(request)
            XCTAssertEqual(refused["code"] as? String, "invalidRequest", request)
        }
        backend.supported = .init(available: true, supportsOnDevice: false)
        let none = try await ask("[1,\"spokenLanguages\",[]]")
        XCTAssertEqual(none["code"] as? String, "onDeviceUnsupported")
        backend.authorization = .denied
        let denied = try await ask("[1,\"spokenLanguages\",[]]")
        XCTAssertEqual(denied["code"] as? String, "authorizationDenied")
        XCTAssertEqual(backend.starts, 0)
    }

    private func bridgeRequest(_ path: String, locale: String = "en-US", millis: Int = 1000) throws -> Data {
        try JSONSerialization.data(withJSONObject: [1, "transcribeOnDevice", path, locale, millis])
    }

    private func bridgeResponse(_ bytes: Data) throws -> [String: Any] {
        XCTAssertEqual(bytes.last, 10)
        XCTAssertEqual(bytes.filter { $0 == 10 }.count, 1)
        XCTAssertLessThanOrEqual(bytes.count, LocalSpeechFileBridge.maximumResponseBytes)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
    }

    @MainActor
    func testFileBridgeRejectsMalformedRequestWithoutStartingBackend() async throws {
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let invalid = ["[]", "[1,\"transcribeOnDevice\",\"private.wav\",\"en-US\",1000]",
                       "[1,\"transcribeOnDevice\",\"https://fixture.invalid/audio.wav\",\"en-US\",1000]",
                       "[1,\"transcribeOnDevice\",\"/a/../b.wav\",\"en-US\",1000]",
                       "[1,\"transcribeOnDevice\",\"/a//b.wav\",\"en-US\",1000]",
                       "[1,\"transcribeOnDevice\",\"/a.wav\",\"en-US\",1000,true]",
                       "[1,\"remote\",\"/a.wav\",\"en-US\",1000]",
                       "[true,\"transcribeOnDevice\",\"/a.wav\",\"en-US\",1000]",
                       "[1,\"transcribeOnDevice\",\"/a.wav\",\"en-US\",true]",
                       "[1,\"transcribeOnDevice\",\"/a.wav\",\"en-US\",120001]",
                       "[1,\"transcribeOnDevice\",\"/a.wav\",\"en-US\",0]",
                       "[1,\"transcribeOnDevice\",\"/a.wav\",\"en-US\",1000] []"]
        for input in invalid.map({ Data($0.utf8) }) + [Data(), Data([0xff]), try XCTUnwrap("[1,\"transcribeOnDevice\",\"/a.wav\",\"en-US\",1000]".data(using: .utf16LittleEndian)), Data(repeating: 32, count: LocalSpeechFileBridge.maximumRequestBytes+1)] {
            let bytes = await LocalSpeechFileBridge.handle(input, session: session)
            let response = try bridgeResponse(bytes)
            XCTAssertEqual(response["version"] as? Int, 1)
            XCTAssertEqual(response["status"] as? String, "failed")
            XCTAssertEqual(response["code"] as? String, "invalidRequest")
            XCTAssertNil(response["text"])
            XCTAssertEqual(Set(response.keys), ["version", "status", "code"])
        }
        XCTAssertEqual(backend.starts, 0)
        XCTAssertEqual(backend.capabilityCalls, 0)
    }

    @MainActor
    func testFileBridgeSuccessAndFailureAreTerminalAndDoNotEchoPath() async throws {
        let (dir, file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let request = try bridgeRequest(file.path)
        backend.synchronousEvent = .final("Synthetic 한글\nline", .init(confidence: 0.87654, spokenMillis: 2100))
        let success = try bridgeResponse(await LocalSpeechFileBridge.handle(request, session: session))
        XCTAssertEqual(success["status"] as? String, "transcribed")
        XCTAssertEqual(success["text"] as? String, "Synthetic 한글\nline")
        XCTAssertEqual(Set(success.keys), ["version", "status", "text", "confidence", "spokenMs"])
        XCTAssertEqual(success["confidence"] as? Double, 0.877)
        XCTAssertEqual(success["spokenMs"] as? Int, 2100)
        XCTAssertEqual(backend.requestedURL?.path, file.path)
        XCTAssertEqual(backend.requestedLocale, "en-US")
        backend.startFailure = true
        let failureBytes = await LocalSpeechFileBridge.handle(request, session: session)
        let failure = try bridgeResponse(failureBytes)
        XCTAssertEqual(failure["code"] as? String, "recognitionFailed")
        XCTAssertFalse(String(decoding: failureBytes, as: UTF8.self).contains("synthetic private path"))
        XCTAssertFalse(String(decoding: failureBytes, as: UTF8.self).contains(file.path))
        XCTAssertNil(failure["text"])
    }

    @MainActor
    func testFileBridgePreservesAuthorizationCapabilityAndFileGates() async throws {
        let (dir, file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend), request = try bridgeRequest(file.path)
        for (state, code) in [(SpeechAuthorizationState.denied, "authorizationDenied"), (.notDetermined, "authorizationNotDetermined"), (.restricted, "authorizationRestricted"), (.unknown, "authorizationUnknown")] {
            backend.authorization = state
            let rejected = try bridgeResponse(await LocalSpeechFileBridge.handle(request, session: session))
            XCTAssertEqual(rejected["code"] as? String, code)
            XCTAssertNil(rejected["text"])
        }
        XCTAssertEqual(backend.capabilityCalls, 0)
        backend.authorization = .authorized
        backend.supported = .init(available: true, supportsOnDevice: false)
        let unsupported = try bridgeResponse(await LocalSpeechFileBridge.handle(request, session: session))
        XCTAssertEqual(unsupported["code"] as? String, "onDeviceUnsupported")
        backend.supported = .init(available: true, supportsOnDevice: true)
        let alias = dir.appendingPathComponent("alias.wav")
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: file)
        let invalidFile = try bridgeResponse(await LocalSpeechFileBridge.handle(try bridgeRequest(alias.path), session: session))
        XCTAssertEqual(invalidFile["code"] as? String, "invalidFile")
        XCTAssertEqual(backend.starts, 0)
    }

    @MainActor
    func testFileBridgeCancellationTimeoutAndOutputBound() async throws {
        let (dir, file) = try fixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let backend = FakeBackend(), session = LocalSpeechSession(backend: backend)
        let request = try bridgeRequest(file.path)
        let pending = Task { await LocalSpeechFileBridge.handle(request, session: session) }
        try await waitForStart(backend)
        pending.cancel()
        let cancelled = try bridgeResponse(await pending.value)
        XCTAssertEqual(cancelled["status"] as? String, "cancelled")
        XCTAssertNil(cancelled["text"])
        let timeout = try bridgeResponse(await LocalSpeechFileBridge.handle(try bridgeRequest(file.path, millis: 10), session: session))
        XCTAssertEqual(timeout["status"] as? String, "timedOut")
        XCTAssertNil(timeout["text"])
        backend.synchronousEvent = .final(String(repeating: "\0", count: 256*1024-1) + "x")
        let escaped = try bridgeResponse(await LocalSpeechFileBridge.handle(request, session: session))
        XCTAssertEqual(escaped["status"] as? String, "transcribed")
        XCTAssertEqual((escaped["text"] as? String)?.utf8.count, 256*1024)
        backend.synchronousEvent = .final(String(repeating: "x", count: 256*1024+1))
        let tooLarge = try bridgeResponse(await LocalSpeechFileBridge.handle(request, session: session))
        XCTAssertEqual(tooLarge["code"] as? String, "transcriptTooLarge")
        XCTAssertNil(tooLarge["text"])
    }

}
