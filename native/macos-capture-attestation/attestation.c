/*
 * Native Node-side capture authority verifier. No renderer/HTTP, no capture,
 * no consent UI, no Keychain lookup, no network. Build-time exact pin only.
 * Production loading is forbidden until the signed nested addon and hardened
 * Node bundle have independently passed the native packaging canary.
 */
#include <node_api.h>
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <bsm/libbsm.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/stat.h>
#include <sys/proc_info.h>
#include <libproc.h>
#include <dlfcn.h>
#include <unistd.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <stdbool.h>
#include <math.h>
#include "CaptureBuildPin.h"

#define HOST_ID "dev.solum.app"
#define NODE_ID "dev.solum.app.capture-runtime"
#define HELPER_ID "dev.solum.app.capture-helper"
#define ADDON_ID "dev.solum.app.capture-attestation"
#define DYNAMIC_FLAGS ((SecCSFlags)kSecCSNoNetworkAccess)
#define STATIC_FLAGS ((SecCSFlags)(kSecCSNoNetworkAccess|kSecCSCheckAllArchitectures|kSecCSCheckNestedCode|kSecCSStrictValidate|kSecCSRestrictSymlinks|kSecCSSingleThreaded))
#define RELEASE(x) do{if(x)CFRelease(x);}while(0)

typedef struct {
    int fd;
    audit_token_t peer;
    pid_t host;
    char app[PATH_MAX];
    bool invalidated;
    bool helper_bound;
    pid_t helper_pid;
    uint64_t helper_start_sec,helper_start_usec;
} authority;

