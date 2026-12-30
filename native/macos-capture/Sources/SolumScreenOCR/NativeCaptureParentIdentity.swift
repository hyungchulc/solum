import Foundation
import Darwin
import Security
import CaptureBuildPin

/// This is a build-time policy, never a runtime environment or a message field.
public struct CaptureBuildIdentity:Equatable,Sendable {
    public enum Profile:String,Sendable {case developerID="developer-id",appleDevelopment="apple-development"}
    public enum Role:String,Sendable {case host="dev.solum.app",helper="dev.solum.app.capture-helper"}
    public let team:String
    public let profile:Profile
    init?(team:String,profile:Profile) {
        guard team.utf8.count==10,team.utf8.allSatisfy({(65...90).contains($0)||(48...57).contains($0)})else{return nil}
        self.team=team;self.profile=profile
    }
    public static var compiled:Self? {
        guard let rawTeam=solum_capture_build_team(),let rawProfile=solum_capture_build_profile(),let profile=Profile(rawValue:String(cString:rawProfile))else{return nil}
        return Self(team:String(cString:rawTeam),profile:profile)
    }
    func requirement(_ role:Role)->String {
        let base="anchor apple generic and identifier \"\(role.rawValue)\" and certificate leaf[subject.OU] = \"\(team)\""
        switch profile {
        case .developerID:return base+" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
        case .appleDevelopment:return base+" and certificate 1[field.1.2.840.113635.100.6.2.1] exists and certificate leaf[field.1.2.840.113635.100.6.1.2] exists and certificate leaf[field.1.2.840.113635.100.6.1.12] exists and !(certificate leaf[field.1.2.840.113635.100.6.1.13] exists)"
        }
    }
}

/// The only possible production owner is the signed, direct native app parent.
/// The previously dormant Node stdio transport does NOT prove this identity.
/// A retained socket is necessary but not sufficient: host must verify its own
/// retained child, fresh session receipt and explicit recording consent too.
public final class NativeCaptureParentIdentity {
    public static let inheritedFD:Int32=3
    private let fd:Int32
    private let peer:Data
    private let parentPID:pid_t
    private let selfCode:SecCode
    private let parentCode:SecCode
    private let appPath:URL
    private let helperPath:URL
    private let hostRequirement:SecRequirement
    private let helperRequirement:SecRequirement
    // CSCommon.h kSecCSNoNetworkAccess is unavailable in some Swift imports.
    // SecStaticCode.h: all architectures, nested, strict, restrict symlinks, single-threaded.
    private static let dynamicFlags=SecCSFlags(rawValue:1 << 29)
    private static let staticFlags=SecCSFlags(rawValue:(1 << 29)|(1 << 0)|(1 << 3)|(1 << 4)|(1 << 7)|(1 << 12))

