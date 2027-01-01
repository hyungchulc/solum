#import "include/SolumAXTrust.h"
#import <ApplicationServices/ApplicationServices.h>
#import <dlfcn.h>

// These are exported CFStringRef variables in HIServices starting with macOS 27.3.
// Resolve the variables, not their string values, even when built with an older SDK.
static CFStringRef symbol(const char *name) {
    CFStringRef const *address = dlsym(RTLD_DEFAULT, name);
    return address ? *address : NULL;
}

SolumAXTrust SolumAXCheck(NSString *bundleID) {
    if (!AXIsProcessTrusted()) return SolumAXTrustNone;
    if (@available(macOS 27.3, *)) {
        CFStringRef key = symbol("kAXTrustedCheckOptionTargetBundleIdentifier");
        CFStringRef all = symbol("kAXTrustedCheckTargetAllApplications");
        if (!key || !all) return SolumAXTrustUnknown;
        id target = bundleID.length ? bundleID : (__bridge NSString *)all;
        NSDictionary *options = @{(__bridge NSString *)key : target};
        if (!AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options)) return SolumAXTrustSome;
    }
    return SolumAXTrustAllowed;
}
