// Narrow system authorization bridge. No item reads, writes, filesystem
// access, location acquisition, sent Apple Events, network, or subprocesses.
#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <Photos/Photos.h>
#import <Contacts/Contacts.h>
#import <EventKit/EventKit.h>
#import <CoreLocation/CoreLocation.h>
#import <CoreServices/CoreServices.h>
#import <stdatomic.h>
#import <limits.h>

enum { ContactsID = 0, CalendarID = 1, RemindersID = 2, LocationID = 3, PhotosID = 4 };
static atomic_bool pending[5];
static atomic_bool checking[3];

@interface SolumLocationPermission : NSObject <CLLocationManagerDelegate>
@end
@implementation SolumLocationPermission
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
    if (manager.authorizationStatus != kCLAuthorizationStatusNotDetermined)
        atomic_store(&pending[LocationID], false);
}
@end

// The location manager/delegate live on the app's main run loop; no tracking.
static CLLocationManager *locationManager;
static SolumLocationPermission *locationDelegate;

int solum_apple_permission_status(int service) {
    @autoreleasepool {
        switch (service) {
            case ContactsID: return (int)[CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts];
            case CalendarID: return (int)[EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
            case RemindersID: return (int)[EKEventStore authorizationStatusForEntityType:EKEntityTypeReminder];
            case PhotosID:
                if (@available(macOS 11.0, *)) return (int)[PHPhotoLibrary authorizationStatusForAccessLevel:PHAccessLevelReadWrite];
                return -1;
            case LocationID:
                // Class status lookup is non-prompting and does not acquire a location.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
                return (int)[CLLocationManager authorizationStatus];
#pragma clang diagnostic pop
            default: return -1;
        }
    }
}
int solum_apple_permission_pending(int service) {
    if (service < 0 || service > PhotosID) return 0;
    // A location request has no completion block. Clear the pending flag only
    // once the native status is actually terminal, never infer a grant.
    if (service == LocationID && solum_apple_permission_status(service) != 0)
        atomic_store(&pending[service], false);
    return atomic_load(&pending[service]) ? 1 : 0;
}

static BOOL usageDescriptionPresent(int service) {
    NSString *key;
    switch (service) {
        case ContactsID: key = @"NSContactsUsageDescription"; break;
        case CalendarID:
            if (@available(macOS 14.0, *)) key = @"NSCalendarsFullAccessUsageDescription";
            else key = @"NSCalendarsUsageDescription";
            break;
        case RemindersID:
            if (@available(macOS 14.0, *)) key = @"NSRemindersFullAccessUsageDescription";
            else key = @"NSRemindersUsageDescription";
            break;
        case PhotosID: key = @"NSPhotoLibraryUsageDescription"; break;
        case LocationID: key = @"NSLocationWhenInUseUsageDescription"; break;
        default: return NO;
    }
    id value = [[NSBundle mainBundle] objectForInfoDictionaryKey:key];
    if (![value isKindOfClass:[NSString class]] || [(NSString *)value length] == 0) return NO;
    if (service == LocationID) {
        id legacy = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSLocationUsageDescription"];
        if (![legacy isKindOfClass:[NSString class]] || [(NSString *)legacy length] == 0) return NO;
    }
    return YES;
}

// Called only on main thread from one explicit user click. 1 = request started,
// 0 = existing status/no repeat, -1 = invalid service/thread, -2 = missing plist.
int solum_apple_request_permission(int service) {
    @autoreleasepool {
        if (![NSThread isMainThread] || service < 0 || service > PhotosID) return -1;
        if (!usageDescriptionPresent(service)) return -2;
        int status = solum_apple_permission_status(service);
        // Calendar write-only is not read permission: an explicit upgrade is allowed.
        if (status != 0 && !(service == CalendarID && status == 4)) return 0;
        if (atomic_exchange(&pending[service], true)) return 0;
        if (service == ContactsID) {
            CNContactStore *store = [CNContactStore new];
            [store requestAccessForEntityType:CNEntityTypeContacts completionHandler:^(BOOL granted, NSError *error) {
                (void)store; (void)granted; (void)error;
                atomic_store(&pending[ContactsID], false);
            }];
        } else if (service == CalendarID || service == RemindersID) {
            EKEventStore *store = [EKEventStore new];
            void (^done)(BOOL, NSError *) = ^(BOOL granted, NSError *error) {
                (void)store; (void)granted; (void)error;
                atomic_store(&pending[service], false);
            };
            if (@available(macOS 14.0, *)) {
                if (service == CalendarID) [store requestFullAccessToEventsWithCompletion:done];
                else [store requestFullAccessToRemindersWithCompletion:done];
            } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
                [store requestAccessToEntityType:service == CalendarID ? EKEntityTypeEvent : EKEntityTypeReminder completion:done];
#pragma clang diagnostic pop
            }
        } else if (service == PhotosID) {
            // Explicit permission only. Never access PHAsset or the photo library.
            if (@available(macOS 11.0, *)) {
                [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelReadWrite handler:^(PHAuthorizationStatus result) {
                    (void)result;
                    atomic_store(&pending[PhotosID], false);
                }];
            } else { atomic_store(&pending[PhotosID], false); return -1; }
        } else {
            locationManager = [CLLocationManager new];
            locationDelegate = [SolumLocationPermission new];
            locationManager.delegate = locationDelegate;
            [locationManager requestWhenInUseAuthorization];
        }
        return 1;
    }
}

