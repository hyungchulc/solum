import { createHash,randomBytes } from "node:crypto";
import { chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { updateSettings,Conversations } from "@solum/core";
import { createSolumContext,createSolumServer,type SolumContext } from "./app.js";
import { managedHttpVerifier,MANAGED_NONCE_HEADER,MANAGED_HTTP_HEADER } from "./managedLaunch.js";

let dir:string,bin:string,ctx:SolumContext,server:http.Server,port:number,token:string;
const logs=()=>existsSync(join(dir,"prompts.jsonl"))?readFileSync(join(dir,"prompts.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line)):[];
const count=()=>Number(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions").get()!.n);
const decisions=()=>logs().filter(item=>item.offer?.tool==="plan_task");
const install=()=>{
  writeFileSync(join(bin,"claude"),`#!${process.execPath}
const fs=require("node:fs"),text=fs.readFileSync(0,"utf8");
let data;try{data=JSON.parse(text)}catch{data={answerInput:text}};
fs.appendFileSync(${JSON.stringify(join(dir,"prompts.jsonl"))},JSON.stringify(data)+"\\n");
const say=result=>console.log(JSON.stringify({type:"result",is_error:false,result,usage:{input_tokens:10,output_tokens:3},total_cost_usd:0.000002}));
if(data.offer?.tool==="plan_task"){
 const q=data.question,worker=(id,recipient)=>({id,recipient,role:"fixture",instruction:"Synthetic "+id+" instruction",dependsOn:[],deadlineMs:10000,budget:{maxTokens:100,maxCostMicros:1000}});
 const plan={tool:"plan_task",title:"Synthetic work",maxConcurrent:2,workers:[worker("a","claude"),worker("b",q==="UNAPPROVED real work"?"grok":"codex")]};
 if(q==="SLOW real work"){
   fs.writeFileSync(${JSON.stringify(join(dir,"waiting"))},"waiting");
   const deadline=Date.now()+12000,timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,"release"))})||Date.now()>deadline){clearInterval(timer);say(JSON.stringify(plan))}},20);
 }else if(q==="Explicit real work"||q==="UNAPPROVED real work")say(JSON.stringify(plan));
 else say('{"done":true}');
}else if(data.question)say('{"done":true}');
else say("Fixture answer");
`);
  chmodSync(join(bin,"claude"),0o755);
  writeFileSync(join(bin,"codex"),`#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(join(dir,"codex-called"))},"unexpected");process.exitCode=9;`);chmodSync(join(bin,"codex"),0o755);
};
async function call(method:string,path:string,body?:unknown) {
  const agent=new http.Agent({keepAlive:true,maxSockets:1});
  const request=(method:string,path:string,headers:Record<string,string>,body?:string)=>new Promise<{status?:number;data:any}>((resolve,reject)=>{
    const req=http.request({host:"127.0.0.1",port,path,method,headers,agent},res=>{
      let text="";res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode,data:text?JSON.parse(text):undefined}));
    });req.on("error",reject);req.end(body);
  });
  try{
    const proof=await request("GET","/api/managed-proof",{[MANAGED_NONCE_HEADER]:randomBytes(32).toString("hex")});
    expect(proof.status).toBe(204);
    const text=body!==undefined?JSON.stringify(body):undefined;
    return await request(method,path,{[MANAGED_HTTP_HEADER]:token,"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey,...(text&&{"Content-Type":"application/json","Content-Length":String(Buffer.byteLength(text))})},text);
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
  ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0});
  updateSettings(ctx.db,{models:{providerPriority:["claude","codex"],monthlyBudgetUsd:1},general:{language:"ko"}});
  const challenge=randomBytes(32).toString("hex");
  token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server=createSolumServer(ctx,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  port=(server.address() as import("node:net").AddressInfo).port;
});
afterEach(async()=>{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  await ctx.taskLifecycle?.close();await ctx.mcpServers.close();ctx.db.close();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});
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
  const ordinary=await call("POST","/api/home/ask",await draft("Ordinary question"));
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
