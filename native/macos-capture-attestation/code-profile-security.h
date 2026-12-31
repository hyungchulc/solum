// Security.framework adapter, used only after the appropriate exact pinned
// certificate/role requirement has successfully passed Sec*CodeCheckValidity.
#ifndef SOLUM_CAPTURE_CODE_PROFILE_SECURITY
#define SOLUM_CAPTURE_CODE_PROFILE_SECURITY
#include <Security/Security.h>
#include <CoreFoundation/CoreFoundation.h>
#include "code-profile-policy.h"
#include <limits.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(SOLUM_CD_ADHOC==kSecCodeSignatureAdhoc,"Apple flag mismatch");
_Static_assert(SOLUM_CD_LIBRARY==kSecCodeSignatureLibraryValidation,"Apple flag mismatch");
_Static_assert(SOLUM_CD_RUNTIME==kSecCodeSignatureRuntime,"Apple flag mismatch");
_Static_assert(SOLUM_STATUS_VALID==kSecCodeStatusValid,"Apple flag mismatch");
_Static_assert(SOLUM_STATUS_DEBUGGED==kSecCodeStatusDebugged,"Apple flag mismatch");

static inline bool solum_code_profile_static(SecStaticCodeRef code,bool node) {
    CFDictionaryRef info=NULL;int64_t flags=0,count=0,known=0;bool ok=false;
    // EntitlementsDict is requirement information, not merely certificates.
    if(!code||SecCodeCopySigningInformation(code,kSecCSSigningInformation|kSecCSRequirementInformation,&info)!=errSecSuccess||!info)goto done;
    CFTypeRef f=CFDictionaryGetValue(info,kSecCodeInfoFlags);
    if(!f||CFGetTypeID(f)!=CFNumberGetTypeID()||!CFNumberGetValue((CFNumberRef)f,kCFNumberSInt64Type,&flags)||
       flags<0||flags>UINT32_MAX)goto done;
    // The requirement that was checked before has bound this identifier to the pinned certificate.
    CFTypeRef name=CFDictionaryGetValue(info,kSecCodeInfoIdentifier);
    bool app=!node&&name&&CFGetTypeID(name)==CFStringGetTypeID()&&CFEqual(name,CFSTR(SOLUM_APP_IDENTIFIER));
    CFTypeRef ent=CFDictionaryGetValue(info,kSecCodeInfoEntitlementsDict);
    if(ent){
        if(CFGetTypeID(ent)!=CFDictionaryGetTypeID())goto done;
        count=CFDictionaryGetCount((CFDictionaryRef)ent);
        if(node)known=CFDictionaryGetValue((CFDictionaryRef)ent,CFSTR("com.apple.security.cs.allow-jit"))==kCFBooleanTrue;
        for(int64_t i=0;app&&i<SOLUM_APP_ENTITLEMENTS;i++){
            CFStringRef key=CFStringCreateWithCString(NULL,solum_app_entitlements[i],kCFStringEncodingASCII);
            if(key&&CFDictionaryGetValue((CFDictionaryRef)ent,key)==kCFBooleanTrue)known++;
            if(key)CFRelease(key);
        }
    }
    ok=solum_code_profile_policy((uint32_t)flags,node?SOLUM_CODE_NODE:app?SOLUM_CODE_APP:SOLUM_CODE_ORDINARY,count,known);
done:
    if(info)CFRelease(info);
    return ok;
}
static inline bool solum_code_profile_live(SecCodeRef code) {
    CFDictionaryRef info=NULL;int64_t status=0;bool ok=false;
    if(!code||SecCodeCopySigningInformation(code,kSecCSDynamicInformation,&info)!=errSecSuccess||!info)goto done;
    CFTypeRef f=CFDictionaryGetValue(info,kSecCodeInfoStatus);
    if(!f||CFGetTypeID(f)!=CFNumberGetTypeID()||!CFNumberGetValue((CFNumberRef)f,kCFNumberSInt64Type,&status)||
       status<0||status>UINT32_MAX)goto done;
    ok=solum_live_code_policy((uint32_t)status);
done:
    if(info)CFRelease(info);
    return ok;
}
// Dynamic status and on-disk CodeDirectory/entitlements are distinct checks.
// The public API's status flags prove valid/not debugged, not a standalone
// runtime-library-validation query. An actual signed loading canary is still
// required before enabling the N-API loader.
static inline bool solum_code_profile_path(SecStaticCodeRef code,const char *expected,const char *alternate) {
    CFURLRef url=NULL;char path[PATH_MAX],resolved[PATH_MAX];bool ok=false;
    if(code&&expected&&SecCodeCopyPath(code,kSecCSDefaultFlags,&url)==errSecSuccess&&url&&
       CFURLGetFileSystemRepresentation(url,true,(UInt8*)path,sizeof(path))&&
       realpath(path,resolved)&&!strcmp(path,resolved)) {
        ok=!strcmp(path,expected)||(alternate&&!strcmp(path,alternate));
    }
    if(url)CFRelease(url);
    return ok;
}
#endif
