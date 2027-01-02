import AppKit
import ApplicationServices
import Carbon
import SolumAXTrust

public enum NativeSecureFieldState: Equatable, Sendable {
    case clear, secure, unknown
    public var secureOrUnknown: Bool { self != .clear }
}

/// Asks for no permission, and never reads the value, the selection or the name of the focused control.
@MainActor
public enum NativeSecureFieldProbe {
    /// How the question for the focused control ended.
    enum Focus: Equatable { case control(role: String?, subrole: String?), nothing, noAnswer }

    /// `focus` is nil without the Accessibility permission. Then only secure event input counts, which is what macOS itself, Safari
    /// and the common browsers switch on for a password field.
    static func classify(secureInput: Bool, focus: Focus?) -> NativeSecureFieldState {
        if secureInput { return .secure }
        guard let focus else { return .clear }
        switch focus {
        case .nothing: return .clear
        case .noAnswer: return .unknown
        case .control(let role, let subrole):
            if role == kAXSecureTextFieldSubrole || subrole == kAXSecureTextFieldSubrole { return .secure }
            return role?.isEmpty == false ? .clear : .unknown
        }
    }

    struct App: Equatable {
        let pid: pid_t
        let bundleID: String?
    }

    public static func read() -> NativeSecureFieldState {
        read(secureInput: IsSecureEventInputEnabled, trust: SolumAXCheck, front: {
            NSWorkspace.shared.frontmostApplication.map { App(pid: $0.processIdentifier, bundleID: $0.bundleIdentifier) }
        }, focus: focused)
    }

    static func read(secureInput: () -> Bool, trust: (String?) -> SolumAXTrust,
                     front: () -> App?, focus: (pid_t) -> Focus) -> NativeSecureFieldState {
        if secureInput() { return .secure }
        let scope = trust(nil)
        if scope == .none { return classify(secureInput: secureInput(), focus: nil) }
        guard scope == .allowed || scope == .some, let app = front(), app.pid > 0 else { return .unknown }
        // Solum's own windows are web views. They switch on secure event input for a password field and may not answer in time
        // for any other, so their silence is not a password field.
        if app.bundleID == DisplayChooser.solumBundleID { return classify(secureInput: secureInput(), focus: nil) }
        guard trust(app.bundleID) == .allowed else { return .unknown }
        let answer = focus(app.pid)
        if secureInput() { return .secure }
        // A partial grant can leave the focused control invisible. Silence is not a clear field.
        guard front() == app, trust(app.bundleID) == .allowed,
              answer != .nothing || (scope == .allowed && trust(nil) == .allowed) else { return .unknown }
        return classify(secureInput: secureInput(), focus: answer)
    }

    private static func focused(_ pid: pid_t) -> Focus {
        let application = AXUIElementCreateApplication(pid)
        guard AXUIElementSetMessagingTimeout(application, 0.15) == .success else { return .noAnswer }
        var found: CFTypeRef?
        switch AXUIElementCopyAttributeValue(application, kAXFocusedUIElementAttribute as CFString, &found) {
        case .success: break
        case .noValue: return .nothing
        default: return .noAnswer
        }
        guard let found, CFGetTypeID(found) == AXUIElementGetTypeID() else { return .noAnswer }
        let element = unsafeBitCast(found, to: AXUIElement.self)
        var owner: pid_t = 0
        guard AXUIElementGetPid(element, &owner) == .success, owner == pid,
              AXUIElementSetMessagingTimeout(element, 0.15) == .success else { return .noAnswer }
        var answered = true
        func attribute(_ name: String) -> String? {
            var value: CFTypeRef?
            switch AXUIElementCopyAttributeValue(element, name as CFString, &value) {
            case .success:
                guard let text = value as? String else { answered = false; return nil }
                return text
            // Most controls have no subrole.
            case .noValue, .attributeUnsupported: return nil
            default: answered = false; return nil
            }
        }
        let role = attribute(kAXRoleAttribute), subrole = attribute(kAXSubroleAttribute)
        if role == kAXSecureTextFieldSubrole || subrole == kAXSecureTextFieldSubrole { return .control(role: role, subrole: subrole) }
        return answered ? .control(role: role, subrole: subrole) : .noAnswer
    }
}
