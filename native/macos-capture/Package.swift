// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SolumMacCapture",
    platforms: [.macOS(.v14)],
    products: [.library(name: "SolumScreenOCR", targets: ["SolumScreenOCR"]),
               .executable(name:"solum-native-capture",targets:["SolumNativeCaptureCommand"])],
    targets: [
        .target(name: "SolumScreenOCR"),
        .executableTarget(name:"SolumNativeCaptureCommand",dependencies:["SolumScreenOCR"]),
        // Explicit test-only product; never included in staging.
        .executableTarget(name:"NativeCaptureFixture",dependencies:["SolumScreenOCR"],path:"Tests/NativeCaptureFixture"),
        .testTarget(name: "SolumScreenOCRTests", dependencies: ["SolumScreenOCR"])
    ]
)
