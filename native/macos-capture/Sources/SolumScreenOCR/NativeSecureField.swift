import ApplicationServices
import Carbon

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
            return role == kAXSecureTextFieldSubrole || subrole == kAXSecureTextFieldSubrole ? .secure : .clear
        }
    }

    public static func read() -> NativeSecureFieldState {
        if IsSecureEventInputEnabled() { return .secure }
        let focus = AXIsProcessTrusted() ? focused() : nil
        // Read again: it can have been switched on while the app was asked.
        return classify(secureInput: IsSecureEventInputEnabled(), focus: focus)
    }

    private static func focused() -> Focus {
        let everything = AXUIElementCreateSystemWide()
        guard AXUIElementSetMessagingTimeout(everything, 0.15) == .success else { return .noAnswer }
        var found: CFTypeRef?
        switch AXUIElementCopyAttributeValue(everything, kAXFocusedUIElementAttribute as CFString, &found) {
        case .success: break
        // The app in front has no focused control, or does not take part in Accessibility.
        case .noValue, .attributeUnsupported, .notImplemented: return .nothing
        default: return .noAnswer
        }
        guard let found, CFGetTypeID(found) == AXUIElementGetTypeID() else { return .noAnswer }
        let element = unsafeBitCast(found, to: AXUIElement.self)
        guard AXUIElementSetMessagingTimeout(element, 0.15) == .success else { return .noAnswer }
        var answered = true
        func attribute(_ name: String) -> String? {
            var value: CFTypeRef?
            switch AXUIElementCopyAttributeValue(element, name as CFString, &value) {
            case .success: return value as? String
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
