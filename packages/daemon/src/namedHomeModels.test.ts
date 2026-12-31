import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {createSolumContext,createSolumServer,type SolumContext} from "./app.js";
import type {Server} from "node:http";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
let dir:string|undefined,ctx:SolumContext|undefined,server:Server|undefined;
afterEach(async()=>{
 if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}
 ctx?.db.close();vi.unstubAllEnvs();if(dir)rmSync(dir,{recursive:true,force:true, maxRetries: 10});
});
it("pins exact Fast model and effort across real canonical CAS and iterative read tools without a second session or stale mode replay",async()=>{
 dir=mkdtempSync(join(tmpdir(),"solum-exact-home-"));
 vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("CODEX_HOME",dir);vi.stubEnv("PATH",dir);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");vi.stubEnv("SOLUM_CREDENTIALS","file");
 const catalog=join(dir,"models_cache.json"),log=join(dir,"args.json"),modelId="codex/fixture-model/fast";
 const models=(fast:boolean)=>JSON.stringify({models:[{slug:"fixture-model",visibility:"list",supported_reasoning_levels:[{effort:"high"}],service_tiers:fast?[{id:"priority"}]:[]}]});
 writeFileSync(catalog,models(true));
 writeFileSync(join(dir,"codex"),`#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(log)};
fs.readFileSync(0,"utf8");const calls=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];calls.push(process.argv.slice(2));fs.writeFileSync(log,JSON.stringify(calls));
const text=JSON.stringify(calls.length===1?{tool:"search_records",query:"fixture-heron"}:{answer:"Fixture found [R1]."});
console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));console.log(JSON.stringify({type:"turn.completed"}));`);
 runnable(join(dir,"codex"));
 ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0,finishRestore:true});
 ctx.db.createRecord({type:"note",title:"fixture-heron",body:"Fixture only",provenance:"user_direct"});
 server=createSolumServer(ctx);await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
 const call=async(method:string,path:string,body?:unknown)=>{
 const response=await fetch(`http://127.0.0.1:${(server!.address() as {port:number}).port}${path}`,{method,headers:{"Content-Type":"application/json","X-Solum-Request":"1","X-Solum-Workspace":ctx!.workspaceKey},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:response.status,data:await response.json()};
 };
 const bootstrap=(await call("GET","/api/bootstrap")).data;
 expect(bootstrap.models.some((m:{id:string})=>m.id===modelId)).toBe(false);
 expect(bootstrap.homeModels.some((m:{id:string})=>m.id===modelId)).toBe(true);
 const before=(await call("GET","/api/home/conversation")).data;
 const selection={modelId,effort:"high",onDevice:false,attachmentIds:[]};
 const draft=await call("PATCH","/api/home/draft",{...selection,value:"Find fixture heron",expectedRevision:before.draft.revision});
 expect(draft.status).toBe(200);expect(draft.data.draft).toMatchObject(selection);
 const ask=await call("POST","/api/home/ask",{...selection,message:"Find fixture heron",expectedRevision:draft.data.draft.revision});
 expect(ask.status,ask.data.error).toBe(200);expect(ask.data.modelUsed).toBe(modelId);
 expect(ask.data.reply).toContain("Fixture found");
 const calls=JSON.parse(readFileSync(log,"utf8"));expect(calls).toHaveLength(2);
 for(const args of calls)expect(args).toEqual(expect.arrayContaining(["--model","fixture-model",'service_tier="fast"','model_reasoning_effort="high"']));
 const current=(await call("GET","/api/home/conversation")).data;
 expect(current.conversation.id).toBe(ask.data.conversation.id);
 expect(current.turns[0].modelUsed).toBe(modelId);
 const next=await call("PATCH","/api/home/draft",{...selection,value:"Next fixture",expectedRevision:current.draft.revision});
 expect(next.status).toBe(200);
 writeFileSync(catalog,models(false));
 const stale=await call("POST","/api/home/ask",{...selection,message:"Next fixture",expectedRevision:next.data.draft.revision});
 expect(stale.status).toBeGreaterThanOrEqual(400);
 expect(JSON.parse(readFileSync(log,"utf8"))).toHaveLength(2);
 expect((await call("GET","/api/home/conversation")).data.draft.value).toBe("Next fixture");
},20_000);
it("answers with an exact version and Fast that are the default, and asks nobody else once they are gone",async()=>{
 dir=mkdtempSync(join(tmpdir(),"solum-exact-default-"));
 vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("CODEX_HOME",dir);vi.stubEnv("PATH",dir);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");vi.stubEnv("SOLUM_CREDENTIALS","file");
 const catalog=join(dir,"models_cache.json"),log=join(dir,"args.json"),modelId="codex/fixture-model/fast";
 const models=(fast:boolean)=>JSON.stringify({models:[{slug:"fixture-model",visibility:"list",supported_reasoning_levels:[{effort:"high"}],service_tiers:fast?[{id:"priority"}]:[]}]});
 writeFileSync(catalog,models(true));
 for(const name of ["codex","claude"]){writeFileSync(join(dir,name),`#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(log)};if(process.argv.includes("--help"))process.exit(0);
fs.readFileSync(0,"utf8");const calls=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];calls.push([${JSON.stringify(name)},...process.argv.slice(2)]);fs.writeFileSync(log,JSON.stringify(calls));
console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Fixture answer"}}));console.log(JSON.stringify({type:"turn.completed"}));`);runnable(join(dir,name));}
 ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0,finishRestore:true});
 server=createSolumServer(ctx);await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
 const call=async(method:string,path:string,body?:unknown)=>{
 const response=await fetch(`http://127.0.0.1:${(server!.address() as {port:number}).port}${path}`,{method,headers:{"Content-Type":"application/json","X-Solum-Request":"1","X-Solum-Workspace":ctx!.workspaceKey},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:response.status,data:await response.json()};
 };
 expect((await call("PATCH","/api/settings",{models:{routingMode:"manual",defaultProvider:modelId}})).status).toBe(200);
 expect((await call("GET","/api/home/models")).data.defaultModel).toBe(modelId);
 const ask=async(message:string)=>{
 const {draft}=(await call("GET","/api/home/conversation")).data;
 const kept=await call("PATCH","/api/home/draft",{value:message,modelId:null,onDevice:false,attachmentIds:[],expectedRevision:draft.revision});
 return call("POST","/api/home/ask",{message,onDevice:false,attachmentIds:[],expectedRevision:kept.data.draft.revision});
 };
 const answered=await ask("Hello fixture");
 expect(answered.status,answered.data.error).toBe(200);expect(answered.data.modelUsed).toBe(modelId);
 const calls=JSON.parse(readFileSync(log,"utf8"));
 expect(calls.length).toBeGreaterThan(0);for(const args of calls)expect(args).toEqual(expect.arrayContaining(["codex","--model","fixture-model",'service_tier="fast"']));
 writeFileSync(catalog,models(false));
 const gone=await ask("Another fixture");
 expect(gone.status).toBeGreaterThanOrEqual(400);expect(gone.data.error).toContain("no longer available");
 expect(JSON.parse(readFileSync(log,"utf8"))).toEqual(calls);
 expect(ctx.db.getSetting("models.defaultProvider")).toBe(modelId);
},20_000);
