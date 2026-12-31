#define _GNU_SOURCE
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <dirent.h>
extern int solum_write_download(const char*,const char*,const unsigned char*,size_t,char*,size_t);
static char dir[4096],moved[4096],outside[4096],stage_path[4096];
static int change=0;
void solum_download_test_hook(int phase,int dirfd,int stagefd,const char *stage){
    (void)dirfd;
    if(phase!=2)return;
    if(change==1){assert(rename(dir,moved)==0);assert(symlink(outside,dir)==0);}
    if(change==3){assert(chmod(dir,0777)==0);}
    if(change==2){
        assert(renameat(stagefd,"payload",stagefd,"owned")==0);
        int fd=openat(stagefd,"payload",O_WRONLY|O_CREAT|O_EXCL,0600);assert(fd>=0);assert(write(fd,"other",5)==5);close(fd);
        assert(snprintf(stage_path,sizeof(stage_path),"%s/%s/payload",dir,stage)>0);
    }
}
static void join(char *out,const char *a,const char *b){assert(snprintf(out,4096,"%s/%s",a,b)>0);}
static void content(const char *path,const char *expected){
    char bytes[100]={0};int fd=open(path,O_RDONLY|O_NOFOLLOW);assert(fd>=0);ssize_t n=read(fd,bytes,sizeof(bytes)-1);assert(n>=0);close(fd);assert((size_t)n==strlen(expected)&&!strcmp(bytes,expected));
}
static int save(const char *folder,const char *name,const char *bytes,char *out){return solum_write_download(folder,name,(const unsigned char*)bytes,strlen(bytes),out,256);}
int main(int argc,char **argv){
    assert(argc==2);
    char out[256],file[4096],symlink_dir[4096],ancestor[4096],escape[4096];
    join(dir,argv[1],"Downloads");join(moved,argv[1],"moved");join(outside,argv[1],"outside");
    assert(mkdir(dir,0700)==0&&mkdir(outside,0700)==0);
    assert(save(dir,"fixture.txt","one",out)==0&&!strcmp(out,"fixture.txt"));join(file,dir,out);content(file,"one");
    struct stat st;assert(stat(file,&st)==0&&(st.st_mode&0777)==0600&&st.st_nlink==1);
    assert(save(dir,"fixture.txt","two",out)==0&&!strcmp(out,"fixture 2.txt"));join(file,dir,out);content(file,"two");
    join(file,dir,"fixture 3.txt");join(escape,outside,"protected.txt");int fd=open(escape,O_WRONLY|O_CREAT|O_EXCL,0600);assert(fd>=0);assert(write(fd,"keep",4)==4);close(fd);
    assert(symlink(escape,file)==0);assert(save(dir,"fixture.txt","three",out)==0&&!strcmp(out,"fixture 4.txt"));content(escape,"keep");
    assert(save(dir,"../escape.txt","bad",out)==1&&save(dir,".hidden","bad",out)==1);
    assert(solum_write_download(dir,"big.txt",(const unsigned char*)"x",256u*1024u*1024u+1,out,256)==1);
    join(symlink_dir,argv[1],"fake-downloads");assert(symlink(outside,symlink_dir)==0);assert(save(symlink_dir,"bad.txt","bad",out)==1);
    join(ancestor,argv[1],"fake-parent");assert(symlink(argv[1],ancestor)==0);join(symlink_dir,ancestor,"Downloads");assert(save(symlink_dir,"bad.txt","bad",out)==1);
    // Rebind the nominal folder after the payload was fsynced. Never publish
    // to the outside symlink or silently claim success in the moved folder.
    change=1;assert(save(dir,"moved.txt","private",out)==1);
    join(file,outside,"moved.txt");assert(access(file,F_OK)!=0);join(file,moved,"moved.txt");assert(access(file,F_OK)!=0);
    assert(unlink(dir)==0&&rename(moved,dir)==0);
    // A permission change after staging must not publish into a newly
    // writable-by-other-accounts destination.
    change=3;assert(save(dir,"mode-race.txt","private",out)==1);join(file,dir,"mode-race.txt");assert(access(file,F_OK)!=0);assert(chmod(dir,0700)==0);
    // Replace the staging name. Neither publish nor delete the replacement.
    change=2;assert(save(dir,"race.txt","private",out)==1);join(file,dir,"race.txt");assert(access(file,F_OK)!=0);content(stage_path,"other");
    // The helper never deletes arbitrary or replaced destination files.
    content(escape,"keep");
    printf("10 bounded synthetic download cases passed\n");
}
