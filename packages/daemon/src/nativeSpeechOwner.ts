import {spawn,type ChildProcessByStdio} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {constants,lstatSync,realpathSync,openSync,readSync,closeSync,fstatSync,type BigIntStats} from "node:fs";
import {open,chmod,rm,rmdir,type FileHandle} from "node:fs/promises";
import {dirname,join,resolve,sep,isAbsolute} from "node:path";
import type {Readable,Writable} from "node:stream";
import {ANY_LANGUAGE,AUDIO,RECORDING_LIMITS,isIncognito,wavHeader,TRANSCRIPT_LIMITS,appLanguage,getSettings,MeetingCompletion,NativeSpeechCompletion,SPEECH_FAILURES,SPOKEN,workspaceKey,openPlain,READ_NOW,type OneDb,type NativeSpeechOwner,type OwnedSpeechInput,type MeetingTranscriptSource,type MeetingTranscriptClaim,type MeetingCompletionStatus,type SpeechFailure} from "@solum/core";
import {makeSpeechCopy,privateMode} from "./speechCopies.js";
import {hearIn,type Heard} from "./spokenLanguages.js";

const HEADER=44,MAX_AUDIO=HEADER+RECORDING_LIMITS.seconds*AUDIO.bytesPerSecond,MAX_REPLY=2*1024*1024,MAX_REQUEST=8*1024;
/** The longest message that is spoken, as in the app, and how long solumd works on one before it gives up. */
const SPOKEN_MS=120_000,SPOKEN_BYTES=HEADER+SPOKEN_MS/1000*AUDIO.bytesPerSecond,SPOKEN_DEADLINE_MS=125_000,CHECK_MS=10_000;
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
  return stat.isDirectory()&&objectIdentity(stat)===id&&realpathSync(path)===path&&privateMode(stat);
}
const regular=(p:string,bytes:number):BigIntStats=>{
  const stat=lstatSync(p,{bigint:true});
  if(!stat.isFile()||stat.nlink!==1n||stat.size!==BigInt(bytes)||realpathSync(p)!==p)throw Error("Speech source changed.");
  return stat;
};
const sameSource=(a:MeetingTranscriptSource,b:MeetingTranscriptSource)=>a.recordId===b.recordId&&a.attachmentId===b.attachmentId&&a.workspaceKey===b.workspaceKey&&a.relativePath===b.relativePath&&a.sizeBytes===b.sizeBytes&&a.language===b.language;
const failed=(code:string="recognitionFailed")=>({version:1,status:"failed",code});

