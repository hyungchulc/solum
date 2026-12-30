import {spawn,type ChildProcessByStdio} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {constants,lstatSync,realpathSync,openSync,readSync,closeSync,fstatSync,readdirSync,unlinkSync,rmdirSync,type BigIntStats} from "node:fs";
import {open,mkdtemp,chmod,unlink,rmdir,type FileHandle} from "node:fs/promises";
import {dirname,join,resolve,sep,isAbsolute} from "node:path";
import type {Readable,Writable} from "node:stream";
import {AUDIO,RECORDING_LIMITS,isIncognito,wavHeader,TRANSCRIPT_LIMITS,getSettings,MeetingCompletion,NativeSpeechCompletion,SPEECH_FAILURES,workspaceKey,type OneDb,type NativeSpeechOwner,type OwnedSpeechInput,type MeetingTranscriptSource,type MeetingTranscriptClaim,type MeetingCompletionStatus,type SpeechFailure} from "@solum/core";

const HEADER=44,MAX_AUDIO=HEADER+RECORDING_LIMITS.seconds*AUDIO.bytesPerSecond,MAX_REPLY=2*1024*1024,MAX_REQUEST=8*1024;
/** The longest message that is spoken, as in the app, and how long solumd works on one before it gives up. */
const SPOKEN_MS=120_000,SPOKEN_BYTES=HEADER+SPOKEN_MS/1000*AUDIO.bytesPerSecond,SPOKEN_DEADLINE_MS=125_000,CHECK_MS=10_000;
/** The folder of a message that is being recognized. Its own name, because only these are removed after a crash. */
const SPOKEN_FOLDER=".solum-voice-",SPOKEN_LEFT=/^\.solum-voice-[A-Za-z0-9]{6}$/;
const FRAME=AUDIO.bytesPerSecond/10,LEAST=200,MOST=600,PAUSE=5;
/** Bounded 20–60s piece, at a quiet pause when available. No samples are dropped. */
export function speechPieceEnd(sound:Buffer,last:boolean):number{
  if(last&&sound.length<=AUDIO.bytesPerSecond*30)return sound.length;
  const levels:number[]=[];
  for(let at=0;at+FRAME<=sound.length;at+=FRAME){
    let sum=0;for(let i=at;i<at+FRAME;i+=8)sum+=Math.abs(sound.readInt16LE(i));
    levels.push(sum/(FRAME/8));
  }
  const most=Math.min(MOST,levels.length);
  if(most<=LEAST)return sound.length;
  const sorted=levels.slice(0,most).sort((a,b)=>a-b),quiet=Math.max(32,(sorted[Math.floor(sorted.length*0.9)]??0)*0.12);
  for(let i=LEAST,run=0;i<most;i++){
    run=levels[i]!<=quiet?run+1:0;
    if(run>=PAUSE)return (i+1-Math.floor(PAUSE/2))*FRAME;
  }
  if(last&&most===levels.length)return sound.length;
  let best=most-1;for(let i=Math.max(LEAST,most-100);i<most;i++)if(levels[i]!<levels[best]!)best=i;
  return (best+1)*FRAME;
}
async function fill(file:FileHandle,buffer:Buffer,pos:number):Promise<void>{
  for(let done=0;done<buffer.length;){const {bytesRead}=await file.read(buffer,done,buffer.length-done,pos+done);if(!bytesRead)throw Error("Speech copy changed.");done+=bytesRead;}
}
const identity=(s:BigIntStats)=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.mode].join(":");
const objectIdentity=(s:BigIntStats)=>[s.dev,s.ino].join(":");
function privateDir(path:string,id:string):boolean{
  const stat=lstatSync(path,{bigint:true});
  return stat.isDirectory()&&objectIdentity(stat)===id&&realpathSync(path)===path&&(stat.mode&0o077n)===0n&&(!process.getuid||stat.uid===BigInt(process.getuid()));
}
const regular=(p:string,bytes:number):BigIntStats=>{
  const stat=lstatSync(p,{bigint:true});
  if(!stat.isFile()||stat.nlink!==1n||stat.size!==BigInt(bytes)||realpathSync(p)!==p)throw Error("Speech source changed.");
  return stat;
};
const sameSource=(a:MeetingTranscriptSource,b:MeetingTranscriptSource)=>a.recordId===b.recordId&&a.attachmentId===b.attachmentId&&a.workspaceKey===b.workspaceKey&&a.relativePath===b.relativePath&&a.sizeBytes===b.sizeBytes&&a.language===b.language;
const failed=(code:string="recognitionFailed")=>({version:1,status:"failed",code});

