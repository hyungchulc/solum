import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import type {Server} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {createSolumContext,createSolumServer,type SolumContext} from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
let dir:string|undefined,ctx:SolumContext|undefined,server:Server|undefined;
afterEach(async()=>{
 if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}
 ctx?.db.close();vi.unstubAllEnvs();if(dir)rmSync(dir,{recursive:true,force:true, maxRetries: 10});
});
it("lets the model distinguish same-title records from daily memory and read the actual matched page's bounded body",async()=>{
 dir=mkdtempSync(join(tmpdir(),"solum-memory-selection-"));
 vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("PATH",dir);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");vi.stubEnv("SOLUM_CREDENTIALS","file");
 const log=join(dir,"model-log"),fake=join(dir,"claude"),day=new Date().toISOString().slice(0,10),actual="Capture today's notes in your daily journal.",decoy="One DB note is not the daily memory.";
 const decisions=[
  JSON.stringify({tool:"search_records",query:"Welcome to Solum",type:"note"}),
  JSON.stringify({tool:"search_memory",query:"Welcome to Solum "+day,layer:"daily"}),
  JSON.stringify({tool:"read_memory",source:"M1"}),
  JSON.stringify({answer:actual+" [M1]"}),
  JSON.stringify({answer:"4"}),
  JSON.stringify({tool:"search_memory",query:"Welcome to Solum "+day,layer:"daily"}),
  JSON.stringify({tool:"read_memory",source:"M1"}),
  JSON.stringify({answer:"Changed. [M1]"}),
 ];
 writeFileSync(fake,`#!${process.execPath}
const fs=require("node:fs"),file=${JSON.stringify(log)};
const raw=fs.readFileSync(0,"utf8"),system=fs.readFileSync("instructions.txt","utf8");
const calls=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):[];
calls.push({prompt:JSON.parse(raw),system});fs.writeFileSync(file,JSON.stringify(calls));
console.log(JSON.stringify({type:"result",is_error:false,result:${JSON.stringify(decisions)}[calls.length-1]??"UNEXPECTED"}));`);
 runnable(fake);
 ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0,finishRestore:true});
 const daily=join(ctx.memoryHub.rootDir,"05-daily"),stm=join(ctx.memoryHub.rootDir,"04-stm");mkdirSync(daily,{recursive:true});mkdirSync(stm,{recursive:true});
 writeFileSync(join(daily,day+".md"),"# Welcome to Solum\n\n"+actual+"\n");
 writeFileSync(join(daily,"2000-01-01.md"),"# Welcome to Solum\n\nOld daily decoy.\n");
 writeFileSync(join(stm,"welcome.md"),"# Welcome to Solum\n\nSTM wrong layer.\n");
 const record=ctx.db.createRecord({type:"note",title:"Welcome to Solum",body:decoy,provenance:"user_direct"});
 server=createSolumServer(ctx);await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
 const address=server.address() as {port:number};
 const call=async(method:string,route:string,body?:unknown,expected=200)=>{
  const response=await fetch(`http://127.0.0.1:${address.port}${route}`,{method,headers:{"Content-Type":"application/json","X-Solum-Request":"1","X-Solum-Workspace":ctx!.workspaceKey},body:body===undefined?undefined:JSON.stringify(body)});
  expect(response.status).toBe(expected);return response.json();
 };
 const send=async(value:string,expected=200)=>{
  const current=await call("GET","/api/home/conversation");
  const {draft}=await call("PATCH","/api/home/draft",{value,modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:current.draft.revision});
  return call("POST","/api/home/ask",{message:value,modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:draft.revision},expected);
 };
 const reply=await send("What is the sentence under today's Welcome to Solum daily memory?");
 expect(reply.reply).toBe(actual+" [M1]");
 expect(reply.memoryContext.sources[0]).toMatchObject({path:"05-daily/"+day+".md",system:"memory-forest",title:"Welcome to Solum"});
 expect(reply.memoryContext.sources.every((source:{path:string})=>source.path.startsWith("05-daily/"))).toBe(true);
 expect(reply.recordContext.sources[0]).toMatchObject({recordId:record.id,cited:false});
 expect(reply.tools).toEqual(expect.arrayContaining([expect.objectContaining({tool:"read_memory",input:{source:"M1"},outcome:"answered"})]));
 const calls=JSON.parse(readFileSync(log,"utf8"));expect(calls).toHaveLength(4);
 expect(calls[0].system).toContain("A One DB note with a matching title is not proof");
 expect(calls[0].system).toContain("read_memory");
 expect(calls[0].prompt.capabilities.memory).toMatchObject({system:"memory-forest",search:true,utcDay:day,readReturnedSources:[]});
 expect(JSON.stringify(calls[0].prompt.results)).not.toContain(actual);
 expect(JSON.stringify(calls[1].prompt.results)).toContain(decoy);
 expect(calls[1].prompt.observations[0]).toMatchObject({tool:"search_records",outcome:"answered"});
 expect(JSON.stringify(calls[2].prompt.results)).toContain("layer: daily, page: 05-daily/"+day+".md");
 expect(JSON.stringify(calls[2].prompt.results)).not.toContain(actual);
 expect(JSON.stringify(calls[2].prompt.results)).not.toContain("STM wrong layer");
 expect(calls[2].prompt.capabilities.memory.readReturnedSources).toContain("M1");
 expect(JSON.stringify(calls[3].prompt.results)).toContain(actual);
 expect(calls[3].prompt.observations.at(-1)).toMatchObject({tool:"read_memory",outcome:"answered"});
 expect((await send("What is 2 + 2?")).reply).toBe("4");
 expect(JSON.parse(readFileSync(log,"utf8"))).toHaveLength(5);
 // A direct file change after the selected read may not bump the adapter's
 // registry revision. It must not be forwarded as if it were still current: the page is read once more.
 const adapter=ctx.memoryHub.active,originalRead=adapter.read.bind(adapter);
 let reads=0;
 const read=vi.spyOn(adapter,"read").mockImplementation(async(...args)=>{
   const original=await originalRead(...args);
   if(++reads===1)writeFileSync(join(daily,day+".md"),"# Welcome to Solum\n\nChanged local fixture after read.\n");
   return original;
 });
 try{
   expect((await send("Recheck today's Welcome to Solum memory.")).reply).toBe("Changed. [M1]");
   const again=JSON.parse(readFileSync(log,"utf8")).slice(5);
   expect(again).toHaveLength(3);
   for(const {prompt} of again)expect(JSON.stringify(prompt.results)).not.toContain(actual);
   expect(JSON.stringify(again[2].prompt.results)).toContain("Changed local fixture after read.");
   expect(reads).toBeGreaterThan(0);
 }finally{read.mockRestore();}

},20_000);
