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
static inline bool solum_code_profile_policy(uint32_t flags,bool node,int64_t entitlements,bool only_jit) {
    if((flags&(SOLUM_CD_LIBRARY|SOLUM_CD_RUNTIME))!=(SOLUM_CD_LIBRARY|SOLUM_CD_RUNTIME) || (flags&SOLUM_CD_ADHOC))return false;
    return node ? entitlements==1&&only_jit : entitlements==0&&!only_jit;
}
static inline bool solum_live_code_policy(uint32_t status) {
    return (status&SOLUM_STATUS_VALID)!=0 && (status&SOLUM_STATUS_DEBUGGED)==0;
}
#endif