interface TrustedHelper{path:string;current():boolean}
/** Only the managed launcher may name its exact sibling packaged resource. No PATH/config/HTTP fallback, no credentials. */
export function installedSpeechHelper(hint:string|undefined,entry=process.argv[1]):TrustedHelper|undefined{
  if(process.platform!=="darwin"||!hint||!entry||!isAbsolute(hint))return;
  try{
    const canonicalEntry=realpathSync(entry);
    const suffix=sep+"Contents"+sep+"Resources"+sep+"daemon"+sep+"daemon"+sep+"dist"+sep+"server.js";
    if(!canonicalEntry.endsWith(suffix))return;
    const root=dirname(dirname(dirname(dirname(canonicalEntry))));
    const exact=join(root,"speech","bin","solum-local-speech-file");
    if(hint!==exact||realpathSync(exact)!==exact)return;
    const proof=()=>{
      const stat=lstatSync(exact,{bigint:true});
      if(!stat.isFile()||stat.nlink!==1n||stat.size<32n||stat.size>64n*1024n*1024n||!(stat.mode&0o111n)||(stat.mode&0o022n)||realpathSync(exact)!==exact)return;
      if(process.arch!=="arm64"&&process.arch!=="x64")return;
      const fd=openSync(exact,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        if(identity(fstatSync(fd,{bigint:true}))!==identity(stat))return;
        const header=Buffer.alloc(32);
        if(readSync(fd,header,0,32,0)!==32||header.readUInt32LE(0)!==0xfeedfacf||header.readUInt32LE(4)!==(process.arch==="arm64"?0x0100000c:process.arch==="x64"?0x01000007:0)||header.readUInt32LE(12)!==2)return;
      }finally{closeSync(fd);}
      return identity(lstatSync(exact,{bigint:true}))===identity(stat)?identity(stat):undefined;
    };
    const pinned=proof();if(!pinned)return;
    return {path:exact,current:()=>{try{return proof()===pinned;}catch{return false;}}};
  }catch{return;}
}
type Child=ChildProcessByStdio<Writable,Readable,null>;
/** One exact terminal JSON-LF envelope. Reject malformed/duplicate keys, partial protocol, raw error details. */
export function speechTerminal(raw:Buffer):unknown{
  if(!raw.length||raw.length>MAX_REPLY||raw[raw.length-1]!==10)return failed();
  try{
    const text=new TextDecoder("utf-8",{fatal:true}).decode(raw.subarray(0,-1));
    if(text.includes("\n")||text.includes("\r"))return failed();
    const object=JSON.parse(text) as Record<string,unknown>;
    if(!object||typeof object!=="object"||Array.isArray(object)||object.version!==1)return failed();
    let quoted=false,escaped=false,colons=0;
    for(const c of text){if(escaped){escaped=false;continue;}if(quoted&&c==="\\"){escaped=true;continue;}if(c==='"'){quoted=!quoted;continue;}if(!quoted&&c===":")colons++;}
    const keys=Object.keys(object).sort().join(",");
    if(colons!==Object.keys(object).length)return failed();
    if(object.status==="transcribed"&&keys==="status,text,version"&&typeof object.text==="string")return object;
    if(object.status==="failed"&&keys==="code,status,version"&&typeof object.code==="string"&&SPEECH_FAILURES.includes(object.code as never))return object;
    if(["cancelled","timedOut"].includes(String(object.status))&&keys==="status,version")return object;
  }catch{/* no raw text, paths or OS errors */}
  return failed();
}
function locale(db:OneDb):string{
  const settings=getSettings(db),selected=settings.general.language;
  if(/^[a-z]{2,3}-[A-Z]{2}$/.test(settings.appearance.captionSpoken))return settings.appearance.captionSpoken;
  if(selected==="ko")return "ko-KR";
  if(selected==="ja")return "ja-JP";
  if(selected==="en")return "en-US";
  const current=Intl.DateTimeFormat().resolvedOptions().locale;
  return /^[A-Za-z0-9-]{2,64}$/.test(current)?current:"en-US";
}
async function removeOwned(dir:string,dirId:string,copy:string,fileId?:string){
  if(objectIdentity(lstatSync(dir,{bigint:true}))!==dirId||realpathSync(dir)!==dir)throw Error("Owned speech folder changed.");
  if(fileId){
    const actual=lstatSync(copy,{bigint:true});
    if(!actual.isFile()||objectIdentity(actual)!==fileId||realpathSync(copy)!==copy)throw Error("Owned speech copy changed.");
    await unlink(copy);
  }
  await rmdir(dir);
}

