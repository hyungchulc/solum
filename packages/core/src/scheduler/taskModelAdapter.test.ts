import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { updateSettings } from "../settings/settings.js";
import { SentLog } from "../models/sentLog.js";
import { UsageLog } from "../models/usage.js";
import type { Destination } from "../models/providers.js";
import { TaskAdmissions,type TaskAdmissionAuthority,type TaskAdmissionRequest,type TaskWorkerPlan } from "./taskAdmission.js";
import { TaskDispatch } from "./taskDispatch.js";
import { taskModelAdapter,taskModelPayload,type TaskPayloadIdentity } from "./taskModelAdapter.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

const direct="Only synthetic direct request",digest=createHash("sha256").update(direct).digest("hex"),ref={kind:"direct_request" as const,id:"fixture",digest};
const claude:Destination={model:"claude",place:{at:"provider",name:"Claude"}},codex:Destination={model:"codex",place:{at:"provider",name:"Codex"}},ollama:Destination={model:"ollama/small",place:{at:"here"}};
const budget={maxTokens:100,maxCostMicros:1000}, cap={maxTokens:300,maxCostMicros:3000};
const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref],budget:{...budget}});
const child=(id:string,destination:Destination):TaskWorkerPlan=>({id,role:"fixture",instruction:`Synthetic ${id} instruction`,dependsOn:[],deadlineMs:10_000,...route(destination)});
let dir:string,bin:string,db:OneDb,admissions:TaskAdmissions,dispatch:TaskDispatch;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"solum-task-model-fixture-"));bin=join(dir,"bin");mkdirSync(bin);db=new OneDb({workspaceDir:join(dir,"workspace")});admissions=new TaskAdmissions(db);dispatch=new TaskDispatch(db);vi.stubEnv("PATH",bin);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");});
afterEach(()=>{vi.unstubAllEnvs();db.close();rmSync(dir,{recursive:true,force:true, maxRetries: 10});});
const authority=():TaskAdmissionAuthority=>({provenance:"user_direct",workspace:workspaceKey(db),policyRevision:"v1",localOnly:false,recipients:[claude,codex,ollama].map(destination=>({destination,inputs:[ref]})),maxWorkers:2,maxConcurrent:2,budget:{...cap}});
const request=(workers=[child("a",claude),child("b",codex)]):TaskAdmissionRequest=>({submissionId:ref.id,title:"Synthetic Task",request:direct,plan:{main:route(claude),workers,maxConcurrent:2,budget:{...cap},localOnly:false}});
const install=(name:string,body:string)=>{writeFileSync(join(bin,name),`#!${process.execPath}\nconst fs=require('node:fs'); const input=fs.readFileSync(0,'utf8'); const system=fs.existsSync('instructions.txt')?fs.readFileSync('instructions.txt','utf8'):''; const log=${JSON.stringify(join(dir,name+".json"))}; fs.writeFileSync(log,JSON.stringify({args:process.argv.slice(2),input,system,retries:process.env.CLAUDE_CODE_MAX_RETRIES})); ${body}`);runnable(join(bin,name));};
const read=(name:string)=>JSON.parse(readFileSync(join(dir,name+".json"),"utf8"));
const output=(body:unknown)=>`console.log(${JSON.stringify(JSON.stringify(body))})`;
const claudeAnswer={type:"result",is_error:false,result:"Synthetic A",usage:{input_tokens:10,output_tokens:2},total_cost_usd:0.000025};
const codexAnswer=`${output({type:"item.completed",item:{type:"agent_message",text:"Synthetic B"}})};${output({type:"turn.completed",usage:{input_tokens:12,output_tokens:3}})}`;
const grant=(runId:string,workerIds:string[])=>new Set(workerIds.map(id=>taskModelPayload(db,runId,id).digest));

