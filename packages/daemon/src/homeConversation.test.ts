import {mkdtempSync,rmSync,writeFileSync,readFileSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {OneDb,Conversations,ModelError,told} from "@solum/core";
import {HomeConversationStore,homeConversation} from "./homeConversation.js";
import type {SolumContext} from "./app.js";
let dir:string,db:OneDb,other:OneDb;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"solum-home-session-"));db=new OneDb({workspaceDir:dir});other=new OneDb({workspaceDir:dir});});
afterEach(()=>{other.close();db.close();rmSync(dir,{recursive:true,force:true});});
const queue=()=>[];
const turn=(message:string,onDevice=false)=>({message,reply:"Fixture answer",modelUsed:"fixture",onDevice,context:[],files:[]});
describe("canonical home conversation",()=>{
 it("keeps a safe interruption on the exact turn across windows, not in durable history",()=>{
  const context={db,workspaceKey:"workspace",chatQueue:{of:queue}} as unknown as SolumContext;
  const owner=homeConversation(context);
  const draft=owner.store.saveDraft("Follow up",false,[],0,{modelId:"auto"},true);
  const claim=owner.store.claim("Follow up",false,[],draft.revision,"auto","auto",undefined,true);
  const error=told(ModelError,"No model in your Auto list could answer. {reasons}",{reasons:[
   {key:"{name}: {reason}",params:{name:"CLI",reason:"Not logged in\nstderr /private/fixture/secret"}},
  ]});
  owner.end(owner.begin(claim.id,""),false,error);
  const state=owner.state();
  expect(state.active).toMatchObject({id:claim.id,phase:"interrupted",problem:{params:{reasons:[{params:{reason:{key:"It is not signed in."}}}]}}});
  expect(state.draft).toMatchObject({value:"Follow up",modelId:"auto",privateMode:true});
  expect(JSON.stringify(state)).not.toContain("fixture/secret");
  expect(owner.state().active?.problem).toEqual(state.active?.problem);
  expect(new HomeConversationStore(other,"workspace").state(queue).active?.problem).toBeUndefined();
  const retry=owner.store.claim("Follow up",false,[],state.draft.revision,"auto","auto",undefined,true);
  const attempt=owner.begin(retry.id,"");
  expect(owner.state().active?.problem).toBeUndefined();
  attempt.controller.abort();owner.end(attempt,false,error);
  expect(owner.state().active?.problem).toBeUndefined();
 });
 it("adopts one existing ordinary conversation, never creates another on model change and hides private history from external calls",()=>{
  const conv=new Conversations(db), old=conv.add(undefined,turn("Former ordinary")!)!;
  const first=new HomeConversationStore(db,"workspace"), second=new HomeConversationStore(other,"workspace");
  expect(first.state(queue).conversation?.id).toBe(old.id);
  expect(first.state(queue).legacyHistory).toBe(true);
  expect(second.state(queue).legacyHistory).toBe(true);
  const draft=first.saveDraft("private fixture",true,[],0,{modelId:"local"}),claim=first.claim("private fixture",true,[],draft.revision,"local","local");
  expect(claim.conversationId).toBe(old.id);expect(second.state(queue).active?.modelId).toBe("local");
  first.most=second.most=1;
  expect(()=>second.claim("private fixture",true,[],draft.revision,"another")).toThrow(/as much as it can/);
  expect(conv.add(claim.conversationId,turn("Local-only private",true),undefined,()=>first.canCommit(claim.id))).not.toBeNull();
  first.finish(claim.id,true);
  const next=second.saveDraft("external question",false,[],first.state(queue).draft.revision,{modelId:"claude"});
  const reply=second.claim("external question",false,[],next.revision,"claude","claude");
  expect(reply.conversationId).toBe(old.id);
  expect(conv.history(old.id,false).map(x=>x.text)).not.toContain("Local-only private");
  expect(conv.history(old.id,true).map(x=>x.text)).toContain("Local-only private");
  expect(conv.list()).toHaveLength(1);
  second.finish(reply.id,false);
 });

 it("gives a window only the end of a conversation that has gone on for years, and says what is before it",()=>{
  const conv=new Conversations(db);let id:string|undefined;
  for(let i=0;i<200;i++)id=conv.add(id,turn("Q"+i,i===3))!.id;
  const store=new HomeConversationStore(db,"workspace"),end=store.state(queue,undefined,{last:50});
  expect([end.turns.length,end.turns[0]!.message,end.earlier]).toEqual([50,"Q150",{count:150,here:true}]);
  const all=store.state(queue);expect([all.turns.length,all.earlier]).toEqual([200,undefined]);
 });
 it("shares next-model selection via the same CAS and does not reset it on send",()=>{
  const one=new HomeConversationStore(db,"workspace"),another=new HomeConversationStore(other,"workspace");
  const old=one.saveDraft("draft",false,[],0,{modelId:"first"});
  const next=another.saveDraft("draft",false,[],old.revision,{modelId:"second",effort:"high"});
  expect(one.state(queue).draft.modelId).toBe("second");
  expect(()=>one.claim("draft",false,[],next.revision,"first")).toThrow(/shared draft changed/);
  expect(()=>one.claim("draft",false,[],next.revision,"second",undefined,"low")).toThrow(/shared draft changed/);
  const claim=one.claim("draft",false,[],next.revision,"second",undefined,"high");
  expect(another.state(queue).active?.effort).toBe("high");
  expect(another.state(queue).draft.modelId).toBe("second");
  one.finish(claim.id,false);
  const restored=another.state(queue).draft;
  expect(restored.modelId).toBe("second");expect(restored.effort).toBe("high");
  expect(another.saveDraft(restored.value,false,[],restored.revision,{}).modelId).toBeUndefined();
 });
 it("does not create a chat until explicit send, rejects stale edits and keeps private drafts sticky",()=>{
  const one=new HomeConversationStore(db,"workspace"),another=new HomeConversationStore(other,"workspace");
  expect(one.state(queue).conversation).toBeNull();
  expect(one.state(queue).legacyHistory).toBe(false);
  expect(new Conversations(db).list()).toEqual([]);
  const saved=one.saveDraft("draft",true,[],0);
  expect(()=>another.saveDraft("wrong",false,[],0)).toThrow(/changed the draft/);
  expect(another.saveDraft("edited",false,[],saved.revision).onDevice).toBe(true);
  const current=one.state(queue).draft;
  expect(()=>one.claim("wrong query",true,[],current.revision)).toThrow(/shared draft changed/);
  expect(new Conversations(db).list()).toEqual([]);
  const claim=one.claim("edited",true,[],current.revision);
  const next=another.saveDraft("newer draft",false,[],one.state(queue).draft.revision);
  one.finish(claim.id,false);
  expect(another.state(queue).draft).toMatchObject({value:"newer draft",revision:next.revision});
  expect(another.state(queue).active?.phase).toBe("interrupted");
 });

 it("serializes approval/cancel, and an old workspace claim cannot commit after generation changes",()=>{
  const one=new HomeConversationStore(db,"old");
  const draft=one.saveDraft("old query",false,[],0),claim=one.claim("old query",false,[],draft.revision);
  one.waiting(claim.id,"call-1");
  expect(()=>one.resume(claim.id,"wrong")).toThrow();
  one.resume(claim.id,"call-1");
  expect(()=>one.resume(claim.id,"call-1")).toThrow();
  one.cancelling(claim.id);
  expect(one.canCommit(claim.id)).toBe(false);
  const next=new HomeConversationStore(other,"restored");
  expect(next.state(queue).active?.phase).toBe("interrupted");
  expect(one.canCommit(claim.id)).toBe(false);
  expect(next.state(queue).draft.value).toBe("old query");
  expect(new Conversations(db).turns(claim.conversationId)).toEqual([]);
 });

 it("explicit reset digest only clears chats, not One DB, attachments or memory files",()=>{
  const store=new HomeConversationStore(db,"workspace"), conv=new Conversations(db);
  const record=db.createRecord({type:"note",title:"Private fixture DB",body:"keep",provenance:"user_direct"});
  const memory=join(dir,"memory-fixture.md");writeFileSync(memory,"keep memory");
  mkdirSync(join(dir,"uploads"),{recursive:true});writeFileSync(join(dir,"uploads","keep.txt"),"keep attachment");
  db.transaction(()=>db.listFile({id:"keep-file",name:"keep.txt",mimeType:"text/plain",sizeBytes:15,relativePath:"uploads/keep.txt",kind:"file",uploadedAt:new Date().toISOString()},record.id));
  const old=conv.add(undefined,turn("old chat"))!;
  const before=store.resetPreview();
  conv.add(old.id,turn("later"));
  expect(()=>store.reset(before.digest)).toThrow(/history changed/);
  const confirmed=store.resetPreview();expect(confirmed.turns).toBe(2);
  store.reset(confirmed.digest);
  expect(conv.list()).toEqual([]);
  expect(db.getRecord(record.id)?.body).toBe("keep");
  expect(readFileSync(memory,"utf8")).toBe("keep memory");
  expect(db.listAttachments(record.id)).toMatchObject([{id:"keep-file"}]);
  expect(readFileSync(join(dir,"uploads","keep.txt"),"utf8")).toBe("keep attachment");
  expect(store.state(queue).conversation).toBeNull();
  expect(store.state(queue).legacyHistory).toBe(false);
 });

 it("does not touch a recovery-only context database",()=>{
  const recovery={recoveryOnly:true,get db(){throw new Error("must never open DB")}} as unknown as SolumContext;
  expect(()=>homeConversation(recovery)).toThrow(/waiting for database recovery/);
 });
});
