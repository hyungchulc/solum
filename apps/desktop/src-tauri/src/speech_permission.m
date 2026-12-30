// Explicit owner-initiated Speech Recognition authorization only.
// No audio, recognition, microphone, file, provider, or TCC database access.
#import <AppKit/AppKit.h>
#import <Speech/Speech.h>
#include <stdatomic.h>
#include <stdbool.h>
static atomic_int latest = 0; // prompt/notDetermined
static atomic_bool pending = false;

static int solum_speech_status(SFSpeechRecognizerAuthorizationStatus status) {
    switch (status) {
        case SFSpeechRecognizerAuthorizationStatusAuthorized: return 3;
        case SFSpeechRecognizerAuthorizationStatusDenied: return 2;
        case SFSpeechRecognizerAuthorizationStatusRestricted: return 1;
        case SFSpeechRecognizerAuthorizationStatusNotDetermined: return 0;
        default: return -1;
    }
}

// Only invoked from the native main thread after the Rust window checks.
// A missing usage string or inactive application must not reach TCC.
int solum_request_speech_permission(void) {
    if (![NSThread isMainThread] || !NSApp.isActive || !NSApp.keyWindow) return -1;
    id reason = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSSpeechRecognitionUsageDescription"];
    if (![reason isKindOfClass:[NSString class]] || [reason length] == 0) return -1;
    int current = solum_speech_status([SFSpeechRecognizer authorizationStatus]);
    atomic_store(&latest, current);
    if (current != 0) return current;
    bool expected = false;
    if (!atomic_compare_exchange_strong(&pending, &expected, true)) return 0;
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus result) {
        atomic_store(&latest, solum_speech_status(result));
        atomic_store(&pending, false);
    }];
    return 0;
}

// Polling reads only this request's atomic result; no TCC call off main.
int solum_speech_permission_result(void) {
    return atomic_load(&latest);
}
