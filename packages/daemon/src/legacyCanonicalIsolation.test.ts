import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {Server} from "node:http";
import {afterEach,expect,it,vi} from "vitest";
import {Conversations} from "@solum/core";
import {createSolumContext,createSolumServer,type SolumContext} from "./app.js";
import {homeConversation,sharedHomeOwns} from "./homeConversation.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir:string|undefined,ctx:SolumContext|undefined,server:Server|undefined;
afterEach(async()=>{
 if(dir)writeFileSync(join(dir,"release"),"release");
 if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}
 ctx?.db.close();vi.unstubAllEnvs();if(dir)rmSync(dir,{recursive:true,force:true, maxRetries: 10});
});
const waitFor=async(condition:()=>boolean)=>{
 for(let i=0;i<300;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,10));}
 throw new Error("synthetic provider did not enter");
};
it("isolates legacy chat/delete/call mutations from the shared owner and does not adopt while a legacy answer is pending",async()=>{
 dir=mkdtempSync(join(tmpdir(),"solum-legacy-canonical-fixture-"));
 vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("PATH",dir);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");vi.stubEnv("SOLUM_CREDENTIALS","file");
 const log=join(dir,"calls"),release=join(dir,"release");
 const fake=join(dir,"claude");
 writeFileSync(fake,`#!${process.execPath}
const fs=require("node:fs"),input=fs.readFileSync(0,"utf8"),log=${JSON.stringify(log)},release=${JSON.stringify(release)};
fs.appendFileSync(log,"call\\n");
const timer=setInterval(()=>{if(fs.existsSync(release)){clearInterval(timer);console.log(JSON.stringify({type:"result",result:JSON.stringify({answer:"SYNTHETIC"}),is_error:false}));}},10);
setTimeout(()=>{clearInterval(timer);process.exit(2)},5000).unref();`);
 runnable(fake);
 ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0,finishRestore:true});
 const conv=new Conversations(ctx.db),old=conv.add(undefined,{message:"old",reply:"old answer",modelId:"claude",modelUsed:"claude",onDevice:false,context:[],files:[]})!;
 server=createSolumServer(ctx);await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
 const address=server.address() as {port:number};
 const call=async(method:string,path:string,body?:unknown)=>{
   const response=await fetch(`http://127.0.0.1:${address.port}${path}`,{method,headers:{"Content-Type":"application/json","X-Solum-Request":"1","X-Solum-Workspace":ctx!.workspaceKey},body:body===undefined?undefined:JSON.stringify(body)});
   return {status:response.status,data:await response.json()};
 };
 const n=()=>existsSync(log)?readFileSync(log,"utf8").trim().split("\n").length:0;
 const legacy=call("POST","/api/chat",{message:"old client",conversationId:old.id,modelId:"claude"});
 await waitFor(()=>n()===1);
 expect((await call("GET","/api/home/conversation")).status).toBe(409);
 expect(sharedHomeOwns(ctx.db,old.id)).toBe(false);
 writeFileSync(release,"go");
 expect((await legacy).status).toBe(200);
 const current=(await call("GET","/api/home/conversation")).data;
 expect(current.conversation.id).toBe(old.id);expect(current.turns).toHaveLength(2);
 rmSync(release);
 const draft=(await call("PATCH","/api/home/draft",{value:"shared next",modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:current.draft.revision})).data.draft;
 const pending=call("POST","/api/home/ask",{message:draft.value,modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:draft.revision});
 await waitFor(()=>n()===2);
 expect((await call("POST","/api/chat",{message:"wrong composer",modelId:"claude",conversationId:old.id})).status).toBe(409);
 expect((await call("DELETE",`/api/conversations/${old.id}`)).status).toBe(409);
 expect((await call("POST","/api/home/reset",{})).status).toBe(409);
 expect(n()).toBe(2);
 writeFileSync(release,"go");
 const real=await pending;expect(real.status,real.data.error).toBe(200);
 expect(real.data.conversation.id).toBe(old.id);
 expect((await call("GET",`/api/conversations/${old.id}`)).data.turns).toHaveLength(3);
 expect((await call("DELETE",`/api/conversations/${old.id}`)).status).toBe(409);
 expect((await call("POST","/api/chat",{message:"wrong again",modelId:"claude",conversationId:old.id})).status).toBe(409);
 // A synthetic durable waiting claim protects the approval route without invoking an actual tool.
 const store=homeConversation(ctx).store,d=store.saveDraft("waiting",false,[],store.draft().revision,{modelId:"claude"});
 const claim=store.claim("waiting",false,[],d.revision,"claude");
 store.waiting(claim.id,"fixture-call");
 expect((await call("POST","/api/chat/calls/fixture-call",{approved:true})).status).toBe(409);
 expect((await call("DELETE","/api/chat/calls/fixture-call")).data.error).toContain("shared Home");
 expect(store.state(()=>[]).active?.phase).toBe("waiting");
 store.finish(claim.id,false);
 const other=conv.add(undefined,{message:"other",reply:"other reply",modelId:"claude",modelUsed:"claude",onDevice:false,context:[],files:[]})!;
 expect((await call("POST","/api/chat",{message:"other continued",modelId:"claude",conversationId:other.id})).status).toBe(200);
 expect((await call("DELETE",`/api/conversations/${other.id}`)).status).toBe(200);
 expect(conv.get(old.id)).not.toBeNull();
 const preview=await call("POST","/api/home/reset",{});expect(preview.status).toBe(200);
 expect((await call("POST","/api/home/reset",{confirmToken:preview.data.token})).status).toBe(200);
 expect(conv.get(old.id)).toBeNull();
},20_000);
