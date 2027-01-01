// These checks do not open an input, take a picture, or post a notification.
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Speech/Speech.h>
#import <UserNotifications/UserNotifications.h>

int solum_device_microphone(void) {
    switch ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]) {
        case AVAuthorizationStatusNotDetermined: return 0;
        case AVAuthorizationStatusRestricted: return 1;
        case AVAuthorizationStatusDenied: return 2;
        case AVAuthorizationStatusAuthorized: return 3;
        default: return -1;
    }
}

int solum_device_speech(void) {
    switch ([SFSpeechRecognizer authorizationStatus]) {
        case SFSpeechRecognizerAuthorizationStatusNotDetermined: return 0;
        case SFSpeechRecognizerAuthorizationStatusRestricted: return 1;
        case SFSpeechRecognizerAuthorizationStatusDenied: return 2;
        case SFSpeechRecognizerAuthorizationStatusAuthorized: return 3;
        default: return -1;
    }
}

int solum_device_screen(void) {
    // A negative preflight does not distinguish denial from a first request.
    return CGPreflightScreenCaptureAccess() ? 3 : 4;
}

int solum_device_notifications(void) {
    @autoreleasepool {
        if ([NSThread isMainThread]) return -1;
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        __block int state = -1;
        [[UNUserNotificationCenter currentNotificationCenter] getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            if (settings) {
                switch (settings.authorizationStatus) {
                    case UNAuthorizationStatusNotDetermined: state = 0; break;
                    case UNAuthorizationStatusDenied: state = 2; break;
                    case UNAuthorizationStatusAuthorized: state = 3; break;
                    case UNAuthorizationStatusProvisional: state = 5; break;
                    default: break;
                }
            }
            dispatch_semaphore_signal(ready);
        }];
        if (dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 750 * NSEC_PER_MSEC))) return -1;
        return state;
    }
}

int solum_device_action(int action) {
    @autoreleasepool {
        if (![NSThread isMainThread] || !NSApp.isActive || !NSApp.keyWindow) return -1;
        NSString *address;
        switch (action) {
            case 0: {
                id reason = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"];
                if (![reason isKindOfClass:[NSString class]] || ![reason length]) return -1;
                if (solum_device_microphone() == 0) {
                    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {}];
                }
                return 1;
            }
            case 1:
                [[UNUserNotificationCenter currentNotificationCenter]
                    requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge
                    completionHandler:^(BOOL granted, NSError *error) {}];
                return 1;
            case 2: {
                NSString *bundle = NSBundle.mainBundle.bundleIdentifier;
                if (!bundle.length) return -1;
                address = [@"x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=" stringByAppendingString:bundle];
                break;
            }
            case 3:
                address = @"x-apple.systempreferences:com.apple.preference.security?Privacy_Automation";
                break;
            case 4:
                if (!CGPreflightScreenCaptureAccess()) (void)CGRequestScreenCaptureAccess();
                return 1;
            default: return -1;
        }
        return [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:address]] ? 1 : -1;
    }
}