static bool valid_team(const char *s) {
    if(!s||strlen(s)!=10)return false;
    for(size_t i=0;i<10;i++)if(!((s[i]>='A'&&s[i]<='Z')||(s[i]>='0'&&s[i]<='9')))return false;
    return true;
}
static SecRequirementRef requirement(const char *id) {
    const char *team=solum_capture_build_team(),*profile=solum_capture_build_profile();
    if(!valid_team(team)||!profile||
       (strcmp(id,HOST_ID)&&strcmp(id,NODE_ID)&&strcmp(id,HELPER_ID)&&strcmp(id,ADDON_ID)))return NULL;
    const char *class=NULL;
    if(!strcmp(profile,"developer-id"))
        class="certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists";
    else if(!strcmp(profile,"apple-development"))
        class="certificate 1[field.1.2.840.113635.100.6.2.1] exists and certificate leaf[field.1.2.840.113635.100.6.1.2] exists and certificate leaf[field.1.2.840.113635.100.6.1.12] exists and !(certificate leaf[field.1.2.840.113635.100.6.1.13] exists)";
    if(!class)return NULL;
    char text[1024];
    int n=snprintf(text,sizeof(text),"anchor apple generic and identifier \"%s\" and certificate leaf[subject.OU] = \"%s\" and %s",id,team,class);
    if(n<0||(size_t)n>=sizeof(text))return NULL;
    CFStringRef s=CFStringCreateWithCString(NULL,text,kCFStringEncodingUTF8);SecRequirementRef req=NULL;
    if(s&&SecRequirementCreateWithString(s,kSecCSDefaultFlags,&req)!=errSecSuccess){RELEASE(req);req=NULL;}
    RELEASE(s);return req;
}
static bool peer_identity(int fd,audit_token_t *token,pid_t *pid) {
    if(fd<64||fd>4096)return false;
    int kind=0;socklen_t size=sizeof(kind);
    if(getsockopt(fd,SOL_SOCKET,SO_TYPE,&kind,&size)||kind!=SOCK_STREAM)return false;
    struct sockaddr_un local={0},remote={0};
    socklen_t a=sizeof(local),b=sizeof(remote);
    if(getsockname(fd,(struct sockaddr *)&local,&a)||getpeername(fd,(struct sockaddr *)&remote,&b)||
        local.sun_family!=AF_UNIX||remote.sun_family!=AF_UNIX||local.sun_path[0]||remote.sun_path[0])return false;
    uid_t uid;gid_t gid;
    if(getpeereid(fd,&uid,&gid)||uid!=geteuid()||gid!=getegid())return false;
    size=sizeof(*token);memset(token,0,sizeof(*token));
    if(getsockopt(fd,SOL_LOCAL,LOCAL_PEERTOKEN,token,&size)||size!=sizeof(*token))return false;
    *pid=audit_token_to_pid(*token);
    return *pid>1&&*pid==getppid();
}
static bool canonical(const char *path) {
    char resolved[PATH_MAX];
    return path&&path[0]=='/'&&realpath(path,resolved)&&!strcmp(path,resolved);
}
static bool join_path(char out[PATH_MAX],const char *base,const char *suffix) {
    int n=snprintf(out,PATH_MAX,"%s/%s",base,suffix);
    return n>0&&n<PATH_MAX&&canonical(out);
}
static bool static_path(SecStaticCodeRef code,char out[PATH_MAX]) {
    CFURLRef url=NULL;
    bool ok=SecCodeCopyPath(code,kSecCSDefaultFlags,&url)==errSecSuccess&&url&&
        CFURLGetFileSystemRepresentation(url,true,(UInt8 *)out,PATH_MAX)&&canonical(out);
    RELEASE(url);return ok;
}
static bool host_app(const char *host,char out[PATH_MAX]) {
    size_t len=strlen(host);if(len>=PATH_MAX)return false;
    memcpy(out,host,len+1);
    if(len>4&&!strcmp(out+len-4,".app"))return canonical(out);
    char *slash=strrchr(out,'/');if(!slash)return false;*slash=0;
    slash=strrchr(out,'/');if(!slash||strcmp(slash+1,"MacOS"))return false;*slash=0;
    slash=strrchr(out,'/');if(!slash||strcmp(slash+1,"Contents"))return false;*slash=0;
    len=strlen(out);return len>4&&!strcmp(out+len-4,".app")&&canonical(out);
}
static SecStaticCodeRef static_at(const char *path) {
    if(!canonical(path))return NULL;
    struct stat st;if(lstat(path,&st)||S_ISLNK(st.st_mode))return NULL;
    CFURLRef url=CFURLCreateFromFileSystemRepresentation(NULL,(const UInt8 *)path,strlen(path),S_ISDIR(st.st_mode));
    SecStaticCodeRef code=NULL;
    if(url&&SecStaticCodeCreateWithPath(url,kSecCSDefaultFlags,&code)!=errSecSuccess){RELEASE(code);code=NULL;}
    RELEASE(url);return code;
}
static bool hardened(SecStaticCodeRef code) {
    CFDictionaryRef info=NULL;int64_t flags=0;bool ok=false;
    if(SecCodeCopySigningInformation(code,kSecCSSigningInformation,&info)!=errSecSuccess||!info)goto done;
    CFTypeRef f=CFDictionaryGetValue(info,kSecCodeInfoFlags);
    if(!f||CFGetTypeID(f)!=CFNumberGetTypeID()||!CFNumberGetValue((CFNumberRef)f,kCFNumberSInt64Type,&flags))goto done;
    // Explicit hardened runtime and library validation, not merely a valid
    // signature. No debug attach/dyld/unsigned-library exceptions.
    if(!(flags&kSecCodeSignatureRuntime)||!(flags&kSecCodeSignatureLibraryValidation)||(flags&kSecCodeSignatureAdhoc))goto done;
    CFTypeRef ent=CFDictionaryGetValue(info,kSecCodeInfoEntitlementsDict);
    if(ent){
        if(CFGetTypeID(ent)!=CFDictionaryGetTypeID())goto done;
        const CFStringRef forbidden[]={CFSTR("com.apple.security.get-task-allow"),CFSTR("com.apple.security.cs.disable-library-validation"),
            CFSTR("com.apple.security.cs.allow-dyld-environment-variables"),CFSTR("com.apple.security.cs.disable-executable-page-protection"),
            CFSTR("com.apple.security.cs.allow-unsigned-executable-memory")};
        for(size_t i=0;i<sizeof(forbidden)/sizeof(forbidden[0]);i++){
            CFTypeRef v=CFDictionaryGetValue((CFDictionaryRef)ent,forbidden[i]);
            if(v&&v!=kCFBooleanFalse)goto done;
        }
    }
    ok=true;
done: RELEASE(info);return ok;
}
static bool dynamic_valid(SecCodeRef code,SecRequirementRef req) {
    if(!code||!req||SecCodeCheckValidity(code,DYNAMIC_FLAGS,req)!=errSecSuccess)return false;
    CFDictionaryRef info=NULL;int64_t flags=0;bool ok=false;
    if(SecCodeCopySigningInformation(code,kSecCSDynamicInformation,&info)==errSecSuccess&&info){
        CFTypeRef f=CFDictionaryGetValue(info,kSecCodeInfoStatus);
        if(f&&CFGetTypeID(f)==CFNumberGetTypeID()&&CFNumberGetValue((CFNumberRef)f,kCFNumberSInt64Type,&flags))
            ok=(flags&kSecCodeStatusValid)&&!(flags&kSecCodeStatusDebugged);
    }
    RELEASE(info);return ok;
}
static SecCodeRef guest_for_audit(const audit_token_t *token) {
    CFDataRef data=CFDataCreate(NULL,(const UInt8 *)token,sizeof(*token));SecCodeRef code=NULL;
    const void *keys[]={kSecGuestAttributeAudit},*values[]={data};
    CFDictionaryRef attrs=data?CFDictionaryCreate(NULL,keys,values,1,&kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks):NULL;
    if(attrs&&SecCodeCopyGuestWithAttributes(NULL,attrs,kSecCSDefaultFlags,&code)!=errSecSuccess){RELEASE(code);code=NULL;}
    RELEASE(attrs);RELEASE(data);return code;
}
static bool verify_parent(authority *state,bool initial);
static bool verify_parent(authority *state,bool initial) {
    if(state->invalidated)return false;
    audit_token_t peer={0},after={0};pid_t pid=0,end=0;
    SecRequirementRef host_req=NULL,node_req=NULL,addon_req=NULL;
    SecCodeRef own=NULL,parent=NULL;
    SecStaticCodeRef own_static=NULL,parent_static=NULL,outer=NULL,addon=NULL;
    char own_path[PATH_MAX],parent_path[PATH_MAX],app[PATH_MAX],expected_node[PATH_MAX],expected_addon[PATH_MAX];
    Dl_info loaded={0};bool ok=false;
    if(!peer_identity(state->fd,&peer,&pid)||(!initial&&(pid!=state->host||memcmp(&peer,&state->peer,sizeof(peer)))))goto done;
    host_req=requirement(HOST_ID);node_req=requirement(NODE_ID);addon_req=requirement(ADDON_ID);
    if(!host_req||!node_req||!addon_req)goto done;
    parent=guest_for_audit(&peer);
    if(SecCodeCopySelf(kSecCSDefaultFlags,&own)!=errSecSuccess||
       !dynamic_valid(own,node_req)||!dynamic_valid(parent,host_req)||
       SecCodeCopyStaticCode(own,kSecCSDefaultFlags,&own_static)!=errSecSuccess||
       SecCodeCopyStaticCode(parent,kSecCSDefaultFlags,&parent_static)!=errSecSuccess||
       !static_path(own_static,own_path)||!static_path(parent_static,parent_path)||!host_app(parent_path,app)||
       (!initial&&strcmp(app,state->app))||
       !join_path(expected_node,app,"Contents/Resources/runtime/bin/node")||strcmp(own_path,expected_node)||
       !join_path(expected_addon,app,"Contents/Frameworks/solum-capture-attestation.node")||
       !dladdr((const void *)&verify_parent,&loaded)||!loaded.dli_fname||!canonical(loaded.dli_fname)||strcmp(loaded.dli_fname,expected_addon))goto done;
    outer=static_at(app);addon=static_at(expected_addon);
    if(!outer||!addon||SecStaticCodeCheckValidity(outer,STATIC_FLAGS,host_req)!=errSecSuccess||
       SecStaticCodeCheckValidity(own_static,STATIC_FLAGS,node_req)!=errSecSuccess||
       SecStaticCodeCheckValidity(addon,STATIC_FLAGS,addon_req)!=errSecSuccess||
       !hardened(outer)||!hardened(own_static)||
       !peer_identity(state->fd,&after,&end)||end!=pid||memcmp(&after,&peer,sizeof(peer)))goto done;
    if(initial){state->peer=peer;state->host=pid;memcpy(state->app,app,strlen(app)+1);}
    ok=true;
done:
    RELEASE(addon);RELEASE(outer);RELEASE(parent_static);RELEASE(own_static);RELEASE(parent);RELEASE(own);
    RELEASE(addon_req);RELEASE(node_req);RELEASE(host_req);
    if(!ok)state->invalidated=true;
    return ok;
}
// Only called after actual inherited signed host attestation. The helper
// must be the same direct native host's child and have the exact kernel start
// generation supplied by its retained owner; no arbitrary path/process scan.
static bool helper_generation(pid_t pid,pid_t host,uint64_t sec,uint64_t usec) {
    struct proc_bsdinfo info={0};
    return pid>1&&proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&info,sizeof(info))==sizeof(info)
        &&info.pbi_pid==(uint32_t)pid&&info.pbi_ppid==(uint32_t)host
        &&info.pbi_start_tvsec==sec&&info.pbi_start_tvusec==usec;
}
static SecCodeRef guest_for_pid(pid_t pid) {
    CFNumberRef number=CFNumberCreate(NULL,kCFNumberSInt32Type,&pid);SecCodeRef code=NULL;
    const void *keys[]={kSecGuestAttributePid},*values[]={number};
    CFDictionaryRef attrs=number?CFDictionaryCreate(NULL,keys,values,1,&kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks):NULL;
    if(attrs&&SecCodeCopyGuestWithAttributes(NULL,attrs,kSecCSDefaultFlags,&code)!=errSecSuccess){RELEASE(code);code=NULL;}
    RELEASE(attrs);RELEASE(number);return code;
}
static bool verify_helper(authority *a,pid_t pid,uint64_t sec,uint64_t usec,bool bind) {
    bool ok=false;SecRequirementRef req=NULL;SecCodeRef guest=NULL;SecStaticCodeRef file=NULL;
    char actual[PATH_MAX],expected[PATH_MAX];
    if(!verify_parent(a,false)||usec>999999||sec==0||
       (a->helper_bound&&(bind||pid!=a->helper_pid||sec!=a->helper_start_sec||usec!=a->helper_start_usec))||
       !helper_generation(pid,a->host,sec,usec))goto done;
    req=requirement(HELPER_ID);guest=guest_for_pid(pid);
    if(!dynamic_valid(guest,req)||SecCodeCopyStaticCode(guest,kSecCSDefaultFlags,&file)!=errSecSuccess||
        !static_path(file,actual)||!join_path(expected,a->app,"Contents/Helpers/solum-native-capture")||strcmp(actual,expected)||
        SecStaticCodeCheckValidity(file,STATIC_FLAGS,req)!=errSecSuccess||!hardened(file)||
        !helper_generation(pid,a->host,sec,usec)||!verify_parent(a,false))goto done;
    if(bind){a->helper_bound=true;a->helper_pid=pid;a->helper_start_sec=sec;a->helper_start_usec=usec;}
    ok=true;
done: RELEASE(file);RELEASE(guest);RELEASE(req);if(!ok)a->invalidated=true;return ok;
}

