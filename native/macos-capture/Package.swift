// swift-tools-version: 5.9
import PackageDescription
import Foundation

// The manifest runs at BUILD time. Only validated, mutually exclusive pins
// enter the compiled C target. The shipped helper never reads these env keys.
let release = ProcessInfo.processInfo.environment["SOLUM_CAPTURE_SIGNING_TEAM_ID"]
let local = ProcessInfo.processInfo.environment["SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID"]
func valid(_ team:String)->Bool { team.utf8.count==10 && team.utf8.allSatisfy { (65...90).contains($0)||(48...57).contains($0) } }
var pinSettings:[CSetting]=[]
if let release, local==nil, valid(release) { pinSettings=[.define("SOLUM_CAPTURE_RELEASE_TEAM",to:"\"\(release)\"")] }
if let local, release==nil, valid(local) { pinSettings=[.define("SOLUM_CAPTURE_LOCAL_TEAM",to:"\"\(local)\"")] }


let package = Package(
    name: "SolumMacCapture",
    platforms: [.macOS(.v14)],
    products: [.library(name: "SolumScreenOCR", targets: ["SolumScreenOCR"]),
               .executable(name:"solum-native-capture",targets:["SolumNativeCaptureCommand"])],
    targets: [
        .target(name:"CaptureBuildPin",cSettings:pinSettings),
        .target(name: "SolumAXTrust"),
        .target(name: "SolumScreenOCR",dependencies:["CaptureBuildPin", "SolumAXTrust"]),
        .executableTarget(name:"SolumNativeCaptureCommand",dependencies:["SolumScreenOCR"]),
        // Explicit test-only product; never included in staging.
        .executableTarget(name:"NativeCaptureFixture",dependencies:["SolumScreenOCR"],path:"Tests/NativeCaptureFixture"),
        .testTarget(name: "SolumScreenOCRTests", dependencies: ["SolumScreenOCR", "SolumAXTrust"])
    ]
)
