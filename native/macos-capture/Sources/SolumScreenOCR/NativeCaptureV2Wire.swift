import Foundation
import Darwin

/// Deliberately flat, bounded ASCII envelope. Payloads are separately bounded,
/// canonical Base64 UTF-8 JSON typed values. No duplicate keys, escaped envelope
/// strings, floats, null, nested envelope values or ambiguous numeric encoding.
private let captureV2WireLimit = 10*1024*1024
private let captureV2ContextLimit = 64*1024
private let captureV2SampleLimit = 7*1024*1024
internal enum CaptureV2Value:Equatable,Sendable {
    case text(String),number(UInt64),flag(Bool)
    var json:Any {switch self{case .text(let value):return value;case .number(let value):return value;case .flag(let value):return value}}
}
internal struct CaptureV2Packet:Equatable,Sendable {
    let fields:[String:CaptureV2Value]
    subscript(key:String)->CaptureV2Value?{fields[key]}
    func text(_ key:String)->String?{if case .text(let value)=fields[key]{return value};return nil}
    func number(_ key:String)->UInt64?{if case .number(let value)=fields[key]{return value};return nil}
    func flag(_ key:String)->Bool?{if case .flag(let value)=fields[key]{return value};return nil}
    func exact(_ keys:[String])->Bool{Set(fields.keys)==Set(keys)}
    var type:String?{text("type")}
    var versionOK:Bool{number("version")==2}
    func encoded()->Data?{try? JSONSerialization.data(withJSONObject:fields.mapValues(\.json),options:[.sortedKeys,.withoutEscapingSlashes])}

    static func decode(_ data:Data)->Self? {
        guard !data.isEmpty,data.count<=captureV2WireLimit else{return nil}
        let bytes=Array(data);var i=0,fields:[String:CaptureV2Value]=[:]
        func ws(){while i<bytes.count,[9,13,32].contains(bytes[i]){i+=1}}
        func take(_ c:UInt8)->Bool{ws();guard i<bytes.count,bytes[i]==c else{return false};i+=1;return true}
        func alphaNum(_ c:UInt8)->Bool{(48...57).contains(c)||(65...90).contains(c)||(97...122).contains(c)||c==45||c==95}
        func string(payloadLimit:Int?=nil)->String?{
            guard take(34)else{return nil};let start=i
            let maximum = payloadLimit.map{(($0+2)/3)*4} ?? 128
            while i<bytes.count,i-start<maximum {
                let c=bytes[i]
                guard alphaNum(c) || (payloadLimit != nil && (c==43||c==47||c==61)) else{break}
                i+=1
            }
            guard i>start,i<bytes.count,bytes[i]==34 else{return nil}
            let value=String(decoding:bytes[start..<i],as:UTF8.self);i+=1;return value
        }
        func token(_ expected:[UInt8])->Bool{guard i+expected.count<=bytes.count,Array(bytes[i..<i+expected.count])==expected else{return false};i+=expected.count;return true}
        func value(payloadLimit:Int?)->CaptureV2Value? {
            ws();guard i<bytes.count else{return nil}
            if bytes[i]==34{return string(payloadLimit:payloadLimit).map(CaptureV2Value.text)}
            if token([116,114,117,101]){return .flag(true)} // true
            if token([102,97,108,115,101]){return .flag(false)} // false
            let start=i
            while i<bytes.count,(48...57).contains(bytes[i]),i-start<16{i+=1}
            guard i>start,(i-start==1||bytes[start] != 48),let n=UInt64(String(decoding:bytes[start..<i],as:UTF8.self)),n<=9_007_199_254_740_991 else{return nil}
            return .number(n)
        }
        guard take(123)else{return nil}
        while true {
            guard fields.count<16,let key=string(),fields[key]==nil,take(58),let item=value(payloadLimit:key=="sampleBase64" ? captureV2SampleLimit : ["policyBase64","contextBase64"].contains(key) ? captureV2ContextLimit : nil)else{return nil}
            fields[key]=item
            if take(125){ws();return i==bytes.count ? Self(fields:fields):nil}
            guard take(44)else{return nil}
        }
    }
}