static const napi_type_tag authority_tag={0x534f4c554d415554ULL,0x484f524954593031ULL};
static napi_value boolean(napi_env env,bool value){napi_value v=NULL;napi_get_boolean(env,value,&v);return v;}
static napi_value null_value(napi_env env){napi_value v=NULL;napi_get_null(env,&v);return v;}
static void finalize(napi_env env,void *data,void *hint){(void)env;(void)hint;authority *a=data;if(a){memset(a,0,sizeof(*a));free(a);}}
static authority *unwrap(napi_env env,napi_value value){
    bool tagged=false;authority *a=NULL;
    if(napi_check_object_type_tag(env,value,&authority_tag,&tagged)!=napi_ok||!tagged||napi_unwrap(env,value,(void **)&a)!=napi_ok)return NULL;
    return a;
}
static bool integer(napi_env env,napi_value v,double min,double max,uint64_t *out){
    double d;if(napi_get_value_double(env,v,&d)!=napi_ok||!isfinite(d)||d<min||d>max||floor(d)!=d)return false;
    *out=(uint64_t)d;return true;
}
static napi_value create_authority(napi_env env,napi_callback_info info){
    size_t argc=2;napi_value args[2],value=NULL;uint64_t fd=0;
    if(napi_get_cb_info(env,info,&argc,args,NULL,NULL)!=napi_ok||argc!=1||!integer(env,args[0],64,4096,&fd))return null_value(env);
    authority *a=calloc(1,sizeof(*a));if(!a)return null_value(env);a->fd=(int)fd;
    if(!verify_parent(a,true)||napi_create_object(env,&value)!=napi_ok||
       napi_type_tag_object(env,value,&authority_tag)!=napi_ok||napi_wrap(env,value,a,finalize,NULL,NULL)!=napi_ok){
        finalize(env,a,NULL);return null_value(env);
    }
    return value;
}
static napi_value current(napi_env env,napi_callback_info info){
    size_t argc=2;napi_value args[2];
    if(napi_get_cb_info(env,info,&argc,args,NULL,NULL)!=napi_ok||argc!=1)return boolean(env,false);
    authority *a=unwrap(env,args[0]);return boolean(env,a&&
        (a->helper_bound?verify_helper(a,a->helper_pid,a->helper_start_sec,a->helper_start_usec,false):verify_parent(a,false)));
}
static napi_value bind_helper(napi_env env,napi_callback_info info){
    size_t argc=5;napi_value args[5];uint64_t pid,sec,usec;
    if(napi_get_cb_info(env,info,&argc,args,NULL,NULL)!=napi_ok||argc!=4||
        !integer(env,args[1],2,INT32_MAX,&pid)||!integer(env,args[2],1,9007199254740991.0,&sec)||
        !integer(env,args[3],0,999999,&usec))return boolean(env,false);
    authority *a=unwrap(env,args[0]);return boolean(env,a&&verify_helper(a,(pid_t)pid,sec,usec,true));
}
static napi_value init(napi_env env,napi_value exports){
    napi_value create=NULL,check=NULL,bind=NULL;
    if(napi_create_function(env,"createAuthority",NAPI_AUTO_LENGTH,create_authority,NULL,&create)!=napi_ok||
       napi_create_function(env,"current",NAPI_AUTO_LENGTH,current,NULL,&check)!=napi_ok||
       napi_create_function(env,"bindHelper",NAPI_AUTO_LENGTH,bind_helper,NULL,&bind)!=napi_ok||
       napi_set_named_property(env,exports,"createAuthority",create)!=napi_ok||
       napi_set_named_property(env,exports,"current",check)!=napi_ok||
       napi_set_named_property(env,exports,"bindHelper",bind)!=napi_ok)return NULL;
    return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME,init)
