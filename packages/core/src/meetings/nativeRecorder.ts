import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import type { OneDbRecord } from "../types.js";
import { AutoMeetingPolicy, type AutoMeetingCommand, type AutoMeetingSnapshot } from "./autoMeeting.js";
import { consentMatches, type NativeMeetingConsent } from "./nativeMeetingConsent.js";
import { Recordings } from "./recordings.js";
import { isSafeMode } from "../recovery/recovery.js";

type Start = Extract<AutoMeetingCommand,{kind:"start"}>;
type Binding = Start["binding"];
export interface NativeMeetingHandle { requestId:string; lease:string; binding:Binding }
export interface NativeMeetingStopReceipt { requestId:string; lease:string; complete:boolean }

/**
 * Internal trusted transport, not a public route or model tool. The host must
 * source actual app-specific joined/end evidence, not infer it from a title.
 * Opening requires an existing visible Stop indicator, current OS authorization,
 * and check() immediately before each device acquisition. Never prompt.
 * Deliver mixed/downsampled mono PCM16 16 kHz only, after start resolves. The
 * host owns native sources; stop() resolves ONLY when exactly this handle is
 * confirmed silent (including an aborted/late start), and may be retried.
 * Activation of buffered PCM happens only after the exact DB/policy startup ack.
 * Stop receipt also binds exact request+lease and whether all accepted PCM was confirmed.
 */
export interface NativeMeetingDriver {
  readonly consent:NativeMeetingConsent;
  snapshot(): Omit<AutoMeetingSnapshot,"recorder">;
  visibleStop(handle:NativeMeetingHandle):boolean;
  start(handle:NativeMeetingHandle, callbacks:{signal:AbortSignal;check:()=>boolean;pcm:(offset:number,bytes:Uint8Array)=>boolean}):Promise<void>;
  activate(handle:NativeMeetingHandle):Promise<void>;
  stop(handle:NativeMeetingHandle):Promise<NativeMeetingStopReceipt>;
}
type Owned = { handle:NativeMeetingHandle; cancel:AbortController; phase:"starting"|"recording"|"stopping"; finish?:Promise<void>; acknowledged:boolean; complete:boolean; interrupted:boolean; request:Start };

/** One native host owns one policy, source and record lease. No host is installed by this module. */
export class NativeMeetingRecorder {
  private policy=new AutoMeetingPolicy(randomUUID());
  private recordings:Recordings;
  private owned?:Owned;
  private lastError?:string;
  private lastComplete?:OneDbRecord;
  private lastAt=-Infinity;
  private receivedAt=-Infinity;
  constructor(private db:OneDb,private driver:NativeMeetingDriver) { this.recordings=new Recordings(db); }
  get status() { return {phase:this.owned?.phase??this.policy.phase,error:this.lastError,completed:this.lastComplete}; }

  private snapshot():AutoMeetingSnapshot {
    if(isSafeMode(this.db.workspaceDir)){this.driver.consent.revoke();throw new Error("Native meeting recording is unavailable in Safe Mode.");}
    const sample=this.driver.snapshot(), expected=workspaceKey(this.db), now=performance.now();
    // Device opt-in alone is never authority to record this exact meeting.
    const raw={...sample,optedIn:sample.optedIn===true&&consentMatches(sample,this.driver.consent.observe(sample))};
    if(!Number.isFinite(raw.at)||raw.at<0||raw.at<this.lastAt) throw new Error("Stale native signal.");
    if(this.owned&&(raw.at-this.lastAt>15_000||now-this.receivedAt>15_000)) throw new Error("Native signal expired.");
    if(raw.at>this.lastAt) { this.lastAt=raw.at;this.receivedAt=now; }
    if(now-this.receivedAt>15_000) throw new Error("Native signal expired.");
    // The host must supply its observed workspace identity. Do not substitute a new one after restore.
    if(raw.workspaceKey!==expected) {this.driver.consent.revoke();return {...raw,recorder:"unknown",interactiveSession:"unknown",sourcePrivacy:"unknown"};}
    const recorder=this.owned&&this.recordings.nativeOwner(this.owned.handle.lease,expected) ? "owned" : this.recordings.state() ? "other" : "idle";
    return {...raw,recorder};
  }

  private safe(binding:Binding, visible?:NativeMeetingHandle):boolean {
    try {
      const s=this.snapshot(), e=s.evidence;
      return s.workspaceKey===binding.workspaceKey&&e.kind==="joined"&&e.appId===binding.appId&&e.sessionId===binding.sessionId&&
        s.optedIn===true&&s.interactiveSession==="active"&&s.nativeRecorderReady===true&&s.microphone==="allowed"&&
        s.includesSystemAudio===binding.includesSystemAudio&&(!s.includesSystemAudio||s.systemAudio==="allowed")&&s.sourcePrivacy==="clear"&&
        (!visible||(s.recorder==="owned"&&this.driver.visibleStop(visible)));
    } catch { return false; }
  }

