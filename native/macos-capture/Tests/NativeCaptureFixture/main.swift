import AppKit
import CoreText
import SolumScreenOCR

/// Test-only source: makes a bitmap with CoreGraphics, never invokes an OS capture API.
@MainActor final class FixtureSource: OwnedWindowCaptureSource {
    let context=ScreenCaptureContext(activeApp:CaptureApp(name:"Fixture Editor",bundleID:"example.fixture"),
        windowTitle:"Synthetic native fixture",windowIdentity:"fixture:1",displayID:1,
        visibleApps:[CaptureApp(name:"Fixture Editor",bundleID:"example.fixture")],visibleNotificationApps:[],
        visibleWindowTitles:["Synthetic native fixture"],hasCompleteSourceInventory:true)
    func hasPermission()->Bool{true}
    func currentContext() async throws -> ScreenCaptureContext? {context}
    func acquire(expected:ScreenCaptureContext,privacy:ScreenCapturePrivacy) async throws -> CGImage? {nil}
    func acquireOwned(expected:ScreenCaptureContext,privacy:ScreenCapturePrivacy,
                      authorize:@MainActor () async -> Bool,secureAllowed:@MainActor () -> Bool) async throws -> CGImage? {
        guard expected==context,privacy.preflight(context),secureAllowed(),await authorize(),secureAllowed(),
              let canvas=CGContext(data:nil,width:900,height:220,bitsPerComponent:8,bytesPerRow:0,
                                   space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else{return nil}
        canvas.setFillColor(CGColor(gray:1,alpha:1));canvas.fill(CGRect(x:0,y:0,width:900,height:220))
        canvas.textPosition=CGPoint(x:30,y:100)
        CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string:"Synthetic nightjar fixture 예산안",
          attributes:[.font:NSFont.systemFont(ofSize:38),.foregroundColor:NSColor.black])),canvas)
        return canvas.makeImage()
    }
}
@main struct Fixture {
    @MainActor static func main() async {
        guard CommandLine.arguments.dropFirst().elementsEqual(["--synthetic-owned-capture-test"]) else{return}
        await runOwnedCaptureProtocol(NativeOwnedCapture(source:FixtureSource(),secureState:{.clear}))
    }
}
