import http from "node:http";
import { createHash,randomBytes } from "node:crypto";
import { existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { ChannelRuntime,LimitLog,MemoryHub,Notices,OneDb,SchedulerEngine,UsageLog,updateSettings,workspaceKey,Conversations,LiveBoard,setPartOf,assembleLiveActivity,beginIncognito,endIncognito,type TaskPlannerScope,type Destination,type TaskAdmissionRequest } from "@solum/core";
import { ownJobReach } from "./ownJobReach.js";
import { TaskLifecycle } from "./taskLifecycle.js";
import { liveActivity } from "./activity.js";
import { createSolumServer,type SolumContext } from "./app.js";
import { managedHttpVerifier,MANAGED_NONCE_HEADER,MANAGED_HTTP_HEADER } from "./managedLaunch.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir:string,db:OneDb,api:TaskLifecycle,bin:string;
const claude:Destination={model:"claude",place:{at:"provider",name:"Claude Code"}},codex:Destination={model:"codex",place:{at:"provider",name:"Codex"}};
const fixture=(submissionId:string):TaskAdmissionRequest=>{
  const request="Synthetic direct task",ref={kind:"direct_request" as const,id:submissionId};
  const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref]});
  return {submissionId,title:"Synthetic task",request,plan:{main:route(claude),workers:[claude,codex].map((destination,i)=>({id:String(i),role:"fixture",instruction:"Synthetic instruction",dependsOn:[],deadlineMs:15_000,...route(destination)})),maxConcurrent:2,localOnly:false}};
};
/** How it stands once nothing of it is at work any more. */
const over=async(of:TaskLifecycle,id:string)=>{await vi.waitFor(()=>expect(of.inspect(id).start).toBe("finished"),{timeout:15_000,interval:20});return of.inspect(id);};
const startAndWait=(of:TaskLifecycle,id:string)=>{of.start(id);return over(of,id);};
const install=(name:string,output:string,hold=false)=>{
  const other=name==="claude"?"codex":"claude";
  const file=join(bin,name);
  writeFileSync(file,`#!${process.execPath}\nconst fs=require('node:fs');fs.readFileSync(0);fs.writeFileSync(${JSON.stringify(join(dir,name+".started"))},'started');const until=Date.now()+10000;const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir,other+".started"))})&&(!${hold}||fs.existsSync(${JSON.stringify(join(dir,"release"))}))){clearInterval(t);${output}}else if(Date.now()>until){clearInterval(t);process.exitCode=9}},20)`);
  runnable(file);
};
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"solum-task-api-"));bin=join(dir,"bin");mkdirSync(bin);db=new OneDb({workspaceDir:join(dir,"workspace")});
  vi.stubEnv("PATH",bin);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");
  updateSettings(db,{models:{monthlyBudgetUsd:0.01}});api=new TaskLifecycle(db);
});
afterEach(async()=>{await api.close();db.close();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true, maxRetries: 10});});
it("putting it down and looking at it sends nothing; one start runs two fake providers concurrently",async()=>{
  install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"A",usage:{input_tokens:2,output_tokens:1},total_cost_usd:0.000002}))');
  install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"B"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:3,output_tokens:1}}))');
  const run=api.admit(fixture("one"));expect(api.admit(fixture("one")).id).toBe(run.id);
  expect(api.inspect(run.id)).toMatchObject({start:"not_started"});expect(existsSync(join(dir,"claude.started"))).toBe(false);
  const other=api.admit(fixture("two"));
  expect(api.start(run.id)).toMatchObject({start:"running",startedAt:expect.any(String)});
  const secondDb=new OneDb({workspaceDir:db.workspaceDir}),otherApi=new TaskLifecycle(secondDb);
  // Another Task runs beside it, also from another program. The same one never begins twice.
  try{
    otherApi.start(other.id);
    expect(()=>otherApi.start(run.id)).toThrow("cannot start any more");
    expect((await over(otherApi,other.id)).dispatch.workers.map(({state})=>state)).toEqual(["succeeded","succeeded"]);
  }finally{await otherApi.close();secondDb.close();}
  const done=await over(api,run.id);expect(done).not.toHaveProperty("startedAt");expect(done.dispatch.workers.map(w=>[w.state,w.result])).toEqual([["succeeded","A"],["succeeded","B"]]);
  // The bell says so once, and leads to the record.
  expect((await new Notices(db,new MemoryHub(db.workspaceDir)).list()).notices.filter(notice=>notice.kind==="task_ended"&&notice.recordId===run.recordId)).toMatchObject([{id:`task:${run.id}`,recordId:run.recordId,title:"Synthetic task",outcome:"done",seen:false}]);
  expect(()=>api.start(run.id)).toThrow("cannot start any more");
});
it("starts nothing that leaves this computer while Home chats stay on it, and a start of before is never done again",async()=>{
  const run=api.admit(fixture("one"));
  db.setSetting("privacy.homeLocalOnly",true);
  expect(api.inspect(run.id).startBlocker).toEqual({key:"Home chats stay on this computer, so this task cannot go out. You can change that in Privacy & Security."});
  expect(()=>api.start(run.id)).toThrow("Home chats stay on this computer");
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  // It waited, and it is as good as before once nothing stands in its way.
  db.setSetting("privacy.homeLocalOnly",false);expect(api.inspect(run.id).startBlocker).toBeUndefined();
  const other=api.admit(fixture("other"));
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'running',?,?)").run(run.id,run.workspace,3000,new Date().toISOString());
  const reopened=new TaskLifecycle(db);
  // One whose owner nobody knows holds up no other one.
  expect(reopened.inspect(other.id).startBlocker).toBeUndefined();
  expect(reopened.settleCutOff()).toBe(1);expect(reopened.inspect(other.id).startBlocker).toBeUndefined();
  expect(()=>reopened.start(run.id)).toThrow("cannot start any more");
  await reopened.close();
});
it("starts nothing once the budget of the month is used up, and cancellation has no later start",async()=>{
  new UsageLog(db).record({at:new Date().toISOString(),model:"codex",task:"chat",reason:"",status:"ok",inputTokens:1,cachedInputTokens:0,outputTokens:1,costUsd:0.002,usageSource:"measured",durationMs:1});
  updateSettings(db,{models:{monthlyBudgetUsd:0.002}});
  const run=api.admit(fixture("one"));
  expect(()=>api.start(run.id)).toThrow("This month's budget of $0.002 is used up.");
  api.cancel(run.id);
  expect(api.inspect(run.id).run.state).toBe("cancelled");expect(api.inspect(run.id)).not.toHaveProperty("startBlocker");
  updateSettings(db,{models:{monthlyBudgetUsd:1}});expect(()=>api.start(run.id)).toThrow("cannot start any more");
  expect(existsSync(join(dir,"codex.started"))).toBe(false);
});

