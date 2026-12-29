import AppKit
import ApplicationServices
import Carbon

public enum NativeSecureFieldState: Equatable, Sendable {
    case clear, secure, unknown
    public var secureOrUnknown: Bool { self != .clear }
}

/// No permission request and never reads the value, selection, or contents of the focused control.
@MainActor
public enum NativeSecureFieldProbe {
    public static func read() -> NativeSecureFieldState {
        if IsSecureEventInputEnabled() { return .secure }
        guard AXIsProcessTrusted(), let application = NSWorkspace.shared.frontmostApplication else { return .unknown }
        let app = AXUIElementCreateApplication(application.processIdentifier)
        guard AXUIElementSetMessagingTimeout(app, 0.15) == .success else { return .unknown }
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return .unknown }
        let element = unsafeBitCast(focused, to: AXUIElement.self)
        guard AXUIElementSetMessagingTimeout(element, 0.15) == .success else { return .unknown }
        func attribute(_ name: String) -> String? {
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success,
                  let result = value as? String, !result.isEmpty else { return nil }
            return result
        }
        let role = attribute(kAXRoleAttribute), subrole = attribute(kAXSubroleAttribute)
        // A clear secure role or subrole is enough to reject even if the other query failed.
        if role == kAXSecureTextFieldSubrole || subrole == kAXSecureTextFieldSubrole || IsSecureEventInputEnabled() { return .secure }
        guard role != nil, subrole != nil, NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier else { return .unknown }
        return .clear
    }
}