/// One inherited anonymous connected stream. Absolute monotonic deadlines cover
/// the ENTIRE packet, including partial reads/writes, not each individual byte.
/// EOF/HUP/error/revocation fail closed. SIGPIPE never terminates another process.
internal final class CaptureV2Channel: @unchecked Sendable {
    // Exactly one owner performs operations serially; receiveAsync suspends
    // that owner while the worker reads. No concurrent read/write/close.
    private let inputQueue=DispatchQueue(label:"solum.capture-v2.input")
    private let fd:Int32
    private let timeout:TimeInterval
    private var buffer=Data()
    private var closed=false
    private let limit=captureV2WireLimit
    init?(fd:Int32,timeout:TimeInterval=15) {
        guard timeout.isFinite,timeout>0,timeout<=15 else{return nil}
        var noSignal:Int32=1
        guard setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&noSignal,socklen_t(MemoryLayout<Int32>.size))==0 else{return nil}
        self.fd=fd;self.timeout=timeout
    }
    deinit{closeOwned()}
    func closeOwned(){if !closed{closed=true;_ = Darwin.shutdown(fd,SHUT_RDWR);_ = Darwin.close(fd)}}
    private func wait(_ event:Int16,until:TimeInterval)->Bool {
        while !closed {
            let left=until-ProcessInfo.processInfo.systemUptime
            guard left>0 else{return false}
            var ready=pollfd(fd:fd,events:event,revents:0)
            let result=Darwin.poll(&ready,1,Int32(max(1,ceil(left*1000))))
            if result<0&&errno==EINTR{continue}
            guard result==1,ready.revents & Int16(POLLERR|POLLHUP|POLLNVAL)==0 else{return false}
            return ready.revents & event != 0
        }
        return false
    }
    func connected()->Bool {
        var state=pollfd(fd:fd,events:0,revents:0)
        return !closed&&Darwin.poll(&state,1,0)>=0&&state.revents & Int16(POLLERR|POLLHUP|POLLNVAL)==0
    }
    func receiveAsync() async -> CaptureV2Packet? {
        await withCheckedContinuation { continuation in
            inputQueue.async { continuation.resume(returning:self.receive()) }
        }
    }
    func receive()->CaptureV2Packet? {
        let until=ProcessInfo.processInfo.systemUptime+timeout
        while !closed {
            if let newline=buffer.firstIndex(of:10) {
                guard newline<=limit,buffer.count==newline+1,connected()else{return nil}
                let packet=CaptureV2Packet.decode(buffer.prefix(upTo:newline));buffer.removeAll(keepingCapacity:true);return packet
            }
            guard buffer.count<=limit,wait(Int16(POLLIN),until:until)else{return nil}
            var bytes=[UInt8](repeating:0,count:4096)
            let count=bytes.withUnsafeMutableBytes{Darwin.recv(fd,$0.baseAddress,$0.count,MSG_DONTWAIT)}
            if count<0&&(errno==EINTR||errno==EAGAIN||errno==EWOULDBLOCK){continue}
            guard count>0,buffer.count+count<=limit+1 else{return nil}
            buffer.append(contentsOf:bytes.prefix(count))
        }
        return nil
    }
    func send(_ packet:CaptureV2Packet)->Bool {
        guard let encoded=packet.encoded(),encoded.count<=limit else{return false}
        return sendRaw(encoded+Data([10]))
    }
    // Internal seam only: synthetic socket tests exercise malformed raw input.
    func sendRaw(_ bytes:Data)->Bool {
        let until=ProcessInfo.processInfo.systemUptime+timeout
        var offset=0
        while offset<bytes.count {
            guard wait(Int16(POLLOUT),until:until)else{return false}
            let count=bytes.withUnsafeBytes{Darwin.send(fd,$0.baseAddress!.advanced(by:offset),bytes.count-offset,MSG_DONTWAIT)}
            if count<0&&(errno==EINTR||errno==EAGAIN||errno==EWOULDBLOCK){continue}
            guard count>0 else{return false};offset+=count
        }
        return true
    }
}

