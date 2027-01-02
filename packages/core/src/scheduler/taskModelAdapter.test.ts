import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { setPartOf } from "../db/recordLinks.js";
import { setProjectRules } from "../profiles/projectRules.js";
import { updateSettings } from "../settings/settings.js";
import { SentLog } from "../models/sentLog.js";
import { UsageLog } from "../models/usage.js";
import type { Destination } from "../models/providers.js";
import { TaskAdmissions,type TaskAdmissionRequest,type TaskWorkerPlan } from "./taskAdmission.js";
import { TaskDispatch } from "./taskDispatch.js";
import { taskModelAdapter,taskWorkerRequest } from "./taskModelAdapter.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

const direct="Only synthetic direct request",ref={kind:"direct_request" as const,id:"fixture"},always=()=>true;
const claude:Destination={model:"claude",place:{at:"provider",name:"Claude"}},codex:Destination={model:"codex",place:{at:"provider",name:"Codex"}},elsewhere:Destination={model:"ollama/small",place:{at:"provider",name:"Ollama"}};
const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref]});
const child=(id:string,destination:Destination):TaskWorkerPlan=>({id,role:"fixture",instruction:`Synthetic ${id} instruction`,dependsOn:[],deadlineMs:10_000,...route(destination)});
let dir:string,bin:string,db:OneDb,admissions:TaskAdmissions,dispatch:TaskDispatch;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"solum-task-model-fixture-"));bin=join(dir,"bin");mkdirSync(bin);db=new OneDb({workspaceDir:join(dir,"workspace")});admissions=new TaskAdmissions(db);dispatch=new TaskDispatch(db);vi.stubEnv("PATH",bin);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");});
afterEach(()=>{vi.unstubAllEnvs();db.close();rmSync(dir,{recursive:true,force:true, maxRetries: 10});});
const request=(workers=[child("a",claude),child("b",codex)]):TaskAdmissionRequest=>({submissionId:ref.id,title:"Synthetic Task",request:direct,plan:{main:route(claude),workers,maxConcurrent:2,localOnly:false}});
const install=(name:string,body:string)=>{writeFileSync(join(bin,name),`#!${process.execPath}\nconst fs=require('node:fs'); const input=fs.readFileSync(0,'utf8'); const system=fs.existsSync('instructions.txt')?fs.readFileSync('instructions.txt','utf8'):''; const log=${JSON.stringify(join(dir,name+".json"))}; fs.writeFileSync(log,JSON.stringify({args:process.argv.slice(2),input,system,retries:process.env.CLAUDE_CODE_MAX_RETRIES})); ${body}`);runnable(join(bin,name));};
const read=(name:string)=>JSON.parse(readFileSync(join(dir,name+".json"),"utf8"));
const output=(body:unknown)=>`console.log(${JSON.stringify(JSON.stringify(body))})`;
const claudeAnswer={type:"result",is_error:false,result:"Synthetic A",usage:{input_tokens:10,output_tokens:2},total_cost_usd:0.000025};
const codexAnswer=`${output({type:"item.completed",item:{type:"agent_message",text:"Synthetic B"}})};${output({type:"turn.completed",usage:{input_tokens:12,output_tokens:3}})}`;

