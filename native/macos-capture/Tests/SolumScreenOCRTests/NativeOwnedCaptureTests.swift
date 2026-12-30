import AppKit
import CoreText
import XCTest
@testable import SolumScreenOCR

@MainActor private final class Source: OwnedWindowCaptureSource {
    let context=ScreenCaptureContext(activeApp:CaptureApp(name:"Editor",bundleID:"example.editor"),windowTitle:"Fixture",
        windowIdentity:"fixture:1",displayID:1,visibleApps:[],visibleNotificationApps:[],visibleWindowTitles:["Fixture"],hasCompleteSourceInventory:true)
    var permitted=true
    var image:CGImage
    var calls=0
    var contextReads=0
    var nilContexts=0
    var afterGrant:(()->Void)?
    var afterPixels:(()->Void)?
    init(image:CGImage){self.image=image}
    func hasPermission()->Bool{permitted}
    func currentContext() async throws -> ScreenCaptureContext?{contextReads+=1;if nilContexts>0{nilContexts-=1;return nil};return context}
    func acquire(expected:ScreenCaptureContext,privacy:ScreenCapturePrivacy) async throws->CGImage?{nil}
    func acquireOwned(expected:ScreenCaptureContext,privacy:ScreenCapturePrivacy,
                      authorize:@MainActor () async -> Bool,secureAllowed:@MainActor () -> Bool) async throws->CGImage?{
        guard secureAllowed(),await authorize()else{return nil}
        afterGrant?()
        guard permitted,secureAllowed()else{return nil}
        calls+=1;afterPixels?();return image
    }
}
@MainActor final class NativeOwnedCaptureTests:XCTestCase{
    private func image() throws -> CGImage {
        let canvas=try XCTUnwrap(CGContext(data:nil,width:900,height:180,bitsPerComponent:8,bytesPerRow:0,
            space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue))
        canvas.setFillColor(CGColor(gray:1,alpha:1));canvas.fill(CGRect(x:0,y:0,width:900,height:180))
        canvas.textPosition=CGPoint(x:35,y:70)
        CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string:"Synthetic nightjar fixture",
            attributes:[.font:NSFont.systemFont(ofSize:38),.foregroundColor:NSColor.black])),canvas)
        return try XCTUnwrap(canvas.makeImage())
    }
    private func policy(skip:Bool=true)->NativeWirePolicy {
        NativeWirePolicy(enabled:true,excludedApps:[],excludedTitles:[],excludedNotificationApps:[],excludedNotificationKeywords:[],skipSecureFields:skip)
    }
    func testMissingSecurePermissionStopsBeforeAnyMetadataAndPixels() async throws {
        let source=Source(image:try image())
        let owner=NativeOwnedCapture(source:source,secureState:{XCTFail("No secure probe before permission");return .clear},securePermission:{false},switchWait:.seconds(1))
        XCTAssertFalse(owner.permitted())
        let prepared=await owner.prepare(policy:policy())
        XCTAssertNil(prepared);XCTAssertEqual(source.contextReads,0);XCTAssertEqual(source.calls,0)
    }
    func testExplicitBoundedSwitchWaitAndRevocationBeforeSource() async throws {
        let source=Source(image:try image())
        source.nilContexts=1
        var current=true
        let owner=NativeOwnedCapture(source:source,secureState:{.clear},currentAuthority:{current},switchWait:.seconds(1))
        let prepared=await owner.prepare(policy:policy())
        XCTAssertNotNil(prepared);XCTAssertEqual(source.contextReads,2);XCTAssertEqual(source.calls,0)
        current=false
        let sample=await owner.capture(policy:policy(),authorize:{_ in XCTFail("Revoked must not request pixels");return true})
        XCTAssertNil(sample);XCTAssertEqual(source.calls,0)
    }
    func testSecureProbeDoesNotTreatUnexpectedAXStringsAsClear(){
        XCTAssertEqual(NativeSecureFieldProbe.classify(role:"AXUnknown",subrole:"AXSearchField",secureInput:false,sameApp:true),.unknown)
        XCTAssertEqual(NativeSecureFieldProbe.classify(role:"AXTextField",subrole:"InventedRole",secureInput:false,sameApp:true),.unknown)
        XCTAssertEqual(NativeSecureFieldProbe.classify(role:"AXTextField",subrole:"AXSecureTextField",secureInput:false,sameApp:true),.secure)
        XCTAssertEqual(NativeSecureFieldProbe.classify(role:"AXTextField",subrole:"AXSearchField",secureInput:false,sameApp:true),.clear)
        XCTAssertEqual(NativeSecureFieldProbe.classify(role:"AXTextField",subrole:"AXSearchField",secureInput:false,sameApp:false),.unknown)
    }
    func testUnknownSecureStateNeverAcquiresEvenWhenLegacySwitchOff() async throws {
        let source=Source(image:try image())
        let owner=NativeOwnedCapture(source:source,secureState:{.unknown})
        let prepared=await owner.prepare(policy:policy(skip:false))
        XCTAssertEqual(prepared?.secureFieldActive,true)
        let sample=await owner.capture(policy:policy(skip:false),authorize:{_ in XCTFail("Unknown field cannot receive a pixel grant");return true})
        XCTAssertNil(sample);XCTAssertEqual(source.calls,0)
    }
    func testNoPixelsWithoutClearSecureFieldAndDaemonGrant()async throws{
        var state=NativeSecureFieldState.unknown
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{state})
        let unknown=await owner.prepare(policy:policy())
        XCTAssertEqual(unknown?.secureFieldActive,true)
        let blocked=await owner.capture(policy:policy(),authorize:{_ in XCTFail("No grant from unknown");return true})
        XCTAssertNil(blocked);XCTAssertEqual(source.calls,0)
        state = .clear; _=await owner.prepare(policy:policy())
        let denied=await owner.capture(policy:policy(),authorize:{_ in false})
        XCTAssertNil(denied);XCTAssertEqual(source.calls,0)
        _=await owner.prepare(policy:policy())
        source.afterGrant={state = .secure}
        let changed=await owner.capture(policy:policy(),authorize:{_ in true})
        XCTAssertNil(changed);XCTAssertEqual(source.calls,0)
    }
    func testSecureChangeImmediatelyAfterPixelsDropsWholeFrameAndReset()async throws{
        var state=NativeSecureFieldState.clear
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{state})
        source.afterPixels={state = .unknown}
        _=await owner.prepare(policy:policy())
        let dropped=await owner.capture(policy:policy(),authorize:{_ in true})
        XCTAssertNil(dropped);XCTAssertEqual(source.calls,1)
        state = .clear;source.afterPixels=nil
        _=await owner.prepare(policy:policy())
        let result=await owner.capture(policy:policy(),authorize:{_ in true})
        XCTAssertTrue(result?.text.contains("Synthetic nightjar fixture")==true)
        XCTAssertEqual(result?.context.secureFieldActive,false)
        XCTAssertNotNil(ISO8601DateFormatter().date(from:result!.capturedAt.replacingOccurrences(of:"\\.\\d{3}Z$",with:"Z",options:.regularExpression)))
        let second=await owner.capture(policy:policy(),authorize:{_ in true})
        XCTAssertNil(second)
    }
}
