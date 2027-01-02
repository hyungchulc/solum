import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { workspaceKey, GENERATION_KEY } from "../db/workspaceKey.js";
import { TaskAdmissions, type TaskAdmissionAuthority, type TaskAdmissionRequest, type TaskWorkerPlan } from "./taskAdmission.js";
import { TaskDispatch, TaskWorkerNotSent, type WorkerAdapter, type WorkerResult } from "./taskDispatch.js";
import { taskOutcome } from "./taskResults.js";
import type { Destination } from "../models/providers.js";

const text="Synthetic direct task", digest=createHash("sha256").update(text).digest("hex"), ref={kind:"direct_request" as const,id:"fixture-submission",digest};
const a:Destination={model:"fake/a",place:{at:"provider",name:"Fixture A"}},b:Destination={model:"fake/b",place:{at:"provider",name:"Fixture B"}},c:Destination={model:"fake/c",place:{at:"here"}};
const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref]});
const child=(id:string,destination:Destination,dependsOn:string[]=[]):TaskWorkerPlan=>({id,role:"fixture",instruction:`Synthetic ${id}`,dependsOn,deadlineMs:5000,...route(destination)});
let root:string,db:OneDb,admissions:TaskAdmissions,dispatch:TaskDispatch;
beforeEach(()=>{root=mkdtempSync(join(tmpdir(),"solum-dispatch-"));db=new OneDb({workspaceDir:root});admissions=new TaskAdmissions(db);dispatch=new TaskDispatch(db);});
afterEach(()=>{db.close();rmSync(root,{recursive:true,force:true});});
const approval=():TaskAdmissionAuthority=>({provenance:"user_direct",workspace:workspaceKey(db),policyRevision:"v1",localOnly:false,recipients:[a,b,c].map(destination=>({destination,inputs:[ref]})),maxWorkers:3,maxConcurrent:2});
const request=(workers=[child("a",a),child("b",b),child("c",c,["b"])]):TaskAdmissionRequest=>({submissionId:ref.id,title:"Synthetic Task",request:text,plan:{main:route(a),workers,maxConcurrent:2,localOnly:false}});
const result=(text:string,tokens=10):WorkerResult=>({text,status:"succeeded",usage:{tokens,costMicros:20}});
const deferred=<T>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes});return{promise,resolve};};
const states=(id:string)=>dispatch.snapshot(id).workers.map(worker=>[worker.workerId,worker.state]);

