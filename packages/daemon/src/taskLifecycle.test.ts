import http from "node:http";
import { createHash,randomBytes } from "node:crypto";
import { existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { ChannelRuntime,MemoryHub,Notices,OneDb,SchedulerEngine,updateSettings,workspaceKey,Conversations,LiveBoard,setPartOf,assembleLiveActivity,beginIncognito,endIncognito,type TaskPlannerScope,type Destination,type TaskAdmissionRequest } from "@solum/core";
import { ownJobReach } from "./ownJobReach.js";
import { TaskLifecycle } from "./taskLifecycle.js";
import { liveActivity } from "./activity.js";
import { createSolumServer,type SolumContext } from "./app.js";
import { managedHttpVerifier,MANAGED_NONCE_HEADER,MANAGED_HTTP_HEADER } from "./managedLaunch.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir:string,db:OneDb,api:TaskLifecycle,bin:string;
const signal=()=>new AbortController().signal;
const claude:Destination={model:"claude",place:{at:"provider",name:"Claude Code"}},codex:Destination={model:"codex",place:{at:"provider",name:"Codex"}};
const fixture=(submissionId:string):TaskAdmissionRequest=>{
  const request="Synthetic direct task",ref={kind:"direct_request" as const,id:submissionId,digest:createHash("sha256").update(request).digest("hex")};
  const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref],budget:{maxTokens:100,maxCostMicros:1000}});
  return {submissionId,title:"Synthetic task",request,plan:{main:route(claude),workers:[claude,codex].map((destination,i)=>({id:String(i),role:"fixture",instruction:"Synthetic instruction",dependsOn:[],deadlineMs:15_000,...route(destination)})),maxConcurrent:2,budget:{maxTokens:300,maxCostMicros:3000},localOnly:false}};
};
const approve=(api:TaskLifecycle,id:string)=>({payloadDigests:api.inspect(id).payloads.map(item=>item.digest),acceptsSoftBudget:true});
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
it("admission and inspect do not dispatch; one explicit exact start runs two fake providers concurrently",async()=>{
  install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"A",usage:{input_tokens:2,output_tokens:1},total_cost_usd:0.000002}))');
  install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"B"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:3,output_tokens:1}}))');
  const run=api.admit(fixture("one"));expect(api.admit(fixture("one")).id).toBe(run.id);
  const exact=approve(api,run.id);expect(exact.payloadDigests).toHaveLength(2);expect(existsSync(join(dir,"claude.started"))).toBe(false);
  await expect(api.start(run.id,{...exact,payloadDigests:[exact.payloadDigests[0]]},signal())).rejects.toThrow("changed");
  const other=api.admit(fixture("two")),second=approve(api,other.id);
  const pending=api.start(run.id,exact,signal());
  const secondDb=new OneDb({workspaceDir:db.workspaceDir}),otherApi=new TaskLifecycle(secondDb);
  // Another Task runs beside it, also from another program. The same one never begins twice.
  try{
    const beside=otherApi.start(other.id,second,signal());
    await expect(otherApi.start(run.id,exact,signal())).rejects.toThrow("changed");
    expect((await beside).dispatch.workers.map(({state})=>state)).toEqual(["succeeded","succeeded"]);
  }finally{await otherApi.close();secondDb.close();}
  const done=await pending;expect(done.start).toBe("finished");expect(done.dispatch.workers.map(w=>[w.state,w.result])).toEqual([["succeeded","A"],["succeeded","B"]]);
  // The bell says so once, and leads to the record.
  expect((await new Notices(db,new MemoryHub(db.workspaceDir)).list()).notices.filter(notice=>notice.kind==="task_ended"&&notice.recordId===run.recordId)).toMatchObject([{id:`task:${run.id}`,recordId:run.recordId,title:"Synthetic task",outcome:"done",seen:false}]);
  await expect(api.start(run.id,exact,signal())).rejects.toThrow("changed");
});
it("same-tick privacy reversal invalidates an admitted payload, and a copied prior start is never replayed",async()=>{
  const run=api.admit(fixture("one")),exact=approve(api,run.id);
  db.setSetting("privacy.homeLocalOnly",true);db.setSetting("privacy.homeLocalOnly",false);
  await expect(api.start(run.id,exact,signal())).rejects.toThrow("changed");
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  const other=api.admit(fixture("other"));
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'running',?,?)").run(run.id,run.workspace,3000,new Date().toISOString());
  const reopened=new TaskLifecycle(db);
  // One whose owner nobody knows holds up no other one.
  expect(reopened.inspect(other.id).startBlocker).toBeUndefined();
  expect(reopened.settleCutOff()).toBe(1);expect(reopened.inspect(other.id).startBlocker).toBeUndefined();
  await expect(reopened.start(run.id,exact,signal())).rejects.toThrow("changed");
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
    expect((await fetch(`http://127.0.0.1:${unsecured}/api/task-runs/access`,{headers:{"X-Solum-Request":"1","X-Solum-Workspace":context.workspaceKey}})).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}/api/task-runs/access`)).status).toBe(401);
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
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'finished',?,?)").run(old.id,old.workspace,3000,new Date().toISOString());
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
    const before=liveActivity(context);expect(before.running).toBe(0);expect(before.waiting).toBe(2);
    expect(before.groups.map(group=>[group.projectId,group.items.map(item=>[item.taskRunId,item.taskPhase])])).toEqual(expect.arrayContaining([
      [p1.id,[[two.id,"awaiting_approval"]]],[p2.id,[[one.id,"awaiting_approval"]]]
    ]));
    expect((await readTray()).agents).toBe(false);
    install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"PRIVATE RESULT A",usage:{input_tokens:2,output_tokens:1},total_cost_usd:0.000002}))',true);
    install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"PRIVATE RESULT B"}}));console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:3,output_tokens:1}}))',true);
    const pending=api.start(one.id,approve(api,one.id),signal());
    await vi.waitFor(()=>expect(existsSync(join(dir,"claude.started"))&&existsSync(join(dir,"codex.started"))).toBe(true),{timeout:5000});
    const active=liveActivity(context);expect(active.awake).toBeUndefined();
    expect(liveActivity({...context,keepAwake:{on:true}} as unknown as typeof context).awake).toBe(true);
    expect(active.running).toBe(2);expect(active.waiting).toBe(1);
    expect(active.items.filter(item=>item.status==="running").map(item=>[item.kind,item.model,item.projectId,item.taskPhase])).toEqual([
      ["task_worker","claude",p2.id,"sending"],["task_worker","codex",p2.id,"sending"]
    ]);
    expect(JSON.stringify(active)).not.toContain("Synthetic direct task");expect(JSON.stringify(active)).not.toContain("Synthetic instruction");
    expect((await readTray()).agents).toBe(true);
    writeFileSync(join(dir,"release"),"release");await pending;
    expect((await readTray()).agents).toBe(false);
    const done=liveActivity(context);expect(done.running).toBe(0);expect(done.waiting).toBe(1);
    expect(done.recent.map(item=>[item.model,item.status,item.taskPhase])).toEqual(expect.arrayContaining([["claude","done","succeeded"],["codex","done","succeeded"]]));
    expect(JSON.stringify(done)).not.toContain("PRIVATE RESULT");
    expect(api.activity(projects,Date.now()+660000).recent).toEqual([]);
    api.cancel(two.id);expect(api.activity(projects).recent.some(item=>item.taskRunId===two.id&&item.status==="cancelled")).toBe(true);
    db.deleteRecord(two.recordId);expect(api.activity(projects).recent.some(item=>item.taskRunId===two.id)).toBe(false);
  }finally{tray.closeAllConnections();await new Promise<void>(resolve=>tray.close(()=>resolve()));}
});
it("unowned restarted or expired durable dispatch is uncertain, never a phantom agent or retry",async()=>{
  const run=api.admit(fixture("orphan")),other=api.admit(fixture("new"));
  const now=Date.now();
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'running',?,?)").run(run.id,run.workspace,3000,new Date(now).toISOString());
  db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id,worker_id,ordinal,state,claim_id,owner_id,lease_until,sent_at) VALUES(?,? ,0,'sending','claim','prior-owner',?,?)").run(run.id,"0",now+60000,now);
  db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id,worker_id,ordinal,state) VALUES(?,?,1,'queued')").run(run.id,"1");
  const reopened=new TaskLifecycle(db);
  const before=reopened.activity([],now),shown=assembleLiveActivity(before.live,before.recent,[]);
  expect(shown.running).toBe(0);expect(shown.attention).toBe(1);expect(reopened.hasRunningWorkers()).toBe(false);
  expect(shown.items.find(item=>item.taskRunId===run.id)).toMatchObject({status:"uncertain",taskPhase:"uncertain",model:"claude"});
  expect(reopened.inspect(run.id)).toMatchObject({start:"uncertain",dispatch:{workers:[{workerId:"0",state:"held",uncertain:true},{workerId:"1",state:"held",reason:"not_started"}]}});
  // Activity polling is read-only and never claims or rewrites even an expired prior owner.
  expect(reopened.activity([],now+70000).live.some(item=>item.status==="uncertain")).toBe(true);
  expect(db.sqlite.prepare("SELECT state FROM task_dispatch_workers WHERE run_id=? AND worker_id='0'").get(run.id)?.state).toBe("sending");
  // Nor does a look at it, as long as nobody has said that the owner is gone: the time of a worker is counted by its owner.
  db.sqlite.prepare("UPDATE task_dispatch_workers SET lease_until=? WHERE run_id=? AND worker_id='0'").run(now-60000,run.id);
  reopened.inspect(run.id);expect(db.sqlite.prepare("SELECT state FROM task_dispatch_workers WHERE run_id=? AND worker_id='0'").get(run.id)?.state).toBe("sending");
  db.sqlite.prepare("UPDATE task_dispatch_workers SET lease_until=? WHERE run_id=? AND worker_id='0'").run(now+60000,run.id);
  expect(reopened.inspect(other.id).startBlocker).toBeUndefined();
  // With the lock: one step, the lease and what was reserved stay, and the other Task can start.
  expect(reopened.settleCutOff()).toBe(1);expect(reopened.settleCutOff()).toBe(0);
  expect(db.sqlite.prepare("SELECT state,reserved_cost,cut_off,reconciled_at FROM task_api_starts WHERE run_id=?").get(run.id)).toEqual({state:"uncertain",reserved_cost:3000,cut_off:1,reconciled_at:null});
  expect(db.sqlite.prepare("SELECT state,lease_until FROM task_dispatch_workers WHERE run_id=? AND worker_id='0'").get(run.id)).toEqual({state:"sending",lease_until:now+60000});
  expect(reopened.inspect(other.id).startBlocker).toBeUndefined();
  reopened.cancel(run.id);expect(reopened.activity([]).live.some(item=>item.taskRunId===run.id&&item.status==="uncertain")).toBe(true);
  expect(reopened.hasRunningWorkers()).toBe(false);expect(existsSync(join(dir,"claude.started"))).toBe(false);
  await reopened.close();
});
it("reserved but unsent is waiting, not running; cancelled in-flight model retains uncertain receipt",async()=>{
  const run=api.admit(fixture("cancel-live"));
  install("claude",'console.log(JSON.stringify({type:"result",is_error:false,result:"A"}))',true);
  install("codex",'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"B"}}))',true);
  const pending=api.start(run.id,approve(api,run.id),signal());
  // Claims are committed before process execution; inspect synchronously before the fake adapter's first final check.
  expect(api.activity([]).live.filter(item=>item.taskRunId===run.id).every(item=>item.status==="waiting")).toBe(true);
  await vi.waitFor(()=>expect(existsSync(join(dir,"claude.started"))&&existsSync(join(dir,"codex.started"))).toBe(true),{timeout:5000});
  expect(api.hasRunningWorkers()).toBe(true);expect(api.works()).toBe(true);
  api.cancel(run.id);await pending;
  expect(api.hasRunningWorkers()).toBe(false);expect(api.works()).toBe(false);
  const activity=api.activity([]);expect(activity.live.some(item=>item.taskRunId===run.id&&item.status==="uncertain")).toBe(true);
  expect(activity.live.some(item=>item.status==="running")).toBe(false);
  expect(activity.recent.some(item=>item.taskRunId===run.id&&item.status==="done")).toBe(false);
});


it("reconciles only the exact terminal unknown receipt without replay, clearing reservations or pretending non-delivery",async()=>{
  await api.close();let unknownId="";const sent:{runId:string;worker:string}[]=[];
  api=new TaskLifecycle(db,(_db,runId)=>({run:async(worker,{check})=>{
    check(worker.destination);sent.push({runId,worker:worker.id});
    if(runId===unknownId)throw Error("Invented receipt lost after pre-send");
    return {text:"Synthetic completion",status:"succeeded"};
  }}));
  const prior=api.admit(fixture("unknown-reconcile"));unknownId=prior.id;
  const uncertain=await api.start(prior.id,approve(api,prior.id),signal());
  expect(uncertain.start).toBe("uncertain");expect(uncertain.dispatch.workers.every(w=>w.uncertain&&w.state==="held")).toBe(true);
  const oldReserved=db.sqlite.prepare("SELECT reserved_cost FROM task_api_starts WHERE run_id=?").get(prior.id);
  const oldTokens=db.sqlite.prepare("SELECT * FROM task_api_tokens WHERE run_id=? ORDER BY model").all(prior.id);
  const pending=api.admit(fixture("next-independent")),exact=approve(api,pending.id);
  // It holds up nobody else, also before anybody has looked at it.
  expect(api.inspect(pending.id).startBlocker).toBeUndefined();
  const before=api.reconciliationBlockers().blockers[0]!;
  expect(before).toMatchObject({runId:prior.id,eligible:true,reason:"ready",reservedCostMicros:3000,reservedTokens:[{model:"claude",tokens:100},{model:"codex",tokens:100}]});
  expect(before.workers.every(w=>w.possiblySent&&w.uncertain)).toBe(true);
  expect(()=>api.reconcile(prior.id,{receiptDigest:before.digest,acknowledgesPossibleDelivery:false})).toThrow("Explicit acknowledgement");
  expect(()=>api.reconcile(prior.id,{receiptDigest:"0".repeat(64),acknowledgesPossibleDelivery:true})).toThrow("Review it again");
  // An invented late receipt changes evidence AFTER preview; the stale digest must not acknowledge it.
  const peerDb=new OneDb({workspaceDir:db.workspaceDir});
  try{peerDb.sqlite.prepare("UPDATE task_dispatch_workers SET receipt_at=?,result=?,late=1 WHERE run_id=? AND worker_id='0'").run(Date.now(),"Invented late receipt",prior.id);}finally{peerDb.close();}
  expect(()=>api.reconcile(prior.id,{receiptDigest:before.digest,acknowledgesPossibleDelivery:true})).toThrow("Review it again");
  const fresh=api.reconciliationBlockers().blockers[0]!;expect(fresh.digest).not.toBe(before.digest);
  const retained=db.sqlite.prepare("SELECT * FROM task_dispatch_workers WHERE run_id=? ORDER BY ordinal").all(prior.id);
  const grant={receiptDigest:fresh.digest,acknowledgesPossibleDelivery:true};
  const acknowledged=api.reconcile(prior.id,grant).reconciliation;
  expect(acknowledged).toMatchObject({eligible:false,reason:"acknowledged",digest:fresh.digest,acknowledgedAt:expect.any(String)});
  expect(api.reconcile(prior.id,grant).reconciliation).toEqual(acknowledged);
  const reviewDb=new OneDb({workspaceDir:db.workspaceDir}),reviewApi=new TaskLifecycle(reviewDb);
  try{expect(reviewApi.reconcile(prior.id,grant).reconciliation).toEqual(acknowledged);}finally{await reviewApi.close();reviewDb.close();}
  expect(api.reconciliationBlockers().blockers).toEqual([]);
  expect(api.inspect(prior.id)).toMatchObject({start:"uncertain",run:{state:"held",uncertain:true},payloads:[],reconciliation:{reason:"acknowledged"}});
  expect(db.sqlite.prepare("SELECT * FROM task_dispatch_workers WHERE run_id=? ORDER BY ordinal").all(prior.id)).toEqual(retained);
  expect(db.sqlite.prepare("SELECT reserved_cost FROM task_api_starts WHERE run_id=?").get(prior.id)).toEqual(oldReserved);
  expect(db.sqlite.prepare("SELECT * FROM task_api_tokens WHERE run_id=? ORDER BY model").all(prior.id)).toEqual(oldTokens);
  await expect(api.start(prior.id,{payloadDigests:[],acceptsSoftBudget:true},signal())).rejects.toThrow("changed");
  expect((await api.start(pending.id,exact,signal())).start).toBe("finished");
  expect(sent.filter(item=>item.runId===prior.id)).toHaveLength(2);expect(sent.filter(item=>item.runId===pending.id)).toHaveLength(2);
  // Both durable monthly reservations count, including the acknowledged unknown.
  updateSettings(db,{models:{monthlyBudgetUsd:0.007}});const another=api.admit(fixture("budget-after-ack"));
  await expect(api.start(another.id,approve(api,another.id),signal())).rejects.toThrow("monthly budget");
});

it("will not reconcile a running/unverified owner or an unknown start with live claims; old workspace evidence is not exposed",async()=>{
  const old=api.admit(fixture("unowned"));db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'running',?,?)").run(old.id,old.workspace,3000,new Date().toISOString());
  for(const model of ["claude","codex"])db.sqlite.prepare("INSERT INTO task_api_tokens VALUES(?,?,?)").run(old.id,model,100);
  expect(api.inspect(old.id)).toMatchObject({start:"uncertain",reconciliation:{eligible:false,reason:"owner_unverified"}});expect(api.inspect(old.id).reconciliation).not.toHaveProperty("cutOff");
  expect(()=>api.reconcile(old.id,{receiptDigest:"0".repeat(64),acknowledgesPossibleDelivery:true})).toThrow("Review it again");
  api.cancel(old.id);expect(api.inspect(old.id).reconciliation?.reason).toBe("owner_unverified");
  db.sqlite.prepare("UPDATE task_api_starts SET state='uncertain' WHERE run_id=?").run(old.id);
  db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id,worker_id,ordinal,state,lease_until) VALUES(?,? ,0,'sending',?)").run(old.id,"0",Date.now()+60000);
  // Read-only global preview must not settle the live claim or allow acknowledgement.
  expect(api.reconciliationBlockers().blockers[0]).toMatchObject({eligible:false,reason:"worker_still_claimed",waitUntil:expect.any(Number)});
  expect(()=>api.reconcile(old.id,{receiptDigest:"0".repeat(64),acknowledgesPossibleDelivery:true})).toThrow("Review it again");
  db.setSetting("workspace.generation","reconciled-other-workspace");
  expect(api.reconciliationBlockers()).toEqual({blockers:[],otherWorkspace:1,truncated:false});
  expect(()=>api.reconcile(old.id,{receiptDigest:"0".repeat(64),acknowledgesPossibleDelivery:true})).toThrow("not found");
});


it("reconciliation list and explicit acknowledgment require managed same-socket workspace/user proof",async()=>{
  const old=api.admit(fixture("managed-unknown"));
  db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at,finished_at) VALUES(?,?,'uncertain',?,?,?)").run(old.id,old.workspace,3000,new Date().toISOString(),new Date().toISOString());
  // An incomplete prior reservation must not be acknowledged. This synthetic
  // row is repaired only to the exact approved test-plan totals before review.
  expect(api.reconciliationBlockers().blockers[0]).toMatchObject({eligible:false,reason:"evidence_unavailable"});
  db.sqlite.prepare("INSERT INTO task_api_tokens VALUES(?,?,?)").run(old.id,"claude",99);
  db.sqlite.prepare("INSERT INTO task_api_tokens VALUES(?,?,?)").run(old.id,"codex",100);
  expect(api.reconciliationBlockers().blockers[0]).toMatchObject({eligible:false,reason:"evidence_unavailable"});
  db.sqlite.prepare("UPDATE task_api_tokens SET reserved_tokens=100 WHERE run_id=? AND model='claude'").run(old.id);
  const context={db,workspaceKey:workspaceKey(db),chatQueue:{consent:()=>""},followSettings:async()=>{}} as unknown as SolumContext;
  const challenge=randomBytes(32).toString("hex"),token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const server=createSolumServer(context,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));const port=(server.address() as import("node:net").AddressInfo).port;
  const send=async(path:string,method:string,body:unknown,extra:Record<string,string>)=>{
    const agent=new http.Agent({keepAlive:true,maxSockets:1});
    const request=(path:string,method:string,headers:Record<string,string>,text?:string)=>new Promise<{status?:number;data:any}>((resolve,reject)=>{
      const req=http.request({host:"127.0.0.1",port,path,method,headers,agent},res=>{
        let text="";res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode,data:text?JSON.parse(text):undefined}));
      });req.on("error",reject);req.end(text);
    });
    try{expect((await request("/api/managed-proof","GET",{[MANAGED_NONCE_HEADER]:randomBytes(32).toString("hex")})).status).toBe(204);
      const text=body===undefined?undefined:JSON.stringify(body);
      return await request(path,method,{[MANAGED_HTTP_HEADER]:token,...(text!==undefined&&{"Content-Type":"application/json","Content-Length":String(Buffer.byteLength(text))}),...extra},text);
    }finally{agent.destroy();}
  };
  const header={"X-Solum-Request":"1","X-Solum-Workspace":context.workspaceKey},path="/api/task-runs/reconciliation",ackPath=`/api/task-runs/${old.id}/reconcile`;
  try{
    expect((await fetch(`http://127.0.0.1:${port}${path}`)).status).toBe(401);
    expect((await send(path,"GET",undefined,{"X-Solum-Workspace":context.workspaceKey})).status).toBe(403);
    const listed=await send(path,"GET",undefined,header);expect(listed.status).toBe(200);expect(listed.data.blockers[0]).toMatchObject({runId:old.id,eligible:true});
    const receiptDigest=listed.data.blockers[0].digest,ack={receiptDigest,acknowledgesPossibleDelivery:true};
    expect((await send(ackPath,"POST",ack,{"X-Solum-Workspace":context.workspaceKey})).status).toBe(403);
    expect((await send(ackPath,"POST",ack,{...header,"X-Solum-Workspace":"wrong"})).status).toBe(409);
    expect((await send(ackPath,"POST",{...ack,acknowledgesPossibleDelivery:false},header)).status).toBe(400);
    expect((await send(path,"GET",undefined,header)).data.blockers).toHaveLength(1);
    const done=await send(ackPath,"POST",ack,header);expect(done.status).toBe(200);expect(done.data.reconciliation.reason).toBe("acknowledged");
    expect((await send(path,"GET",undefined,header)).data.blockers).toEqual([]);
    expect(existsSync(join(dir,"claude.started"))).toBe(false);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await context.taskLifecycle?.close();}
});