/// Only a synthetic test adapter can currently supply a context/complete
/// operation. It has no payload, OS API, capture or metadata acquisition.
internal struct CaptureV2Fixture {
    let prepare:()->String?
    let finish:()->Bool
}

@MainActor
internal func runCaptureV2Wire(channel:CaptureV2Channel,authority:NativeCaptureSessionAuthority,fixture:CaptureV2Fixture?=nil,makeOwner:((@escaping @MainActor () -> Bool) -> any NativeCaptureProtocolOwner)?=nil) async {
    defer {authority.revoke();channel.closeOwned()}
    func reply(_ type:String,_ extra:[String:CaptureV2Value]=[:])->Bool{
        channel.send(CaptureV2Packet(fields:["type":.text(type),"version":.number(2)].merging(extra){_,new in new}))
    }
    let common=["type","version","session","workspace","generation","policy","id"]
    guard let nonce=authority.hello(),reply("hello",["helperNonce":.text(nonce)]),let admit=await channel.receiveAsync(),
          admit.versionOK,admit.type=="admit",admit.exact(["type","version","helperNonce","hostNonce","workspace","generation","policy","explicitConsent"]),
          let helperNonce=admit.text("helperNonce"),let hostNonce=admit.text("hostNonce"),let workspace=admit.text("workspace"),let generation=admit.text("generation"),let policy=admit.text("policy"),
          let explicit=admit.flag("explicitConsent"),let receipt=authority.admit(helperNonce:helperNonce,hostNonce:hostNonce,binding:CaptureSessionBinding(workspace:workspace,generation:generation,policy:policy),explicitConsent:explicit),
          reply("admitted",["session":.text(receipt.session),"workspace":.text(workspace),"generation":.text(generation),"policy":.text(policy)]) else{return}
    func bound(_ packet:CaptureV2Packet)->Bool {
        channel.connected()&&packet.versionOK&&packet.text("session")==receipt.session&&packet.text("workspace")==workspace&&packet.text("generation")==generation&&packet.text("policy")==policy&&authority.authorized(receipt)
    }
    var last:UInt64=0
    // Construct a real owner only after an authenticated, explicitly consented
    // admission. Production supplies only the real signed-parent source.
    var currentAcquisition:CaptureAcquisitionChallenge?
    guard channel.connected(),authority.authorized(receipt) else{return}
    let owner=makeOwner?({
        guard channel.connected(),authority.authorized(receipt) else{return false}
        return currentAcquisition.map{authority.permitsAcquisition(receipt,challenge:$0)} ?? true
    })
    var typedPreparation:(id:UInt64,policy:NativeWirePolicy,context:String)?
    var typedCompleted=false

    while let packet=await channel.receiveAsync() {
        guard bound(packet),let id=packet.number("id"),id>last,(!typedCompleted || packet.type=="revoke") else{return};last=id
        switch packet.type {
        case "status":
            guard packet.exact(common),reply("status",["id":.number(id),"available":.flag(fixture != nil || (owner?.permitted() == true))])else{return}
        case "revoke":
            guard packet.exact(common)else{return};return
        case "prepare":
            if let owner {
                guard packet.exact(common+["policyBase64"]),typedPreparation==nil,let encoded=packet.text("policyBase64"),
                      let p=CaptureV2Payload.policy(encoded,matching:policy),bound(packet),owner.permitted(),
                      let context=await owner.prepare(policy:p),bound(packet),owner.permitted(),
                      let digest=CaptureV2Payload.contextDigest(context),let body=CaptureV2Payload.context(context),
                      authority.prepare(receipt,id:id,context:digest) else{return}
                typedPreparation=(id,p,digest)
                guard reply("prepared",["id":.number(id),"context":.text(digest),"contextBase64":.text(body)])else{return}
                continue
            }
            guard packet.exact(common)else{return}
            // Production must stay dormant until a native owner factory is wired.
            guard let fixture else{_=reply("unavailable",["id":.number(id)]);return}
            guard let context=fixture.prepare(),authority.prepare(receipt,id:id,context:context),reply("prepared",["id":.number(id),"context":.text(context)])else{return}
        case "capture":
            if let owner {
                guard packet.exact(common+["preparedID","context"]),let prepared=typedPreparation,
                      packet.number("preparedID")==prepared.id,packet.text("context")==prepared.context,
                      bound(packet),owner.permitted() else{return}
                typedPreparation=nil
                var acquisition:CaptureAcquisitionChallenge?
                let sample=await owner.capture(policy:prepared.policy,authorize:{ context in
                    // This callback runs only inside the pre-pixel check, after
                    // re-reading the exact source and secure-field state.
                    guard acquisition==nil,bound(packet),owner.permitted(),
                          CaptureV2Payload.contextDigest(context)==prepared.context,
                          let body=CaptureV2Payload.context(context),
                          let challenge=authority.challenge(receipt,preparedID:prepared.id,id:id,context:prepared.context),
                          reply("challenge",["id":.number(id),"session":.text(receipt.session),"nonce":.text(challenge.nonce),"context":.text(prepared.context),"contextBase64":.text(body)]),
                          let grant=await channel.receiveAsync(),grant.type=="grant",grant.exact(common+["nonce","context","allowed"]),bound(grant),grant.number("id")==id,
                          grant.text("nonce")==challenge.nonce,grant.text("context")==prepared.context,let allowed=grant.flag("allowed"),
                          authority.grant(receipt,challenge:challenge,allowed:allowed),channel.connected(),
                          authority.permitsAcquisition(receipt,challenge:challenge),owner.permitted(),channel.connected() else{return false}
                    acquisition=challenge;currentAcquisition=challenge
                    return true
                })
                guard let challenge=acquisition,let sample,bound(packet),owner.permitted(),
                      CaptureV2Payload.contextDigest(sample.context)==prepared.context,
                      let body=CaptureV2Payload.sample(sample),authority.finish(receipt,challenge:challenge),
                      reply("completed",["id":.number(id),"session":.text(receipt.session),"context":.text(prepared.context),"sampleBase64":.text(body)])else{return}
                // One acquisition per typed session; retain the stream long
                // enough for the peer to read the terminal frame. Only revoke
                // or peer close is accepted after completion.
                currentAcquisition=nil
                typedCompleted=true
                continue
            }
            guard let fixture,packet.exact(common+["preparedID","context"]),let prepared=packet.number("preparedID"),let context=packet.text("context"),
                  let challenge=authority.challenge(receipt,preparedID:prepared,id:id,context:context),
                  reply("challenge",["id":.number(id),"session":.text(receipt.session),"nonce":.text(challenge.nonce),"context":.text(context)]),
                  let grant=await channel.receiveAsync(),grant.type=="grant",grant.exact(common+["nonce","context","allowed"]),bound(grant),grant.number("id")==id,
                  grant.text("nonce")==challenge.nonce,grant.text("context")==context,let allowed=grant.flag("allowed"),
                  authority.grant(receipt,challenge:challenge,allowed:allowed),channel.connected(),authority.permitsAcquisition(receipt,challenge:challenge),
                  channel.connected(),fixture.finish(),channel.connected(),authority.finish(receipt,challenge:challenge),reply("completed",["id":.number(id)])else{return}
        default:return
        }
    }
}

