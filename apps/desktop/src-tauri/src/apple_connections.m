// Narrow system authorization bridge. No item reads, writes, filesystem
// access, location acquisition, Apple Events, network, or subprocesses.
#import <Foundation/Foundation.h>
#import <Contacts/Contacts.h>
#import <EventKit/EventKit.h>
#import <CoreLocation/CoreLocation.h>
#import <stdatomic.h>
#import <limits.h>

enum { ContactsID = 0, CalendarID = 1, RemindersID = 2, LocationID = 3 };
static atomic_bool pending[4];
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
    if (service < 0 || service > 3) return 0;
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
        case LocationID: key = @"NSLocationUsageDescription"; break;
        default: return NO;
    }
    id value = [[NSBundle mainBundle] objectForInfoDictionaryKey:key];
    return [value isKindOfClass:[NSString class]] && [(NSString *)value length] > 0;
}

// Called only on main thread from one explicit user click. 1 = request started,
// 0 = existing status/no repeat, -1 = invalid service/thread, -2 = missing plist.
int solum_apple_request_permission(int service) {
    @autoreleasepool {
        if (![NSThread isMainThread] || service < 0 || service > 3) return -1;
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
        if (atomic_exchange(&checking[service], true)) return -3;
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
        atomic_store(&checking[service], false);
        return count;
    }
}
