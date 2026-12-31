#import <AppKit/AppKit.h>
#include <stdbool.h>

// Called only after the exact link has passed the Rust allowlist and the
// focused native owner revalidates the workspace and one-use review.
bool solum_open_desktop_url(const char *value) {
    if (![NSThread isMainThread] || !NSApp || !NSApp.isActive || !value) return false;
    @autoreleasepool {
        NSString *text=[NSString stringWithUTF8String:value];
        NSURL *url=text ? [NSURL URLWithString:text] : nil;
        if (!url || ![@[@"http",@"https",@"mailto"] containsObject:url.scheme] || url.user || url.password) return false;
        if ([url.scheme isEqualToString:@"mailto"] && (url.query || url.fragment)) return false;
        return [[NSWorkspace sharedWorkspace] openURL:url];
    }
}

// The question before a file is saved or a link is opened. Runs no page, and Return alone says neither yes nor no.
bool solum_confirm_desktop_action(const char *title, const char *message, const char *cancel, const char *confirm) {
    if (![NSThread isMainThread] || !NSApp || !NSApp.isActive || NSApp.modalWindow || !title || !message || !cancel || !confirm) return false;
    @autoreleasepool {
        NSString *t=[NSString stringWithUTF8String:title],*m=[NSString stringWithUTF8String:message];
        NSString *c=[NSString stringWithUTF8String:cancel],*y=[NSString stringWithUTF8String:confirm];
        if (!t || !m || !c || !y || !t.length || !m.length || t.length>200 || m.length>2000 || c.length>80 || y.length>80) return false;
        NSAlert *alert=[[NSAlert alloc] init];
        alert.alertStyle=NSAlertStyleInformational;alert.messageText=t;alert.informativeText=m;
        NSButton *no=[alert addButtonWithTitle:c];no.keyEquivalent=@"\033";
        NSButton *yes=[alert addButtonWithTitle:y];yes.keyEquivalent=@"";
        return [alert runModal]==NSAlertSecondButtonReturn;
    }
}
