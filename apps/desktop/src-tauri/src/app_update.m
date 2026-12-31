#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <stdbool.h>
#include <stddef.h>

// For app_update.rs, which decides what these answers mean. Each reads, and none changes anything.

// Who has signed the app that runs, when its code is as it was signed. False for a build that nobody has signed, or signed only ad hoc.
bool solum_update_team(char *out, size_t size) {
    @autoreleasepool {
        SecCodeRef code = NULL;
        SecStaticCodeRef file = NULL;
        CFDictionaryRef info = NULL;
        bool found = false;
        if (SecCodeCopySelf(kSecCSDefaultFlags, &code) == errSecSuccess
            && SecCodeCheckValidity(code, kSecCSDefaultFlags, NULL) == errSecSuccess
            && SecCodeCopyStaticCode(code, kSecCSDefaultFlags, &file) == errSecSuccess
            && SecCodeCopySigningInformation(file, kSecCSSigningInformation, &info) == errSecSuccess) {
            id team = [(__bridge NSDictionary *)info objectForKey:(__bridge NSString *)kSecCodeInfoTeamIdentifier];
            found = [team isKindOfClass:[NSString class]]
                && [(NSString *)team getCString:out maxLength:size encoding:NSASCIIStringEncoding];
        }
        if (info) CFRelease(info);
        if (file) CFRelease(file);
        if (code) CFRelease(code);
        return found;
    }
}

// Whether every file of the app at `path`, and all code in it, is as it was signed, and the signature is what `requirement` says.
bool solum_update_signed(const char *path, const char *requirement) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:YES relativeToURL:nil];
        NSString *text = [NSString stringWithUTF8String:requirement];
        if (!url || !text) return false;
        SecStaticCodeRef code = NULL;
        SecRequirementRef wanted = NULL;
        SecCSFlags flags = kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate | kSecCSRestrictSymlinks;
        bool right = SecStaticCodeCreateWithPath((__bridge CFURLRef)url, kSecCSDefaultFlags, &code) == errSecSuccess
            && SecRequirementCreateWithString((__bridge CFStringRef)text, kSecCSDefaultFlags, &wanted) == errSecSuccess
            && SecStaticCodeCheckValidity(code, flags, wanted) == errSecSuccess;
        if (wanted) CFRelease(wanted);
        if (code) CFRelease(code);
        return right;
    }
}

// The version of macOS, such as "14.6.1".
bool solum_update_system(char *out, size_t size) {
    @autoreleasepool {
        NSOperatingSystemVersion version = [[NSProcessInfo processInfo] operatingSystemVersion];
        NSString *text = [NSString stringWithFormat:@"%ld.%ld.%ld", (long)version.majorVersion, (long)version.minorVersion, (long)version.patchVersion];
        return [text getCString:out maxLength:size encoding:NSASCIIStringEncoding];
    }
}
