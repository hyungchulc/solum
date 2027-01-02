import Foundation
import Darwin

private struct Request: Decodable {
    let type:String
    let id:Int
    let privacy:NativeWirePolicy?
    let allowed:Bool?
    let fresh:Bool?
    /// Only in a `prepare`, for one picture that somebody asked for with a key. Empty for the display under the pointer.
    let question:Question?
    var purpose:CapturePurpose { question.map { .question(at:$0.point) } ?? .timeline }
}
/// A point on the display that is meant, in the coordinates of the window server.
private struct Question: Decodable {
    let x:Double?
    let y:Double?
    var point:CGPoint? {
        guard let x,let y,x.isFinite,y.isFinite else{return nil}
        return CGPoint(x:x,y:y)
    }
}
private struct Reply: Encodable {
    let type:String
    let id:Int
    let permitted:Bool
    var context:NativeWireContext? = nil
    var sample:NativeWireSample? = nil
    var frame:NativeWireFrame? = nil
    var unchanged:Bool? = nil
    /// It may, but macOS did not do it.
    var failed:Bool? = nil
}
/// JSON lines over the pipes that this process was started with. Lines of the sound of a call are written from another thread.
final class OwnedChannel: @unchecked Sendable {
    private var buffered=Data()
    private let writing=NSLock()
    private let queue=DispatchQueue(label:"solum.owned-capture.input")
    private let limit=1024*1024
    func line() async -> Data? {
        await withCheckedContinuation { continuation in
            queue.async {
                while true {
                    if let newline=self.buffered.firstIndex(of:10) {
                        let line=Data(self.buffered.prefix(upTo:newline))
                        self.buffered.removeSubrange(...newline)
                        continuation.resume(returning:line);return
                    }
                    // POSIX read returns the available pipe bytes; Foundation read(upToCount:) may wait
                    // for the full requested size while the parent is waiting for our first reply.
                    var bytes=[UInt8](repeating:0,count:4096)
                    let count=bytes.withUnsafeMutableBytes { Darwin.read(STDIN_FILENO,$0.baseAddress,$0.count) }
                    if count<0 && errno==EINTR { continue }
                    guard count>0,self.buffered.count+count<=self.limit else { continuation.resume(returning:nil);return }
                    self.buffered.append(contentsOf:bytes.prefix(count))
                }
            }
        }
    }
    func send<Line:Encodable>(_ reply:Line) -> Bool {
        guard let bytes=try? JSONEncoder().encode(reply),bytes.count<=12*1024*1024 else{return false}
        writing.lock();defer { writing.unlock() }
        do { try FileHandle.standardOutput.write(contentsOf:bytes+Data([10]));return true }catch{return false}
    }
}

private extension OwnedChannel {
    func next() async -> Request? {
        guard let line=await line() else{return nil}
        return try? JSONDecoder().decode(Request.self,from:line)
    }
}

@MainActor
public protocol NativeCaptureProtocolOwner:AnyObject {
    /// Whether macOS allows it now. Asks nobody.
    func permitted()->Bool
    /// Lets macOS ask the person.
    func ask()
    func warm() async throws
    func prepare(policy:NativeWirePolicy,for purpose:CapturePurpose) async -> NativeWireContext?
    func capture(policy:NativeWirePolicy,fresh:Bool,authorize:@MainActor (NativeWireContext) async -> Bool,frame:@MainActor (NativeWireFrame) -> Bool) async -> NativeCaptureOutcome
}

/// Until its picture is there, or none will come, one request has the screen and the pipe for itself.
@MainActor private final class Turn {
    private var waiting:CheckedContinuation<Void,Never>?
    private var over=false
    func end() { over=true;waiting?.resume();waiting=nil }
    func wait() async { if !over { await withCheckedContinuation { waiting=$0 } } }
}

/// Only the inherited private pipe speaks this fixed protocol. No listener, arbitrary commands or paths. It ends with the pipe.
/// The text of a picture takes longer than the picture. The next request is taken while it is still read, so that one process is
/// enough for everything: macOS would throw this one out of its screen service when a second one of the same file came.
@MainActor
public func runOwnedCaptureProtocol(_ owner:any NativeCaptureProtocolOwner) async {
    let channel=OwnedChannel()
    var lastID=0
    while let request=await channel.next() {
        guard request.id>lastID else{return};lastID=request.id
        switch request.type {
        case "status":
            guard channel.send(Reply(type:"status",id:request.id,permitted:owner.permitted())) else{return}
        case "ask":
            owner.ask()
            // Not gone before macOS has put its question on the screen.
            try? await Task.sleep(for:.seconds(1))
            guard channel.send(Reply(type:"asked",id:request.id,permitted:owner.permitted())) else{return}
        case "warm":
            Task { @MainActor in
                var failed:Bool?
                do { try await owner.warm() } catch { failed=true }
                _=channel.send(Reply(type:"ready",id:request.id,permitted:owner.permitted(),failed:failed))
            }
        case "prepare":
            guard let policy=request.privacy else{return}
            let context=await owner.prepare(policy:policy,for:request.purpose)
            guard channel.send(Reply(type:"prepared",id:request.id,permitted:owner.permitted(),context:context)) else{return}
        case "capture":
            guard let policy=request.privacy else{return}
            let turn=Turn()
            Task { @MainActor in
                let outcome=await owner.capture(policy:policy,fresh:request.fresh==true,authorize:{ context in
                    guard channel.send(Reply(type:"revalidate",id:request.id,permitted:owner.permitted(),context:context)),
                          let grant=await channel.next(),grant.type=="grant",grant.id==request.id else{return false}
                    return grant.allowed==true
                },frame:{ frame in
                    defer { turn.end() }
                    return channel.send(Reply(type:"frame",id:request.id,permitted:owner.permitted(),frame:frame))
                })
                var reply=Reply(type:"sample",id:request.id,permitted:owner.permitted())
                switch outcome {
                case .taken(let sample): reply.sample=sample
                case .unchanged: reply.unchanged=true
                case .failed: reply.failed=true
                case .skipped: break
                }
                _=channel.send(reply)
                turn.end()
            }
            await turn.wait()
        default:return
        }
    }
}
