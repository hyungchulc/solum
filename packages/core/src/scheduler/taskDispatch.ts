import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { isIncognito } from "../incognito/session.js";
import type { Destination } from "../models/providers.js";
import { TaskAdmissions, type RunningTask, type TaskPermission, type TaskPlan, type TaskWorkerPlan } from "./taskAdmission.js";
import { planQueue, type QueueTaskState, type QueueWait } from "./queuePlan.js";
import { placesOf, programsAtOnce, roomFreed, taskLane, taskPlaces, untilRoom } from "./lanes.js";
import { canTakePart, taskDeadline } from "./taskWorkerRoute.js";
import type { LiveWait } from "../activity/liveActivity.js";
import { afterWorking, sinceStart, type Sleep, type WorkTime } from "./workTime.js";

/** One attempt for each one who can do a part, until the person wants it run again. Claimed-before-launch survives a crash. Only what
 * certainly went to nobody because the computer was asleep is asked of the same one a second time by itself, see `complete`. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS task_dispatch_workers (
  run_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','claimed','sending','succeeded','failed','held','cancelled')),
  reason TEXT,
  claim_id TEXT UNIQUE,
  owner_id TEXT,
  lease_until INTEGER,
  sent_at INTEGER,
  finished_at INTEGER,
  receipt_at INTEGER,
  -- Older versions reserved a budget for each worker.
  reserved_tokens INTEGER NOT NULL DEFAULT 0,
  reserved_cost_micros INTEGER NOT NULL DEFAULT 0,
  usage_tokens INTEGER,
  usage_cost_micros INTEGER,
  over_budget INTEGER NOT NULL DEFAULT 0,
  -- Older versions set it for what Solum had not seen the end of.
  uncertain INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  late INTEGER NOT NULL DEFAULT 0,
  asleep_from INTEGER, asleep_to INTEGER, asked_again INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(run_id,worker_id)
);
CREATE INDEX IF NOT EXISTS task_dispatch_run_state ON task_dispatch_workers(run_id,state);
CREATE TRIGGER IF NOT EXISTS task_dispatch_record_deleted AFTER DELETE ON records
BEGIN
  UPDATE task_dispatch_workers SET state='cancelled',reason='record_removed',result=NULL,lease_until=NULL
  WHERE run_id IN (SELECT id FROM task_admissions WHERE record_id=OLD.id);
END;`;

export type WorkerState = "queued" | "claimed" | "sending" | "succeeded" | "failed" | "held" | "cancelled";
export interface WorkerUsage { tokens?: number; costMicros?: number }
/** Only trusted adapter code may report a provably unsent invocation; never infer it from model output text. */
export class TaskWorkerNotSent extends Error {
  constructor() { super("The task was not sent."); }
}
export interface WorkerReceipt {
  workerId: string; destination?: Destination; state: WorkerState; reason?: string; claimId?: string; leaseUntil?: number;
  sentAt?: number; finishedAt?: number; receiptAt?: number;
  usage?: WorkerUsage; result?: string; late: boolean;
  /** The last time that the computer was asleep while this worker had its part. */
  asleep?: Sleep; askedAgain?: true;
}
interface Claim { runId: string; worker: TaskWorkerPlan; claimId: string; ownerId: string; leaseUntil: number }
export interface DispatchTimes {
  watch?: () => number;
  /** Whether a process that is there drives this run. Its leases are its own business: after a sleep they are over by the clock on the wall, and are not. */
  driven?: (runId: string) => boolean;
  /** The network needs a moment after the computer has woken up. */
  restMs?: number;
  /** How many programs of models this computer may have at work, for Tasks and jobs together. */
  programs?: number;
  /** The models that answer the user in a chat now. They wait for nobody, and count. */
  chats?: () => readonly string[];
  /** Stopping a program takes up to five seconds, and it can have answered by then. */
  graceMs?: number;
}
export interface WorkerResult { text: string; status: "succeeded" | "failed"; usage?: WorkerUsage }
/** Trusted adapter must invoke check exactly once immediately before its actual call, with the positively verified
 * destination from the transport (e.g. the #353 local guard). It must honour cancellation/deadline. This is not a tool API. */
