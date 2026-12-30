// Native host, before any future addon load. No process spawn, permission,
// metadata/pixel acquisition, addon load, user data or sign operation.
#include "code-profile-security.h"

bool solum_capture_static_profile(SecStaticCodeRef code,bool node) {
    return solum_code_profile_static(code,node);
}
bool solum_capture_live_profile(SecCodeRef code,const char *expected,const char *alternate,bool node) {
    if(!solum_code_profile_live(code))return false;
    SecStaticCodeRef file=NULL;
    if(SecCodeCopyStaticCode(code,kSecCSDefaultFlags,&file)!=errSecSuccess||!file)return false;
    bool ok=solum_code_profile_path(file,expected,alternate)&&solum_code_profile_static(file,node)&&solum_code_profile_live(code);
    CFRelease(file);
    return ok;
}
