import AppKit
import CoreAudio
import Foundation

/// Which programs have the microphone open, as Core Audio knows it. That needs no permission, and nothing is heard for it.
enum MicrophoneUse {
    /// A program that was asked for, or a helper of it: the same name with a dot and more behind it.
    static func belongs(_ program: String, to wanted: [String]) -> Bool {
        let name = program.lowercased()
        return wanted.contains { name == $0.lowercased() || name.hasPrefix($0.lowercased() + ".") }
    }

    /// Only names that were asked for leave this process. Nil where this macOS cannot tell.
    static func programs(of wanted: [String]) -> [String]? {
        guard #available(macOS 14.2, *) else { return nil }
        guard let all = everybody() else { return nil }
        var found: [String] = []
        for process in all where number(process, kAudioProcessPropertyIsRunningInput) == 1 {
            guard let name = bundle(of: process), belongs(name, to: wanted), !found.contains(name) else { continue }
            found.append(name)
        }
        return found
    }

    /// What macOS shows as the names of those apps, because the user can have excluded one by that. It is the name that the capture of the
    /// screen gives (`localizedName`), and for an app that does not run the one that the Finder shows.
    @MainActor
    static func names(of wanted: [String]) -> [String: String] {
        var found: [String: String] = [:]
        for program in wanted {
            let running = NSRunningApplication.runningApplications(withBundleIdentifier: program).first?.localizedName
            let place = running == nil ? NSWorkspace.shared.urlForApplication(withBundleIdentifier: program) : nil
            guard let name = running ?? place.map({ FileManager.default.displayName(atPath: $0.path) }), !name.isEmpty else { continue }
            found[program] = name
        }
        return found
    }

    private static func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    }

    @available(macOS 14.2, *)
    private static func everybody() -> [AudioObjectID]? {
        let system = AudioObjectID(kAudioObjectSystemObject)
        var place = address(kAudioHardwarePropertyProcessObjectList)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &place, 0, nil, &size) == noErr else { return nil }
        let one = MemoryLayout<AudioObjectID>.size
        guard size > 0 else { return [] }
        var list = [AudioObjectID](repeating: 0, count: Int(size) / one)
        guard AudioObjectGetPropertyData(system, &place, 0, nil, &size, &list) == noErr else { return nil }
        return Array(list.prefix(Int(size) / one))
    }

    private static func number(_ process: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
        var place = address(selector)
        var value: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectGetPropertyData(process, &place, 0, nil, &size, &value) == noErr else { return nil }
        return value
    }

    @available(macOS 14.2, *)
    private static func bundle(of process: AudioObjectID) -> String? {
        var place = address(kAudioProcessPropertyBundleID)
        var value: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(process, &place, 0, nil, &size, &value) == noErr, let value else { return nil }
        let name = value.takeRetainedValue() as String
        return name.isEmpty ? nil : name
    }
}