describe("bounded heterogeneous dispatch with fake workers",()=>{
 it("runs distinct allowed recipients in parallel and refills a freed slot while a slow independent worker stays active",async()=>{
  const approved=approval(),run=admissions.admit(request(),approved),slow=deferred<WorkerResult>(),fast=deferred<WorkerResult>();
  const launched:string[]=[],active=new Set<string>();let max=0;
  const adapter:WorkerAdapter={run:async(worker,{check})=>{check(worker.destination);launched.push(worker.id);active.add(worker.id);max=Math.max(max,active.size);
    try{return worker.id==="a"?await slow.promise:worker.id==="b"?await fast.promise:result("C");}finally{active.delete(worker.id);}}};
  const driving=dispatch.drive(run.id,()=>approved,adapter);
  await vi.waitFor(()=>expect(launched).toEqual(["a","b"]));expect(states(run.id)).toEqual([["a","sending"],["b","sending"],["c","queued"]]);
  fast.resolve(result("B"));await vi.waitFor(()=>expect(launched).toEqual(["a","b","c"]));expect(active.has("a")).toBe(true);
  await vi.waitFor(()=>expect(states(run.id)).toEqual([["a","sending"],["b","succeeded"],["c","succeeded"]]));slow.resolve(result("A"));
  const final=await driving;expect(max).toBe(2);expect(final.workers.map(({state,result,usage})=>({state,result,usage}))).toEqual(["A","B","C"].map(result=>({state:"succeeded",result,usage:{tokens:10,costMicros:20}})));
  expect((await dispatch.drive(run.id,()=>approved,adapter)).workers).toEqual(final.workers);expect(launched).toHaveLength(3);
 });
 it("holds what waits for a worker that did not succeed, however long the chain, once the rest is done",async()=>{
  const approved={...approval(),maxWorkers:4},asked=request([child("d",a,["c"]),child("c",a,["a"]),child("a",a),child("b",b)]);
  const run=admissions.admit(asked,approved),launched:string[]=[];
  await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{launched.push(worker.id);if(worker.id==="a")throw new TaskWorkerNotSent();check(worker.destination);return result("B");}});
  expect(launched.sort()).toEqual(["a","b"]);
  expect(dispatch.snapshot(run.id).workers.map(({workerId,state,reason})=>[workerId,state,reason])).toEqual([["d","held","dependency_failed"],["c","held","dependency_failed"],["a","held","unsent"],["b","succeeded",undefined]]);
 });
 it("claims at most capacity across SQLite connections; expired attempts are held, never replayed, while independent work progresses",()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a),child("b",b),child("c",c)]),approved);let now=1000;
  dispatch=new TaskDispatch(db,()=>now);const another=new OneDb({workspaceDir:root});
  try{const otherDispatch=new TaskDispatch(another,()=>now),first=dispatch.claim(run.id,()=>approved);expect(first.map(claim=>claim.worker.id)).toEqual(["a","b"]);
    expect(otherDispatch.claim(run.id,()=>approved)).toEqual([]);expect(states(run.id)).toEqual([["a","claimed"],["b","claimed"],["c","queued"]]);
    now+=5001;expect(otherDispatch.claim(run.id,()=>approved).map(claim=>claim.worker.id)).toEqual(["c"]);
    expect(states(run.id)).toEqual([["a","held"],["b","held"],["c","claimed"]]);expect(dispatch.snapshot(run.id).workers.slice(0,2).every(worker=>worker.reason==="interrupted")).toBe(true);
  }finally{another.close();}
 });
 it("holds changed actual destination before sending, without blocking unrelated allowed workers",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a),child("b",b),child("c",c)]),approved),sent:string[]=[];
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.id==="b"?a:worker.destination);sent.push(worker.id);return result(worker.id);}});
  expect(sent).toEqual(["a","c"]);expect(final.workers.map(x=>[x.workerId,x.state])).toEqual([["a","succeeded"],["b","held"],["c","succeeded"]]);
 });
 it("rechecks fresh policy and exact workspace before an adapter may send",async()=>{
  let approved=approval();const run=admissions.admit(request([child("a",a)]),approved),entered=deferred<void>(),proceed=deferred<void>();let sent=0;
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{entered.resolve();await proceed.promise;check(worker.destination);sent++;return result("never");}});
  await entered.promise;approved={...approved,policyRevision:"v2",recipients:approved.recipients.filter(grant=>grant.destination.model!==a.model)};proceed.resolve();
  expect((await driving).workers[0]).toMatchObject({state:"held",reason:"policy_changed"});expect(sent).toBe(0);
  expect(admissions.read(run.id)).toMatchObject({state:"held",reason:"policy_changed"});
 });
 it("cancels owned in-flight attempts promptly, won't launch queued workers, and takes nothing more from them",async()=>{
  const approved=approval(),run=admissions.admit(request(),approved),late=deferred<WorkerResult>();const started:string[]=[];let aborted=0;
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check,signal})=>{check(worker.destination);started.push(worker.id);signal.addEventListener("abort",()=>aborted++);return late.promise;}});
  await vi.waitFor(()=>expect(started).toEqual(["a","b"]));dispatch.cancel(run.id);
  expect((await driving).workers.map(x=>x.state)).toEqual(["cancelled","cancelled","cancelled"]);expect(aborted).toBe(2);
  late.resolve(result("late fixture"));await new Promise(resolve=>setTimeout(resolve,20));
  expect(dispatch.snapshot(run.id).workers.map(({state,reason,late,result})=>({state,reason,late,result}))).toEqual(Array(3).fill({state:"cancelled",reason:"user",late:false,result:undefined}));
  expect(started).toHaveLength(2);expect((await dispatch.drive(run.id,()=>approved,{run:async()=>{throw Error("must not run");}})).workers.every(x=>x.state==="cancelled")).toBe(true);
 });
 it("stops a worker at its deadline and does not wait long for a hung one; a valid answer after that counts, because nobody else has the work",async()=>{
  dispatch=new TaskDispatch(db,Date.now,{graceMs:200});
  const approved=approval(),spec=request([child("a",a)]);spec.plan.workers[0]!.deadlineMs=300;const run=admissions.admit(spec,approved),late=deferred<WorkerResult>();let sent=0,aborted=false;
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check,signal})=>{check(worker.destination);sent++;signal.addEventListener("abort",()=>{aborted=true});return late.promise;}});
  expect(sent).toBe(1);expect(aborted).toBe(true);expect(final.workers[0]).toMatchObject({state:"held",reason:"lease_expired",late:false,destination:a,sentAt:expect.any(Number),finishedAt:expect.any(Number)});
  expect(dispatch.claim(run.id,()=>approved)).toEqual([]);
  late.resolve(result("late deadline"));await vi.waitFor(()=>expect(dispatch.snapshot(run.id).workers[0]).toMatchObject({state:"succeeded",late:true,receiptAt:expect.any(Number),result:"late deadline"}));
  expect(dispatch.snapshot(run.id).workers[0]!.reason).toBeUndefined();expect(dispatch.claim(run.id,()=>approved)).toEqual([]);expect(sent).toBe(1);
 });
 it("goes on with the worker that waits when the one before it answers right after its deadline",async()=>{
  const approved=approval(),spec=request([child("a",a),child("b",b,["a"])]);spec.plan.workers[0]!.deadlineMs=200;const run=admissions.admit(spec,approved);const order:string[]=[];
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check,signal})=>{check(worker.destination);order.push(worker.id);
    if(worker.id==="a")await new Promise<void>(resolve=>signal.addEventListener("abort",()=>setTimeout(resolve,300)));
    return result(worker.id.toUpperCase());}});
  expect(order).toEqual(["a","b"]);expect(final.workers).toMatchObject([{state:"succeeded",late:true,result:"A"},{state:"succeeded",late:false,result:"B"}]);
 });
 it("keeps the state of a Task that was cancelled during that wait",async()=>{
  const approved=approval(),spec=request([child("a",a)]);spec.plan.workers[0]!.deadlineMs=100;const run=admissions.admit(spec,approved),late=deferred<WorkerResult>();
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);return late.promise;}});
  await vi.waitFor(()=>expect(dispatch.snapshot(run.id).workers[0]!.state).toBe("held"));const began=Date.now();dispatch.cancel(run.id);
  expect((await driving).workers[0]).toMatchObject({state:"cancelled"});expect(Date.now()-began).toBeLessThan(2_000);
  late.resolve(result("late"));await new Promise(resolve=>setTimeout(resolve,20));const [worker]=dispatch.snapshot(run.id).workers;
  expect(worker).toMatchObject({state:"cancelled",late:false});expect(worker!.result).toBeUndefined();
 });
 it("fails a worker whose call breaks off or whose adapter bypasses the check, and never asks again by itself",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a),child("b",b),child("c",c)]),approved);let calls=0;
  const adapter:WorkerAdapter={run:async(worker,{check})=>{calls++;if(worker.id==="a"){check(worker.destination);throw new Error("lost receipt");}if(worker.id==="b")return result("no check");check(worker.destination);return result("C");}};
  const final=await dispatch.drive(run.id,()=>approved,adapter);expect(final.workers.map(x=>[x.state,x.reason])).toEqual([["failed","no_answer"],["failed","no_answer"],["succeeded",undefined]]);
  await dispatch.drive(run.id,()=>approved,adapter);expect(calls).toBe(3);
  expect(dispatch.cancel(run.id).workers.map(x=>x.state)).toEqual(["failed","failed","succeeded"]);
 });
 it("ends what is under way as interrupted when Solum stops, and begins only that anew when the user wants it again",async()=>{
  const approved=approval(),run=admissions.admit(request(),approved),late=deferred<WorkerResult>(),started:string[]=[];
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);started.push(worker.id);return worker.id==="b"?result("B"):late.promise;}});
  await vi.waitFor(()=>expect(states(run.id)).toEqual([["a","sending"],["b","succeeded"],["c","sending"]]));dispatch.interrupt(run.id);
  expect((await driving).workers.map(({state,reason})=>[state,reason])).toEqual([["held","interrupted"],["succeeded",undefined],["held","interrupted"]]);
  late.resolve(result("late"));expect(admissions.read(run.id)?.state).toBe("admitted");
  started.length=0;dispatch.again(run.id);expect(states(run.id)).toEqual([["a","queued"],["b","succeeded"],["c","queued"]]);
  const again=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);started.push(worker.id);return result(worker.id.toUpperCase());}});
  expect(started).toEqual(["a","c"]);expect(again.workers.map(({state,result})=>[state,result])).toEqual([["succeeded","A"],["succeeded","B"],["succeeded","C"]]);
 });
 it("reads what an older version did not know the end of as interrupted, and as cancelled when it was",()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a),child("b",b),child("c",c)]),approved);dispatch.claim(run.id,()=>approved);
  db.sqlite.exec("UPDATE task_dispatch_workers SET state='held',reason='lease_expired',uncertain=1,lease_until=NULL WHERE worker_id='a'; UPDATE task_dispatch_workers SET state='cancelled',reason='user',uncertain=1,lease_until=NULL WHERE worker_id='b'");
  const {workers}=dispatch.snapshot(run.id);expect(workers.map(({state,reason})=>[state,reason])).toEqual([["held","interrupted"],["cancelled","user"],["queued",undefined]]);
  expect(workers.map(taskOutcome)).toEqual(["interrupted","cancelled","not_run"]);
  expect(db.sqlite.prepare("SELECT * FROM task_dispatch_workers ORDER BY ordinal").all().map(taskOutcome)).toEqual(["interrupted","cancelled","not_run"]);
 });
 it("writes down what a worker used and goes on, however much that was",async()=>{
  const approved=approval(),spec=request([child("a",a),child("b",b)]);spec.plan.maxConcurrent=1;const run=admissions.admit(spec,approved);
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);return result(worker.id,5_000_000);}});
  expect(final.workers.map(({state,reason,usage})=>[state,reason,usage?.tokens])).toEqual([["succeeded",undefined,5_000_000],["succeeded",undefined,5_000_000]]);
 });
 it("goes on with a run that an older version held at a budget",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a),child("b",b)]),approved);dispatch.claim(run.id,()=>approved);
  db.sqlite.exec("UPDATE task_dispatch_workers SET state='succeeded',reason='budget_overrun',result='A',over_budget=1,usage_tokens=101,lease_until=NULL WHERE worker_id='a'; UPDATE task_dispatch_workers SET state='held',reason='budget',lease_until=NULL WHERE worker_id='b'");
  expect(dispatch.snapshot(run.id).workers.map(taskOutcome)).toEqual(["done","not_run"]);
  dispatch.again(run.id);
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);return result("B");}});
  expect(final.workers.map(({state,result})=>[state,result])).toEqual([["succeeded","A"],["succeeded","B"]]);
 });
 it("takes no result into another generation of the workspace",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a)]),approved),started=deferred<void>(),finish=deferred<WorkerResult>();
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);started.resolve();return finish.promise;}});
  await started.promise;db.setSetting(GENERATION_KEY,"fixture-reset");finish.resolve(result("late"));
  const [worker]=(await driving).workers;expect(worker).toMatchObject({state:"held",reason:"workspace_changed",late:false});expect(worker!.result).toBeUndefined();
 });
 it("trash clears worker result payloads and receipts cannot restore execution",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a)]),approved),final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);return result("fixture payload");}});
  expect(final.workers[0]?.result).toBe("fixture payload");const trash=new RecordTrash(db);trash.put(run.recordId,"user");
  expect(dispatch.snapshot(run.id).workers[0]).toMatchObject({state:"cancelled",reason:"record_removed"});expect(dispatch.snapshot(run.id).workers[0]?.result).toBeUndefined();
  trash.restore(trash.list().items[0]!.id,"user");expect(dispatch.claim(run.id,()=>approved)).toEqual([]);
 });
});

