import Foundation

private struct Request: Decodable {
    let type:String
    let id:Int
    let privacy:NativeWirePolicy?
    let allowed:Bool?
}
private struct Reply: Encodable {
    let type:String
    let id:Int
    let permitted:Bool
    var context:NativeWireContext? = nil
    var sample:NativeWireSample? = nil
}
private final class Channel: @unchecked Sendable {
    private var buffered=Data()
    private let queue=DispatchQueue(label:"solum.owned-capture.input")
    private let limit=128*1024
    func next() async -> Request? {
        await withCheckedContinuation { continuation in
            queue.async {
                while true {
                    if let newline=self.buffered.firstIndex(of:10) {
                        let line=self.buffered.prefix(upTo:newline)
                        self.buffered.removeSubrange(...newline)
                        continuation.resume(returning:try? JSONDecoder().decode(Request.self,from:line));return
                    }
                    guard let chunk=try? FileHandle.standardInput.read(upToCount:4096), !chunk.isEmpty,
                          self.buffered.count+chunk.count<=self.limit else { continuation.resume(returning:nil);return }
                    self.buffered.append(chunk)
                }
            }
        }
    }
    func send(_ reply:Reply) -> Bool {
        guard let bytes=try? JSONEncoder().encode(reply),bytes.count<=7*1024*1024 else{return false}
        do { try FileHandle.standardOutput.write(contentsOf:bytes+Data([10]));return true }catch{return false}
    }
}

/// Only the inherited private pipe speaks this fixed protocol. No listener, arbitrary commands, paths or raw pixel output.
@MainActor
public func runOwnedCaptureProtocol(_ owner:NativeOwnedCapture) async {
    let channel=Channel()
    var lastID=0
    while let request=await channel.next() {
        guard request.id>lastID else{return};lastID=request.id
        switch request.type {
        case "status":
            guard channel.send(Reply(type:"status",id:request.id,permitted:owner.permitted())) else{return}
        case "prepare":
            guard let policy=request.privacy else{return}
            let context=await owner.prepare(policy:policy)
            guard channel.send(Reply(type:"prepared",id:request.id,permitted:owner.permitted(),context:context)) else{return}
        case "capture":
            guard let policy=request.privacy else{return}
            let sample=await owner.capture(policy:policy,authorize:{ context in
                guard channel.send(Reply(type:"revalidate",id:request.id,permitted:owner.permitted(),context:context)),
                      let grant=await channel.next(),grant.type=="grant",grant.id==request.id,grant.allowed==true else{return false}
                return true
            })
            guard channel.send(Reply(type:"sample",id:request.id,permitted:owner.permitted(),sample:sample)) else{return}
        default:return
        }
    }
}
