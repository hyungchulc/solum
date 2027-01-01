import CoreGraphics
import Foundation

struct MeetingRequest: Decodable {
    let type: String
    let id: Int
    let programs: [String]?
}
struct MeetingReply: Encodable {
    let type: String
    let id: Int
    let permitted: Bool
    var awake: Bool? = nil
    var known: Bool? = nil
    var using: [String]? = nil
    /// By the name of the asked program, what macOS shows for it.
    var names: [String: String]? = nil
    var on: Bool? = nil
}
struct MeetingPiece: Encodable {
    var type = "sound"
    /// The place of its first sample since the sound began.
    let at: Int
    let pcm: String
}
struct MeetingEnd: Encodable { var type = "ended" }

/// Somebody can be at this computer: no locked screen, and the display is not asleep.
func isAwake() -> Bool { !MacDisplayCaptureSource.locked() && CGDisplayIsAsleep(CGMainDisplayID()) == 0 }

/// The other role of the helper (`--meeting-v1`). It tells which of the asked programs use the microphone, and gives the sound of the asked
/// program after `listen`. It never opens the microphone and takes no picture. Everything ends with the pipe.
@MainActor
public func runMeetingProtocol(currentAuthority: () -> Bool) async {
    let channel = OwnedChannel()
    var lastID = 0
    var sound: CallSound?
    func permitted() -> Bool { CGPreflightScreenCaptureAccess() }
    while let line = await channel.line() {
        guard currentAuthority(), let request = try? JSONDecoder().decode(MeetingRequest.self, from: line), request.id > lastID else { return }
        lastID = request.id
        let programs = request.programs ?? []
        let reply: MeetingReply
        switch request.type {
        case "status":
            reply = MeetingReply(type: "status", id: request.id, permitted: permitted())
        case "ask":
            _ = CGRequestScreenCaptureAccess()
            // Not gone before macOS has put its question on the screen.
            try? await Task.sleep(for: .seconds(1))
            reply = MeetingReply(type: "asked", id: request.id, permitted: permitted())
        case "look":
            let using = MicrophoneUse.programs(of: programs)
            reply = MeetingReply(type: "signs", id: request.id, permitted: permitted(), awake: isAwake(), known: using != nil, using: using ?? [], names: MicrophoneUse.names(of: programs))
        case "listen":
            guard sound == nil else { return }
            let one = CallSound(sound: { at, bytes in
                // solumd is gone when it takes nothing any more, and then the pipe ends this process.
                _ = channel.send(MeetingPiece(at: at, pcm: bytes.base64EncodedString()))
            }, ended: { _ = channel.send(MeetingEnd()) })
            sound = one
            let on = await one.start(programs: programs)
            reply = MeetingReply(type: "listening", id: request.id, permitted: permitted(), on: on)
        default: return
        }
        guard channel.send(reply) else { return }
    }
    withExtendedLifetime(sound) {}
}
