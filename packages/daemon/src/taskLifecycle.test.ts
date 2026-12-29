import http from "node:http";
import { createHash,randomBytes } from "node:crypto";
import { chmodSync, existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { OneDb,updateSettings,workspaceKey,Conversations,type TaskPlannerScope,type Destination,type TaskAdmissionRequest } from "@solum/core";
import { TaskLifecycle } from "./taskLifecycle.js";
import { createSolumServer,type SolumContext } from "./app.js";
import { managedHttpVerifier,MANAGED_NONCE_HEADER,MANAGED_HTTP_HEADER } from "./managedLaunch.js";

let dir:string,db:OneDb,api:TaskLifecycle,bin:string;
const signal=()=>new AbortController().signal;
const claude:Destination={model:"claude",place:{at:"provider",name:"Claude"}},codex:Destination={model:"codex",place:{at:"provider",name:"Codex"}};
const fixture=(submissionId:string):TaskAdmissionRequest=>{
  const request="Synthetic direct task",ref={kind:"direct_request" as const,id:submissionId,digest:createHash("sha256").update(request).digest("hex")};
  const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref],budget:{maxTokens:100,maxCostMicros:1000}});
  return {submissionId,title:"Synthetic task",request,plan:{main:route(claude),workers:[claude,codex].map((destination,i)=>({id:String(i),role:"fixture",instruction:"Synthetic instruction",dependsOn:[],deadlineMs:15_000,...route(destination)})),maxConcurrent:2,budget:{maxTokens:300,maxCostMicros:3000},localOnly:false}};
};
const approve=(api:TaskLifecycle,id:string)=>({payloadDigests:api.inspect(id).payloads.map(item=>item.digest),acceptsSoftBudget:true});
const install=(name:string,output:string)=>{
  const other=name==="claude"?"codex":"claude";
  const file=join(bin,name);
  writeFileSync(file,`#!${process.execPath}\nconst fs=require('node:fs');fs.readFileSync(0);fs.writeFileSync(${JSON.stringify(join(dir,name+".started"))},'started');const until=Date.now()+10000;const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,other+".started"))})){clearInterval(t);${output}}else if(Date.now()>until){clearInterval(t);process.exitCode=9}},20)`);
  chmodSync(file,0o755);
};
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"solum-task-api-"));bin=join(dir,"bin");mkdirSync(bin);db=new OneDb({workspaceDir:join(dir,"workspace")});
  vi.stubEnv("PATH",bin);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");
  updateSettings(db,{models:{monthlyBudgetUsd:0.01}});api=new TaskLifecycle(db);
});
afterEach(async()=>{await api.close();db.close();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});});
it("admission and inspect do not dispatch; one explicit exact start runs two fake providers concurrently",async()=>{
  install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"A",usage:{input_tokens:2,output_tokens:1},total_cost_usd:0.000002}))');
  install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"B"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:3,output_tokens:1}}))');
  const run=api.admit(fixture("one"));expect(api.admit(fixture("one")).id).toBe(run.id);
  const exact=approve(api,run.id);expect(exact.payloadDigests).toHaveLength(2);expect(existsSync(join(dir,"claude.started"))).toBe(false);
  await expect(api.start(run.id,{...exact,payloadDigests:[exact.payloadDigests[0]]},signal())).rejects.toThrow("changed");
  const other=api.admit(fixture("two")),second=approve(api,other.id);
  const pending=api.start(run.id,exact,signal());
  const secondDb=new OneDb({workspaceDir:db.workspaceDir}),otherApi=new TaskLifecycle(secondDb);
  try{await expect(otherApi.start(other.id,second,signal())).rejects.toThrow("running");}
  finally{await otherApi.close();secondDb.close();}
  const done=await pending;expect(done.start).toBe("finished");expect(done.dispatch.workers.map(w=>[w.state,w.result])).toEqual([["succeeded","A"],["succeeded","B"]]);
  await expect(api.start(run.id,exact,signal())).rejects.toThrow("changed");
});
it("same-tick privacy reversal invalidates an admitted payload, and a copied prior start is never replayed",async()=>{
  const run=api.admit(fixture("one")),exact=approve(api,run.id);
  db.setSetting("privacy.homeLocalOnly",true);db.setSetting("privacy.homeLocalOnly",false);
  await expect(api.start(run.id,exact,signal())).rejects.toThrow("changed");
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  const other=api.admit(fixture("other"));
  db.sqlite.prepare("INSERT INTO task_api_starts VALUES(?,?,'running',?,?)").run(run.id,run.workspace,3000,new Date().toISOString());
  const reopened=new TaskLifecycle(db);
  await expect(reopened.start(other.id,approve(reopened,other.id),signal())).rejects.toThrow("running");
  await reopened.close();
});
it("rejects insufficient aggregate monthly budget and cancellation has no later start",async()=>{
  updateSettings(db,{models:{monthlyBudgetUsd:0.002}});
  const run=api.admit(fixture("one"));
  await expect(api.start(run.id,approve(api,run.id),signal())).rejects.toThrow("monthly budget");
  api.cancel(run.id);
  expect(api.inspect(run.id).run.state).toBe("cancelled");expect(api.inspect(run.id).payloads).toEqual([]);
  expect(existsSync(join(dir,"codex.started"))).toBe(false);
});

