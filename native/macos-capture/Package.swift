// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SolumMacCapture",
    platforms: [.macOS(.v14)],
    products: [.library(name: "SolumScreenOCR", targets: ["SolumScreenOCR"])],
    targets: [
        .target(name: "SolumScreenOCR"),
        .testTarget(name: "SolumScreenOCRTests", dependencies: ["SolumScreenOCR"])
    ]
)