export interface TrustedHelper{path:string;current():boolean}
/** One piece for a program that is not the helper of the Mac app. `dir` is the private folder of the copy. */
export interface SpeechJob{dir:string;sound:string;lengthMs:number;language:string;/** It has failed on this piece before. */again:boolean;ready:()=>boolean;abort:AbortSignal;told:(pid:number)=>void}
/** Another program that turns the same private copy into text, such as whisper.cpp. Everything about the file, the end and the claim stays here. */
export interface SpeechProgram extends TrustedHelper{
  /** The file in the private folder that it writes the words into. It is made and noted before. */
  readonly words:"words.json";
  /** How long it may take for one piece. */
  readonly pieceMs:number;
  /** Ends as the helper does, with `lines` in the time of the piece when it knows when something was said. `over` comes only after it is gone. */
  run(job:SpeechJob):{over:Promise<unknown>;stop():void};
}
/** Only the managed launcher may name its exact sibling packaged resource. No PATH/config/HTTP fallback, no credentials. */
export const installedSpeechHelper=(hint:string|undefined,entry=process.argv[1])=>installedHelper(hint,["speech","bin","solum-local-speech-file"],entry);
/** The same for the part that looks at the screen. */
export const installedCaptureHelper=(hint:string|undefined,entry=process.argv[1])=>installedHelper(hint,["capture","bin","solum-native-screen"],entry);
/** The same program once more beside it, for the sound of a call. macOS tells them apart only by their file, see NativeCaptureOwner. */
export const installedMeetingHelper=(hint:string|undefined,entry=process.argv[1])=>installedHelper(hint&&join(dirname(hint),"solum-native-meeting"),["capture","bin","solum-native-meeting"],entry);
function installedHelper(hint:string|undefined,parts:string[],entry:string|undefined):TrustedHelper|undefined{
  if(process.platform!=="darwin"||!hint||!entry||!isAbsolute(hint))return;
  try{
    const canonicalEntry=realpathSync(entry);
    const suffix=sep+"Contents"+sep+"Resources"+sep+"daemon"+sep+"daemon"+sep+"dist"+sep+"server.js";
    if(!canonicalEntry.endsWith(suffix))return;
    const root=dirname(dirname(dirname(dirname(canonicalEntry))));
    const exact=join(root,...parts);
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
    if(object.status==="transcribed"&&typeof object.text==="string"&&(keys==="status,text,version"||keys==="confidence,spokenMs,status,text,version"&&share(object.confidence)&&Number.isSafeInteger(object.spokenMs)))return object;
    if(object.status==="languages"&&keys==="languages,status,version"&&Array.isArray(object.languages)&&object.languages.length>0&&object.languages.every(tag=>typeof tag==="string"))return object;
    if(object.status==="failed"&&keys==="code,status,version"&&typeof object.code==="string"&&SPEECH_FAILURES.includes(object.code as never))return object;
    if(["cancelled","timedOut"].includes(String(object.status))&&keys==="status,version")return object;
  }catch{/* no raw text, paths or OS errors */}
  return failed();
}
const share=(value:unknown)=>typeof value==="number"&&value>=0&&value<=1;
const TAG=/^[a-z]{2,3}-[A-Z]{2}$/;
/** The language that somebody has said they speak, or else the one that Solum finds in what it hears. */
export const spokenLanguage=(db:OneDb):string=>getSettings(db).general.voiceLanguage||ANY_LANGUAGE;
/** Windows can hold a file for a moment after the program that had it is gone. */
const removeFile=(path:string)=>rm(path,{maxRetries:process.platform==="win32"?10:0});
/** Nothing at all, as from a microphone that is switched off. A program can hear words in it. */
export function isSilent(sound:Buffer):boolean{
  for(let i=0;i+1<sound.length;i+=2)if(Math.abs(sound.readInt16LE(i))>8)return false;
  return true;
}
/** The claim of a transcription is renewed between two pieces, and one piece can take longer than it holds. */
const RENEW_MS=30_000;
function every(ms:number,ask:()=>boolean):()=>boolean{
  let last=Date.now(),held=true;
  return ()=>{if(held&&Date.now()-last>=ms){last=Date.now();held=ask();}return held;};
}
async function removeOwned(dir:string,dirId:string,copy:string,fileId?:string){
  if(objectIdentity(lstatSync(dir,{bigint:true}))!==dirId||realpathSync(dir)!==dir)throw Error("Owned speech folder changed.");
  if(fileId){
    const actual=lstatSync(copy,{bigint:true});
    if(!actual.isFile()||objectIdentity(actual)!==fileId||realpathSync(copy)!==copy)throw Error("Owned speech copy changed.");
    await removeFile(copy);
  }
  await rmdir(dir);
}

