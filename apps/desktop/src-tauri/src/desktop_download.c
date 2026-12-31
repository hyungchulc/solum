/* Descriptor-relative export only. No caller-selected destination path is
 * accepted by the renderer command; its native owner supplies Downloads.
 * All ancestors are opened without following symbolic links. A complete
 * owner-only staging file is published with linkat (atomic, no replacement). */
#define _DARWIN_C_SOURCE
#define _GNU_SOURCE
#include <sys/stat.h>
#include <sys/types.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __linux__
#include <sys/random.h>
#endif

/* The same as DOWNLOAD_LIMIT in managed_transport.rs. What comes as text of the page has a smaller limit before this. */
#define MAX_BYTES (256u*1024u*1024u)
#define NAME_LIMIT 200
#define STAGE_PREFIX ".solum-download-"

#ifdef SOLUM_DOWNLOAD_TEST
extern void solum_download_test_hook(int phase, int dirfd, int stagefd, const char *stage);
#define HOOK(phase,dir,stagefd,stage) solum_download_test_hook(phase,dir,stagefd,stage)
#else
#define HOOK(phase,dir,stagefd,stage) ((void)0)
#endif

#ifdef __linux__
/* Many distributions let the group write by default, because each user has a
 * group of their own with the number of the user. No other group may. */