/** One whole WAV of at most two minutes, exactly in the format of a recording. Nothing else gets to the helper. */
export const isSpokenSound=(sound:Buffer):boolean=>sound.length>HEADER&&sound.length<=SPOKEN_BYTES&&(sound.length-HEADER)%2===0&&sound.subarray(0,HEADER).equals(wavHeader(sound.length-HEADER));
/** The request of the app with it as base64. */
export const SPOKEN_REQUEST_BYTES=Math.ceil(SPOKEN_BYTES/3)*4+1024;
/** The words of each piece of the sound, and how many pieces are missing. Or why there are none. */
export type Spoken={lines:string[];gaps:number}|{reason:SpeechFailure|"cancelled"|"timedOut"};
/** What the helper can do besides a recording: a message that was spoken. Nothing of that is ever in the database. */
export interface SpokenOwner{
  /** Whether macOS lets Solum recognize this language here, or why not. No sound, no file and no question of macOS. */
  language(language:string,signal:AbortSignal):Promise<SpeechFailure|undefined>;
  /** Rejects only when the file of the sound could not be removed for sure. */
  hear(sound:Buffer,language:string,signal:AbortSignal):Promise<Spoken>;
}

/**
 * Removes what a crash has left of messages that were spoken. Only solumd calls this, at its start and with the workspace for itself,
 * so nobody uses them any more. A name alone proves nothing: only a private folder of this user with nothing but our own files goes,
 * and `findPlaces` shows any other one as uncertain.
 */
export function removeLeftSpeech(workspaceDir:string):number{
  let removed=0;
  const root=realpathSync(workspaceDir);
  for(const name of readdirSync(root).filter(name=>SPOKEN_LEFT.test(name)))try{
    const dir=join(root,name);
    if(!privateDir(dir,objectIdentity(lstatSync(dir,{bigint:true}))))continue;
    const files=readdirSync(dir).map(file=>join(dir,file));
    if(!files.every(file=>{const stat=lstatSync(file);return (file===join(dir,"recording.wav")||file===join(dir,"piece.wav"))&&stat.isFile()&&stat.nlink===1;}))continue;
    files.forEach(file=>unlinkSync(file));rmdirSync(dir);removed++;
  }catch{/* It stays, and is listed as uncertain. */}
  return removed;
}

/** A sealed private copy of a sound, which only the helper gets. */
interface Sealed{
  digest:string;current():boolean;
  listen(language:string,abort:AbortSignal,renew:()=>boolean,id?:string):Promise<unknown>;
  /** Reaps the helper, and removes exactly this copy. */
  release():Promise<void>;
}