describe("trusted worker CLI adapter with isolated fake executables",()=>{
 it("runs distinct fake CLI routes concurrently; forwards only its instruction and the message, and records sent/usage receipts",async()=>{
  updateSettings(db,{privacy:{homeWebSearch:false},models:{tierModels:{claude:{standard:"synthetic-claude-tier"},codex:{standard:"synthetic-codex-tier"}}}});
  const run=admissions.admit(request());
  // Each fake process waits for the other process's fixture marker: sequential dispatch would fail rather than pass.
  const overlap=(other:string,body:string)=>`const begin=Date.now();const interval=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,other+".json"))})){clearInterval(interval);${body}}else if(Date.now()-begin>6000){clearInterval(interval);process.exitCode=9;}},20);`;
  install("claude",overlap("codex",output(claudeAnswer)));install("codex",overlap("claude",codexAnswer));
  const final=await dispatch.drive(run.id,always,taskModelAdapter(db,run.id));
  expect(final.workers.map(x=>[x.state,x.result,x.usage])).toEqual([["succeeded","Synthetic A",{tokens:12,costMicros:25}],["succeeded","Synthetic B",{tokens:15}]]);
  const ca=read("claude"),co=read("codex");expect(ca.retries).toBe("0");
  const now=/\nNow: \w+day, [\d-]+, [\d:]+ \(.+\)/,[a,b]=["a","b"].map(id=>taskWorkerRequest(db,run,id));
  expect(JSON.parse(a!.prompt)).toEqual({instruction:"Synthetic a instruction",inputs:[{kind:"direct_request",text:direct}]});
  expect(ca.input).toBe(a!.prompt);expect(ca.system).toMatch(now);expect(ca.system.replace(now,"")).toBe(a!.system);expect(a!.system).toContain("You cannot browse");
  expect(co.input.replace(now,"")).toBe(b!.system+"\n\n"+b!.prompt);
  expect(ca.args).not.toContain("synthetic-claude-tier");expect(co.args).not.toContain("synthetic-codex-tier");
  expect(ca.args).toContain("--tools");expect(co.args).toContain('web_search="disabled"');
  expect(new SentLog(db).list({usedFor:"agent_task"}).entries.map(x=>[x.name,x.status,x.web]).sort()).toEqual([["claude","ok",false],["codex","ok",false]]);
  expect(new UsageLog(db).list().map(x=>[x.model,x.inputTokens,x.outputTokens]).sort()).toEqual([["claude",10,2],["codex",12,3]]);
 });
 it("looks things up with the program's own search while the user lets Home use the web, and keeps the sources",async()=>{
  const run=admissions.admit(request()),found="It costs 120 euros. [City museum](https://museum.example/prices)";
  const use=(name:string,input:object)=>output({type:"assistant",message:{content:[{type:"tool_use",name,input}]}});
  install("claude",[use("WebSearch",{query:"museum prices"}),use("WebFetch",{url:"https://museum.example/prices"}),output({...claudeAnswer,result:found})].join(";"));
  install("codex",`${output({type:"item.completed",item:{type:"web_search",query:"museum hours"}})};${codexAnswer}`);
  const final=await dispatch.drive(run.id,always,taskModelAdapter(db,run.id));
  expect(final.workers.map(({state,result})=>[state,result])).toEqual([["succeeded",found],["succeeded","Synthetic B"]]);
  const ca=read("claude"),co=read("codex");
  expect(ca.args[ca.args.indexOf("--tools")+1]).toBe("WebSearch,WebFetch");expect(ca.args.slice(-2)).toEqual(["--allowedTools","WebSearch,WebFetch"]);
  expect(co.args).toContain('web_search="live"');
  for(const said of [ca.system,co.input])expect(said).toMatch(/You can search the web and open public pages[^]*put a Markdown link[^]*never the name of a private person/);
  expect(new SentLog(db).list({usedFor:"agent_task"}).entries.map(({name,web,searched})=>[name,web,searched]).sort()).toEqual([["claude",true,["museum prices","https://museum.example/prices"]],["codex",true,["museum hours"]]]);
 });
 it("takes the line that says a task of the user is done off the result, and keeps that it was there",async()=>{
  const record=db.createRecord({type:"task",title:"Sum up",body:"The two reports",provenance:"user_direct"}),inputs=[{kind:"record" as const,id:record.id}];
  const ask=async(result:string)=>{
   install("claude",output({...claudeAnswer,result}));
   const run=admissions.admitOwn(record.id,{main:{...route(claude),inputs},workers:[{...child("a",claude),inputs}],maxConcurrent:1,localOnly:false});
   const final=await dispatch.drive(run.id,always,taskModelAdapter(db,run.id));
   return [final.workers[0]!.result,db.sqlite.prepare("SELECT complete FROM task_dispatch_workers WHERE run_id=?").get(run.id)!.complete];
  };
  expect(await ask("두 보고서의 요약\n마지막 줄\n\n**TASK DONE**\n")).toEqual(["두 보고서의 요약\n마지막 줄",1]);
  expect(read("claude").system).toContain("TASK DONE");
  const left="Is this TASK DONE? No:\n\nCall them first.";
  expect(await ask(left)).toEqual([left,0]);
  const run=admissions.admit(request([child("a",claude)]));
  expect(taskWorkerRequest(db,run,"a").system).not.toContain("TASK DONE");
 });
 it("keeps nothing of a worker that did something else than look things up",async()=>{
  const run=admissions.admit(request([child("a",claude)]));
  install("claude",`${output({type:"assistant",message:{content:[{type:"tool_use",name:"Bash",input:{command:"id"}}]}})};${output(claudeAnswer)}`);
  const final=await dispatch.drive(run.id,always,taskModelAdapter(db,run.id));
  expect(final.workers[0]).toMatchObject({state:"failed"});expect(final.workers[0]!.result).toBeUndefined();
 });
 it("starts no program for a project that has come to forbid it, or once the run may not go on",async()=>{
  install("claude",output(claudeAnswer));
  const project=db.createRecord({type:"project",title:"Tower",provenance:"user_direct"}).id,run=admissions.admit(request([child("a",claude)]));
  setPartOf(db,run.recordId,project,true);setProjectRules(db,project,{privateMode:false,programs:["codex"]});
  expect((await dispatch.drive(run.id,always,taskModelAdapter(db,run.id))).workers[0]).toMatchObject({state:"held",reason:"unsent"});
  const spec=request([child("a",claude)]);spec.submissionId="next";for(const route of [spec.plan.main,...spec.plan.workers])route.inputs=[{...ref,id:"next"}];
  const next=admissions.admit(spec);let asked=0;
  expect((await dispatch.drive(next.id,()=>++asked===1,taskModelAdapter(db,next.id))).workers[0]).toMatchObject({state:"held",reason:"policy_changed"});
  expect(existsSync(join(dir,"claude.json"))).toBe(false);expect(new SentLog(db).list({usedFor:"agent_task"}).entries).toEqual([]);
 });
 it("preserves actual shared runner proof of unsent versus ambiguous receipt without Solum retry",async()=>{
  const run=admissions.admit(request());
  install("claude",output({type:"result",is_error:true,result:"API Error: Unable to connect to API (ENOTFOUND)"}));
  install("codex",output({type:"turn.failed",error:{message:"API Error: Unable to connect to API (ENOTFOUND)"}}));
  const adapter=taskModelAdapter(db,run.id),final=await dispatch.drive(run.id,always,adapter);
  expect(final.workers.map(x=>[x.state,x.reason])).toEqual([["held","unsent"],["failed","no_answer"]]);
  expect(new SentLog(db).list({usedFor:"agent_task"}).entries.map(x=>[x.name,x.status]).sort()).toEqual([["claude","unsent"],["codex","error"]]);
  const before=read("claude");await dispatch.drive(run.id,always,adapter);expect(read("claude")).toEqual(before);
 });
 it("does not route an unsupported destination or another record through a CLI",async()=>{
  install("claude",output(claudeAnswer));const others=request([child("a",claude)]);others.submissionId="others";others.plan.main.inputs=[];others.plan.workers[0]!.inputs=[{kind:"record",id:"fixture-record"}];
  for(const spec of [request([child("a",elsewhere)]),others]){
    const run=admissions.admit(spec);
    expect((await dispatch.drive(run.id,always,taskModelAdapter(db,run.id))).workers[0]).toMatchObject({state:"held",reason:"unsent"});
  }
  expect(existsSync(join(dir,"claude.json"))).toBe(false);
 });
});