    private static func peerIdentity(_ fd:Int32)->(Data,pid_t)? {
        var kind:Int32=0,kindLen=socklen_t(MemoryLayout<Int32>.size)
        guard getsockopt(fd,SOL_SOCKET,SO_TYPE,&kind,&kindLen)==0,kind==SOCK_STREAM else{return nil}
        // No filesystem listener or externally connected endpoint: both ends
        // must be anonymous connected AF_UNIX socketpair endpoints.
        var local=sockaddr_un(),remote=sockaddr_un()
        var localLen=socklen_t(MemoryLayout<sockaddr_un>.size),remoteLen=localLen
        guard withUnsafeMutablePointer(to:&local,{ptr in ptr.withMemoryRebound(to:sockaddr.self,capacity:1){getsockname(fd,$0,&localLen)}})==0,
              withUnsafeMutablePointer(to:&remote,{ptr in ptr.withMemoryRebound(to:sockaddr.self,capacity:1){getpeername(fd,$0,&remoteLen)}})==0,
              local.sun_family==sa_family_t(AF_UNIX),remote.sun_family==sa_family_t(AF_UNIX),local.sun_path.0==0,remote.sun_path.0==0 else{return nil}
        var uid:uid_t=0,gid:gid_t=0
        guard getpeereid(fd,&uid,&gid)==0,uid==geteuid(),gid==getegid() else{return nil}
        var token=audit_token_t(),length=socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd,SOL_LOCAL,LOCAL_PEERTOKEN,&token,&length)==0,length==MemoryLayout<audit_token_t>.size else{return nil}
        let pid=audit_token_to_pid(token)
        guard pid>1,pid==getppid() else{return nil}
        return (withUnsafeBytes(of:&token){Data($0)},pid)
    }
    private static func requirement(_ pin:CaptureBuildIdentity,_ role:CaptureBuildIdentity.Role)->SecRequirement? {
        var requirement:SecRequirement?
        guard SecRequirementCreateWithString(pin.requirement(role) as CFString,[],&requirement)==errSecSuccess else{return nil}
        return requirement
    }
    private static func staticCode(_ code:SecCode)->SecStaticCode? {
        var staticCode:SecStaticCode?
        guard SecCodeCopyStaticCode(code,[],&staticCode)==errSecSuccess else{return nil}
        return staticCode
    }
    private static func path(_ code:SecStaticCode)->URL? {
        var url:CFURL?
        guard SecCodeCopyPath(code,[],&url)==errSecSuccess,let url else{return nil}
        return url as URL
    }
    private static func canonical(_ url:URL)->Bool {url.isFileURL&&url.standardizedFileURL.path==url.path&&url.resolvingSymlinksInPath().path==url.path}
    private static func appURL(for host:URL)->URL? {
        let root:URL
        if host.pathExtension=="app" { root=host }
        else {
            let bin=host.deletingLastPathComponent(),contents=bin.deletingLastPathComponent()
            guard bin.lastPathComponent=="MacOS",contents.lastPathComponent=="Contents" else{return nil}
            root=contents.deletingLastPathComponent()
        }
        guard root.pathExtension=="app",canonical(root)else{return nil}
        return root
    }
    private init?(fd:Int32,pin:CaptureBuildIdentity) {
        guard let (peer,pid)=Self.peerIdentity(fd),let hostReq=Self.requirement(pin,.host),let helperReq=Self.requirement(pin,.helper)else{return nil}
        var own:SecCode?,parent:SecCode?
        guard SecCodeCopySelf([], &own)==errSecSuccess,let own,
              SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributeAudit as String:peer] as CFDictionary,[],&parent)==errSecSuccess,let parent,
              SecCodeCheckValidity(own,Self.dynamicFlags,helperReq)==errSecSuccess,
              SecCodeCheckValidity(parent,Self.dynamicFlags,hostReq)==errSecSuccess,
              let ownStatic=Self.staticCode(own),let parentStatic=Self.staticCode(parent),let ownURL=Self.path(ownStatic),let parentURL=Self.path(parentStatic),
              Self.canonical(ownURL),Self.canonical(parentURL),let appURL=Self.appURL(for:parentURL),
              ownURL.path==appURL.appendingPathComponent("Contents/Helpers/solum-native-capture").path else{return nil}
        var outer:SecStaticCode?
        guard SecStaticCodeCreateWithPath(appURL as CFURL,[],&outer)==errSecSuccess,let outer,
              SecStaticCodeCheckValidity(outer,Self.staticFlags,hostReq)==errSecSuccess,
              SecStaticCodeCheckValidity(ownStatic,Self.staticFlags,helperReq)==errSecSuccess else{return nil}
        self.fd=fd;self.peer=peer;self.parentPID=pid;self.selfCode=own;self.parentCode=parent;self.appPath=appURL;self.helperPath=ownURL
        self.hostRequirement=hostReq;self.helperRequirement=helperReq
        guard current() else{return nil}
    }
    /// No pin, no owned direct parent, no signed exact app, no authority.
    public static func verifyInherited() -> NativeCaptureParentIdentity? {
        guard let pin=CaptureBuildIdentity.compiled else{return nil}
        return Self(fd:inheritedFD,pin:pin)
    }
    /// Recheck kernel peer token (including PID generation), actual direct parent
    /// and live signing validity, before any future permission/metadata/pixels.
    private static func verifyStatic(_ path:URL,_ requirement:SecRequirement)->Bool {
        // New static object each time rather than relying on cached validation.
        var code:SecStaticCode?
        guard SecStaticCodeCreateWithPath(path as CFURL,[],&code)==errSecSuccess,let code else{return false}
        return SecStaticCodeCheckValidity(code,staticFlags,requirement)==errSecSuccess
    }
    public func current()->Bool {
        guard let (current,pid)=Self.peerIdentity(fd),current==peer,pid==parentPID,
              SecCodeCheckValidity(selfCode,Self.dynamicFlags,helperRequirement)==errSecSuccess,
              SecCodeCheckValidity(parentCode,Self.dynamicFlags,hostRequirement)==errSecSuccess,
              Self.canonical(appPath),Self.canonical(helperPath),
              Self.verifyStatic(appPath,hostRequirement),Self.verifyStatic(helperPath,helperRequirement),
              let (after,afterPID)=Self.peerIdentity(fd),after==peer,afterPID==parentPID else{return false}
        return true
    }
}