  async observe():Promise<void> {
    let sample:AutoMeetingSnapshot;
    try { sample=this.snapshot(); } catch { await this.interrupt();return; }
    await this.run(this.policy.observe(sample));
  }
  /** Explicit user Stop may complete a recording. */
  async stop():Promise<void> { this.driver.consent.revoke();await this.run(this.policy.userStop()); }
  /** Lock/sleep/revocation/driver fault is not a verified complete meeting. */
  async interrupt():Promise<void> {
    this.driver.consent.revoke();
    if(this.owned) { this.owned.interrupted=true;this.owned.complete=false;this.owned.cancel.abort(); }
    await this.run(this.policy.userStop());
  }
  async retryStop():Promise<void> {
    const owned=this.owned;
    if(owned?.phase==="stopping") await this.finish(owned);
  }

  private async run(commands:AutoMeetingCommand[]):Promise<void> {
    for(const command of commands) {
      if(command.kind==="start") await this.start(command);
      else if(command.kind==="cancel-start") {
        const o=this.owned;
        if(o?.handle.requestId===command.requestId) o.cancel.abort();
      } else {
        const o=this.owned;
        if(o?.handle.requestId!==command.requestId||o.handle.lease!==command.lease) continue;
        o.complete=o.acknowledged&&!o.interrupted&&(command.reason==="meeting-ended"||command.reason==="user-stop");
        o.phase="stopping";o.cancel.abort();
        await this.finish(o);
      }
    }
  }

  private async start(request:Start):Promise<void> {
    this.lastComplete=undefined;this.lastError=undefined;
    const binding=request.binding, lease=randomUUID(), handle={requestId:request.requestId,lease,binding};
    const o:Owned={handle,request,cancel:new AbortController(),phase:"starting",acknowledged:false,complete:false,interrupted:false};
    try {
      this.recordings.startNative("Meeting",binding.workspaceKey,()=>this.safe(binding),new Date(),lease);
    } catch { this.lastError="Recording admission refused.";this.policy.startFailed(request.requestId);return; }
    this.owned=o;
    const check=()=>this.owned===o&&!o.cancel.signal.aborted&&this.safe(binding,handle);
    try {
      if(!check()) throw new Error("Native preflight refused.");
      await this.driver.start(handle,{signal:o.cancel.signal,check,pcm:(offset,bytes)=>{
        if(this.owned!==o) return false;
        if(o.phase!=="recording"||!check()) { void this.interrupt().catch(()=>{});return false; }
        try {
          this.recordings.addNative(lease,binding.workspaceKey,offset,bytes,check);
          return true;
        } catch { void this.interrupt().catch(()=>{});return false; }
      }});
      const result=this.policy.started(request.requestId,lease,this.snapshot());
      o.acknowledged=result.accepted&&!result.commands.length;
      if(!result.accepted||!check()) {
        // The native device may have started even if the admission was taken back meanwhile.
        o.interrupted=true;o.phase="stopping";o.cancel.abort();
        const commands=result.commands.length?result.commands:this.policy.userStop();
        await this.run(commands);
        if(this.owned===o&&!commands.some(c=>c.kind==="stop")) await this.finish(o);
        return;
      }
      o.phase="recording";
      await this.driver.activate(handle);
      if(!check()){await this.interrupt();return;}
      await this.run(result.commands);
    } catch {
      this.lastError="Native recording did not start or ownership changed.";
      o.interrupted=true;o.phase="stopping";o.cancel.abort();
      const commands=this.policy.userStop();
      await this.run(commands);
      if(this.owned===o&&!commands.some(c=>c.kind==="stop")) await this.finish(o);
    }
  }

  private async finish(o:Owned):Promise<void> {
    if(o.finish) return o.finish;
    o.phase="stopping";o.cancel.abort();
    const finish=async()=>{
      let receipt:NativeMeetingStopReceipt;
      try {
        receipt=await this.driver.stop(o.handle);
        if(!receipt||receipt.requestId!==o.handle.requestId||receipt.lease!==o.handle.lease||typeof receipt.complete!=="boolean")throw new Error("Wrong native stop receipt.");
      } catch { this.lastError="Native recording stop not confirmed.";return; }
      try {
        const {lease,binding}=o.handle;
        // Only the exact owned lease, in the same workspace, can be finalized.
        if(this.recordings.nativeOwner(lease,binding.workspaceKey)) {
          const result=this.recordings.finishNative(lease,binding.workspaceKey,o.complete&&o.acknowledged&&!o.interrupted&&receipt.complete);
          if(result.complete&&result.record) this.lastComplete=result.record;
        }
      } catch { this.lastError="Recording seal could not be confirmed.";return; }
      if(this.lastError==="Native recording stop not confirmed."||this.lastError==="Recording seal could not be confirmed.") this.lastError=undefined;
      if(!this.policy.stopped(o.request.requestId,o.handle.lease)) this.policy.startFailed(o.request.requestId);
      if(this.owned===o) this.owned=undefined;
    };
    o.finish=finish();
    try { await o.finish; } finally { o.finish=undefined; }
  }
}
