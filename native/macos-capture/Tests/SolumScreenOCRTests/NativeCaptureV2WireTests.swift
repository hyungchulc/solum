import XCTest
import Foundation
import Darwin
import CryptoKit
@testable import SolumScreenOCR

// A test-only endpoint is moved to one background thread and never used by
// the main actor thereafter. The production channel itself is not Sendable.
private final class ExclusiveTestPeer:@unchecked Sendable {
    let channel:CaptureV2Channel
    init(_ channel:CaptureV2Channel){self.channel=channel}
}
private struct WireSpec:Sendable {
    let a=String(repeating:"a",count:64),b=String(repeating:"b",count:64),d=String(repeating:"d",count:64)
    let c:String
    init(c:String=String(repeating:"c",count:64)){self.c=c}
    func packet(_ type:String,_ extras:[String:CaptureV2Value]=[:])->CaptureV2Packet {
        CaptureV2Packet(fields:["type":.text(type),"version":.number(2)].merging(extras){_,new in new})
    }
    func admit(_ peer:CaptureV2Channel)->String? {
        guard let hello=peer.receive(),hello.exact(["type","version","helperNonce"]),hello.type=="hello",hello.versionOK,let nonce=hello.text("helperNonce"),NativeCaptureSessionAuthority.valid(nonce)else{return nil}
        guard peer.send(packet("admit",["helperNonce":.text(nonce),"hostNonce":.text(b),"workspace":.text(a),"generation":.text(b),"policy":.text(c),"explicitConsent":.flag(true)])),let result=peer.receive(),result.type=="admitted",result.exact(["type","version","session","workspace","generation","policy"]),let session=result.text("session")else{return nil}
        let expected=SHA256.hash(data:Data(["solum-capture-session-v2",nonce,b,a,b,c].joined(separator:"\0").utf8)).map{String(format:"%02x",$0)}.joined()
        XCTAssertEqual(session,expected);XCTAssertEqual(result.text("workspace"),a);XCTAssertEqual(result.text("generation"),b);XCTAssertEqual(result.text("policy"),c)
        return session
    }
    func request(_ type:String,_ session:String,_ id:UInt64,_ extras:[String:CaptureV2Value]=[:])->CaptureV2Packet {
        packet(type,["session":.text(session),"workspace":.text(a),"generation":.text(b),"policy":.text(c),"id":.number(id)].merging(extras){_,new in new})
    }
}