it("a run that this process drives is never settled from elsewhere, and a late receipt does not bring one back that was",async()=>{
  await api.close();const answers:(()=>void)[]=[];
  api=new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);await new Promise<void>(resolve=>answers.push(resolve));return {text:"Late "+worker.id,status:"succeeded"};}}));
  const run=api.admit(fixture("owned")),pending=api.start(run.id,approve(api,run.id),signal());
  await vi.waitFor(()=>expect(answers).toHaveLength(2));
  // By the clock on the wall their time is over, as after a sleep. Another process looks, and changes nothing.
  db.sqlite.prepare("UPDATE task_dispatch_workers SET lease_until=1 WHERE run_id=?").run(run.id);
  const otherDb=new OneDb({workspaceDir:db.workspaceDir}),other=new TaskLifecycle(otherDb);
  try{
    const rows=()=>[db.sqlite.prepare("SELECT * FROM task_api_starts WHERE run_id=?").get(run.id),db.sqlite.prepare("SELECT * FROM task_dispatch_workers WHERE run_id=?").all(run.id)],before=rows();
    other.inspect(run.id);other.activity([]);other.reconciliationBlockers();other.stateOf(run.recordId);
    expect(()=>other.reconcile(run.id,{receiptDigest:"0".repeat(64),acknowledgesPossibleDelivery:true})).toThrow("Review it again");
    expect(rows()).toEqual(before);expect(api.hasRunningWorkers()).toBe(true);expect(api.activity([]).live.filter(item=>item.status==="running")).toHaveLength(2);
    // Then a new owner has the workspace, and the old one, which could only have lost the lock by ending, reports after all.
    other.settleCutOff();answers.forEach(answer=>answer());await pending;
    expect(db.sqlite.prepare("SELECT state,cut_off FROM task_api_starts WHERE run_id=?").get(run.id)).toEqual({state:"uncertain",cut_off:1});
  }finally{await other.close();otherDb.close();}
});
it("only a setting that has to do with it makes a waiting Task stale",async()=>{
  const run=api.admit(fixture("shown"));expect(api.inspect(run.id).payloads).toHaveLength(2);
  updateSettings(db,{usage:{showCompactIndicator:false,showEstimatedBadges:false},models:{limitWarnings:false},privacy:{sentRetentionDays:7}});
  expect(api.inspect(run.id).payloads).toHaveLength(2);expect(api.inspect(run.id).startBlocker).toBeUndefined();
  updateSettings(db,{privacy:{homeWebSearch:false}});
  expect(api.inspect(run.id)).toMatchObject({payloads:[],startBlocker:"policy_changed"});
});
it("marks what an ordinary quit has cut off, and what the user stopped not",async()=>{
  await api.close();
  const hang=()=>new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);return new Promise(()=>{});}}));
  for(const quit of [true,false]){
    api=hang();const run=api.admit(fixture("quit-"+quit)),pending=api.start(run.id,approve(api,run.id),signal());await vi.waitFor(()=>expect(api.hasRunningWorkers()).toBe(true));
    if(quit)await api.close();else api.cancel(run.id);
    await pending;expect(db.sqlite.prepare("SELECT state,cut_off,reserved_cost FROM task_api_starts WHERE run_id=?").get(run.id)).toEqual({state:"uncertain",cut_off:Number(quit),reserved_cost:3000});
  }
});

