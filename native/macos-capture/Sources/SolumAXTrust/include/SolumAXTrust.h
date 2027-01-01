#import <Foundation/Foundation.h>

typedef NS_ENUM(int32_t, SolumAXTrust) {
    SolumAXTrustUnknown = -1,
    SolumAXTrustNone = 0,
    SolumAXTrustSome = 1,
    SolumAXTrustAllowed = 2,
};

/// With no bundle ID, "allowed" means all apps. "Some" never grants access to the requested target.
SolumAXTrust SolumAXCheck(NSString * _Nullable bundleID);