export interface WorkerAdapter {
  run(worker: TaskWorkerPlan, options: { signal: AbortSignal; check: (actual: Destination) => void }): Promise<WorkerResult>;
}
/** Minimal durable status projection; never expose worker result payloads to a live dashboard. */
export interface TaskWorkerActivity {
  workerId:string;state:WorkerState;reason?:string;leaseUntil?:number;sentAt?:number;finishedAt?:number;
}
export interface DispatchSnapshot { workers: WorkerReceipt[]; waiting: readonly QueueWait[] }
const queueState = (state: WorkerState): QueueTaskState => state === "claimed" || state === "sending" ? "running" : state === "held" ? "awaiting_approval" : state;
const same = (a: Destination,b: Destination) => a.model===b.model && a.place.at===b.place.at && ("name" in a.place ? a.place.name : undefined)===("name" in b.place ? b.place.name : undefined);
const live = (state: unknown) => state === "claimed" || state === "sending";
/** A worker only returns text, so one whose end Solum has not seen did nothing that could matter. It was interrupted. */
const reasonOf = ({ state, reason, uncertain }: Record<string, unknown>) => (state === "held" && uncertain === 1 ? "interrupted" : reason) as string | null;
/** A part that somebody begins anew. */
const ANEW = `state='queued',reason=NULL,claim_id=NULL,owner_id=NULL,lease_until=NULL,sent_at=NULL,finished_at=NULL,receipt_at=NULL,reserved_tokens=0,reserved_cost_micros=0,
  usage_tokens=NULL,usage_cost_micros=NULL,over_budget=0,uncertain=0,result=NULL,late=0,asleep_from=NULL,asleep_to=NULL,asked_again=0`;
/** What is beyond it of a result is not kept. */
const RESULT_MAX = 100_000;
const integer = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
function resultOf(value: WorkerResult): WorkerResult {
  if (!value || (value.status !== "succeeded" && value.status !== "failed") || typeof value.text !== "string" || value.text.includes("\0")) throw new TypeError("Invalid worker receipt.");
  if (value.usage !== undefined && (!value.usage || (value.usage.tokens===undefined&&value.usage.costMicros===undefined) || (value.usage.tokens!==undefined&&!integer(value.usage.tokens)) || (value.usage.costMicros!==undefined&&!integer(value.usage.costMicros)))) throw new TypeError("Invalid worker usage.");
  return { text: value.text.slice(0, RESULT_MAX), status: value.status, ...(value.usage && { usage: { ...(value.usage.tokens!==undefined&&{tokens:value.usage.tokens}), ...(value.usage.costMicros!==undefined&&{costMicros:value.usage.costMicros}) } }) };
}
function receipt(row: Record<string, unknown>,destination?:Destination): WorkerReceipt {
  return { workerId: row.worker_id as string, ...(destination&&{destination}), state: row.state as WorkerState, ...(reasonOf(row) !== null && { reason: reasonOf(row)! }),
    ...(row.claim_id !== null && { claimId: row.claim_id as string }), ...(row.lease_until !== null && {leaseUntil:row.lease_until as number}),
    ...(row.sent_at!==null&&{sentAt:row.sent_at as number}),...(row.finished_at!==null&&{finishedAt:row.finished_at as number}),...(row.receipt_at!==null&&{receiptAt:row.receipt_at as number}),
    ...((row.usage_tokens !== null || row.usage_cost_micros !== null) && {usage:{...(row.usage_tokens!==null&&{tokens:row.usage_tokens as number}),...(row.usage_cost_micros!==null&&{costMicros:row.usage_cost_micros as number})}}),
    ...(row.result!==null && {result:row.result as string}),late:row.late===1,
    ...(typeof row.asleep_from==="number"&&typeof row.asleep_to==="number"&&{asleep:{from:row.asleep_from,to:row.asleep_to}}),...(row.asked_again===1&&{askedAgain:true as const}) };
}

const pause=(ms:number)=>new Promise<void>(resolve=>{setTimeout(resolve,ms);});

/** A bounded, adapter-injected coordinator. All claims are committed before any launch. After a crash, a lease that is over or
 * a revocation nothing begins again by itself. Each run has a concurrency of its own, and all of them share the places of
 * `taskPlaces`. */
