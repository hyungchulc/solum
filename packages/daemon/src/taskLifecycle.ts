import { createHash } from "node:crypto";
import {
  TaskAdmissions, TaskDispatch, installTaskLifecycleSchema, taskAdmissionProposal, taskModelAdapter, taskModelPayload, taskWorkerHere,taskWorkerProvider,wasCutOff,workspaceKey,whyFull,
  taskAnswerPayload, assertNotIncognito, isIncognito, isSafeMode,
  type ToolStep,type OneDb,type TaskAdmission, type TaskAdmissionAuthority, type TaskPlan, type TaskRecipientGrant, type TaskPayloadIdentity,
  type TaskModelApproval, type TaskPlannerScope, type CurrentPlannerScope,type TaskAnswerWhy,clipTask,projectOf,rulesForTask,mayWork,isPrivateTask,type LiveWork,type LiveProject,type OwnWork,type DispatchTimes,type SolumText,taskPolicyRevision,
} from "@solum/core";
import { approvedHomeTaskScope,plannedTask,type HomeTaskAccess } from "./homeTaskPlanner.js";
import { HttpError,refuse } from "./refuse.js";
import { TaskAnswers,type TaskAnswerState } from "./taskAnswers.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const MAX_CONCURRENT = 4;
const MAX_PROVIDER_WORKERS = 2;
// Tasks run beside each other, and their workers wait for a place in `TaskDispatch`. Only what came of the same record waits for its end:
// it would do the same work twice.
const SAME_RUNS="SELECT 1 FROM task_api_starts s JOIN task_admissions a ON a.id=s.run_id WHERE s.state='running' AND a.record_id=?";
const open=(state:string)=>state==="queued"||state==="claimed"||state==="sending";
const CHANGED:SolumText={key:"Task permissions or model settings changed. Ask again to create a fresh proposal."};

const strings = (raw: unknown): string[] => {
  if (!Array.isArray(raw) || raw.length > 16 || raw.some(v => typeof v !== "string" || !/^[a-f0-9]{64}$/.test(v)) || new Set(raw).size !== raw.length)
    throw new HttpError(400, "Invalid exact payload approval.");
  return raw;
};
function object(raw: unknown, keys: string[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== keys.length || keys.some(key => !Object.hasOwn(raw, key)))
    throw new HttpError(400, "Invalid task request fields.");
  return raw as Record<string,unknown>;
}
/** `own`: for a task that the user had before. Only such a one can stay on this computer, with a model that runs here. */
const allowed = (plan:TaskPlan,own=false) => {
  if(own&&plan.localOnly){
    if(plan.answer||plan.workers.some(({destination,fallback})=>!taskWorkerHere(destination)||fallback.length))
      throw new HttpError(400,"This task worker route or input is not supported.");
    return;
  }
  // Only the reviewed existing bounded Claude/Codex worker adapter (default or named). No fallback, local/unknown
  // route, implicit source or unsupported grant is silently substituted.
  const counts = new Map<string,number>();
  for (const worker of plan.workers) {
    const {destination} = worker;
    const provider=taskWorkerProvider(destination);
    if (worker.fallback.length || !provider ||
        worker.inputs.some(ref => ref.kind !== (own ? "record" : "direct_request")))
      throw new HttpError(400, "This task worker route or input is not supported.");
    counts.set(provider, (counts.get(provider) ?? 0) + 1);
  }
  if (plan.localOnly || plan.maxConcurrent > MAX_CONCURRENT || [...counts.values()].some(n=>n>MAX_PROVIDER_WORKERS))
    throw new HttpError(400, "Task capacity or local-only restriction is not supported.");
  // The last step goes to the model that the user talks to, which only has to be one exact model of a provider.
  if (plan.answer && plan.main.destination.place.at !== "provider") throw new HttpError(400, "This task worker route or input is not supported.");
};
function grants(plan:TaskPlan):TaskRecipientGrant[] {
  const recipients = new Map<string,TaskRecipientGrant>();
  for(const item of [plan.main,...plan.workers]) for(const destination of [item.destination,...item.fallback]) {
    const key=JSON.stringify(destination), grant=recipients.get(key) ?? {destination,inputs:[]};
    for(const ref of item.inputs) if(!grant.inputs.some(existing=>JSON.stringify(existing)===JSON.stringify(ref))) grant.inputs.push(ref);
    recipients.set(key,grant);
  }
  return [...recipients.values()];
}

export interface ProjectTaskRun {
  runId:string; recordId:string; workers:number;
  /** `interrupted` also stands for a run that nobody drives any more, so nothing is shown as running that is not. */
  state:"waiting"|"held"|"running"|"finished"|"interrupted"|"cancelled";
  at:string;
}

