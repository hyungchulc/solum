import { createHash } from "node:crypto";
import {
  TaskAdmissions, TaskDispatch, taskAdmissionProposal, taskModelAdapter, taskModelPayload, workspaceKey,
  budgetStatus, getSettings, isSafeMode, taskPlannerProposal,
  type OneDb, type TaskAdmissionAuthority, type TaskPlan, type TaskRecipientGrant, type TaskPayloadIdentity,
  type TaskModelApproval, type TaskPlannerScope, type CurrentPlannerScope,
} from "@solum/core";
import { HttpError } from "./refuse.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const SCHEMA = `
CREATE TABLE IF NOT EXISTS task_api_starts (
  run_id TEXT PRIMARY KEY, workspace TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('running','finished','uncertain')),
  reserved_cost INTEGER NOT NULL, started_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_api_tokens (
  run_id TEXT NOT NULL, model TEXT NOT NULL, reserved_tokens INTEGER NOT NULL, PRIMARY KEY(run_id,model)
);
CREATE TABLE IF NOT EXISTS task_api_policy (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL);
INSERT OR IGNORE INTO task_api_policy VALUES(1,0);
`;
const SETTINGS = "(key LIKE 'models.%' OR key LIKE 'privacy.%' OR key LIKE 'usage.%')";
const MAX_CONCURRENT = 4;
const MAX_PROVIDER_WORKERS = 2;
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
const allowed = (plan:TaskPlan) => {
  // Only the reviewed existing provider-default Claude/Codex worker adapter. No fallback, local/unknown
  // route, implicit source or unsupported grant is silently substituted. Main is reserved, not invoked.
  const counts = new Map<string,number>();
  for (const worker of plan.workers) {
    const {destination} = worker;
    if (worker.fallback.length || destination.place.at !== "provider" ||
        !((destination.model === "claude" && destination.place.name === "Claude") ||
          (destination.model === "codex" && destination.place.name === "Codex")) ||
        worker.inputs.some(ref => ref.kind !== "direct_request") || !worker.budget.maxCostMicros || !worker.budget.maxTokens)
      throw new HttpError(400, "This task worker route, input or budget is not supported.");
    counts.set(destination.model, (counts.get(destination.model) ?? 0) + 1);
  }
  if (plan.localOnly || plan.maxConcurrent > MAX_CONCURRENT || [...counts.values()].some(n=>n>MAX_PROVIDER_WORKERS))
    throw new HttpError(400, "Task capacity or local-only restriction is not supported.");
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

/** Managed, direct desktop requests only. An admitted plan is inert. The separately confirmed exact worker payload
 * digest set can start it once, with no fallback, resume, background scan or automatic execution. */
export class TaskLifecycle {
  private readonly admissions:TaskAdmissions;
  private readonly dispatch:TaskDispatch;
  private active = new Map<string,Promise<unknown>>();
  private closing = false;
  constructor(private readonly db:OneDb, private readonly adapter = taskModelAdapter) {
    this.admissions = new TaskAdmissions(db);
    this.dispatch = new TaskDispatch(db);
    db.sqlite.exec(SCHEMA);
    for(const action of ["INSERT","UPDATE","DELETE"]) {
      const condition=action==="INSERT"?SETTINGS.replaceAll("key","NEW.key"):action==="DELETE"?SETTINGS.replaceAll("key","OLD.key"):
        "OLD.value<>NEW.value AND "+SETTINGS.replaceAll("key","NEW.key");
      db.sqlite.exec(`CREATE TRIGGER IF NOT EXISTS task_api_policy_${action.toLowerCase()} AFTER ${action} ON settings WHEN ${condition}
        BEGIN UPDATE task_api_policy SET revision=revision+1 WHERE singleton=1; END;`);
    }
  }
  private requireOpen() {
    if(this.closing) throw new HttpError(409,"Task execution is closing.");
  }
  private authority(plan:TaskPlan):TaskAdmissionAuthority {
    // Respect the Home local-only setting even before #351 is integrated. Missing means current default false;
    // a malformed restriction fails closed. Monotonic triggers invalidate even off/on/off within one clock tick.
    const local=this.db.sqlite.prepare("SELECT value FROM settings WHERE key='privacy.homeLocalOnly'").get()?.value;
    const safe=isSafeMode(this.db.workspaceDir);
    const revision=this.db.sqlite.prepare("SELECT revision FROM task_api_policy WHERE singleton=1").get()!.revision;
    return { provenance:"user_direct",workspace:workspaceKey(this.db),
      policyRevision:hash([revision,safe]),localOnly:safe||(local!==undefined&&local!=="false"),
      recipients:grants(plan),maxWorkers:4,maxConcurrent:MAX_CONCURRENT,budget:plan.budget };
  }
  admit(raw:unknown) {
    this.requireOpen();
    const proposal=taskAdmissionProposal(raw);
    allowed(proposal.plan);
    return this.admissions.admit(proposal,this.authority(proposal.plan));
  }
  /** Trusted selected-LLM tool handler; not a REST or MCP endpoint. Only opt-in current direct turns can create
   * this inert Task. The scope and current-turn check are host-owned, never copied from tool output. */
  admitPlanned(raw:unknown,scope:TaskPlannerScope,current:CurrentPlannerScope) {
    this.requireOpen();
    const bound=structuredClone(scope);
    if(bound.workspace!==workspaceKey(this.db))throw new HttpError(409,"Task planner workspace changed.");
    const proposal=taskPlannerProposal(raw,bound,current);
    if(!current(bound))throw new HttpError(409,"Task planner turn changed.");
    return this.admit(proposal);
  }
  /** A trusted chat boundary may start an admitted plan only when current user approval covers every exact
   * payload and accepts soft limits. No model-provided grant, digest or boolean is accepted here.
   * The same current approval is checked again at each actual pre-send callback. */
  async startPlanned(runId:string,scope:TaskPlannerScope,current:CurrentPlannerScope,grant:TaskModelApproval,signal:AbortSignal) {
    this.requireOpen();
    const bound=structuredClone(scope),run=this.inspect(runId);
    const submission="planner:"+createHash("sha256").update(JSON.stringify([bound.workspace,bound.conversationId,bound.turnId])).digest("hex");
    if(bound.source!=="direct_user_turn"||bound.allowCreate!==true||bound.localOnly!==false||bound.workspace!==workspaceKey(this.db)||!current(bound)||
      run.run.submissionId!==submission||run.run.conversationId!==bound.conversationId||this.db.getRecord(run.run.recordId)?.body!==bound.directMessage||
      JSON.stringify(run.run.plan?.main.destination)!==JSON.stringify(bound.main.destination)||!run.payloads.length||
      grant.acceptsSoftBudget!==true||run.payloads.some(({runId,workerId,destination,digest})=>grant.permits({runId,workerId,destination,digest})!==true))
      throw new HttpError(409,"Current direct-turn exact Task approval is required.");
    return this.start(runId,{payloadDigests:run.payloads.map(({digest})=>digest),acceptsSoftBudget:true},signal,
      payload=>bound.allowCreate===true&&bound.localOnly===false&&current(bound)&&grant.acceptsSoftBudget===true&&grant.permits(payload)===true);
  }
  inspect(runId:string) {
    const run=this.admissions.read(runId);
    if(!run||run.workspace!==workspaceKey(this.db)) throw new HttpError(404,"Task not found.");
    const state=this.db.sqlite.prepare("SELECT state FROM task_api_starts WHERE run_id=?").get(runId)?.state;
    const current=run.plan&&run.state==="admitted"&&run.policyRevision===this.authority(run.plan).policyRevision&&!this.authority(run.plan).localOnly;
    const payloads=current&&!state?run.plan!.workers.map(worker=>taskModelPayload(this.db,runId,worker.id)):[];
    return {run,dispatch:this.dispatch.snapshot(runId),start:state??"not_started",payloads};
  }
  async start(runId:string,raw:unknown,signal:AbortSignal,currentGrant?:(payload:TaskPayloadIdentity)=>boolean) {
    this.requireOpen();
    const body=object(raw,["payloadDigests","acceptsSoftBudget"]);
    if(body.acceptsSoftBudget!==true) throw new HttpError(400,"Explicit soft budget acceptance is required.");
    const digests=strings(body.payloadDigests);
    const inspected=this.inspect(runId), plan=inspected.run.plan;
    if(!plan||inspected.start!=="not_started"||!inspected.payloads.length||
      digests.length!==inspected.payloads.length||inspected.payloads.some(payload=>!digests.includes(payload.digest))||signal.aborted)
      throw new HttpError(409,"Task or exact payload approval changed. Nothing started.");
    allowed(plan);
    const authority=()=>this.authority(plan);
    const before=authority(), reserved=plan.budget.maxCostMicros;
    // Serialize Task runs across processes. A crash/unknown outcome blocks further starts, never retries.
    // Count every Task reservation in the monthly period plus recorded usage (deliberately conservative double count).
    // Independently dispatched Home/other work and provider fees cannot be made hard limits by CLI contracts.
    this.db.transaction(()=>{
      const current=authority(), now=new Date(), budget=budgetStatus(this.db,now);
      if(current.localOnly||current.workspace!==inspected.run.workspace||current.policyRevision!==inspected.run.policyRevision||
        current.policyRevision!==before.policyRevision||this.db.sqlite.prepare("SELECT 1 FROM task_api_starts WHERE state IN ('running','uncertain')").get())
        throw new HttpError(409,"A Task is running, uncertain, or the policy changed.");
      const previous=Number(this.db.sqlite.prepare("SELECT COALESCE(SUM(reserved_cost),0) AS total FROM task_api_starts WHERE started_at>=?").get(budget.since)!.total);
      const max=Math.floor(getSettings(this.db).models.monthlyBudgetUsd*1_000_000), measured=Math.ceil(budget.spentUsd*1_000_000);
      if(!Number.isSafeInteger(max)||max<=0||!Number.isSafeInteger(previous)||!Number.isSafeInteger(measured)||previous+measured+reserved>max)
        throw new HttpError(409,"Task requires sufficient configured monthly budget.");
      const row=this.db.sqlite.prepare("SELECT state,request_digest FROM task_admissions WHERE id=?").get(runId);
      if(row?.state!=="admitted"||row.request_digest!==inspected.run.requestDigest) throw new HttpError(409,"Task changed.");
      const tokens=new Map<string,number>();
      for(const worker of plan.workers)tokens.set(worker.destination.model,(tokens.get(worker.destination.model)??0)+worker.budget.maxTokens);
      for(const [model,amount] of tokens){
        const limit=budget.models.find(item=>item.model===model);
        const old=Number(this.db.sqlite.prepare("SELECT COALESCE(SUM(t.reserved_tokens),0) AS total FROM task_api_tokens t JOIN task_api_starts s ON s.run_id=t.run_id WHERE t.model=? AND s.started_at>=?").get(model,budget.since)!.total);
        if(limit&&(!Number.isSafeInteger(old)||old+limit.usedTokens+amount>limit.limitTokens))
          throw new HttpError(409,"Task requires sufficient configured provider token budget.");
      }
      // #303 also adds daily per-provider and aggregate day/month limits. All Task workers use subscription CLIs.
      for(const cap of budget.caps??[]){
        const since=cap.period==="day"?new Date(now.getFullYear(),now.getMonth(),now.getDate()).toISOString():budget.since;
        const old=Number(this.db.sqlite.prepare("SELECT COALESCE(SUM(t.reserved_tokens),0) AS total FROM task_api_tokens t JOIN task_api_starts s ON s.run_id=t.run_id WHERE (? IS NULL OR t.model=?) AND s.started_at>=?").get(cap.model??null,cap.model??null,since)!.total);
        const amount=cap.model?tokens.get(cap.model)??0:[...tokens.values()].reduce((sum,n)=>sum+n,0);
        if(amount&&(!Number.isSafeInteger(old)||old+cap.usedTokens+amount>cap.limitTokens))throw new HttpError(409,"Task requires sufficient configured daily or aggregate token budget.");
      }
      this.db.sqlite.prepare("INSERT INTO task_api_starts VALUES(?,?,'running',?,?)").run(runId,current.workspace,reserved,now.toISOString());
      for(const [model,amount] of tokens)this.db.sqlite.prepare("INSERT INTO task_api_tokens VALUES(?,?,?)").run(runId,model,amount);
    });
    const exact=new Map(inspected.payloads.map(({runId,workerId,destination,digest})=>[workerId,hash({runId,workerId,destination,digest})]));
    const approval:TaskModelApproval={acceptsSoftBudget:true,permits:(payload:TaskPayloadIdentity)=>
      !this.closing&&!signal.aborted&&exact.get(payload.workerId)===hash(payload)&&(!currentGrant||currentGrant(payload)===true)&&authority().policyRevision===before.policyRevision&&
      !authority().localOnly&&authority().workspace===before.workspace};
    const cancel=()=>this.dispatch.cancel(runId);
    // An abort event cannot throw into Node's event loop; final permission already rejects an aborted signal.
    const onAbort=()=>{try{cancel();}catch{/* keep the durable start unresolved; it cannot be replayed */}};
    signal.addEventListener("abort",onAbort,{once:true});
    const work=(async()=>{
      try{
        if(signal.aborted||this.closing)cancel();
        const snapshot=await this.dispatch.drive(runId,authority,this.adapter(this.db,runId,approval));
        const uncertain=snapshot.workers.some(row=>row.uncertain||row.state==="claimed"||row.state==="sending");
        this.db.sqlite.prepare("UPDATE task_api_starts SET state=? WHERE run_id=? AND state='running'").run(uncertain?"uncertain":"finished",runId);
        return this.inspect(runId);
      }catch{
        this.db.sqlite.prepare("UPDATE task_api_starts SET state='uncertain' WHERE run_id=?").run(runId);
        throw new HttpError(409,"Task execution outcome is uncertain. It will not retry.");
      }finally{signal.removeEventListener("abort",onAbort);}
    })();
    this.active.set(runId,work);
    try{return await work;}finally{this.active.delete(runId);}
  }
  cancel(runId:string) {
    this.requireOpen();
    this.inspect(runId);
    this.dispatch.cancel(runId);
    return this.inspect(runId);
  }
  async close() {
    this.closing=true;
    for(const runId of this.active.keys())this.dispatch.cancel(runId);
    await Promise.allSettled(this.active.values());
  }
}