it("requires actual managed proof, exact current workspace and explicit direct request header",async()=>{
  const context={db,workspaceKey:workspaceKey(db),chatQueue:{consent:()=>""},followSettings:async()=>{},
    taskLifecycle:new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);return {text:"done",status:"succeeded"};}}))} as unknown as SolumContext;
  const challenge=randomBytes(32).toString("hex"),token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const unmanaged=createSolumServer(context),server=createSolumServer(context,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));
  for(const s of [unmanaged,server])await new Promise<void>(resolve=>s.listen(0,"127.0.0.1",resolve));
  const port=(server.address() as import("node:net").AddressInfo).port;
  const unsecured=(unmanaged.address() as import("node:net").AddressInfo).port,run=context.taskLifecycle!.admit(fixture("http")),path=`/api/task-runs/${run.id}/start`;
  const call=async(headers:Record<string,string>)=>{
    const agent=new http.Agent({keepAlive:true,maxSockets:1});
    const request=(path:string,method:string,headers:Record<string,string>,body?:string)=>new Promise<{status?:number;body:string}>((resolve,reject)=>{
      const req=http.request({host:"127.0.0.1",port,path,method,headers,agent},res=>{
        let body="";res.on("data",chunk=>body+=chunk);res.on("end",()=>resolve({status:res.statusCode,body}));
      });req.on("error",reject);req.end(body);
    });
    try{
      expect((await request("/api/managed-proof","GET",{[MANAGED_NONCE_HEADER]:randomBytes(32).toString("hex")})).status).toBe(204);
      return await request(path,"POST",{[MANAGED_HTTP_HEADER]:token,"Content-Type":"application/json","Content-Length":"2",...headers},"{}");
    }finally{agent.destroy();}
  };
  try{
    expect((await fetch(`http://127.0.0.1:${unsecured}${path}`,{method:"POST",headers:{"X-Solum-Request":"1","X-Solum-Workspace":context.workspaceKey}})).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}${path}`,{method:"POST"})).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${unsecured}/api/task-runs/access`,{headers:{"X-Solum-Request":"1","X-Solum-Workspace":context.workspaceKey}})).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}/api/task-runs/access`)).status).toBe(401);
    expect((await call({"X-Solum-Request":"1"})).status).toBe(403);
    expect((await call({"X-Solum-Workspace":"wrong","X-Solum-Request":"1"})).status).toBe(409);
    expect((await call({"X-Solum-Workspace":context.workspaceKey})).status).toBe(403);
    expect(context.taskLifecycle!.inspect(run.id).start).toBe("not_started");
    expect((await call({"X-Solum-Workspace":context.workspaceKey,"X-Solum-Request":"1"})).status).toBe(200);
    await over(context.taskLifecycle!,run.id);
  }finally{for(const s of [unmanaged,server]){s.closeAllConnections();await new Promise<void>(resolve=>s.close(()=>resolve()));}await context.taskLifecycle?.close();}
});

it("counts only what was really used: what an older version set aside for a run stops no later one",async()=>{
  updateSettings(db,{models:{tokenLimits:{claude:150,codex:150},monthlyBudgetUsd:0.01}});
  const old=api.admit(fixture("old"));
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'finished',?,?)").run(old.id,old.workspace,3_000_000,new Date().toISOString());
  db.sqlite.prepare("INSERT INTO task_api_tokens VALUES(?,?,?)").run(old.id,"claude",1_000_000);
  const run=api.admit(fixture("one"));
  expect(api.inspect(run.id).startBlocker).toBeUndefined();
});

it("starts what a message has ordered at once, one time, and only together with what is written into the chat",async()=>{
  await api.close();const sent:string[]=[];
  api=new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);sent.push(worker.id);return {text:"Answer "+worker.id,status:"succeeded"};}}));
  const chats=new Conversations(db),conversationId=db.transaction(()=>chats.touch(undefined,"Synthetic direct task","claude",false))!;
  const scope:TaskPlannerScope={source:"direct_user_turn",workspace:workspaceKey(db),conversationId,turnId:"user-turn",directMessage:"Synthetic direct task",allowCreate:true,localOnly:false,
    main:{destination:claude},recipients:[claude,codex].map((destination,i)=>({id:String(i),name:destination.model,destination})),maxWorkers:2};
  const raw={tool:"plan_task",title:"Planned by the model",workers:["0","1"].map(id=>({id,recipient:id,role:"fixture",instruction:"Synthetic instruction",dependsOn:[]}))};
  let live=true;const current=()=>live,tasks=()=>db.listRecords({type:"task"});
  // What fails while the chat is written takes the Task back, and nothing has gone out.
  expect(()=>api.commitPlanned(raw,scope,current,(_run,start)=>{expect(start()).toBe(true);throw Error("The chat is full");})).toThrow("The chat is full");
  expect(tasks()).toEqual([]);expect(sent).toEqual([]);
  const run=api.commitPlanned(raw,scope,current,(run,start)=>{expect(start()).toBe(true);expect(sent).toEqual([]);return run;});
  expect(run.conversationId).toBe(conversationId);expect(db.getRecord(run.recordId)).toMatchObject({title:"Planned by the model",body:scope.directMessage});
  // The same order that comes twice is one order, and another one under its name is refused.
  expect(api.commitPlanned(raw,scope,current,(again,start)=>[again.id,start()])).toEqual([run.id,false]);
  expect(()=>api.commitPlanned({...raw,title:"Something else"},scope,current,run=>run)).toThrow("another request");
  live=false;expect(()=>api.commitPlanned(raw,{...scope,turnId:"later"},current,run=>run)).toThrow();
  expect((await over(api,run.id)).dispatch.workers.map(({state})=>state)).toEqual(["succeeded","succeeded"]);expect(sent.sort()).toEqual(["0","1"]);expect(tasks()).toHaveLength(1);
});
it("keeps what could not start, says why, and starts it on a press once that is over",async()=>{
  await api.close();let sent=0;
  api=new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);sent++;return {text:"done",status:"succeeded"};}}));
  new UsageLog(db).record({at:new Date().toISOString(),model:"codex",task:"chat",reason:"",status:"ok",inputTokens:1,cachedInputTokens:0,outputTokens:1,costUsd:0.002,usageSource:"measured",durationMs:1});
  updateSettings(db,{models:{monthlyBudgetUsd:0.002}});
  const conversationId=db.transaction(()=>new Conversations(db).touch(undefined,"Synthetic direct task","claude",false))!;
  const scope:TaskPlannerScope={source:"direct_user_turn",workspace:workspaceKey(db),conversationId,turnId:"user-turn",directMessage:"Synthetic direct task",allowCreate:true,localOnly:false,
    main:{destination:claude},recipients:[{id:"0",name:"claude",destination:claude}],maxWorkers:1};
  const run=api.commitPlanned({tool:"plan_task",title:"Later",workers:[{id:"0",role:"fixture",instruction:"Synthetic instruction",dependsOn:[]}]},scope,()=>true,(run,start)=>{expect(start()).toBe(false);return run;});
  expect(api.inspect(run.id)).toMatchObject({start:"not_started",startBlocker:{key:"{name}: {reason}"}});
  expect(api.ownWork(run.recordId).chat).toEqual({runId:run.id,pending:true});expect(()=>api.requireFree(run.recordId)).toThrow("has not started");
  updateSettings(db,{models:{monthlyBudgetUsd:1}});
  expect(api.inspect(run.id).startBlocker).toBeUndefined();expect(sent).toBe(0);
  await startAndWait(api,run.id);expect(sent).toBe(1);
});

it("projects actual heterogeneous workers and linked parallel projects; tray is active only during owned sends, terminal receipts expire",async()=>{
  const p1=db.createRecord({type:"project",title:"Project A",status:"in_progress",provenance:"user_direct"}),p2=db.createRecord({type:"project",title:"Project B",status:"in_progress",provenance:"user_direct"});
  const projects=[p1,p2].map(({id,title})=>({id,title}));
  const one=api.admit({...fixture("live-one"),title:"Project A work"}),two=api.admit({...fixture("live-two"),title:"Another task"});
  setPartOf(db,one.recordId,p2.id,true);setPartOf(db,two.recordId,p1.id,true);
  const context={db,workspaceKey:workspaceKey(db),taskLifecycle:api,live:new LiveBoard(),followSettings:async()=>{},
    chatQueue:{consent:()=>"",open:()=>[]},inbox:{agents:()=>[]},scheduler:{runningJobs:()=>[]},repriseImport:{current:()=>undefined}} as unknown as SolumContext;
  const tray=createSolumServer(context);await new Promise<void>(resolve=>tray.listen(0,"127.0.0.1",resolve));
  const port=(tray.address() as import("node:net").AddressInfo).port;
  const readTray=async()=>await (await fetch(`http://127.0.0.1:${port}/api/tray-status`)).json() as {agents:boolean};
  try{
    // What has not started is nobody's work yet.
    const before=liveActivity(context);expect(before.running).toBe(0);expect(before.waiting).toBe(0);expect(before.groups).toEqual([]);
    expect((await readTray()).agents).toBe(false);
    install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"PRIVATE RESULT A",usage:{input_tokens:2,output_tokens:1},total_cost_usd:0.000002}))',true);
    install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"PRIVATE RESULT B"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:3,output_tokens:1}}))',true);
    api.start(one.id);
    await vi.waitFor(()=>expect(existsSync(join(dir,"claude.started"))&&existsSync(join(dir,"codex.started"))).toBe(true),{timeout:5000});
    const active=liveActivity(context);expect(active.awake).toBeUndefined();
    expect(liveActivity({...context,keepAwake:{on:true}} as unknown as typeof context).awake).toBe(true);
    // One row for the whole Task, however many work on it.
    expect(active.running).toBe(1);expect(active.waiting).toBe(0);
    expect(active.items).toMatchObject([{kind:"task",status:"running",task:"Project A work",workers:2,projectId:p2.id,taskRunId:one.id}]);
    expect(JSON.stringify(active)).not.toContain("Synthetic direct task");expect(JSON.stringify(active)).not.toContain("Synthetic instruction");
    expect((await readTray()).agents).toBe(true);
    writeFileSync(join(dir,"release"),"release");await over(api,one.id);
    expect((await readTray()).agents).toBe(false);
    const done=liveActivity(context);expect(done.running).toBe(0);expect(done.waiting).toBe(0);
    expect(done.recent).toMatchObject([{kind:"task",status:"done",task:"Project A work",workers:2}]);
    // Nothing is at work any more, so nothing is said of a Mac that is kept awake a moment longer.
    expect(liveActivity({...context,keepAwake:{on:true}} as unknown as typeof context).awake).toBeUndefined();
    expect(JSON.stringify(done)).not.toContain("PRIVATE RESULT");
    expect(api.activity(projects,Date.now()+660000).recent).toEqual([]);
    db.deleteRecord(one.recordId);expect(api.activity(projects).recent).toEqual([]);
  }finally{tray.closeAllConnections();await new Promise<void>(resolve=>tray.close(()=>resolve()));}
});
it("what nobody drives any more is interrupted, never a phantom worker, and only whoever has the lock writes that down",async()=>{
  const run=api.admit(fixture("orphan")),other=api.admit(fixture("new"));
  const now=Date.now();
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'running',?,?)").run(run.id,run.workspace,3000,new Date(now).toISOString());
  db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id,worker_id,ordinal,state,claim_id,owner_id,lease_until,sent_at) VALUES(?,? ,0,'sending','claim','prior-owner',?,?)").run(run.id,"0",now+60000,now);
  db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id,worker_id,ordinal,state) VALUES(?,?,1,'queued')").run(run.id,"1");
  const reopened=new TaskLifecycle(db),rows=()=>db.sqlite.prepare("SELECT state,reason FROM task_dispatch_workers WHERE run_id=? ORDER BY ordinal").all(run.id);
  const before=reopened.activity([],now),shown=assembleLiveActivity(before.live,before.recent,[]);
  expect(shown.running).toBe(0);expect(shown.items.some(item=>item.taskRunId===run.id)).toBe(false);expect(reopened.hasRunningWorkers()).toBe(false);
  expect(reopened.inspect(run.id)).toMatchObject({start:"finished",interrupted:true,again:true,dispatch:{workers:[{workerId:"0",state:"held",reason:"interrupted"},{workerId:"1",state:"held",reason:"interrupted"}]}});
  expect(reopened.ownWork(run.recordId).chat).toMatchObject({runId:run.id});expect(reopened.stateOf(run.recordId)).toMatchObject({state:"interrupted"});
  // A look changes nothing, also when the time of a worker is over by the clock: its owner counts that.
  db.sqlite.prepare("UPDATE task_dispatch_workers SET lease_until=? WHERE run_id=? AND worker_id='0'").run(now-60000,run.id);
  reopened.inspect(run.id);expect(rows()).toEqual([{state:"sending",reason:null},{state:"queued",reason:null}]);
  expect(reopened.inspect(other.id).startBlocker).toBeUndefined();
  expect(reopened.settleCutOff()).toBe(1);expect(reopened.settleCutOff()).toBe(0);
  expect(db.sqlite.prepare("SELECT state,cut_off FROM task_api_starts WHERE run_id=?").get(run.id)).toEqual({state:"finished",cut_off:1});
  expect(rows()).toEqual([{state:"held",reason:"interrupted"},{state:"held",reason:"interrupted"}]);
  expect(reopened.activity([]).recent.filter(item=>item.taskRunId===run.id).map(item=>item.status)).toEqual(["interrupted"]);
  expect(reopened.inspect(other.id).startBlocker).toBeUndefined();
  // There is nothing to stop any more, so a late press on Cancel does not rename it.
  reopened.cancel(run.id);expect(reopened.inspect(run.id)).toMatchObject({interrupted:true,again:true});
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  await reopened.close();
});
it("what the user cancels is cancelled and nothing else",async()=>{
  const run=api.admit(fixture("cancel-live"));
  install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"A"}))',true);
  install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"B"}}))',true);
  api.start(run.id);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude.started"))&&existsSync(join(dir,"codex.started"))).toBe(true),{timeout:5000});
  expect(api.hasRunningWorkers()).toBe(true);expect(api.works()).toBe(true);
  api.cancel(run.id);await vi.waitFor(()=>expect(api.hasRunningWorkers()||api.works()).toBe(false));const ended=await over(api,run.id);
  expect(api.hasRunningWorkers()).toBe(false);expect(api.works()).toBe(false);
  expect(ended.run.state).toBe("cancelled");expect(ended.dispatch.workers.map(({state})=>state)).toEqual(["cancelled","cancelled"]);
  expect(ended).not.toHaveProperty("again");expect(ended).not.toHaveProperty("interrupted");
  const activity=api.activity([]);expect(activity.live.some(item=>item.taskRunId===run.id)).toBe(false);
  expect(activity.recent.filter(item=>item.taskRunId===run.id).map(item=>item.status)).toEqual(["cancelled"]);
  expect(api.stateOf(run.recordId)).toMatchObject({state:"cancelled"});
  // Who stopped it knows that, so the bell says nothing.
  expect((await new Notices(db,new MemoryHub(db.workspaceDir)).list()).notices).toEqual([]);
  expect(()=>api.again(run.id)).toThrow("nothing in this task to run again");
});
it("runs again what has not come back, as it was ordered, and who has returned a result is not asked again",async()=>{
  await api.close();const sent:string[]=[];let broken=true;
  api=new TaskLifecycle(db,()=>({run:async(worker,{check})=>{
    check(worker.destination);sent.push(worker.id);
    if(worker.id==="1"&&broken)throw Error("The program ended without an answer");
    return {text:"Answer "+worker.id,status:"succeeded"};
  }}));
  const run=api.admit(fixture("again"));
  expect(()=>api.again(run.id)).toThrow("nothing in this task to run again");
  const first=await startAndWait(api,run.id);
  expect(first).toMatchObject({start:"finished",again:true,dispatch:{workers:[{state:"succeeded"},{state:"failed",reason:"no_answer"}]}});
  // The user has edited the record since then. The order stays the one that was given.
  db.updateRecord(run.recordId,{title:"Another title",body:"Another text"});broken=false;
  expect(api.again(run.id)).toMatchObject({start:"running"});
  expect(()=>api.again(run.id)).toThrow("nothing in this task to run again");
  await vi.waitFor(()=>expect(api.inspect(run.id).start).toBe("finished"));
  expect(sent.sort()).toEqual(["0","1","1"]);
  const second=api.inspect(run.id);expect(second.dispatch.workers.map(({result})=>result)).toEqual(["Answer 0","Answer 1"]);expect(second).not.toHaveProperty("again");
  expect(db.sqlite.prepare("SELECT state,cut_off,again FROM task_api_starts WHERE run_id=?").get(run.id)).toEqual({state:"finished",cut_off:0,again:1});
  // Each end of it is news of its own.
  const bell=(await new Notices(db,new MemoryHub(db.workspaceDir)).list()).notices;expect(bell.map(({id})=>id)).toEqual([`task:${run.id}:1`]);
});
it("shows what was there before a restore as it ended, and goes on with nothing of it",async()=>{
  await api.close();let asked=0;
  api=new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);asked++;return {text:"Answer "+worker.id,status:"succeeded"};}}));
  const [done,cut,waits]=["done","cut","waits"].map(id=>api.admit(fixture(id)));
  await startAndWait(api,done!.id);
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at,answer_state) VALUES(?,?,'running',0,?,'due')").run(cut!.id,cut!.workspace,new Date().toISOString());
  // Each restore sets another one.
  db.setSetting("workspace.generation","another");
  expect(api.inspect(done!.id)).toMatchObject({start:"finished",workerSummary:{succeeded:2},dispatch:{workers:[{result:"Answer 0"},{result:"Answer 1"}]}});
  expect(api.inspect(cut!.id)).toMatchObject({start:"finished",interrupted:true});expect(api.inspect(waits!.id)).toMatchObject({start:"finished",workerSummary:{succeeded:0}});
  for(const {id} of [done!,cut!,waits!]){
    const seen=api.inspect(id);expect(seen).not.toHaveProperty("again");expect(seen).not.toHaveProperty("startBlocker");expect(seen.answer?.state??"none").toBe("none");
    expect(()=>api.start(id)).toThrow("cannot start any more");expect(()=>api.again(id)).toThrow("nothing in this task to run again");expect(api.cancel(id)).toEqual(seen);
  }
  expect(asked).toBe(2);expect(()=>api.inspect("nobody")).toThrow("Task not found.");
});
it("starts a part again with somebody who has something left, and not at all when nobody who can do it has",async()=>{
  const asked:string[]=[],full=(model:string)=>new LimitLog(db).save(model,[{window:"seven_day",usedPct:100,reached:true,resetsAt:new Date(Date.now()+86_400_000).toISOString()}],{now:new Date(),answered:false});
  await api.close();api=new TaskLifecycle(db,()=>({run:async({destination},{check})=>{check(destination);asked.push(destination.model);return {text:"",status:"failed"};}}));
  const order=fixture("again");order.plan.workers=[{...order.plan.workers[0]!,fallback:[codex]}];full("claude");
  const {id}=api.admit(order);expect(api.inspect(id).startBlocker).toBeUndefined();
  await startAndWait(api,id);expect(asked).toEqual(["codex"]);
  full("codex");expect(()=>api.again(id)).toThrow("Codex: Its weekly limit is used up.");expect(asked).toEqual(["codex"]);
});
it("runs again after a stop of Solum, over the same route as every other press, and only then",async()=>{
  const old=api.admit(fixture("route"));let sent=0;
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at,finished_at) VALUES(?,?,'uncertain',?,?,?)").run(old.id,old.workspace,3000,new Date().toISOString(),new Date().toISOString());
  const context={db,workspaceKey:workspaceKey(db),chatQueue:{consent:()=>""},followSettings:async()=>{},
    taskLifecycle:new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);sent++;return {text:"done",status:"succeeded"};}}))} as unknown as SolumContext;
  const challenge=randomBytes(32).toString("hex"),token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const server=createSolumServer(context,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));const port=(server.address() as import("node:net").AddressInfo).port;
  const send=async(extra:Record<string,string>)=>{
    const agent=new http.Agent({keepAlive:true,maxSockets:1});
    const request=(path:string,method:string,headers:Record<string,string>,text?:string)=>new Promise<{status?:number;data:any}>((resolve,reject)=>{
      const req=http.request({host:"127.0.0.1",port,path,method,headers,agent},res=>{
        let text="";res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode,data:text?JSON.parse(text):undefined}));
      });req.on("error",reject);req.end(text);
    });
    try{expect((await request("/api/managed-proof","GET",{[MANAGED_NONCE_HEADER]:randomBytes(32).toString("hex")})).status).toBe(204);
      return await request(`/api/task-runs/${old.id}/again`,"POST",{[MANAGED_HTTP_HEADER]:token,"Content-Type":"application/json","Content-Length":"2",...extra},"{}");
    }finally{agent.destroy();}
  };
  try{
    expect((await send({"X-Solum-Workspace":context.workspaceKey})).status).toBe(403);
    expect((await send({"X-Solum-Request":"1","X-Solum-Workspace":"wrong"})).status).toBe(409);expect(sent).toBe(0);
    const header={"X-Solum-Request":"1","X-Solum-Workspace":context.workspaceKey};
    expect((await send(header)).status).toBe(200);
    await vi.waitFor(()=>expect(context.taskLifecycle!.inspect(old.id)).toMatchObject({start:"finished",workerSummary:{succeeded:2}}));
    expect((await send(header)).status).toBe(409);expect(sent).toBe(2);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await context.taskLifecycle?.close();}
});
it("a run that this process drives is never settled from elsewhere, and a late receipt does not bring one back that was",async()=>{
  await api.close();const answers:(()=>void)[]=[];
  api=new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);await new Promise<void>(resolve=>answers.push(resolve));return {text:"Late "+worker.id,status:"succeeded"};}}));
  const run=api.admit(fixture("owned"));api.start(run.id);
  await vi.waitFor(()=>expect(answers).toHaveLength(2));
  // By the clock on the wall their time is over, as after a sleep. Another process looks, and changes nothing.
  db.sqlite.prepare("UPDATE task_dispatch_workers SET lease_until=1 WHERE run_id=?").run(run.id);
  const otherDb=new OneDb({workspaceDir:db.workspaceDir}),other=new TaskLifecycle(otherDb);
  try{
    const rows=()=>[db.sqlite.prepare("SELECT * FROM task_api_starts WHERE run_id=?").get(run.id),db.sqlite.prepare("SELECT * FROM task_dispatch_workers WHERE run_id=?").all(run.id)],before=rows();
    other.inspect(run.id);other.activity([]);other.stateOf(run.recordId);
    expect(rows()).toEqual(before);expect(api.hasRunningWorkers()).toBe(true);expect(api.activity([]).live).toMatchObject([{status:"running",workers:2}]);
    // Then a new owner has the workspace, and the old one, which could only have lost the lock by ending, reports after all.
    other.settleCutOff();answers.forEach(answer=>answer());await api.close();
    expect(db.sqlite.prepare("SELECT state,cut_off FROM task_api_starts WHERE run_id=?").get(run.id)).toEqual({state:"finished",cut_off:1});
    expect(api.inspect(run.id).dispatch.workers.map(({state,reason})=>[state,reason])).toEqual([["held","interrupted"],["held","interrupted"]]);
  }finally{await other.close();otherDb.close();}
});
it("marks what an ordinary quit has cut off, and what the user stopped not",async()=>{
  await api.close();
  const hang=()=>new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);return new Promise(()=>{});}}));
  for(const quit of [true,false]){
    api=hang();const run=api.admit(fixture("quit-"+quit));api.start(run.id);await vi.waitFor(()=>expect(api.hasRunningWorkers()).toBe(true));
    if(quit)await api.close();else{api.cancel(run.id);await over(api,run.id);}
    expect(db.sqlite.prepare("SELECT state,cut_off FROM task_api_starts WHERE run_id=?").get(run.id)).toEqual({state:"finished",cut_off:Number(quit)});
  }
});

