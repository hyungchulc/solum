import {
  TaskAdmissions, TaskDispatch, installTaskLifecycleSchema, taskAdmissionProposal, taskModelAdapter, taskWorkerHere,taskWorkerProvider,taskWorkersFor,wasCutOff,workspaceKey,whyFull,
  assertNotIncognito, isSafeMode,
  type OneDb,type Destination,type TaskAdmission,type TaskPermission,type TaskPlan,type TaskPlannerScope,type CurrentPlannerScope,type TaskAnswerWhy,
  clipTask,projectOf,rulesForTask,mayWork,isPrivateTask,type LiveWork,type LiveProject,type OwnWork,type DispatchTimes,type SolumText,
} from "@solum/core";
import { HttpError,refuse } from "./refuse.js";
import { TaskAnswers,type TaskAnswerState } from "./taskAnswers.js";
import { plannedTask } from "./workerFit.js";

const MAX_CONCURRENT = 4;
// Tasks run beside each other, and their workers wait for a place in `TaskDispatch`. Only what came of the same record waits for its end:
// it would do the same work twice.
const SAME_RUNS="SELECT 1 FROM task_api_starts s JOIN task_admissions a ON a.id=s.run_id WHERE s.state='running' AND a.record_id=?";
const open=(state:string)=>state==="queued"||state==="claimed"||state==="sending";