// Explicit local verification only. Return the count of containers/calendars,
// never names, identifiers, contact/event/reminder items, or any location.
int solum_apple_verify_container_count(int service) {
    @autoreleasepool {
        int status = solum_apple_permission_status(service);
        if (service < ContactsID || service > RemindersID ||
            (status != 3 && !(service == ContactsID && status == 4))) return -1;
        if (atomic_load(&pending[service]) || atomic_exchange(&checking[service], true)) return -3;
        NSArray *containers = nil;
        if (service == ContactsID) {
            NSError *error = nil;
            CNContactStore *store = [CNContactStore new];
            containers = [store containersMatchingPredicate:nil error:&error];
            if (error != nil) { atomic_store(&checking[service], false); return -2; }
        } else if (service == CalendarID || service == RemindersID) {
            EKEventStore *store = [EKEventStore new];
            containers = [store calendarsForEntityType:service == CalendarID ? EKEntityTypeEvent : EKEntityTypeReminder];
        }
        int count = (containers == nil || containers.count > INT_MAX) ? -2 : (int)containers.count;
        // A permission change during a container/list check is not a verified
        // result. Never return contents or a count under a different grant.
        if (solum_apple_permission_status(service) != status || atomic_load(&pending[service])) count = -1;
        atomic_store(&checking[service], false);
        return count;
    }
}

// Explicit settings navigation only. Static OS URLs; no arbitrary URL, data
// access, Automation event, application launch other than System Settings.
int solum_apple_open_permission_settings(int service) {
    @autoreleasepool {
        if (![NSThread isMainThread]) return -1;
        NSString *pane;
        switch (service) {
            case ContactsID: pane = @"Privacy_Contacts"; break;
            case CalendarID: pane = @"Privacy_Calendars"; break;
            case RemindersID: pane = @"Privacy_Reminders"; break;
            case LocationID: pane = @"Privacy_LocationServices"; break;
            case PhotosID: pane = @"Privacy_Photos"; break;
            default: return -1;
        }
        NSString *address = [@"x-apple.systempreferences:com.apple.preference.security?" stringByAppendingString:pane];
        if ([[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:address]]) return 1;
        return [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy"]] ? 1 : -1;
    }
}


// Only the fixed targets below may receive this permission check. No event is sent.
static int readPermission(NSString *bundle, atomic_bool *runningCheck, bool ask) {
    @autoreleasepool {
        if (@available(macOS 10.14, *)) {
            if (atomic_exchange(runningCheck, true)) return -1;
            NSArray<NSRunningApplication *> *running = [NSRunningApplication runningApplicationsWithBundleIdentifier:bundle];
            if (running.count != 1 || running.firstObject.terminated) {
                atomic_store(runningCheck, false);
                return running.count == 0 ? 1 : -1;
            }
            // An exact local PID avoids an arbitrary target or auto-launch.
            pid_t pid = running.firstObject.processIdentifier;
            AEAddressDesc address = {typeNull, NULL};
            if (pid <= 0 || AECreateDesc(typeKernelProcessID, &pid, sizeof(pid), &address) != noErr) {
                atomic_store(runningCheck, false);
                return -1;
            }
            OSStatus status = AEDeterminePermissionToAutomateTarget(&address, kAECoreSuite, kAEGetData, ask);
            AEDisposeDesc(&address);
            // If the target exited or changed during the observation, discard it.
            NSRunningApplication *current = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
            BOOL same = current && !current.terminated && [current.bundleIdentifier isEqualToString:bundle];
            atomic_store(runningCheck, false);
            if (!same || status == procNotFound) return 1;
            if (status == noErr) return 2;
            if (status == errAEEventWouldRequireUserConsent) return 3;
            if (status == errAEEventNotPermitted) return 4;
        }
        return -1;
    }
}
static atomic_bool mailPreflightRunning, notesPreflightRunning;
static int mailReadPermission(bool ask) {
    return readPermission(@"com.apple.mail", &mailPreflightRunning, ask);
}
static int notesReadPermission(bool ask) {
    return readPermission(@"com.apple.Notes", &notesPreflightRunning, ask);
}

int solum_apple_mail_read_preflight(void) { return mailReadPermission(false); }
int solum_apple_notes_read_preflight(void) { return notesReadPermission(false); }

static int askReadPermission(int (*permission)(bool)) {
    @autoreleasepool {
        id reason = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSAppleEventsUsageDescription"];
        if (![reason isKindOfClass:[NSString class]] || ![reason length]) return -1;
        return permission(true);
    }
}
int solum_apple_ask_mail(void) { return askReadPermission(mailReadPermission); }
int solum_apple_ask_notes(void) { return askReadPermission(notesReadPermission); }