it("opens an old start ledger without making up a finish, and reads what it called uncertain as interrupted",async()=>{
  const legacy=new OneDb({workspaceDir:join(dir,"legacy")});
  legacy.sqlite.exec("CREATE TABLE task_api_starts(run_id TEXT PRIMARY KEY,workspace TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('running','finished','uncertain')),reserved_cost INTEGER NOT NULL,started_at TEXT NOT NULL,reconciled_at TEXT,reconciliation_digest TEXT)");
  const lifecycle=new TaskLifecycle(legacy);
  try{
    const [lost,stopped]=["lost","stopped"].map(id=>lifecycle.admit(fixture(id)));
    for(const {id} of [lost!,stopped!]){
      legacy.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'uncertain',?,?)").run(id,workspaceKey(legacy),3000,new Date().toISOString());
      for(const worker of [0,1])legacy.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id,worker_id,ordinal,state,reason,uncertain,sent_at,finished_at) VALUES(?,?,?,'held','lease_expired',1,?,?)").run(id,String(worker),worker,Date.now(),Date.now());
    }
    legacy.sqlite.prepare("UPDATE task_admissions SET state='cancelled' WHERE id=?").run(stopped!.id);
    expect(legacy.sqlite.prepare("SELECT finished_at,cut_off,again FROM task_api_starts WHERE run_id=?").get(lost!.id)).toEqual({finished_at:null,cut_off:0,again:0});
    expect(lifecycle.inspect(lost!.id)).toMatchObject({start:"finished",interrupted:true,again:true,dispatch:{workers:[{state:"held",reason:"interrupted"},{state:"held",reason:"interrupted"}]}});
    expect(lifecycle.inspect(stopped!.id)).toMatchObject({start:"finished",run:{state:"cancelled"}});expect(lifecycle.inspect(stopped!.id)).not.toHaveProperty("again");
    expect([lost!,stopped!].map(({recordId})=>lifecycle.stateOf(recordId)?.state)).toEqual(["interrupted","cancelled"]);
    // It holds up nothing and asks for nothing.
    expect(()=>lifecycle.requireFree(lost!.recordId)).not.toThrow();expect(lifecycle.activity([]).live).toEqual([]);
  }finally{await lifecycle.close();legacy.close();}
});

