// One position for one press of the user (#490). It never watches or follows, asks for no permission,
// looks up no name of a place, writes nothing and logs nothing.
#import <Foundation/Foundation.h>
#import <CoreLocation/CoreLocation.h>
#include <stdbool.h>

// The same as RawPosition in position.rs.
typedef struct { double latitude, longitude, accuracy, at; int full; } SolumPosition;
enum { Looking = 0, Found = 1, NotFound = 2, Refused = 3 };

@interface SolumLocationOnce : NSObject <CLLocationManagerDelegate>
@end

// The manager and its delegate live only on the main thread. The rest is read by the thread that waits.
static CLLocationManager *manager;
static SolumLocationOnce *delegate;
static int outcome = Looking;
static SolumPosition found;

static void settle(CLLocationManager *asked, int result, SolumPosition position) {
    @synchronized ([SolumLocationOnce class]) {
        // One that was given up can still answer.
        if (asked != manager || outcome != Looking) return;
        found = position;
        outcome = result;
    }
}

static int fullAccuracy(CLLocationManager *asked) {
    if (@available(macOS 11.0, *)) return asked.accuracyAuthorization == CLAccuracyAuthorizationFullAccuracy ? 1 : 0;
    return 1;
}

@implementation SolumLocationOnce
- (void)locationManager:(CLLocationManager *)asked didUpdateLocations:(NSArray<CLLocation *> *)locations {
    SolumPosition position = {0};
    CLLocation *last = locations.lastObject;
    if (last == nil) { settle(asked, NotFound, position); return; }
    position.latitude = last.coordinate.latitude;
    position.longitude = last.coordinate.longitude;
    position.accuracy = last.horizontalAccuracy;
    position.at = last.timestamp.timeIntervalSince1970;
    position.full = fullAccuracy(asked);
    settle(asked, Found, position);
}
- (void)locationManager:(CLLocationManager *)asked didFailWithError:(NSError *)error {
    SolumPosition none = {0};
    BOOL refused = [error.domain isEqualToString:kCLErrorDomain] && error.code == kCLErrorDenied;
    settle(asked, refused ? Refused : NotFound, none);
}
@end

// For the whole Mac. Apple asks not to call this on the main thread.
int solum_location_services_on(void) {
    @autoreleasepool { return [CLLocationManager locationServicesEnabled] ? 1 : 0; }
}

// Whether macOS gives this app the exact position. Makes a manager, which asks the user nothing. Main thread only.
int solum_location_full(void) {
    @autoreleasepool {
        if (![NSThread isMainThread]) return -1;
        return fullAccuracy([CLLocationManager new]);
    }
}

// Main thread only. Ends the one before, if it is still there.
void solum_location_stop(void) {
    @autoreleasepool {
        if (![NSThread isMainThread]) return;
        CLLocationManager *before = manager;
        before.delegate = nil;
        [before stopUpdatingLocation];
        @synchronized ([SolumLocationOnce class]) {
            manager = nil;
            delegate = nil;
            outcome = Looking;
            found = (SolumPosition){0};
        }
    }
}

// Main thread only, after Rust has seen that macOS allows it. 1 = it is looking, -1 = it cannot.
int solum_location_start(int exact) {
    @autoreleasepool {
        if (![NSThread isMainThread]) return -1;
        id reason = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSLocationUsageDescription"];
        if (![reason isKindOfClass:[NSString class]] || [(NSString *)reason length] == 0) return -1;
        solum_location_stop();
        if (@available(macOS 10.14, *)) {
            CLLocationManager *asked = [CLLocationManager new];
            SolumLocationOnce *listener = [SolumLocationOnce new];
            asked.desiredAccuracy = exact ? kCLLocationAccuracyNearestTenMeters : kCLLocationAccuracyKilometer;
            if (@available(macOS 11.0, *)) {
                if (!exact) asked.desiredAccuracy = kCLLocationAccuracyReduced;
            }
            @synchronized ([SolumLocationOnce class]) {
                manager = asked;
                delegate = listener;
            }
            asked.delegate = listener;
            // One answer or one failure, and then it ends by itself.
            [asked requestLocation];
            return 1;
        }
        return -1;
    }
}

// Any thread. Only copies what the delegate has written.
int solum_location_result(SolumPosition *position) {
    @synchronized ([SolumLocationOnce class]) {
        if (outcome == Found && position != NULL) *position = found;
        return outcome;
    }
}
