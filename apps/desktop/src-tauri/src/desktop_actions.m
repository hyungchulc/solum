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

/// How long macOS may take to leave full screen. Later it was left by the user, who then wants the window.
static const NSTimeInterval kLeavingFullScreen = 5;

// Closes a window that stays in memory. In full screen it is alone on a screen of its own, and hidden there it would leave
// that screen behind, black and empty. So it leaves full screen first.
void solum_hide_window(void *value) {
    if (![NSThread isMainThread] || !value) return;
    @autoreleasepool {
        NSWindow *window = (__bridge NSWindow *)value;
        if (!(window.styleMask & NSWindowStyleMaskFullScreen)) { [window orderOut:nil]; return; }
        NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
        NSDate *asked = [NSDate date];
        __block id left = [center addObserverForName:NSWindowDidExitFullScreenNotification object:window queue:nil
                                          usingBlock:^(NSNotification *note) {
            (void)note;
            if (left) { [center removeObserver:left]; left = nil; }
            if (-asked.timeIntervalSinceNow > kLeavingFullScreen) return;
            dispatch_async(dispatch_get_main_queue(), ^{ [window orderOut:nil]; });
        }];
        dispatch_async(dispatch_get_main_queue(), ^{ [window toggleFullScreen:nil]; });
    }
}