final class NativeCaptureV2WireTests:XCTestCase {
    private func pair(timeout:TimeInterval=1)->(CaptureV2Channel,ExclusiveTestPeer) {
        var fds=[Int32](repeating:-1,count:2);XCTAssertEqual(socketpair(AF_UNIX,SOCK_STREAM,0,&fds),0)
        return (CaptureV2Channel(fd:fds[0],timeout:timeout)!,ExclusiveTestPeer(CaptureV2Channel(fd:fds[1],timeout:timeout)!))
    }
    func testFlatParserRejectsAmbiguousOrUnexpectedEncoding() {
        for invalid in ["{}","{\"type\":\"hello\",\"type\":\"admit\"}","{\"x\":01}","{\"x\":1.0}","{\"x\":9007199254740992}","{\"x\":null}","{\"x\":[]}","{\"x\":{}}","{\"x\":\"a\\u0062\"}","{\"x\":true,}","{\"x\":true}x","{\"x\":-1}","{\"x\":\"한글\"}"] {
            XCTAssertNil(CaptureV2Packet.decode(Data(invalid.utf8)),invalid)
        }
        let valid=CaptureV2Packet.decode(Data(" { \"type\" : \"status\", \"version\":2, \"id\":3, \"available\":false }\r".utf8))
        XCTAssertEqual(valid?.number("id"),3);XCTAssertEqual(valid?.flag("available"),false)
        XCTAssertNil(CaptureV2Packet.decode(Data(repeating:65,count:10*1024*1024+1)))
    }
    @MainActor func testCrossLanguageSessionDigestKnownVector() {
        let helper=String(repeating:"ab",count:32),host=String(repeating:"cd",count:32)
        let binding=CaptureSessionBinding(workspace:String(repeating:"01",count:32),generation:String(repeating:"02",count:32),policy:String(repeating:"03",count:32))
        let auth=NativeCaptureSessionAuthority(verified:{true},clock:{0},random:{helper})
        XCTAssertEqual(auth.hello(),helper)
        XCTAssertEqual(auth.admit(helperNonce:helper,hostNonce:host,binding:binding,explicitConsent:true)?.session,"516b714c47652ff7d103f3eafc79aa89a4cb8870f7b4417864a10084caff2f30")
    }
    @MainActor func testRealSocketV2HandshakeAndDormantStatus() async {
        let spec=WireSpec();let (helper,peerBox)=pair(),done=DispatchSemaphore(value:0)
        DispatchQueue.global().async {
            let peer=peerBox.channel
            defer{peer.closeOwned();done.signal()}
            guard let session=spec.admit(peer)else{XCTFail("No admitted receipt");return}
            XCTAssertTrue(peer.send(spec.request("status",session,1)))
            let status=peer.receive();XCTAssertEqual(status?.type,"status");XCTAssertEqual(status?.flag("available"),false);XCTAssertEqual(status?.number("id"),1)
            XCTAssertTrue(peer.send(spec.request("revoke",session,2)))
        }
        let auth=NativeCaptureSessionAuthority(verified:{true},clock:{ProcessInfo.processInfo.systemUptime},random:{spec.d})
        await runCaptureV2Wire(channel:helper,authority:auth)
        XCTAssertEqual(done.wait(timeout:.now()+2),.success)
    }
    @MainActor func testRealSocketSyntheticOneUseGrantAndReplayFailsClosed() async {
        let spec=WireSpec();let (helper,peerBox)=pair(),done=DispatchSemaphore(value:0);var completed=0
        DispatchQueue.global().async {
            let peer=peerBox.channel
            defer{peer.closeOwned();done.signal()}
            guard let session=spec.admit(peer)else{XCTFail("No admitted receipt");return}
            XCTAssertTrue(peer.send(spec.request("prepare",session,1)))
            let prepared=peer.receive();XCTAssertEqual(prepared?.type,"prepared");XCTAssertEqual(prepared?.text("context"),spec.c)
            XCTAssertTrue(peer.send(spec.request("capture",session,2,["preparedID":.number(1),"context":.text(spec.c)])))
            guard let challenge=peer.receive(),challenge.type=="challenge",let nonce=challenge.text("nonce")else{XCTFail("No challenge");return}
            let grant=spec.request("grant",session,2,["nonce":.text(nonce),"context":.text(spec.c),"allowed":.flag(true)])
            XCTAssertTrue(peer.send(grant));let result=peer.receive();XCTAssertEqual(result?.type,"completed");XCTAssertEqual(result?.number("id"),2)
            XCTAssertTrue(peer.send(grant));XCTAssertNil(peer.receive())
        }
        var n=0;let auth=NativeCaptureSessionAuthority(verified:{true},clock:{ProcessInfo.processInfo.systemUptime},random:{n+=1;return n==1 ? spec.d:spec.a})
        await runCaptureV2Wire(channel:helper,authority:auth,fixture:CaptureV2Fixture(prepare:{spec.c},finish:{completed+=1;return true}))
        XCTAssertEqual(done.wait(timeout:.now()+2),.success);XCTAssertEqual(completed,1)
    }
    @MainActor func testWrongBindingDeniedConsentAndPartialDeadline() async {
        // Corrupted binding after an otherwise valid handshake terminates before
        // synthetic prepare. The malformed/false consent cases terminate before admission.
        for mode in ["binding","consent","duplicate","timeout"] {
            let spec=WireSpec();let (helper,peerBox)=pair(timeout:mode=="timeout" ? 0.15:1),done=DispatchSemaphore(value:0);var prepared=0
            DispatchQueue.global().async {
                let peer=peerBox.channel
                defer{peer.closeOwned();done.signal()}
                if mode=="binding" {
                    guard let session=spec.admit(peer)else{XCTFail("No admitted receipt");return}
                    XCTAssertTrue(peer.send(spec.request("prepare",session,1,["workspace":.text(spec.d)])));XCTAssertNil(peer.receive());return
                }
                guard let hello=peer.receive(),let nonce=hello.text("helperNonce")else{XCTFail("No hello");return}
                if mode=="consent" {
                    XCTAssertTrue(peer.send(spec.packet("admit",["helperNonce":.text(nonce),"hostNonce":.text(spec.b),"workspace":.text(spec.a),"generation":.text(spec.b),"policy":.text(spec.c),"explicitConsent":.flag(false)])))
                } else if mode=="duplicate" {
                    XCTAssertTrue(peer.sendRaw(Data("{\"type\":\"admit\",\"type\":\"admit\"}\n".utf8)))
                } else {
                    _=peer.sendRaw(Data("{\"ty".utf8));Thread.sleep(forTimeInterval:0.08);_=peer.sendRaw(Data("pe\":\"ad".utf8));Thread.sleep(forTimeInterval:0.15);_=peer.sendRaw(Data("mit\"}\n".utf8))
                }
                XCTAssertNil(peer.receive())
            }
            let auth=NativeCaptureSessionAuthority(verified:{true},clock:{ProcessInfo.processInfo.systemUptime},random:{spec.d})
            await runCaptureV2Wire(channel:helper,authority:auth,fixture:CaptureV2Fixture(prepare:{prepared+=1;return spec.c},finish:{XCTFail("Unexpected completion");return false}))
            XCTAssertEqual(done.wait(timeout:.now()+2),.success);XCTAssertEqual(prepared,0,mode)
        }
    }
    @MainActor func testRevocationAfterGrantCannotReleaseCompletionAndDisconnectDoesNotAcquire() async {
        let spec=WireSpec()
        for disconnect in [false,true] {
            let (helper,peerBox)=pair(),done=DispatchSemaphore(value:0);var live=true,completions=0
            DispatchQueue.global().async {
                let peer=peerBox.channel
                defer{peer.closeOwned();done.signal()}
                guard let session=spec.admit(peer)else{XCTFail("No admitted receipt");return}
                XCTAssertTrue(peer.send(spec.request("prepare",session,1)));XCTAssertEqual(peer.receive()?.type,"prepared")
                XCTAssertTrue(peer.send(spec.request("capture",session,2,["preparedID":.number(1),"context":.text(spec.c)])))
                guard let challenge=peer.receive(),let nonce=challenge.text("nonce")else{XCTFail("No challenge");return}
                if disconnect{return}
                XCTAssertTrue(peer.send(spec.request("grant",session,2,["nonce":.text(nonce),"context":.text(spec.c),"allowed":.flag(true)])))
                XCTAssertNil(peer.receive())
            }
            let auth=NativeCaptureSessionAuthority(verified:{live},clock:{ProcessInfo.processInfo.systemUptime},random:{spec.d})
            await runCaptureV2Wire(channel:helper,authority:auth,fixture:CaptureV2Fixture(prepare:{spec.c},finish:{completions+=1;live=false;return true}))
            XCTAssertEqual(done.wait(timeout:.now()+2),.success);XCTAssertEqual(completions,disconnect ? 0:1)
        }
    }

}