/** Private daemon-only constructor. Production always uses installedSpeechHelper; tests supply an owned synthetic executable. */
export class DaemonSpeechOwner implements NativeSpeechOwner,SpokenOwner{
  readonly maximumSourceBytes=MAX_AUDIO;
  deadlineMs(source:MeetingTranscriptSource):number{return Math.min(8*3600_000,Math.max(125_000,Math.ceil((source.sizeBytes-HEADER)/AUDIO.bytesPerSecond*1000)*4+125_000));}
  private liveProgress?:{id:string;doneMs:number;totalMs:number};
  progress(id:string){const p=this.liveProgress;return p?.id===id?{doneMs:p.doneMs,totalMs:p.totalMs}:undefined;}
  available(){return this.stillOwned()&&this.helper.current();}
  private readonly completion:MeetingCompletion;
  constructor(private readonly db:OneDb,private readonly helper:TrustedHelper,private readonly stillOwned:()=>boolean,private readonly tempRoot?:string,private readonly timeoutMs=120_000){this.completion=new MeetingCompletion(db);}
  authorized(source:MeetingTranscriptSource):boolean{
    try{
      if(!this.stillOwned()||!this.helper.current()||source.workspaceKey!==workspaceKey(this.db)||getSettings(this.db).privacy.meetingAutoSummary!=="solum-local")return false;
      const status=this.completion.status(source.recordId);
      return status?.state==="waiting_transcript"||status?.state==="transcribing";
    }catch{return false;}
  }
  async prepare(source:MeetingTranscriptSource,signal:AbortSignal):Promise<OwnedSpeechInput>{
    if(!this.authorized(source)||!Number.isSafeInteger(source.sizeBytes)||(source.sizeBytes-HEADER)%2!==0||source.sizeBytes<=HEADER||source.sizeBytes>MAX_AUDIO||source.relativePath!==`uploads/${source.attachmentId}-recording.wav`||!sameSource(this.completion.pendingSource(source.recordId)??{} as MeetingTranscriptSource,source))throw Error("Speech source unavailable.");
    signal.throwIfAborted();
    const root=realpathSync(this.db.workspaceDir),original=resolve(root,source.relativePath);
    if(!original.startsWith(root+sep))throw Error("Speech source unavailable.");
    const originalId=identity(regular(original,source.sizeBytes));
    // The default copy stays in this canonical workspace (not in uploads,
    // backups or a shared system temp root). An interrupted run may leave
    // plaintext; removal inventory lists the directory as uncertain, never
    // authorizes deleting another run from its name alone.
    const copyRoot=this.tempRoot===undefined?root:realpathSync(this.tempRoot);
    const own=await this.seal(copyRoot,".solum-speech-",source.sizeBytes,signal,()=>{
      try{return this.authorized(source)&&identity(regular(original,source.sizeBytes))===originalId;}catch{return false;}
    },async target=>{
      const originalFile=await open(original,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        if(identity(await originalFile.stat({bigint:true}))!==originalId)throw Error("Speech source changed.");
        const hash=createHash("sha256"),buffer=Buffer.alloc(256*1024);
        for(let pos=0;pos<source.sizeBytes;){
          signal.throwIfAborted();
          if(pos%(4*1024*1024)===0&&!this.authorized(source))throw Error("Speech source changed.");
          const {bytesRead}=await originalFile.read(buffer,0,Math.min(buffer.length,source.sizeBytes-pos),pos);
          if(!bytesRead)throw Error("Speech source changed.");
          hash.update(buffer.subarray(0,bytesRead));
          for(let written=0;written<bytesRead;){const result=await target.write(buffer,written,bytesRead-written,pos+written);if(!result.bytesWritten)throw Error("Speech copy incomplete.");written+=result.bytesWritten;}
          pos+=bytesRead;
        }
        if(identity(await originalFile.stat({bigint:true}))!==originalId||identity(regular(original,source.sizeBytes))!==originalId)throw Error("Speech source changed.");
        return hash.digest("hex");
      }finally{await originalFile.close();}
    });
    let started=false;
    return {sourceDigest:own.digest,current:own.current,release:own.release,
      transcribe:async(claim:MeetingTranscriptClaim,abort:AbortSignal,renew:()=>boolean)=>{
        if(started||abort.aborted||!sameSource(claim,source)||claim.sourceDigest!==own.digest||!own.current())return failed("invalidFile");
        started=true;
        return own.listen(source.language??locale(this.db),abort,renew,source.recordId);
      }};
  }
  /** Not in incognito, whose promise is that nothing of the user gets on the disk, and the helper needs a file. */
  private mayHear(key:string):boolean{
    try{return this.available()&&workspaceKey(this.db)===key&&!isIncognito(this.db);}catch{return false;}
  }
  async language(language:string,signal:AbortSignal):Promise<SpeechFailure|undefined>{
    const key=workspaceKey(this.db),root=realpathSync(this.db.workspaceDir);
    // The helper looks at the permission of macOS and at the language before it looks at the file. This one is not there, so it hears nothing.
    const answer=await this.launch(root,join(root,`${SPOKEN_FOLDER}none-${randomUUID()}`),language,()=>this.mayHear(key),signal).over as {status:string;code?:SpeechFailure};
    // Without an answer of the helper, nothing is known.
    if(signal.aborted||!this.mayHear(key))return "helperUnavailable";
    return answer.status!=="failed"?"recognitionFailed":answer.code==="invalidFile"?undefined:answer.code;
  }
  async hear(sound:Buffer,language:string,signal:AbortSignal):Promise<Spoken>{
    const key=workspaceKey(this.db),still=()=>this.mayHear(key);
    if(!isSpokenSound(sound)||!still())return {reason:"invalidFile"};
    let own:Sealed;
    try{
      own=await this.seal(realpathSync(this.tempRoot??this.db.workspaceDir),SPOKEN_FOLDER,sound.length,signal,still,async target=>{await target.writeFile(sound);return createHash("sha256").update(sound).digest("hex");});
    }catch{return {reason:signal.aborted||!still()?"cancelled":"recognitionFailed"};}
    let answer:{status:string;code?:SpeechFailure;lines?:{text:string}[];missing?:number[]};
    try{answer=await own.listen(language,signal,()=>true) as typeof answer;}catch{answer={status:"failed",code:"recognitionFailed"};}
    const ended=signal.aborted||!own.current();
    await own.release();
    if(ended||answer.status==="cancelled")return {reason:"cancelled"};
    if(answer.status!=="transcribedPieces")return {reason:answer.status==="timedOut"?"timedOut":answer.code??"recognitionFailed"};
    const lines=answer.lines!.map(line=>line.text),gaps=answer.missing!.length;
    return gaps&&!lines.length?{reason:"recognitionFailed"}:{lines,gaps};
  }
  /** The only way in which the helper is started. `stop` ends exactly this child, and `over` comes only after it is gone. */
  private launch(cwd:string,path:string,language:string,ready:()=>boolean,abort:AbortSignal):{over:Promise<unknown>;stop():void}{
    let child:Child|undefined;
    const stop=()=>{if(child&&child.exitCode===null&&child.signalCode===null){try{child.kill("SIGKILL");}catch{/* retain ownership until close confirms reaping */}}};
    const live=()=>ready()&&!abort.aborted;
    const input=Buffer.from(JSON.stringify([1,"transcribeOnDevice",path,language,Math.max(1,Math.min(120_000,this.timeoutMs))])+"\n");
    if(input.length>MAX_REQUEST||!live())return {over:Promise.resolve(failed("invalidFile")),stop};
    const over=new Promise<unknown>(resolve=>{
      let output:Buffer[]=[],bytes=0,invalid=false,timedOut=false;
      try{child=spawn(this.helper.path,[],{cwd,env:{PATH:"/usr/bin:/bin"},stdio:["pipe","pipe","ignore"],windowsHide:true});}
      catch{resolve(failed("helperUnavailable"));return;}
      const owned=child;
      const refuse=()=>{invalid=true;stop();};
      const timer=setTimeout(()=>{timedOut=true;refuse();},Math.min(124_000,this.timeoutMs+1_000));
      const poll=setInterval(()=>{if(!live())refuse();},250);
      abort.addEventListener("abort",refuse,{once:true});
      owned.on("error",refuse);owned.stdin.on("error",refuse);owned.stdout.on("error",refuse);
      owned.stdout.on("data",(part:Buffer)=>{if(invalid)return;bytes+=part.length;if(bytes>MAX_REPLY){output=[];refuse();}else output.push(part);});
      owned.once("close",(code,childSignal)=>{
        clearTimeout(timer);clearInterval(poll);abort.removeEventListener("abort",refuse);
        child=undefined;
        resolve(abort.aborted?{version:1,status:"cancelled"}:timedOut?{version:1,status:"timedOut"}:invalid||code!==0||childSignal?failed():speechTerminal(Buffer.concat(output,bytes)));
      });
      if(!live())refuse();else owned.stdin.end(input);
    });
    return {over,stop};
  }
  /** Writes the sound into a private folder of its own, and holds it unchanged until it is released. `still` is asked again and again. */
  private async seal(root:string,folder:".solum-speech-"|typeof SPOKEN_FOLDER,size:number,signal:AbortSignal,still:()=>boolean,write:(target:FileHandle)=>Promise<string>):Promise<Sealed>{
    const dir=await mkdtemp(join(root,folder));
    const dirId=objectIdentity(lstatSync(dir,{bigint:true})),copy=join(dir,"recording.wav");
    let fileId:string|undefined;
    try{
      await chmod(dir,0o700);if(!privateDir(dir,dirId))throw Error("Speech copy unavailable.");
      let digest:string;
      const target=await open(copy,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      try{
        fileId=objectIdentity(await target.stat({bigint:true}));
        digest=await write(target);
        await target.sync();await target.chmod(0o400);
      }finally{await target.close();}
      const sealedId=identity(regular(copy,size));
      // Verify the actual immutable owned copy, not only the bytes passed to write().
      const checkFile=await open(copy,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        const hash=createHash("sha256"),buffer=Buffer.alloc(256*1024);
        if(identity(await checkFile.stat({bigint:true}))!==sealedId)throw Error("Speech copy changed.");
        for(let pos=0;pos<size;){
          signal.throwIfAborted();const {bytesRead}=await checkFile.read(buffer,0,Math.min(buffer.length,size-pos),pos);
          if(!bytesRead)throw Error("Speech copy changed.");
          hash.update(buffer.subarray(0,bytesRead));pos+=bytesRead;
        }
        const header=Buffer.alloc(HEADER);await fill(checkFile,header,0);
        if(!header.equals(wavHeader(size-HEADER))||hash.digest("hex")!==digest||identity(await checkFile.stat({bigint:true}))!==sealedId)throw Error("Speech copy changed.");
      }finally{await checkFile.close();}
      let child:ReturnType<DaemonSpeechOwner["launch"]>|undefined,released=false;
      const current=()=>{
        try{return !released&&still()&&privateDir(dir,dirId)&&identity(regular(copy,size))===sealedId;}catch{return false;}
      };
      let pieceOwned:{path:string;id:string}|undefined;
      const removePiece=async()=>{
        if(!pieceOwned)return;
        const piece=pieceOwned;
        if(!privateDir(dir,dirId)||objectIdentity(lstatSync(piece.path,{bigint:true}))!==piece.id||realpathSync(piece.path)!==piece.path)throw Error("Owned speech piece changed.");
        await unlink(piece.path);pieceOwned=undefined;
      };
      return {digest,current,
        listen:async(language,abort,renew,id)=>{
          const total=size-HEADER;
          const lines:{ms:number;text:string}[]=[],missing:number[]=[];
          let chars=0,bytes=0,consecutiveMissing=0;
          const progress=(pos:number)=>{if(id)this.liveProgress={id,doneMs:Math.floor(pos/32),totalMs:Math.ceil(total/32)};};
          progress(0);
          const owned=await open(copy,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
          try{
            for(let pos=0;pos<total;){
              if(abort.aborted||!current()||!renew())return {version:1,status:"cancelled"};
              const sound=Buffer.alloc(Math.min(MOST*FRAME,total-pos));await fill(owned,sound,HEADER+pos);
              if(identity(await owned.stat({bigint:true}))!==sealedId||!current())return failed("invalidFile");
              const length=speechPieceEnd(sound,pos+sound.length===total);
              if(!Number.isSafeInteger(length)||length<=0||length>sound.length||length%2!==0)return failed("invalidFile");
              let path=copy,pieceCurrent=current;
              if(pos!==0||length!==total){
                path=join(dir,"piece.wav");
                const payload=Buffer.concat([wavHeader(length),sound.subarray(0,length)]),expected=createHash("sha256").update(payload).digest("hex");
                const target=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
                try{pieceOwned={path,id:objectIdentity(await target.stat({bigint:true}))};await target.writeFile(payload);await target.sync();await target.chmod(0o400);}finally{await target.close();}
                const pieceId=identity(regular(path,payload.length));
                const verified=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
                try{
                  const readback=Buffer.alloc(payload.length);await fill(verified,readback,0);
                  if(createHash("sha256").update(readback).digest("hex")!==expected||identity(await verified.stat({bigint:true}))!==pieceId)return failed("invalidFile");
                }finally{await verified.close();}
                pieceCurrent=()=>{try{return current()&&identity(regular(path,payload.length))===pieceId;}catch{return false;}};
              }
              let verdict:Record<string,unknown>|undefined;
              try{
                for(let attempt=0;attempt<2;attempt++){
                  if(abort.aborted||!pieceCurrent()||!renew())return {version:1,status:"cancelled"};
                  child=this.launch(dir,path,language,pieceCurrent,abort);
                  verdict=await child.over as Record<string,unknown>;
                  if(abort.aborted||!pieceCurrent())return {version:1,status:"cancelled"};
                  // Native permission, language and explicit cancellation are definitive, not retried.
                  if(!(verdict.status==="timedOut"||verdict.status==="failed"&&verdict.code==="recognitionFailed"))break;
                  if(length===total)break; // retain the existing one-file single-attempt contract
                }
              }finally{await removePiece();}
              if(!verdict)return failed();
              if(verdict.status==="cancelled")return verdict;
              if(verdict.status==="transcribed"&&typeof verdict.text==="string"){
                const text=verdict.text.replace(/\s+/gu," ").trim();consecutiveMissing=0;
                if(text){
                  chars+=text.length;bytes+=Buffer.byteLength(text,"utf8");
                  if(chars>TRANSCRIPT_LIMITS.characters||bytes>MAX_REPLY||lines.length+missing.length>=TRANSCRIPT_LIMITS.lines)return failed("transcriptTooLarge");
                  lines.push({ms:Math.floor(pos/32),text});
                }
              }else if(verdict.status==="failed"&&verdict.code==="emptyTranscript"){consecutiveMissing=0;}
              else if(verdict.status==="timedOut"||verdict.status==="failed"&&verdict.code==="recognitionFailed"){
                if(length===total)return verdict;
                if(lines.length+missing.length>=TRANSCRIPT_LIMITS.lines||++consecutiveMissing>=3)return failed("recognitionFailed");
                missing.push(Math.floor(pos/32));
              }else return verdict;
              pos+=length;progress(pos);
            }
            if(abort.aborted||!current()||!renew())return {version:1,status:"cancelled"};
            return {version:1,status:"transcribedPieces",lines,missing};
          }finally{await owned.close();}
        },
        release:async()=>{released=true;child?.stop();await child?.over;this.liveProgress=undefined;await removePiece();await removeOwned(dir,dirId,copy,fileId);}
      };
    }catch(error){await removeOwned(dir,dirId,copy,fileId).catch(()=>{});throw error;}
  }
}

/** One exact enrolled local job; no startup replay, no automatic retry, no renderer-provided path. */
export class NativeSpeechService{
  private readonly completion:MeetingCompletion;
  private readonly worker?:NativeSpeechCompletion;
  private active?:{id:string;abort:AbortController;promise:Promise<MeetingCompletionStatus|null>};
  /** A message that is spoken, and the languages that this Mac was found to recognize. A failure forgets one, since macOS can change its mind. */
  private spoken?:{abort:AbortController;promise:Promise<Spoken>};
  private checking?:Promise<unknown>;
  private readonly checks=new AbortController();
  private readonly known=new Set<string>();
  private closed=false;
  constructor(db:OneDb,private readonly owner?:NativeSpeechOwner&Partial<SpokenOwner>){this.completion=new MeetingCompletion(db);if(owner)this.worker=new NativeSpeechCompletion(db,owner);}
  offer(id:string):MeetingCompletionStatus|null{
    if(this.closed)return this.completion.status(id);
    if(!this.completion.pendingSource(id))return this.completion.status(id);
    if(!this.worker)return this.completion.failPending(id,"helperUnavailable");
    if(this.active)return this.active.id===id?this.completion.status(id):this.completion.failPending(id,"busy");
    // A recording waits for the short message that is recognized now, and does not fail because of it.
    const abort=new AbortController(),worker=this.worker,spoken=this.spoken?.promise;
    const promise=(spoken?spoken.catch(()=>{}).then(()=>worker.run(id,abort.signal)):worker.run(id,abort.signal)).then(status=>status??this.completion.failPending(id,"recognitionFailed"));
    const active={id,abort,promise};this.active=active;
    void promise.finally(()=>{if(this.active===active)this.active=undefined;}).catch(()=>{});
    return this.completion.status(id);
  }
  get available(){try{return !this.closed&&!!this.owner&&(this.owner.available?.()??true);}catch{return false;}}
  canRetry(id:string){return this.available&&!this.active&&this.completion.canRetry(id);}
  progress(id:string){return this.active?.id===id?this.owner?.progress?.(id):undefined;}
  retry(id:string,language?:string):MeetingCompletionStatus|null{
    if(this.closed||this.active)return null;
    return this.completion.retry(id,language)?this.offer(id):null;
  }
  cancel(id:string):MeetingCompletionStatus|null{
    const status=this.completion.cancel(id);if(this.active?.id===id)this.active.abort.abort();return status;
  }
  /** Whether a message can be spoken here at all. Which language, `language` says. */
  get hears(){return this.available&&!!this.owner?.hear;}
  /** Nothing when this Mac recognizes the language by itself. No sound is needed for that. */
  async language(language:string):Promise<SpeechFailure|undefined>{
    if(!this.hears)return "helperUnavailable";
    if(this.active)return "busy";
    if(this.known.has(language))return;
    const mine=(this.checking??Promise.resolve()).then(()=>this.known.has(language)?undefined:this.owner!.language!(language,AbortSignal.any([this.checks.signal,AbortSignal.timeout(CHECK_MS)]))).catch(():SpeechFailure=>"recognitionFailed");
    this.checking=mine;
    const problem=await mine;
    if(!problem)this.known.add(language);
    return problem;
  }
  /** One message at a time, and none while a recording is transcribed. The sound is only in the arguments and in the file of the owner. */
  async hear(sound:Buffer,language:string,signal:AbortSignal):Promise<Spoken>{
    if(!this.hears)return {reason:"helperUnavailable"};
    if(this.active||this.spoken)return {reason:"busy"};
    const abort=new AbortController(),deadline=AbortSignal.timeout(SPOKEN_DEADLINE_MS);
    const promise=this.owner!.hear!(sound,language,AbortSignal.any([signal,abort.signal,deadline]));
    const mine=this.spoken={abort,promise};
    let heard:Spoken;
    // It stays taken, as for a recording: nothing says that the helper and the file are gone.
    try{heard=await promise;}catch{return {reason:"recognitionFailed"};}
    if(this.spoken===mine)this.spoken=undefined;
    if("reason" in heard){
      if(heard.reason!=="cancelled")this.known.delete(language);
      else if(deadline.aborted&&!signal.aborted&&!abort.signal.aborted)return {reason:"timedOut"};
    }
    return heard;
  }
  async close():Promise<void>{
    this.closed=true;this.checks.abort();this.spoken?.abort.abort();
    await Promise.all([this.spoken?.promise.catch(()=>{}),this.checking,this.finish()]);
  }
  private async finish():Promise<void>{const active=this.active;if(active){active.abort.abort();await active.promise.catch(()=>{});}}
  /** Internal only, for shutdown/fixture assertions. */
  running(){return this.active?.promise;}
}