it("takes no Task while Solum is incognito: no admission, no record and no start",async()=>{
  install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"A"}))');
  install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"B"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:3,output_tokens:1}}))');
  const records=()=>Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type='task'").get()!.n);
  const admissions=()=>Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_admissions").get()!.n);
  beginIncognito(db,true);
  expect(()=>api.admit(fixture("in-incognito"))).toThrow(/incognito/);
  expect([records(),admissions()]).toEqual([0,0]);
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  endIncognito(db);
  // Admitted before the session: it waits, and nothing of it is started, claimed or recorded while Solum is incognito.
  const run=api.admit(fixture("before"));
  beginIncognito(db,true);
  expect(()=>api.start(run.id)).toThrow(/incognito/);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_api_starts").get()!.n).toBe(0);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_dispatch_workers").get()!.n).toBe(0);
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  // A session is still on after a restart: the same start is refused by a daemon that opens the workspace again.
  const reopened=new TaskLifecycle(db);
  try{expect(()=>reopened.start(run.id)).toThrow(/incognito/);}
  finally{await reopened.close();}
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_api_starts").get()!.n).toBe(0);
  endIncognito(db);
  // And then it can be started.
  await startAndWait(api,run.id);
  expect(existsSync(join(dir,"claude.started"))).toBe(true);
});

