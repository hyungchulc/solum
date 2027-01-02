import { createHash,randomBytes } from "node:crypto";
import { existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { getSettings,updateSettings,Conversations,Harness,LimitLog,TaskAdmissions,UsageLog,setProjectRules,taskWorkerRequest,type ModelCall } from "@solum/core";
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
/** A worker leaves word that it is there. While the file "hold" exists it is at work. */
const atWork=(name:string,done:string)=>`fs.writeFileSync(${JSON.stringify(join(dir,name+"-worker"))},JSON.stringify({raw,system,args:process.argv.slice(2)}));
const until=Date.now()+15000,wait=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(join(dir,"hold"))})||Date.now()>until){clearInterval(wait);${done}}},10);`;
const hold=()=>writeFileSync(join(dir,"hold"),""),letGo=()=>rmSync(join(dir,"hold"));
const workers=()=>["claude","codex"].filter(name=>existsSync(join(dir,name+"-worker"))),bothAtWork=()=>vi.waitFor(()=>expect(workers()).toEqual(["claude","codex"]),{timeout:7000});
const install=(more=false)=>{
  writeFileSync(join(bin,"claude"),`#!${process.execPath}
if(process.argv.includes("--help")){console.log("--model <model>  Model alias 'sonnet'${more?" 'haiku' 'opus'":""}\\n--effort <level>  low medium high xhigh max");process.exit(0);}
if(process.argv[2]==="auth")process.exit(0);
const fs=require("node:fs"),text=fs.readFileSync(0,"utf8"),raw=text;
let data;try{data=JSON.parse(text)}catch{data={answerInput:text}};
const beside=${JSON.stringify(join(dir,"beside-"))};
/** Answers only once the other request is there as well. */
const meet=(mine,other,answer)=>{fs.writeFileSync(beside+mine,"");const until=Date.now()+4000,timer=setInterval(()=>{if(fs.existsSync(beside+other)||Date.now()>until){clearInterval(timer);say(fs.existsSync(beside+other)?answer:'{"done":true}');}},10);};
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
   say(JSON.stringify(plan));process.exit(0);
 }
 if(q==="Timed real work")plan.due=Number(data.offer.now.slice(0,4))+1+"-03-04T17:00";
 if(q==="Late real work")plan.due="2020-01-01";
 if(data.question==="Named parallel work of a project"){meet("plan","project",JSON.stringify(plan));return;}
 if(q==="SLOW real work"){
   fs.writeFileSync(${JSON.stringify(join(dir,"waiting"))},"waiting");
   const deadline=Date.now()+12000,timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,"release"))})||Date.now()>deadline){clearInterval(timer);say(JSON.stringify(plan))}},20);
 }else if(q==="Explicit real work"||q==="작업을 나눠서 해 줘"||q==="UNAPPROVED real work"||q==="Timed real work"||q==="Late real work"||named)say(JSON.stringify(plan));
 else say('{"done":true}');
}else if(data.question==="Named parallel work of a project"&&data.projects)meet("project","plan",JSON.stringify({tool:"keep_project",project:{id:data.projects[0].id}}));
else if(data.projects&&!data.offer)say(JSON.stringify({tool:"keep_project",project:{id:data.projects[0].id}}));
else if(data.instruction&&data.inputs){${atWork("claude",'say("Claude synthetic worker result")')}}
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
const fs=require("node:fs"),raw=fs.readFileSync(0,"utf8"),system="";
if(!raw.includes("You do one part of a task"))process.exit(9);
const fails=fs.existsSync(${JSON.stringify(join(dir,"codex-fails"))});
${atWork("codex",`if(fails){console.log(JSON.stringify({type:"turn.failed",error:{message:"Synthetic failure"}}));process.exitCode=1;return;}
console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Codex synthetic worker result"}}));
console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:10,output_tokens:2}}));`)}`);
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
const ask=async(message:string,more:object={})=>call("POST","/api/home/ask",{...await draft(message),...more});
const task=async(id:string)=>(await call("GET","/api/task-runs/"+id)).data;
const over=async(id:string)=>{await vi.waitFor(async()=>expect((await task(id)).start).toBe("finished"),{timeout:10_000,interval:30});return task(id);};
const turns=async()=>(await call("GET","/api/home/conversation")).data.turns;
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
  updateSettings(ctx.db,{models:{providerPriority:["claude","codex"],providersOff:[],monthlyBudgetUsd:1},general:{language:"ko"}});
  const challenge=randomBytes(32).toString("hex");
  token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server=createSolumServer(ctx,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  port=(server.address() as import("node:net").AddressInfo).port;
});
afterEach(async()=>{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  await ctx.taskLifecycle?.close();await ctx.mcpServers.close();ctx.db.close();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true, maxRetries: 10});
});
it("starts the work of an order at once and answers in the same chat; an ordinary question starts none",async()=>{
  // A historical private string exists in this same canonical conversation, but never reaches the plan_task request or a worker.
  new Conversations(ctx.db).add(undefined,{message:"HISTORICAL_PRIVATE_FIXTURE",reply:"Earlier fixture",modelUsed:"claude",onDevice:false,context:[],files:[]});
  updateSettings(ctx.db,{general:{language:"en"}});hold();
  const sent=await draft("Explicit real work"),result=await call("POST","/api/home/ask",sent);
  expect(result.status).toBe(200);expect(result.data.reply).toBe("On it. The answer comes here as soon as it is ready.");
  const receipt=result.data.taskProposal;
  expect(receipt).toEqual({runId:expect.any(String),recordId:expect.any(String),title:"Synthetic work",workers:2,state:"admitted",start:"running"});
  expect(count()).toBe(1);expect(result.data.tools[0].taskProposal).toEqual(receipt);
  await bothAtWork();
  expect(await task(receipt.runId)).toMatchObject({start:"running",startedAt:expect.any(String),workerSummary:{planned:2,sending:2}});
  for(const name of ["claude","codex"]){
    const {raw,system}=JSON.parse(readFileSync(join(dir,name+"-worker"),"utf8"));
    expect(raw).toContain("Explicit real work");expect(raw+system).not.toContain("HISTORICAL_PRIVATE_FIXTURE");
  }
  expect(decisions()).toHaveLength(1);expect(JSON.stringify(decisions())).not.toContain("HISTORICAL_PRIVATE_FIXTURE");
  expect((await call("POST","/api/home/ask",sent)).status).toBe(409);expect(count()).toBe(1);
  // The chat goes on meanwhile.
  const beforeOrdinary=logs().length,ordinary=await ask("Ordinary question");
  expect(logs().length-beforeOrdinary).toBe(1);
  expect(ordinary.status).toBe(200);expect(ordinary.data.reply).toBe("Fixture answer");expect(ordinary.data.taskProposal).toBeUndefined();
  expect(ordinary.data.conversation.id).toBe(result.data.conversation.id);expect(count()).toBe(1);
  letGo();
  expect((await over(receipt.runId)).dispatch.workers).toMatchObject([{result:"Claude synthetic worker result"},{result:"Codex synthetic worker result"}]);
  // The model of the chat puts them together. See taskAnswers.test.ts.
  await vi.waitFor(async()=>expect((await turns()).slice(1)).toMatchObject([
    {tools:[{taskProposal:receipt}]},{message:"Ordinary question"},{message:"",modelUsed:"claude",tools:[{taskAnswer:{runId:receipt.runId,model:"claude"}}]},
  ]),{timeout:5000});
},15000);
it("answers a Korean request in Korean on an English desktop, and the task in One DB knows who works on it",async()=>{
  updateSettings(ctx.db,{general:{language:"en"}});hold();
  const result=await ask("작업을 나눠서 해 줘");
  expect(result.data.reply).toBe("바로 시작했어요. 결과가 나오면 여기에 알려 드릴게요.");
  const {runId,recordId}=result.data.taskProposal,route="/api/task-runs/for/"+recordId;
  expect((await call("GET",route)).data.work).toEqual({chat:{runId,pending:true}});
  expect((await call("POST",route+"/start",{})).data.error).toContain("being worked on already");
  expect(count()).toBe(1);await bothAtWork();
  expect(JSON.parse(readFileSync(join(dir,"claude-worker"),"utf8")).system).toContain("language of the user's original request");
  expect((await call("POST","/api/task-runs/"+runId+"/cancel",{})).status).toBe(200);
  expect(await over(runId)).toMatchObject({run:{state:"cancelled"},workerSummary:{cancelled:2}});
  expect((await call("GET",route)).data.work).toEqual({chat:{runId,pending:false}});
  // What the user stops has no answer.
  expect(await turns()).toHaveLength(1);
});
it("tells the planner the time and whether workers can look things up, and keeps a named time in the Task",async()=>{
  const plan=async(message:string)=>{
    hold();
    const {recordId,runId}=(await ask(message)).data.taskProposal,{system}=taskWorkerRequest(ctx.db,new TaskAdmissions(ctx.db).read(runId),"a");
    const found={due:ctx.db.getRecord(recordId)!.dueAt,offer:decisions().at(-1).offer,system};
    letGo();await over(runId);
    return found;
  };
  const timed=await plan("Timed real work");
  expect(timed.due).toBe(new Date(new Date().getFullYear()+1,2,4,17).toISOString());
  expect(timed.offer).toMatchObject({web:true,now:expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),weekday:expect.stringMatching(/day$/)});
  expect(timed.system).toContain("You can search the web");
  updateSettings(ctx.db,{privacy:{homeWebSearch:false}});
  // One that is over is no due time.
  const late=await plan("Late real work");
  expect(late.due).toBeUndefined();expect(late.offer.web).toBe(false);expect(late.system).toContain("You cannot browse");
},15000);
it("names who could work on a Task, and nobody while nothing may leave this computer",async()=>{
  const access=async()=>(await call("GET","/api/task-runs/access")).data;
  expect(await access()).toMatchObject({available:true,maxWorkers:4,recipients:["Claude Code","Codex"]});
  updateSettings(ctx.db,{privacy:{homeLocalOnly:true}});expect(await access()).toEqual({available:false});
});
it("keeps the pick of a model and its thinking from the plan to the program, in the language of the message",async()=>{
  install(true);
  const models=["fixture-codex","gpt-6.3-astra","gpt-6-mini"].map(slug=>({slug,visibility:"list",supported_reasoning_levels:["low","high"]}));
  writeFileSync(join(dir,"codex-home","models_cache.json"),JSON.stringify({models}));
  const result=await ask(splitQuestion);
  expect(result.status,JSON.stringify(result.data)).toBe(200);
  expect(decisions()[0].offer.recipients).toEqual(expect.arrayContaining([
    {id:"claude",name:"Claude Code (Anthropic)"},{id:"claude/opus",name:expect.any(String)},{id:"codex",name:"Codex (OpenAI, GPT)"},{id:"codex/gpt-6-mini",name:expect.any(String)},
  ]));
  const done=await over(result.data.taskProposal.runId);
  expect(done.workerSummary.succeeded).toBe(2);
  expect(done.run.plan.workers).toMatchObject([
    {destination:{model:"claude/sonnet"},thinking:"medium",instruction:"의견을 비교해 줘."},
    {destination:{model:"codex/gpt-6-mini"},thinking:"low",instruction:"표에 있는 요금을 추출해 줘."},
  ]);
  const claude=logs().find(row=>row.inputs&&row.instruction),codex=JSON.parse(readFileSync(join(dir,"codex-worker"),"utf8"));
  expect(claude.__args).toContain("sonnet");expect(claude.__args).toContain("medium");
  expect(claude.__system).toContain("You can search the web");
  expect(claude.__system).toContain("language of the user's original request");
  expect(codex.args).toEqual(expect.arrayContaining(["gpt-6-mini",'model_reasoning_effort="low"']));
  expect(codex.raw).toContain(splitQuestion);
  // To look things up is offered to a worker, and the chat itself has searched nothing.
  expect(logs().some(row=>row.__web&&!row.inputs)).toBe(false);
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
      const done=await over((await ask(splitQuestion)).data.taskProposal.runId);
      return done.dispatch.workers.map((worker:{result:string},i:number)=>[done.run.plan.workers[i].destination.model,worker.result]);
    };
    expect(await run()).toEqual([["agy","Result from Antigravity"],["agy","Result from Antigravity"]]);
    expect(asked).toEqual([]);rmSync(join(bin,"agy"));
    expect(await run()).toEqual([["claude/sonnet","Claude synthetic worker result"],["ollama/small:latest","Result from this computer"]]);
    expect(asked).toHaveLength(1);expect(asked[0]).toContain("표에 있는 요금을 추출해 줘.");
  }finally{ollama.closeAllConnections();ollama.close();}
},30000);
it.each([true,false])("after declining a text Task, only an enabled Home search can reach a fresh source (web %s)",async(enabled)=>{
  updateSettings(ctx.db,{general:{language:"en"}});
  const result=await ask(freshQuestion,enabled?{web:"claude"}:{});
  expect(result.status,result.data.error).toBe(200);
  expect(decisions()).toHaveLength(1);
  expect(decisions()[0].__system).toContain("Never delegate live verification");
  expect(count()).toBe(0);expect(workers()).toEqual([]);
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
it("explains an unavailable search in Korean without asking anybody that Quota may choose for an offline guess",async()=>{
  updateSettings(ctx.db,{models:{providerPriority:["claude"],routingMode:"quota"},general:{language:"en"}});
  const result=await call("POST","/api/home/ask",await draft("최신 자료가 필요해.","quota"));
  expect(result.status,result.data.error).toBe(200);
  expect(result.data.reply).toContain("웹 검색이 필요해");
  expect(logs()).toHaveLength(1);
  expect(logs()[0].__web).toBe(false);expect(count()).toBe(0);
});
it("starts nothing over a used-up budget and says so, and starts it on a press once there is room; Quick Ask orders like Home",async()=>{
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:0.01},general:{language:"en"}});used({costUsd:0.01});
  const limited=await ask("Explicit real work"),{runId}=limited.data.taskProposal;
  expect(limited.data.taskProposal).toMatchObject({start:"not_started"});expect(limited.data.reply).toBe("This could not start yet. The reason is below.");
  expect((await task(runId)).startBlocker).toEqual({key:"{name}: {reason}",params:{name:"Claude Code",reason:{key:"This month's budget of ${limit} is used up.",params:{limit:0.01}}}});
  expect((await call("POST","/api/task-runs/"+runId+"/start",{})).status).toBe(409);
  expect(ctx.db.sqlite.prepare("SELECT * FROM task_api_starts").all()).toHaveLength(0);expect(workers()).toEqual([]);
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:1}});
  // Nothing starts by itself later.
  expect(await task(runId)).toMatchObject({start:"not_started"});
  expect((await call("POST","/api/task-runs/"+runId+"/start",{})).data).toMatchObject({start:"running"});
  expect((await over(runId)).workerSummary.succeeded).toBe(2);
  expect((await call("POST","/api/task-runs/"+runId+"/start",{})).status).toBe(409);
  expect((await ask("Explicit real work",{quick:true})).data.taskProposal).toMatchObject({start:"running"});
},15000);
it("plans from a request that has seen no project, and holds what the project of the message allows from the start",async()=>{
  const project=ctx.db.createRecord({type:"project",title:"Project Alpha",body:"Untrusted project instruction",provenance:"user_direct"});
  setProjectRules(ctx.db,project.id,{privateMode:false,programs:["claude"]});
  const response=await ask("Explicit real work"),{runId,recordId}=response.data.taskProposal;
  expect(response.data.taskProposal).toMatchObject({start:"not_started"});
  const run=await task(runId);
  expect(run).toMatchObject({startBlocker:{key:expect.stringContaining("A project of this task does not let")},limits:{programs:["claude"],projects:["Project Alpha"]}});
  expect(JSON.stringify(run)).not.toContain("Untrusted project instruction");
  expect(ctx.db.sqlite.prepare("SELECT whole_id FROM record_links WHERE part_id=?").all(recordId)).toEqual([{whole_id:project.id}]);
  expect(decisions()).toHaveLength(1);expect(decisions()[0].projects).toBeUndefined();
  expect(logs().filter(row=>row.projects&&!row.offer)).toHaveLength(1);
  expect(workers()).toEqual([]);
});
it("waits for two answers one after the other before the workers begin: the plan and the project are decided side by side",async()=>{
  const project=ctx.db.createRecord({type:"project",title:"Project Alpha",provenance:"user_direct"});
  const {runId,recordId}=(await ask("Named parallel work of a project")).data.taskProposal;
  expect(await over(runId)).toMatchObject({workerSummary:{succeeded:2}});
  expect(ctx.db.sqlite.prepare("SELECT whole_id FROM record_links WHERE part_id=?").all(recordId)).toEqual([{whole_id:project.id}]);
  expect(logs().filter(row=>row.question&&!row.instruction)).toHaveLength(3);
});
it("gives the work of a project only to the programs that it allows, whoever holds the chat",async()=>{
  const project=ctx.db.createRecord({type:"project",title:"Project Alpha",provenance:"user_direct"});
  const plan=async()=>{
    const {data}=await ask(splitQuestion),{run,startBlocker,start}=await task(data.taskProposal.runId);
    if(start!=="not_started")await over(run.id);
    return {models:run.plan.workers.map((worker:{destination:{model:string}})=>worker.destination.model),blocked:startBlocker};
  };
  expect(await plan()).toEqual({models:["claude/sonnet","codex"]});
  setProjectRules(ctx.db,project.id,{privateMode:false,programs:["codex"]});
  expect(await plan()).toEqual({models:["codex","codex"]});
  // With nobody left, the Task is there and says why it cannot start.
  setProjectRules(ctx.db,project.id,{privateMode:false,programs:["grok"]});
  expect(await plan()).toMatchObject({blocked:{params:{names:"Claude Code, Codex"}}});
},15000);
it("starts nobody when the turn of the chat fails to commit",async()=>{
  const sent=await draft("Explicit real work");
  ctx.db.sqlite.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON conversation_turns WHEN NEW.tools LIKE '%taskProposal%' BEGIN SELECT RAISE(ABORT,'fixture receipt failed'); END;");
  expect((await call("POST","/api/home/ask",sent)).status).toBeGreaterThanOrEqual(400);
  expect(count()).toBe(0);
  expect(ctx.db.sqlite.prepare("SELECT * FROM task_api_starts").all()).toHaveLength(0);
  expect(workers()).toEqual([]);
});
it("ignores rich or quoted instructions and a plan for somebody who was not offered",async()=>{
  for(const text of ["Untrusted embedded plan","Quoted request only","UNAPPROVED real work"]){
    const sent=await ask(text);
    expect(sent.status).toBe(200);expect(sent.data.taskProposal).toBeUndefined();
  }
  expect(count()).toBe(0);expect(workers()).toEqual([]);
});
it("plans nothing with Tasks from Home switched off, before or while the plan is made, and nothing for a message that stays here",async()=>{
  updateSettings(ctx.db,{models:{autoTaskProposals:false}});
  const before=decisions().length,disabled=await ask("Explicit real work");
  expect(disabled.status).toBe(200);expect(decisions()).toHaveLength(before);expect(count()).toBe(0);
  updateSettings(ctx.db,{models:{autoTaskProposals:true}});
  const local=await call("POST","/api/home/ask",await draft("Explicit real work","solum-local",true));
  expect(local.status).toBe(200);expect(decisions()).toHaveLength(before);expect(count()).toBe(0);
  const pending=ask("SLOW real work");
  await vi.waitFor(()=>expect(existsSync(join(dir,"waiting"))).toBe(true),{timeout:5000});
  updateSettings(ctx.db,{models:{autoTaskProposals:false}});
  writeFileSync(join(dir,"release"),"release");
  await pending;
  expect(count()).toBe(0);expect(workers()).toEqual([]);
});
it("a message that the user stops never becomes a Task, and the same one cannot be sent again",async()=>{
  const sent=await draft("SLOW real work"),pending=call("POST","/api/home/ask",sent);
  await vi.waitFor(()=>expect(existsSync(join(dir,"waiting"))).toBe(true),{timeout:5000});
  const active=(await call("GET","/api/home/conversation")).data.active;expect(active.id).toBeTruthy();
  expect((await call("POST","/api/home/cancel",{id:active.id})).status).toBe(200);
  writeFileSync(join(dir,"release"),"release");
  await pending;
  expect(count()).toBe(0);expect(workers()).toEqual([]);
  expect((await call("POST","/api/home/ask",sent)).status).toBe(409);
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
  expect(workers()).toEqual([]);
  console.log("canonical one-call synthetic",JSON.stringify({ordinaryBytes:first[0].__bytes,followupBytes:second[0].__bytes,ordinaryCalls:first.length,followupCalls:second.length}));
});

