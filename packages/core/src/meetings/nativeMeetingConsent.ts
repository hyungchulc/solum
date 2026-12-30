import { randomUUID } from "node:crypto";
import type { AutoMeetingSnapshot } from "./autoMeeting.js";

export type NativeMeetingObservation = Omit<AutoMeetingSnapshot,"recorder">;
export interface MeetingConsentBinding {
  workspaceKey:string;
  appId:string;
  sessionId:string;
  includesSystemAudio:boolean;
}
export interface MeetingConsentOffer extends MeetingConsentBinding { id:string }
export interface MeetingConsentGrant extends MeetingConsentBinding { id:string }
const MAX_GAP=15_000;
const valid=(s:unknown):s is string=>typeof s==="string"&&s.length>0&&s.length<=200;
const same=(a:MeetingConsentBinding,b:MeetingConsentBinding)=>a.workspaceKey===b.workspaceKey&&a.appId===b.appId&&a.sessionId===b.sessionId&&a.includesSystemAudio===b.includesSystemAudio;
function binding(s:NativeMeetingObservation):MeetingConsentBinding|undefined {
  const e=s.evidence;
  if((e.kind!=="joined"&&e.kind!=="ended")||!valid(e.appId)||!valid(e.sessionId)||!valid(s.workspaceKey)||typeof s.includesSystemAudio!=="boolean")return undefined;
  return {workspaceKey:s.workspaceKey,appId:e.appId,sessionId:e.sessionId,includesSystemAudio:s.includesSystemAudio};
}
function safe(s:NativeMeetingObservation) {
  return Number.isFinite(s.at)&&s.at>=0&&s.optedIn===true&&s.interactiveSession==="active"&&s.nativeRecorderReady===true&&s.microphone==="allowed"&&s.sourcePrivacy==="clear"&&(!s.includesSystemAudio||s.systemAudio==="allowed");
}
export function consentMatches(s:NativeMeetingObservation,grant:MeetingConsentGrant|undefined):boolean {
  const current=binding(s);
  return !!current&&!!grant&&valid(grant.id)&&same(current,grant)&&safe(s);
}

/**
 * Ephemeral consent gate for a future TRUSTED native provider adapter, never an
 * HTTP/WebView/MCP endpoint. `joined`/`ended` must originate from verified
 * provider session events, not a window/title/URL hint or microphone activity.
 * An offer is not consent. Only the native host's explicit user-confirmation
 * callback can accept its exact current offer. No grant is saved or inherited.
 */
export class NativeMeetingConsent {
  private currentBinding?:MeetingConsentBinding;
  private offered?:MeetingConsentOffer;
  private offeredAt=-Infinity;
  private grant?:MeetingConsentGrant;
  private ended?:{at:number;grant:MeetingConsentGrant};
  private observedAt=-Infinity;
  private observedWall=-Infinity;
  private observedEvidence="";
  constructor(private readonly clock:()=>number=()=>performance.now()){}

  revoke():void {this.currentBinding=undefined;this.offered=undefined;this.grant=undefined;this.ended=undefined;}

  /** Recheck on every admission, PCM write and end acknowledgement. */
  observe(s:NativeMeetingObservation):MeetingConsentGrant|undefined {
    const now=this.clock(),b=binding(s);
    const evidence=JSON.stringify([s.evidence.kind,b]);
    const fresh=Number.isFinite(now)&&now>=this.observedWall&&s.at>=this.observedAt&&(s.at!==this.observedAt||evidence===this.observedEvidence)&&
      (this.observedAt===-Infinity||(s.at-this.observedAt<=MAX_GAP&&now-this.observedWall<=MAX_GAP));
    if(safe(s)&&Number.isFinite(now)&&s.at>this.observedAt&&now>=this.observedWall){this.observedAt=s.at;this.observedWall=now;this.observedEvidence=evidence;}
    if(!fresh||!safe(s)||!b){this.revoke();return undefined;}
    if(s.evidence.kind==="ended"){
      // A normal end can still seal the already-consented recording. No new
      // joined event can inherit the grant, even if the provider reuses an ID.
      if(this.ended?.at===s.at&&same(this.ended.grant,b))return {...this.ended.grant};
      const ended=this.grant&&same(this.grant,b)?{at:s.at,grant:this.grant}:undefined;
      this.revoke();this.ended=ended;return ended?{...ended.grant}:undefined;
    }
    this.ended=undefined;
    if(!this.currentBinding||!same(this.currentBinding,b)){this.revoke();this.currentBinding=b;}
    return this.grant?{...this.grant}:undefined;
  }

  /** Called only to present the exact session/source and audio scope to the user. */
  offer(s:NativeMeetingObservation):MeetingConsentOffer|undefined {
    this.observe(s);
    if(s.evidence.kind!=="joined"||!this.currentBinding||this.grant)return undefined;
    if(!this.offered||this.clock()-this.offeredAt>MAX_GAP){this.offered={...this.currentBinding,id:randomUUID()};this.offeredAt=this.clock();}
    return {...this.offered};
  }

  /** Native direct user-confirmation callback; an old prompt cannot approve a new call. */
  accept(id:string,s:NativeMeetingObservation):boolean {
    this.observe(s);
    if(s.evidence.kind!=="joined"||!this.currentBinding||!this.offered||id!==this.offered.id||this.clock()-this.offeredAt>MAX_GAP||!same(this.currentBinding,this.offered))return false;
    this.grant={...this.offered};this.offered=undefined;return true;
  }
}