const nameOf=({model,place}:Destination)=>"name" in place?place.name:model.replace(/^ollama\//,"");
/** `own`: for a task that the user had before. Only such a one can stay on this computer, with a model that runs here. */
const allowed = (plan:TaskPlan,own=false) => {
  if(own&&plan.localOnly){
    if(plan.answer||!plan.workers.flatMap(taskWorkersFor).every(taskWorkerHere))
      throw new HttpError(400,"This task worker route or input is not supported.");
    return;
  }
  for (const worker of plan.workers)
    if (taskWorkersFor(worker).some(to => !taskWorkerProvider(to) && !taskWorkerHere(to)) || worker.inputs.some(ref => ref.kind !== (own ? "record" : "direct_request")))
      throw new HttpError(400, "This task worker route or input is not supported.");
  if (plan.localOnly || plan.maxConcurrent > MAX_CONCURRENT)
    throw new HttpError(400, "Task capacity or local-only restriction is not supported.");
  // The last step goes to the model that the user talks to, which only has to be one exact model of a provider.
  if (plan.answer && plan.main.destination.place.at !== "provider") throw new HttpError(400, "This task worker route or input is not supported.");
};
export interface ProjectTaskRun {
  runId:string; recordId:string; workers:number;
  /** `interrupted` also stands for a run that nobody drives any more, so nothing is shown as running that is not. */
  state:"waiting"|"running"|"finished"|"interrupted"|"cancelled";
  at:string;
}

/** What the user has ordered, in the chat or from a task of theirs. An order is enough: its workers start with it. Only what a job has put
 * down waits for the user, and what could not start because nobody may work on it or has anything left. Nothing starts by itself later. */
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
      allowed:(run,to)=>run.workspace===workspaceKey(db)&&!isSafeMode(db.workspaceDir)&&(to.place.at==="here"||!this.localOnly())&&mayWork(rulesForTask(db,run.recordId),to)});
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
  /** "Keep Home chats on this computer" holds for its Tasks too. What is not readable there counts as on. */
  private localOnly():boolean {
    const local=this.db.sqlite.prepare("SELECT value FROM settings WHERE key='privacy.homeLocalOnly'").get()?.value;
    return local!==undefined&&local!=="false";
  }
  /** Safe mode stops everything. "Only on this computer" stops what leaves it. */
  private barred(plan:TaskPlan):boolean {return isSafeMode(this.db.workspaceDir)||this.localOnly()&&!plan.localOnly;}
  private readonly permitted:TaskPermission=({plan})=>!this.barred(plan);
  /** Puts it down and starts nothing: for a job of the user, which has nobody in front of it. */
  admit(raw:unknown) {
    this.requireOpen();
    // A durable Task and its receipt are writes by themselves: none is taken while Solum is incognito.
    assertNotIncognito(this.db);
    const proposal=taskAdmissionProposal(raw);
    allowed(proposal.plan);
    return this.admissions.admit(proposal);
  }
  /** The user has a task done that they had before. It gets what the record says at this moment. `free` is asked in the same transaction. */
  beginOwn(recordId:string,plan:TaskPlan,free:()=>void):TaskAdmission {
    this.requireOpen();
    allowed(plan,true);
    const [run,launch]=this.db.transaction(()=>{
      assertNotIncognito(this.db);
      this.requireFree(recordId);free();
      this.requireStart(recordId,plan);
      const run=this.admissions.admitOwn(recordId,plan);
      return [run,this.begin(run)] as const;
    });
    launch();
    return run;
  }
  /** Whether nothing of this task is at work. Called in the transaction of what comes next. */
  requireFree(recordId:string):void {
    const rows=this.db.sqlite.prepare(`SELECT a.own_task,a.state AS admission,s.state,s.answer_state
      FROM task_admissions a LEFT JOIN task_api_starts s ON s.run_id=a.id WHERE a.record_id=? AND a.workspace_key=?`).all(recordId,workspaceKey(this.db));
    if(rows.some(({state,answer_state})=>state==="running"||answer_state==="due"||answer_state==="sending"))throw refuse(409,"This task is being worked on already.");
    if(rows.some(({own_task,admission,state})=>own_task===0&&admission!=="cancelled"&&state===null))
      throw refuse(409,"The chat has a plan for this task that has not started. Start or cancel that one first.");
  }
  /** How a run that was started stands. What nobody drives any more is over, whatever its row says. */
  private stands({id,state,start_state,cut_off}:Record<string,unknown>):"running"|"finished"|"interrupted"|"cancelled" {
    return state==="cancelled"?"cancelled":start_state==="running"?this.active.has(String(id))?"running":"interrupted":wasCutOff({state:start_state,cut_off})?"interrupted":"finished";
  }
  /** What a chat does with this task, and the last run that the user has started from it. */
  ownWork(recordId:string):OwnWork {
    const rows=this.db.sqlite.prepare(`SELECT a.id,a.own_task,a.state,s.state AS start_state,s.cut_off,s.answer_state,s.started_at,
      (SELECT count(*) FROM task_dispatch_workers w WHERE w.run_id=a.id AND w.state='succeeded') AS done
      FROM task_admissions a LEFT JOIN task_api_starts s ON s.run_id=a.id WHERE a.record_id=? AND a.workspace_key=? ORDER BY a.rowid DESC`).all(recordId,workspaceKey(this.db));
    const chat=rows.find(row=>row.own_task===0),last=rows.find(row=>row.own_task===1&&row.start_state!==null);
    const pending=!!chat&&(chat.start_state===null?chat.state!=="cancelled":chat.start_state==="running"||chat.answer_state==="due"||chat.answer_state==="sending");
    const stands=last&&this.stands(last),state=stands==="finished"?Number(last!.done)>0?"done":"failed":stands;
    return {...(chat&&{chat:{runId:String(chat.id),pending}}),...(last&&state&&{run:{runId:String(last.id),state,startedAt:String(last.started_at)}})};
  }
  /** Whether one of these still waits for the user to start it. */
  waits(submissions:string):boolean {
    return !!this.db.sqlite.prepare(`SELECT 1 FROM task_admissions a JOIN records r ON r.id=a.record_id AND r.type='task' AND r.status NOT IN ('done','archived')
      WHERE substr(a.submission_id,1,?)=? AND a.state<>'cancelled' AND a.workspace_key=?
      AND NOT EXISTS (SELECT 1 FROM task_api_starts s WHERE s.run_id=a.id)`).get(submissions.length,submissions,workspaceKey(this.db));
  }
  /** The Task that a message of the user has ordered. `use` writes it into the chat in the same transaction and starts it there, after it
   * has linked the project. No program hears of it before all of that is stored. */
  commitPlanned<T>(raw:unknown,scope:TaskPlannerScope,current:CurrentPlannerScope,use:(run:TaskAdmission,start:()=>boolean)=>T,/** The only ones that may work on it, by its project. */programs?:readonly string[]):T {
    this.requireOpen();
    assertNotIncognito(this.db);
    const bound=structuredClone(scope),proposal=plannedTask(this.db,raw,bound,current,programs);
    allowed(proposal.plan);
    let launch:(()=>void)|undefined;
    const result=this.admissions.admitAnd(proposal,()=>bound.workspace===workspaceKey(this.db)&&current(bound),(run,created)=>use(run,()=>{
      if(!created||this.stopped(run.recordId,proposal.plan))return false;
      launch=this.begin(run);
      return true;
    }));
    launch?.();
    return result;
  }
  /** What stands in the way of a start now, in words for the user. It is asked again in the transaction that starts. */
  private stopped(recordId:string,plan:TaskPlan,workers=plan.workers):SolumText|undefined {
    if(isSafeMode(this.db.workspaceDir))return {key:"Solum is in safe mode, so no task starts."};
    if(this.barred(plan))return {key:"Home chats stay on this computer, so this task cannot go out. You can change that in Privacy & Security."};
    if(this.db.sqlite.prepare(SAME_RUNS).get(recordId))return {key:"This task is being worked on already."};
    const rules=rulesForTask(this.db,recordId),parts=workers.map(worker=>taskWorkersFor(worker).filter(to=>mayWork(rules,to)));
    const names=new Set(workers.filter((_,i)=>!parts[i]!.length).flatMap(taskWorkersFor).map(nameOf));
    if(names.size)return {key:"A project of this task does not let {names} work on it. Change what the project may use, or ask for the task again.",params:{names:[...names].join(", ")}};
    for(const all of parts){
      const reasons=all.map(({model,place})=>whyFull(this.db,model,place.at==="here"));
      if(reasons.every(Boolean))return {key:"{name}: {reason}",params:{name:nameOf(all[0]!),reason:reasons[0]!}};
    }
  }
  inspect(runId:string) {
    const run=this.admissions.read(runId);
    if(!run||run.workspace!==workspaceKey(this.db)) throw new HttpError(404,"Task not found.");
    const row=this.db.sqlite.prepare("SELECT state,cut_off,started_at,answer_state,answer_why FROM task_api_starts WHERE run_id=?").get(runId),stands=row&&this.stands({id:runId,state:run.state,start_state:row.state,cut_off:row.cut_off});
    const snapshot=this.dispatch.snapshot(runId),start=!row?"not_started" as const:row.state==="running"&&this.active.has(runId)?"running" as const:"finished" as const;
    // Nothing of a run that is over can still be at work, whoever left it like that.
    const dispatch=start==="finished"?{workers:snapshot.workers.map(worker=>open(worker.state)?{...worker,state:"held" as const,reason:"interrupted",leaseUntil:undefined}:worker),waiting:[]}:snapshot;
    const startBlocker=start==="not_started"&&run.plan&&run.state!=="cancelled"?this.stopped(run.recordId,run.plan):undefined;
    const workerSummary={planned:run.plan?.workers.length??dispatch.workers.length,notStarted:Math.max(0,(run.plan?.workers.length??0)-dispatch.workers.length),
      queued:0,claimed:0,sending:0,succeeded:0,failed:0,held:0,cancelled:0};
    for(const worker of dispatch.workers)workerSummary[worker.state]++;
    const apart=row?.answer_state==="plain"&&workerSummary.planned>1&&row.answer_why!==null;
    const again=start==="finished"&&!!run.plan&&run.state!=="cancelled"&&(workerSummary.succeeded<workerSummary.planned||apart)&&row?.answer_state!=="due"&&row?.answer_state!=="sending";
    const answer=this.answerView(runId);
    const {projects,programs}=rulesForTask(this.db,run.recordId),limits={privateMode:isPrivateTask(this.db,run),projects,...(programs&&{programs})};
    return {run,dispatch,start,...(start==="running"&&{startedAt:String(row!.started_at)}),...(stands==="interrupted"&&{interrupted:true as const}),...(again&&{again:true as const}),limits,...(answer&&{answer}),workerSummary,...(startBlocker&&{startBlocker})};
  }
  /** What became of the last step, which puts the results together. A Task that no chat began has nobody to tell. */
  private answerView(runId:string) {
    const row=this.db.sqlite.prepare("SELECT answer_state,answer_why FROM task_api_starts WHERE run_id=?").get(runId);
    if(typeof row?.answer_state!=="string")return;
    return {state:row.answer_state as TaskAnswerState,...(typeof row.answer_why==="string"&&{why:row.answer_why as TaskAnswerWhy})};
  }
  /** One that a job has put down, or that could not start when it was ordered. */
  start(runId:string) {
    this.requireOpen();
    const {run,start}=this.inspect(runId),{plan}=run;
    if(!plan||start!=="not_started"||run.state==="cancelled")throw refuse(409,"This task cannot start any more.");
    allowed(plan,run.ownTask);
    this.db.transaction(()=>{
      assertNotIncognito(this.db);
      this.requireStart(run.recordId,plan);
      return this.begin(run);
    })();
    return this.inspect(runId);
  }
  /** In the transaction that starts it. What it returns sets the workers going, once that is stored. */
  private begin({id,conversationId}:TaskAdmission):()=>void {
    this.db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'running',0,?)").run(id,workspaceKey(this.db),new Date().toISOString());
    this.admissions.begin(id);
    if(conversationId)this.answers.expect(id);
    return ()=>this.drive(id);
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
      this.admissions.again(runId);
      this.dispatch.again(runId);
      this.db.sqlite.prepare("UPDATE task_api_starts SET state='running',started_at=?,finished_at=NULL,cut_off=0,again=again+1 WHERE run_id=?").run(new Date().toISOString(),runId);
    });
    if(!left.length){this.answers.tell(runId);return this.inspect(runId);}
    this.drive(runId);
    return this.inspect(runId);
  }
  /** Nobody waits for it: how it ends is in its receipt. */
  private drive(runId:string):void {
    const work=(async()=>{
      try{await this.dispatch.drive(runId,this.permitted,this.adapter(this.db,runId));}
      catch(error){console.error(`A Task: ${(error as Error).message}`);}
      this.finish(runId);
    })().catch(error=>{console.error(`A Task: ${(error as Error).message}`);}).finally(()=>{this.active.delete(runId);this.answers.tell(runId);});
    this.active.set(runId,work);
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
    const live:LiveWork[]=[],recent:LiveWork[]=[],workspace=workspaceKey(this.db),since=now-10*60_000,cutoff=new Date(since).toISOString();
    const select=`SELECT a.id,r.title,r.id AS record_id,s.state AS start_state,s.started_at,s.finished_at
      FROM task_admissions a JOIN records r ON r.id=a.record_id AND r.type='task'
      JOIN task_api_starts s ON s.run_id=a.id
      WHERE a.workspace_key=? AND a.plan IS NOT NULL`;
    const going=this.db.sqlite.prepare(select+` AND s.state='running' ORDER BY s.started_at DESC,a.id LIMIT 128`).all(workspace);
    const ended=this.db.sqlite.prepare(select+` AND (a.updated_at>=? OR s.finished_at>=? OR EXISTS(SELECT 1 FROM task_dispatch_workers w WHERE w.run_id=a.id AND w.finished_at>=?))
      ORDER BY COALESCE(s.finished_at,a.updated_at) DESC,a.id LIMIT 32`).all(workspace,cutoff,cutoff,since);
    const rows=[...new Map([...ended,...going].map(row=>[row.id,row])).values()];
    const date=(ms:unknown)=>typeof ms==="number"&&ms>=0&&Number.isFinite(new Date(ms).getTime())?new Date(ms).toISOString():undefined;
    const recentAt=(at:string|undefined)=>!!at&&Date.parse(at)>=since&&Date.parse(at)<=now;
    for(const row of rows){
      const id=String(row.id),title=clipTask(String(row.title??"Task"));
      let run:TaskAdmission|null;
      try{run=this.admissions.peek(id);}catch{continue;} // malformed plan is not an authority or a live claim
      if(!run||!run.plan||run.workspace!==workspace)continue;
      const owned=row.start_state==="running"&&this.active.has(id);
      const born=typeof row.started_at==="string"?row.started_at:run.createdAt;
      const finished=typeof row.finished_at==="string"?row.finished_at:undefined;
      const links=this.db.sqlite.prepare("SELECT whole_id FROM record_links WHERE part_id=? ORDER BY created_at,whole_id").all(run.recordId);
      const linked=links.map(link=>projects.find(item=>item.id===link.whole_id)).find(Boolean),project=linked??projectOf(title,projects);
      const base={taskRunId:id,taskRecordId:run.recordId,agent:"Solum",task:title,startedAt:born,...(project&&{projectId:project.id,projectTitle:project.title,projectMatch:linked?"link" as const:"name" as const})};
      const summary=(status:LiveWork["status"],taskPhase:LiveWork["taskPhase"],at?:string):LiveWork=>({id:"task-"+id,kind:"task",...base,status,taskPhase,...(at&&{finishedAt:at})});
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
    const row=this.db.sqlite.prepare(`SELECT a.id,a.state,a.updated_at,s.state AS start_state,s.cut_off,s.started_at,s.finished_at,
      coalesce(json_array_length(a.plan,'$.workers'),(SELECT count(*) FROM task_dispatch_workers w WHERE w.run_id=a.id)) AS workers
      FROM task_admissions a LEFT JOIN task_api_starts s ON s.run_id=a.id WHERE a.record_id=? AND a.workspace_key=? AND (a.own_task=0 OR a.begun=1) ORDER BY a.rowid DESC`).get(recordId,workspaceKey(this.db));
    if(!row)return;
    const runId=String(row.id),state:ProjectTaskRun["state"]=row.start_state!==null?this.stands(row):row.state==="cancelled"?"cancelled":"waiting";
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
