import XCTest
import Security
@testable import SolumScreenOCR

final class NativeCaptureAuthorityTests:XCTestCase {
    func testRequirementsAreExactAndProfilesSeparate() {
        let release=CaptureBuildIdentity(team:"ABCDE12345",profile:.developerID)!,local=CaptureBuildIdentity(team:"ABCDE12345",profile:.appleDevelopment)!
        for pin in [release,local] {for role in [CaptureBuildIdentity.Role.host,.helper] {
            let text=pin.requirement(role);var req:SecRequirement?
            XCTAssertEqual(SecRequirementCreateWithString(text as CFString,[],&req),errSecSuccess,text)
            XCTAssertTrue(text.contains(role.rawValue));XCTAssertTrue(text.contains("ABCDE12345"))
        }}
        XCTAssertTrue(release.requirement(.host).contains("1.2.840.113635.100.6.1.13] exists"))
        XCTAssertTrue(local.requirement(.helper).contains("!(certificate leaf"))
        for invalid in ["abcdef1234","AAAAA1234\"","AAAAA1234\n","AAAA12345","AAAAA123456"] {XCTAssertNil(CaptureBuildIdentity(team:invalid,profile:.developerID))}
    }
    @MainActor func testIdentityAndExplicitConsentAreNecessaryAndOneUse() {
        let x=String(repeating:"a",count:64),y=String(repeating:"b",count:64),z=String(repeating:"c",count:64)
        let binding=CaptureSessionBinding(workspace:x,generation:y,policy:z)
        var valid=false,time:TimeInterval=0
        let denied=NativeCaptureSessionAuthority(verified:{valid},clock:{time},random:{x})
        XCTAssertNil(denied.hello());valid=true;XCTAssertNil(denied.hello())
        let missing=NativeCaptureSessionAuthority(verified:{valid},clock:{time},random:{x})
        XCTAssertEqual(missing.hello(),x);XCTAssertNil(missing.admit(helperNonce:x,hostNonce:y,binding:binding,explicitConsent:false))
        XCTAssertNil(missing.admit(helperNonce:x,hostNonce:y,binding:binding,explicitConsent:true))
        let good=NativeCaptureSessionAuthority(verified:{valid},clock:{time},random:{x})
        XCTAssertEqual(good.hello(),x);time=1
        let receipt=good.admit(helperNonce:x,hostNonce:y,binding:binding,explicitConsent:true)!
        XCTAssertTrue(good.authorized(receipt));XCTAssertTrue(good.prepare(receipt,id:1,context:z))
        let challenge=good.challenge(receipt,preparedID:1,id:2,context:z)!
        XCTAssertTrue(good.grant(receipt,challenge:challenge,allowed:true));XCTAssertTrue(good.permitsAcquisition(receipt,challenge:challenge))
        XCTAssertTrue(good.finish(receipt,challenge:challenge));XCTAssertFalse(good.finish(receipt,challenge:challenge))
        XCTAssertFalse(good.authorized(receipt))
    }
    @MainActor func testStaleWrongBindingAndRevokedPeerCannotAcquire() {
        let a=String(repeating:"a",count:64),b=String(repeating:"b",count:64),c=String(repeating:"c",count:64)
        let binding=CaptureSessionBinding(workspace:a,generation:b,policy:c)
        var allowed=true,t:TimeInterval=1
        func setup()->(NativeCaptureSessionAuthority,CaptureSessionReceipt){
            let gate=NativeCaptureSessionAuthority(verified:{allowed},clock:{t},random:{a});_=gate.hello();return (gate,gate.admit(helperNonce:a,hostNonce:b,binding:binding,explicitConsent:true)!)
        }
        let (one,r1)=setup();XCTAssertFalse(one.authorized(CaptureSessionReceipt(session:r1.session,binding:CaptureSessionBinding(workspace:b,generation:b,policy:c))))
        let (two,r2)=setup();XCTAssertTrue(two.prepare(r2,id:1,context:c));XCTAssertNil(two.challenge(r2,preparedID:1,id:2,context:a))
        let (three,r3)=setup();XCTAssertTrue(three.prepare(r3,id:1,context:c));t+=16;XCTAssertNil(three.challenge(r3,preparedID:1,id:2,context:c))
        let (four,r4)=setup();XCTAssertTrue(four.prepare(r4,id:1,context:c));let challenge=four.challenge(r4,preparedID:1,id:2,context:c)!
        XCTAssertTrue(four.grant(r4,challenge:challenge,allowed:true));allowed=false;XCTAssertFalse(four.permitsAcquisition(r4,challenge:challenge));allowed=true;XCTAssertFalse(four.authorized(r4))
        let (five,r5)=setup();XCTAssertTrue(five.prepare(r5,id:1,context:c));let next=five.challenge(r5,preparedID:1,id:2,context:c)!
        XCTAssertFalse(five.grant(r5,challenge:next,allowed:false));XCTAssertFalse(five.grant(r5,challenge:next,allowed:true))
    }
}