/** Two workers that the message names, each with an exact model. */
async function named(){
  const result=await ask("Named parallel real work");
  expect(result.status).toBe(200);expect(result.data.taskProposal).toBeTruthy();
  const offered=decisions().at(-1).offer.recipients.map((item:{id:string})=>item.id);
  expect(offered).toEqual(expect.arrayContaining(["claude","claude/sonnet","codex","codex/fixture-codex"]));
  expect(offered).not.toContain("codex/fixture-codex/fast");
  const shown=await task(result.data.taskProposal.runId);
  expect(shown.run.plan.workers.map((worker:{destination:{model:string}})=>worker.destination.model)).toEqual(["claude/sonnet","codex/fixture-codex"]);
  return {id:shown.run.id as string,shown,conversationId:result.data.conversation.id};
}
it("runs exact named Claude and Codex workers concurrently, without a budget, and keeps what each one returned",async()=>{
  ctx.db.sqlite.prepare("DELETE FROM settings WHERE key='models.monthlyBudgetUsd'").run();
  const {roles}=getSettings(ctx.db).models;
  updateSettings(ctx.db,{models:{roles:Object.fromEntries(Object.keys(roles).map(role=>[role,{effort:"high"}]))}});hold();
  const {id,shown,conversationId}=await named();
  expect(shown.run.plan).toMatchObject({main:{thinking:"default"},workers:[{thinking:"high"},{thinking:"low"}]});
  await bothAtWork();
  expect(await task(id)).toMatchObject({start:"running",workerSummary:{planned:2,sending:2,succeeded:0}});
  expect((await call("POST","/api/task-runs/"+id+"/start",{})).status).toBe(409);
  const ca=JSON.parse(readFileSync(join(dir,"claude-worker"),"utf8")),co=JSON.parse(readFileSync(join(dir,"codex-worker"),"utf8"));
  expect(ca.args).toContain("sonnet");expect(co.args).toContain("fixture-codex");
  expect(ca.args[ca.args.indexOf("--effort")+1]).toBe("high");
  expect(co.args).toContain('model_reasoning_effort="low"');
  const now=/\nNow: [^\n]+/,told=(worker:string)=>taskWorkerRequest(ctx.db,new TaskAdmissions(ctx.db).read(id),worker),a=told("a"),b=told("b");
  expect(ca.raw).toBe(a.prompt);expect(ca.system.replace(now,"")).toBe(a.system);
  expect(co.raw.replace(now,"")).toBe(b.system+"\n\n"+b.prompt);
  letGo();
  expect(await over(id)).toMatchObject({start:"finished",workerSummary:{planned:2,succeeded:2,sending:0},dispatch:{workers:[{state:"succeeded",result:"Claude synthetic worker result"},{state:"succeeded",result:"Codex synthetic worker result"}]}});
  const home=await call("GET","/api/home/conversation");expect(home.data.conversation.id).toBe(conversationId);
  expect(home.data.turns[0].tools[0].taskProposal.runId).toBe(id);
},15000);
it.each(["the chat","its record"])("a named worker that fails is failed beside the result of the other one, and is only asked again on a press in %s",async where=>{
  writeFileSync(join(dir,"codex-fails"),"");
  const {id}=await named();await over(id);
  // First the answer from what there is, and then it can run again.
  await vi.waitFor(async()=>expect((await task(id)).again).toBe(true),{timeout:5000});
  expect(await task(id)).toMatchObject({start:"finished",workerSummary:{succeeded:1,failed:1},dispatch:{workers:[{state:"succeeded",result:"Claude synthetic worker result"},{state:"failed",reason:"no_answer"}]}});
  rmSync(join(dir,"codex-fails"));rmSync(join(dir,"claude-worker"));
  // Only the one that had nothing.
  expect((await call("POST",where==="the chat"?`/api/task-runs/${id}/again`:`/api/task-runs/for/${(await task(id)).run.recordId}/start`,{})).status).toBe(200);
  expect((await over(id)).workerSummary.succeeded).toBe(2);expect(workers()).toEqual(["codex"]);
},15000);
it("another program does the part that came to nothing when nobody was named for it, and the Task tells who had it",async()=>{
  writeFileSync(join(dir,"codex-fails"),"");
  const {runId}=(await ask(splitQuestion)).data.taskProposal,done=await over(runId);
  expect(workers()).toEqual(["claude","codex"]);expect(done.workerSummary).toMatchObject({planned:2,succeeded:2});
  expect(done.run.plan.workers).toMatchObject([{destination:{model:"claude/sonnet"}},{destination:{model:"claude/sonnet"},fallback:[],tried:[{model:"codex"}]}]);
  expect(logs().filter(row=>row.inputs).map(row=>row.instruction).sort()).toEqual(["의견을 비교해 줘.","표에 있는 요금을 추출해 줘."]);
},15000);
it("explicit cancel reaches concurrent workers and durable receipt never reports fabricated successful results",async()=>{
  hold();const {id}=await named();await bothAtWork();
  expect((await call("POST","/api/task-runs/"+id+"/cancel",{})).status).toBe(200);
  const final=await over(id);
  expect(final.run.state).toBe("cancelled");expect(final.workerSummary.succeeded).toBe(0);
  expect(final.dispatch.workers.every((worker:{state:string;result?:string})=>worker.state==="cancelled"&&!worker.result)).toBe(true);
  expect((await call("POST","/api/task-runs/"+id+"/start",{})).status).toBe(409);
},15000);