/** One whole WAV of at most two minutes, exactly in the format of a recording. Nothing else gets to the helper. */
export const isSpokenSound=(sound:Buffer):boolean=>sound.length>HEADER&&sound.length<=SPOKEN_BYTES&&(sound.length-HEADER)%2===0&&sound.subarray(0,HEADER).equals(wavHeader(sound.length-HEADER));
/** The request of the app with it as base64. */
export const SPOKEN_REQUEST_BYTES=Math.ceil(SPOKEN_BYTES/3)*4+1024;
/** The words of each piece of the sound, and how many pieces are missing. Or why there are none. `heard` only when Solum had to find out the language. */
export type Spoken={lines:string[];gaps:number;heard?:Heard}|{reason:SpeechFailure|"cancelled"|"timedOut"};
/** What the helper can do besides a recording: a message that was spoken, and what is said in a file. Nothing of that is ever in the database. */
export interface SpokenOwner{
  /** False when a message that is spoken would wait too long for it. */
  readonly messages?:boolean;
  /** Which languages this Mac listens for, for `auto` the ones that somebody here may speak. Or why it does not. No sound, no file and no question of macOS. */
  languages(language:string,signal:AbortSignal):Promise<readonly string[]|SpeechFailure>;
  /** How long it may take for a file with so many bytes. */
  patienceMs?(bytes:number):number;
  /** `before`: what was heard right before it in the same sound. Rejects only when the file of the sound could not be removed for sure. */
  hear(sound:Buffer,language:string,signal:AbortSignal,before?:Heard):Promise<Spoken>;
}

/** A sealed private copy of a sound, which only the helper gets. */
interface Sealed{
  digest:string;current():boolean;
  listen(languages:readonly string[],abort:AbortSignal,renew:()=>boolean,more?:{id?:string;before?:Heard}):Promise<unknown>;
  /** Reaps the helper, and removes exactly this copy. */
  release():Promise<void>;
}

