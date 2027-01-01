// Explicit owner-initiated Microphone authorization only.
// Status reads and the request itself use AVFoundation; it opens no stream and keeps no sound.
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#include <stdatomic.h>
#include <stdbool.h>

// 0 not determined, 1 restricted, 2 denied, 3 authorized, -1 unavailable.
static atomic_int latest = 0;
static atomic_bool pending = false;

int solum_microphone_status(void) {
    switch ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]) {
        case AVAuthorizationStatusAuthorized: return 3;
        case AVAuthorizationStatusDenied: return 2;
        case AVAuthorizationStatusRestricted: return 1;
        case AVAuthorizationStatusNotDetermined: return 0;
        default: return -1;
    }
}

// Only invoked from the native main thread after the Rust window checks. The user may be in another
// app, as with Quick write and its shortcut, so Solum does not have to be active for this.
// A missing usage string must not reach TCC.
int solum_request_microphone_permission(void) {
    if (![NSThread isMainThread]) return -1;
    id reason = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"];
    if (![reason isKindOfClass:[NSString class]] || [reason length] == 0) return -1;
    int current = solum_microphone_status();
    atomic_store(&latest, current);
    if (current != 0) return current;
    bool expected = false;
    if (!atomic_compare_exchange_strong(&pending, &expected, true)) return 0;
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
        (void)granted;
        atomic_store(&latest, solum_microphone_status());
        atomic_store(&pending, false);
    }];
    return 0;
}

// Polling reads only this request's atomic result; no TCC call off main.
int solum_microphone_permission_result(void) {
    return atomic_load(&latest);
}
