/**
 * Inert, device-local policy for a future trusted native meeting source.
 * Nothing here reads windows, records audio, asks for permission, opens a
 * provider, or stores text. A browser title or calendar event is a hint only.
 */
export interface MeetingIdentity {
  /** Opaque identity of a verified joined call; not a window title or meeting URL. */
  sessionId: string;
  /** Verified application identifier of the source, not the foreground app. */
  appId: string;
}
export type MeetingEvidence =
  | { kind: "hint" | "unknown" }
  | ({ kind: "joined" | "ended" } & MeetingIdentity);

export type KnownPermission = "allowed" | "denied" | "unknown";
export interface AutoMeetingSnapshot {
  /** Monotonic milliseconds in this native coordinator lifetime. */
  at: number;
  workspaceKey: string;
  /** Explicit device-local opt-in, not a default or a permission prompt. */
  optedIn: boolean;
  /** The interactive session is known to be unlocked, active and permitted. */
  interactiveSession: "active" | "blocked" | "unknown";
  nativeRecorderReady: boolean;
  microphone: KnownPermission;
  includesSystemAudio: boolean;
  systemAudio: KnownPermission;
  /** Current policy for the verified source, including excluded apps and privacy changes. */
  sourcePrivacy: "clear" | "blocked" | "unknown";
  /** A different/manual recording is never adopted or stopped by this policy. */
  recorder: "idle" | "owned" | "other" | "unknown";
  evidence: MeetingEvidence;
}
type Binding = MeetingIdentity & { workspaceKey: string; includesSystemAudio: boolean };
type StopReason = "meeting-ended" | "source-changed" | "privacy-or-permission" | "user-stop" | "start-cancelled";
export type AutoMeetingCommand =
  | { kind: "start"; requestId: string; binding: Binding }
  | { kind: "cancel-start"; requestId: string }
  | { kind: "stop"; requestId: string; lease: string; reason: StopReason };

type Candidate = { binding: Binding; since: number; last: number; samples: number };
type Starting = { phase: "starting"; binding: Binding; requestId: string; cancelled: boolean; cancelReason?: StopReason };
type Active = { phase: "recording"; binding: Binding; requestId: string; lease: string };
type Stopping = { phase: "stopping"; binding: Binding; command: Extract<AutoMeetingCommand, {kind:"stop"}> };
type Owned = Starting | Active | Stopping;

const STABLE_MS = 2_000, MAX_GAP_MS = 15_000, MAX_SUPPRESSED = 64;
const identityField = (text:string) => typeof text==="string" && text.length>0 && text.length<=200;
const validIdentity = (identity:MeetingIdentity) => identityField(identity.sessionId) && identityField(identity.appId);
const key = ({ workspaceKey, appId, sessionId }: Binding) => JSON.stringify([workspaceKey,appId,sessionId]);
const same = (a:Binding,b:Binding) => key(a)===key(b) && a.includesSystemAudio===b.includesSystemAudio;

function trustedBinding(snapshot:AutoMeetingSnapshot):Binding|undefined {
  const { evidence, workspaceKey, includesSystemAudio }=snapshot;
  if (evidence.kind!=="joined" || !validIdentity(evidence) || !identityField(workspaceKey)) return undefined;
  return {sessionId:evidence.sessionId,appId:evidence.appId,workspaceKey,includesSystemAudio};
}
function permitted(snapshot:AutoMeetingSnapshot):boolean {
  return snapshot.optedIn===true && snapshot.interactiveSession==="active" &&
    snapshot.nativeRecorderReady===true && snapshot.microphone==="allowed" &&
    typeof snapshot.includesSystemAudio==="boolean" &&
    (!snapshot.includesSystemAudio || snapshot.systemAudio==="allowed") && snapshot.sourcePrivacy==="clear";
}

/**
 * Only one caller-owned recording may be in flight. Apply actions in order;
 * do not start another recording until a matching terminal acknowledgement.
 * The native caller must recheck permissions at the acquisition/storage boundary,
 * use the exact binding and lease, and acknowledge start/stop even on cancellation.
 * If a successful start acknowledgement is not accepted, the caller must dispose
 * only that caller-owned recorder/lease itself. Never adopt it into this policy.
 * No action from this helper is evidence of native recording success.
 */
export class AutoMeetingPolicy {
  private candidate?:Candidate;
  private owned?:Owned;
  private sequence=0;
  private previousAt=-Infinity;
  private readonly suppressed=new Set<string>();

  /** A native coordinator must supply a fresh, non-reused opaque epoch for its lifetime. */
  constructor(private readonly ownerEpoch:string) {
    if (!identityField(ownerEpoch)) throw new TypeError("A unique coordinator epoch is required.");
  }

  get phase() { return this.owned?.phase ?? "idle"; }