/** Managed, direct desktop requests only. An admitted plan is inert. The separately confirmed exact worker payload
 * digest set can start it once, with no fallback, resume, background scan or automatic execution. */
export class TaskLifecycle {
  private readonly admissions:TaskAdmissions;
  private readonly dispatch:TaskDispatch;
  private readonly answers:TaskAnswers;
  private active = new Map<string,Promise<unknown>>();
  private closing = false;
  constructor(private readonly db:OneDb, private readonly adapter = taskModelAdapter, places:Pick<DispatchTimes,"programs"|"chats"> = {}) {
    this.admissions = new TaskAdmissions(db);
    this.dispatch = new TaskDispatch(db,Date.now,{...places,driven:runId=>db.sqlite.prepare("SELECT 1 FROM task_api_starts WHERE run_id=? AND state='running'").get(runId)!==undefined});
    installTaskLifecycleSchema(db);
    this.answers = new TaskAnswers(db,this.admissions,this.dispatch,{closing:()=>this.closing,running:runId=>this.active.has(runId),
      allowed:(run,to)=>run.workspace===workspaceKey(db)&&!isSafeMode(db.workspaceDir)&&(to.place.at==="here"||!this.policy().localOnly)&&mayWork(rulesForTask(db,run.recordId),to)});
    this.settleAnswers();
  }
  /** The answer to a run that is over, where a stop of Solum, safe mode or an incognito session has held it up. */
  settleAnswers() {
    try{this.answers.settle();}catch(error){console.error(`The results of a Task: ${(error as Error).message}`);}
  }
  /** Only for the solumd that has just got the lock of this workspace, before its first Task: whoever else drove a Task is gone then.
   * Nothing begins again by itself. */
  settleCutOff():number {
    const cutOff=this.db.transaction(()=>{
      const runs=this.db.sqlite.prepare("SELECT run_id FROM task_api_starts WHERE state='running'").all();
      for(const {run_id} of runs)this.finish(String(run_id));
      return runs.length;
    });
    if(cutOff)this.settleAnswers();
    return cutOff;
  }
  /** A run is over. What has not come back by now is interrupted, and the user can have it run again. */
  private finish(runId:string) {
    const workers=this.dispatch.activity(runId),cutOff=!workers.length||workers.some(({state,reason})=>open(state)||reason==="interrupted");
    if(cutOff)this.dispatch.interrupt(runId);
    this.db.sqlite.prepare("UPDATE task_api_starts SET state='finished',finished_at=?,cut_off=? WHERE run_id=? AND state='running'").run(new Date().toISOString(),Number(cutOff),runId);
  }
  private requireOpen() {
    if(this.closing) throw new HttpError(409,"Task execution is closing.");
  }
  private policy() {
    // Respect the Home local-only setting even before #351 is integrated. Missing means current default false;
    // a malformed restriction fails closed. Monotonic triggers invalidate even off/on/off within one clock tick.
    const local=this.db.sqlite.prepare("SELECT value FROM settings WHERE key='privacy.homeLocalOnly'").get()?.value;
    const safe=isSafeMode(this.db.workspaceDir);
    return { provenance:"user_direct",workspace:workspaceKey(this.db),
      policyRevision:taskPolicyRevision(this.db),localOnly:safe||(local!==undefined&&local!=="false") } as const;
  }
  /** Safe mode stops everything. "Only on this computer" stops what leaves it. */
  private barred(plan:TaskPlan):boolean {return isSafeMode(this.db.workspaceDir)||this.policy().localOnly&&!plan.localOnly;}
  private authority(plan:TaskPlan):TaskAdmissionAuthority {
    return {...this.policy(),recipients:grants(plan),maxWorkers:4,maxConcurrent:MAX_CONCURRENT};
  }
  admit(raw:unknown) {
    this.requireOpen();
    // A durable Task and its receipt are writes by themselves: none is taken while Solum is incognito.
    assertNotIncognito(this.db);
    const proposal=taskAdmissionProposal(raw);
    allowed(proposal.plan);
    return this.admissions.admit(proposal,this.authority(proposal.plan));
  }
  /** The plan for a task that the user has already, for their own press alone. It waits for a yes to its exact payload like every other one. */
  proposeOwn(recordId:string,plan:TaskPlan,free:()=>void):TaskAdmission {
    this.requireOpen();
    assertNotIncognito(this.db);
    allowed(plan,true);
    if(this.barred(plan))throw new HttpError(409,"Task capacity or local-only restriction is not supported.");
    return this.admissions.admitOwn(recordId,plan,this.authority(plan),()=>{assertNotIncognito(this.db);this.requireFree(recordId);free();});
  }
  withdrawOwn(recordId:string):void {this.admissions.withdrawOwn(recordId);}
  /** Whether nothing of this task is at work. Called in the transaction of what comes next. */
  requireFree(recordId:string):void {
    const rows=this.db.sqlite.prepare(`SELECT a.own_task,a.state AS admission,a.policy_revision,s.state,s.answer_state
      FROM task_admissions a LEFT JOIN task_api_starts s ON s.run_id=a.id WHERE a.record_id=? AND a.workspace_key=?`).all(recordId,workspaceKey(this.db));
    if(rows.some(({state,answer_state})=>state==="running"||answer_state==="due"||answer_state==="sending"))throw refuse(409,"This task is being worked on already.");
    if(rows.some(({own_task,admission,state,policy_revision})=>own_task===0&&admission==="admitted"&&state===null&&policy_revision===this.policy().policyRevision))
      throw refuse(409,"A proposal from the chat waits for this task. Approve or cancel that one first.");
  }
  /** How a run that was started stands. What nobody drives any more is over, whatever its row says. */
  private stands({id,state,start_state,cut_off}:Record<string,unknown>):"running"|"finished"|"interrupted"|"cancelled" {
    return state==="cancelled"?"cancelled":start_state==="running"?this.active.has(String(id))?"running":"interrupted":wasCutOff({state:start_state,cut_off})?"interrupted":"finished";
  }
  /** What waits for a yes, and the last run that the user has started from this task. */
  ownWork(recordId:string):OwnWork {
    const {workspace,policyRevision}=this.policy();
    const rows=this.db.sqlite.prepare(`SELECT a.id,a.own_task,a.state,a.policy_revision,a.plan,a.begun,s.state AS start_state,s.cut_off,s.answer_state,s.started_at,
      (SELECT count(*) FROM task_dispatch_workers w WHERE w.run_id=a.id AND w.state='succeeded') AS done
      FROM task_admissions a LEFT JOIN task_api_starts s ON s.run_id=a.id WHERE a.record_id=? AND a.workspace_key=? ORDER BY a.rowid DESC`).all(recordId,workspace);
    const chat=rows.find(row=>row.own_task===0),own=rows.filter(row=>row.own_task===1);
    const pending=!!chat&&(chat.state==="admitted"&&chat.start_state===null&&chat.policy_revision===policyRevision||chat.start_state==="running"||chat.answer_state==="due"||chat.answer_state==="sending");
    const waits=own.find(({begun,state,policy_revision,plan})=>begun===0&&state==="admitted"&&policy_revision===policyRevision&&typeof plan==="string"&&!this.barred(JSON.parse(plan) as TaskPlan));
    const last=own.find(({start_state})=>start_state!==null);
    const stands=last&&this.stands(last),state=stands==="finished"?Number(last!.done)>0?"done":"failed":stands;
    return {...(chat&&{chat:{runId:String(chat.id),pending}}),...(waits&&{proposal:{runId:String(waits.id),model:(JSON.parse(String(waits.plan)) as TaskPlan).workers[0]!.destination.model}}),
      ...(last&&state&&{run:{runId:String(last.id),state,startedAt:String(last.started_at)}})};
  }
  /** Whether one of these still waits to be looked at and could be started. One from before a change of the settings cannot any more. */
  waits(submissions:string):boolean {
    const {workspace,policyRevision}=this.policy();
    return !!this.db.sqlite.prepare(`SELECT 1 FROM task_admissions a WHERE substr(a.submission_id,1,?)=? AND a.state='admitted' AND a.workspace_key=? AND a.policy_revision=?
      AND NOT EXISTS (SELECT 1 FROM task_api_starts s WHERE s.run_id=a.id)`).get(submissions.length,submissions,workspace,policyRevision);
  }
  /** Trusted selected-LLM tool handler; not a REST or MCP endpoint. Only opt-in current direct turns can create
   * this inert Task. The scope and current-turn check are host-owned, never copied from tool output. */
  admitPlanned(raw:unknown,scope:TaskPlannerScope,current:CurrentPlannerScope) {
    this.requireOpen();
    assertNotIncognito(this.db);
    const bound=structuredClone(scope);
    if(bound.workspace!==workspaceKey(this.db))throw new HttpError(409,"Task planner workspace changed.");
    const proposal=plannedTask(this.db,raw,bound,current);
    if(!current(bound))throw new HttpError(409,"Task planner turn changed.");
    return this.admit(proposal);
  }
  /** The chat host first links any project, then reserves only a newly admitted plan. The receipt,
   * admission and optional start commit together. No CLI may see the request before that commit. */
  commitPlanned<T>(raw:unknown,scope:TaskPlannerScope,current:CurrentPlannerScope,
    use:(run:TaskAdmission,authorize:()=>NonNullable<ToolStep["taskProposal"]>["authorization"])=>T,access?:HomeTaskAccess):T {
    assertNotIncognito(this.db);
    this.requireOpen();
    const bound=structuredClone(scope),proposal=plannedTask(this.db,raw,bound,current);
    allowed(proposal.plan);
    const authority=this.authority(proposal.plan);
    const valid=()=>bound.workspace===workspaceKey(this.db)&&current(bound)&&authority.policyRevision===this.authority(proposal.plan).policyRevision;
    let launch:(()=>Promise<unknown>)|undefined;
    const result=this.admissions.admitAnd(proposal,authority,valid,(run,created)=>use(run,()=>{
      if(!created||!access||!valid()||!approvedHomeTaskScope(this.db,bound,access))return;
      const preview=this.inspect(run.id);
      if(preview.startBlocker||preview.limits.privateMode||preview.start!=="not_started"||!preview.payloads.length||
        !!run.plan?.answer!==!!preview.answer?.payload)return;
      const payloadDigests=preview.payloads.map(payload=>payload.digest);
      if(preview.answer?.payload)payloadDigests.push(preview.answer.payload.digest);
      launch=this.reserve(run.id,{payloadDigests},new AbortController().signal,()=>approvedHomeTaskScope(this.db,bound,access)&&!isPrivateTask(this.db,run));
      return {source:"home_full_access",scopeDigest:access.scopeDigest,requestDigest:run.requestDigest,payloadDigests};
    }));
    // The durable Task owns cancellation and shutdown after the Home turn finishes.
    if(launch)void launch().catch(()=>{/* it is in its receipt */});
    return result;
  }
  /** A trusted chat boundary may start an admitted plan only when current user approval covers every exact
   * payload. No model-provided grant or digest is accepted here.
   * The same current approval is checked again at each actual pre-send callback. */
  async startPlanned(runId:string,scope:TaskPlannerScope,current:CurrentPlannerScope,grant:TaskModelApproval,signal:AbortSignal) {
    this.requireOpen();
    // An approval is of the moment it was given: while Solum is incognito no Task is set going, and the approval cannot
    // grow back when the session ends (entering and leaving each move the policy revision on).
    assertNotIncognito(this.db);
    const bound=structuredClone(scope),run=this.inspect(runId);
    const submission="planner:"+createHash("sha256").update(JSON.stringify([bound.workspace,bound.conversationId,bound.turnId])).digest("hex");
    if(bound.source!=="direct_user_turn"||bound.allowCreate!==true||bound.localOnly!==false||bound.workspace!==workspaceKey(this.db)||!current(bound)||
      run.run.submissionId!==submission||run.run.conversationId!==bound.conversationId||this.db.getRecord(run.run.recordId)?.body!==bound.directMessage||
      JSON.stringify(run.run.plan?.main.destination)!==JSON.stringify(bound.main.destination)||!run.payloads.length||
      run.payloads.some(({runId,workerId,destination,digest})=>grant.permits({runId,workerId,destination,digest})!==true))
      throw new HttpError(409,"Current direct-turn exact Task approval is required.");
    return this.start(runId,{payloadDigests:run.payloads.map(({digest})=>digest)},signal,
      payload=>bound.allowCreate===true&&bound.localOnly===false&&current(bound)&&grant.permits(payload)===true);
  }
  /** What stands in the way of a start now, in words for the user. It is asked again in the transaction that starts. */
  private stopped(recordId:string,plan:TaskPlan,workers=plan.workers):SolumText|undefined {
    if(isSafeMode(this.db.workspaceDir))return {key:"Solum is in safe mode, so no task starts."};
    if(this.barred(plan))return CHANGED;
    if(this.db.sqlite.prepare(SAME_RUNS).get(recordId))return {key:"This task is being worked on already."};
    if(!this.withinProjects(recordId,plan))return {key:"A project of this Task does not let all of these programs work on it. Ask for the Task again, or change what the project may use. The model that puts the results together counts too."};
    for(const {destination:{model,place}} of workers){
      const reason=whyFull(this.db,model,place.at==="here");
      if(reason)return {key:"{name}: {reason}",params:{name:"name" in place?place.name:model,reason}};
    }
  }
  /** Whether a project of this Task lets all of it work. The model that puts the results together works on it too. */
  private withinProjects(recordId:string,plan:TaskPlan):boolean {
    const rules=rulesForTask(this.db,recordId);
    return [...plan.workers,...(plan.answer?[plan.main]:[])].every(({destination})=>mayWork(rules,destination));
  }
  inspect(runId:string) {
    const run=this.admissions.read(runId);
    if(!run||run.workspace!==workspaceKey(this.db)) throw new HttpError(404,"Task not found.");
    const row=this.db.sqlite.prepare("SELECT state,cut_off,answer_state,answer_why FROM task_api_starts WHERE run_id=?").get(runId),stands=row&&this.stands({id:runId,state:run.state,start_state:row.state,cut_off:row.cut_off});
    const current=run.plan&&run.state==="admitted"&&run.policyRevision===this.authority(run.plan).policyRevision&&!this.barred(run.plan);
    const payloads=current&&!row?run.plan!.workers.map(worker=>taskModelPayload(this.db,runId,worker.id)):[];
    const snapshot=this.dispatch.snapshot(runId),start=!row?"not_started" as const:row.state==="running"&&this.active.has(runId)?"running" as const:"finished" as const;
    // Nothing of a run that is over can still be at work, whoever left it like that.
    const dispatch=start==="finished"?{workers:snapshot.workers.map(worker=>open(worker.state)?{...worker,state:"held" as const,reason:"interrupted",leaseUntil:undefined}:worker),waiting:[]}:snapshot;
    const startBlocker=start!=="not_started"?undefined:current?this.stopped(run.recordId,run.plan!):CHANGED;
    const workerSummary={planned:run.plan?.workers.length??dispatch.workers.length,notStarted:Math.max(0,(run.plan?.workers.length??0)-dispatch.workers.length),
      queued:0,claimed:0,sending:0,succeeded:0,failed:0,held:0,cancelled:0};
    for(const worker of dispatch.workers)workerSummary[worker.state]++;
    const apart=row?.answer_state==="plain"&&workerSummary.planned>1&&row.answer_why!==null;
    const again=start==="finished"&&!!run.plan&&run.state!=="cancelled"&&(workerSummary.succeeded<workerSummary.planned||apart)&&row?.answer_state!=="due"&&row?.answer_state!=="sending";
    const answer=this.answerView(run,!!current&&!row);
    const {projects,programs}=rulesForTask(this.db,run.recordId),limits={privateMode:isPrivateTask(this.db,run),projects,...(programs&&{programs})};
    return {run,dispatch,start,...(stands==="interrupted"&&{interrupted:true as const}),...(again&&{again:true as const}),payloads,limits,...(answer&&{answer}),workerSummary,...(startBlocker&&{startBlocker})};
  }
  /** The last step: before the start what would be asked for and approved, and after it what became of it. A Task that no chat
   * began has nobody to tell. */
  private answerView(run:TaskAdmission,preview:boolean) {
    const row=this.db.sqlite.prepare("SELECT answer_state,answer_why,answer_tokens,answer_cost_micros FROM task_api_starts WHERE run_id=?").get(run.id),payload=preview&&run.conversationId?taskAnswerPayload(this.db,run):undefined;
    if(!payload&&!row?.answer_state)return;
    return {...(payload&&{payload}),...(row?.answer_state!=null&&{state:row.answer_state as TaskAnswerState}),...(typeof row?.answer_why==="string"&&{why:row.answer_why as TaskAnswerWhy}),
      ...(typeof row?.answer_tokens==="number"&&{tokens:row.answer_tokens}),...(typeof row?.answer_cost_micros==="number"&&{costMicros:row.answer_cost_micros})};
  }
  async start(runId:string,raw:unknown,signal:AbortSignal,currentGrant?:(payload:TaskPayloadIdentity)=>boolean) {
    return this.reserve(runId,raw,signal,currentGrant)();
  }
  private reserve(runId:string,raw:unknown,signal:AbortSignal,currentGrant?:(payload:TaskPayloadIdentity)=>boolean) {
    this.requireOpen();
    assertNotIncognito(this.db);
    const digests=strings(object(raw,["payloadDigests"]).payloadDigests);
    const inspected=this.inspect(runId), plan=inspected.run.plan;
    // That the results are put together needs no yes of its own.
    const workers=digests.filter(digest=>digest!==inspected.answer?.payload?.digest);
    if(!plan||inspected.start!=="not_started"||!inspected.payloads.length||
      workers.length!==inspected.payloads.length||inspected.payloads.some(payload=>!workers.includes(payload.digest))||signal.aborted)
      throw new HttpError(409,"Task or exact payload approval changed. Nothing started.");
    allowed(plan,inspected.run.ownTask);
    const authority=()=>this.authority(plan);
    const before=authority();
    this.db.transaction(()=>{
      // Asked again under the write lock: a session that began during the work above starts nothing.
      assertNotIncognito(this.db);
      const current=authority();
      if(current.workspace!==inspected.run.workspace||current.policyRevision!==inspected.run.policyRevision||current.policyRevision!==before.policyRevision)
        throw new HttpError(409,"The policy changed. Nothing started.");
      this.requireStart(inspected.run.recordId,plan);
      const row=this.db.sqlite.prepare("SELECT state,request_digest FROM task_admissions WHERE id=?").get(runId);
      if(row?.state!=="admitted"||row.request_digest!==inspected.run.requestDigest) throw new HttpError(409,"Task changed.");
      this.db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'running',0,?)").run(runId,current.workspace,new Date().toISOString());
      this.admissions.begin(runId);
      if(inspected.run.conversationId)this.answers.expect(runId);
    });
    return ()=>this.drive(runId,signal,this.approval(plan,inspected.payloads,before,signal,currentGrant),authority);
  }
  private requireStart(recordId:string,plan:TaskPlan,workers=plan.workers) {
    const stop=this.stopped(recordId,plan,workers);
    if(stop)throw refuse(409,stop.key,stop.params);
  }
  /** What has not come back once more, as it was ordered: after a stop of Solum, when a worker failed, or when nobody could put the results
   * together. Who has returned a result keeps it. */
  again(runId:string) {
    this.requireOpen();
    assertNotIncognito(this.db);
    const {run,again,dispatch}=this.inspect(runId),plan=run.plan;
    if(!again||!plan)throw refuse(409,"There is nothing in this task to run again.");
    allowed(plan,run.ownTask);
    const left=plan.workers.filter(({id})=>!dispatch.workers.some(({workerId,state})=>workerId===id&&state==="succeeded"));
    this.db.transaction(()=>{
      assertNotIncognito(this.db);
      this.requireStart(run.recordId,plan,left);
      if(run.conversationId)this.answers.expect(runId);
      if(!left.length)return;
      this.admissions.again(runId,this.policy().policyRevision);
      this.dispatch.again(runId);
      this.db.sqlite.prepare("UPDATE task_api_starts SET state='running',started_at=?,finished_at=NULL,cut_off=0,again=again+1 WHERE run_id=?").run(new Date().toISOString(),runId);
    });
    if(!left.length){this.answers.tell(runId);return this.inspect(runId);}
    const authority=()=>this.authority(plan),signal=new AbortController().signal;
    const payloads=plan.workers.map(worker=>taskModelPayload(this.db,runId,worker.id));
    void this.drive(runId,signal,this.approval(plan,payloads,authority(),signal),authority).catch(()=>{/* it is in its receipt */});
    return this.inspect(runId);
  }
  /** A yes to exactly these payloads, for as long as the settings are the ones that it was given under. */
  private approval(plan:TaskPlan,payloads:readonly TaskPayloadIdentity[],before:TaskAdmissionAuthority,signal:AbortSignal,currentGrant?:(payload:TaskPayloadIdentity)=>boolean):TaskModelApproval {
    const exact=new Map(payloads.map(({runId,workerId,destination,digest})=>[workerId,hash({runId,workerId,destination,digest})]));
    return {permits:(payload:TaskPayloadIdentity)=>{
      const now=this.authority(plan);
      return !this.closing&&!signal.aborted&&!isIncognito(this.db)&&exact.get(payload.workerId)===hash(payload)&&(!currentGrant||currentGrant(payload)===true)&&now.policyRevision===before.policyRevision&&
        !this.barred(plan)&&now.workspace===before.workspace;
    }};
  }
  private async drive(runId:string,signal:AbortSignal,approval:TaskModelApproval,authority:()=>TaskAdmissionAuthority) {
    // An abort event cannot throw into Node's event loop; final permission already rejects an aborted signal.
    const onAbort=()=>{try{this.dispatch.interrupt(runId);}catch{/* the end of the run below settles it */}};
    signal.addEventListener("abort",onAbort,{once:true});
    const work=(async()=>{
      try{
        if(signal.aborted||this.closing)this.dispatch.interrupt(runId);
        await this.dispatch.drive(runId,authority,this.adapter(this.db,runId,approval));
      }catch(error){console.error(`A Task: ${(error as Error).message}`);}
      finally{signal.removeEventListener("abort",onAbort);}
      this.finish(runId);
      return this.inspect(runId);
    })();
    this.active.set(runId,work);
    // From here on the answer in the chat has a life of its own, so whoever started the Task hears at once that the workers are done.
    try{return await work;}finally{this.active.delete(runId);this.answers.tell(runId);}
  }
  /** Native tray only needs a boolean for truly owned dispatch attempts. No title, model, input or output. Whether the time of one is
   * over is counted by its owner, in working time, and not by the clock on the wall. */
  hasRunningWorkers():boolean {
    return [...this.active.keys()].some(id=>{
      try{const run=this.admissions.peek(id);return run?.state==="admitted"&&run.workspace===workspaceKey(this.db)&&this.dispatch.activity(id).some(({state})=>state==="sending");}
      catch{return false;}
    });
  }
  /** Whether a Task works, which is a worker of it or the answer from what they brought. */
  works():boolean { return this.hasRunningWorkers()||this.answers.anyAsking(); }
  /** Bounded read-only durable projection. LiveBoard's ephemeral chat entries and these stable Task ids are disjoint.
   * What nobody drives any more is over, never a phantom live worker. */
  activity(projects:readonly LiveProject[],now=Date.now()):{live:LiveWork[];recent:LiveWork[]} {
    const live:LiveWork[]=[],recent:LiveWork[]=[],policy=this.policy(),since=now-10*60_000,cutoff=new Date(since).toISOString();
    const select=`SELECT a.id,r.title,r.id AS record_id,s.state AS start_state,s.started_at,s.finished_at
      FROM task_admissions a JOIN records r ON r.id=a.record_id AND r.type='task'
      LEFT JOIN task_api_starts s ON s.run_id=a.id
      WHERE a.workspace_key=? AND a.plan IS NOT NULL AND (a.own_task=0 OR a.begun=1)`;
    // Keep what runs ahead of proposal history. Recent terminals get a separate bounded lane,
    // so a large pending queue cannot hide the most recent actual completions.
    const going=this.db.sqlite.prepare(select+` AND (s.state='running' OR (s.state IS NULL AND a.state='admitted'))
      ORDER BY CASE WHEN s.state='running' THEN 0 ELSE 1 END,a.updated_at DESC,a.id LIMIT 128`).all(policy.workspace);
    const ended=this.db.sqlite.prepare(select+` AND (a.updated_at>=? OR s.finished_at>=? OR EXISTS(SELECT 1 FROM task_dispatch_workers w WHERE w.run_id=a.id AND w.finished_at>=?))
      ORDER BY COALESCE(s.finished_at,a.updated_at) DESC,a.id LIMIT 32`).all(policy.workspace,cutoff,cutoff,since);
    const rows=[...new Map([...ended,...going].map(row=>[row.id,row])).values()];
    const date=(ms:unknown)=>typeof ms==="number"&&ms>=0&&Number.isFinite(new Date(ms).getTime())?new Date(ms).toISOString():undefined;
    const recentAt=(at:string|undefined)=>!!at&&Date.parse(at)>=since&&Date.parse(at)<=now;
    for(const row of rows){
      const id=String(row.id),title=clipTask(String(row.title??"Task")),start=row.start_state as string|null;
      let run:TaskAdmission|null;
      try{run=this.admissions.peek(id);}catch{continue;} // malformed plan is not an authority or a live claim
      if(!run||!run.plan||run.workspace!==policy.workspace)continue;
      const owned=start==="running"&&this.active.has(id);
      const current=run.state==="admitted"&&run.policyRevision===policy.policyRevision&&!this.barred(run.plan);
      const born=typeof row.started_at==="string"?row.started_at:run.createdAt;
      const finished=typeof row.finished_at==="string"?row.finished_at:undefined;
      const links=this.db.sqlite.prepare("SELECT whole_id FROM record_links WHERE part_id=? ORDER BY created_at,whole_id").all(run.recordId);
      const linked=links.map(link=>projects.find(item=>item.id===link.whole_id)).find(Boolean),project=linked??projectOf(title,projects);
      const base={taskRunId:id,taskRecordId:run.recordId,agent:"Solum",task:title,startedAt:born,...(project&&{projectId:project.id,projectTitle:project.title,projectMatch:linked?"link" as const:"name" as const})};
      const summary=(status:LiveWork["status"],taskPhase:LiveWork["taskPhase"],at?:string):LiveWork=>({id:"task-"+id,kind:"task",...base,status,taskPhase,...(at&&{finishedAt:at})});
      if(!start){
        if(current)live.push(summary("waiting","awaiting_approval"));
        else if(run.state==="cancelled"&&recentAt(run.updatedAt))recent.push(summary("cancelled","cancelled",run.updatedAt));
        else if(run.state==="held"&&recentAt(run.updatedAt))recent.push(summary("held","held",run.updatedAt));
        // Stale policy has no safe payload preview. Keep a single held indication, not an approval-wait or a phantom running worker.
        else if(run.state==="admitted")live.push(summary("held","held"));
        continue;
      }
      if(this.answers.asking(id))live.push({...summary("running","sending"),id:"task-answer-"+id,model:run.plan.main.destination.model});
      const workers=this.dispatch.activity(id),planWorkers=new Map(run.plan.workers.map(worker=>[worker.id,worker]));
      let represented=0;
      for(const worker of workers){
        const planned=planWorkers.get(worker.workerId);if(!planned)continue;
        const interrupted=worker.reason==="interrupted"||!owned&&open(worker.state);
        const finishedAt=date(worker.finishedAt)??finished;
        const item=(status:LiveWork["status"],taskPhase:LiveWork["taskPhase"],at?:string):LiveWork=>({
          ...base,id:"task-worker-"+id+":"+worker.workerId,kind:"task_worker",workerId:worker.workerId,
          model:planned.destination.model,agent:planned.destination.model,
          task:clipTask(title+" · "+planned.role),startedAt:date(worker.sentAt)??born,status,taskPhase,
          ...(at&&{finishedAt:at}),
          ...{actuallyStarted:typeof worker.sentAt==="number"},
        });
        if(owned&&run.state==="admitted"&&worker.state==="sending"){live.push(item("running","sending"));represented++;continue;}
        if(owned&&run.state==="admitted"&&worker.state==="claimed"){live.push(item("waiting","reserved"));represented++;continue;}
        if(owned&&run.state==="admitted"&&worker.state==="queued"){
          const waits=this.dispatch.waitOf(id,worker.workerId);
          live.push({...item("waiting","queued"),...(waits&&{waits})});represented++;continue;}
        if(interrupted){if(recentAt(finishedAt))recent.push(item("interrupted","interrupted",finishedAt));}
        else if(worker.state==="succeeded"&&recentAt(finishedAt))recent.push(item("done","succeeded",finishedAt));
        else if(worker.state==="failed"&&recentAt(finishedAt))recent.push(item("failed","failed",finishedAt));
        else if(worker.state==="cancelled"&&recentAt(finishedAt))recent.push(item("cancelled","cancelled",finishedAt));
        else if(worker.state==="held"&&recentAt(finishedAt))recent.push(item("held","held",finishedAt));
      }
      if(owned&&!represented&&!workers.length)live.push(summary("waiting","queued"));
      else if(!owned&&!workers.length&&recentAt(finished)){const how=run.state==="cancelled"?"cancelled" as const:"interrupted" as const;recent.push(summary(how,how,finished));}
    }
    return {live,recent:recent.sort((a,b)=>(b.finishedAt??"").localeCompare(a.finishedAt??"")).slice(0,12)};
  }
  /** What has become of the Task of a record, for the project that it is part of. Read only, and nothing of its payloads or results. */
  stateOf(recordId:string):ProjectTaskRun|undefined {
    const policy=this.policy(),row=this.db.sqlite.prepare(`SELECT a.id,a.state,a.policy_revision,a.updated_at,s.state AS start_state,s.cut_off,s.started_at,s.finished_at,
      coalesce(json_array_length(a.plan,'$.workers'),(SELECT count(*) FROM task_dispatch_workers w WHERE w.run_id=a.id)) AS workers
      FROM task_admissions a LEFT JOIN task_api_starts s ON s.run_id=a.id WHERE a.record_id=? AND a.workspace_key=? AND (a.own_task=0 OR a.begun=1) ORDER BY a.rowid DESC`).get(recordId,policy.workspace);
    if(!row)return;
    const runId=String(row.id);
    const state:ProjectTaskRun["state"]=row.start_state!==null?this.stands(row):row.state==="cancelled"?"cancelled":
      row.state==="admitted"&&row.policy_revision===policy.policyRevision&&!policy.localOnly?"waiting":"held";
    return {runId,recordId,workers:Number(row.workers),state,at:String(row.finished_at??row.started_at??row.updated_at)};
  }
  cancel(runId:string) {
    this.requireOpen();
    // What is over already ended as it did.
    const seen=this.inspect(runId);
    if(seen.start==="finished"&&seen.answer?.state!=="due"&&seen.answer?.state!=="sending")return seen;
    this.answers.stop(runId);
    this.dispatch.cancel(runId);
    return this.inspect(runId);
  }
  async close() {
    this.closing=true;
    for(const runId of this.active.keys())this.dispatch.interrupt(runId);
    await Promise.allSettled(this.active.values());
    await this.answers.close();
  }
}
