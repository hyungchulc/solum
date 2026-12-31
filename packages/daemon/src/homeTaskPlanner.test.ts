import { createHash,randomBytes } from "node:crypto";
import { existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { updateSettings,Conversations,Harness } from "@solum/core";
import { createSolumContext,createSolumServer,type SolumContext } from "./app.js";
import { managedHttpVerifier,MANAGED_NONCE_HEADER,MANAGED_HTTP_HEADER } from "./managedLaunch.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir:string,bin:string,ctx:SolumContext,server:http.Server,port:number,token:string;
const logs=()=>existsSync(join(dir,"prompts.jsonl"))?readFileSync(join(dir,"prompts.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line)):[];
const count=()=>Number(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions").get()!.n);
const decisions=()=>logs().filter(item=>item.offer?.tool==="plan_task");
const install=()=>{
  writeFileSync(join(bin,"claude"),`#!${process.execPath}
if(process.argv.includes("--help")){console.log("--model <model>  Model alias 'sonnet'\\n--effort <level>  low medium high xhigh max");process.exit(0);}
const fs=require("node:fs"),text=fs.readFileSync(0,"utf8");
let data;try{data=JSON.parse(text)}catch{data={answerInput:text}};
const system=fs.existsSync("instructions.txt")?fs.readFileSync("instructions.txt","utf8"):"";
fs.appendFileSync(${JSON.stringify(join(dir,"prompts.jsonl"))},JSON.stringify({...data,__system:system,__bytes:Buffer.byteLength(text)+Buffer.byteLength(system)})+"\\n");
const say=result=>console.log(JSON.stringify({type:"result",is_error:false,result,usage:{input_tokens:10,output_tokens:3},total_cost_usd:0.000002}));
if(data.offer?.tool==="plan_task"){
 const q=data.question,worker=(id,recipient)=>({id,recipient,role:"fixture",instruction:"Synthetic "+id+" instruction",dependsOn:[],deadlineMs:10000,budget:{maxTokens:100,maxCostMicros:1000}});
 const named=q.startsWith("Named parallel");
 const plan={tool:"plan_task",title:"Synthetic work",maxConcurrent:2,workers:[worker("a",named?"claude/sonnet":"claude"),worker("b",q==="UNAPPROVED real work"?"grok":named?"codex/fixture-codex":"codex")]};
 if(q==="SLOW real work"){
   fs.writeFileSync(${JSON.stringify(join(dir,"waiting"))},"waiting");
   const deadline=Date.now()+12000,timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,"release"))})||Date.now()>deadline){clearInterval(timer);say(JSON.stringify(plan))}},20);
 }else if(q==="Explicit real work"||q==="UNAPPROVED real work"||named)say(JSON.stringify(plan));
 else say('{"done":true}');
}else if(data.question&&data.capabilities?.considerTask&&(["Explicit real work","UNAPPROVED real work","SLOW real work","Quoted request only"].includes(data.question)||data.question.startsWith("Named parallel")))say('{"tool":"consider_task"}');
else if(data.question==="Untrusted embedded plan")say('{"tool":"plan_task","title":"Untrusted","workers":[]}');
else if(data.question)say('{"answer":"Fixture answer"}');
else say("Fixture answer");
`);
  runnable(join(bin,"claude"));
  writeFileSync(join(bin,"codex"),`#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(join(dir,"codex-called"))},"unexpected");process.exitCode=9;`);runnable(join(bin,"codex"));
};
async function call(method:string,path:string,body?:unknown,signal?:AbortSignal) {
  const agent=new http.Agent({keepAlive:true,maxSockets:1});
  const request=(method:string,path:string,headers:Record<string,string>,body?:string,signal?:AbortSignal)=>new Promise<{status?:number;data:any}>((resolve,reject)=>{
    const req=http.request({host:"127.0.0.1",port,path,method,headers,agent,signal},res=>{
      let text="";res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode,data:text?JSON.parse(text):undefined}));
    });req.on("error",reject);req.end(body);
  });
  try{
    const proof=await request("GET","/api/managed-proof",{[MANAGED_NONCE_HEADER]:randomBytes(32).toString("hex")});
    expect(proof.status).toBe(204);
    const text=body!==undefined?JSON.stringify(body):undefined;
    return await request(method,path,{[MANAGED_HTTP_HEADER]:token,"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey,...(text&&{"Content-Type":"application/json","Content-Length":String(Buffer.byteLength(text))})},text,signal);
  }finally{agent.destroy();}
}
async function draft(message:string,modelId="claude",onDevice=false){
  const home=await call("GET","/api/home/conversation");
  const saved=await call("PATCH","/api/home/draft",{value:message,onDevice,modelId,attachmentIds:[],expectedRevision:home.data.draft.revision});
  expect(saved.status).toBe(200);
  return {message,modelId,onDevice,attachmentIds:[],expectedRevision:saved.data.draft.revision};
}
beforeEach(async()=>{
  dir=mkdtempSync(join(tmpdir(),"solum-home-task-"));bin=join(dir,"bin");mkdirSync(bin);install();
  vi.stubEnv("PATH",bin);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");
  const codexHome=join(dir,"codex-home");mkdirSync(codexHome);vi.stubEnv("CODEX_HOME",codexHome);
  writeFileSync(join(codexHome,"models_cache.json"),JSON.stringify({models:[{slug:"fixture-codex",visibility:"list",supported_reasoning_levels:[{effort:"low"}],service_tiers:[{id:"fast"}]}]}));
  ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0});
  updateSettings(ctx.db,{models:{providerPriority:["claude","codex"],monthlyBudgetUsd:1},general:{language:"ko"}});
  const challenge=randomBytes(32).toString("hex");
  token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server=createSolumServer(ctx,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  port=(server.address() as import("node:net").AddressInfo).port;
});
afterEach(async()=>{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  await ctx.taskLifecycle?.close();await ctx.mcpServers.close();ctx.db.close();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true, maxRetries: 10});
});
it("explicit direct work becomes one inert Task in canonical chat; ordinary question does not; no worker/data send",async()=>{
  // A historical private string exists in this same canonical conversation, but never reaches the plan_task request.
  new Conversations(ctx.db).add(undefined,{message:"HISTORICAL_PRIVATE_FIXTURE",reply:"Earlier fixture",modelUsed:"claude",onDevice:false,context:[],files:[]});
  const sent=await draft("Explicit real work"),result=await call("POST","/api/home/ask",sent);
  expect(result.status).toBe(200);expect(result.data.reply).toContain("아직 어떤 작업자도 시작하지");
  const receipt=result.data.taskProposal;
  expect(receipt).toMatchObject({title:"Synthetic work",workers:2,state:"admitted",start:"not_started"});
  expect(count()).toBe(1);expect(result.data.tools[0].taskProposal).toEqual(receipt);
  const inspect=await call("GET","/api/task-runs/"+receipt.runId);
  expect(inspect.status).toBe(200);expect(inspect.data.start).toBe("not_started");
  expect(inspect.data.dispatch.workers).toEqual([]);expect(inspect.data.payloads).toHaveLength(2);
  expect(inspect.data.payloads.every((p:{prompt:string})=>p.prompt.includes("Explicit real work")&&!p.prompt.includes("HISTORICAL_PRIVATE_FIXTURE"))).toBe(true);
  expect(decisions()).toHaveLength(1);expect(JSON.stringify(decisions())).not.toContain("HISTORICAL_PRIVATE_FIXTURE");
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
  expect((await call("POST","/api/home/ask",sent)).status).toBe(409);expect(count()).toBe(1);
  const beforeOrdinary=logs().length;
  const ordinary=await call("POST","/api/home/ask",await draft("Ordinary question"));
  expect(logs().length-beforeOrdinary).toBe(1);
  expect(ordinary.status).toBe(200);expect(ordinary.data.reply).toBe("Fixture answer");expect(ordinary.data.taskProposal).toBeUndefined();
  expect(ordinary.data.conversation.id).toBe(result.data.conversation.id);expect(count()).toBe(1);
  const state=await call("GET","/api/home/conversation");expect(state.data.turns[1].tools[0].taskProposal).toEqual(receipt);
});
it("rejects unapproved worker, disabled proposal and local-only turn without Task or worker side effects",async()=>{
  const result=await call("POST","/api/home/ask",await draft("UNAPPROVED real work"));
  expect(result.status).toBe(200);expect(result.data.taskProposal).toBeUndefined();expect(count()).toBe(0);
  updateSettings(ctx.db,{models:{autoTaskProposals:false}});
  const before=decisions().length,disabled=await call("POST","/api/home/ask",await draft("Explicit real work"));
  expect(disabled.status).toBe(200);expect(decisions()).toHaveLength(before);expect(count()).toBe(0);
  updateSettings(ctx.db,{models:{autoTaskProposals:true}});
  const local=await call("POST","/api/home/ask",await draft("Explicit real work","solum-local",true));
  expect(local.status).toBe(200);expect(decisions()).toHaveLength(before);expect(count()).toBe(0);
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
});
it("cancelled direct turn never admits a delayed model decision; old revision cannot retry",async()=>{
  const sent=await draft("SLOW real work");
  const pending=call("POST","/api/home/ask",sent);
  await vi.waitFor(()=>expect(existsSync(join(dir,"waiting"))).toBe(true),{timeout:5000});
  const active=(await call("GET","/api/home/conversation")).data.active;expect(active.id).toBeTruthy();
  expect((await call("POST","/api/home/cancel",{id:active.id})).status).toBe(200);
  writeFileSync(join(dir,"release"),"release");
  await pending;
  expect(count()).toBe(0);expect(existsSync(join(dir,"codex-called"))).toBe(false);
  expect((await call("POST","/api/home/ask",sent)).status).toBe(409);
});
it("off/on during delayed planning cannot revive prior authorization",async()=>{
  const pending=call("POST","/api/home/ask",await draft("SLOW real work"));
  await vi.waitFor(()=>expect(existsSync(join(dir,"waiting"))).toBe(true),{timeout:5000});
  updateSettings(ctx.db,{models:{autoTaskProposals:false}});updateSettings(ctx.db,{models:{autoTaskProposals:true}});
  writeFileSync(join(dir,"release"),"release");
  await pending;
  expect(count()).toBe(0);expect(existsSync(join(dir,"codex-called"))).toBe(false);
});


