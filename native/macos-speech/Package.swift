// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SolumMacSpeech",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "SolumLocalSpeech", targets: ["SolumLocalSpeech"]),
        .executable(name: "solum-local-speech-file", targets: ["SolumSpeechFileCommand"])
    ],
    targets: [
        .target(name: "SolumLocalSpeech"),
        .target(name: "SolumAppleModel"),
        .target(name: "SolumMovieFrames"),
        .target(name: "SolumFrameArchive"),
        .executableTarget(name: "SolumSpeechFileCommand", dependencies: ["SolumLocalSpeech", "SolumAppleModel", "SolumMovieFrames"]),
        .testTarget(name: "SolumLocalSpeechTests", dependencies: ["SolumLocalSpeech"]),
        .testTarget(name: "SolumAppleModelTests", dependencies: ["SolumAppleModel"]),
        .testTarget(name: "SolumMovieFramesTests", dependencies: ["SolumMovieFrames"]),
        .testTarget(name: "SolumFrameArchiveTests", dependencies: ["SolumFrameArchive"])
    ]
)