describe("a computer that sleeps while a worker has its part",()=>{
 const HOUR=3_600_000;let jump=0;
 const now=()=>Date.now()+jump,times=(more={})=>({watch:()=>performance.now()+jump,restMs:0,...more});
 beforeEach(()=>{jump=0;dispatch=new TaskDispatch(db,now,times());});
 const one=(deadlineMs:number,workers=[child("a",a)])=>{const spec=request(workers);spec.plan.workers[0]!.deadlineMs=deadlineMs;return admissions.admit(spec,approval());};
 it("goes on with the time that it had left, also when somebody looks right after the sleep, here or over another connection",async()=>{
  const approved=approval(),run=one(3_000),entered=deferred<void>(),answer=deferred<WorkerResult>();let aborted=false;
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check,signal})=>{check(worker.destination);signal.addEventListener("abort",()=>{aborted=true;});entered.resolve();return answer.promise;}});
  await entered.promise;const before=now();jump+=HOUR;
  const another=new OneDb({workspaceDir:root});
  try{const reader=new TaskDispatch(another,now,{driven:()=>true});
    expect(states(run.id)).toEqual([["a","sending"]]);expect(reader.snapshot(run.id).workers[0]!.state).toBe("sending");
    await vi.waitFor(()=>expect(reader.snapshot(run.id).workers[0]!.leaseUntil).toBeGreaterThan(before+HOUR),{timeout:2_500});
  }finally{another.close();}
  expect(aborted).toBe(false);answer.resolve(result("A"));
  const worker=(await driving).workers[0]!;
  expect(worker).toMatchObject({state:"succeeded",late:false,result:"A"});expect(worker.asleep!.to-worker.asleep!.from).toBeGreaterThanOrEqual(HOUR);expect(worker.askedAgain).toBeUndefined();
 });
 it("still stops one that works for too long, before and after the sleep together",async()=>{
  const approved=approval(),run=one(600),entered=deferred<void>();
  const began=performance.now(),driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check,signal})=>{check(worker.destination);entered.resolve();return new Promise((_,no)=>signal.addEventListener("abort",()=>no(new Error("stopped"))));}});
  await entered.promise;jump+=HOUR;
  expect((await driving).workers[0]).toMatchObject({state:"held",reason:"lease_expired",asleep:{from:expect.any(Number)}});
  expect(performance.now()-began).toBeGreaterThan(550);
 });
 it("sends within the time that is left after a sleep, and not when it is over",async()=>{
  const approved=approval(),run=one(1_000);let sent=0;
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{jump+=HOUR;check(worker.destination);sent++;return result("A");}});
  expect(sent).toBe(1);expect(final.workers[0]!.state).toBe("succeeded");
 });
 it("asks once more when it is certain that nobody got the request, and never a third time",async()=>{
  const approved=approval(),run=one(5_000,[child("a",a),child("b",b,["a"])]);let calls=0;
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);if(worker.id==="b")return result("B");
    if(++calls===1){jump+=HOUR;throw new TaskWorkerNotSent();}return result("A");}});
  expect(calls).toBe(2);expect(final.workers).toMatchObject([{state:"succeeded",askedAgain:true,asleep:{to:expect.any(Number)}},{state:"succeeded"}]);
  const spec=request([child("a",a)]);spec.submissionId="again";spec.plan.main.inputs=spec.plan.workers[0]!.inputs=[{...ref,id:"again"}];
  const wide={...approved,recipients:approved.recipients.map(grant=>({...grant,inputs:[{...ref,id:"again"}]}))},next=admissions.admit(spec,wide);calls=0;
  const lost=await dispatch.drive(next.id,()=>wide,{run:async(worker,{check})=>{check(worker.destination);calls++;jump+=HOUR;throw new TaskWorkerNotSent();}});
  expect(calls).toBe(2);expect(lost.workers[0]).toMatchObject({state:"held",reason:"unsent",askedAgain:true});
 });
 it("does not ask again when the request may have arrived, when there was no sleep, or when the Task was cancelled or changed meanwhile",async()=>{
  for(const [name,fail,act,expected] of [
    ["lost",()=>new Error("connection lost"),()=>{jump+=HOUR;},{state:"failed",reason:"no_answer"}],
    ["awake",()=>new TaskWorkerNotSent(),()=>{},{state:"held",reason:"unsent"}],
    ["cancelled",()=>new TaskWorkerNotSent(),(id:string)=>{jump+=HOUR;dispatch.cancel(id);},{state:"cancelled"}],
    ["edited",()=>new TaskWorkerNotSent(),(id:string)=>{jump+=HOUR;db.updateRecord(admissions.read(id)!.recordId,{body:"Another request"});},{state:"held",reason:"unsent"}],
  ] as const){
    const spec=request([child("a",a)]),input=[{...ref,id:name}];spec.submissionId=name;spec.plan.main.inputs=spec.plan.workers[0]!.inputs=input;
    const approved={...approval(),recipients:approval().recipients.map(grant=>({...grant,inputs:input}))},run=admissions.admit(spec,approved);let calls=0;
    const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);calls++;act(run.id);throw fail();}});
    expect(calls,name).toBe(1);expect(dispatch.snapshot(run.id).workers[0],name).toMatchObject(expected);expect(final.workers[0]!.askedAgain,name).toBeUndefined();
  }
 });
 it("lets an owner that is gone keep its lease only until the clock on the wall has passed it",()=>{
  const approved=approval(),run=one(5_000);dispatch.claim(run.id,()=>approved);
  const next=new TaskDispatch(db,now);expect(next.snapshot(run.id).workers[0]!.state).toBe("claimed");
  jump+=5_001;expect(next.snapshot(run.id).workers[0]).toMatchObject({state:"held",reason:"interrupted"});
 });
 it("adds the new columns to a table from before",()=>{
  const old=new OneDb({workspaceDir:join(root,"old")});
  try{old.sqlite.exec(`CREATE TABLE task_dispatch_workers(run_id TEXT NOT NULL,worker_id TEXT NOT NULL,ordinal INTEGER NOT NULL,state TEXT NOT NULL,reason TEXT,claim_id TEXT UNIQUE,owner_id TEXT,lease_until INTEGER,sent_at INTEGER,finished_at INTEGER,receipt_at INTEGER,
      reserved_tokens INTEGER NOT NULL DEFAULT 0,reserved_cost_micros INTEGER NOT NULL DEFAULT 0,usage_tokens INTEGER,usage_cost_micros INTEGER,over_budget INTEGER NOT NULL DEFAULT 0,uncertain INTEGER NOT NULL DEFAULT 0,result TEXT,late INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(run_id,worker_id));
      INSERT INTO task_dispatch_workers(run_id,worker_id,ordinal,state,result) VALUES('r','w',0,'succeeded','kept')`);
    const worker=new TaskDispatch(old).snapshot("r").workers[0]!;expect(worker).toMatchObject({result:"kept",late:false});expect(worker.asleep).toBeUndefined();expect(worker.askedAgain).toBeUndefined();
  }finally{old.close();}
 });
});
