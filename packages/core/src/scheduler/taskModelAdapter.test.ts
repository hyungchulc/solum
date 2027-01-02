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
const claude:Destination={model:"claude",place:{at:"provider",name:"Claude"}},codex:Destination={model:"codex",place:{at:"provider",name:"Codex"}},elsewhere:Destination={model:"ollama/small",place:{at:"provider",name:"Ollama"}};
const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref]});
const child=(id:string,destination:Destination):TaskWorkerPlan=>({id,role:"fixture",instruction:`Synthetic ${id} instruction`,dependsOn:[],deadlineMs:10_000,...route(destination)});
let dir:string,bin:string,db:OneDb,admissions:TaskAdmissions,dispatch:TaskDispatch;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"solum-task-model-fixture-"));bin=join(dir,"bin");mkdirSync(bin);db=new OneDb({workspaceDir:join(dir,"workspace")});admissions=new TaskAdmissions(db);dispatch=new TaskDispatch(db);vi.stubEnv("PATH",bin);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");});
afterEach(()=>{vi.unstubAllEnvs();db.close();rmSync(dir,{recursive:true,force:true, maxRetries: 10});});
const authority=():TaskAdmissionAuthority=>({provenance:"user_direct",workspace:workspaceKey(db),policyRevision:"v1",localOnly:false,recipients:[claude,codex,elsewhere].map(destination=>({destination,inputs:[ref]})),maxWorkers:2,maxConcurrent:2});
const request=(workers=[child("a",claude),child("b",codex)]):TaskAdmissionRequest=>({submissionId:ref.id,title:"Synthetic Task",request:direct,plan:{main:route(claude),workers,maxConcurrent:2,localOnly:false}});
const install=(name:string,body:string)=>{writeFileSync(join(bin,name),`#!${process.execPath}\nconst fs=require('node:fs'); const input=fs.readFileSync(0,'utf8'); const system=fs.existsSync('instructions.txt')?fs.readFileSync('instructions.txt','utf8'):''; const log=${JSON.stringify(join(dir,name+".json"))}; fs.writeFileSync(log,JSON.stringify({args:process.argv.slice(2),input,system,retries:process.env.CLAUDE_CODE_MAX_RETRIES})); ${body}`);runnable(join(bin,name));};
const read=(name:string)=>JSON.parse(readFileSync(join(dir,name+".json"),"utf8"));
const output=(body:unknown)=>`console.log(${JSON.stringify(JSON.stringify(body))})`;
const claudeAnswer={type:"result",is_error:false,result:"Synthetic A",usage:{input_tokens:10,output_tokens:2},total_cost_usd:0.000025};
const codexAnswer=`${output({type:"item.completed",item:{type:"agent_message",text:"Synthetic B"}})};${output({type:"turn.completed",usage:{input_tokens:12,output_tokens:3}})}`;
const grant=(runId:string,workerIds:string[])=>new Set(workerIds.map(id=>taskModelPayload(db,runId,id).digest));