import CoreGraphics
import CoreText
import AppKit

@MainActor private final class TypedFixtureSource:OwnedWindowCaptureSource {
    let context=ScreenCaptureContext(activeApp:CaptureApp(name:"Fixture 한글 🧪",bundleID:"example.fixture"),
        windowTitle:"A / B \"quote\"\nline",windowIdentity:"1:2:3",displayID:42,
        visibleApps:[CaptureApp(name:"Fixture 한글 🧪",bundleID:"example.fixture")],visibleNotificationApps:[],
        visibleWindowTitles:["A / B \"quote\"\nline"],hasCompleteSourceInventory:true)
    var permission=true,secure=NativeSecureFieldState.clear
    var metadata=0,pixels=0,afterGrant:(()->Void)?
    let image:CGImage
    init() throws {
        let canvas=try XCTUnwrap(CGContext(data:nil,width:900,height:180,bitsPerComponent:8,bytesPerRow:0,
            space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue))
        canvas.setFillColor(CGColor(gray:1,alpha:1));canvas.fill(CGRect(x:0,y:0,width:900,height:180))
        canvas.textPosition=CGPoint(x:35,y:70)
        CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string:"Synthetic v2 nightjar fixture",
            attributes:[.font:NSFont.systemFont(ofSize:38),.foregroundColor:NSColor.black])),canvas)
        image=try XCTUnwrap(canvas.makeImage())
    }
    func hasPermission()->Bool{permission}
    func currentContext()async throws->ScreenCaptureContext?{metadata+=1;return context}
    func acquire(expected:ScreenCaptureContext,privacy:ScreenCapturePrivacy)async throws->CGImage?{XCTFail("No unowned acquisition");return nil}
    func acquireOwned(expected:ScreenCaptureContext,privacy:ScreenCapturePrivacy,
                      authorize:@MainActor ()async->Bool,secureAllowed:@MainActor ()->Bool) async throws->CGImage?{
        guard permission,secureAllowed(),await authorize() else{return nil}
        afterGrant?()
        guard permission,secureAllowed() else{return nil}
        pixels+=1;return image
    }
}