  observe(snapshot:AutoMeetingSnapshot):AutoMeetingCommand[] {
    const clockOk=Number.isFinite(snapshot.at) && snapshot.at>=0 && snapshot.at>this.previousAt;
    const continuous=clockOk && snapshot.at-this.previousAt<=MAX_GAP_MS;
    if (clockOk) this.previousAt=snapshot.at;
    const binding=trustedBinding(snapshot);
    if (clockOk && snapshot.evidence.kind==="ended" && validIdentity(snapshot.evidence)&&identityField(snapshot.workspaceKey)) {
      this.suppressed.delete(key({ ...snapshot.evidence,workspaceKey:snapshot.workspaceKey,includesSystemAudio:snapshot.includesSystemAudio }));
    }
    const owned=this.owned;
    if (owned?.phase==="stopping") return [];
    if (owned) {
      const exactEnd=snapshot.evidence.kind==="ended" && validIdentity(snapshot.evidence) &&
        same({...snapshot.evidence,workspaceKey:snapshot.workspaceKey,includesSystemAudio:snapshot.includesSystemAudio},owned.binding);
      const safe=continuous && permitted(snapshot) && binding && same(binding,owned.binding) &&
        (owned.phase==="starting" ? snapshot.recorder==="idle" || snapshot.recorder==="owned" : snapshot.recorder==="owned");
      if (!safe) {
        // A positively identified end is not a successful completion if the
        // same observation also revoked consent/privacy or expired the source.
        const confirmedEnd=exactEnd&&clockOk&&continuous&&permitted(snapshot)&&snapshot.recorder==="owned";
        return this.stopOwned(confirmedEnd ? "meeting-ended" : !permitted(snapshot) || !continuous ? "privacy-or-permission" : "source-changed");
      }
      return [];
    }
    if (!clockOk || !permitted(snapshot) || snapshot.recorder!=="idle" || !binding ||
        this.suppressed.has(key(binding)) || this.suppressed.size>=MAX_SUPPRESSED) {
      this.candidate=undefined;
      return [];
    }
    const before=this.candidate;
    if (!before || !same(before.binding,binding) || snapshot.at-before.last>MAX_GAP_MS) {
      this.candidate={binding,since:snapshot.at,last:snapshot.at,samples:1};
      return [];
    }
    this.candidate={...before,last:snapshot.at,samples:before.samples+1};
    if (snapshot.at-before.since<STABLE_MS) return [];
    this.candidate=undefined;
    const requestId=JSON.stringify([this.ownerEpoch,++this.sequence]);
    this.owned={phase:"starting",binding,requestId,cancelled:false};
    return [{kind:"start",requestId,binding:{...binding}}];
  }

  /** A successful native start acknowledges the exact request and owned lease, even if cancellation raced it. */
  started(requestId:string, lease:string, current:AutoMeetingSnapshot):{accepted:boolean;commands:AutoMeetingCommand[]} {
    const pending=this.owned;
    if (pending?.phase!=="starting" || pending.requestId!==requestId || !identityField(lease)) return {accepted:false,commands:[]};
    // The acknowledgement may use the same sample as the last observe; never accept an older sample.
    const fresh=Number.isFinite(current.at)&&current.at>=0&&current.at>=this.previousAt&&current.at-this.previousAt<=MAX_GAP_MS;
    if (fresh) this.previousAt=current.at;
    const binding=trustedBinding(current);
    const safe=!pending.cancelled && fresh && permitted(current) && binding && same(binding,pending.binding) &&
      current.recorder==="owned" && !this.suppressed.has(key(pending.binding));
    this.owned={phase:"recording",binding:pending.binding,requestId,lease};
    return {accepted:true,commands:safe ? [] : this.stopOwned(pending.cancelReason==="meeting-ended" ? "meeting-ended" : "start-cancelled")};
  }

  /** A failed/aborted start never retries itself while the same joined session persists. */
  startFailed(requestId:string):boolean {
    const pending=this.owned;
    if (pending?.phase!=="starting" || pending.requestId!==requestId) return false;
    if(pending.cancelReason!=="meeting-ended") this.suppressed.add(key(pending.binding));
    this.owned=undefined;
    this.candidate=undefined;
    return true;
  }

  /** Explicit user stop/cancel is an instruction not to restart the same call. */
  userStop():AutoMeetingCommand[] {
    if (this.candidate) this.suppressed.add(key(this.candidate.binding));
    this.candidate=undefined;
    if (this.owned) this.suppressed.add(key(this.owned.binding));
    return this.stopOwned("user-stop");
  }

  /** Matching stop completion only. On failure remain stopped-in-intent; never start over another lease. */
  stopped(requestId:string,lease:string):boolean {
    const owned=this.owned;
    if (owned?.phase==="stopping" && owned.command.requestId===requestId && owned.command.lease===lease) {
      this.owned=undefined;
      this.candidate=undefined;
      return true;
    }
    return false;
  }

  retryStop():AutoMeetingCommand[] {
    return this.owned?.phase==="stopping" ? [{...this.owned.command}] : [];
  }

  private stopOwned(reason:StopReason):AutoMeetingCommand[] {
    this.candidate=undefined;
    const owned=this.owned;
    if (!owned || owned.phase==="stopping") return [];
    if (reason!=="meeting-ended") this.suppressed.add(key(owned.binding));
    if (owned.phase==="starting") {
      if (owned.cancelled) return [];
      owned.cancelled=true;
      owned.cancelReason=reason;
      return [{kind:"cancel-start",requestId:owned.requestId}];
    }
    const command={kind:"stop" as const,requestId:owned.requestId,lease:owned.lease,reason};
    this.owned={phase:"stopping",binding:owned.binding,command};
    return [{...command}];
  }
}