it("one selected model dispatch answers ordinary and context-dependent turns; only direct-only reconsideration can propose a Task",async()=>{
  const rule=new Harness(ctx.db).save("global","Reply with fixture-specific brevity.");
  new Conversations(ctx.db).add(undefined,{message:"Earlier fact fixture",reply:"Earlier answer fixture",modelUsed:"claude",onDevice:false,context:[],files:[]});
  const before=logs().length, one=await call("POST","/api/home/ask",await draft("Ordinary question"));
  expect(one.status).toBe(200);expect(one.data.reply).toBe("Fixture answer");expect(one.data.rules).toContain(rule.id);
  const first=logs().slice(before);
  expect(first).toHaveLength(1);expect(first[0].question).toBe("Ordinary question");
  expect(JSON.stringify(first[0].earlier)).toContain("Earlier fact fixture");expect(first[0].__system).toContain("Reply with fixture-specific brevity.");
  const nextCount=logs().length, next=await call("POST","/api/home/ask",await draft("What about that earlier answer?"));
  expect(next.status).toBe(200);expect(next.data.reply).toBe("Fixture answer");expect(next.data.conversation.id).toBe(one.data.conversation.id);
  const second=logs().slice(nextCount);expect(second).toHaveLength(1);expect(JSON.stringify(second[0].earlier)).toContain("Earlier answer fixture");
  expect(count()).toBe(0);expect(decisions()).toHaveLength(0);
  // Rich-context response supplies an actual Task-shaped payload instead of the only allowed parameterless marker.
  const forged=await call("POST","/api/home/ask",await draft("Untrusted embedded plan"));
  expect(forged.status).toBe(200);expect(forged.data.taskProposal).toBeUndefined();expect(count()).toBe(0);expect(decisions()).toHaveLength(0);
  const consideration=await call("POST","/api/home/ask",await draft("Quoted request only"));
  expect(consideration.status).toBe(200);expect(consideration.data.taskProposal).toBeUndefined();expect(count()).toBe(0);
  expect(decisions()).toHaveLength(1);expect(decisions()[0].question).toBe("Quoted request only");expect(decisions()[0].earlier).toBeUndefined();
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
  console.log("canonical one-call synthetic",JSON.stringify({ordinaryBytes:first[0].__bytes,followupBytes:second[0].__bytes,ordinaryCalls:first.length,followupCalls:second.length}));
});

