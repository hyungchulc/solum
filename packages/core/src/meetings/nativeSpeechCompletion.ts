import type { OneDb } from "../db/oneDb.js";
import { afterWorking } from "../scheduler/workTime.js";
import { NativeMeetingRecorder,type NativeMeetingDriver } from "./nativeRecorder.js";
import { MeetingCompletion,type MeetingCompletionStatus,type MeetingTranscriptClaim,type MeetingTranscriptSource } from "./meetingCompletion.js";

/**
 * Trusted native internal seam, not an RPC or a model tool. The installed
 * native host must independently verify explicit local transcription opt-in,
 * existing Speech TCC grant (the native helper independently checks this before recognition), the exact helper and sealed local
 * immutable-copy identity. No permission request or cloud fallback.
 */
export interface NativeSpeechOwner {
  /** A segmented owner may handle larger sealed recordings with a bounded total wall deadline. */
  maximumSourceBytes?:number;
  deadlineMs?(source:MeetingTranscriptSource):number;
  progress?(id:string):{doneMs:number;totalMs:number}|undefined;
  available?():boolean;
  authorized(source:MeetingTranscriptSource):boolean;
  /** Rejecting prepare must clean up any partially created owned copy itself. */
  prepare(source:MeetingTranscriptSource,signal:AbortSignal):Promise<OwnedSpeechInput>;
}
export interface OwnedSpeechInput {
  sourceDigest:string;
  /** Rechecks immutable owned copy + authorization independently of DB. */
  current():boolean;
  /** Exact #301 single terminal envelope, no partial output. Resolves only after actual owned child exit. Enforce process bounds and cancellation; never launch a microphone. */
  transcribe(claim:MeetingTranscriptClaim,signal:AbortSignal,renew:()=>boolean):Promise<unknown>;
  /** Stop/reap the exact owned child and remove only its owned copy. Never remove the original recording. */
  release():Promise<void>;
}

/** Normal exact-lease finalization enrolls inside the same SQLite transaction.
 * A trusted native host can run this once after it observes that receipt.
 * The DB validates every claim and completion; this module does not itself
 * grant permissions or install an OS driver or run an arbitrary executable. */
