#import <AppKit/AppKit.h>
#include <stdbool.h>
#include <stdint.h>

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

@interface SolumTimelineCover : NSBox
@end
@implementation SolumTimelineCover
@end

// As `Page` in native_timeline.rs.
enum { kPageCovered, kPageUnseen, kPageSeen };

// WKWebView can still have the last composited frame when its window comes back on screen. Until the new generation has
// painted, it lies behind a cover in the colour of the window, or is not drawn at all where the screen behind it has to
// stay as it is. There the clicks go to that screen too.
bool solum_timeline_page(void *value, int state) {
    if (![NSThread isMainThread] || !value || state < kPageCovered || state > kPageSeen) return false;
    NSWindow *window = (__bridge NSWindow *)value;
    NSView *content = window.contentView;
    if (!content) return false;
    // A clear window that says it is opaque is black, and its shadow would fall on the screen behind it.
    BOOL clear = window.backgroundColor.alphaComponent < 1;
    window.opaque = !clear;
    window.hasShadow = !clear;
    window.ignoresMouseEvents = state == kPageUnseen;
    SolumTimelineCover *shield = nil;
    for (NSView *view in content.subviews) {
        if ([view isKindOfClass:SolumTimelineCover.class]) shield = (SolumTimelineCover *)view;
        else view.alphaValue = state == kPageUnseen ? 0 : 1;
    }
    if (state != kPageCovered) { [shield removeFromSuperview]; return true; }
    if (!shield) {
        shield = [[SolumTimelineCover alloc] initWithFrame:content.bounds];
        shield.boxType = NSBoxCustom;
        shield.titlePosition = NSNoTitle;
        shield.transparent = NO;
        shield.borderWidth = 0;
        shield.cornerRadius = 0;
        shield.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [content addSubview:shield positioned:NSWindowAbove relativeTo:nil];
    }
    shield.fillColor = [window.backgroundColor colorWithAlphaComponent:1];
    return true;
}

void solum_watch_timeline_privacy(void (*clear)(void)) {
    NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
    NSOperationQueue *main = NSOperationQueue.mainQueue;
    for (NSNotificationName name in @[NSWorkspaceScreensDidSleepNotification, NSWorkspaceWillSleepNotification,
                                       NSWorkspaceSessionDidResignActiveNotification]) {
        [center addObserverForName:name object:nil queue:main usingBlock:^(NSNotification *note) {
            (void)note;
            clear();
        }];
    }
    [NSDistributedNotificationCenter.defaultCenter addObserverForName:@"com.apple.screenIsLocked"
        object:nil queue:main usingBlock:^(NSNotification *note) {
            (void)note;
            clear();
        }];
}

// The Dock is hidden while the Timeline fills the screen (#956), as Reprise does. The options
// belong to this app alone, are in effect only while Solum is active, and go with the process
// if it ends. What was there before is remembered in Rust and given back as it was.
uint64_t solum_presentation_options(void) {
    if (![NSThread isMainThread] || !NSApp) return 0;
    return (uint64_t)NSApp.presentationOptions;
}

bool solum_set_presentation_options(uint64_t options) {
    if (![NSThread isMainThread] || !NSApp) return false;
    NSApplicationPresentationOptions value = (NSApplicationPresentationOptions)options;
    if (NSApp.presentationOptions != value) NSApp.presentationOptions = value;
    return NSApp.presentationOptions == value;
}

bool solum_app_is_active(void) {
    if (![NSThread isMainThread] || !NSApp) return false;
    return NSApp.isActive;
}

// Solum coming forward or going behind another app, or a system dialog taking its activity.
// Delivered on the main queue, so the Rust side may read the window and set the options.
void solum_watch_timeline_activation(void (*changed)(bool active)) {
    NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
    NSOperationQueue *main = [NSOperationQueue mainQueue];
    [center addObserverForName:NSApplicationDidBecomeActiveNotification object:nil queue:main
                    usingBlock:^(NSNotification *note) {
        (void)note;
        changed(true);
    }];
    [center addObserverForName:NSApplicationDidResignActiveNotification object:nil queue:main
                    usingBlock:^(NSNotification *note) {
        (void)note;
        changed(false);
    }];
}
