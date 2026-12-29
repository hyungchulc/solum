import Foundation
import Security
import CryptoKit

/// Wire values are bounded lowercase SHA-256-sized hex tokens. The trusted
/// host independently hashes the exact workspace, generation and canonical
/// privacy bytes; the helper must hash its decoded policy/context before using
/// the state machine. Never insert a raw workspace path/title in this receipt.
public struct CaptureSessionBinding:Equatable,Sendable {
    public let workspace:String
    public let generation:String
    public let policy:String
    public init(workspace:String,generation:String,policy:String){self.workspace=workspace;self.generation=generation;self.policy=policy}
}
public struct CaptureSessionReceipt:Equatable,Sendable {
    public let session:String
    public let binding:CaptureSessionBinding
}
public struct CaptureAcquisitionChallenge:Equatable,Sendable {
    public let session:String
    public let requestID:UInt64
    public let nonce:String
    public let context:String
}

/// Inert helper-side admission contract. No IO, capture, permission request,
/// app/window inspection or WebView endpoint. The future native host must verify
/// the retained child and same-stream challenge before sending consent; the
/// helper must use its actual verified peer closure, not accept a wire boolean as
/// peer identity. Every operation is serial, exact, and monotonically ordered.
@MainActor
public final class NativeCaptureSessionAuthority {
    private let verified:()->Bool
    private let clock:()->TimeInterval
    private let random:()->String?
    private var pending:(nonce:String,time:TimeInterval)?
    private var receipt:CaptureSessionReceipt?
    private var lastID:UInt64=0
    private var prepared:(requestID:UInt64,context:String,time:TimeInterval)?
    private var acquisition:(challenge:CaptureAcquisitionChallenge,time:TimeInterval,granted:Bool)?
    private var revoked=false
    private var lastTime:TimeInterval = -.infinity
    private let freshness:TimeInterval=15

