// Portable pure policy regression; no Apple framework or actual code signing.
#include "code-profile-policy.h"
#include <assert.h>
#include <stdio.h>
int main(void) {
    uint32_t required=SOLUM_CD_RUNTIME|SOLUM_CD_LIBRARY;
    assert(solum_code_profile_policy(required,false,0,false));
    assert(solum_code_profile_policy(required,true,1,true));
    assert(!solum_code_profile_policy(required,true,0,false));
    assert(!solum_code_profile_policy(required,true,1,false));
    assert(!solum_code_profile_policy(required,true,2,true));
    assert(!solum_code_profile_policy(required,false,1,true));
    assert(!solum_code_profile_policy(required,false,1,false));
    assert(!solum_code_profile_policy(required|SOLUM_CD_ADHOC,true,1,true));
    assert(!solum_code_profile_policy(SOLUM_CD_RUNTIME,true,1,true));
    assert(!solum_code_profile_policy(SOLUM_CD_LIBRARY,true,1,true));
    assert(!solum_code_profile_policy(0,false,0,false));
    assert(!solum_code_profile_policy(required,false,-1,false));
    assert(solum_live_code_policy(SOLUM_STATUS_VALID));
    assert(!solum_live_code_policy(SOLUM_STATUS_VALID|SOLUM_STATUS_DEBUGGED));
    assert(!solum_live_code_policy(SOLUM_STATUS_DEBUGGED));
    assert(!solum_live_code_policy(0));
    puts("16 synthetic code-profile policy checks passed");
}