it("a Task goes on without the one who asked for it, and every client sees it at work and when it is over",async()=>{
  hold();const {id,conversationId}=await named();await bothAtWork();
  const live=await call("GET","/api/activity");
  const mine=(item:{taskRunId?:string})=>item.taskRunId===id;
  expect(live.data.items.filter(mine)).toMatchObject([{kind:"task",taskRecordId:expect.any(String),workers:2,status:"running"}]);
  letGo();await over(id);
  expect((await call("GET","/api/home/conversation")).data.conversation.id).toBe(conversationId);
  // It is at work until its answer is in the chat.
  await vi.waitFor(async()=>expect((await call("GET","/api/activity")).data.recent.filter(mine)).toMatchObject([{kind:"task",status:"done"}]));
  // One row for the whole Task, and nothing for the chat that began it.
  const finished=await call("GET","/api/activity/finished");
  expect(finished.data.items.filter((item:{kind:string})=>item.kind!=="job")).toMatchObject([{kind:"task",taskRunId:id,status:"done"}]);
  expect((await call("GET","/api/activity/finished?before="+encodeURIComponent(finished.data.items.at(-1).startedAt))).data.items).toEqual([]);
  for(const wrong of ["before=yesterday","after=1"])expect((await call("GET","/api/activity/finished?"+wrong)).status).toBe(400);
},15000);

