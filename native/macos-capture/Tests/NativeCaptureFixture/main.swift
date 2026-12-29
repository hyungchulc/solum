import Foundation
#if DEBUG
@_spi(SyntheticCaptureTests) import SolumScreenOCR
#else
import SolumScreenOCR
#endif

/// Test-only deterministic native payload. Exercises the real Swift encoder, pipe reader, grant exchange
/// and daemon persistence without exercising ScreenCaptureKit or cold Vision/ANE startup in a helper.
/// The Swift NativeOwnedCaptureTests separately exercise real Vision on generated pixels.
@MainActor final class FixtureOwner: NativeCaptureProtocolOwner {
    private let context=NativeWireContext(ScreenCaptureContext(activeApp:CaptureApp(name:"Fixture Editor",bundleID:"example.fixture"),
        windowTitle:"Synthetic native fixture",windowIdentity:"fixture:1",displayID:1,
        visibleApps:[CaptureApp(name:"Fixture Editor",bundleID:"example.fixture")],visibleNotificationApps:[],
        visibleWindowTitles:["Synthetic native fixture"],hasCompleteSourceInventory:true),secure:false)
    private var prepared=false
    func permitted()->Bool{true}
    func prepare(policy:NativeWirePolicy) async -> NativeWireContext? {
        prepared=policy.enabled
        return prepared ? context : nil
    }
    func capture(policy:NativeWirePolicy,authorize:@MainActor (NativeWireContext) async -> Bool) async -> NativeWireSample? {
        guard prepared,policy.enabled else{return nil};prepared=false
        guard await authorize(context)else{return nil}
        let time=ISO8601DateFormatter();time.formatOptions=[.withInternetDateTime,.withFractionalSeconds];time.timeZone=TimeZone(secondsFromGMT:0)
        return NativeWireSample(context:context,text:"Synthetic nightjar fixture 예산안",capturedAt:time.string(from:Date()))
    }
}
@main struct Fixture {
    @MainActor static func main() async {
        #if DEBUG
        if CommandLine.arguments.dropFirst().elementsEqual(["--synthetic-owned-capture-v2-test"]){
            await runSyntheticCaptureV2();return
        }
        if CommandLine.arguments.dropFirst().elementsEqual(["--synthetic-owned-capture-v2-changed-test"]){
            await runSyntheticCaptureV2(changedBeforeGrant:true);return
        }
        #endif
        guard CommandLine.arguments.dropFirst().elementsEqual(["--synthetic-owned-capture-test"]) else{return}
        await runOwnedCaptureProtocol(FixtureOwner())
    }
}
