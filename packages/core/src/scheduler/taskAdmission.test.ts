import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Conversations } from "../db/conversations.js";
import { RecordTrash } from "../db/recordTrash.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { TaskAdmissions, type TaskAdmissionRequest, type TaskModelPlan, type TaskInputRef } from "./taskAdmission.js";
import type { Destination } from "../models/providers.js";

const directive = "Compare two synthetic reports and produce a summary.";
const planner: Destination = { model: "fake/planner", place: {at:"provider",name:"Fixture A"} };
const worker: Destination = { model: "fake/worker", place: {at:"provider",name:"Fixture B"} };
const other: Destination = { model: "fake/local", place: {at:"here"} };
const ref = (id="submission-1"): TaskInputRef => ({kind:"direct_request",id});
const route = (destination: Destination, input=ref()): TaskModelPlan => ({destination, fallback:[],inputs:[input]});
const always = () => true;
let root: string, db: OneDb, store: TaskAdmissions;
beforeEach(()=>{root=mkdtempSync(join(tmpdir(),"solum-admission-"));db=new OneDb({workspaceDir:join(root,"workspace")});store=new TaskAdmissions(db);});
afterEach(()=>{db.close();rmSync(root,{recursive:true,force:true});});
const request = (): TaskAdmissionRequest => ({submissionId:"submission-1", title:"Compare reports", request:directive, plan:{main:route(planner),workers:[
  { ...route(worker),id:"w1",role:"reviewer",instruction:"Review synthetic report A",dependsOn:[],deadlineMs:1000 },
  { ...route(other),id:"w2",role:"reviewer",instruction:"Review synthetic report B",dependsOn:[],deadlineMs:1000 },
],maxConcurrent:2,localOnly:false}});
const count = () => db.countRecords({type:"task"});

