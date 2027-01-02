import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import http,{type Server} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {allowLearnOnce,OPENCODE_TERMS_VERSION,updateSettings} from "@solum/core";
import {createSolumContext,createSolumServer,type SolumContext} from "./app.js";
import { ending, removeProgram, runnable } from "../../../scripts/testing/stand-in.mjs";
let dir:string|undefined,ctx:SolumContext|undefined,server:Server|undefined,ollama:Server|undefined;
afterEach(async()=>{
 for(const peer of [server,ollama])if(peer){peer.closeAllConnections();await new Promise<void>(resolve=>peer.close(()=>resolve()));}
 ctx?.db.close();vi.restoreAllMocks();vi.unstubAllEnvs();if(dir)rmSync(dir,{recursive:true,force:true, maxRetries: 10});
});
it("returns only workspace-scoped passive model choices and avoids discovery on ordinary Timeline polls or draft typing",async()=>{
 dir=mkdtempSync(join(tmpdir(),"solum-timeline-model-catalog-"));
 vi.stubEnv("CODEX_HOME",dir);
 writeFileSync(join(dir,"models_cache.json"),JSON.stringify({token:"fixture-private-envelope",models:[{slug:"fixture-codex",visibility:"list",supported_reasoning_levels:[{effort:"high"}],service_tiers:[{id:"priority"}]}]}));
 vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("PATH",dir);vi.stubEnv("SOLUM_CREDENTIALS","file");
 const invoked=join(dir,"invoked"),metadata=join(dir,"metadata");
 for(const name of ["claude","codex","agy","grok","ollama"]){
   const file=join(dir,name);writeFileSync(file,`#!${process.execPath}
const fs=require("node:fs"),args=process.argv.slice(2).join(" ");
if(${JSON.stringify(name)}==="grok"&&["--version","--help","models"].includes(args)){
  fs.appendFileSync(${JSON.stringify(metadata)},"grok "+args+"\\n");
  const help="Commands:\\n  models    List models\\nOptions:\\n  --model\\n  --no-auto-update\\n  --prompt-file\\n  --output-format\\n  --verbatim\\n  --tools\\n  --disallowed-tools\\n  --deny\\n  --no-plan\\n  --max-turns\\n  --permission-mode";
  const models=fs.existsSync(${JSON.stringify(join(dir,"signed-out"))})?"You are not authenticated.":"You are logged in with private-account\\nAvailable models:\\n  * grok-test (default)";
  console.log(args==="--version"?"grok 1.0.122 (abc)":args==="--help"?help:models);process.exit(0);
}
if(${JSON.stringify(name)}==="codex"&&["--version","exec --help"].includes(args)){
  fs.appendFileSync(${JSON.stringify(metadata)},"codex "+args+"\\n");
  console.log(args==="--version"?"codex-cli 0.180.0":"Options:\\n  --web-search <MODE>");process.exit(0);
}
if(process.argv.includes("--help")&&["claude","agy"].includes(${JSON.stringify(name)})){fs.appendFileSync(${JSON.stringify(metadata)},${JSON.stringify(name)}+"\\n");console.log(${JSON.stringify(name==="claude"?"--model <model>  Model alias 'sonnet'\n--effort <level> low medium high":"no account catalog command")});process.exit(0)}fs.writeFileSync(${JSON.stringify(invoked)},"unexpected CLI invocation");process.exit(1);`);runnable(file);
 }
 let discoveries=0;
 ollama=http.createServer((req,res)=>{
   expect(req.url).toBe("/api/tags");discoveries++;
   res.setHeader("Content-Type","application/json");res.end(JSON.stringify({models:[{name:"fixture-local"},{name:"fixture-cloud",remote_host:"synthetic.invalid"}]}));
 });
 await new Promise<void>(resolve=>ollama!.listen(0,"127.0.0.1",resolve));
 vi.stubEnv("OLLAMA_HOST",`127.0.0.1:${(ollama.address() as {port:number}).port}`);
 ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0,finishRestore:true});
 server=createSolumServer(ctx);await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
 const address=server.address() as {port:number};
 const call=async(method:string,path:string,body?:unknown,headers:Record<string,string>={"X-Solum-Request":"1","X-Solum-Workspace":ctx!.workspaceKey})=>{
   const response=await fetch(`http://127.0.0.1:${address.port}${path}`,{method,headers:{"Content-Type":"application/json",...headers},body:body===undefined?undefined:JSON.stringify(body)});
   return {status:response.status,data:await response.json()};
 };
 const initial=discoveries;
 expect((await call("GET","/api/home/models",undefined,{})).status).toBe(403);
 expect((await call("GET","/api/home/models",undefined,{"X-Solum-Request":"1"})).status).toBe(409);
 expect((await call("GET","/api/home/models",undefined,{"X-Solum-Request":"1","X-Solum-Workspace":"other"})).status).toBe(409);
 expect((await call("GET","/api/home/models?refresh=1")).status).toBe(400);
 expect(discoveries).toBe(initial);
 const snapshot=await call("GET","/api/home/models");expect(snapshot.status).toBe(200);
 expect(Object.keys(snapshot.data).sort()).toEqual(["defaultEffort","defaultModel","models","workspaceKey"]);
 expect(snapshot.data.models.slice(-2).map(({id,name}:{id:string;name:string})=>[id,name])).toEqual([["quota","Quota"],["auto","Solum chooses"]]);
 const entries=snapshot.data.models as Array<Record<string,unknown>>;
 expect(entries.filter(m=>m.room).map(m=>[m.id,m.room])).toEqual(["codex","codex/fixture-codex","codex/fixture-codex/fast","claude","agy"].map(id=>[id,{state:"unknown"}]));
 expect(entries.find(m=>m.id==="quota")).toMatchObject({takes:"codex"});
 expect(entries.find(m=>m.id==="claude")).toMatchObject({name:"Claude Code",available:true,efforts:expect.arrayContaining(["low"])});
 expect(entries.find(m=>m.id==="agy")).toMatchObject({name:"Antigravity CLI",available:true});
 expect(entries.find(m=>m.id==="grok")).toMatchObject({available:false});
 expect(entries.find(m=>m.id==="ollama/fixture-local")).toMatchObject({kind:"local",available:true});
 expect(entries.find(m=>m.id==="ollama/fixture-cloud")).toMatchObject({kind:"api",available:true});
 expect(entries.find(m=>m.id==="claude/sonnet")).toBeUndefined();expect(existsSync(metadata)).toBe(false);
 expect(entries.find(m=>m.id==="codex/fixture-codex/fast")).toMatchObject({provider:"codex",model:"fixture-codex",serviceTier:"fast",efforts:["high"],available:true});
 expect(entries.every(m=>Object.keys(m).every(k=>["id","name","kind","available","note","efforts","provider","model","serviceTier","room","takes"].includes(k))&&m.note==="")).toBe(true);
 expect(JSON.stringify(snapshot.data)).not.toContain("fixture-private-envelope");
 expect(JSON.stringify(snapshot.data)).not.toContain("synthetic.invalid");
 expect(discoveries).toBe(initial+1);
 for(let n=0;n<3;n++){expect((await call("GET","/api/timeline/context")).status).toBe(200);expect((await call("GET","/api/home/models")).status).toBe(200);}
 expect(discoveries).toBe(initial+1);
 updateSettings(ctx.db,{general:{onboardingCompleted:true},models:{routingMode:"manual",defaultProvider:"codex"}});
 const ready=await call("GET","/api/home/models");
 expect(ready.data.models.find((m:{id:string})=>m.id==="claude/sonnet")).toMatchObject({provider:"claude",model:"sonnet",available:true});
 expect(ready.data.models.find((m:{id:string})=>m.id==="grok/grok-test")).toMatchObject({provider:"grok",model:"grok-test",available:true});
 expect(JSON.stringify(ready.data)).not.toContain("private-account");
 expect(existsSync(metadata)).toBe(true);expect(existsSync(invoked)).toBe(false);
 expect((await call("GET","/api/home/models")).data.defaultModel).toBe("codex");
 expect((await call("GET","/api/timeline/context")).data.defaultModel).toBe("codex");
 expect(discoveries).toBe(initial+2);
 const state=(await call("GET","/api/home/conversation")).data;
 const picked=await call("PATCH","/api/home/draft",{value:"draft",onDevice:false,modelId:"claude",attachmentIds:[],expectedRevision:state.draft.revision});
 // What was seen last is enough for a yes, so nobody waits for a new look.
 expect(picked.status).toBe(200);expect(discoveries).toBe(initial+2);
 const edited=await call("PATCH","/api/home/draft",{value:"draft text only",onDevice:false,modelId:"claude",effort:"low",attachmentIds:[],expectedRevision:picked.data.draft.revision});
 expect(edited.status).toBe(200);expect(discoveries).toBe(initial+2);
 expect(readFileSync(metadata,"utf8").split("\n").filter(text=>text.startsWith("codex"))).toEqual(["codex --version","codex exec --help"]);
 // A cache entry expires. No app/provider call is sent; a new passive check observes removal.
 removeProgram(join(dir,"claude"+ending));
 const realNow=performance.now.bind(performance);vi.spyOn(performance,"now").mockImplementation(()=>realNow()+31_000);
 const refreshed=await call("GET","/api/home/models");
 expect(refreshed.data.models.find((m:{id:string})=>m.id==="claude")).toMatchObject({available:false});
 expect(discoveries).toBe(initial+3);
 expect(readFileSync(metadata,"utf8").split("\n").filter(line=>line.startsWith("grok"))).toEqual(["grok --version","grok --help","grok models"]);
 writeFileSync(join(dir,"signed-out"),"");
 expect((await call("GET","/api/models/grok/sign-in")).data.signedIn).toBe(false);
 const afterCheck=(await call("GET","/api/home/models")).data;
 expect(afterCheck.models.find((m:{id:string})=>m.id==="grok")).toMatchObject({available:false});
 expect(afterCheck.models.find((m:{id:string})=>m.id==="grok/grok-test")).toBeUndefined();
 expect(existsSync(invoked)).toBe(false);
 expect((await call("GET","/api/home/conversation")).data).toMatchObject({conversation:null,draft:{value:"draft text only",modelId:"claude",effort:"low"}});
},20_000);

