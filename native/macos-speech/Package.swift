// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SolumMacSpeech",
    platforms: [.macOS(.v14)],
    products: [.library(name: "SolumLocalSpeech", targets: ["SolumLocalSpeech"])],
    targets: [
        .target(name: "SolumLocalSpeech"),
        .testTarget(name: "SolumLocalSpeechTests", dependencies: ["SolumLocalSpeech"])
    ]
)
