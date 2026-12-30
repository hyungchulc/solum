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
import type { Destination } from "../models/providers.js";

const text="Synthetic direct task", digest=createHash("sha256").update(text).digest("hex"), ref={kind:"direct_request" as const,id:"fixture-submission",digest};
const a:Destination={model:"fake/a",place:{at:"provider",name:"Fixture A"}},b:Destination={model:"fake/b",place:{at:"provider",name:"Fixture B"}},c:Destination={model:"fake/c",place:{at:"here"}};
const budget={maxTokens:100,maxCostMicros:1000},cap={maxTokens:400,maxCostMicros:4000};
const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref],budget:{...budget}});
const child=(id:string,destination:Destination,dependsOn:string[]=[]):TaskWorkerPlan=>({id,role:"fixture",instruction:`Synthetic ${id}`,dependsOn,deadlineMs:5000,...route(destination)});
let root:string,db:OneDb,admissions:TaskAdmissions,dispatch:TaskDispatch;
beforeEach(()=>{root=mkdtempSync(join(tmpdir(),"solum-dispatch-"));db=new OneDb({workspaceDir:root});admissions=new TaskAdmissions(db);dispatch=new TaskDispatch(db);});
afterEach(()=>{db.close();rmSync(root,{recursive:true,force:true});});
const approval=():TaskAdmissionAuthority=>({provenance:"user_direct",workspace:workspaceKey(db),policyRevision:"v1",localOnly:false,recipients:[a,b,c].map(destination=>({destination,inputs:[ref]})),maxWorkers:3,maxConcurrent:2,budget:{...cap}});
const request=(workers=[child("a",a),child("b",b),child("c",c,["b"])]):TaskAdmissionRequest=>({submissionId:ref.id,title:"Synthetic Task",request:text,plan:{main:route(a),workers,maxConcurrent:2,budget:{...cap},localOnly:false}});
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
  const final=await driving;expect(max).toBe(2);expect(final.workers.map(({state,result,usage,reserved})=>({state,result,usage,reserved}))).toEqual(["A","B","C"].map(result=>({state:"succeeded",result,usage:{tokens:10,costMicros:20},reserved:{tokens:100,costMicros:1000}})));
  expect((await dispatch.drive(run.id,()=>approved,adapter)).workers).toEqual(final.workers);expect(launched).toHaveLength(3);
 });
 it("holds what waits for a worker that did not succeed, however long the chain, once the rest is done",async()=>{
  const approved={...approval(),maxWorkers:4,budget:{maxTokens:500,maxCostMicros:5000}},asked=request([child("d",a,["c"]),child("c",a,["a"]),child("a",a),child("b",b)]);
  asked.plan.budget=approved.budget;
  const run=admissions.admit(asked,approved),launched:string[]=[];
  await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{launched.push(worker.id);if(worker.id==="a")throw new TaskWorkerNotSent();check(worker.destination);return result("B");}});
  expect(launched.sort()).toEqual(["a","b"]);
  expect(dispatch.snapshot(run.id).workers.map(({workerId,state,reason,uncertain})=>[workerId,state,reason,uncertain])).toEqual([["d","held","dependency_failed",false],["c","held","dependency_failed",false],["a","held","unsent",false],["b","succeeded",undefined,false]]);
 });
 it("claims at most capacity across SQLite connections; expired attempts are held, never replayed, while independent work progresses",()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a),child("b",b),child("c",c)]),approved);let now=1000;
  dispatch=new TaskDispatch(db,()=>now);const another=new OneDb({workspaceDir:root});
  try{const otherDispatch=new TaskDispatch(another,()=>now),first=dispatch.claim(run.id,()=>approved);expect(first.map(claim=>claim.worker.id)).toEqual(["a","b"]);
    expect(otherDispatch.claim(run.id,()=>approved)).toEqual([]);expect(states(run.id)).toEqual([["a","claimed"],["b","claimed"],["c","queued"]]);
    now+=5001;expect(otherDispatch.claim(run.id,()=>approved).map(claim=>claim.worker.id)).toEqual(["c"]);
    expect(states(run.id)).toEqual([["a","held"],["b","held"],["c","claimed"]]);expect(dispatch.snapshot(run.id).workers.slice(0,2).every(worker=>worker.uncertain&&worker.reason==="lease_expired")).toBe(true);
  }finally{another.close();}
 });
 it("holds changed actual destination before sending, without blocking unrelated allowed workers",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a),child("b",b),child("c",c)]),approved),sent:string[]=[];
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.id==="b"?a:worker.destination);sent.push(worker.id);return result(worker.id);}});
  expect(sent).toEqual(["a","c"]);expect(final.workers.map(x=>[x.workerId,x.state,x.uncertain])).toEqual([["a","succeeded",false],["b","held",false],["c","succeeded",false]]);
 });
 it("rechecks fresh policy and exact workspace before an adapter may send",async()=>{
  let approved=approval();const run=admissions.admit(request([child("a",a)]),approved),entered=deferred<void>(),proceed=deferred<void>();let sent=0;
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{entered.resolve();await proceed.promise;check(worker.destination);sent++;return result("never");}});
  await entered.promise;approved={...approved,policyRevision:"v2",recipients:approved.recipients.filter(grant=>grant.destination.model!==a.model)};proceed.resolve();
  expect((await driving).workers[0]).toMatchObject({state:"held",reason:"policy_changed",uncertain:false});expect(sent).toBe(0);
  expect(admissions.read(run.id)).toMatchObject({state:"held",reason:"policy_changed"});
 });
 it("cancels owned in-flight attempts promptly, won't launch queued workers, and keeps a late receipt without reviving it",async()=>{
  const approved=approval(),run=admissions.admit(request(),approved),late=deferred<WorkerResult>();const started:string[]=[];let aborted=0;
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check,signal})=>{check(worker.destination);started.push(worker.id);signal.addEventListener("abort",()=>aborted++);return late.promise;}});
  await vi.waitFor(()=>expect(started).toEqual(["a","b"]));dispatch.cancel(run.id);
  expect((await driving).workers.map(x=>x.state)).toEqual(["cancelled","cancelled","cancelled"]);expect(aborted).toBe(2);
  late.resolve(result("late fixture"));await vi.waitFor(()=>expect(dispatch.snapshot(run.id).workers.slice(0,2).every(x=>x.late&&x.result==="late fixture"&&x.uncertain)).toBe(true));
  expect(started).toHaveLength(2);expect((await dispatch.drive(run.id,()=>approved,{run:async()=>{throw Error("must not run");}})).workers.every(x=>x.state==="cancelled")).toBe(true);
 });
 it("a hung adapter gets a bounded deadline and a later response cannot revive held state",async()=>{
  const approved=approval(),spec=request([child("a",a)]);spec.plan.workers[0]!.deadlineMs=300;const run=admissions.admit(spec,approved),late=deferred<WorkerResult>();let sent=0,aborted=false;
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check,signal})=>{check(worker.destination);sent++;signal.addEventListener("abort",()=>{aborted=true});return late.promise;}});
  expect(sent).toBe(1);expect(aborted).toBe(true);expect(final.workers[0]).toMatchObject({state:"held",uncertain:true,destination:a,sentAt:expect.any(Number),finishedAt:expect.any(Number)});
  const finishedAt=final.workers[0]!.finishedAt;late.resolve(result("late deadline"));await vi.waitFor(()=>expect(dispatch.snapshot(run.id).workers[0]).toMatchObject({state:"held",late:true,finishedAt,receiptAt:expect.any(Number),result:"late deadline"}));
  expect(dispatch.claim(run.id,()=>approved)).toEqual([]);
 });
 it("holds uncertain outcome after a checked call fails or an adapter bypasses check; never replays",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a),child("b",b),child("c",c)]),approved);let calls=0;
  const adapter:WorkerAdapter={run:async(worker,{check})=>{calls++;if(worker.id==="a"){check(worker.destination);throw new Error("lost receipt");}if(worker.id==="b")return result("no check");check(worker.destination);return result("C");}};
  const final=await dispatch.drive(run.id,()=>approved,adapter);expect(final.workers.map(x=>[x.state,x.uncertain])).toEqual([["held",true],["held",true],["succeeded",false]]);
  await dispatch.drive(run.id,()=>approved,adapter);expect(calls).toBe(3);
  expect(dispatch.cancel(run.id).workers.map(x=>[x.state,x.uncertain])).toEqual([["cancelled",true],["cancelled",true],["succeeded",false]]);
 });
 it("retains usage overrun, blocks subsequent queued work and does not claim a hard external cap",async()=>{
  const approved=approval(),spec=request([child("a",a),child("b",b)]);spec.plan.maxConcurrent=1;const run=admissions.admit(spec,approved);let sent=0;
  const final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);sent++;return result("over",101);}});
  expect(sent).toBe(1);expect(final.workers[0]).toMatchObject({state:"succeeded",overBudget:true,usage:{tokens:101,costMicros:20}});expect(final.workers[1]).toMatchObject({state:"held",reason:"budget",reserved:{tokens:0,costMicros:0}});
 });
 it("workspace generation change makes an in-flight result late, not a new successful receipt",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a)]),approved),started=deferred<void>(),finish=deferred<WorkerResult>();
  const driving=dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);started.resolve();return finish.promise;}});
  await started.promise;db.setSetting(GENERATION_KEY,"fixture-reset");finish.resolve(result("late"));
  expect((await driving).workers[0]).toMatchObject({state:"held",reason:"workspace_changed",late:true,uncertain:true,result:"late"});
 });
 it("trash clears worker result payloads and receipts cannot restore execution",async()=>{
  const approved=approval(),run=admissions.admit(request([child("a",a)]),approved),final=await dispatch.drive(run.id,()=>approved,{run:async(worker,{check})=>{check(worker.destination);return result("fixture payload");}});
  expect(final.workers[0]?.result).toBe("fixture payload");const trash=new RecordTrash(db);trash.put(run.recordId,"user");
  expect(dispatch.snapshot(run.id).workers[0]).toMatchObject({state:"cancelled",reason:"record_removed"});expect(dispatch.snapshot(run.id).workers[0]?.result).toBeUndefined();
  trash.restore(trash.list().items[0]!.id,"user");expect(dispatch.claim(run.id,()=>approved)).toEqual([]);
 });
});
