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
    let a=String(repeating:"a",count:64),b=String(repeating:"b",count:64),c=String(repeating:"c",count:64),d=String(repeating:"d",count:64)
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
        XCTAssertNil(CaptureV2Packet.decode(Data(repeating:65,count:128*1024+1)))
    }
    @MainActor func testCrossLanguageSessionDigestKnownVector() {
        let helper=String(repeating:"ab",count:32),host=String(repeating:"cd",count:32)
        let binding=CaptureSessionBinding(workspace:String(repeating:"01",count:32),generation:String(repeating:"02",count:32),policy:String(repeating:"03",count:32))
        let auth=NativeCaptureSessionAuthority(verified:{true},clock:{0},random:{helper})
        XCTAssertEqual(auth.hello(),helper)
        XCTAssertEqual(auth.admit(helperNonce:helper,hostNonce:host,binding:binding,explicitConsent:true)?.session,"516b714c47652ff7d103f3eafc79aa89a4cb8870f7b4417864a10084caff2f30")
    }
    @MainActor func testRealSocketV2HandshakeAndDormantStatus() {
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
        runCaptureV2Wire(channel:helper,authority:auth)
        XCTAssertEqual(done.wait(timeout:.now()+2),.success)
    }
    @MainActor func testRealSocketSyntheticOneUseGrantAndReplayFailsClosed() {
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
        runCaptureV2Wire(channel:helper,authority:auth,fixture:CaptureV2Fixture(prepare:{spec.c},finish:{completed+=1;return true}))
        XCTAssertEqual(done.wait(timeout:.now()+2),.success);XCTAssertEqual(completed,1)
    }
    @MainActor func testWrongBindingDeniedConsentAndPartialDeadline() {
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
            runCaptureV2Wire(channel:helper,authority:auth,fixture:CaptureV2Fixture(prepare:{prepared+=1;return spec.c},finish:{XCTFail("Unexpected completion");return false}))
            XCTAssertEqual(done.wait(timeout:.now()+2),.success);XCTAssertEqual(prepared,0,mode)
        }
    }
    @MainActor func testRevocationAfterGrantCannotReleaseCompletionAndDisconnectDoesNotAcquire() {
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
            runCaptureV2Wire(channel:helper,authority:auth,fixture:CaptureV2Fixture(prepare:{spec.c},finish:{completions+=1;live=false;return true}))
            XCTAssertEqual(done.wait(timeout:.now()+2),.success);XCTAssertEqual(completions,disconnect ? 0:1)
        }
    }

}