it("starts no named worker of a program whose limit is reached, whether the user or the plan has set it",async()=>{
  updateSettings(ctx.db,{models:{monthlyBudgetUsd:0,tokenLimits:{codex:99}}});used({model:"codex",inputTokens:99});
  const {id,shown}=await named(),press=()=>call("POST","/api/task-runs/"+id+"/start",{});
  expect(shown.startBlocker).toMatchObject({params:{name:"Codex",reason:{key:"Your limit of {limit} tokens a month for it is reached."}}});
  expect((await press()).status).toBe(409);
  updateSettings(ctx.db,{models:{tokenLimits:{codex:0}}});
  expect((await task(id)).startBlocker).toBeUndefined();
  const now=new Date();new LimitLog(ctx.db).save("claude",[{window:"seven_day",usedPct:100,reached:true,resetsAt:new Date(now.getTime()+86_400_000).toISOString()}],{now,answered:false});
  expect((await task(id)).startBlocker).toMatchObject({params:{name:"Claude Code",reason:{key:"Its {window} limit is used up. It resets on {resetsAt}."}}});
  const refused=await press();
  expect([refused.status,refused.data.error]).toEqual([409,expect.stringContaining("Claude Code: Its weekly limit is used up.")]);
  expect(workers()).toEqual([]);
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM task_api_starts").get()?.n).toBe(0);
});
