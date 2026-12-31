// Portable pure policy regression; no Apple framework or actual code signing.
#include "code-profile-policy.h"
#include <assert.h>
#include <stdio.h>
int main(void) {
    uint32_t required=SOLUM_CD_RUNTIME|SOLUM_CD_LIBRARY;
    const solum_code_role ordinary=SOLUM_CODE_ORDINARY,node=SOLUM_CODE_NODE,app=SOLUM_CODE_APP;
    const int64_t all=SOLUM_APP_ENTITLEMENTS;
    assert(solum_code_profile_policy(required,ordinary,0,0));
    assert(solum_code_profile_policy(required,node,1,1));
    assert(!solum_code_profile_policy(required,node,0,0));
    assert(!solum_code_profile_policy(required,node,1,0));
    assert(!solum_code_profile_policy(required,node,2,1));
    assert(!solum_code_profile_policy(required,ordinary,1,1));
    assert(!solum_code_profile_policy(required,ordinary,1,0));
    assert(!solum_code_profile_policy(required|SOLUM_CD_ADHOC,node,1,1));
    assert(!solum_code_profile_policy(SOLUM_CD_RUNTIME,node,1,1));
    assert(!solum_code_profile_policy(SOLUM_CD_LIBRARY,node,1,1));
    assert(!solum_code_profile_policy(0,ordinary,0,0));
    assert(!solum_code_profile_policy(required,ordinary,-1,0));
    // The app with what it needs, and neither without it nor with one more, such as one for a debugger.
    assert(solum_code_profile_policy(required,app,all,all));
    assert(!solum_code_profile_policy(required,app,0,0));
    assert(!solum_code_profile_policy(required,app,all+1,all));
    assert(!solum_code_profile_policy(required,app,all,all-1));
    assert(!solum_code_profile_policy(required|SOLUM_CD_ADHOC,app,all,all));
    assert(solum_live_code_policy(SOLUM_STATUS_VALID));
    assert(!solum_live_code_policy(SOLUM_STATUS_VALID|SOLUM_STATUS_DEBUGGED));
    assert(!solum_live_code_policy(SOLUM_STATUS_DEBUGGED));
    assert(!solum_live_code_policy(0));
    puts("21 synthetic code-profile policy checks passed");
}
