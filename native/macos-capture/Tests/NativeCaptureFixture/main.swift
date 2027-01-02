import Foundation
import SolumScreenOCR

/// Test-only deterministic native payload. Exercises the real Swift encoder, pipe reader, grant exchange
/// and daemon persistence without exercising ScreenCaptureKit or cold Vision/ANE startup in a helper.
/// The Swift NativeOwnedCaptureTests separately exercise real Vision on generated pixels.
@MainActor final class FixtureOwner: NativeCaptureProtocolOwner {
    private let context=NativeWireContext(ScreenCaptureContext(activeApp:CaptureApp(name:"Fixture Editor",bundleID:"example.fixture"),
        windowTitle:"Synthetic native fixture",windowIdentity:"fixture:1",displayID:1,
        visibleApps:[CaptureApp(name:"Fixture Editor",bundleID:"example.fixture")],visibleNotificationApps:[],
        visibleWindowTitles:["Synthetic native fixture"],hasCompleteSourceInventory:true),secure:false)
    private var prepared=false, question=false
    func permitted()->Bool{true}
    func ask(){}
    func warm() async throws {}
    func prepare(policy:NativeWirePolicy,for purpose:CapturePurpose) async -> NativeWireContext? {
        prepared=policy.enabled;question=purpose != .timeline
        return prepared ? context : nil
    }
    /// A HEIC header for a stored capture and a JPEG one for a question, and nothing more: the daemon reads the
    /// format by its first bytes, not the picture.
    private static let heic=Data(base64Encoded:"AAAAGGZ0eXBoZWlj")!, jpeg=Data(base64Encoded:"/9j/4AAAAAAAAAAA")!
    func capture(policy:NativeWirePolicy,fresh:Bool,authorize:@MainActor (NativeWireContext) async -> Bool,frame:@MainActor (NativeWireFrame) -> Bool) async -> NativeCaptureOutcome {
        guard prepared,policy.enabled else{return .skipped};prepared=false
        let question=self.question
        guard await authorize(context)else{return .skipped}
        let time=ISO8601DateFormatter();time.formatOptions=[.withInternetDateTime,.withFractionalSeconds];time.timeZone=TimeZone(secondsFromGMT:0)
        let at=time.string(from:Date())
        let bytes=question ? Self.jpeg : Self.heic
        guard frame(NativeWireFrame(context:context,capturedAt:at,picture:bytes.base64EncodedString())) else{return .skipped}
        // Reading the text takes longer than the picture, and the next request comes meanwhile.
        if !question {try? await Task.sleep(for:.seconds(1))}
        return .taken(NativeWireSample(context:context,text:"Synthetic nightjar fixture 예산안",capturedAt:at))
    }
}
@main struct Fixture {
    @MainActor static func main() async {
        guard CommandLine.arguments.dropFirst().elementsEqual(["--synthetic-owned-capture-test"]) else{return}
        await runOwnedCaptureProtocol(FixtureOwner())
    }
}