it("marks a model that may learn for the window that cannot ask about it, only while there is no yes",async()=>{
 dir=mkdtempSync(join(tmpdir(),"solum-home-model-learns-"));
 vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("PATH",dir);vi.stubEnv("SOLUM_CREDENTIALS","file");vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");
 runnable(join(dir,"opencode"),`#!${process.execPath}\nprocess.exit(1);`);
 ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0,finishRestore:true});
 server=createSolumServer(ctx);await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
 const address=server.address() as {port:number};
 const row=async(id:string)=>{
   const response=await fetch(`http://127.0.0.1:${address.port}/api/home/models`,{headers:{"X-Solum-Request":"1","X-Solum-Workspace":ctx!.workspaceKey}});
   return ((await response.json()) as {models:Array<Record<string,unknown>>}).models.find(model=>model.id===id);
 };
 expect(await row("opencode/big-pickle")).toMatchObject({available:true,learns:true,note:""});
 allowLearnOnce(ctx.db,"opencode/big-pickle");
 expect(await row("opencode/big-pickle")).not.toHaveProperty("learns");
 expect(await row("opencode/iceman-free")).toMatchObject({learns:true});
 updateSettings(ctx.db,{models:{learnsConsent:{"opencode/iceman-free":OPENCODE_TERMS_VERSION}}});
 expect(await row("opencode/iceman-free")).not.toHaveProperty("learns");
},20_000);

