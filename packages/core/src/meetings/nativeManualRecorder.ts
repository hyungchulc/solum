import {randomUUID} from "node:crypto";
import type {OneDb} from "../db/oneDb.js";
import {workspaceKey} from "../db/workspaceKey.js";
import {isSafeMode} from "../recovery/recovery.js";
import type {OneDbRecord} from "../types.js";
import {Recordings} from "./recordings.js";
import type {NativeMeetingStopReceipt} from "./nativeRecorder.js";
import {NativeSpeechCompletion,type NativeSpeechOwner} from "./nativeSpeechCompletion.js";
import type {MeetingCompletionStatus} from "./meetingCompletion.js";

/** This is an in-process identity, not a renderer/model-issued token or IPC. */
export interface ManualMeetingStart { readonly requestId:string;readonly workspaceKey:string }
export class ManualMeetingAdmission {
  private issued?:{grant:ManualMeetingStart;expires:number};
  /** Trusted native UI calls only after an actual explicit Record action. */
  issue(key:string):ManualMeetingStart {
    if(!key)throw new TypeError("A workspace is required.");
    const grant=Object.freeze({requestId:randomUUID(),workspaceKey:key});
    this.issued={grant,expires:performance.now()+5_000};return grant;
  }
  revoke():void{this.issued=undefined;}
  take(grant:ManualMeetingStart,key:string):boolean{
    const current=this.issued;
    if(!current||current.grant!==grant||grant.workspaceKey!==key||performance.now()>=current.expires)return false;
    this.issued=undefined;return true;
  }
}
export interface NativeManualHandle extends ManualMeetingStart {readonly lease:string}
export interface ManualMicrophoneSnapshot {
  at:number;workspaceKey:string;requestId:string;
  interactiveSession:"active"|"blocked"|"unknown";
  microphone:"allowed"|"denied"|"unknown";
  sourcePrivacy:"clear"|"blocked"|"unknown";
  includesSystemAudio:false|true;
  ready:boolean;
}
/**
 * Trusted manual source adapter. Actual signed native host must register an
 * explicit visible native Stop UI, known unlocked session and existing TCC
 * grant, never prompt automatically. No fabricated provider join/end event.
 * Native start opens only the exact owned microphone, emits nothing until
 * activate, and each PCM write/ack matches the existing lease. Stop resolves
 * only after confirmed device/process silence INCLUDING a late pending start;
 * wrong/uncertain receipts must reject or report their actual identity.
 */
export interface NativeManualDriver {
  snapshot():ManualMicrophoneSnapshot;
  visibleStop(handle:NativeManualHandle):boolean;
  start(handle:NativeManualHandle,callbacks:{signal:AbortSignal;check:()=>boolean;pcm:(offset:number,bytes:Uint8Array)=>boolean}):Promise<void>;
  activate(handle:NativeManualHandle):Promise<void>;
  stop(handle:NativeManualHandle):Promise<NativeMeetingStopReceipt>;
}
type Owned={handle:NativeManualHandle;record:OneDbRecord;cancel:AbortController;phase:"starting"|"recording"|"stopping";acknowledged:boolean;complete:boolean;interrupted:boolean;finishing?:Promise<void>};

