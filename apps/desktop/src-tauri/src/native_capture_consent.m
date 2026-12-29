#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>

// Existing grants only. No system permission request or prompt. Actual helper
// separately preflights its own attribution before any source read.
bool solum_capture_permissions_ready(void) {
    return [NSThread isMainThread] && CGPreflightScreenCaptureAccess() && AXIsProcessTrusted();
}

// Called only by the private native capture review after an authenticated
// writer offer and verified native gesture. No TCC request, app activation,
// WebView IPC, saved setting, or actual capture. Never invoked in synthetic QA.
bool solum_capture_confirm_text_only(const char *title, const char *message, const char *cancel, const char *confirm) {
    if (![NSThread isMainThread] || !NSApp || !NSApp.isActive || NSApp.modalWindow || !title || !message || !cancel || !confirm) return false;
    @autoreleasepool {
        NSString *t=[NSString stringWithUTF8String:title],*m=[NSString stringWithUTF8String:message];
        NSString *c=[NSString stringWithUTF8String:cancel],*y=[NSString stringWithUTF8String:confirm];
        if (!t || !m || !c || !y || !t.length || !m.length || t.length>200 || m.length>2000 || c.length>80 || y.length>80) return false;
        NSAlert *alert=[[NSAlert alloc] init];
        alert.alertStyle=NSAlertStyleInformational;alert.messageText=t;alert.informativeText=m;
        NSButton *no=[alert addButtonWithTitle:c];no.keyEquivalent=@"\033";
        NSButton *yes=[alert addButtonWithTitle:y];yes.keyEquivalent=@""; // no accidental Return consent
        return [alert runModal]==NSAlertSecondButtonReturn;
    }
}