it("migrates an old start ledger without manufacturing a finish or an acknowledgment",async()=>{
  const legacy=new OneDb({workspaceDir:join(dir,"legacy")});
  legacy.sqlite.exec("CREATE TABLE task_api_starts(run_id TEXT PRIMARY KEY,workspace TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('running','finished','uncertain')),reserved_cost INTEGER NOT NULL,started_at TEXT NOT NULL)");
  legacy.sqlite.prepare("INSERT INTO task_api_starts VALUES(?,?,'uncertain',?,?)").run("legacy",workspaceKey(legacy),3000,new Date().toISOString());
  const lifecycle=new TaskLifecycle(legacy);
  try{
    expect(legacy.sqlite.prepare("SELECT state,reserved_cost,finished_at,reconciled_at,reconciliation_digest FROM task_api_starts WHERE run_id='legacy'").get()).toEqual({state:"uncertain",reserved_cost:3000,finished_at:null,reconciled_at:null,reconciliation_digest:null});
    expect(lifecycle.reconciliationBlockers().blockers[0]).toMatchObject({runId:"legacy",eligible:false,reason:"evidence_unavailable"});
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
  const run=api.admit(fixture("before")),exact=approve(api,run.id);
  beginIncognito(db,true);
  await expect(api.start(run.id,exact,signal())).rejects.toThrow(/incognito/);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_api_starts").get()!.n).toBe(0);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_dispatch_workers").get()!.n).toBe(0);
  expect(existsSync(join(dir,"claude.started"))).toBe(false);
  // A session is still on after a restart: the same start is refused by a daemon that opens the workspace again.
  const reopened=new TaskLifecycle(db);
  try{await expect(reopened.start(run.id,approve(reopened,run.id),signal())).rejects.toThrow(/incognito/);}
  finally{await reopened.close();}
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_api_starts").get()!.n).toBe(0);
  endIncognito(db);
  // And then it can be started, with the approval of that moment.
  expect((await api.start(run.id,approve(api,run.id),signal())).start).toBe("finished");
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
  const request="Synthetic direct task",ref={kind:"direct_request" as const,id:"dependent",digest:createHash("sha256").update(request).digest("hex")};
  const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref],budget:{maxTokens:100,maxCostMicros:1000}});
  const dependent:TaskAdmissionRequest={submissionId:"dependent",title:"Dependent task",request,
    plan:{main:route(claude),workers:[{id:"0",role:"first",instruction:"Synthetic instruction",dependsOn:[],deadlineMs:15_000,...route(claude)},
      {id:"1",role:"second",instruction:"Synthetic instruction",dependsOn:["0"],deadlineMs:15_000,...route(codex)}],maxConcurrent:1,budget:{maxTokens:300,maxCostMicros:3000},localOnly:false}};
  const run=api.admit(dependent),exact=approve(api,run.id);
  const done=await api.start(run.id,exact,signal());
  expect(entered).toBe(true);
  // The worker that was already out reports honestly; the one that depended on it never goes out: the run reads it as
  // held (not started), the durable row stays queued, and the run is uncertain rather than finished.
  expect(sent.map(item=>item.worker)).toEqual(["0"]);
  expect(done.dispatch.workers.map(worker=>[worker.workerId,worker.state,worker.sentAt===undefined])).toEqual([["0","succeeded",false],["1","held",true]]);
  expect(done.dispatch.workers[1]!.reason).toBe("not_started");
  expect(done.start).toBe("uncertain");
  expect(db.sqlite.prepare("SELECT state,sent_at FROM task_dispatch_workers WHERE run_id=? AND worker_id='1'").get(run.id)).toEqual({state:"queued",sent_at:null});
  endIncognito(db);
  // Nothing is sent afterwards by itself: no replay, no retry of the worker that never went out.
  expect(sent).toHaveLength(1);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_api_starts WHERE state='running'").get()!.n).toBe(0);
});
it("says what each queued worker waits for, and what waits for a yes is in the bell until the yes, a no or another setting",async()=>{
  const bell=async()=>(await new Notices(db,new MemoryHub(db.workspaceDir)).list()).notices.filter(notice=>notice.kind==="task_waiting");
  let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
  await api.close();
  api=new TaskLifecycle(db,()=>({run:async(worker,{check})=>{check(worker.destination);if(worker.id==="0")await held;return {text:"done",status:"succeeded"};}}));
  const request="Synthetic direct task",ref={kind:"direct_request" as const,id:"chain",digest:createHash("sha256").update(request).digest("hex")};
  const route=(destination:Destination)=>({destination,fallback:[],inputs:[ref],budget:{maxTokens:100,maxCostMicros:1000}});
  const worker=(id:string,role:string,destination:Destination,dependsOn:string[]=[])=>({id,role,instruction:"Synthetic instruction",dependsOn,deadlineMs:15_000,...route(destination)});
  const run=api.admit({submissionId:"chain",title:"Chain",request,plan:{main:route(claude),workers:[worker("0","Research",claude),worker("1","Write",codex,["0"]),worker("2","Check",codex)],maxConcurrent:1,budget:{maxTokens:400,maxCostMicros:4000},localOnly:false}});
  expect(await bell()).toMatchObject([{id:`task-waits:${run.id}`,recordId:run.recordId,title:"Chain",seen:false}]);
  const other=api.admit(fixture("other"));expect(await bell()).toHaveLength(2);
  api.cancel(other.id);expect(await bell()).toHaveLength(1);
  const pending=api.start(run.id,approve(api,run.id),signal());
  await vi.waitFor(()=>expect(api.activity([]).live.map(({task,status,waits})=>[task,status,waits])).toEqual([
    ["Chain · Research","running",undefined],["Chain · Write","waiting",{why:"after",names:["Research"]}],["Chain · Check","waiting",{why:"room",most:1}]]));
  expect(await bell()).toEqual([]);
  release();expect((await pending).start).toBe("finished");
  // With a change of who may get it, it needs a new proposal, so nothing waits for a yes there.
  api.admit(fixture("stale"));expect(await bell()).toHaveLength(1);
  db.setSetting("privacy.homeLocalOnly",true);db.setSetting("privacy.homeLocalOnly",false);expect(await bell()).toEqual([]);
});