static bool shared(const struct stat *st){return (st->st_mode&0002)||((st->st_mode&0020)&&st->st_gid!=st->st_uid);}
#else
static bool shared(const struct stat *st){return (st->st_mode&0022)!=0;}
#endif
static bool same(const struct stat *a,const struct stat *b) {
    return a->st_dev==b->st_dev && a->st_ino==b->st_ino;
}
static bool same_at(int dir,const char *name,const struct stat *expected) {
    struct stat current;
    return fstatat(dir,name,&current,AT_SYMLINK_NOFOLLOW)==0 && same(&current,expected);
}
static int directory(const char *path) {
    if(!path || path[0]!='/' || path[1]=='\0' || strnlen(path,4097)>4096) return -1;
    int fd=open("/",O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    if(fd<0)return -1;
    const char *at=path+1;
    while(*at){
        const char *end=strchr(at,'/');
        size_t len=end?(size_t)(end-at):strlen(at);
        if(!len||len>255||(len==1&&at[0]=='.')||(len==2&&at[0]=='.'&&at[1]=='.')){close(fd);return -1;}
        char part[256];memcpy(part,at,len);part[len]='\0';
        int next=openat(fd,part,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
        close(fd);if(next<0)return -1;fd=next;
        if(!end)break;
        at=end+1;if(!*at){close(fd);return -1;}
    }
    return fd;
}
static bool bound(const char *path,const struct stat *expected) {
    int fd=directory(path);struct stat st;
    bool ok=fd>=0&&fstat(fd,&st)==0&&same(&st,expected)&&st.st_uid==geteuid()&&!shared(&st);
    if(fd>=0)close(fd);
    return ok;
}
static bool safe_name(const char *name) {
    size_t n=name?strnlen(name,NAME_LIMIT+1):0;
    if(!n||n>NAME_LIMIT||name[0]=='.'||name[0]==' ')return false;
    for(size_t i=0;i<n;i++) {
        unsigned char ch=(unsigned char)name[i];
        if(ch<32||ch==127||ch=='/'||ch=='\\'||ch==':')return false;
    }
    return true;
}
static bool write_all(int fd,const unsigned char *bytes,size_t n) {
    while(n){
        ssize_t written=write(fd,bytes,n);
        if(written<0&&errno==EINTR)continue;
        if(written<=0)return false;
        bytes+=written;n-=(size_t)written;
    }
    return fsync(fd)==0;
}
/* 0 saved, 1 refused/failed (nothing was published), 2 may already have been
 * published but its visible identity changed. Never delete a destination;
 * cleanup is confined to our owner-only staging directory, and uncertain
 * identities are left untouched, not followed or removed. */
int solum_write_download(const char *folder,const char *name,const unsigned char *bytes,size_t n,char *out,size_t outlen) {
    if(!safe_name(name)||n>MAX_BYTES||(!bytes&&n)||!out||outlen<256)return 1;
    out[0]='\0';
    int dir=directory(folder),stagefd=-1,file=-1,result=1;
    struct stat owner,stage_id,file_id;
    bool stage_known=false,file_known=false;
    char stage[80]={0},final[256]={0};
    if(dir<0)return 1;
    if(fstat(dir,&owner)<0||owner.st_uid!=geteuid()||!S_ISDIR(owner.st_mode)||shared(&owner))goto done;
    HOOK(1,dir,-1,stage);
    if(!bound(folder,&owner))goto done;
    for(unsigned attempt=0;attempt<8;attempt++){
        uint8_t random[16];
#ifdef __linux__
        /* arc4random_buf is there only since glibc 2.36. */
        if(getrandom(random,sizeof(random),0)!=(ssize_t)sizeof(random)){stage[0]='\0';goto done;}
#else
        arc4random_buf(random,sizeof(random));
#endif
        strcpy(stage,STAGE_PREFIX);
        size_t prefix=strlen(stage);
        for(size_t i=0;i<sizeof(random);i++)snprintf(stage+prefix+2*i,3,"%02x",random[i]);
        if(mkdirat(dir,stage,0700)==0)break;
        if(errno!=EEXIST||attempt==7){stage[0]='\0';goto done;}
    }
    stagefd=openat(dir,stage,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    if(stagefd<0||fstat(stagefd,&stage_id)<0||stage_id.st_uid!=geteuid()||(stage_id.st_mode&0077)||!same_at(dir,stage,&stage_id))goto done;
    stage_known=true;
    file=openat(stagefd,"payload",O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(file<0||fstat(file,&file_id)<0||!S_ISREG(file_id.st_mode)||file_id.st_nlink!=1||file_id.st_uid!=geteuid())goto done;
    file_known=true;
    if(fchmod(file,0600)<0||!write_all(file,bytes,n))goto done;
    HOOK(2,dir,stagefd,stage);
    struct stat current_stage;
    if(!bound(folder,&owner)||fstat(stagefd,&current_stage)<0||!same(&current_stage,&stage_id)||current_stage.st_uid!=geteuid()||(current_stage.st_mode&0077)||!same_at(dir,stage,&stage_id)||!same_at(stagefd,"payload",&file_id))goto done;
    const char *ext=strrchr(name,'.');if(!ext||ext==name)ext=name+strlen(name);
    for(unsigned i=1;i<=1000;i++){
        int length=i==1?snprintf(final,sizeof(final),"%s",name):snprintf(final,sizeof(final),"%.*s %u%s",(int)(ext-name),name,i,ext);
        if(length<0||(size_t)length>=sizeof(final))goto done;
        if(!bound(folder,&owner)||!same_at(stagefd,"payload",&file_id))goto done;
        /* The destination is never opened, followed, overwritten or unlinked. */
        if(linkat(stagefd,"payload",dir,final,0)<0){if(errno==EEXIST)continue;goto done;}
        result=2;
        if(!same_at(dir,final,&file_id)||!bound(folder,&owner))goto done;
        memcpy(out,final,(size_t)length+1);result=0;goto done;
    }
done:
    if(file>=0)close(file);
    // A hostile other account cannot enter our 0700 private directory. If
    // same-account code has nevertheless replaced anything, leave it alone.
    if(file_known&&same_at(stagefd,"payload",&file_id)&&unlinkat(stagefd,"payload",0)<0&&result==0)result=2;
    if(stagefd>=0)close(stagefd);
    if(stage_known&&same_at(dir,stage,&stage_id)&&unlinkat(dir,stage,AT_REMOVEDIR)<0&&result==0)result=2;
    close(dir);
    return result;
}