describe("durable Task admission (no dispatch)",()=>{
 it("rejects every chooser alias in a plan",()=>{
  for(const model of ["auto","quota","auto_quota","ollama"]){
    const destination:Destination={model,place:{at:"provider",name:"Synthetic selector"}},spec=request(),fallback=request();
    spec.plan.workers[0]!.destination=destination;expect(()=>store.admit(spec)).toThrow("exact model identity");
    fallback.plan.main.fallback=[destination];expect(()=>store.admit(fallback)).toThrow("exact model identity");
  }
  expect(count()).toBe(0);
 });
 it("admits different main/worker providers, retains an immutable plan, and creates exactly one visible Task",()=>{
  const input=request(), result=store.admit(input);
  expect(result.state).toBe("admitted");expect(result.plan).toEqual(input.plan);
  expect(db.getRecord(result.recordId)).toMatchObject({type:"task",title:input.title,body:directive,status:"todo",provenance:"user_direct",properties:{taskAdmissionId:result.id}});
  input.plan.workers[0]!.destination=planner;
  expect(store.read(result.id)?.plan?.workers[0]?.destination).toEqual(worker);
  expect(()=>store.admit(input)).toThrow("another request");
  expect(store.admit(request())).toEqual(result);expect(count()).toBe(1);
 });
 it("serializes idempotency across separate SQLite connections and restart",()=>{
  const first=store.admit(request()), secondDb=new OneDb({workspaceDir:db.workspaceDir});
  try {expect(new TaskAdmissions(secondDb).admit(request())).toEqual(first);}finally{secondDb.close();}
  db.close();db=new OneDb({workspaceDir:join(root,"workspace")});store=new TaskAdmissions(db);
  expect(store.admit(request())).toEqual(first);expect(count()).toBe(1);
  expect(()=>store.admit({...request(),request:"Changed"})).toThrow();expect(count()).toBe(1);
 });
 it("binds a supplied conversation to this workspace and rejects an unrelated ID",()=>{
  expect(()=>store.admit({...request(),conversationId:"absent"})).toThrow("conversation is not in this workspace");
  expect(count()).toBe(0);
  const chats=new Conversations(db), conversationId=db.transaction(()=>chats.touch(undefined,directive,planner.model,false))!;
  const run=store.admit({...request(),conversationId});expect(run.conversationId).toBe(conversationId);
  expect(()=>store.admit(request())).toThrow("another request");expect(count()).toBe(1);
 });
 it("rolls back the projection and ledger if record creation fails after its insert",()=>{
  const create=db.createRecord.bind(db), spy=vi.spyOn(db,"createRecord").mockImplementation(input=>{create(input);throw new Error("Fixture interruption");});
  try{expect(()=>store.admit(request())).toThrow("Fixture interruption");}finally{spy.mockRestore();}
  expect(count()).toBe(0);expect(db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions").get()?.n).toBe(0);
  expect(store.admit(request()).state).toBe("admitted");
 });
 it("atomically rolls back a Task and its owning conversation receipt if the current turn or receipt commit fails",()=>{
  const chats=new Conversations(db),conversationId=db.transaction(()=>chats.touch(undefined,directive,planner.model,false))!;
  const plan={...request(),conversationId};
  const ledger=()=>db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions").get()?.n;
  const append=()=>chats.addInTransaction(conversationId,{message:directive,reply:"Local receipt",modelUsed:planner.model,onDevice:false,context:[],files:[]});
  expect(()=>store.admitAnd(plan,()=>false,append)).toThrow("turn changed");
  expect(count()).toBe(0);expect(ledger()).toBe(0);expect(chats.turns(conversationId)).toHaveLength(0);
  expect(()=>store.admitAnd(plan,()=>true,()=>{append();throw new Error("Receipt failed");})).toThrow("Receipt failed");
  expect(count()).toBe(0);expect(ledger()).toBe(0);expect(chats.turns(conversationId)).toHaveLength(0);
  store.admitAnd(plan,()=>true,append);
  expect(count()).toBe(1);expect(ledger()).toBe(1);expect(chats.turns(conversationId)).toHaveLength(1);
 });
 it("refuses an unknown destination, and an input that is not that of the request",()=>{
  const unknown=request();unknown.plan.workers[0]!.destination={model:"fake/worker",place:{at:"unknown"}};
  expect(()=>store.admit(unknown)).toThrow("known destination");
  const wrong=request();wrong.plan.workers[0]!.inputs=[ref("another")];
  expect(()=>store.admit(wrong)).toThrow("does not match");
  const unasked=request();unasked.plan.workers[0]!.inputs=[ref(),{kind:"worker_result",id:"w2"}];
  expect(()=>store.admit(unasked)).toThrow("no dependency");
  expect(count()).toBe(0);
 });
 it("reads the plan of an older version with a budget for each worker and the digests of its inputs, and runs it",()=>{
  const older=request(),use={maxTokens:100,maxCostMicros:1000},inputs=[{...ref(),digest:"a".repeat(64)}];
  older.plan={...older.plan,main:{...older.plan.main,inputs,budget:use},workers:older.plan.workers.map(worker=>({...worker,inputs,budget:use})),budget:{maxTokens:300,maxCostMicros:3000}};
  const run=store.admit(older);
  expect(store.read(run.id)!.plan).toEqual(older.plan);expect(store.withCurrent(run.id,always,({plan})=>plan.workers.length)).toBe(2);
  expect(()=>store.admit({...request(),submissionId:"other",plan:{...older.plan,budget:{maxTokens:-1,maxCostMicros:0}}})).toThrow("bound");
 });
 it("enforces local-only and the dependency graph",()=>{
  const local=request();local.plan.localOnly=true;
  expect(()=>store.admit(local)).toThrow("stays on this computer");
  const cycle=request();cycle.plan.workers[0]!.dependsOn=["w2"];cycle.plan.workers[1]!.dependsOn=["w1"];
  expect(()=>store.admit(cycle)).toThrow("dependency graph");
  const missing=request();missing.plan.workers[0]!.dependsOn=["absent"];expect(()=>store.admit(missing)).toThrow("dependency graph");
  expect(count()).toBe(0);
  // A genuinely local plan can be admitted with one shared or different local model, not artificially requiring different providers.
  for(const route of [local.plan.main,...local.plan.workers])route.destination=other;
  expect(store.admit(local).state).toBe("admitted");
 });
 it("goes by its own plan and never by what stands in the properties of the record",()=>{
  const result=store.admit(request());
  db.updateRecord(result.recordId,{properties:{taskAdmissionId:"forged",workers:[{model:"fake/unapproved"}]}});
  expect(store.read(result.id)?.plan).toEqual(request().plan);
 });
 it("keeps a cancelled Task cancelled across a restart, also when it is wanted again",()=>{
  const result=store.admit(request());
  expect(store.cancel(result.id)).toMatchObject({state:"cancelled",reason:"user"});
  expect(db.getRecord(result.recordId)?.status).toBe("archived");
  db.close();db=new OneDb({workspaceDir:join(root,"workspace")});store=new TaskAdmissions(db);
  expect(store.admit(request())).toMatchObject({state:"cancelled",reason:"user"});
  store.again(result.id);expect(store.read(result.id)).toMatchObject({state:"cancelled"});
 });
 it("keeps what was ordered from its start on, so that a later change of the record is about nothing but the record",()=>{
  const run=store.admit(request());
  // Until then it is what the record says: one that waits can still be written anew.
  db.updateRecord(run.recordId,{body:"Compare three reports."});store.begin(run.id);
  db.updateRecord(run.recordId,{title:"Another title",body:"Other instructions",status:"done"});
  const order={title:request().title,text:"Compare three reports."};
  expect(store.read(run.id)).toMatchObject({state:"admitted",plan:{...request().plan,order}});
  expect(store.withCurrent(run.id,always,({plan})=>plan.order)).toEqual(order);
  // What the settings have stopped can be run again under the settings of now.
  expect(store.withCurrent(run.id,()=>false,()=>true)).toBeNull();expect(store.read(run.id)).toMatchObject({state:"held",reason:"policy_changed"});
  expect(store.withCurrent(run.id,always,()=>true)).toBeNull();
  store.again(run.id);expect(store.withCurrent(run.id,always,({plan})=>plan.order)).toEqual(order);
 });
 it("starts one that an older version held for a change of its task or of a setting, with what the task says now",()=>{
  const run=store.admit(request());
  db.updateRecord(run.recordId,{body:"More"});db.sqlite.exec("UPDATE task_admissions SET state='held',reason='record_changed',policy_revision='p'");
  store.begin(run.id);expect(store.read(run.id)).toMatchObject({state:"admitted",plan:{order:{text:"More"}}});expect(store.read(run.id)!.reason).toBeUndefined();
 });
 it("ends with its task: trash and restore never bring the plan back",()=>{
  const run=store.admit(request()), trash=new RecordTrash(db);expect(trash.put(run.recordId,"user")).toBe(true);
  expect(store.read(run.id)).toMatchObject({state:"cancelled",reason:"record_removed",plan:null});
  const item=trash.list().items[0]!;expect(trash.restore(item.id,"user")?.id).toBe(run.recordId);
  expect(store.admit(request())).toMatchObject({state:"cancelled",plan:null});
 });
 it("holds old generations and copied workspaces, and refuses reused submission IDs",()=>{
  const run=store.admit(request()), path=db.dbPath;
  db.close();const copied=join(root,"copy");mkdirSync(copied);copyFileSync(path,join(copied,"solum.db"));
  const copy=new OneDb({workspaceDir:copied});try{
    const copyStore=new TaskAdmissions(copy);expect(copyStore.read(run.id)).toMatchObject({state:"held",reason:"workspace_changed"});
    expect(()=>copyStore.admit(request())).toThrow("another request or workspace generation");
  }finally{copy.close();}
  db=new OneDb({workspaceDir:join(root,"workspace")});store=new TaskAdmissions(db);db.setSetting(GENERATION_KEY,"fixture-restored");
  expect(store.read(run.id)).toMatchObject({state:"held",reason:"workspace_changed"});
  expect(()=>store.admit(request())).toThrow("another request or workspace generation");expect(count()).toBe(1);
 });
 it("lets a task that the user has have one run after the other, also in a workspace from before that was possible",()=>{
  const first=store.admit(request());
  // As it was: one run for each record, the triggers that held a plan after a change, and the trigger of another one that names this table.
  db.sqlite.exec(`DROP TRIGGER task_admission_record_deleted;
   CREATE TABLE before (id TEXT PRIMARY KEY, submission_id TEXT NOT NULL UNIQUE, workspace_key TEXT NOT NULL, request_digest TEXT NOT NULL, record_id TEXT NOT NULL UNIQUE, conversation_id TEXT,
    policy_revision TEXT NOT NULL, plan TEXT, state TEXT NOT NULL, reason TEXT, uncertain INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   INSERT INTO before SELECT id,submission_id,workspace_key,request_digest,record_id,conversation_id,policy_revision,plan,state,reason,uncertain,created_at,updated_at FROM task_admissions;
   DROP TABLE task_admissions; ALTER TABLE before RENAME TO task_admissions;
   CREATE TRIGGER task_admission_record_changed AFTER UPDATE OF type,title,body,status ON records WHEN OLD.body IS NOT NEW.body BEGIN UPDATE task_admissions SET state='held',reason='record_changed' WHERE record_id=NEW.id AND state='admitted'; END;
   CREATE TRIGGER task_admission_target_changed AFTER UPDATE OF properties ON records BEGIN UPDATE task_admissions SET state='held',reason='record_changed' WHERE record_id=NEW.id AND state='admitted'; END;
   CREATE TRIGGER of_others AFTER DELETE ON records BEGIN UPDATE task_admissions SET reason=reason WHERE record_id=OLD.id; END;`);
  store=new TaskAdmissions(db);
  expect(store.read(first.id)).toEqual(first);
  const names=()=>db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND sql LIKE '%task_admissions%' ORDER BY name").all().map(({name})=>name);
  expect(names()).toEqual(["of_others","task_admission_record_deleted"]);
  const mine=db.createRecord({type:"task",title:"Mine",body:"",status:"todo",provenance:"user_direct"}),input:TaskInputRef={kind:"record",id:mine.id};
  const plan={main:route(worker,input),workers:[{...route(worker,input),id:"w",role:"r",instruction:"i",dependsOn:[],deadlineMs:1000}],maxConcurrent:1,localOnly:false};
  const one=store.admitOwn(mine.id,plan);store.begin(one.id);
  expect(store.read(one.id)).toMatchObject({recordId:mine.id,ownTask:true,state:"admitted",plan:{order:{title:"Mine",text:""}}});
  // The user goes on with their task, and that is no word about the run.
  db.updateRecord(mine.id,{status:"in_progress",body:"More"});db.updateOwnRecord(mine.id,{properties:{taskExecutionTarget:'{"target":"local"}'}});
  const two=store.admitOwn(mine.id,plan);store.begin(two.id);
  expect([store.read(one.id)?.plan?.order?.text,store.read(two.id)?.plan?.order?.text]).toEqual(["","More"]);expect(two.submissionId).not.toBe(one.submissionId);
  // Stopping it is no word about the task itself.
  store.cancel(two.id);expect(store.read(one.id)?.state).toBe("admitted");expect(db.getRecord(mine.id)?.status).toBe("in_progress");
  expect(()=>store.admitOwn("absent",plan)).toThrow("no task any more");
  new RecordTrash(db).put(mine.id,"test");
  for(const {id} of [one,two])expect(store.read(id)).toMatchObject({state:"cancelled",reason:"record_removed",plan:null});
  expect(store.read(first.id)?.state).toBe("admitted");
 });
});
