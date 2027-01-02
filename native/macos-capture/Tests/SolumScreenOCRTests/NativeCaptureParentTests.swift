import XCTest
import Security
@testable import SolumScreenOCR

final class NativeCaptureParentTests:XCTestCase {
    func testRequirementsAreExactAndProfilesSeparate() {
        let release=CaptureBuildIdentity(team:"ABCDE12345",profile:.developerID)!,local=CaptureBuildIdentity(team:"ABCDE12345",profile:.appleDevelopment)!
        for pin in [release,local] {for role in [CaptureBuildIdentity.Role.host,.runtime,.screen,.meeting] {
            let text=pin.requirement(role);var req:SecRequirement?
            XCTAssertEqual(SecRequirementCreateWithString(text as CFString,[],&req),errSecSuccess,text)
            XCTAssertTrue(text.contains(role.rawValue));XCTAssertTrue(text.contains("ABCDE12345"))
        }}
        XCTAssertTrue(release.requirement(.host).contains("1.2.840.113635.100.6.1.13] exists"))
        XCTAssertTrue(local.requirement(.screen).contains("!(certificate leaf"))
        for invalid in ["abcdef1234","AAAAA1234\"","AAAAA1234\n","AAAA12345","AAAAA123456"] {XCTAssertNil(CaptureBuildIdentity(team:invalid,profile:.developerID))}
    }
    func testOnlySolumdOfTheSameAppWhichTheAppHasStarted() throws {
        let app="/Applications/Solum.app",node=app+CaptureBundle.runtime,main=app+"/Contents/MacOS/solum"
        let bundle=try XCTUnwrap(CaptureBundle(path:app+CaptureHelper.screen.path,of:.screen))
        XCTAssertTrue(bundle.holds(parent:node,grandparent:main))
        // A terminal, a program that solumd has started, another app, and a path that only begins the same.
        for (parent,grandparent) in [("/bin/zsh",main),(node,node),(main,"/sbin/launchd"),(node,"/bin/zsh"),
            ("/tmp/Solum.app"+CaptureBundle.runtime,main),(node,"/tmp/Solum.app/Contents/MacOS/solum"),(node,app+"/Contents/MacOS/x/y"),(node,app+"/Contents/MacOS/")] {
            XCTAssertFalse(bundle.holds(parent:parent,grandparent:grandparent),"\(parent) \(grandparent)")
        }
        let screen=CaptureHelper.screen.path
        for path in ["/tmp/solum-native-screen","/tmp/Solum"+screen,"Solum.app"+screen,app+"/Contents/Helpers/solum-native-screen"] {
            XCTAssertNil(CaptureBundle(path:path,of:.screen),path)
        }
    }
    /// macOS knows a client of its screen service by its file. The recording and a call can go on at the same time.
    func testEachJobHasAFileOfItsOwnAndDoesNoOther() {
        XCTAssertEqual(Set(CaptureHelper.allCases.map(\.path)).count,CaptureHelper.allCases.count)
        let jobs=[["--owned-capture-v3"],["--meeting-v1"]].map(CaptureHelper.init(arguments:))
        XCTAssertEqual(jobs,[.screen,.meeting])
        for arguments in [[],["--meeting-v1","--owned-capture-v3"],["--other"]] as [[String]] {XCTAssertNil(CaptureHelper(arguments:arguments))}
        for (own,other) in [(CaptureHelper.screen,CaptureHelper.meeting),(.meeting,.screen)] {
            XCTAssertNotNil(CaptureBundle(path:"/Applications/Solum.app"+own.path,of:own))
            XCTAssertNil(CaptureBundle(path:"/Applications/Solum.app"+own.path,of:other))
        }
    }
    func testThisTestProcessIsNoHelperOfAnApp() { for helper in CaptureHelper.allCases {XCTAssertNil(NativeCaptureParentIdentity.verify(helper))} }
}