describe("trusted worker CLI adapter with isolated fake executables",()=>{
 it("runs distinct approved fake CLI routes concurrently; forwards only exact payload and records sent/usage receipts",async()=>{
  updateSettings(db,{privacy:{homeWebSearch:false},models:{tierModels:{claude:{standard:"synthetic-claude-tier"},codex:{standard:"synthetic-codex-tier"}}}});
  const approved=authority(),run=admissions.admit(request(),approved),allowed=grant(run.id,["a","b"]);
  // Each fake process waits for the other process's fixture marker: sequential dispatch would fail rather than pass.
  const overlap=(other:string,body:string)=>`const begin=Date.now();const interval=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,other+".json"))})){clearInterval(interval);${body}}else if(Date.now()-begin>6000){clearInterval(interval);process.exitCode=9;}},20);`;
  install("claude",overlap("codex",output(claudeAnswer)));install("codex",overlap("claude",codexAnswer));
  const permit=vi.fn((payload:TaskPayloadIdentity)=>allowed.has(payload.digest));
  const adapter=taskModelAdapter(db,run.id,{permits:permit});
  const final=await dispatch.drive(run.id,()=>approved,adapter);
  expect(final.workers.map(x=>[x.state,x.result,x.usage])).toEqual([["succeeded","Synthetic A",{tokens:12,costMicros:25}],["succeeded","Synthetic B",{tokens:15}]]);
  expect(permit).toHaveBeenCalledTimes(4);
  const ca=read("claude"),co=read("codex");expect(ca.retries).toBe("0");
  const now=/\nNow: \w+day, [\d-]+, [\d:]+ \(.+\)/,a=taskModelPayload(db,run.id,"a"),b=taskModelPayload(db,run.id,"b");
  expect(ca.input).toBe(a.prompt);expect(ca.system).toMatch(now);expect(ca.system.replace(now,"")).toBe(a.system);expect(a.system).toContain("You cannot browse");
  expect(co.input.replace(now,"")).toBe(b.system+"\n\n"+b.prompt);
  expect(ca.args).not.toContain("synthetic-claude-tier");expect(co.args).not.toContain("synthetic-codex-tier");
  expect(ca.args).toContain("--tools");expect(co.args).toContain('web_search="disabled"');
  expect(new SentLog(db).list({usedFor:"agent_task"}).entries.map(x=>[x.name,x.status,x.web]).sort()).toEqual([["claude","ok",false],["codex","ok",false]]);
  expect(new UsageLog(db).list().map(x=>[x.model,x.inputTokens,x.outputTokens]).sort()).toEqual([["claude",10,2],["codex",12,3]]);
 });
 it("looks things up with the program's own search while the user lets Home use the web, and keeps the sources",async()=>{
  const approved=authority(),run=admissions.admit(request(),approved),allowed=grant(run.id,["a","b"]),found="It costs 120 euros. [City museum](https://museum.example/prices)";
  const use=(name:string,input:object)=>output({type:"assistant",message:{content:[{type:"tool_use",name,input}]}});
  install("claude",[use("WebSearch",{query:"museum prices"}),use("WebFetch",{url:"https://museum.example/prices"}),output({...claudeAnswer,result:found})].join(";"));
  install("codex",`${output({type:"item.completed",item:{type:"web_search",query:"museum hours"}})};${codexAnswer}`);
  const final=await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{permits:({digest})=>allowed.has(digest)}));
  expect(final.workers.map(({state,result})=>[state,result])).toEqual([["succeeded",found],["succeeded","Synthetic B"]]);
  const ca=read("claude"),co=read("codex");
  expect(ca.args[ca.args.indexOf("--tools")+1]).toBe("WebSearch,WebFetch");expect(ca.args.slice(-2)).toEqual(["--allowedTools","WebSearch,WebFetch"]);
  expect(co.args).toContain('web_search="live"');
  for(const said of [ca.system,co.input])expect(said).toMatch(/You can search the web and open public pages[^]*put a Markdown link[^]*never the name of a private person/);
  expect(new SentLog(db).list({usedFor:"agent_task"}).entries.map(({name,web,searched})=>[name,web,searched]).sort()).toEqual([["claude",true,["museum prices","https://museum.example/prices"]],["codex",true,["museum hours"]]]);
 });
 it("keeps nothing of a worker that did something else than look things up",async()=>{
  const approved=authority(),run=admissions.admit(request([child("a",claude)]),approved);
  install("claude",`${output({type:"assistant",message:{content:[{type:"tool_use",name:"Bash",input:{command:"id"}}]}})};${output(claudeAnswer)}`);
  const final=await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{permits:()=>true}));
  expect(final.workers[0]).toMatchObject({state:"failed"});expect(final.workers[0]!.result).toBeUndefined();
 });
 it("refuses a payload whose grant changes at the final check without starting the executable",async()=>{
  const approved=authority(),run=admissions.admit(request([child("a",claude)]),approved);install("claude",output(claudeAnswer));
  const permit=vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const final=await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{permits:permit}));
  expect(final.workers[0]).toMatchObject({state:"held",reason:"unsent"});expect(existsSync(join(dir,"claude.json"))).toBe(false);expect(new SentLog(db).list({usedFor:"agent_task"}).entries).toEqual([]);
 });
 it("preserves actual shared runner proof of unsent versus ambiguous receipt without Solum retry",async()=>{
  const approved=authority(),run=admissions.admit(request(),approved);const allowed=grant(run.id,["a","b"]);
  install("claude",output({type:"result",is_error:true,result:"API Error: Unable to connect to API (ENOTFOUND)"}));
  install("codex",output({type:"turn.failed",error:{message:"API Error: Unable to connect to API (ENOTFOUND)"}}));
  const adapter=taskModelAdapter(db,run.id,{permits:p=>allowed.has(p.digest)}),final=await dispatch.drive(run.id,()=>approved,adapter);
  expect(final.workers.map(x=>[x.state,x.reason])).toEqual([["held","unsent"],["failed","no_answer"]]);
  expect(new SentLog(db).list({usedFor:"agent_task"}).entries.map(x=>[x.name,x.status]).sort()).toEqual([["claude","unsent"],["codex","error"]]);
  const before=read("claude");await dispatch.drive(run.id,()=>approved,adapter);expect(read("claude")).toEqual(before);
 });
 it("does not route an unsupported destination or unapproved data reference through a CLI",async()=>{
  const approved=authority(),local=request([child("a",elsewhere)]),run=admissions.admit(local,approved);install("claude",output(claudeAnswer));
  const result=await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{permits:()=>true}));
  expect(result.workers[0]).toMatchObject({state:"held",reason:"unsent"});expect(existsSync(join(dir,"claude.json"))).toBe(false);
 });
 it("refuses an approved record reference until a scoped input resolver is implemented",async()=>{
  const approved=authority(),spec=request([child("a",claude)]),recordRef={kind:"record" as const,id:"fixture-record",digest:createHash("sha256").update("fixture").digest("hex")};
  spec.plan.workers[0]!.inputs=[recordRef];approved.recipients.find(grant=>grant.destination.model==="claude")!.inputs.push(recordRef);
  const run=admissions.admit(spec,approved);install("claude",output(claudeAnswer));
  expect((await dispatch.drive(run.id,()=>approved,taskModelAdapter(db,run.id,{permits:()=>true}))).workers[0]).toMatchObject({state:"held",reason:"unsent"});
  expect(existsSync(join(dir,"claude.json"))).toBe(false);
 });
});
