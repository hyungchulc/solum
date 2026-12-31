import { getSettings, isIncognito, isPausedForSpace, workspaceKey, type OneDb } from "@solum/core";

export interface NativeCapturePort {
  arm():Promise<boolean>;
  isArmed():boolean;
  captureOnce():Promise<boolean>;
  pause():void;
}
export interface NativeCaptureStatus {
  state:"unavailable"|"paused"|"arming"|"running"|"blocked"|"closed";
  captured:number;
}
type Policy = {workspace:string;allowed:boolean;interval:number;fingerprint:string};
type Grant = {workspaceKey:string; valid:()=>boolean};
/** Only privileged native-host composition may supply this factory and verifier.
 * No environment variables, REST payload, MCP/renderer, or settings value is
 * a trust anchor. The current shipped context deliberately supplies neither. */
export interface NativeCaptureAuthority {
  verified:()=>boolean;
  owner:(stillAuthorized:()=>boolean)=>NativeCapturePort;
}
type Timer = ReturnType<typeof setTimeout>;
interface Clock { after:(delay:number, callback:()=>void)=>Timer; cancel:(timer:Timer)=>void }
const realClock:Clock={
  after(delay,callback){const timer=setTimeout(callback,delay);timer.unref();return timer;},
  cancel:clearTimeout,
};

/** Lifecycle owner: one explicit, process-local grant and one attempt at a
 * time. A failed permission/identity check or changed privacy policy cannot
 * auto-resume. The writer separately checks the DB generation in its commit. */
export class NativeCaptureRuntime {
  private state:NativeCaptureStatus["state"];
  private captured=0;
  private epoch=0;
  private timer?:Timer;
  private owner?:NativeCapturePort;
  private grant?:Grant;
  private policy?:Policy;
  private pending?:Promise<unknown>;
  constructor(private readonly db:OneDb,private readonly authority?:NativeCaptureAuthority,private readonly clock:Clock=realClock){
    this.state=authority?"paused":"unavailable";
  }
  status():NativeCaptureStatus {return {state:this.state,captured:this.captured};}
  private readPolicy():Policy{
    const {connections,privacy}=getSettings(this.db);
    const interval=Math.max(1,Math.min(300,connections.captureIntervalSec))*1000;
    return {workspace:workspaceKey(this.db),allowed:connections.repriseCaptureEnabled,
      interval,fingerprint:JSON.stringify([connections.repriseCaptureEnabled,interval,privacy.excludeApps,
        privacy.excludeNotificationApps,privacy.excludeNotificationKeywords,privacy.skipSecureFields,privacy.scrubCaptures])};
  }
  private verified(grant:Grant, policy:Policy):boolean {
    try{return !!this.authority&&this.authority.verified()===true&&grant.valid()===true&&
      grant.workspaceKey===policy.workspace&&policy.allowed;}
    catch{return false;}
  }
  private current(epoch:number):boolean{
    if(epoch!==this.epoch||!this.owner||!this.grant||!this.policy)return false;
    try{const policy=this.readPolicy();return this.verified(this.grant,policy)&&
      policy.workspace===this.policy.workspace&&policy.fingerprint===this.policy.fingerprint;}
    catch{return false;}
  }
  /** Internal only. A fresh verified host grant is required after process
   * restart, revoke, privacy edits or permission failure. No automatic arm. */
  async arm(grant:Grant):Promise<boolean>{
    if(this.state==="closed"||!this.authority)return false;
    // Stop the old generation before waiting. Never start a second child.
    this.pause();
    const at=this.epoch;
    const prior=this.pending;
    if(prior)await prior.catch(()=>{});
    if(at!==this.epoch)return false;
    let policy:Policy;
    try{policy=this.readPolicy();}catch{this.state="blocked";return false;}
    if(!this.verified(grant,policy)){this.state="blocked";return false;}
    let owner:NativeCapturePort;
    try{owner=this.authority.owner(()=>this.current(at));}catch{this.state="blocked";return false;}
    this.owner=owner;this.grant=grant;this.policy=policy;this.state="arming";
    const opening=Promise.resolve().then(()=>this.current(at)&&owner.arm());
    this.pending=opening;
    try{
      const ok=await opening;
      if(at!==this.epoch)return false;
      if(!ok||!this.current(at)||!owner.isArmed()){this.block();return false;}
      this.state="running";
      this.schedule(at);
      return true;
    }catch{if(at===this.epoch)this.block();return false;}
    finally{if(this.pending===opening)this.pending=undefined;}
  }
  /** Normal requests/settings followers may revoke, never start. */
  reconcile():void {
    if((this.state==="arming"||this.state==="running")&&!this.current(this.epoch))this.block();
  }
  private schedule(at:number){
    if(!this.current(at)||this.state!=="running"){if(at===this.epoch)this.block();return;}
    this.timer=this.clock.after(this.policy!.interval,()=>{this.timer=undefined;void this.tick(at);});
  }
  private async tick(at:number){
    if(at!==this.epoch)return;
    if(!this.current(at)||this.state!=="running"||!this.owner?.isArmed()){this.block();return;}
    const owner=this.owner;
    // The writer refuses in an incognito session and on a disk that is almost full. Not asked at all, the helper does not even look which windows are open. It goes on afterwards.
    const work=Promise.resolve().then(()=>this.current(at)&&!isIncognito(this.db)&&!isPausedForSpace(this.db)&&owner.captureOnce());
    this.pending=work;
    try{
      const captured=await work;
      if(at!==this.epoch)return;
      if(!this.current(at)||!owner.isArmed()){this.block();return;}
      if(captured)this.captured++;
      this.schedule(at);
    }catch{if(at===this.epoch)this.block();}
    finally{if(this.pending===work)this.pending=undefined;}
  }
  private stop(state:NativeCaptureStatus["state"]){
    ++this.epoch;
    if(this.timer!==undefined)this.clock.cancel(this.timer);
    this.timer=undefined;
    const owner=this.owner;this.owner=undefined;this.grant=undefined;this.policy=undefined;
    this.state=state;
    // Owner invalidates the writer ticket synchronously before killing only
    // its own child; late responses cannot persist after this call.
    try{owner?.pause();}catch{/* Already fail-closed; never restart automatically. */}
  }
  private block(){this.stop("blocked");}
  pause(){if(this.state!=="closed")this.stop(this.authority?"paused":"unavailable");}
  async close(){this.stop("closed");await this.pending?.catch(()=>{});}
}