it("requires actual managed proof, exact current workspace and explicit direct request header",async()=>{
  const context={db,workspaceKey:workspaceKey(db),chatQueue:{consent:()=>""},followSettings:async()=>{}} as unknown as SolumContext;
  const challenge=randomBytes(32).toString("hex"),token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const unmanaged=createSolumServer(context),server=createSolumServer(context,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));
  for(const s of [unmanaged,server])await new Promise<void>(resolve=>s.listen(0,"127.0.0.1",resolve));
  const port=(server.address() as import("node:net").AddressInfo).port;
  const unsecured=(unmanaged.address() as import("node:net").AddressInfo).port;
  const call=async(headers:Record<string,string>)=>{
    const agent=new http.Agent({keepAlive:true,maxSockets:1});
    const request=(path:string,method:string,headers:Record<string,string>,body?:string)=>new Promise<{status?:number;body:string}>((resolve,reject)=>{
      const req=http.request({host:"127.0.0.1",port,path,method,headers,agent},res=>{
        let body="";res.on("data",chunk=>body+=chunk);res.on("end",()=>resolve({status:res.statusCode,body}));
      });req.on("error",reject);req.end(body);
    });
    try{
      expect((await request("/api/managed-proof","GET",{[MANAGED_NONCE_HEADER]:randomBytes(32).toString("hex")})).status).toBe(204);
      const body=JSON.stringify(fixture("http"));
      return await request("/api/task-runs","POST",{[MANAGED_HTTP_HEADER]:token,"Content-Type":"application/json","Content-Length":String(Buffer.byteLength(body)),...headers},body);
    }finally{agent.destroy();}
  };
  try{
    expect((await fetch(`http://127.0.0.1:${unsecured}/api/task-runs`,{method:"POST",headers:{"X-Solum-Request":"1","X-Solum-Workspace":context.workspaceKey}})).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}/api/task-runs`,{method:"POST"})).status).toBe(401);
    expect((await call({"X-Solum-Request":"1"})).status).toBe(403);
    expect((await call({"X-Solum-Workspace":"wrong","X-Solum-Request":"1"})).status).toBe(409);
    expect((await call({"X-Solum-Workspace":context.workspaceKey})).status).toBe(403);
    expect((await call({"X-Solum-Workspace":context.workspaceKey,"X-Solum-Request":"1"})).status).toBe(200);
    expect(existsSync(join(dir,"claude.started"))).toBe(false);
  }finally{for(const s of [unmanaged,server]){s.closeAllConnections();await new Promise<void>(resolve=>s.close(()=>resolve()));}await context.taskLifecycle?.close();}
});

it("reserves configured provider tokens and monthly cost across independent completed Task starts",async()=>{
  updateSettings(db,{models:{tokenLimits:{claude:150,codex:150},monthlyBudgetUsd:0.01}});
  const old=api.admit(fixture("old"));
  db.sqlite.prepare("INSERT INTO task_api_starts VALUES(?,?,'finished',?,?)").run(old.id,old.workspace,3000,new Date().toISOString());
  db.sqlite.prepare("INSERT INTO task_api_tokens VALUES(?,?,?)").run(old.id,"claude",100);
  const run=api.admit(fixture("one"));
  await expect(api.start(run.id,approve(api,run.id),signal())).rejects.toThrow("provider token budget");
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  updateSettings(db,{models:{tokenLimits:{},monthlyBudgetUsd:0.005}});
  const next=api.admit(fixture("two"));
  await expect(api.start(next.id,approve(api,next.id),signal())).rejects.toThrow("monthly budget");
});

it("selected LLM tool creates only one inert Task in its direct conversation; trusted exact current grant starts workers",async()=>{
  const drafts=new Conversations(db),conversationId=db.transaction(()=>drafts.touch(undefined,"Synthetic direct task","claude",false))!;
  const scope:TaskPlannerScope={source:"direct_user_turn",workspace:workspaceKey(db),conversationId,turnId:"user-turn",directMessage:"Synthetic direct task",allowCreate:true,localOnly:false,
    main:{destination:claude,budget:{maxTokens:100,maxCostMicros:1000}},recipients:[claude,codex].map((destination,i)=>({id:String(i),destination,budget:{maxTokens:100,maxCostMicros:1000},maxWorkers:1})),
    maxWorkers:2,maxConcurrent:2,budget:{maxTokens:300,maxCostMicros:3000}};
  const raw={tool:"plan_task",title:"LLM proposed task",maxConcurrent:2,workers:["0","1"].map(id=>({id,recipient:id,role:"fixture",instruction:"Synthetic instruction",dependsOn:[],deadlineMs:15000,budget:{maxTokens:100,maxCostMicros:1000}}))};
  let live=true;const current=()=>live;
  const run=api.admitPlanned(raw,scope,current);
  expect(api.admitPlanned(raw,scope,current).id).toBe(run.id);
  expect(()=>api.admitPlanned({...raw,title:"different proposal"},scope,current)).toThrow("another request");
  expect(run.conversationId).toBe(conversationId);expect(db.getRecord(run.recordId)?.body).toBe(scope.directMessage);
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  const allowed=new Set(api.inspect(run.id).payloads.map(p=>p.digest));
  await expect(api.startPlanned(run.id,scope,current,{acceptsSoftBudget:true,permits:()=>false},signal())).rejects.toThrow("approval");
  live=false;
  await expect(api.startPlanned(run.id,scope,current,{acceptsSoftBudget:true,permits:p=>allowed.has(p.digest)},signal())).rejects.toThrow("approval");
  expect(()=>api.admitPlanned(raw,scope,current)).toThrow("enabled");
  live=true;
  install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"A",usage:{input_tokens:2,output_tokens:1},total_cost_usd:0.000002}))');
  install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"B"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:3,output_tokens:1}}))');
  const done=await api.startPlanned(run.id,scope,current,{acceptsSoftBudget:true,permits:p=>allowed.has(p.digest)},signal());
  expect(done.dispatch.workers.map(w=>w.state)).toEqual(["succeeded","succeeded"]);
});