export class TaskDispatch {
  private readonly admissions: TaskAdmissions;
  private readonly active = new Map<string,{runId:string;controller:AbortController;time:WorkTime}>();
  /** Workers whose time is over and whose program has not ended yet. */
  private readonly leaving = new Map<Promise<unknown>,string>();
  private readonly ownerId = randomUUID();
  constructor(private readonly db:OneDb, private readonly now:()=>number=Date.now, private readonly times:DispatchTimes={}) {
    this.admissions=new TaskAdmissions(db,()=>new Date(now())); db.sqlite.exec(SCHEMA);
    db.transaction(()=>{
      const there=new Set(db.sqlite.prepare("PRAGMA table_info(task_dispatch_workers)").all().map(({name})=>name));
      for(const [name,type] of [["asleep_from","INTEGER"],["asleep_to","INTEGER"],["asked_again","INTEGER NOT NULL DEFAULT 0"]] as const)
        if(!there.has(name))db.sqlite.exec(`ALTER TABLE task_dispatch_workers ADD COLUMN ${name} ${type}`);
    });
  }
  private rows(runId:string) { return this.db.sqlite.prepare("SELECT * FROM task_dispatch_workers WHERE run_id=? ORDER BY ordinal").all(runId); }
  private row(claim:Claim) {return this.db.sqlite.prepare("SELECT * FROM task_dispatch_workers WHERE run_id=? AND worker_id=? AND claim_id=? AND owner_id=?").get(claim.runId,claim.worker.id,claim.claimId,claim.ownerId);}
  private initialize(runId:string, workers:TaskWorkerPlan[]) {
    const put=this.db.sqlite.prepare("INSERT OR IGNORE INTO task_dispatch_workers(run_id,worker_id,ordinal,state) VALUES(?,?,?,'queued')");
    workers.forEach((worker,index)=>put.run(runId,worker.id,index));
  }
  /** Called in a transaction. A cancelled run is over at once, and so is one of another workspace. Any other that is held sends nothing
   * more, and what is out already comes back to it. The clock on the wall ends only the lease of an owner that is gone. One that is
   * there counts working time itself, see `runClaim`. */
  private settle(runId:string) {
    const now=this.now();
    this.db.sqlite.prepare("UPDATE task_admissions SET state='held',reason='workspace_changed',updated_at=? WHERE id=? AND state='admitted' AND workspace_key<>?").run(new Date(now).toISOString(),runId,workspaceKey(this.db));
    const run=this.db.sqlite.prepare("SELECT state,reason,plan FROM task_admissions WHERE id=?").get(runId);
    const over=this.db.sqlite.prepare("SELECT worker_id,claim_id FROM task_dispatch_workers WHERE run_id=? AND state IN ('claimed','sending') AND lease_until<=?").all(runId,now)
      .filter(({claim_id})=>!this.active.has(String(claim_id)));
    if(over.length&&!this.times.driven?.(runId))for(const {worker_id} of over)this.expire(runId,String(worker_id),"interrupted",now);
    if (!run || run.state!=="admitted") {
      const cancelled=run?.state==="cancelled", reason=run?.reason as string|undefined ?? "admission_missing";
      const over=["queued","claimed",...(cancelled||reason==="workspace_changed"?["sending"]:[]),...(cancelled?["held"]:[])];
      this.db.sqlite.prepare("UPDATE task_dispatch_workers SET state=?,reason=?,lease_until=NULL,finished_at=? WHERE run_id=? AND state IN (SELECT value FROM json_each(?))")
        .run(cancelled?"cancelled":"held",reason,now,runId,JSON.stringify(over));
    }
  }
  private expire(runId:string,workerId:string,reason:"lease_expired"|"interrupted",now:number) {
    this.db.sqlite.prepare("UPDATE task_dispatch_workers SET state='held',reason=?,lease_until=NULL,finished_at=? WHERE run_id=? AND worker_id=? AND state IN ('claimed','sending')").run(reason,now,runId,workerId);
  }
  private queued(runId:string) {return new Set(this.rows(runId).flatMap(({worker_id,state})=>state==="queued"?[worker_id]:[]));}
  private replan(runId:string,plan:TaskPlan) {this.db.sqlite.prepare("UPDATE task_admissions SET plan=? WHERE id=?").run(JSON.stringify(plan),runId);}
  /** The part goes to the next one who can do it now, and how much that one thinks is up to the settings. `false` when there is nobody. */
  private passOn({id,recordId,plan}:RunningTask,workerId:string,tried:boolean):boolean {
    const worker=plan.workers.find(worker=>worker.id===workerId)!,next=worker.fallback.find(to=>canTakePart(this.db,recordId,to));
    if(!next)return false;
    const others=worker.fallback.filter(to=>to!==next),had=worker.destination;
    Object.assign(worker,{destination:next,thinking:undefined,deadlineMs:taskDeadline(next),...(tried?{fallback:others,tried:[...worker.tried??[],had]}:{fallback:[...others,had]})});
    this.replan(id,plan);
    return true;
  }
  private get programs() {return this.times.programs??programsAtOnce();}
  private queue(runId:string,{workers,maxConcurrent}:TaskPlan) {
    const rows=new Map(this.rows(runId).map(row=>[row.worker_id as string,row]));
    return planQueue(workers.map(({id,destination,dependsOn})=>({id,lane:taskLane(destination.model),dependsOn,state:queueState(rows.get(id)!.state as WorkerState)})),
      taskPlaces(this.db,runId,workers.map(({destination})=>destination.model),maxConcurrent,{programs:this.programs,now:this.now(),chats:this.times.chats?.()}));
  }
  /** Why a queued worker of a run that goes on has not begun. */
  waitOf(runId:string,workerId:string):LiveWait|undefined {
    return this.db.transaction(()=>{
      const run=this.db.sqlite.prepare("SELECT plan FROM task_admissions WHERE id=?").get(runId),rows=this.rows(runId);
      if(typeof run?.plan!=="string"||!rows.length)return;
      const plan=JSON.parse(run.plan) as TaskPlan,wait=this.queue(runId,plan).waiting.find(({id})=>id===workerId),model=plan.workers.find(({id})=>id===workerId)?.destination.model;
      if(!wait||!model)return;
      if("waitingFor" in wait)return {why:"after",names:wait.waitingFor.map(other=>plan.workers.find(({id})=>id===other)?.role??other)};
      const running=rows.filter(({state})=>live(state)).length;
      return {why:"room",most:wait.reason==="lane_capacity"?placesOf(taskLane(model)):running>=plan.maxConcurrent?plan.maxConcurrent:this.programs};
    });
  }
  /** Whether nothing but a place is missing for one of its workers. */
  private waitsForPlace(runId:string):boolean {
    if(isIncognito(this.db))return false;
    const run=this.db.sqlite.prepare("SELECT state,plan FROM task_admissions WHERE id=?").get(runId),rows=this.rows(runId);
    if(run?.state!=="admitted"||typeof run.plan!=="string"||!rows.length)return false;
    return this.queue(runId,JSON.parse(run.plan) as TaskPlan).waiting.some(({reason})=>reason==="lane_capacity"||reason==="global_capacity");
  }
  /** Atomic durable claim. Multiple independent processes cannot claim the same worker or overbook the run. */
  claim(runId:string, permitted:TaskPermission): Claim[] {
    // Nothing new is claimed while Solum is incognito, in this process or another one: the check sits with
    // every other dispatch gate, before the transaction that would write the claim.
    if(isIncognito(this.db)) return [];
    const claims=this.admissions.withCurrent(runId,permitted,run=>{
      this.initialize(runId,run.plan.workers);this.settle(runId);
      const queued=this.queued(runId);
      for(const {id,destination,fallback} of run.plan.workers)if(queued.has(id)&&fallback.length&&!canTakePart(this.db,run.recordId,destination))this.passOn(run,id,false);
      return this.queue(runId,run.plan).candidates.map((workerId):Claim=>{
        const worker=run.plan.workers.find(worker=>worker.id===workerId)!;
        const claimId=randomUUID(), leaseUntil=this.now()+worker.deadlineMs;
        const changed=this.db.sqlite.prepare("UPDATE task_dispatch_workers SET state='claimed',claim_id=?,owner_id=?,lease_until=? WHERE run_id=? AND worker_id=? AND state='queued'")
          .run(claimId,this.ownerId,leaseUntil,runId,worker.id).changes;
        if(changed!==1) throw new Error("Task claim was lost.");
        return {runId,worker,claimId,ownerId:this.ownerId,leaseUntil};
      });
    });
    if(claims===null){this.db.transaction(()=>this.settle(runId));return [];}
    return claims;
  }
  /** Called synchronously by a trusted transport immediately before sending. The durable sending marker is committed
   * first. With a different/unknown destination, a lease that is over, a cancellation or a setting against it nothing is sent. */
  private beforeSend(claim:Claim,permitted:TaskPermission,actual:Destination) {
    if(!same(claim.worker.destination,actual)) throw new Error("Task destination changed.");
    // Asked right before the send: a worker claimed before the session began sends nothing into an incognito one. It is
    // recorded as refused before dispatch, never as sent, and never replayed afterwards.
    if(isIncognito(this.db)) throw new Error("Solum is incognito, so no Task is dispatched.");
    const allowed=this.admissions.withCurrent(claim.runId,permitted,run=>{
      this.settle(claim.runId);
      const worker=run.plan.workers.find(worker=>worker.id===claim.worker.id),row=this.row(claim);
      if(!worker||!same(worker.destination,actual)||!row||row.state!=="claimed"||!((this.active.get(claim.claimId)?.time.left()??0)>0)) return false;
      return this.db.sqlite.prepare("UPDATE task_dispatch_workers SET state='sending',sent_at=? WHERE claim_id=? AND state='claimed'").run(this.now(),claim.claimId).changes===1;
    });
    if(!allowed){this.db.transaction(()=>this.settle(claim.runId));throw new Error("Task permission or claim changed.");}
  }
  /** `slept`: the computer was asleep while this worker had its part. */
  private complete(claim:Claim, answer:WorkerResult|undefined, checked:boolean, rejectedBeforeSend:boolean, unsent=false, slept=false) {
    this.db.transaction(()=>{
      this.settle(claim.runId);
      const row=this.row(claim);if(!row)return;
      const run=this.admissions.peek(claim.runId);
      // The connection was gone after the sleep, and the adapter proves that nobody got the request. So it is asked for again, once.
      if(unsent&&slept&&live(row.state)&&row.asked_again===0&&run?.state==="admitted"&&!isIncognito(this.db)){
        this.db.sqlite.prepare(`UPDATE task_dispatch_workers SET state='queued',reason=NULL,claim_id=NULL,owner_id=NULL,lease_until=NULL,sent_at=NULL,asked_again=1
          WHERE claim_id=?`).run(claim.claimId);
        return;
      }
      const valid=answer!==undefined&&checked;
      // After its deadline, but the row is still that of this claim, so nobody else has the work. It counts, and what waits for it goes on.
      const late=valid&&row.state==="held"&&row.reason==="lease_expired"&&run?.state==="admitted";
      // What comes after a worker was stopped or interrupted is nobody's any more.
      if(!live(row.state)&&!late)return;
      const refused=rejectedBeforeSend&&!checked&&answer===undefined;
      const usage=valid?answer?.usage:undefined;
      const state=valid?answer!.status:unsent||refused?"held":"failed";
      // A worker only returns text, so it does no harm when two had the same part.
      if(state!=="succeeded"&&!late&&run?.state==="admitted"&&run.plan&&!isIncognito(this.db)&&this.passOn({...run,plan:run.plan},claim.worker.id,true)){
        this.db.sqlite.prepare(`UPDATE task_dispatch_workers SET ${ANEW} WHERE claim_id=?`).run(claim.claimId);
        return;
      }
      const reason=valid?(answer!.status==="failed"?"worker_failed":null):unsent?"unsent":refused?"pre_dispatch_refused":"no_answer";
      this.db.sqlite.prepare(`UPDATE task_dispatch_workers SET state=?,reason=?,result=?,usage_tokens=?,usage_cost_micros=?,late=?,lease_until=NULL,finished_at=?,receipt_at=?
        WHERE claim_id=? AND owner_id=?`).run(state,reason,valid?answer!.text:null,usage?.tokens??null,usage?.costMicros??null,late?1:0,this.now(),valid?this.now():null,claim.claimId,claim.ownerId);
    });
  }
  private async runClaim(claim:Claim, permitted:TaskPermission,adapter:WorkerAdapter) {
    const controller=new AbortController();
    let checked=false,rejected=false,violated=false,timeUp=false;
    let stop!:()=>void;
    const stopped=new Promise<{stopped:true}>(resolve=>{stop=()=>resolve({stopped:true});controller.signal.addEventListener("abort",stop,{once:true});});
    const time=afterWorking(claim.worker.deadlineMs,()=>{timeUp=true;controller.abort();},{watch:this.times.watch??sinceStart,now:this.now,onSleep:(sleep,left)=>this.woke(claim,sleep,left)});
    this.active.set(claim.claimId,{runId:claim.runId,controller,time});
    const finished=Promise.resolve().then(()=>{
      controller.signal.throwIfAborted();
      return adapter.run(structuredClone(claim.worker),{signal:controller.signal,check:actual=>{
        if(checked||rejected){violated=true;throw new Error("Worker attempted another dispatch.");}
        try {controller.signal.throwIfAborted();this.beforeSend(claim,permitted,actual);checked=true;}
        catch(error){rejected=true;throw error;}
      }});
    }).then(answer=>({answer:resultOf(answer),unsent:false}),error=>({answer:undefined,unsent:error instanceof TaskWorkerNotSent})).catch(()=>({answer:undefined,unsent:false}));
    try{
      const first=await Promise.race([finished,stopped]);
      if("stopped" in first){
        if(timeUp)this.db.transaction(()=>{this.settle(claim.runId);this.expire(claim.runId,claim.worker.id,"lease_expired",this.now());});
        else this.complete(claim,undefined,false,false);
        // A trusted adapter is expected to honour abort; one that is late cannot block unrelated work or rewrite
        // a cancelled state.
        const left=finished.then(({answer})=>{if(!violated&&answer&&checked)this.complete(claim,answer,checked,false);}).catch(()=>{}).finally(()=>this.leaving.delete(left));
        if(timeUp)this.leaving.set(left,claim.runId);
      } else {
        const unsent=first.unsent&&!violated,slept=time.slept(),rest=this.times.restMs??10_000;
        if(unsent&&slept)await Promise.race([pause(Math.min(rest,Math.max(0,slept.to+rest-this.now()))),stopped]);
        this.complete(claim,violated?undefined:first.answer,checked&&!violated,rejected&&!violated,unsent,!!slept);
      }
    }finally{time.clear();controller.signal.removeEventListener("abort",stop);this.active.delete(claim.claimId);roomFreed();}
  }
  /** Its lease goes on by the time that the computer was asleep, for whoever comes after this process. */
  private woke(claim:Claim,{from,to}:Sleep,left:number) {
    try{if(!isIncognito(this.db))this.db.sqlite.prepare("UPDATE task_dispatch_workers SET lease_until=?,asleep_from=?,asleep_to=? WHERE claim_id=? AND state IN ('claimed','sending')").run(to+left,from,to,claim.claimId);}
    catch(error){console.error(`A Task after a sleep: ${(error as Error).message}`);}
  }
  /** What waits for a worker whose time is over goes on when that one has answered after all. A run is not over while its programs are still ending. */
  private async answeredLate(runId:string):Promise<boolean> {
    const until=performance.now()+(this.times.graceMs??6_000),mine=()=>[...this.leaving].flatMap(([left,id])=>id===runId?[left]:[]);
    const admitted=()=>this.db.sqlite.prepare("SELECT state FROM task_admissions WHERE id=?").get(runId)?.state==="admitted",before=mine().length;
    while(mine().length===before&&before&&admitted()&&performance.now()<until)await Promise.race([...mine(),pause(100)]);
    return mine().length<before;
  }
  /** Once nothing runs any more, a worker that needs one that did not succeed can never start. */
  private giveUpBlocked(runId:string) {
    if(isIncognito(this.db))return;
    this.db.transaction(()=>{
      const run=this.db.sqlite.prepare("SELECT state,plan FROM task_admissions WHERE id=?").get(runId);
      if(run?.state!=="admitted"||typeof run.plan!=="string")return;
      const {workers}=JSON.parse(run.plan) as TaskPlan;
      const hold=this.db.sqlite.prepare("UPDATE task_dispatch_workers SET state='held',reason='dependency_failed',finished_at=? WHERE run_id=? AND worker_id=? AND state='queued'");
      for(let changed=true;changed;){
        changed=false;
        const states=new Map(this.rows(runId).map(row=>[row.worker_id,row.state]));
        for(const {id,dependsOn} of workers)if(states.get(id)==="queued"&&dependsOn.some(other=>["failed","held","cancelled"].includes(String(states.get(other)))))
          changed=hold.run(this.now(),runId,id).changes>0||changed;
      }
    });
  }
  /** Independent work refills capacity when any attempt finishes, not only after every peer completes. */
  async drive(runId:string,permitted:TaskPermission,adapter:WorkerAdapter):Promise<DispatchSnapshot> {
    const pending=new Set<Promise<void>>();let fatal:unknown;
    try{
      for(;;){
        if(!fatal)for(const claim of this.claim(runId,permitted)){
          const work=this.runClaim(claim,permitted,adapter).catch(error=>{fatal??=error;}).finally(()=>pending.delete(work));pending.add(work);
        }
        const waits=!fatal&&this.waitsForPlace(runId);
        if(!pending.size&&!waits){
          if(fatal||!await this.answeredLate(runId))break;
          continue;
        }
        await Promise.race([...pending,...(waits?[untilRoom()]:[])]);
      }
      if(fatal)throw fatal;
      this.giveUpBlocked(runId);
      return this.snapshot(runId);
    }catch(error){
      for(const active of this.active.values())if(active.runId===runId)active.controller.abort();
      await Promise.allSettled(pending);throw error;
    }
  }
  /** Cancel durable admission and signal only owned in-process attempts. Remote/other process completion may arrive late. */
  cancel(runId:string):DispatchSnapshot {
    this.admissions.cancel(runId);this.db.transaction(()=>this.settle(runId));
    this.abort(runId);
    return this.snapshot(runId);
  }
  /** Solum ends, or may not go on with it. Nobody has cancelled it, so what has not come back can be run again. */
  interrupt(runId:string):void {
    this.db.sqlite.prepare("UPDATE task_dispatch_workers SET state='held',reason='interrupted',lease_until=NULL,finished_at=? WHERE run_id=? AND state IN ('queued','claimed','sending')").run(this.now(),runId);
    this.abort(runId);
  }
  /** In the transaction that runs it again. Who has returned a result keeps it. Every other part begins anew, and those who had it before can have it again. */
  again(runId:string):void {
    this.db.sqlite.prepare(`UPDATE task_dispatch_workers SET ${ANEW} WHERE run_id=? AND state<>'succeeded'`).run(runId);
    const plan=this.admissions.peek(runId)?.plan,anew=this.queued(runId);
    if(!plan)return;
    for(const worker of plan.workers)if(worker.tried&&anew.has(worker.id)){worker.fallback.push(...worker.tried);delete worker.tried;}
    this.replan(runId,plan);
  }
  private abort(runId:string) {
    for(const active of this.active.values())if(active.runId===runId)active.controller.abort();
    roomFreed();
  }
  /** Read-only activity observation; expiry and owner identity are interpreted by the lifecycle owner.
   * This does not settle a row or read the worker result. */
  activity(runId:string):TaskWorkerActivity[]{
    return this.db.sqlite.prepare("SELECT worker_id,state,reason,uncertain,lease_until,sent_at,finished_at FROM task_dispatch_workers WHERE run_id=? ORDER BY ordinal").all(runId).map(row=>({
      workerId:row.worker_id as string,state:row.state as WorkerState,...(reasonOf(row)!==null&&{reason:reasonOf(row)!}),
      ...(typeof row.lease_until==="number"&&{leaseUntil:row.lease_until}),...(typeof row.sent_at==="number"&&{sentAt:row.sent_at}),
      ...(typeof row.finished_at==="number"&&{finishedAt:row.finished_at}),
    }));
  }
  snapshot(runId:string):DispatchSnapshot {
    return this.db.transaction(()=>{
      // A read settles nothing while Solum is incognito: the session writes no lease away. An expired lease is still
      // recognised by whoever reads it, so nothing looks live that is not.
      if(!isIncognito(this.db)) this.settle(runId);const rows=this.rows(runId),run=this.db.sqlite.prepare("SELECT state,plan FROM task_admissions WHERE id=?").get(runId);
      const plan=typeof run?.plan==="string"?JSON.parse(run.plan) as TaskPlan:undefined;
      const waiting=run?.state==="admitted"&&plan&&rows.length?this.queue(runId,plan).waiting:[];
      const destinations=new Map(plan?.workers.map(worker=>[worker.id,worker.destination]));
      return {workers:rows.map(row=>receipt(row,destinations.get(row.worker_id as string))),waiting};
    });
  }
}
