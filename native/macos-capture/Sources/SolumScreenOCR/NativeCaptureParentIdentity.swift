import Foundation
import Darwin
import Security
import CaptureBuildPin

/// The team that this build was signed for, if any. Fixed at build time, never read from the environment or a message.
public struct CaptureBuildIdentity:Equatable,Sendable {
    public enum Profile:String,Sendable {case developerID="developer-id",appleDevelopment="apple-development"}
    public enum Role:String,Sendable {case host="dev.solum.app",runtime="dev.solum.app.capture-runtime",screen="dev.solum.app.capture-helper",meeting="dev.solum.app.meeting-helper"}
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

/// The same program lies in the app once for each of its two jobs, which can run at the same time. The screen service of macOS
/// (replayd) knows who asks it by the path of the file. Of two processes of one file it throws out the first, and it goes on
/// judging that file by the first one after it has ended, so that no later process of it gets a picture or a sound any more.
public enum CaptureHelper:String,CaseIterable,Sendable {
    case screen="solum-native-screen",meeting="solum-native-meeting"
    public init?(arguments:[String]) {
        switch arguments {
        case ["--owned-capture-v3"]:self = .screen
        case ["--meeting-v1"]:self = .meeting
        default:return nil
        }
    }
    var path:String {"/Contents/Resources/capture/bin/"+rawValue}
    var role:CaptureBuildIdentity.Role {self == .screen ? .screen : .meeting}
}

/// Where the programs of one app are. The helper works only as the child of solumd, which has to be the child of the app itself.
struct CaptureBundle:Equatable,Sendable {
    static let runtime="/Contents/Resources/runtime/bin/node"
    let app:String
    /// From the path of this very file, as the kernel gives it.
    init?(path:String,of helper:CaptureHelper) {
        guard path.hasPrefix("/"),path.hasSuffix(".app"+helper.path) else{return nil}
        app=String(path.dropLast(helper.path.count))
    }
    /// No other program of the bundle, and nothing outside of it.
    func holds(parent:String,grandparent:String)->Bool {
        let programs=app+"/Contents/MacOS/"
        guard parent==app+Self.runtime,grandparent.hasPrefix(programs) else{return false}
        let name=grandparent.dropFirst(programs.count)
        return !name.isEmpty && !name.contains("/")
    }
}

/// Who has started this helper. Without a signing team this proves the place of the files and the line of processes, not who made
/// them: a changed copy of the whole app could pass. macOS binds the permission to the signed app, so such a copy has none.
public final class NativeCaptureParentIdentity {
    private let parent:pid_t
    private init(parent:pid_t){self.parent=parent}

    private static func path(of pid:pid_t)->String? {
        var bytes=[CChar](repeating:0,count:4096)
        guard pid>1,proc_pidpath(pid,&bytes,UInt32(bytes.count))>0 else{return nil}
        return String(cString:bytes)
    }
    private static func parent(of pid:pid_t)->pid_t? {
        var info=proc_bsdinfo()
        let size=Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&info,size)==size,info.pbi_uid==geteuid() else{return nil}
        return pid_t(info.pbi_ppid)
    }
    private static func signed(_ pid:pid_t,_ role:CaptureBuildIdentity.Role,_ pin:CaptureBuildIdentity)->Bool {
        var requirement:SecRequirement?,code:SecCode?
        guard SecRequirementCreateWithString(pin.requirement(role) as CFString,[],&requirement)==errSecSuccess,let requirement,
              SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid as String:NSNumber(value:pid)] as CFDictionary,[],&code)==errSecSuccess,let code else{return false}
        // CSCommon.h kSecCSNoNetworkAccess is unavailable in some Swift imports.
        return SecCodeCheckValidity(code,SecCSFlags(rawValue:1 << 29),requirement)==errSecSuccess
    }

    /// Nothing about the screen is looked at before this has said yes.
    public static func verify(_ helper:CaptureHelper)->NativeCaptureParentIdentity? {
        let own=getpid(),parent=getppid()
        guard let ownPath=path(of:own),let bundle=CaptureBundle(path:ownPath,of:helper),
              let parentPath=path(of:parent),let app=Self.parent(of:parent),let appPath=path(of:app),
              bundle.holds(parent:parentPath,grandparent:appPath) else{return nil}
        // Only where the build has a team. It comes on top and replaces nothing.
        if let pin=CaptureBuildIdentity.compiled {
            guard signed(own,helper.role,pin),signed(parent,.runtime,pin),signed(app,.host,pin) else{return nil}
        }
        guard getppid()==parent else{return nil}
        return NativeCaptureParentIdentity(parent:parent)
    }
    /// solumd still lives. When it ends, macOS gives this process another parent.
    public func current()->Bool {getppid()==parent}
}
