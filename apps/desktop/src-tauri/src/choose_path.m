#import <AppKit/AppKit.h>
#include <stdbool.h>

// Shows the window of the system for a folder, or for a file too, on the window that asks. `done` hears once what was
// picked, or NULL. When this returns false, nothing was shown and `done` is never called.
bool solum_choose_path(void *value, const char *start, bool files, void *context, void (*done)(void *, const char *)) {
    if (![NSThread isMainThread] || !value || !start || !done || !NSApp || NSApp.modalWindow) return false;
    @autoreleasepool {
        NSWindow *window = (__bridge NSWindow *)value;
        if (window.attachedSheet) return false;
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        panel.canChooseDirectories = YES;
        panel.canChooseFiles = files;
        panel.canCreateDirectories = YES;
        panel.allowsMultipleSelection = NO;
        // Without a folder there, it begins where it was the last time.
        NSString *from = [NSString stringWithUTF8String:start];
        if ([from hasPrefix:@"/"]) panel.directoryURL = [NSURL fileURLWithPath:from isDirectory:YES];
        [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse answer) {
            done(context, answer == NSModalResponseOK ? panel.URL.path.UTF8String : NULL);
        }];
        return true;
    }
}