export class NativeSpeechCompletion {
  private readonly completion:MeetingCompletion;
  private readonly active=new Set<string>();
  constructor(db:OneDb,private readonly owner:NativeSpeechOwner) {this.completion=new MeetingCompletion(db);}
  /**
   * A claim is renewed before every piece, so in a program that goes on it runs out only when the computer slept, such as with the lid closed
   * right after a meeting. Then the same recording is begun once more, by the same checks as when the user asks for it. So it is when the
   * helper gave up over a sleep that was too short for that.
   */
  async run(recordId:string,signal?:AbortSignal):Promise<MeetingCompletionStatus|null>{
    const first={slept:false},status=await this.once(recordId,first,signal);
    return first.slept&&!signal?.aborted&&this.completion.retry(recordId)?this.once(recordId,{slept:false},signal):status;
  }
  private async once(recordId:string,seen:{slept:boolean},signal?:AbortSignal):Promise<MeetingCompletionStatus|null>{
    if(this.active.size)return null;
    const source=this.completion.pendingSource(recordId);
    if(!source||signal?.aborted||!this.owner.authorized(source))return null;
    // #301 cannot recognize larger files; retain the original recording for manual handling.
    if(source.sizeBytes>(this.owner.maximumSourceBytes??256*1024*1024))return this.completion.failPending(recordId,"fileTooLarge");
    this.active.add(recordId);
    const allowance=this.owner.deadlineMs?.(source)??125_000;
    // In working time, or a night with the lid closed would use it up, and the second try with it.
    const late=new AbortController(),deadline=late.signal,stop=signal?AbortSignal.any([signal,deadline]):deadline;
    const time=afterWorking(Number.isFinite(allowance)?Math.trunc(Math.min(8*3600_000,Math.max(125_000,allowance))):125_000,()=>late.abort());
    let input:OwnedSpeechInput|undefined,claim:MeetingTranscriptClaim|null=null;
    try{
      const current=()=>!stop.aborted&&this.owner.authorized(source)&&input?.current()===true;
      input=await this.owner.prepare(source,stop);
      if(!current())return null;
      claim=await this.completion.claim(recordId,input.sourceDigest,true,new Date(),stop);
      if(!claim)return null;
      if(claim.attachmentId!==source.attachmentId||claim.relativePath!==source.relativePath||claim.workspaceKey!==source.workspaceKey||claim.sizeBytes!==source.sizeBytes||claim.language!==source.language||!current())
        return this.completion.cancel(recordId);
      // A stopped/changed DB claim is never allowed to begin native recognition.
      if(this.completion.status(recordId)?.state!=="transcribing")return this.completion.status(recordId);
      let terminal:unknown;
      try{terminal=await input.transcribe(claim,stop,()=>current()&&this.completion.renew(claim!));}
      catch{terminal={version:1,status:"failed",code:"recognitionFailed"};}
      if(!current()){
        if(deadline.aborted&&!signal?.aborted&&this.owner.authorized(source)&&input.current())return this.completion.complete(claim,{version:1,status:"timedOut"},true);
        const status=this.completion.cancel(recordId);
        // Not cancelled by this, because its time was over before.
        seen.slept=!stop.aborted&&status?.state==="failed"&&status.reason==="timedOut";
        return status;
      }
      const status=this.completion.complete(claim,terminal,true);
      seen.slept=status?.state==="failed"&&(status.reason==="timedOut"||status.reason==="recognitionFailed")&&!!time.slept();
      return status;
    }catch{
      // No paths, errors, audio or partial text in status/logs.
      return claim?this.completion.complete(claim,{version:1,status:"failed",code:"recognitionFailed"},false):deadline.aborted&&!signal?.aborted?this.completion.failPending(recordId,"timedOut"):stop.aborted?this.completion.cancel(recordId):this.completion.failPending(recordId,"invalidFile");
    }finally{
      time.clear();
      // Driver release owns confirmed child reaping, not a promise cancellation.
      // A failed release leaves this instance blocked for this record, rather
      // than starting another possibly overlapping process.
      if(input){
        try{await input.release();this.active.delete(recordId);}
        catch{/* leave the active guard set; no new recognition while release is uncertain */}
      }else this.active.delete(recordId);
    }
  }
}

/**
 * The installation-owned coordinator is intentionally constructed only with a
 * verified native source driver and an independently authorized Speech owner.
 * No production instance is registered yet: unsupported systems stay inert.
 * The host feeds joined/end observations and can await the separate completion
 * promise without keeping the recorder's own Stop/lease lane occupied.
 */
export class NativeMeetingCoordinator {
  readonly recorder:NativeMeetingRecorder;
  private readonly speech:NativeSpeechCompletion;
  private lastOffered:string|undefined;
  private pending:Promise<MeetingCompletionStatus|null>|undefined;
  private stopSpeech:AbortController|undefined;
  constructor(db:OneDb,driver:NativeMeetingDriver,owner:NativeSpeechOwner){
    this.recorder=new NativeMeetingRecorder(db,driver);
    this.speech=new NativeSpeechCompletion(db,owner);
  }
  async observe():Promise<void>{await this.recorder.observe();this.offer();}
  async stop():Promise<void>{await this.recorder.stop();this.offer();}
  async retryStop():Promise<void>{await this.recorder.retryStop();this.offer();}
  async interrupt():Promise<void>{this.stopSpeech?.abort();await this.recorder.interrupt();}
  /** Does not retry or queue old receipts automatically. Explicit trusted host
   * authorization may later handle the durable pending source separately. */
  private offer():void{
    const record=this.recorder.status.completed;
    if(!record||record.id===this.lastOffered||this.pending)return;
    this.lastOffered=record.id;
    const stop=new AbortController();this.stopSpeech=stop;
    const pending=this.speech.run(record.id,stop.signal);
    this.pending=pending;
    void pending.finally(()=>{if(this.pending===pending){this.pending=undefined;this.stopSpeech=undefined;}}).catch(()=>{});
  }
  /** Observe the current separate job for UI/shutdown or synthetic tests. */
  completion():Promise<MeetingCompletionStatus|null>|undefined{return this.pending;}
}