it("stops at the per-worker dispatch boundary when Solum goes incognito in the middle of a run",async()=>{
  await api.close();
  const sent:{runId:string;worker:string}[]=[];
  let entered=false;
  api=new TaskLifecycle(db,(_db,runId)=>({run:async(worker,{check})=>{
    // The first worker really goes out; the session begins before its receipt is written.
    check(worker.destination);sent.push({runId,worker:worker.id});
    if(!entered){entered=true;beginIncognito(db,true);}
    return {text:`done ${worker.id}`,status:"succeeded"};
  }}));
  const request="Synthetic direct task",ref={kind:"direct_request" as const,id:"dependent"};
  const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref]});
  const dependent:TaskAdmissionRequest={submissionId:"dependent",title:"Dependent task",request,
    plan:{main:route(claude),workers:[{id:"0",role:"first",instruction:"Synthetic instruction",dependsOn:[],deadlineMs:15_000,...route(claude)},
      {id:"1",role:"second",instruction:"Synthetic instruction",dependsOn:["0"],deadlineMs:15_000,...route(codex)}],maxConcurrent:1,localOnly:false}};
  const run=api.admit(dependent);
  const done=await startAndWait(api,run.id);
  expect(entered).toBe(true);
  // The worker that was already out reports; the one that depended on it never goes out, and the run is interrupted.
  expect(sent.map(item=>item.worker)).toEqual(["0"]);
  expect(done.dispatch.workers.map(worker=>[worker.workerId,worker.state,worker.sentAt===undefined])).toEqual([["0","succeeded",false],["1","held",true]]);
  expect(done.dispatch.workers[1]!.reason).toBe("interrupted");
  expect(done).toMatchObject({start:"finished",interrupted:true});
  expect(db.sqlite.prepare("SELECT state,sent_at FROM task_dispatch_workers WHERE run_id=? AND worker_id='1'").get(run.id)).toEqual({state:"held",sent_at:null});
  endIncognito(db);
  // Nothing is sent afterwards by itself: no replay, no retry of the worker that never went out.
  expect(sent).toHaveLength(1);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_api_starts WHERE state='running'").get()!.n).toBe(0);
});
it("says what each queued worker waits for, and shows the Task as one that is at work",async()=>{
  let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
  await api.close();
  api=new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);if(worker.id==="0")await held;return {text:"done",status:"succeeded"};}}));
  const request="Synthetic direct task",ref={kind:"direct_request" as const,id:"chain"};
  const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref]});
  const worker=(id:string,role:string,destination:Destination,dependsOn:string[]=[])=>({id,role,instruction:"Synthetic instruction",dependsOn,deadlineMs:15_000,...route(destination)});
  const run=api.admit({submissionId:"chain",title:"Chain",request,plan:{main:route(claude),workers:[worker("0","Research",claude),worker("1","Write",codex,["0"]),worker("2","Check",codex)],maxConcurrent:1,localOnly:false}});
  api.start(run.id);
  await vi.waitFor(()=>expect(api.inspect(run.id).dispatch).toMatchObject({workers:[{state:"sending"},{state:"queued"},{state:"queued"}],waiting:[{id:"1",waitingFor:["0"]},{id:"2",reason:"global_capacity"}]}));
  expect(api.activity([]).live.map(({task,status,waits})=>[task,status,waits])).toEqual([["Chain","running",undefined]]);
  release();await over(api,run.id);
});

