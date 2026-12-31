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
        .target(name: "SolumMovieFrames"),
        .executableTarget(name: "SolumSpeechFileCommand", dependencies: ["SolumLocalSpeech", "SolumMovieFrames"]),
        .testTarget(name: "SolumLocalSpeechTests", dependencies: ["SolumLocalSpeech"]),
        .testTarget(name: "SolumMovieFramesTests", dependencies: ["SolumMovieFrames"])
    ]
)
