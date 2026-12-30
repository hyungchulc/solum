// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "SolumMacMeeting",
    platforms: [.macOS(.v14)],
    products: [.library(name: "SolumMeetingMicrophone", targets: ["SolumMeetingMicrophone"])],
    targets: [
        .target(name: "SolumMeetingMicrophone"),
        .testTarget(name: "SolumMeetingMicrophoneTests", dependencies: ["SolumMeetingMicrophone"])
    ]
)