extension NativeCaptureV2WireTests {
    @MainActor func testTypedPayloadMatchesNodeCanonicalDigestAndBounds() throws {
        let source=try TypedFixtureSource(),context=NativeWireContext(source.context,secure:false)
        // Node crypto SHA256 of domain + NUL + JSON.stringify of actual array.
        let digest="b533bda068de5af27c868da097f2aa04add13b470ad81a838103ddf643c77254"
        XCTAssertEqual(CaptureV2Payload.contextDigest(context),digest)
        let bytes=try XCTUnwrap(Data(base64Encoded:try XCTUnwrap(CaptureV2Payload.context(context))))
        XCTAssertEqual(try JSONDecoder().decode(NativeWireContext.self,from:bytes),context)
        XCTAssertNil(CaptureV2Payload.contextDigest(NativeWireContext(source.context,secure:true)))
        let sample=NativeWireSample(context:context,text:String(repeating:"글",count:350_000),capturedAt:"2026-12-29T10:01:02.345Z")
        XCTAssertNil(CaptureV2Payload.sample(sample))
        let valid=NativeWireSample(context:context,text:String(repeating:"\u{1}",count:1024*1024),capturedAt:"2026-12-29T10:01:02.345Z")
        let encoded=try XCTUnwrap(CaptureV2Payload.sample(valid)),packet=WireSpec().packet("completed",["sampleBase64":.text(encoded)])
        XCTAssertEqual(CaptureV2Packet.decode(try XCTUnwrap(packet.encoded()))?.text("sampleBase64"),encoded)
        let policy="WzcsdHJ1ZSwxMCxbImEvYiIsIu2VnOq4gCJdLFtdLFsiZm9vIl0sdHJ1ZSx0cnVlXQ=="
        let policyDigest="e34fe95fc381c50b4a6bbe197e9b152387e7f7d429b62ff93a7826511251c96d"
        XCTAssertEqual(CaptureV2Payload.policy(policy,matching:policyDigest)?.excludedApps,["a/b","한글"])
        XCTAssertNil(CaptureV2Payload.policy(policy,matching:String(repeating:"0",count:64)))
        XCTAssertNil(CaptureV2Payload.policy(policy+"=",matching:policyDigest))
    }
    @MainActor func testTypedRealSocketNativeOwnerSyntheticOCRAndNoPixelsBeforeGrant() async throws {
        let policyBytes=Data("[7,true,10,[],[],[],true,true]".utf8)
        let policy=SHA256.hash(data:Data("solum-capture-policy-v2\0".utf8)+policyBytes).map{String(format:"%02x",$0)}.joined()
        let digest="b533bda068de5af27c868da097f2aa04add13b470ad81a838103ddf643c77254"
        for mode in ["success","deny","unknown","permission","postGrantRevoked","identityRevoked","wrongPolicy"] {
            let spec=WireSpec(c:policy)
            let source=try TypedFixtureSource()
            var live=true
            if mode=="unknown"{source.secure = .unknown}
            if mode=="permission"{source.permission=false}
            if mode=="postGrantRevoked"{source.afterGrant={source.secure = .secure}}
            if mode=="identityRevoked"{source.afterGrant={live=false}}
            let (helper,peerBox)=pair(timeout:3),done=DispatchSemaphore(value:0)
            DispatchQueue.global().async {
                let peer=peerBox.channel
                defer{peer.closeOwned();done.signal()}
                guard let session=spec.admit(peer)else{XCTFail("No admit");return}
                let encoded=mode=="wrongPolicy" ? Data("[8,true,10,[],[],[],true,true]".utf8).base64EncodedString():policyBytes.base64EncodedString()
                XCTAssertTrue(peer.send(spec.request("prepare",session,1,["policyBase64":.text(encoded)])))
                let prepared=peer.receive()
                if ["unknown","permission","wrongPolicy"].contains(mode){XCTAssertNil(prepared,mode);return}
                guard let prepared,prepared.type=="prepared",let body=prepared.text("contextBase64")else{XCTFail("No prepared context");return}
                XCTAssertEqual(prepared.text("context"),digest)
                XCTAssertNotNil(Data(base64Encoded:body))
                XCTAssertTrue(peer.send(spec.request("capture",session,2,["preparedID":.number(1),"context":.text(digest)])))
                guard let challenge=peer.receive(),challenge.type=="challenge",let nonce=challenge.text("nonce")else{XCTFail("No challenge");return}
                XCTAssertEqual(challenge.text("contextBase64"),body);XCTAssertEqual(challenge.text("context"),digest)
                XCTAssertTrue(peer.send(spec.request("grant",session,2,["nonce":.text(nonce),"context":.text(digest),"allowed":.flag(mode != "deny")])))
                let result=peer.receive()
                if mode != "success"{XCTAssertNil(result,mode);return}
                guard let result,result.type=="completed",let sample=result.text("sampleBase64"),let bytes=Data(base64Encoded:sample),
                      let decoded=try? JSONDecoder().decode(NativeWireSample.self,from:bytes)else{XCTFail("No typed sample");return}
                XCTAssertEqual(result.text("context"),digest);XCTAssertEqual(result.text("session"),session)
                XCTAssertTrue(decoded.text.contains("Synthetic v2 nightjar fixture"));XCTAssertEqual(CaptureV2Payload.contextDigest(decoded.context),digest)
                XCTAssertTrue(peer.send(spec.request("prepare",session,3,["policyBase64":.text(encoded)])))
                XCTAssertNil(peer.receive(),"One typed session must not accept a second prepare")
            }
            var n=0
            let auth=NativeCaptureSessionAuthority(verified:{live},clock:{ProcessInfo.processInfo.systemUptime},random:{n+=1;return n==1 ? spec.d:spec.a})
            await runCaptureV2Wire(channel:helper,authority:auth,makeOwner:{available in
                NativeOwnedCapture(source:source,secureState:{source.secure},currentAuthority:available)
            })
            XCTAssertEqual(done.wait(timeout:.now()+5),.success);XCTAssertEqual(source.pixels,mode=="success" ? 1:0,mode)
            if ["permission","wrongPolicy"].contains(mode){XCTAssertEqual(source.metadata,0,mode)}
        }
    }
}