it("puts down the Task of a job of the user, which waits until the user starts it, and no second one while it does",async()=>{
  install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"The report",usage:{input_tokens:2,output_tokens:1},total_cost_usd:0.000002}))');
  // The stand-in waits for the other one, which has no part in this.
  writeFileSync(join(dir,"codex.started"),"");
  updateSettings(db,{models:{monthlyBudgetUsd:1}});
  const engine=new SchedulerEngine(db),hub=new MemoryHub(db.workspaceDir);
  await Promise.all([engine.init(),hub.init()]);
  engine.reachFor(ownJobReach({db,taskLifecycle:api,channels:new ChannelRuntime(db,async()=>({reply:""}))}));
  const job=(more:object={})=>({name:"Report",prompt:"Write the weekly report.",modelId:"claude",onDevice:false,schedule:"0 8 * * 5",timeZone:"",reads:{records:false,memory:false},result:{note:false,notice:false,task:true},...more});
  for(const modelId of ["auto","agy"])expect(()=>engine.previewOwnJob(job({modelId}))).toThrow("by name");
  expect(()=>engine.previewOwnJob(job({prompt:"x".repeat(8001)}))).toThrow("8000");
  const {id}=engine.createOwnJob(job(),engine.previewOwnJob(job()).yes),run=await engine.runJobNow(id,hub);
  const recordId=run.metrics.taskId as string,of=()=>db.sqlite.prepare("SELECT id FROM task_admissions ORDER BY rowid").all().map(row=>row.id as string);
  expect(db.getRecord(recordId)).toMatchObject({type:"task",title:expect.stringMatching(/^Report · /),body:"Write the weekly report."});
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  const [first]=of(),shown=api.inspect(first!);
  expect(shown).toMatchObject({start:"not_started",run:{state:"admitted",recordId,plan:{workers:[{destination:claude,instruction:"Do what the request says."}]}}});
  expect(shown.startBlocker).toBeUndefined();
  expect(await engine.runJobNow(id,hub)).toMatchObject({status:"ok",metrics:{},summary:expect.stringContaining("still waits")});
  expect(of()).toHaveLength(1);
  expect((await startAndWait(api,first!)).dispatch.workers).toMatchObject([{state:"succeeded",result:"The report"}]);
  db.setSetting("privacy.homeLocalOnly",true);
  expect(await engine.runJobNow(id,hub)).toMatchObject({status:"error",summary:expect.stringContaining("no Task can be put down")});
  db.setSetting("privacy.homeLocalOnly",false);
  await engine.runJobNow(id,hub);
  expect(of()).toHaveLength(2);
  // The notice of the job stands for the last one, which waits. Until its start it has no second one, and after it the job has only told of it.
  const last=api.inspect(of()[1]!).run,bell=async()=>(await new Notices(db,hub).list()).notices.flatMap((notice):unknown[]=>notice.kind==="job_done"?[[notice.taskId,notice.waits]]:notice.kind==="task_waiting"?[notice.recordId]:[]);
  expect(await bell()).toEqual([[last.recordId,true]]);
  await startAndWait(api,last.id);
  expect(await bell()).toEqual([[last.recordId,undefined]]);
});

