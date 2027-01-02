import AppKit
import CoreText
import ImageIO
import XCTest
@testable import SolumScreenOCR

@MainActor private final class Source: OwnedDisplayCaptureSource {
    var context=ScreenCaptureContext(activeApp:CaptureApp(name:"Editor",bundleID:"example.editor"),windowTitle:"Fixture",
        windowIdentity:"fixture:1",displayID:1,visibleApps:[],visibleNotificationApps:[],visibleWindowTitles:["Fixture"],hasCompleteSourceInventory:true)
    var permitted=true
    var image:CGImage
    var menuBarRows=0
    var calls=0
    var contextReads=0
    var afterGrant:(()->Void)?
    var afterPixels:(()->Void)?
    /// What macOS answers in place of a picture.
    var refusal:Error?
    var afterRefusal:(()->Void)?
    init(image:CGImage){self.image=image}
    func hasPermission()->Bool{permitted&&awake}
    /// Nil as soon as the overlay has the focus, as for a picture of the Timeline with Solum in front.
    var inFront=true
    var purposes:[CapturePurpose]=[]
    func currentContext(privacy:ScreenCapturePrivacy,for purpose:CapturePurpose) async throws -> ScreenCaptureContext?{
        contextReads+=1;purposes.append(purpose);return inFront ? context : nil
    }
    var awake=true
    func screenAllowed()->Bool{permitted}
    func acquireOwned(expected:ScreenCaptureContext,privacy:ScreenCapturePrivacy,for purpose:CapturePurpose,
                      authorize:@MainActor () async -> Bool,secureAllowed:@MainActor () -> Bool) async throws->CapturedScreen?{
        if let refusal {afterRefusal?();throw refusal}
        guard secureAllowed(),await authorize()else{return nil}
        afterGrant?()
        guard hasPermission(),secureAllowed()else{return nil}
        calls+=1;afterPixels?();return CapturedScreen(image:image,menuBarRows:menuBarRows)
    }
}
/// The format and pixel size of an encoded picture, read with ImageIO as the Timeline's web view reads it.
private enum ImageType {
    static func of(_ data:Data)->String? {
        guard let source=CGImageSourceCreateWithData(data as CFData,nil),let type=CGImageSourceGetType(source) else{return nil}
        return type as String
    }
    static func size(_ data:Data)->(width:Int,height:Int)? {
        guard let source=CGImageSourceCreateWithData(data as CFData,nil),let still=CGImageSourceCreateImageAtIndex(source,0,nil) else{return nil}
        return (still.width,still.height)
    }
}
/// The tests that do not look at the picture's own message call capture without a frame handler.
private extension NativeOwnedCapture {
    func capture(policy: NativeWirePolicy, fresh: Bool, authorize: @MainActor (NativeWireContext) async -> Bool) async -> NativeCaptureOutcome {
        await capture(policy: policy, fresh: fresh, authorize: authorize, frame: { _ in true })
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
    private func titled(_ title:String,window:String="fixture:1")->ScreenCaptureContext {
        ScreenCaptureContext(activeApp:CaptureApp(name:"Editor",bundleID:"example.editor"),windowTitle:title,windowIdentity:window,displayID:1,
            visibleApps:[],visibleNotificationApps:[],visibleWindowTitles:[title],hasCompleteSourceInventory:true)
    }
    private func taken(_ outcome:NativeCaptureOutcome)->NativeWireSample? { if case .taken(let sample)=outcome {return sample};return nil }
    private func isUnchanged(_ outcome:NativeCaptureOutcome)->Bool { if case .unchanged=outcome {return true};return false }

    func testWarmupUsesNoScreenOrGrant() async throws {
        let source = Source(image: try image())
        let owner = NativeOwnedCapture(source: source, secureState: { XCTFail("no real screen"); return .clear })
        try await owner.warm()
        XCTAssertEqual(source.contextReads, 0)
        XCTAssertEqual(source.calls, 0)
    }
    func testWithoutPermissionNothingAboutTheScreenIsRead() async throws {
        let source=Source(image:try image());source.permitted=false
        var asked=0
        let owner=NativeOwnedCapture(source:source,secureState:{XCTFail("No secure probe before permission");return .clear},request:{asked+=1})
        XCTAssertFalse(owner.permitted())
        let prepared=await owner.prepare(policy:policy())
        XCTAssertNil(prepared);XCTAssertEqual(source.contextReads,0);XCTAssertEqual(source.calls,0);XCTAssertEqual(asked,0)
        owner.ask();XCTAssertEqual(asked,1)
        source.permitted=true;owner.ask();XCTAssertEqual(asked,1,"nothing to ask for any more")
    }
    func testALockedScreenIsNoMissingPermission() async throws {
        let source=Source(image:try image());source.awake=false
        let owner=NativeOwnedCapture(source:source,secureState:{.clear})
        XCTAssertTrue(owner.permitted())
        let prepared=await owner.prepare(policy:policy())
        XCTAssertNil(prepared);XCTAssertEqual(source.contextReads,0)
    }
    func testNothingGoesOnWithoutTheParent() async throws {
        let source=Source(image:try image())
        var current=true
        let owner=NativeOwnedCapture(source:source,secureState:{.clear},currentAuthority:{current})
        let prepared=await owner.prepare(policy:policy())
        XCTAssertNotNil(prepared)
        current=false
        XCTAssertFalse(owner.permitted())
        let sample=await owner.capture(policy:policy(),fresh:false,authorize:{_ in XCTFail("Must not request pixels");return true})
        XCTAssertNil(taken(sample));XCTAssertEqual(source.calls,0)
    }
    func testWhatCountsAsAPasswordField(){
        let secure="AXSecureTextField"
        for (input,focus,state) in [
            (true,nil,.secure),(false,nil,.clear),(true,.nothing,.secure),(false,.nothing,.clear),(false,.noAnswer,.unknown),
            (false,.control(role:"AXTextField",subrole:secure),.secure),(false,.control(role:secure,subrole:nil),.secure),
            (false,.control(role:"AXTextArea",subrole:nil),.clear),(false,.control(role:nil,subrole:nil),.unknown),
        ] as [(Bool,NativeSecureFieldProbe.Focus?,NativeSecureFieldState)] {
            XCTAssertEqual(NativeSecureFieldProbe.classify(secureInput:input,focus:focus),state)
        }
    }
    func testNoPixelsWithoutClearSecureFieldAndDaemonGrant()async throws{
        var state=NativeSecureFieldState.unknown
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{state})
        let unknown=await owner.prepare(policy:policy())
        XCTAssertEqual(unknown?.secureFieldActive,true)
        let blocked=await owner.capture(policy:policy(),fresh:false,authorize:{_ in XCTFail("No grant from unknown");return true})
        XCTAssertNil(taken(blocked));XCTAssertEqual(source.calls,0)
        state = .clear; _=await owner.prepare(policy:policy())
        let denied=await owner.capture(policy:policy(),fresh:false,authorize:{_ in false})
        XCTAssertNil(taken(denied));XCTAssertEqual(source.calls,0)
        _=await owner.prepare(policy:policy())
        source.afterGrant={state = .secure}
        let changed=await owner.capture(policy:policy(),fresh:false,authorize:{_ in true})
        XCTAssertNil(taken(changed));XCTAssertEqual(source.calls,0)
    }
    func testAPasswordFieldCountsOnlyWhileTheUserLeavesTheRuleOn()async throws{
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.secure})
        let prepared=await owner.prepare(policy:policy(skip:false))
        XCTAssertEqual(prepared?.secureFieldActive,true)
        let sample=taken(await owner.capture(policy:policy(skip:false),fresh:false,authorize:{_ in true}))
        XCTAssertEqual(sample?.context.secureFieldActive,true,"solumd is still told, and decides by the same rule")
        _=await owner.prepare(policy:policy(skip:false))
        let changed=await owner.capture(policy:policy(),fresh:false,authorize:{_ in XCTFail("The rule of now counts");return true})
        XCTAssertNil(taken(changed));XCTAssertEqual(source.calls,1)
    }
    func testSecureChangeImmediatelyAfterPixelsDropsWholeFrameAndReset()async throws{
        var state=NativeSecureFieldState.clear
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{state})
        var frames:[NativeWireFrame]=[]
        source.afterPixels={state = .unknown}
        _=await owner.prepare(policy:policy())
        let dropped=await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{ frames.append($0);return true })
        XCTAssertNil(taken(dropped));XCTAssertEqual(source.calls,1);XCTAssertEqual(frames.count,0,"no picture after a password field")
        state = .clear;source.afterPixels=nil
        _=await owner.prepare(policy:policy())
        let result=taken(await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{ frames.append($0);return true }))
        XCTAssertTrue(result?.text.contains("Synthetic nightjar fixture")==true)
        XCTAssertEqual(result?.context.secureFieldActive,false)
        XCTAssertNotNil(ISO8601DateFormatter().date(from:result!.capturedAt.replacingOccurrences(of:"\\.\\d{3}Z$",with:"Z",options:.regularExpression)))
        XCTAssertEqual(frames.count,1)
        let picture=try XCTUnwrap(frames.first.flatMap{Data(base64Encoded:$0.picture)})
        XCTAssertEqual(Array(picture.prefix(8).dropFirst(4)),Array("ftyp".utf8),"a stored capture is HEIC")
        XCTAssertEqual(ImageType.of(picture),"public.heic")
        let second=await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{ frames.append($0);return true })
        XCTAssertNil(taken(second),"each picture needs its own prepare");XCTAssertEqual(frames.count,1)
    }
    func testThePictureGoesBeforeTheTextIsRead() async throws {
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.clear})
        var frames:[NativeWireFrame]=[]
        _=await owner.prepare(policy:policy())
        let outcome=await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{ frames.append($0);return true })
        let sample=try XCTUnwrap(taken(outcome)),frame=try XCTUnwrap(frames.first)
        XCTAssertEqual(frames.count,1,"the picture is sent once, before the text is read")
        XCTAssertNil(sample.picture,"the terminal sample carries only the text")
        XCTAssertEqual(frame.capturedAt,sample.capturedAt);XCTAssertEqual(frame.context,sample.context)
        let picture=try XCTUnwrap(ImageType.size(try XCTUnwrap(Data(base64Encoded:frame.picture))))
        XCTAssertEqual(picture.width,900);XCTAssertEqual(picture.height,180)
        XCTAssertTrue(sample.text.contains("Synthetic nightjar fixture"))
    }
    func testNoPictureIsSentForAScreenThatDidNotChange() async throws {
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.clear})
        var frames:[NativeWireFrame]=[]
        func once(fresh:Bool) async->NativeCaptureOutcome {
            _=await owner.prepare(policy:policy())
            return await owner.capture(policy:policy(),fresh:fresh,authorize:{_ in true},frame:{ frames.append($0);return true })
        }
        let first=await once(fresh:false);XCTAssertNotNil(taken(first));XCTAssertEqual(frames.count,1)
        let same=await once(fresh:false);XCTAssertTrue(isUnchanged(same));XCTAssertEqual(frames.count,1,"an unchanged screen sends no picture and no text")
        let again=await once(fresh:true);XCTAssertNotNil(taken(again));XCTAssertEqual(frames.count,2)
    }
    func testNothingIsReadWhenThePictureCannotBeSent() async throws {
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.clear})
        _=await owner.prepare(policy:policy())
        let outcome=await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{_ in false})
        XCTAssertNil(taken(outcome));XCTAssertEqual(source.calls,1)
    }
    func testAnUnchangedWindowIsNotSentAgainUnlessTheLastOneWasNotKept()async throws{
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.clear})
        func once(fresh:Bool) async->NativeCaptureOutcome {
            _=await owner.prepare(policy:policy())
            return await owner.capture(policy:policy(),fresh:fresh,authorize:{_ in true})
        }
        let first=await once(fresh:false),same=await once(fresh:false),again=await once(fresh:true)
        XCTAssertNotNil(taken(first));XCTAssertTrue(isUnchanged(same));XCTAssertNotNil(taken(again))
    }
    func testATitleMayChangeUnlessTheRulesRefuseTheNewOne()async throws{
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.clear})
        let bank=NativeWirePolicy(enabled:true,excludedApps:["Bank"],excludedTitles:["Bank"],excludedNotificationApps:[],excludedNotificationKeywords:[],skipSecureFields:true)
        source.context=titled("Working 1");_=await owner.prepare(policy:bank)
        source.afterPixels={source.context=self.titled("Working 2")}
        let spinner=taken(await owner.capture(policy:bank,fresh:false,authorize:{_ in true}))
        XCTAssertEqual(spinner?.context.windowTitle,"Working 1")
        source.context=titled("Working 1");_=await owner.prepare(policy:bank)
        source.afterPixels={source.context=self.titled("My Bank")}
        let excluded=await owner.capture(policy:bank,fresh:true,authorize:{_ in true})
        XCTAssertNil(taken(excluded))
        source.context=titled("Working 1");_=await owner.prepare(policy:bank)
        source.afterPixels={source.context=self.titled("Working 1",window:"fixture:2")}
        let other=await owner.capture(policy:bank,fresh:true,authorize:{_ in true})
        XCTAssertNil(taken(other))
    }
    func testALargeScreenKeepsEveryPixelAndFitsThePipe() throws {
        let canvas=try XCTUnwrap(CGContext(data:nil,width:3840,height:1200,bitsPerComponent:8,bytesPerRow:0,
            space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue))
        canvas.setFillColor(CGColor(gray:1,alpha:1));canvas.fill(CGRect(x:0,y:0,width:3840,height:1200))
        let data=try XCTUnwrap(CapturePicture.heic(try XCTUnwrap(canvas.makeImage())))
        let picture=try XCTUnwrap(ImageType.size(data))
        XCTAssertLessThanOrEqual(data.count,CapturePicture.limit)
        XCTAssertEqual(picture.width,3840);XCTAssertEqual(picture.height,1200)
        XCTAssertEqual(ImageType.of(data),"public.heic","Reprise's picture is HEIC")
        XCTAssertEqual(CapturePicture.qualities.first,0.85,"HEIC at quality 0.85 before anything smaller")
    }
    func testAQuestionGetsItsPictureAtOnceAndItsTextWhileTheOverlayIsInFront() async throws {
        let source=Source(image:try image());source.menuBarRows=20
        var state=NativeSecureFieldState.clear
        let owner=NativeOwnedCapture(source:source,secureState:{state})
        var frames:[NativeWireFrame]=[]
        let at=CGPoint(x:720,y:450)
        _=await owner.prepare(policy:policy(),for:.question(at:at))
        let outcome=await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{
            frames.append($0)
            // The page has its picture and takes the focus: another app is in front, and its control may not answer.
            source.inFront=false;state = .unknown
            return true
        })
        let sample=try XCTUnwrap(taken(outcome))
        XCTAssertTrue(sample.text.contains("Synthetic nightjar fixture"))
        XCTAssertEqual(sample.context,frames.first?.context)
        XCTAssertTrue(source.purposes.allSatisfy{$0 == .question(at:at)},"every look is at the display that was asked for")
        let data=try XCTUnwrap(frames.first.flatMap{Data(base64Encoded:$0.picture)})
        XCTAssertEqual(ImageType.of(data),"public.jpeg")
        XCTAssertEqual(ImageType.size(data)?.height,160,"without the menu bar")
    }
    func testAQuestionStopsForAPasswordFieldOrAnotherWindowBeforeItsPicture() async throws {
        let source=Source(image:try image())
        var state=NativeSecureFieldState.clear
        let owner=NativeOwnedCapture(source:source,secureState:{state})
        source.afterPixels={state = .secure}
        _=await owner.prepare(policy:policy(),for:.question())
        let secure=await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{_ in XCTFail("no picture after a password field");return true})
        XCTAssertNil(taken(secure))
        state = .clear;source.afterPixels={source.inFront=false}
        _=await owner.prepare(policy:policy(),for:.question())
        let other=await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{_ in XCTFail("no picture of another window");return true})
        XCTAssertNil(taken(other))
    }
    func testAWordOfANoticeKeepsAScreenOutOfTheTimelineAndRefusesNoQuestion() async throws {
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.clear})
        let words=NativeWirePolicy(enabled:true,excludedApps:[],excludedTitles:[],excludedNotificationApps:[],excludedNotificationKeywords:["nightjar"],skipSecureFields:true)
        func once(_ purpose:CapturePurpose) async->NativeCaptureOutcome {
            _=await owner.prepare(policy:words,for:purpose)
            return await owner.capture(policy:words,fresh:false,authorize:{_ in true})
        }
        let question=taken(await once(.question())),recorded=taken(await once(.timeline))
        XCTAssertEqual(question?.text.contains("Synthetic nightjar fixture"),true)
        XCTAssertNil(recorded)
    }
    /// As when macOS has thrown this process out of its screen service: nothing forbids the picture, and there is none.
    func testARefusalOfMacOSIsNotTheSameAsAScreenThatWasLeftOut() async throws {
        struct Refused:Error {}
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.clear})
        func once(_ error:Error?) async->NativeCaptureOutcome {
            source.refusal=error
            _=await owner.prepare(policy:policy())
            return await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{_ in XCTFail("no picture");return true})
        }
        guard case .failed=await once(Refused()) else{return XCTFail("a refusal has to be told")}
        guard case .skipped=await once(CancellationError()) else{return XCTFail("nobody waits for it any more")}
        source.afterRefusal={source.permitted=false}
        guard case .skipped=await once(Refused()) else{return XCTFail("the permission is gone, which the answer says itself")}
    }
    func testAQuestionLeavesWhatTheTimelineRemembersAlone() async throws {
        let source=Source(image:try image()),owner=NativeOwnedCapture(source:source,secureState:{.clear})
        func once(_ purpose:CapturePurpose) async->NativeCaptureOutcome {
            _=await owner.prepare(policy:policy(),for:purpose)
            return await owner.capture(policy:policy(),fresh:false,authorize:{_ in true})
        }
        let first=await once(.timeline),question=await once(.question()),same=await once(.timeline)
        XCTAssertNotNil(taken(first));XCTAssertNotNil(taken(question),"its text is read even when the screen did not change");XCTAssertTrue(isUnchanged(same))
        source.inFront=false
        let refused=await once(.question());XCTAssertNil(taken(refused))
        source.inFront=true
        let still=await once(.timeline);XCTAssertTrue(isUnchanged(still))
    }
    func testTheMenuBarIsLeftOutOfTheStoredPicture() async throws {
        let source=Source(image:try image());source.menuBarRows=20
        let owner=NativeOwnedCapture(source:source,secureState:{.clear})
        var frames:[NativeWireFrame]=[]
        _=await owner.prepare(policy:policy())
        let sample=taken(await owner.capture(policy:policy(),fresh:false,authorize:{_ in true},frame:{ frames.append($0);return true }))
        XCTAssertNotNil(sample);XCTAssertNil(sample?.picture,"the picture comes in its own message, before the text")
        let picture=try XCTUnwrap(ImageType.size(try XCTUnwrap(frames.first.flatMap{Data(base64Encoded:$0.picture)})))
        XCTAssertEqual(picture.width,900);XCTAssertEqual(picture.height,160)
    }
    func testTheSameScreenMeansTheSameAppsBesideIt() throws {
        let source=Source(image:try image())
        let other=CaptureApp(name:"Beside",bundleID:"example.beside")
        let beside=ScreenCaptureContext(activeApp:source.context.activeApp,windowTitle:source.context.windowTitle,
            windowIdentity:source.context.windowIdentity,displayID:1,visibleApps:[other],visibleNotificationApps:[],
            visibleWindowTitles:source.context.visibleWindowTitles,hasCompleteSourceInventory:true)
        XCTAssertTrue(source.context.isSameWindow(as:source.context))
        XCTAssertFalse(source.context.isSameWindow(as:beside),"an app that came or went makes another screen")
    }
}
