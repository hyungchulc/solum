#include "CaptureBuildPin.h"
const char *solum_capture_build_team(void) {
#if defined(SOLUM_CAPTURE_RELEASE_TEAM) && !defined(SOLUM_CAPTURE_LOCAL_TEAM)
    return SOLUM_CAPTURE_RELEASE_TEAM;
#elif defined(SOLUM_CAPTURE_LOCAL_TEAM) && !defined(SOLUM_CAPTURE_RELEASE_TEAM)
    return SOLUM_CAPTURE_LOCAL_TEAM;
#else
    return 0;
#endif
}
const char *solum_capture_build_profile(void) {
#if defined(SOLUM_CAPTURE_RELEASE_TEAM) && !defined(SOLUM_CAPTURE_LOCAL_TEAM)
    return "developer-id";
#elif defined(SOLUM_CAPTURE_LOCAL_TEAM) && !defined(SOLUM_CAPTURE_RELEASE_TEAM)
    return "apple-development";
#else
    return 0;
#endif
}