describe("trusted worker CLI adapter with isolated fake executables",()=>{
 it("runs distinct approved fake CLI routes concurrently; forwards only exact payload and records sent/usage receipts",async()=>{
  updateSettings(db,{models:{tierModels:{claude:{standard:"synthetic-claude-tier"},codex:{standard:"synthetic-codex-tier"}}}});
  const approved=authority(),run=admissions.admit(request(),approved),allowed=grant(run.id,["a","b"]);
  // Each fake process waits for the other process's fixture marker: sequential dispatch would fail rather than pass.
  const overlap=(other:string,body:string)=>`const begin=Date.now();const interval=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,other+".json"))})){clearInterval(interval);${body}}else if(Date.now()-begin>6000){clearInterval(interval);process.exitCode=9;}},20);`;
  install("claude",overlap("codex",output(claudeAnswer)));install("codex",overlap("claude",codexAnswer));
  const permit=vi.fn((payload:TaskPayloadIdentity)=>allowed.has(payload.digest));
  const adapter=taskModelAdapter(db,run.id,{acceptsSoftBudget:true,permits:permit});
  const final=await dispatch.drive(run.id,()=>approved,adapter);
  expect(final.workers.map(x=>[x.state,x.result,x.usage])).toEqual([["succeeded","Synthetic A",{tokens:12,costMicros:25}],["succeeded","Synthetic B",{tokens:15}]]);
  expect(permit).toHaveBeenCalledTimes(4);
  const ca=read("claude"),co=read("codex");expect(ca.retries).toBe("0");
  expect(ca.input).toBe(taskModelPayload(db,run.id,"a").prompt);expect(ca.system).toBe(taskModelPayload(db,run.id,"a").system);
  expect(co.input).toBe(taskModelPayload(db,run.id,"b").system+"\n\n"+taskModelPayload(db,run.id,"b").prompt);
  expect(ca.args).not.toContain("synthetic-claude-tier");expect(co.args).not.toContain("synthetic-codex-tier");
  expect(ca.args).toContain("--tools");expect(co.args).toContain('web_search="disabled"');
  expect(new SentLog(db).list({usedFor:"agent_task"}).entries.map(x=>[x.name,x.status,x.web]).sort()).toEqual([["claude","ok",false],["codex","ok",false]]);
  expect(new UsageLog(db).list().map(x=>[x.model,x.inputTokens,x.outputTokens]).sort()).toEqual([["claude",10,2],["codex",12,3]]);
 });
 it("refuses a payload whose grant changes at the final check without starting the executable",async()=>{
  const approved=authority(),run=admissions.admit(request([child("a",claude)]),approved);install("claude",output(claudeAnswer));
  const permit=vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const final=await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{acceptsSoftBudget:true,permits:permit}));
  expect(final.workers[0]).toMatchObject({state:"held",reason:"unsent",uncertain:false});expect(existsSync(join(dir,"claude.json"))).toBe(false);expect(new SentLog(db).list({usedFor:"agent_task"}).entries).toEqual([]);
 });
 it("preserves actual shared runner proof of unsent versus ambiguous receipt without Solum retry",async()=>{
  const approved=authority(),run=admissions.admit(request(),approved);const allowed=grant(run.id,["a","b"]);
  install("claude",output({type:"result",is_error:true,result:"API Error: Unable to connect to API (ENOTFOUND)"}));
  install("codex",output({type:"turn.failed",error:{message:"API Error: Unable to connect to API (ENOTFOUND)"}}));
  const adapter=taskModelAdapter(db,run.id,{acceptsSoftBudget:true,permits:p=>allowed.has(p.digest)}),final=await dispatch.drive(run.id,()=>approved,adapter);
  expect(final.workers.map(x=>[x.state,x.uncertain])).toEqual([["held",false],["held",true]]);
  expect(new SentLog(db).list({usedFor:"agent_task"}).entries.map(x=>[x.name,x.status]).sort()).toEqual([["claude","unsent"],["codex","error"]]);
  const before=read("claude");await dispatch.drive(run.id,()=>approved,adapter);expect(read("claude")).toEqual(before);
 });
 it("does not route an unsupported local destination or unapproved data reference through a CLI",async()=>{
  const approved=authority(),local=request([child("a",ollama)]),run=admissions.admit(local,approved);install("claude",output(claudeAnswer));
  const result=await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{acceptsSoftBudget:true,permits:()=>true}));
  expect(result.workers[0]).toMatchObject({state:"held",reason:"unsent",uncertain:false});expect(existsSync(join(dir,"claude.json"))).toBe(false);
 });
 it("refuses an approved record reference until a scoped input resolver is implemented",async()=>{
  const approved=authority(),spec=request([child("a",claude)]),recordRef={kind:"record" as const,id:"fixture-record",digest:createHash("sha256").update("fixture").digest("hex")};
  spec.plan.workers[0]!.inputs=[recordRef];approved.recipients.find(grant=>grant.destination.model==="claude")!.inputs.push(recordRef);
  const run=admissions.admit(spec,approved);install("claude",output(claudeAnswer));
  expect((await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{acceptsSoftBudget:true,permits:()=>true}))).workers[0]).toMatchObject({state:"held",reason:"unsent",uncertain:false});
  expect(existsSync(join(dir,"claude.json"))).toBe(false);
 });
 it("does not start a CLI without explicit acceptance of soft provider bounds",async()=>{
  const approved=authority(),run=admissions.admit(request([child("a",claude)]),approved);install("claude",output(claudeAnswer));
  expect((await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{acceptsSoftBudget:false,permits:()=>true}))).workers[0]).toMatchObject({state:"held",reason:"unsent",uncertain:false});
  expect(existsSync(join(dir,"claude.json"))).toBe(false);
 });
});