it("begins with a message at once, whether a program or Quota is chosen, while another program takes its time with its list",async()=>{
 dir=mkdtempSync(join(tmpdir(),"solum-home-model-slow-"));
 vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("PATH",dir);vi.stubEnv("SOLUM_CREDENTIALS","file");
 vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");
 const slow=join(dir,"slow"),asked=join(dir,"asked"),seen=join(dir,"seen");
 runnable(join(dir,"claude"),`#!${process.execPath}
if(process.argv[2]==="auth"||process.argv.includes("--help"))process.exit(0);
const fs=require("node:fs");fs.readFileSync(0);
const say=()=>fs.existsSync(${JSON.stringify(seen)})?console.log(JSON.stringify({type:"result",is_error:false,result:JSON.stringify({answer:"Here it is"})})):setTimeout(say,20);say();`);
 runnable(join(dir,"agy"),`#!${process.execPath}
const fs=require("node:fs");fs.appendFileSync(${JSON.stringify(asked)},"x");
const say=()=>fs.existsSync(${JSON.stringify(slow)})?setTimeout(say,20):console.log(process.argv[2]==="models"?"fixture-high\\tFixture (High)":"--model <model>\\nmodels");say();`);
 ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0,finishRestore:true});
 server=createSolumServer(ctx);await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
 const url=`http://127.0.0.1:${(server.address() as {port:number}).port}/api/home/`;
 const call=async(method:string,path:string,body?:object)=>{
   const response=await fetch(url+path,{method,headers:{"Content-Type":"application/json","X-Solum-Request":"1","X-Solum-Workspace":ctx!.workspaceKey},body:body&&JSON.stringify(body)});
   return {status:response.status,data:await response.json()};
 };
 updateSettings(ctx.db,{general:{onboardingCompleted:true},models:{providersOff:["agy"]}});
 await call("GET","models");
 const realNow=performance.now.bind(performance);let later=0;vi.spyOn(performance,"now").mockImplementation(()=>realNow()+later);
 for(const modelId of ["claude","quota"]){
   // What was seen is old by now, and the next look would not end.
   later+=600_000;writeFileSync(slow,"");
   const message=`Asked with ${modelId}`,selected={modelId,onDevice:false,attachmentIds:[]},{data:{draft}}=await call("GET","conversation");
   const saved=await call("PATCH","draft",{...selected,value:message,expectedRevision:draft.revision});
   rmSync(seen,{force:true});
   const answer=call("POST","ask",{...selected,message,expectedRevision:saved.data.draft.revision});
   await vi.waitFor(async()=>expect((await call("GET","conversation")).data.active).toMatchObject({message,modelId,phase:"running"}),5000);
   writeFileSync(seen,"");
   expect((await answer).data).toMatchObject({reply:"Here it is",modelUsed:"claude"});
   const before=readFileSync(asked,"utf8").length,listed=call("GET","models");
   await vi.waitFor(()=>expect(readFileSync(asked,"utf8").length).toBeGreaterThan(before));
   rmSync(slow);expect((await listed).status).toBe(200);
 }
},20_000);
