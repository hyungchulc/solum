#import <ServiceManagement/ServiceManagement.h>
#include <stdbool.h>

// Launch at login for this app itself (SMAppService.mainApp): no helper, no launch agent file.
// -1 when this macOS has no such service, else the raw SMAppServiceStatus.
int solum_login_item_status(void) {
    if (@available(macOS 13.0, *)) {
        @autoreleasepool { return (int)[SMAppService mainAppService].status; }
    }
    return -1;
}

// Only after the switch in Settings was pressed. The caller reads the status again.
bool solum_login_item_set(bool enabled) {
    if (@available(macOS 13.0, *)) {
        @autoreleasepool {
            SMAppService *app = [SMAppService mainAppService];
            return enabled ? [app registerAndReturnError:nil] : [app unregisterAndReturnError:nil];
        }
    }
    return false;
}
