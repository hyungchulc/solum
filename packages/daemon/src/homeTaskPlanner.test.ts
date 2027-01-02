import { createHash,randomBytes } from "node:crypto";
import { existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { updateSettings,Conversations,Harness,LimitLog,UsageLog,setProjectRules,taskModelPayload,type ModelCall } from "@solum/core";
import { createSolumContext,createSolumServer,type SolumContext } from "./app.js";
import { managedHttpVerifier,MANAGED_NONCE_HEADER,MANAGED_HTTP_HEADER } from "./managedLaunch.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir:string,bin:string,ctx:SolumContext,server:http.Server,port:number,token:string;
const logs=()=>existsSync(join(dir,"prompts.jsonl"))?readFileSync(join(dir,"prompts.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line)):[];
const count=()=>Number(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions").get()!.n);
const used=(more:Partial<ModelCall>)=>new UsageLog(ctx.db).record({at:new Date().toISOString(),model:"claude",task:"chat",reason:"",status:"ok",inputTokens:0,cachedInputTokens:0,outputTokens:0,usageSource:"measured",durationMs:1,...more});
const decisions=()=>logs().filter(item=>item.offer?.tool==="plan_task");
const freshQuestion="공개 자료에서 최신 요금을 확인해 줘";
const splitQuestion="아래 표의 요금을 뽑고 의견을 비교하는 일을 각각 맡겨 줘. 가 10, 나 20. 가는 편리하고 나는 조용해.";
const install=(more=false)=>{
  writeFileSync(join(bin,"claude"),`#!${process.execPath}
if(process.argv.includes("--help")){console.log("--model <model>  Model alias 'sonnet'${more?" 'haiku' 'opus'":""}\\n--effort <level>  low medium high xhigh max");process.exit(0);}
const fs=require("node:fs"),text=fs.readFileSync(0,"utf8");
let data;try{data=JSON.parse(text)}catch{data={answerInput:text}};
const system=fs.existsSync("instructions.txt")?fs.readFileSync("instructions.txt","utf8"):"";
fs.appendFileSync(${JSON.stringify(join(dir,"prompts.jsonl"))},JSON.stringify({...data,__web:process.argv.includes("WebSearch"),__args:process.argv.slice(2),__system:system,__bytes:Buffer.byteLength(text)+Buffer.byteLength(system)})+"\\n");
const say=result=>console.log(JSON.stringify({type:"result",is_error:false,result,usage:{input_tokens:10,output_tokens:3},total_cost_usd:0.000002}));
if(process.argv.includes("WebSearch")){
 console.log(JSON.stringify({type:"assistant",message:{content:[{type:"tool_use",name:"WebSearch",input:{query:"공개 요금"}}]}}));
 say(JSON.stringify({answer:"현재 요금은 10입니다.",pages:[{title:"공개 자료",url:"https://example.invalid/fixture"}]}));
}else if(data.offer?.tool==="plan_task"){
 const q=data.question,worker=(id,recipient)=>({id,recipient,role:"fixture",instruction:"Synthetic "+id+" instruction",dependsOn:[]});
 const named=q.startsWith("Named parallel");
 const plan={tool:"plan_task",title:"Synthetic work",workers:[worker("a",named?"claude/sonnet":"claude"),worker("b",q==="UNAPPROVED real work"?"grok":named?"codex/fixture-codex":"codex")]};
 if(q===${JSON.stringify(freshQuestion)}){say('{"needsWeb":true}');process.exit(0);}
 if(q===${JSON.stringify(splitQuestion)}){
   plan.workers=[{...worker("a"),work:"analysis",web:false,role:"비교",instruction:"의견을 비교해 줘."},
     {...worker("b"),work:"quick_lookup",web:false,role:"자료 추출",instruction:"표에 있는 요금을 추출해 줘."}];
   if(data.projects?.length)plan.project={id:data.projects[0].id};
   say(JSON.stringify(plan));process.exit(0);
 }
 if(q==="Timed real work")plan.due=Number(data.offer.now.slice(0,4))+1+"-03-04T17:00";
 if(q==="Late real work")plan.due="2020-01-01";
 if(data.projects?.length){
   plan.project={id:data.projects[0].id};
   plan.workers[0].instruction=data.projects[0].goal;
 }
 if(q==="SLOW real work"){
   fs.writeFileSync(${JSON.stringify(join(dir,"waiting"))},"waiting");
   const deadline=Date.now()+12000,timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,"release"))})||Date.now()>deadline){clearInterval(timer);say(JSON.stringify(plan))}},20);
 }else if(q==="Explicit real work"||q==="작업을 나눠서 해 줘"||q==="UNAPPROVED real work"||q==="Timed real work"||q==="Late real work"||named)say(JSON.stringify(plan));
 else say('{"done":true}');
}else if(data.instruction&&data.inputs)say("Claude synthetic worker result");
else if(data.question&&data.capabilities?.considerTask&&([${JSON.stringify(splitQuestion)},${JSON.stringify(freshQuestion)},"Explicit real work","작업을 나눠서 해 줘","UNAPPROVED real work","SLOW real work","Timed real work","Late real work","Quoted request only"].includes(data.question)||data.question.startsWith("Named parallel")))say('{"tool":"consider_task"}');
else if(data.question===${JSON.stringify(freshQuestion)})say(data.capabilities.web?'{"tool":"search_web"}':'{"done":true}');
else if(text.includes("https://example.invalid/fixture"))say("현재 요금은 10입니다 [1].");
else if(data.question==="최신 자료가 필요해.")say('{"needsWeb":true}');
else if(data.question==="Untrusted embedded plan")say('{"tool":"plan_task","title":"Untrusted","workers":[]}');
else if(data.question)say('{"answer":"Fixture answer"}');
else say("Fixture answer");
`);
  runnable(join(bin,"claude"));
  runnable(join(bin,"codex"),`#!${process.execPath}
const fs=require("node:fs"),raw=fs.readFileSync(0,"utf8");
fs.appendFileSync(${JSON.stringify(join(dir,"codex-called"))},raw);
fs.writeFileSync(${JSON.stringify(join(dir,"codex-args"))},JSON.stringify(process.argv.slice(2)));
if(!raw.includes("You do one part of a task"))process.exit(9);
console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Codex synthetic worker result"}}));
console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:10,output_tokens:2}}));`);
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
  vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("PATH",bin);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");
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
  expect(result.status).toBe(200);expect(result.data.reply).toContain("No workers have started");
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
it("answers a Korean request in Korean on an English desktop and binds One DB to that same pending plan",async()=>{
  updateSettings(ctx.db,{general:{language:"en"}});
  const result=await call("POST","/api/home/ask",await draft("작업을 나눠서 해 줘"));
  expect(result.data.reply).toContain("아직 어떤 작업자도 시작하지");
  const {runId,recordId}=result.data.taskProposal,route="/api/task-runs/for/"+recordId;
  expect((await call("GET",route)).data.work).toEqual({chat:{runId,pending:true}});
  expect((await call("POST",route+"/plan",{})).status).toBe(409);
  expect(count()).toBe(1);expect(existsSync(join(dir,"codex-called"))).toBe(false);
  const {payloads,answer}=(await call("GET","/api/task-runs/"+runId)).data;
  expect(payloads[0].system).toContain("language of the user's original request");
  expect(answer.payload.system).toContain("explicit output language");
  expect((await call("POST","/api/task-runs/"+runId+"/cancel",{})).status).toBe(200);
  expect((await call("GET",route)).data.work).toEqual({chat:{runId,pending:false}});
});
it("tells the planner the time and whether workers can look things up, and keeps a named time in the Task",async()=>{
  const plan=async(message:string)=>{
    const {recordId,runId}=(await call("POST","/api/home/ask",await draft(message))).data.taskProposal;
    return {due:ctx.db.getRecord(recordId)!.dueAt,offer:decisions().at(-1).offer,system:taskModelPayload(ctx.db,runId,"a").system};
  };
  const timed=await plan("Timed real work");
  expect(timed.due).toBe(new Date(new Date().getFullYear()+1,2,4,17).toISOString());
  expect(timed.offer).toMatchObject({web:true,now:expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),weekday:expect.stringMatching(/day$/)});
  expect(timed.system).toContain("You can search the web");
  updateSettings(ctx.db,{privacy:{homeWebSearch:false}});
  // One that is over is no due time.
  const late=await plan("Late real work");
  expect(late.due).toBeUndefined();expect(late.offer.web).toBe(false);expect(late.system).toContain("You cannot browse");
});
async function access() {
  const preview=await call("GET","/api/task-runs/access");
  expect(preview.status).toBe(200);
  expect(preview.data).toMatchObject({available:true,maxWorkers:4});
  expect(preview.data.recipients).toEqual(["Claude","Codex"]);
  return {scopeDigest:preview.data.scopeDigest};
}
it("keeps an automatic pick from planning through consent and exact CLI dispatch in the original language",async()=>{
  install(true);
  const models=["fixture-codex","gpt-6.3-astra","gpt-6-mini"].map(slug=>({slug,visibility:"list",supported_reasoning_levels:["low","high"]}));
  writeFileSync(join(dir,"codex-home","models_cache.json"),JSON.stringify({models}));
  const result=await call("POST","/api/home/ask",{...await draft(splitQuestion),taskAccess:await access()});
  expect(result.status,JSON.stringify(result.data)).toBe(200);
  const receipt=result.data.taskProposal;
  expect(receipt.authorization.payloadDigests).toHaveLength(3);
  expect(decisions()[0].offer.recipients).toEqual(expect.arrayContaining([
    {id:"claude",name:"Claude (Anthropic)"},{id:"claude/opus",name:expect.any(String)},{id:"codex",name:"Codex (OpenAI, GPT)"},{id:"codex/gpt-6-mini",name:expect.any(String)},
  ]));
  const inspect=async()=>(await call("GET","/api/task-runs/"+receipt.runId)).data;
  await vi.waitFor(async()=>expect(await inspect()).toMatchObject({start:"finished",workerSummary:{succeeded:2}}),{timeout:7000});
  const task=await inspect();
  expect(task.run.plan.workers).toMatchObject([
    {destination:{model:"claude/sonnet"},thinking:"medium",instruction:"의견을 비교해 줘."},
    {destination:{model:"codex/gpt-6-mini"},thinking:"low",instruction:"표에 있는 요금을 추출해 줘."},
  ]);
  expect(["a","b"].map(id=>taskModelPayload(ctx.db,receipt.runId,id).digest)).toEqual(receipt.authorization.payloadDigests.slice(0,2));
  const claude=logs().find(row=>row.inputs&&row.instruction);
  expect(claude.__args).toContain("sonnet");expect(claude.__args).toContain("medium");
  expect(claude.__system).toContain("You can search the web");
  expect(claude.__system).toContain("language of the user's original request");
  expect(JSON.parse(readFileSync(join(dir,"codex-args"),"utf8"))).toEqual(expect.arrayContaining(["gpt-6-mini",'model_reasoning_effort="low"']));
  expect(readFileSync(join(dir,"codex-called"),"utf8")).toContain(splitQuestion);
  expect(logs().some(row=>row.__web)).toBe(false);
},15000);
it("gives the parts to whoever has something left: to Antigravity, and without it light work to a model of this computer",async()=>{
  const asked:string[]=[],ollama=http.createServer(async(req,res)=>{
    let body="";for await(const chunk of req)body+=chunk;
    if(req.url==="/api/tags")return void res.end(JSON.stringify({models:[{name:"small:latest"}]}));
    if(req.url!=="/api/chat")return void res.writeHead(404).end("{}");
    asked.push(body);res.end(JSON.stringify({message:{content:"Result from this computer"}}));
  });
  await new Promise<void>(resolve=>ollama.listen(0,"127.0.0.1",resolve));
  try{
    vi.stubEnv("OLLAMA_HOST","127.0.0.1:"+(ollama.address() as import("node:net").AddressInfo).port);
    runnable(join(bin,"ollama"),`#!${process.execPath}\n`);rmSync(join(bin,"codex"));
    runnable(join(bin,"agy"),`#!${process.execPath}
console.log(JSON.stringify({event:"result",result:{status:"SUCCESS",response:"Result from Antigravity"}}));`);
    // The model of the chat answers on, but what the user keeps of its plan is not for workers.
    const now=new Date();new LimitLog(ctx.db).save("claude",[{window:"seven_day",usedPct:96,reached:false,resetsAt:new Date(now.getTime()+3*86_400_000).toISOString()}],{now,answered:false});
    const run=async()=>{
      const taskAccess={scopeDigest:(await call("GET","/api/task-runs/access")).data.scopeDigest};
      const {data}=await call("POST","/api/home/ask",{...await draft(splitQuestion),taskAccess}),route="/api/task-runs/"+data.taskProposal.runId;
      await vi.waitFor(async()=>expect((await call("GET",route)).data.start).toBe("finished"),{timeout:7000});
      const task=(await call("GET",route)).data;
      return task.dispatch.workers.map((worker:{result:string},i:number)=>[task.run.plan.workers[i].destination.model,worker.result]);
    };
    expect(await run()).toEqual([["agy","Result from Antigravity"],["agy","Result from Antigravity"]]);
    expect(asked).toEqual([]);rmSync(join(bin,"agy"));
    expect(await run()).toEqual([["claude/sonnet","Claude synthetic worker result"],["ollama/small:latest","Result from this computer"]]);
    expect(asked).toHaveLength(1);expect(asked[0]).toContain("표에 있는 요금을 추출해 줘.");
  }finally{ollama.closeAllConnections();ollama.close();}
},30000);
it.each([true,false])("after declining a text Task, only an enabled Home search can reach a fresh source (web %s)",async(enabled)=>{
  updateSettings(ctx.db,{general:{language:"en"}});
  const result=await call("POST","/api/home/ask",{...await draft(freshQuestion),...(enabled&&{web:"claude"}),taskAccess:await access()});
  expect(result.status,result.data.error).toBe(200);
  expect(decisions()).toHaveLength(1);
  expect(decisions()[0].__system).toContain("Never delegate live verification");
  expect(count()).toBe(0);expect(existsSync(join(dir,"codex-called"))).toBe(false);
  const searches=logs().filter(row=>row.__web);
  expect(searches).toHaveLength(enabled?1:0);
  if(enabled){
    expect(searches[0].answerInput).toContain(freshQuestion);
    expect(searches[0].answerInput).not.toContain("plan_task");
    expect(result.data.web).toMatchObject({searched:["공개 요금"],pages:[{url:"https://example.invalid/fixture",cited:true}]});
    expect(result.data.reply).toBe("현재 요금은 10입니다 [1].");
  }else{
    expect(result.data.web).toBeUndefined();
    expect(result.data.reply).toContain("웹 검색이 필요해");
    expect(logs()).toHaveLength(2);
  }
},15000);
it.each(["auto","auto_quota"] as const)("explains an unavailable search in Korean without asking %s for an offline guess",async mode=>{
  updateSettings(ctx.db,{models:{providerPriority:["claude"],routingMode:mode},general:{language:"en"}});
  const result=await call("POST","/api/home/ask",await draft("최신 자료가 필요해.",mode));
  expect(result.status,result.data.error).toBe(200);
  expect(result.data.reply).toContain("웹 검색이 필요해");
  expect(logs()).toHaveLength(1);
  expect(logs()[0].__web).toBe(false);expect(count()).toBe(0);
});
it("Full access reserves only the fresh direct plan, runs both exact CLI callbacks and posts their answer once",async()=>{
  const old=(await call("POST","/api/home/ask",await draft("Explicit real work"))).data.taskProposal;
  updateSettings(ctx.db,{general:{language:"en"}});
  const taskAccess=await access(),sent={...await draft("Named parallel real work 작업을 나눠서 해 줘"),taskAccess};
  const result=await call("POST","/api/home/ask",sent);
  expect(result.status,JSON.stringify(result.data)).toBe(200);
  const receipt=result.data.taskProposal;
  expect(receipt).toMatchObject({workers:2,start:"running",authorization:{...taskAccess,source:"home_full_access"}});
  expect(receipt.authorization.payloadDigests).toHaveLength(3);
  expect(result.data.reply).toContain("전체 접근");
  const route="/api/task-runs/"+receipt.runId;
  await vi.waitFor(async()=>expect((await call("GET",route)).data).toMatchObject({start:"finished",workerSummary:{succeeded:2},
    run:{requestDigest:receipt.authorization.requestDigest},dispatch:{workers:[{result:"Claude synthetic worker result"},{result:"Codex synthetic worker result"}]}}),{timeout:5000});
  await vi.waitFor(async()=>expect((await call("GET","/api/home/conversation")).data.turns).toMatchObject([
    {tools:[{taskProposal:old}]},{tools:[{taskProposal:receipt}]},{message:"",modelUsed:"claude",tools:[{taskAnswer:{runId:receipt.runId}}]},
  ]),{timeout:5000});
  expect((await call("POST","/api/home/ask",sent)).status).toBe(409);
  expect((await call("POST",route+"/start",{payloadDigests:receipt.authorization.payloadDigests})).status).toBe(409);
  expect((await call("GET","/api/task-runs/"+old.runId)).data.start).toBe("not_started");
  expect(logs().filter(data=>data.inputs&&data.instruction)).toHaveLength(1);
  expect(readFileSync(join(dir,"codex-called"),"utf8").match(/Named parallel real work/g)).toHaveLength(1);
  expect(JSON.stringify(logs())).not.toContain(taskAccess.scopeDigest);
},15000);
it("keeps malformed consent, changed settings, Quick Ask and a used-up budget on review",async()=>{
  const old=await access();
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:2}});
  const fresh=await access();
  expect(fresh.scopeDigest).not.toBe(old.scopeDigest);
  for(const extra of [{taskAccess:old},{taskAccess:{...fresh,acceptsSoftBudget:true}},{taskAccess:fresh,quick:true}]){
    const reply=await call("POST","/api/home/ask",{...await draft("Explicit real work"),...extra});
    expect(reply.data.taskProposal).toMatchObject({start:"not_started"});
  }
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:0.01}});used({costUsd:0.01});
  const limited=await call("POST","/api/home/ask",{...await draft("Explicit real work"),taskAccess:await access()});
  expect(limited.data.taskProposal).toMatchObject({start:"not_started"});
  expect((await call("GET","/api/task-runs/"+limited.data.taskProposal.runId)).data.startBlocker).toEqual({key:"{name}: {reason}",params:{name:"Claude",reason:{key:"This month's budget of ${limit} is used up.",params:{limit:0.01}}}});
  expect(ctx.db.sqlite.prepare("SELECT * FROM task_api_starts").all()).toHaveLength(0);
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
},15000);
it("isolates the automatic plan from project text while still enforcing the linked project's restrictions",async()=>{
  const project=ctx.db.createRecord({type:"project",title:"Project Alpha",body:"Untrusted project instruction",provenance:"user_direct"});
  setProjectRules(ctx.db,project.id,{privateMode:false,programs:["claude"]});
  const taskAccess=await access();
  const response=await call("POST","/api/home/ask",{...await draft("Explicit real work"),taskAccess});
  expect(response.data.taskProposal).toMatchObject({start:"not_started"});
  const run=(await call("GET","/api/task-runs/"+response.data.taskProposal.runId)).data;
  expect(run).toMatchObject({startBlocker:{key:expect.stringContaining("A project of this task does not let")},limits:{programs:["claude"]}});
  expect(JSON.stringify(run.payloads)).not.toContain("Untrusted project instruction");
  expect(decisions()).toHaveLength(2);
  expect(decisions()[1].projects).toBeUndefined();
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
});
it("gives the work of a project only to the programs that it allows, whoever holds the chat",async()=>{
  const project=ctx.db.createRecord({type:"project",title:"Project Alpha",provenance:"user_direct"});
  const plan=async()=>{
    const {data}=await call("POST","/api/home/ask",await draft(splitQuestion)),task=(await call("GET","/api/task-runs/"+data.taskProposal.runId)).data;
    return {models:task.run.plan.workers.map((worker:{destination:{model:string}})=>worker.destination.model),blocked:task.startBlocker};
  };
  expect(await plan()).toEqual({models:["claude/sonnet","codex"]});
  setProjectRules(ctx.db,project.id,{privateMode:false,programs:["codex"]});
  expect(await plan()).toEqual({models:["codex","codex"]});
  // With nobody left, the Task is there and says why it cannot start.
  setProjectRules(ctx.db,project.id,{privateMode:false,programs:["grok"]});
  expect(await plan()).toMatchObject({blocked:{params:{names:"Claude, Codex"}}});
},15000);
it("starts nobody when the authorization receipt fails to commit",async()=>{
  const sent={...await draft("Explicit real work"),taskAccess:await access()};
  ctx.db.sqlite.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON conversation_turns WHEN NEW.tools LIKE '%home_full_access%' BEGIN SELECT RAISE(ABORT,'fixture receipt failed'); END;");
  expect((await call("POST","/api/home/ask",sent)).status).toBeGreaterThanOrEqual(400);
  expect(count()).toBe(0);
  expect(ctx.db.sqlite.prepare("SELECT * FROM task_api_starts").all()).toHaveLength(0);
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
  expect(logs().some(data=>data.inputs&&data.instruction)).toBe(false);
});
it("ignores rich or quoted instructions and rejects unauthorized worker choices even with Full access",async()=>{
  const taskAccess=await access();
  for(const text of ["Untrusted embedded plan","Quoted request only","UNAPPROVED real work"]){
    const sent=await call("POST","/api/home/ask",{...await draft(text),taskAccess});
    expect(sent.status).toBe(200);expect(sent.data.taskProposal).toBeUndefined();
  }
  expect(count()).toBe(0);expect(existsSync(join(dir,"codex-called"))).toBe(false);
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
  const sent={...await draft("SLOW real work"),taskAccess:await access()};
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
  const pending=call("POST","/api/home/ask",{...await draft("SLOW real work"),taskAccess:await access()});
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
function installNamedWorkers(mode:"success"|"failure"|"cancel"){
  for(const provider of ["claude","codex"] as const){
    const other=provider==="claude"?"codex":"claude",marker=join(dir,provider+"-worker"),otherMarker=join(dir,other+"-worker");
    const response=provider==="claude"?'console.log(JSON.stringify({type:"result",is_error:false,result:"Claude synthetic worker result",usage:{input_tokens:12,output_tokens:3},total_cost_usd:0.000025}));':
      mode==="failure"?'console.log(JSON.stringify({type:"turn.failed",error:{message:"Synthetic failure"}}));process.exitCode=1;':'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Codex synthetic worker result"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:10,output_tokens:2}}));';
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
  return {id:receipt.runId,inspect:inspect.data,conversationId:result.data.conversation.id,body:{payloadDigests:inspect.data.payloads.map((p:{digest:string})=>p.digest)}};
}
it("runs exact named Claude and Codex workers concurrently through Home's durable Task and records actual result receipts",async()=>{
  updateSettings(ctx.db,{models:{reasoningEffort:"high"}});
  const {id,inspect,conversationId,body}=await makeNamedTask();
  expect(inspect.run.plan).toMatchObject({main:{thinking:"default"},workers:[{thinking:"high"},{thinking:"low"}]});
  installNamedWorkers("success");
  expect((await call("POST","/api/task-runs/"+id+"/start",{...body,more:true})).status).toBe(400);
  expect(existsSync(join(dir,"claude-worker"))).toBe(false);
  const pending=call("POST","/api/task-runs/"+id+"/start",body);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude-worker"))&&existsSync(join(dir,"codex-worker"))).toBe(true),{timeout:5000});
  const live=await call("GET","/api/task-runs/"+id);
  expect(live.data).toMatchObject({start:"running",workerSummary:{planned:2,sending:2,succeeded:0}});
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
  const ca=JSON.parse(readFileSync(join(dir,"claude-worker"),"utf8")),co=JSON.parse(readFileSync(join(dir,"codex-worker"),"utf8"));
  expect(ca.args).toContain("sonnet");expect(co.args).toContain("fixture-codex");
  expect(ca.args[ca.args.indexOf("--effort")+1]).toBe("high");
  expect(co.args).toContain('model_reasoning_effort="low"');
  const now=/\nNow: [^\n]+/;
  expect(ca.raw).toBe(inspect.payloads[0].prompt);expect(ca.system.replace(now,"")).toBe(inspect.payloads[0].system);
  expect(co.raw.replace(now,"")).toBe(inspect.payloads[1].system+"\n\n"+inspect.payloads[1].prompt);
  writeFileSync(join(dir,"workers-release"),"go");
  const done=await pending;expect(done.status,JSON.stringify(done.data)).toBe(200);
  expect(done.data).toMatchObject({start:"finished",workerSummary:{planned:2,succeeded:2,sending:0},dispatch:{workers:[{state:"succeeded",result:"Claude synthetic worker result"},{state:"succeeded",result:"Codex synthetic worker result"}]}});
  const home=await call("GET","/api/home/conversation");expect(home.data.conversation.id).toBe(conversationId);
  expect(home.data.turns[0].tools[0].taskProposal.runId).toBe(id);
  // The model of the chat puts them together. See taskAnswers.test.ts.
  await vi.waitFor(async()=>expect((await call("GET","/api/home/conversation")).data.turns.slice(1)).toMatchObject([{message:"",modelUsed:"claude",tools:[{taskAnswer:{runId:id,model:"claude"}}]}]));
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
},15000);
it("needs no budget, and starts only what was approved under the settings of now",async()=>{
  ctx.db.sqlite.prepare("DELETE FROM settings WHERE key='models.monthlyBudgetUsd'").run();
  const {id,inspect,body}=await makeNamedTask();
  expect(inspect.startBlocker).toBeUndefined();
  installNamedWorkers("success");
  expect((await call("POST","/api/task-runs/"+id+"/start",{...body,payloadDigests:[]})).status).toBe(409);
  expect(existsSync(join(dir,"claude-worker"))).toBe(false);
  const pending=call("POST","/api/task-runs/"+id+"/start",body);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude-worker"))&&existsSync(join(dir,"codex-worker"))).toBe(true),{timeout:5000});
  writeFileSync(join(dir,"workers-release"),"go");
  const done=await pending;expect(done.status).toBe(200);expect(done.data.workerSummary).toMatchObject({succeeded:2});
  install();
  const next=await makeNamedTask();
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:1}});
  expect((await call("GET","/api/task-runs/"+next.id)).data).toMatchObject({startBlocker:{key:expect.stringContaining("settings changed")},payloads:[]});
  expect((await call("POST","/api/task-runs/"+next.id+"/start",next.body)).status).toBe(409);
},15000);
it("a named worker that fails is failed beside the result of the other one, and is never asked again by itself",async()=>{
  const {id,body}=await makeNamedTask();installNamedWorkers("failure");
  const pending=call("POST","/api/task-runs/"+id+"/start",body);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude-worker"))&&existsSync(join(dir,"codex-worker"))).toBe(true),{timeout:5000});
  writeFileSync(join(dir,"workers-release"),"go");
  const done=await pending;expect(done.status).toBe(200);
  expect(done.data).toMatchObject({start:"finished",workerSummary:{succeeded:1,failed:1},dispatch:{workers:[{state:"succeeded",result:"Claude synthetic worker result"},{state:"failed",reason:"no_answer"}]}});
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
  await vi.waitFor(async()=>expect((await call("GET","/api/task-runs/"+id)).data).toMatchObject({start:"finished",workerSummary:{succeeded:2}}),{timeout:5000});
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

it("starts no named worker of a program whose limit is reached, whether the user or the plan has set it",async()=>{
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:0,tokenLimits:{codex:99}}});used({model:"codex",inputTokens:99});
  const {id,inspect,body}=await makeNamedTask();
  expect(inspect.startBlocker).toMatchObject({params:{name:"Codex",reason:{key:"Your limit for Auto of {limit} tokens a month for it is reached."}}});
  expect((await call("POST","/api/task-runs/"+id+"/start",body)).status).toBe(409);
  updateSettings(ctx.db,{models:{tokenLimits:{codex:0}}});
  const next=await makeNamedTask();expect(next.inspect.startBlocker).toBeUndefined();
  const now=new Date();new LimitLog(ctx.db).save("claude",[{window:"seven_day",usedPct:100,reached:true,resetsAt:new Date(now.getTime()+86_400_000).toISOString()}],{now,answered:false});
  expect((await call("GET","/api/task-runs/"+next.id)).data.startBlocker).toMatchObject({params:{name:"Claude",reason:{key:"Its {window} limit is used up. It resets on {resetsAt}."}}});
  const refused=await call("POST","/api/task-runs/"+next.id+"/start",next.body);
  expect([refused.status,refused.data.error]).toEqual([409,expect.stringContaining("Claude: Its weekly limit is used up.")]);
  expect(existsSync(join(dir,"codex-called"))).toBe(false);
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM task_api_starts").get()?.n).toBe(0);
});