/** Replace the planning fake only AFTER the actual Home tool created the inert Task.
 * The independent real processes wait for one another; no model/network is used. */
function installNamedWorkers(mode:"success"|"uncertain"|"cancel"){
  for(const provider of ["claude","codex"] as const){
    const other=provider==="claude"?"codex":"claude",marker=join(dir,provider+"-worker"),otherMarker=join(dir,other+"-worker");
    const response=provider==="claude"?'console.log(JSON.stringify({type:"result",is_error:false,result:"Claude synthetic worker result",usage:{input_tokens:12,output_tokens:3},total_cost_usd:0.000025}));':
      mode==="uncertain"?'console.log(JSON.stringify({type:"turn.failed",error:{message:"Synthetic uncertain failure"}}));process.exitCode=1;':'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Codex synthetic worker result"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:10,output_tokens:2}}));';
    runnable(join(bin,provider),`#!${process.execPath}
if(process.argv.includes("--help")){console.log("--model <model>  Model alias 'sonnet'\\n--effort <level>  low medium high xhigh max");process.exit(0);}
const fs=require("node:fs");const raw=fs.readFileSync(0,"utf8"),system=fs.existsSync("instructions.txt")?fs.readFileSync("instructions.txt","utf8"):"";
fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify({raw,system,args:process.argv.slice(2),at:Date.now()}));
const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(otherMarker)})&&fs.existsSync(${JSON.stringify(join(dir,"workers-release"))})){clearInterval(timer);${response}}},10);
`);
  }
}
async function makeNamedTask(){
  const result=await call("POST","/api/home/ask",await draft("Named parallel real work"));
  expect(result.status).toBe(200);expect(result.data.taskProposal).toBeTruthy();
  const receipt=result.data.taskProposal;
  const inspect=await call("GET","/api/task-runs/"+receipt.runId);
  expect(inspect.status).toBe(200);
  const offered=decisions().at(-1).offer.recipients.map((item:{id:string})=>item.id);
  expect(offered).toEqual(expect.arrayContaining(["claude","claude/sonnet","codex","codex/fixture-codex"]));
  expect(offered).not.toContain("codex/fixture-codex/fast");
  expect(inspect.data.payloads.map((p:{destination:{model:string}})=>p.destination.model)).toEqual(["claude/sonnet","codex/fixture-codex"]);
  expect(inspect.data.workerSummary).toMatchObject({planned:2,notStarted:2,sending:0});
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
  return {id:receipt.runId,inspect:inspect.data,conversationId:result.data.conversation.id,body:{payloadDigests:inspect.data.payloads.map((p:{digest:string})=>p.digest),acceptsSoftBudget:true}};
}
it("runs exact named Claude and Codex workers concurrently through Home's durable Task and records actual result receipts",async()=>{
  const {id,inspect,conversationId,body}=await makeNamedTask();
  installNamedWorkers("success");
  expect((await call("POST","/api/task-runs/"+id+"/start",{...body,acceptsSoftBudget:false})).status).toBe(400);
  expect(existsSync(join(dir,"claude-worker"))).toBe(false);
  const pending=call("POST","/api/task-runs/"+id+"/start",body);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude-worker"))&&existsSync(join(dir,"codex-worker"))).toBe(true),{timeout:5000});
  const live=await call("GET","/api/task-runs/"+id);
  expect(live.data).toMatchObject({start:"running",workerSummary:{planned:2,sending:2,succeeded:0,uncertain:0}});
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
  const ca=JSON.parse(readFileSync(join(dir,"claude-worker"),"utf8")),co=JSON.parse(readFileSync(join(dir,"codex-worker"),"utf8"));
  expect(ca.args).toContain("sonnet");expect(co.args).toContain("fixture-codex");
  expect(ca.raw).toBe(inspect.payloads[0].prompt);expect(ca.system).toBe(inspect.payloads[0].system);
  expect(co.raw).toBe(inspect.payloads[1].system+"\n\n"+inspect.payloads[1].prompt);
  writeFileSync(join(dir,"workers-release"),"go");
  const done=await pending;expect(done.status,JSON.stringify(done.data)).toBe(200);
  expect(done.data).toMatchObject({start:"finished",workerSummary:{planned:2,succeeded:2,sending:0,uncertain:0},dispatch:{workers:[{state:"succeeded",result:"Claude synthetic worker result"},{state:"succeeded",result:"Codex synthetic worker result"}]}});
  expect(ctx.db.sqlite.prepare("SELECT model,reserved_tokens FROM task_api_tokens WHERE run_id=? ORDER BY model").all(id)).toEqual([{model:"claude",reserved_tokens:100},{model:"codex",reserved_tokens:100}]);
  const home=await call("GET","/api/home/conversation");expect(home.data.conversation.id).toBe(conversationId);
  expect(home.data.turns[0].tools[0].taskProposal.runId).toBe(id);
  // Only the workers were approved here, so Solum tells the results itself. See taskAnswers.test.ts.
  await vi.waitFor(async()=>expect((await call("GET","/api/home/conversation")).data.turns.slice(1)).toMatchObject([{message:"",modelUsed:"solum-local",tools:[{taskAnswer:{runId:id,why:"not_approved"}}]}]));
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
},15000);
it("default zero monthly cap permits only exact approved finite named worker plans, while later settings changes still invalidate old approval",async()=>{
  // Missing stored row is the normal product default, not unknown account authority.
  ctx.db.sqlite.prepare("DELETE FROM settings WHERE key='models.monthlyBudgetUsd'").run();
  const {id,inspect,body}=await makeNamedTask();
  expect(inspect.startBlocker).toBeUndefined();
  installNamedWorkers("success");
  expect((await call("POST","/api/task-runs/"+id+"/start",{...body,acceptsSoftBudget:false})).status).toBe(400);
  expect((await call("POST","/api/task-runs/"+id+"/start",{...body,payloadDigests:[]})).status).toBe(409);
  expect(existsSync(join(dir,"claude-worker"))).toBe(false);
  const pending=call("POST","/api/task-runs/"+id+"/start",body);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude-worker"))&&existsSync(join(dir,"codex-worker"))).toBe(true),{timeout:5000});
  writeFileSync(join(dir,"workers-release"),"go");
  const done=await pending;expect(done.status).toBe(200);expect(done.data.workerSummary).toMatchObject({succeeded:2,uncertain:0});
  expect(ctx.db.sqlite.prepare("SELECT reserved_cost FROM task_api_starts WHERE run_id=?").get(id)?.reserved_cost).toBe(inspect.run.plan.budget.maxCostMicros);
  expect(ctx.db.sqlite.prepare("SELECT model,reserved_tokens FROM task_api_tokens WHERE run_id=? ORDER BY model").all(id)).toEqual([{model:"claude",reserved_tokens:100},{model:"codex",reserved_tokens:100}]);
  install();
  const next=await makeNamedTask();
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:1}});
  expect((await call("GET","/api/task-runs/"+next.id)).data).toMatchObject({startBlocker:"policy_changed",payloads:[]});
  expect((await call("POST","/api/task-runs/"+next.id+"/start",next.body)).status).toBe(409);
},15000);
it("a corrupt stored cap is not silently treated as the uncapped default",async()=>{
  for(const [key,value] of [["models.monthlyBudgetUsd","not-json"],["models.monthlyBudgetUsd","-1"],["models.tokenLimits",JSON.stringify({codex:-1})],["usage.resetDayOfMonth","null"]]){
    ctx.db.sqlite.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run(key,value,new Date().toISOString());
    const {id,inspect,body}=await makeNamedTask();
    expect(inspect.startBlocker,key).toBe("budget_configuration_invalid");
    expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
    expect(existsSync(join(dir,"codex-called"))).toBe(false);
    ctx.db.sqlite.prepare("DELETE FROM settings WHERE key=?").run(key);
  }
});
it("a positive monthly cost cap smaller than a micro-dollar remains a cap",async()=>{
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:0.0000001}});
  const {id,inspect,body}=await makeNamedTask();
  expect(inspect.startBlocker).toBe("monthly_budget_insufficient");
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
});
it("named worker failure remains held with durable uncertainty and another exact worker result, never replayed",async()=>{
  const {id,body}=await makeNamedTask();installNamedWorkers("uncertain");
  const pending=call("POST","/api/task-runs/"+id+"/start",body);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude-worker"))&&existsSync(join(dir,"codex-worker"))).toBe(true),{timeout:5000});
  writeFileSync(join(dir,"workers-release"),"go");
  const done=await pending;expect(done.status).toBe(200);
  expect(done.data).toMatchObject({start:"uncertain",workerSummary:{succeeded:1,held:1,uncertain:1},dispatch:{workers:[{state:"succeeded",result:"Claude synthetic worker result"},{state:"held",uncertain:true}]}});
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
},15000);
it("explicit cancel reaches concurrent workers and durable receipt never reports fabricated successful results",async()=>{
  const {id,body}=await makeNamedTask();installNamedWorkers("cancel");
  const pending=call("POST","/api/task-runs/"+id+"/start",body);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude-worker"))&&existsSync(join(dir,"codex-worker"))).toBe(true),{timeout:5000});
  const canceled=await call("POST","/api/task-runs/"+id+"/cancel",{});
  expect(canceled.status).toBe(200);
  await pending;
  const final=await call("GET","/api/task-runs/"+id);
  expect(final.data.run.state).toBe("cancelled");expect(final.data.workerSummary.succeeded).toBe(0);
  expect(final.data.dispatch.workers.every((worker:{state:string;result?:string})=>worker.state!=="succeeded"&&!worker.result)).toBe(true);
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
},15000);