/** One explicit manual source lane, separate from automatic meeting evidence. */
export class NativeManualRecorder {
  private readonly recordings:Recordings;
  private owned?:Owned;
  private completed?:OneDbRecord;
  private error?:string;
  private lastAt=-Infinity;
  private seenAt=-Infinity;
  private pendingSpeech?:Promise<MeetingCompletionStatus|null>;
  private speechAbort?:AbortController;
  private readonly speech?:NativeSpeechCompletion;
  constructor(private readonly db:OneDb,private readonly driver:NativeManualDriver,private readonly admission:ManualMeetingAdmission,owner?:NativeSpeechOwner){
    this.recordings=new Recordings(db);this.speech=owner?new NativeSpeechCompletion(db,owner):undefined;
  }
  get status(){return {phase:this.owned?.phase??"idle",record:this.owned?.record,completed:this.completed,error:this.error};}
  completion(){return this.pendingSpeech;}
  private safe(handle:NativeManualHandle):boolean{
    try{
      if(isSafeMode(this.db.workspaceDir))return false;
      const s=this.driver.snapshot(),now=performance.now();
      if(!Number.isFinite(s.at)||s.at<0||s.at<this.lastAt||Number.isFinite(this.lastAt)&&s.at-this.lastAt>15_000)return false;
      if(s.at>this.lastAt){this.lastAt=s.at;this.seenAt=now;}
      if(now-this.seenAt>15_000)return false;
      return s.workspaceKey===workspaceKey(this.db)&&s.workspaceKey===handle.workspaceKey&&s.requestId===handle.requestId&&
        s.interactiveSession==="active"&&s.microphone==="allowed"&&s.sourcePrivacy==="clear"&&s.includesSystemAudio===false&&s.ready===true&&this.driver.visibleStop(handle);
    }catch{return false;}
  }
  async start(grant:ManualMeetingStart,title:string):Promise<OneDbRecord|null>{
    // Consume the exact single-use gesture even on a failed admission: no
    // asynchronous retry may open the device after an earlier click.
    if(!this.admission.take(grant,workspaceKey(this.db))||this.owned)return null;
    this.lastAt=-Infinity;this.seenAt=-Infinity;this.completed=undefined;this.error=undefined;
    const handle:NativeManualHandle={requestId:grant.requestId,workspaceKey:grant.workspaceKey,lease:randomUUID()};
    const cancel=new AbortController();
    let record:OneDbRecord;
    try{record=this.recordings.startNative(title.trim().slice(0,200)||"Meeting",handle.workspaceKey,()=>this.safe(handle),new Date(),handle.lease).record;}
    catch{this.error="Native manual recording admission refused.";return null;}
    const o:Owned={handle,record,cancel,phase:"starting",acknowledged:false,complete:false,interrupted:false};
    this.owned=o;
    const check=()=>this.owned===o&&!cancel.signal.aborted&&this.recordings.nativeOwner(handle.lease,handle.workspaceKey)&&this.safe(handle);
    try{
      if(!check())throw Error("Native preflight refused.");
      await this.driver.start(handle,{signal:cancel.signal,check,pcm:(offset,bytes)=>{
        if(this.owned!==o)return false;
        if(o.phase!=="recording"||!check()){void this.interrupt().catch(()=>{});return false;}
        try{this.recordings.addNative(handle.lease,handle.workspaceKey,offset,bytes,check);return true;}
        catch{void this.interrupt().catch(()=>{});return false;}
      }});
      if(!check()){
        if(this.owned===o)await this.interrupt();
        return null;
      }
      o.phase="recording";
      await this.driver.activate(handle);
      if(!check()){if(this.owned===o)await this.interrupt();return null;}
      o.acknowledged=true;
      return record;
    }catch{
      if(this.owned===o){this.error="Native manual recording did not start.";await this.interrupt();}
      return null;
    }
  }
  /** Host calls on heartbeat/source changes; silence does not prove a stop. */
  async observe():Promise<void>{
    if(this.owned&&this.owned.phase!=="stopping"&&!this.safe(this.owned.handle))await this.interrupt();
  }
  /** A deliberate owning user Stop, only with still-current device consent. */
  async stop():Promise<void>{
    this.admission.revoke();
    const o=this.owned;if(!o)return;
    if(o.phase!=="stopping")o.complete=o.acknowledged&&!o.interrupted&&this.safe(o.handle);
    await this.finish(o);
  }
  /** Lock/sleep/revoke/failed PCM/start/cancellation is always partial. */
  async interrupt():Promise<void>{
    this.admission.revoke();this.speechAbort?.abort();
    const o=this.owned;if(!o)return;
    o.interrupted=true;o.complete=false;await this.finish(o);
  }
  async retryStop():Promise<void>{const o=this.owned;if(o?.phase==="stopping")await this.finish(o);}
  private async finish(o:Owned):Promise<void>{
    if(o.finishing)return o.finishing;
    o.phase="stopping";o.cancel.abort();
    const work=async()=>{
      let receipt:NativeMeetingStopReceipt;
      try{
        receipt=await this.driver.stop(o.handle);
        if(!receipt||receipt.requestId!==o.handle.requestId||receipt.lease!==o.handle.lease||typeof receipt.complete!=="boolean")throw Error("Wrong stop receipt.");
      }catch{o.interrupted=true;o.complete=false;this.error="Native manual recording stop not confirmed.";return;}
      try{
        if(this.recordings.nativeOwner(o.handle.lease,o.handle.workspaceKey)){
          const result=this.recordings.finishNative(o.handle.lease,o.handle.workspaceKey,o.complete&&o.acknowledged&&!o.interrupted&&receipt.complete);
          if(result.complete&&result.record)this.completed=result.record;
        }
      }catch{this.error="Native manual recording seal not confirmed.";return;}
      if(this.owned===o)this.owned=undefined;
      if(this.error==="Native manual recording stop not confirmed."||this.error==="Native manual recording seal not confirmed.")this.error=undefined;
      // Independently authorized, exact owned helper claim only. No permission
      // request, arbitrary file endpoint, provider, or automatic retry here.
      if(this.completed&&this.speech&&!this.pendingSpeech){
        const abort=new AbortController();this.speechAbort=abort;
        const pending=this.speech.run(this.completed.id,abort.signal);this.pendingSpeech=pending;
        void pending.finally(()=>{if(this.pendingSpeech===pending){this.pendingSpeech=undefined;this.speechAbort=undefined;}}).catch(()=>{});
      }
    };
    o.finishing=work();try{await o.finishing;}finally{o.finishing=undefined;}
  }
}
