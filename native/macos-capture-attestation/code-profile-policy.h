// Pure policy shared by the staging, pre-load host and daemon-side verifier.
// Security.framework supplies these facts; this file never authenticates a
// caller-supplied value or grants capture. Portable synthetic tests only.
#ifndef SOLUM_CAPTURE_CODE_PROFILE_POLICY
#define SOLUM_CAPTURE_CODE_PROFILE_POLICY
#include <stdbool.h>
#include <stdint.h>
// Public Security.framework CSCommon.h CodeDirectory bits.
#define SOLUM_CD_ADHOC UINT32_C(0x2)
#define SOLUM_CD_LIBRARY UINT32_C(0x2000)
#define SOLUM_CD_RUNTIME UINT32_C(0x10000)
#define SOLUM_STATUS_VALID UINT32_C(0x1)
#define SOLUM_STATUS_DEBUGGED UINT32_C(0x10000000)
typedef enum { SOLUM_CODE_ORDINARY, SOLUM_CODE_NODE, SOLUM_CODE_APP } solum_code_role;
// The app itself has exactly those of apps/desktop/src-tauri/Entitlements.plist: with the hardened runtime
// macOS never even asks for the microphone, Contacts or Notes without them. Compared by scripts/mac-app.test.mjs.
#define SOLUM_APP_IDENTIFIER "dev.solum.app"
static const char *const solum_app_entitlements[]={
    "com.apple.security.automation.apple-events",
    "com.apple.security.device.audio-input",
    "com.apple.security.personal-information.addressbook",
    "com.apple.security.personal-information.calendars",
    "com.apple.security.personal-information.location",
    "com.apple.security.personal-information.photos-library",
};
#define SOLUM_APP_ENTITLEMENTS ((int64_t)(sizeof(solum_app_entitlements)/sizeof(solum_app_entitlements[0])))
// `known` is how many of those that the role has to have are there and true.
static inline bool solum_code_profile_policy(uint32_t flags,solum_code_role role,int64_t entitlements,int64_t known) {
    if((flags&(SOLUM_CD_LIBRARY|SOLUM_CD_RUNTIME))!=(SOLUM_CD_LIBRARY|SOLUM_CD_RUNTIME) || (flags&SOLUM_CD_ADHOC))return false;
    int64_t needed=role==SOLUM_CODE_APP?SOLUM_APP_ENTITLEMENTS:role==SOLUM_CODE_NODE?1:0;
    return entitlements==needed&&known==needed;
}
static inline bool solum_live_code_policy(uint32_t status) {
    return (status&SOLUM_STATUS_VALID)!=0 && (status&SOLUM_STATUS_DEBUGGED)==0;
}
#endif