it("accepted Task outlives the requesting view and completes through a fresh authenticated client",async()=>{
  const {id,body,conversationId}=await makeNamedTask();installNamedWorkers("success");
  const controller=new AbortController(),pending=call("POST","/api/task-runs/"+id+"/start",body,controller.signal).catch(()=>undefined);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude-worker"))&&existsSync(join(dir,"codex-worker"))).toBe(true),{timeout:5000});
  controller.abort();await pending;
  expect((await call("GET","/api/task-runs/"+id)).data).toMatchObject({start:"running",workerSummary:{sending:2}});
  const live=await call("GET","/api/activity");
  const workers=live.data.items.filter((item:{taskRunId?:string;kind:string})=>item.taskRunId===id&&item.kind==="task_worker");
  expect(workers).toHaveLength(2);
  for(const worker of workers)expect(worker).toMatchObject({taskRecordId:expect.any(String),actuallyStarted:true,status:"running",taskPhase:"sending"});
  writeFileSync(join(dir,"workers-release"),"go");
  await vi.waitFor(async()=>expect((await call("GET","/api/task-runs/"+id)).data).toMatchObject({start:"finished",workerSummary:{succeeded:2,uncertain:0}}),{timeout:5000});
  expect((await call("GET","/api/home/conversation")).data.conversation.id).toBe(conversationId);
  const recent=(await call("GET","/api/activity")).data.recent.filter((item:{taskRunId?:string;kind:string})=>item.taskRunId===id&&item.kind==="task_worker");
  expect(recent).toHaveLength(2);
  expect(recent.every((item:{status:string;actuallyStarted?:boolean})=>item.status==="done"&&item.actuallyStarted)).toBe(true);
  // One row for the whole Task, and nothing for the chat that began it.
  const finished=await call("GET","/api/activity/finished");
  expect(finished.data.items.filter((item:{kind:string})=>item.kind!=="job")).toMatchObject([{kind:"task",taskRunId:id,status:"done"}]);
  expect((await call("GET","/api/activity/finished?before="+encodeURIComponent(finished.data.items.at(-1).startedAt))).data.items).toEqual([]);
  for(const wrong of ["before=yesterday","after=1"])expect((await call("GET","/api/activity/finished?"+wrong)).status).toBe(400);
},15000);

it("named worker reservation cannot bypass the base provider token cap",async()=>{
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:0,tokenLimits:{codex:99}}});
  const {id,inspect,body}=await makeNamedTask();
  expect(inspect.startBlocker).toBe("token_budget_insufficient");
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM task_api_starts WHERE run_id=?").get(id)?.n).toBe(0);
});