/** Workers that are at work until the test lets each one go, by its Task and its number. */
function gates(){
  const open=new Map<string,()=>void>(),sent:string[]=[],seen={most:0};
  const adapter=(_:OneDb,runId:string)=>({run:async(worker:{id:string;destination:Destination},{signal,check}:{signal:AbortSignal;check:(to:Destination)=>void})=>{
    const id=`${runId}:${worker.id}`;check(worker.destination);sent.push(id);
    await new Promise<void>((resolve,reject)=>{open.set(id,resolve);seen.most=Math.max(seen.most,open.size);signal.addEventListener("abort",()=>reject(signal.reason as Error));}).finally(()=>open.delete(id));
    return {text:"done",status:"succeeded" as const};
  }});
  return {open,sent,seen,adapter,go:(id:string)=>open.get(id)!()};
}
it("runs Tasks beside each other: a slow one holds up no other, a worker without a place says so, and a stop ends exactly one",async()=>{
  const {open,sent,seen,adapter,go}=gates();updateSettings(db,{models:{monthlyBudgetUsd:1}});
  await api.close();api=new TaskLifecycle(db,adapter,{programs:4});
  const [a,b,c]=["a","b","c"].map(id=>api.admit(fixture(id)).id) as [string,string,string];
  api.start(a);await vi.waitFor(()=>expect(open.size).toBe(2));
  api.start(b);await vi.waitFor(()=>expect(open.size).toBe(4));
  // The same one never begins again, and the third waits for a place of each program.
  expect(()=>api.start(a)).toThrow("cannot start any more");
  api.start(c);const of=(id:string)=>api.activity([]).live.filter(item=>item.taskRunId===id).map(({status,waits})=>[status,waits]);
  await vi.waitFor(()=>expect(of(c)).toEqual([["waiting",{why:"room",most:2}]]));
  go(`${b}:0`);await vi.waitFor(()=>expect(open.has(`${c}:0`)).toBe(true));
  go(`${b}:1`);await over(api,b);
  await vi.waitFor(()=>expect(open.has(`${c}:1`)).toBe(true));
  // The slow one is stopped, and nothing else.
  api.cancel(a);expect((await over(api,a)).run.state).toBe("cancelled");
  expect([...open.keys()].sort()).toEqual([`${c}:0`,`${c}:1`].sort());
  go(`${c}:0`);go(`${c}:1`);expect((await over(api,c)).dispatch.workers.map(({state})=>state)).toEqual(["succeeded","succeeded"]);
  expect(seen.most).toBe(4);expect(new Set(sent).size).toBe(6);expect(sent).toHaveLength(6);
});
it("stops a Task that waits for a place, asks nobody for it then, and closes with one that waits",async()=>{
  const {open,sent,adapter}=gates();updateSettings(db,{models:{monthlyBudgetUsd:1}});
  await api.close();api=new TaskLifecycle(db,adapter,{programs:2});
  const [a,b,c]=["a","b","c"].map(id=>api.admit(fixture(id)).id) as [string,string,string];
  api.start(a);await vi.waitFor(()=>expect(open.size).toBe(2));
  api.start(b);
  await vi.waitFor(()=>expect(api.activity([]).live.filter(item=>item.taskRunId===b).map(({waits})=>waits)).toEqual([{why:"room",most:2}]));
  api.cancel(b);expect((await over(api,b)).run.state).toBe("cancelled");
  api.start(c);
  await api.close();
  expect(sent.every(id=>id.startsWith(a))).toBe(true);expect(sent).toHaveLength(2);
});
it("keeps the limit between two programs on one workspace, and begins nothing twice after a crash in the middle of two",async()=>{
  const {open,sent,seen,adapter,go}=gates();updateSettings(db,{models:{monthlyBudgetUsd:1}});
  await api.close();api=new TaskLifecycle(db,adapter,{programs:3});
  const [a,b]=["a","b"].map(id=>api.admit(fixture(id)).id) as [string,string];
  const twin=new OneDb({workspaceDir:db.workspaceDir}),other=new TaskLifecycle(twin,adapter,{programs:3});
  api.start(a);other.start(b);
  await vi.waitFor(()=>expect(open.size).toBe(3));
  go([...open.keys()][0]!);await vi.waitFor(()=>expect(sent).toHaveLength(4));
  expect(seen.most).toBe(3);
  // Nobody drives them any more, as after a crash. Whoever has the lock next sends nothing again.
  const later=new TaskLifecycle(db,adapter,{programs:3});
  expect(later.settleCutOff()).toBe(2);
  for(const id of [a,b])expect(()=>later.start(id)).toThrow("cannot start any more");
  expect(sent).toHaveLength(4);
  for(const id of [...open.keys()])go(id);
  await api.close();await other.close();twin.close();await later.close();
});