/** Private daemon-only constructor. Production always uses installedSpeechHelper; tests supply an owned synthetic executable. */
export class DaemonSpeechOwner implements NativeSpeechOwner,SpokenOwner{
  readonly maximumSourceBytes=MAX_AUDIO;
  private readonly program?:SpeechProgram;
  deadlineMs(source:MeetingTranscriptSource):number{
    // On a slow computer without a graphics card it can take several times as long as the recording is.
    if(this.program)return Math.min(8*3600_000,Math.ceil((source.sizeBytes-HEADER)/AUDIO.bytesPerSecond*1000)*12+2*this.program.pieceMs);
    return Math.min(8*3600_000,Math.max(125_000,Math.ceil((source.sizeBytes-HEADER)/AUDIO.bytesPerSecond*1000)*4+125_000));
  }
  private liveProgress?:{id:string;doneMs:number;totalMs:number};
  progress(id:string){const p=this.liveProgress;return p?.id===id?{doneMs:p.doneMs,totalMs:p.totalMs}:undefined;}
  available(){return this.stillOwned()&&this.helper.current();}
  private readonly completion:MeetingCompletion;
  constructor(private readonly db:OneDb,private readonly helper:TrustedHelper|SpeechProgram,private readonly stillOwned:()=>boolean,private readonly tempRoot?:string,private readonly timeoutMs=120_000){this.completion=new MeetingCompletion(db);if("run" in helper)this.program=helper;}
  /** A spoken message needs an answer at once, so only the helper of the Mac app does that. */
  get messages(){return !this.program;}
  patienceMs(bytes:number){return this.program?Math.ceil(bytes/AUDIO.bytesPerSecond*1000)*12+2*this.program.pieceMs:3*SPOKEN_DEADLINE_MS;}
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
    // backups or a shared system temp root). A run that is cut off leaves it,
    // and the next start removes exactly what its note proves: speechCopies.ts.
    const copyRoot=this.tempRoot===undefined?root:realpathSync(this.tempRoot);
    const own=await this.seal(copyRoot,source.sizeBytes,signal,()=>{
      try{return this.authorized(source)&&identity(regular(original,source.sizeBytes))===originalId;}catch{return false;}
    },async target=>{
      const originalFile=await openPlain(original,READ_NOW);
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
        const languages=await this.candidates(source.language??ANY_LANGUAGE,own.current,abort);
        if(typeof languages==="string")return abort.aborted?{version:1,status:"cancelled"}:failed(languages);
        const {heard,...terminal}=await own.listen(languages,abort,renew,{id:source.recordId}) as {heard?:Heard};
        return !source.language&&heard?{...terminal,language:heard.language}:terminal;
      }};
  }
  /** Not in incognito, whose promise is that nothing of the user gets on the disk, and the helper needs a file. */
  private mayHear(key:string):boolean{
    try{return this.available()&&workspaceKey(this.db)===key&&!isIncognito(this.db);}catch{return false;}
  }
  /** What the helper has found for `auto`, and for which languages that Solum knows of. */
  private found?:{known:string;languages:readonly string[]};
  /** In which languages a sound is heard. whisper.cpp finds the language by itself. */
  private async candidates(language:string,ready:()=>boolean,signal:AbortSignal):Promise<readonly string[]|SpeechFailure>{
    if(language!==ANY_LANGUAGE||this.program)return [language];
    const known=[...new Set([getSettings(this.db).appearance.captionSpoken,SPOKEN[appLanguage(this.db)]])].filter(tag=>TAG.test(tag));
    if(this.found?.known===known.join())return this.found.languages;
    const answer=await this.ask(realpathSync(this.db.workspaceDir),[1,"spokenLanguages",known],ready,signal).over as {status:string;code?:SpeechFailure;languages?:string[]};
    if(answer.status!=="languages")return answer.code??"helperUnavailable";
    const languages=answer.languages!.filter(tag=>TAG.test(tag));
    if(!languages.length)return "onDeviceUnsupported";
    this.found={known:known.join(),languages};
    return languages;
  }
  async languages(language:string,signal:AbortSignal):Promise<readonly string[]|SpeechFailure>{
    const key=workspaceKey(this.db),may=()=>this.mayHear(key);
    // What was true a while ago can be changed in the settings of macOS.
    this.found=undefined;
    if(language===ANY_LANGUAGE||this.program){const languages=await this.candidates(language,may,signal);return signal.aborted||!may()?"helperUnavailable":languages;}
    const root=realpathSync(this.db.workspaceDir);
    // The helper looks at the permission of macOS and at the language before it looks at the file. This one is not there, so it hears nothing.
    const answer=await this.launch(root,join(root,`.solum-speech-none-${randomUUID()}`),language,may,signal).over as {status:string;code?:SpeechFailure};
    // Without an answer of the helper, nothing is known.
    if(signal.aborted||!may())return "helperUnavailable";
    return answer.status!=="failed"?"recognitionFailed":answer.code==="invalidFile"?[language]:answer.code!;
  }
  async hear(sound:Buffer,language:string,signal:AbortSignal,before?:Heard):Promise<Spoken>{
    const key=workspaceKey(this.db),still=()=>this.mayHear(key);
    if(!isSpokenSound(sound)||!still())return {reason:"invalidFile"};
    const languages=await this.candidates(language,still,signal);
    if(typeof languages==="string")return {reason:signal.aborted||!still()?"cancelled":languages};
    let own:Sealed;
    try{
      own=await this.seal(realpathSync(this.tempRoot??this.db.workspaceDir),sound.length,signal,still,async target=>{await target.writeFile(sound);return createHash("sha256").update(sound).digest("hex");});
    }catch{return {reason:signal.aborted||!still()?"cancelled":"recognitionFailed"};}
    let answer:{status:string;code?:SpeechFailure;lines?:{text:string}[];missing?:number[];heard?:Heard};
    try{answer=await own.listen(languages,signal,()=>true,{before}) as typeof answer;}catch{answer={status:"failed",code:"recognitionFailed"};}
    const ended=signal.aborted||!own.current();
    await own.release();
    if(ended||answer.status==="cancelled")return {reason:"cancelled"};
    if(answer.status!=="transcribedPieces")return {reason:answer.status==="timedOut"?"timedOut":answer.code??"recognitionFailed"};
    const lines=answer.lines!.map(line=>line.text),gaps=answer.missing!.length;
    return gaps&&!lines.length?{reason:"recognitionFailed"}:{lines,gaps,...(language===ANY_LANGUAGE&&answer.heard&&{heard:answer.heard})};
  }
  private launch(cwd:string,path:string,language:string,ready:()=>boolean,abort:AbortSignal,told?:(pid:number)=>void){
    return this.ask(cwd,[1,"transcribeOnDevice",path,language,Math.max(1,Math.min(120_000,this.timeoutMs))],ready,abort,told);
  }
  /** The only way in which the helper is started. `stop` ends exactly this child, and `over` comes only after it is gone. */
  private ask(cwd:string,request:unknown[],ready:()=>boolean,abort:AbortSignal,told?:(pid:number)=>void):{over:Promise<unknown>;stop():void}{
    let child:Child|undefined;
    const stop=()=>{if(child&&child.exitCode===null&&child.signalCode===null){try{child.kill("SIGKILL");}catch{/* retain ownership until close confirms reaping */}}};
    const live=()=>ready()&&!abort.aborted;
    const input=Buffer.from(JSON.stringify(request)+"\n");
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
      // It is told where the sound is only when the note says who reads it. Without that, a start after a crash could not know.
      try{if(owned.pid!==undefined&&live())told?.(owned.pid);}catch{refuse();}
      if(invalid||!live())refuse();else owned.stdin.end(input);
    });
    return {over,stop};
  }
  /** Writes the sound into a private folder of its own, and holds it unchanged until it is released. `still` is asked again and again. */
  private async seal(root:string,size:number,signal:AbortSignal,still:()=>boolean,write:(target:FileHandle)=>Promise<string>):Promise<Sealed>{
    const noted=await makeSpeechCopy(this.db,root),dir=noted.dir;
    const dirId=objectIdentity(lstatSync(dir,{bigint:true})),copy=join(dir,"recording.wav");
    let fileId:string|undefined;
    try{
      await chmod(dir,0o700);if(!privateDir(dir,dirId))throw Error("Speech copy unavailable.");
      let digest:string;
      const target=await open(copy,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      try{
        fileId=objectIdentity(await target.stat({bigint:true}));await noted.made("recording.wav",target);
        digest=await write(target);
        await target.sync();await target.chmod(0o400);
      }finally{await target.close();}
      const sealedId=identity(regular(copy,size));
      // Verify the actual immutable owned copy, not only the bytes passed to write().
      const checkFile=await openPlain(copy,READ_NOW);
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
      let child:{over:Promise<unknown>;stop():void}|undefined,released=false;
      const current=()=>{
        try{return !released&&still()&&privateDir(dir,dirId)&&identity(regular(copy,size))===sealedId;}catch{return false;}
      };
      let own:{path:string;id:string}[]=[];
      const removeOwn=async(only?:string)=>{
        for(const file of own.filter(({path})=>only===undefined||path===only)){
          if(!privateDir(dir,dirId)||objectIdentity(lstatSync(file.path,{bigint:true}))!==file.id||realpathSync(file.path)!==file.path)throw Error("Owned speech piece changed.");
          await removeFile(file.path);own=own.filter(other=>other!==file);
        }
      };
      const makeOwn=async(name:"piece.wav"|"words.json")=>{
        const path=join(dir,name),target=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
        try{own.push({path,id:objectIdentity(await target.stat({bigint:true}))});await noted.made(name,target);}catch(error){await target.close();throw error;}
        return {path,target};
      };
      return {digest,current,
        listen:async(languages,abort,renew,{id,before}={})=>{
          const total=size-HEADER;
          const lines:{ms:number;text:string}[]=[],missing:number[]=[];
          /** How much was said in each language. */
          const said=new Map<string,number>();
          let chars=0,bytes=0,consecutiveMissing=0,heard=before;
          const progress=(pos:number)=>{if(id)this.liveProgress={id,doneMs:Math.floor(pos/32),totalMs:Math.ceil(total/32)};};
          progress(0);
          const owned=await openPlain(copy,READ_NOW);
          try{
            for(let pos=0;pos<total;){
              if(abort.aborted||!current()||!renew())return {version:1,status:"cancelled"};
              const sound=Buffer.alloc(Math.min(MOST*FRAME,total-pos));await fill(owned,sound,HEADER+pos);
              if(identity(await owned.stat({bigint:true}))!==sealedId||!current())return failed("invalidFile");
              const length=speechPieceEnd(sound,pos+sound.length===total);
              if(!Number.isSafeInteger(length)||length<=0||length>sound.length||length%2!==0)return failed("invalidFile");
              let path=copy,pieceCurrent=current;
              if(pos!==0||length!==total){
                const payload=Buffer.concat([wavHeader(length),sound.subarray(0,length)]),expected=createHash("sha256").update(payload).digest("hex");
                const made=await makeOwn("piece.wav"),{target}=made;path=made.path;
                try{await target.writeFile(payload);await target.sync();await target.chmod(0o400);}finally{await target.close();}
                const pieceId=identity(regular(path,payload.length));
                const verified=await openPlain(path,READ_NOW);
                try{
                  const readback=Buffer.alloc(payload.length);await fill(verified,readback,0);
                  if(createHash("sha256").update(readback).digest("hex")!==expected||identity(await verified.stat({bigint:true}))!==pieceId)return failed("invalidFile");
                }finally{await verified.close();}
                pieceCurrent=()=>{try{return current()&&identity(regular(path,payload.length))===pieceId;}catch{return false;}};
              }
              let verdict:Record<string,unknown>|undefined,language="";
              const {program}=this,silent=program&&isSilent(sound.subarray(0,length)),held=program?every(RENEW_MS,renew):()=>true,cancelled={version:1,status:"cancelled"};
              const understand=async(language:string):Promise<Record<string,unknown>>=>{
                let verdict:Record<string,unknown>=failed();
                for(let attempt=0;attempt<2;attempt++){
                  if(abort.aborted||!pieceCurrent()||!renew())return cancelled;
                  if(program){
                    const words=await makeOwn(program.words);await words.target.close();
                    child=program.run({dir,sound:path,lengthMs:Math.ceil(length/32),language,again:attempt>0,ready:()=>pieceCurrent()&&held(),abort,told:pid=>noted.helper(pid)});
                    try{verdict=await child.over as Record<string,unknown>;}finally{await removeOwn(words.path);}
                  }else{
                    child=this.launch(dir,path,language,pieceCurrent,abort,pid=>noted.helper(pid));
                    verdict=await child.over as Record<string,unknown>;
                  }
                  if(abort.aborted||!pieceCurrent())return cancelled;
                  // Native permission, language and explicit cancellation are definitive, not retried.
                  if(!(verdict.status==="timedOut"||verdict.status==="failed"&&verdict.code==="recognitionFailed"))break;
                  if(length===total&&!program)break; // retain the existing one-file single-attempt contract
                }
                return verdict;
              };
              try{
                if(silent)verdict=failed("emptyTranscript");
                else{const answer=await hearIn(languages,heard,understand);({verdict}=answer);if(answer.heard){({heard}=answer);({language}=answer.heard);}}
              }finally{await removeOwn();}
              if(verdict.status==="cancelled")return verdict;
              if(verdict.status==="transcribed"&&typeof verdict.text==="string"){
                consecutiveMissing=0;
                const spoken=program&&Array.isArray(verdict.lines)?verdict.lines as {ms:number;text:string}[]:[{ms:0,text:verdict.text}];
                for(const line of spoken){
                  const text=line.text.replace(/\s+/gu," ").trim();
                  if(!text)continue;
                  chars+=text.length;bytes+=Buffer.byteLength(text,"utf8");said.set(language,(said.get(language)??0)+text.length);
                  if(chars>TRANSCRIPT_LIMITS.characters||bytes>MAX_REPLY||lines.length+missing.length>=TRANSCRIPT_LIMITS.lines)return failed("transcriptTooLarge");
                  lines.push({ms:Math.floor(pos/32)+line.ms,text});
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
            const main=[...said].sort((a,b)=>b[1]-a[1])[0];
            return {version:1,status:"transcribedPieces",lines,missing,...(main&&TAG.test(main[0])&&{heard:{language:main[0],confidence:heard!.confidence}})};
          }finally{await owned.close();}
        },
        release:async()=>{released=true;child?.stop();await child?.over;this.liveProgress=undefined;
          // What does not go now stays noted, so the next start looks at it again.
          try{await removeOwn();await removeOwned(dir,dirId,copy,fileId);noted.end(true);}catch(error){noted.end(false);throw error;}}
      };
    }catch(error){await removeOwned(dir,dirId,copy,fileId).then(()=>noted.end(true),()=>noted.end(false));throw error;}
  }
}

/** One exact enrolled local job; no startup replay, no automatic retry but one after a sleep of the computer, no renderer-provided path. */
export class NativeSpeechService{
  private readonly completion:MeetingCompletion;
  private readonly worker?:NativeSpeechCompletion;
  private active?:{id:string;abort:AbortController;promise:Promise<MeetingCompletionStatus|null>};
  /** A message that is spoken or a piece of a file, and the languages that this Mac was found to recognize. A failure forgets one, since macOS can change its mind. */
  private spoken?:{abort:AbortController;promise:Promise<Spoken>;file:boolean};
  private checking?:Promise<unknown>;
  private readonly checks=new AbortController();
  private readonly known=new Map<string,readonly string[]>();
  /** What the last message was spoken in. Most people go on in that. */
  private lately?:Heard;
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
    if(this.closed||this.active||!this.completion.retry(id,language))return null;
    return this.offer(id);
  }
  cancel(id:string):MeetingCompletionStatus|null{
    const status=this.completion.cancel(id);if(this.active?.id===id)this.active.abort.abort();return status;
  }
  /** Whether a message can be spoken here at all. Which language, `language` says. */
  get hears(){return this.available&&!!this.owner?.hear&&this.owner.messages!==false;}
  /** Whether what is said in a file can be written down here. Nobody waits for that as for a message. */
  get writes(){return this.available&&!!this.owner?.hear;}
  /** The languages that this Mac listens for by itself, or why it does not. No sound is needed for that. */
  async languages(language:string):Promise<readonly string[]|SpeechFailure>{
    if(!this.writes)return "helperUnavailable";
    if(this.active)return "busy";
    const mine=(this.checking??Promise.resolve()).then(()=>this.known.get(language)??this.owner!.languages!(language,AbortSignal.any([this.checks.signal,AbortSignal.timeout(CHECK_MS)]))).catch(():SpeechFailure=>"recognitionFailed");
    this.checking=mine;
    const found=await mine;
    if(typeof found!=="string")this.known.set(language,found);
    return found;
  }
  /**
   * One at a time, and none while a recording is transcribed. The sound is only in the arguments and in the file of the owner. `file`: it is
   * a piece of one, which makes way for somebody who speaks and can be given again after that.
   */
  async hear(sound:Buffer,language:string,signal:AbortSignal,{file=false,before=file?undefined:this.lately}:{file?:boolean;before?:Heard}={}):Promise<Spoken>{
    if(!(file?this.writes:this.hears))return {reason:"helperUnavailable"};
    if(!file&&this.spoken?.file){this.spoken.abort.abort();await this.spoken.promise.catch(()=>{});}
    if(this.active||this.spoken)return {reason:"busy"};
    const abort=new AbortController(),deadline=AbortSignal.timeout(file&&this.owner!.patienceMs?.(sound.length)||SPOKEN_DEADLINE_MS);
    const promise=this.owner!.hear!(sound,language,AbortSignal.any([signal,abort.signal,deadline]),before);
    const mine=this.spoken={abort,promise,file};
    let heard:Spoken;
    // It stays taken, as for a recording: nothing says that the helper and the file are gone.
    try{heard=await promise;}catch{return {reason:"recognitionFailed"};}
    if(this.spoken===mine)this.spoken=undefined;
    if("reason" in heard){
      if(heard.reason!=="cancelled")this.known.delete(language);
      else if(signal.aborted||this.closed)return heard;
      else if(abort.signal.aborted)return {reason:"busy"};
      else if(deadline.aborted)return {reason:"timedOut"};
    }else if(!file)this.lately=heard.heard;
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