/// Production entry: direct signed parent + private fd3 admission is required
/// before constructing the real owner. No ambient flag or fixture. Availability
/// only checks existing permissions; prepare is sent only after the native
/// host obtains independent writer admission, and pixels require its fresh grant.
@MainActor
public func runOwnedCaptureV2(parent:NativeCaptureParentIdentity) async {
    guard parent.current(),let channel=CaptureV2Channel(fd:NativeCaptureParentIdentity.inheritedFD)else{return}
    await runCaptureV2Wire(channel:channel,authority:NativeCaptureSessionAuthority(parent:parent,channelCurrent:{channel.connected()}),makeOwner:{ current in makeMacCaptureV2Owner(currentAuthority:current) })
}

#if DEBUG
import Security

/// Debug-only SPI reachable solely from the separate, never-staged fixture
/// executable. No injectable owner or real source; this supplies invented
/// metadata/text and never touches the screen, AX, TCC or user files.
@MainActor private final class SyntheticTypedV2Owner: NativeCaptureProtocolOwner {
    private let context=NativeWireContext(ScreenCaptureContext(
        activeApp:CaptureApp(name:"Fixture 한글 🧪",bundleID:"example.fixture"),
        windowTitle:"A / B \"quote\"\nline",windowIdentity:"1:2:3",displayID:42,
        visibleApps:[CaptureApp(name:"Fixture 한글 🧪",bundleID:"example.fixture")],
        visibleNotificationApps:[],visibleWindowTitles:["A / B \"quote\"\nline"],
        hasCompleteSourceInventory:true),secure:false)
    private var prepared=false
    private let current:@MainActor ()->Bool
    private let changedBeforeGrant:Bool
    init(current:@escaping @MainActor ()->Bool,changedBeforeGrant:Bool){self.current=current;self.changedBeforeGrant=changedBeforeGrant}
    func permitted()->Bool{current()}
    func prepare(policy:NativeWirePolicy) async -> NativeWireContext?{
        prepared=policy.enabled&&policy.skipSecureFields&&current()
        return prepared ? context : nil
    }
    func capture(policy:NativeWirePolicy,authorize:@MainActor (NativeWireContext) async -> Bool) async -> NativeWireSample?{
        guard prepared,policy.enabled,policy.skipSecureFields,current()else{return nil}
        prepared=false
        // Deliberately changed synthetic window identity before the pre-pixel
        // grant; the real v2 protocol must reject it without a sample.
        if changedBeforeGrant{
            let changed=NativeWireContext(ScreenCaptureContext(activeApp:CaptureApp(name:"Fixture changed",bundleID:"example.fixture"),
                windowTitle:"Changed fixture",windowIdentity:"other:1",displayID:42,visibleApps:[CaptureApp(name:"Fixture changed",bundleID:"example.fixture")],
                visibleNotificationApps:[],visibleWindowTitles:["Changed fixture"],hasCompleteSourceInventory:true),secure:false)
            _=await authorize(changed);return nil
        }
        guard await authorize(context),current()else{return nil}
        let time=ISO8601DateFormatter();time.formatOptions=[.withInternetDateTime,.withFractionalSeconds];time.timeZone=TimeZone(secondsFromGMT:0)
        return NativeWireSample(context:context,text:"Synthetic nightjar fixture 예산안",capturedAt:time.string(from:Date()))
    }
}
@_spi(SyntheticCaptureTests) @MainActor
public func runSyntheticCaptureV2(changedBeforeGrant:Bool=false) async {
    guard let channel=CaptureV2Channel(fd:3)else{return}
    let authority=NativeCaptureSessionAuthority(verified:{channel.connected()},clock:{ProcessInfo.processInfo.systemUptime},random:{
        var bytes=[UInt8](repeating:0,count:32)
        guard SecRandomCopyBytes(kSecRandomDefault,bytes.count,&bytes)==errSecSuccess else{return nil}
        return bytes.map{String(format:"%02x",$0)}.joined()
    })
    await runCaptureV2Wire(channel:channel,authority:authority,makeOwner:{SyntheticTypedV2Owner(current:$0,changedBeforeGrant:changedBeforeGrant)})
}
#endif