it("puts down the Task of a job of the user, which waits for its exact approval, and no second one while it does",async()=>{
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
  expect(shown).toMatchObject({start:"not_started",run:{state:"admitted",recordId},payloads:[{destination:claude,prompt:JSON.stringify({instruction:"Do what the request says.",inputs:[{kind:"direct_request",text:"Write the weekly report."}]})}]});
  expect(shown.startBlocker).toBeUndefined();
  expect(await engine.runJobNow(id,hub)).toMatchObject({status:"ok",metrics:{},summary:expect.stringContaining("still waits")});
  expect(of()).toHaveLength(1);
  expect((await api.start(first!,approve(api,first!),signal())).dispatch.workers).toMatchObject([{state:"succeeded",result:"The report"}]);
  await engine.runJobNow(id,hub);
  expect(of()).toHaveLength(2);
  // The settings are other ones since, so that one can never start, and holds up nothing.
  db.setSetting("privacy.homeLocalOnly",true);
  expect(await engine.runJobNow(id,hub)).toMatchObject({status:"error",summary:expect.stringContaining("no Task can be put down")});
  db.setSetting("privacy.homeLocalOnly",false);
  await engine.runJobNow(id,hub);
  expect(of()).toHaveLength(3);
  // The notice of the job stands for the last one, which waits. Until the yes it has no second one, and after it the job has only told of it.
  const last=api.inspect(of()[2]!).run,bell=async()=>(await new Notices(db,hub).list()).notices.flatMap((notice):unknown[]=>notice.kind==="job_done"?[[notice.taskId,notice.waits]]:notice.kind==="task_waiting"?[notice.recordId]:[]);
  expect(await bell()).toEqual([[last.recordId,true]]);
  await api.start(last.id,approve(api,last.id),signal());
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
  const [a,b,c]=["a","b","c"].map(id=>api.admit(fixture(id)).id) as [string,string,string],start=(id:string)=>api.start(id,approve(api,id),signal());
  const first=start(a);await vi.waitFor(()=>expect(open.size).toBe(2));
  const second=start(b);await vi.waitFor(()=>expect(open.size).toBe(4));
  // The same one never begins again, and the third waits for a place of each program.
  await expect(start(a)).rejects.toThrow("changed");
  const third=start(c),of=(id:string)=>api.activity([]).live.filter(item=>item.taskRunId===id).map(({status,waits})=>[status,waits]);
  await vi.waitFor(()=>expect(of(c)).toEqual([["waiting",{why:"room",most:2}],["waiting",{why:"room",most:2}]]));
  go(`${b}:0`);await vi.waitFor(()=>expect(open.has(`${c}:0`)).toBe(true));
  go(`${b}:1`);expect((await second).start).toBe("finished");
  await vi.waitFor(()=>expect(open.has(`${c}:1`)).toBe(true));
  // The slow one is stopped, and nothing else.
  api.cancel(a);expect((await first).run.state).toBe("cancelled");
  expect([...open.keys()].sort()).toEqual([`${c}:0`,`${c}:1`].sort());
  go(`${c}:0`);go(`${c}:1`);expect((await third).dispatch.workers.map(({state})=>state)).toEqual(["succeeded","succeeded"]);
  expect(seen.most).toBe(4);expect(new Set(sent).size).toBe(6);expect(sent).toHaveLength(6);
});
it("stops a Task that waits for a place, asks nobody for it then, and closes with one that waits",async()=>{
  const {open,sent,adapter}=gates();updateSettings(db,{models:{monthlyBudgetUsd:1}});
  await api.close();api=new TaskLifecycle(db,adapter,{programs:2});
  const [a,b,c]=["a","b","c"].map(id=>api.admit(fixture(id)).id) as [string,string,string],start=(id:string)=>api.start(id,approve(api,id),signal());
  const first=start(a);await vi.waitFor(()=>expect(open.size).toBe(2));
  const second=start(b);
  await vi.waitFor(()=>expect(api.activity([]).live.filter(item=>item.taskRunId===b).map(({waits})=>waits)).toEqual([{why:"room",most:2},{why:"room",most:2}]));
  api.cancel(b);expect((await second).run.state).toBe("cancelled");expect(api.inspect(b).run.uncertain).toBe(false);
  const third=start(c).catch(()=>undefined);
  await api.close();await Promise.all([first.catch(()=>undefined),third]);
  expect(sent.every(id=>id.startsWith(a))).toBe(true);expect(sent).toHaveLength(2);
});
it("keeps the limit between two programs on one workspace, and begins nothing twice after a crash in the middle of two",async()=>{
  const {open,sent,seen,adapter,go}=gates();updateSettings(db,{models:{monthlyBudgetUsd:1}});
  await api.close();api=new TaskLifecycle(db,adapter,{programs:3});
  const [a,b]=["a","b"].map(id=>api.admit(fixture(id)).id) as [string,string];
  const twin=new OneDb({workspaceDir:db.workspaceDir}),other=new TaskLifecycle(twin,adapter,{programs:3});
  const both=[api.start(a,approve(api,a),signal()),other.start(b,approve(other,b),signal())];
  await vi.waitFor(()=>expect(open.size).toBe(3));
  go([...open.keys()][0]!);await vi.waitFor(()=>expect(sent).toHaveLength(4));
  expect(seen.most).toBe(3);
  // Nobody drives them any more, as after a crash. Whoever has the lock next sends nothing again.
  const later=new TaskLifecycle(db,adapter,{programs:3});
  expect(later.settleCutOff()).toBe(2);
  for(const id of [a,b])await expect(later.start(id,{payloadDigests:["0".repeat(64)],acceptsSoftBudget:true},signal())).rejects.toThrow("changed");
  expect(sent).toHaveLength(4);
  for(const id of [...open.keys()])go(id);
  await Promise.all(both);await other.close();twin.close();await later.close();
});
