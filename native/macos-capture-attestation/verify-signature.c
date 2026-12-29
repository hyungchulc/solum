// Static package staging check only. Does not load or execute the checked code.
#include <Security/Security.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <sys/stat.h>
#include "code-profile-security.h"
int main(int argc,char **argv) {
    if(argc!=4 || (strcmp(argv[3],"node") && strcmp(argv[3],"ordinary"))) return 2;
    bool node=!strcmp(argv[3],"node"),ok=false;
    struct stat st;if(lstat(argv[1],&st)||S_ISLNK(st.st_mode))return 2;
    CFURLRef url=CFURLCreateFromFileSystemRepresentation(NULL,(const UInt8*)argv[1],strlen(argv[1]),S_ISDIR(st.st_mode));
    CFStringRef reqText=CFStringCreateWithCString(NULL,argv[2],kCFStringEncodingUTF8);
    SecStaticCodeRef code=NULL;SecRequirementRef req=NULL;
    if(!url||!reqText||SecStaticCodeCreateWithPath(url,kSecCSDefaultFlags,&code)!=errSecSuccess||
       SecRequirementCreateWithString(reqText,kSecCSDefaultFlags,&req)!=errSecSuccess||
       SecStaticCodeCheckValidity(code,kSecCSStrictValidate|kSecCSCheckAllArchitectures|kSecCSNoNetworkAccess,req)!=errSecSuccess)goto done;
    ok=solum_code_profile_static(code,node);
done:
    if(req)CFRelease(req);if(code)CFRelease(code);
    if(reqText)CFRelease(reqText);if(url)CFRelease(url);
    return ok?0:1;
}
