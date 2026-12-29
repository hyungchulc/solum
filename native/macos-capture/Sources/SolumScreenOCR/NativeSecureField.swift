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
    // Unknown/custom role names are not evidence that no private field is
    // active. Keep the native authorization conservative until the real
    // package's accessibility canary establishes additional safe roles.
    private static let knownRoles:Set<String> = [
        "AXTextField","AXTextArea","AXComboBox","AXButton","AXCheckBox","AXRadioButton",
        "AXStaticText","AXWebArea","AXLink","AXMenuItem","AXTabGroup","AXTable","AXCell",
        "AXRow","AXOutline","AXList","AXScrollArea","AXGroup","AXSlider","AXPopUpButton",
        "AXMenuButton","AXToolbar","AXWindow","AXImage","AXSwitch","AXApplication"
    ]
    private static let knownSubroles:Set<String> = [
        "AXSearchField","AXStandardWindow","AXDialog","AXSystemDialog","AXFloatingWindow",
        "AXCloseButton","AXMinimizeButton","AXZoomButton","AXFullScreenButton","AXToolbarButton",
        "AXTableRow","AXOutlineRow","AXFileTextField","AXIncrementArrow","AXDecrementArrow",
        "AXIncrementPage","AXDecrementPage","AXSortButton","AXContentList","AXDefinitionList",
        "AXDescriptionList","AXToggle","AXSwitch"
    ]
    static func classify(role:String?,subrole:String?,secureInput:Bool,sameApp:Bool)->NativeSecureFieldState {
        if secureInput || role == kAXSecureTextFieldSubrole || subrole == kAXSecureTextFieldSubrole { return .secure }
        guard sameApp,let role,let subrole,knownRoles.contains(role),knownSubroles.contains(subrole) else { return .unknown }
        return .clear
    }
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
        return classify(role:role,subrole:subrole,secureInput:IsSecureEventInputEnabled(),
                        sameApp:NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier)
    }
}
