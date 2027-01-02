import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Conversations } from "../db/conversations.js";
import { RecordTrash } from "../db/recordTrash.js";
import { GENERATION_KEY, workspaceKey } from "../db/workspaceKey.js";
import { TaskAdmissions, type TaskAdmissionAuthority, type TaskAdmissionRequest, type TaskModelPlan, type TaskInputRef } from "./taskAdmission.js";
import type { Destination } from "../models/providers.js";

const directive = "Compare two synthetic reports and produce a summary.";
const planner: Destination = { model: "fake/planner", place: {at:"provider",name:"Fixture A"} };
const worker: Destination = { model: "fake/worker", place: {at:"provider",name:"Fixture B"} };
const other: Destination = { model: "fake/local", place: {at:"here"} };
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const ref = (id="submission-1", text=directive): TaskInputRef => ({kind:"direct_request",id,digest:digest(text)});
const route = (destination: Destination, input=ref()): TaskModelPlan => ({destination, fallback:[],inputs:[input]});
let root: string, db: OneDb, store: TaskAdmissions;
beforeEach(()=>{root=mkdtempSync(join(tmpdir(),"solum-admission-"));db=new OneDb({workspaceDir:join(root,"workspace")});store=new TaskAdmissions(db);});
afterEach(()=>{db.close();rmSync(root,{recursive:true,force:true});});
const request = (): TaskAdmissionRequest => ({submissionId:"submission-1", title:"Compare reports", request:directive, plan:{main:route(planner),workers:[
  { ...route(worker),id:"w1",role:"reviewer",instruction:"Review synthetic report A",dependsOn:[],deadlineMs:1000 },
  { ...route(other),id:"w2",role:"reviewer",instruction:"Review synthetic report B",dependsOn:[],deadlineMs:1000 },
],maxConcurrent:2,localOnly:false}});
const authority = (): TaskAdmissionAuthority => ({provenance:"user_direct",workspace:workspaceKey(db),policyRevision:"policy-1",localOnly:false,recipients:[planner,worker,other].map(destination=>({destination,inputs:[ref()]})),maxWorkers:2,maxConcurrent:2});
const count = () => db.countRecords({type:"task"});