    /// The production executable is still inert. A trusted host can construct
    /// this only after its same-stream mutual live code verification exists.
    public convenience init(parent:NativeCaptureParentIdentity) {
        self.init(parent:parent,channelCurrent:{true})
    }
    internal convenience init(parent:NativeCaptureParentIdentity,channelCurrent:@escaping ()->Bool) {
        self.init(verified:{channelCurrent()&&parent.current()&&channelCurrent()},clock:{ProcessInfo.processInfo.systemUptime},random:Self.nonce)
    }
    // Internal deterministic clock/nonce/identity seam; tests use invented values.
    init(verified:@escaping ()->Bool,clock:@escaping ()->TimeInterval,random:@escaping ()->String?) {
        self.verified=verified;self.clock=clock;self.random=random
    }
    nonisolated static func valid(_ value:String)->Bool {value.utf8.count==64 && value.utf8.allSatisfy{(48...57).contains($0)||(97...102).contains($0)}}
    private static func nonce()->String? {
        var bytes=[UInt8](repeating:0,count:32)
        guard SecRandomCopyBytes(kSecRandomDefault,bytes.count,&bytes)==errSecSuccess else{return nil}
        return bytes.map{String(format:"%02x",$0)}.joined()
    }
    private static func digest(_ values:[String])->String {
        // All variable fields are fixed 64 lowercase hexadecimal characters.
        // Explicit NUL separators and a domain prevent ambiguity/reuse.
        SHA256.hash(data:Data(values.joined(separator:"\0").utf8)).map{String(format:"%02x",$0)}.joined()
    }
    private func now()->TimeInterval? {
        guard !revoked,verified() else{revoke();return nil}
        let time=clock()
        guard time.isFinite,time>=0,time>=lastTime else{revoke();return nil}
        lastTime=time;return time
    }
    private func fresh(_ time:TimeInterval,_ start:TimeInterval)->Bool {time>=start&&time-start<=freshness}
    /// One ephemeral helper nonce, issued only after identity verification.
    public func hello()->String? {
        guard let time=now(),pending==nil,receipt==nil,let challenge=random(),Self.valid(challenge) else{revoke();return nil}
        pending=(challenge,time);return challenge
    }
    /// Host supplies its independently fresh nonce and the exact binding ONLY
    /// after a real native direct user opt-in. The boolean is not a renderer or
    /// daemon credential; it has meaning solely on the mutually verified stream.
    public func admit(helperNonce:String,hostNonce:String,binding:CaptureSessionBinding,explicitConsent:Bool)->CaptureSessionReceipt? {
        guard let time=now(),let pending,receipt==nil,fresh(time,pending.time),helperNonce==pending.nonce,
              Self.valid(hostNonce),hostNonce != helperNonce,[binding.workspace,binding.generation,binding.policy].allSatisfy(Self.valid),explicitConsent else{revoke();return nil}
        self.pending=nil
        let receipt=CaptureSessionReceipt(session:Self.digest(["solum-capture-session-v2",helperNonce,hostNonce,binding.workspace,binding.generation,binding.policy]),binding:binding)
        self.receipt=receipt;return receipt
    }
    private func check(_ requested:CaptureSessionReceipt)->TimeInterval? {
        guard let time=now(),let receipt,receipt==requested else{revoke();return nil}
        return time
    }
    /// Before *any* metadata or TCC preflight the host must have an admit
    /// receipt. For subsequent operation bind the exact policy and context hash.
    public func authorized(_ requested:CaptureSessionReceipt)->Bool {check(requested) != nil}
    public func prepare(_ requested:CaptureSessionReceipt,id:UInt64,context:String)->Bool {
        guard let time=check(requested),id>lastID,id<=9_007_199_254_740_991,prepared==nil,acquisition==nil,Self.valid(context)else{revoke();return false}
        lastID=id;prepared=(id,context,time);return true
    }
    /// Revalidation immediately before the single native acquisition must match
    /// the prepared digest exactly and introduce a fresh child challenge.
    public func challenge(_ requested:CaptureSessionReceipt,preparedID:UInt64,id:UInt64,context:String)->CaptureAcquisitionChallenge? {
        guard let time=check(requested),let prepared,preparedID==prepared.requestID,id>lastID,id<=9_007_199_254_740_991,context==prepared.context,
              fresh(time,prepared.time),acquisition==nil,let nonce=random(),Self.valid(nonce) else{revoke();return nil}
        self.prepared=nil;lastID=id
        let challenge=CaptureAcquisitionChallenge(session:requested.session,requestID:id,nonce:nonce,context:context)
        acquisition=(challenge,time,false);return challenge
    }
    /// One-use explicit grant from the verified host after daemon writer ticket
    /// revalidation, before selecting pixels. A denial or replay terminates the
    /// session; no retry, automatic re-arm, or reuse of an old acquisition ID.
    public func grant(_ requested:CaptureSessionReceipt,challenge:CaptureAcquisitionChallenge,allowed:Bool)->Bool {
        guard let time=check(requested),let a=acquisition,!a.granted,a.challenge==challenge,fresh(time,a.time),allowed else{revoke();return false}
        acquisition=(a.challenge,time,true);return true
    }
    /// Current live identity and exact grant must remain valid on both sides of
    /// capture/OCR. Only the final call consumes the one-use grant and releases
    /// a sample; the daemon still owns and validates its separate writer ticket.
    public func permitsAcquisition(_ requested:CaptureSessionReceipt,challenge:CaptureAcquisitionChallenge)->Bool {
        guard let time=check(requested),let a=acquisition,a.granted,a.challenge==challenge,fresh(time,a.time)else{revoke();return false}
        return true
    }
    public func finish(_ requested:CaptureSessionReceipt,challenge:CaptureAcquisitionChallenge)->Bool {
        guard permitsAcquisition(requested,challenge:challenge)else{return false}
        acquisition=nil;return true
    }
    public func revoke(){revoked=true;pending=nil;receipt=nil;prepared=nil;acquisition=nil}
}