describe("durable Task admission (no dispatch)",()=>{
 it("rejects every chooser alias in a plan or in an authority grant before admission",()=>{
  for(const model of ["auto","quota","auto_quota","ollama"]){
    const destination:Destination={model,place:{at:"provider",name:"Synthetic selector"}};
    const approved=authority(),spec=request();spec.plan.workers[0]!.destination=destination;
    approved.recipients.push({destination,inputs:[ref()]});
    expect(()=>store.admit(spec,approved)).toThrow("exact model identity");
    expect(()=>store.admit(request(),approved)).toThrow("exact model identity");
    const fallback=request();fallback.plan.main.fallback=[destination];
    expect(()=>store.admit(fallback,authority())).toThrow("exact model identity");
  }
  expect(count()).toBe(0);
 });
 it("admits different main/worker providers, retains an immutable plan, and creates exactly one visible Task",()=>{
  const input=request(), approved=authority(), result=store.admit(input,approved);
  expect(result.state).toBe("admitted");expect(result.plan).toEqual(input.plan);
  expect(db.getRecord(result.recordId)).toMatchObject({type:"task",title:input.title,body:directive,status:"todo",provenance:"user_direct",properties:{taskAdmissionId:result.id}});
  input.plan.workers[0]!.destination=planner;
  expect(store.read(result.id)?.plan?.workers[0]?.destination).toEqual(worker);
  expect(()=>store.admit(input,approved)).toThrow("another request");
  expect(store.admit(request(),approved)).toEqual(result);expect(count()).toBe(1);
 });
 it("serializes idempotency across separate SQLite connections and restart",()=>{
  const approved=authority(), first=store.admit(request(),approved), secondDb=new OneDb({workspaceDir:db.workspaceDir});
  try {expect(new TaskAdmissions(secondDb).admit(request(),approved)).toEqual(first);}finally{secondDb.close();}
  db.close();db=new OneDb({workspaceDir:join(root,"workspace")});store=new TaskAdmissions(db);
  expect(store.admit(request(),approved)).toEqual(first);expect(count()).toBe(1);
  expect(()=>store.admit({...request(),request:"Changed"},approved)).toThrow();expect(count()).toBe(1);
 });
 it("binds a supplied conversation to this workspace and rejects an unrelated ID",()=>{
  expect(()=>store.admit({...request(),conversationId:"absent"},authority())).toThrow("conversation is not in this workspace");
  expect(count()).toBe(0);
  const chats=new Conversations(db), conversationId=db.transaction(()=>chats.touch(undefined,directive,planner.model,false))!;
  const run=store.admit({...request(),conversationId},authority());expect(run.conversationId).toBe(conversationId);
  expect(()=>store.admit(request(),authority())).toThrow("another request");expect(count()).toBe(1);
 });
 it("rolls back the projection and ledger if record creation fails after its insert",()=>{
  const create=db.createRecord.bind(db), spy=vi.spyOn(db,"createRecord").mockImplementation(input=>{create(input);throw new Error("Fixture interruption");});
  try{expect(()=>store.admit(request(),authority())).toThrow("Fixture interruption");}finally{spy.mockRestore();}
  expect(count()).toBe(0);expect(db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions").get()?.n).toBe(0);
  expect(store.admit(request(),authority()).state).toBe("admitted");
 });
 it("atomically rolls back a Task and its owning conversation receipt if the current turn or receipt commit fails",()=>{
  const chats=new Conversations(db),conversationId=db.transaction(()=>chats.touch(undefined,directive,planner.model,false))!;
  const plan={...request(),conversationId};
  const ledger=()=>db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions").get()?.n;
  const append=()=>chats.addInTransaction(conversationId,{message:directive,reply:"Local receipt",modelUsed:planner.model,onDevice:false,context:[],files:[]});
  expect(()=>store.admitAnd(plan,authority(),()=>false,append)).toThrow("turn changed");
  expect(count()).toBe(0);expect(ledger()).toBe(0);expect(chats.turns(conversationId)).toHaveLength(0);
  expect(()=>store.admitAnd(plan,authority(),()=>true,()=>{append();throw new Error("Receipt failed");})).toThrow("Receipt failed");
  expect(count()).toBe(0);expect(ledger()).toBe(0);expect(chats.turns(conversationId)).toHaveLength(0);
  store.admitAnd(plan,authority(),()=>true,append);
  expect(count()).toBe(1);expect(ledger()).toBe(1);expect(chats.turns(conversationId)).toHaveLength(1);
 });
 it("does not permit untrusted provenance, unknown destinations, or recipient and input expansion",()=>{
  const approved=authority();
  expect(()=>store.admit(request(),{...approved,provenance:"tool_output"} as never)).toThrow("direct user");
  const unapproved=request();unapproved.plan.workers[0]!.destination={model:"fake/unlisted",place:{at:"provider",name:"Fixture B"}};
  expect(()=>store.admit(unapproved,approved)).toThrow("unapproved");
  const unknown=request();unknown.plan.workers[0]!.destination={model:"fake/worker",place:{at:"unknown"}};
  expect(()=>store.admit(unknown,approved)).toThrow("known destination");
  const fallback=request();fallback.plan.workers[0]!.fallback=[{model:"fake/new",place:{at:"provider",name:"Fixture C"}}];
  expect(()=>store.admit(fallback,approved)).toThrow("unapproved");
  const input=request();input.plan.workers[0]!.inputs=[{kind:"record",id:"fixture-record",digest:digest("fixture")}];
  expect(()=>store.admit(input,approved)).toThrow("unapproved");
  const wrong=request();wrong.plan.workers[0]!.inputs=[ref("submission-1","Other text")];
  const changed={...approved,recipients:approved.recipients.map(grant=>({...grant,inputs:[ref(),ref("submission-1","Other text")]}))};
  expect(()=>store.admit(wrong,changed)).toThrow("does not match");
  expect(count()).toBe(0);
 });
 it("reads the plan of an older version with what each worker could use, and it stays the one that was agreed to",()=>{
  const older=request(),use={maxTokens:100,maxCostMicros:1000};
  older.plan={...older.plan,main:{...older.plan.main,budget:use},workers:older.plan.workers.map(worker=>({...worker,budget:use})),budget:{maxTokens:300,maxCostMicros:3000}};
  const run=store.admit(older,authority());
  expect(store.read(run.id)!.plan).toEqual(older.plan);expect(store.withCurrent(run.id,authority,({plan})=>plan.workers.length)).toBe(2);
  expect(()=>store.admit({...request(),submissionId:"other",plan:{...older.plan,budget:{maxTokens:-1,maxCostMicros:0}}},authority())).toThrow("bound");
 });
 it("enforces local-only, dependency graph and concurrency bounds",()=>{
  const approved=authority();
  expect(()=>store.admit(request(),{...approved,localOnly:true})).toThrow("approved scope");
  const local=request();local.plan.localOnly=true;
  expect(()=>store.admit(local,approved)).toThrow("unapproved recipient");
  expect(()=>store.admit(request(),{...approved,maxConcurrent:1})).toThrow("approved scope");
  const cycle=request();cycle.plan.workers[0]!.dependsOn=["w2"];cycle.plan.workers[1]!.dependsOn=["w1"];
  expect(()=>store.admit(cycle,approved)).toThrow("dependency graph");
  const missing=request();missing.plan.workers[0]!.dependsOn=["absent"];expect(()=>store.admit(missing,approved)).toThrow("dependency graph");
  expect(count()).toBe(0);
  // A genuinely local plan can be admitted with one shared or different local model, not artificially requiring different providers.
  for(const route of [local.plan.main,...local.plan.workers])route.destination=other;
  expect(store.admit(local,{...approved,localOnly:true}).state).toBe("admitted");
 });
 it("editable Task metadata cannot become authority; changed body holds permanently",()=>{
  const approved=authority(), result=store.admit(request(),approved);
  db.updateRecord(result.recordId,{properties:{taskAdmissionId:"forged",workers:[{model:"fake/unapproved"}]}});
  expect(store.read(result.id)?.plan).toEqual(request().plan);
  db.updateRecord(result.recordId,{body:"Other instructions"});
  expect(store.read(result.id)).toMatchObject({state:"held",reason:"record_changed"});
  db.updateRecord(result.recordId,{body:directive,status:"todo"});
  expect(store.admit(request(),approved)).toMatchObject({state:"held",reason:"record_changed"});
 });
 it("keeps a cancelled Task cancelled across a restart, also when it is wanted again",()=>{
  const approved=authority(), result=store.admit(request(),approved);
  expect(store.cancel(result.id)).toMatchObject({state:"cancelled",reason:"user"});
  expect(db.getRecord(result.recordId)?.status).toBe("archived");
  db.close();db=new OneDb({workspaceDir:join(root,"workspace")});store=new TaskAdmissions(db);
  expect(store.admit(request(),approved)).toMatchObject({state:"cancelled",reason:"user"});
  store.again(result.id,"policy-2");expect(store.read(result.id)).toMatchObject({state:"cancelled",policyRevision:"policy-1"});
 });
 it("keeps what was ordered from its start on, so that a later change of the record is about nothing but the record",()=>{
  const approved=authority(), run=store.admit(request(),approved), title=db.getRecord(run.recordId)!.title;
  store.begin(run.id);db.updateRecord(run.recordId,{title:"Another title",body:"Other instructions",status:"done"});
  expect(store.read(run.id)).toMatchObject({state:"admitted",plan:{...request().plan,order:{title,text:directive}}});
  expect(store.withCurrent(run.id,()=>approved,({plan})=>plan.order)).toEqual({title,text:directive});
  // What a change of the settings has held is run again under the settings of now.
  const next={...approved,policyRevision:"policy-2"};
  expect(store.withCurrent(run.id,()=>next,()=>true)).toBeNull();expect(store.read(run.id)).toMatchObject({state:"held",reason:"policy_changed"});
  store.again(run.id,"policy-2");expect(store.withCurrent(run.id,()=>next,({plan})=>plan.order?.text)).toBe(directive);
 });
 it("holds on policy-generation change, and trash/restore never recreates the plan",()=>{
  const approved=authority(), run=store.admit(request(),approved);
  expect(store.admit(request(),{...approved,policyRevision:"policy-2",recipients:approved.recipients.filter(grant=>grant.destination.model!==worker.model)})).toMatchObject({state:"held",reason:"policy_changed",policyRevision:"policy-1",plan:request().plan});
  const trash=new RecordTrash(db);expect(trash.put(run.recordId,"user")).toBe(true);
  expect(store.read(run.id)).toMatchObject({state:"cancelled",reason:"record_removed",plan:null});
  const item=trash.list().items[0]!;expect(trash.restore(item.id,"user")?.id).toBe(run.recordId);
  expect(store.admit(request(),approved)).toMatchObject({state:"cancelled",plan:null});
 });
 it("holds old generations and copied workspaces, and refuses stale/reused submission IDs",()=>{
  const approved=authority(), run=store.admit(request(),approved), path=db.dbPath;
  db.close();const copied=join(root,"copy");mkdirSync(copied);copyFileSync(path,join(copied,"solum.db"));
  const copy=new OneDb({workspaceDir:copied});try{
    const copyStore=new TaskAdmissions(copy);expect(copyStore.read(run.id)).toMatchObject({state:"held",reason:"workspace_changed"});
    expect(()=>copyStore.admit(request(),approved)).toThrow("workspace changed");
    expect(()=>copyStore.admit(request(),{...approved,workspace:workspaceKey(copy)})).toThrow("another request or workspace generation");
  }finally{copy.close();}
  db=new OneDb({workspaceDir:join(root,"workspace")});store=new TaskAdmissions(db);db.setSetting(GENERATION_KEY,"fixture-restored");
  expect(store.read(run.id)).toMatchObject({state:"held",reason:"workspace_changed"});
  expect(()=>store.admit(request(),approved)).toThrow("workspace changed");
  expect(()=>store.admit(request(),authority())).toThrow("another request or workspace generation");expect(count()).toBe(1);
 });
 it("lets a task that the user has have one run after the other, also in a workspace from before that was possible",()=>{
  const first=store.admit(request(),authority());
  // As it was: one run for each record, and the triggers of others that name this table.
  db.sqlite.exec(`DROP TRIGGER task_admission_record_changed; DROP TRIGGER task_admission_record_deleted; DROP TRIGGER task_admission_target_changed;
   CREATE TABLE before (id TEXT PRIMARY KEY, submission_id TEXT NOT NULL UNIQUE, workspace_key TEXT NOT NULL, request_digest TEXT NOT NULL, record_id TEXT NOT NULL UNIQUE, conversation_id TEXT,
    policy_revision TEXT NOT NULL, plan TEXT, state TEXT NOT NULL, reason TEXT, uncertain INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   INSERT INTO before SELECT id,submission_id,workspace_key,request_digest,record_id,conversation_id,policy_revision,plan,state,reason,uncertain,created_at,updated_at FROM task_admissions;
   DROP TABLE task_admissions; ALTER TABLE before RENAME TO task_admissions;
   CREATE TRIGGER of_others AFTER DELETE ON records BEGIN UPDATE task_admissions SET reason=reason WHERE record_id=OLD.id; END;`);
  store=new TaskAdmissions(db);
  expect(store.read(first.id)).toEqual(first);
  const names=()=>db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND sql LIKE '%task_admissions%' ORDER BY name").all().map(({name})=>name);
  expect(names()).toEqual(["of_others","task_admission_record_changed","task_admission_record_deleted","task_admission_target_changed"]);
  const mine=db.createRecord({type:"task",title:"Mine",body:"",status:"todo",provenance:"user_direct"}),input:TaskInputRef={kind:"record",id:mine.id,digest:digest("x")};
  const plan={main:route(worker,input),workers:[{...route(worker,input),id:"w",role:"r",instruction:"i",dependsOn:[],deadlineMs:1000}],maxConcurrent:1,localOnly:false};
  const own={...authority(),recipients:[{destination:worker,inputs:[input]}]},free=vi.fn(),count=()=>db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions WHERE record_id=? AND state='admitted'").get(mine.id)?.n;
  const one=store.admitOwn(mine.id,plan,own,free);
  expect(one).toMatchObject({recordId:mine.id,ownTask:true,state:"admitted"});expect(store.admitOwn(mine.id,plan,own,free)).toEqual(one);expect(free).toHaveBeenCalledTimes(2);
  // Another plan, or another policy, takes the place of the one that waits.
  const two=store.admitOwn(mine.id,{...plan,workers:[{...plan.workers[0]!,deadlineMs:2000}]},own,free);
  expect([store.read(one.id)?.state,store.read(two.id)?.state,count()]).toEqual(["cancelled","admitted",1]);
  // Once it has begun, the user can go on with their task. Before that every change ends it.
  store.begin(two.id);db.updateRecord(mine.id,{status:"in_progress",body:"More"});expect(store.read(two.id)?.state).toBe("admitted");
  const three=store.admitOwn(mine.id,plan,own,free);expect(count()).toBe(2);
  db.updateOwnRecord(mine.id,{properties:{taskExecutionTarget:'{"target":"local"}'}});expect(store.read(three.id)).toMatchObject({state:"held",reason:"record_changed"});
  // Stopping it is no word about the task itself.
  store.cancel(two.id);expect(db.getRecord(mine.id)?.status).toBe("in_progress");
  expect(()=>store.admitOwn(mine.id,plan,own,()=>{throw new Error("busy");})).toThrow("busy");
  new RecordTrash(db).put(mine.id,"test");
  for(const {id} of [two,three])expect(store.read(id)).toMatchObject({state:"cancelled",reason:"record_removed",plan:null});
  expect(store.read(first.id)?.state).toBe("admitted");
 });
});
