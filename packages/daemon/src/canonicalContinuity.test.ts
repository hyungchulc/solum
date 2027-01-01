import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import type { Server } from "node:http";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
let dir:string|undefined,ctx:SolumContext|undefined,server:Server|undefined;
afterEach(async()=>{
 if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}
 ctx?.db.close();vi.unstubAllEnvs();if(dir)rmSync(dir,{recursive:true,force:true, maxRetries: 10});
});
/** Separate HTTP clients exercise the actual same-workspace canonical protocol.
 * Fake executables merely return controlled JSON and log actual stdin. Never call a provider. */
it("carries a corrected fact across two canonical surfaces and model switch, with fresh record identities and no local-only leak",async()=>{
 dir=mkdtempSync(join(tmpdir(),"solum-continuity-http-"));
 vi.stubEnv("HOME",dir);vi.stubEnv("USERPROFILE",dir);vi.stubEnv("PATH",dir);vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");vi.stubEnv("SOLUM_CREDENTIALS","file");
 const recordQuery="fixtureprojectalpha",otherQuery="fixturedecoybeta";
 const oldUser="Set our project launch to Tuesday ESTABLISHED-USER-731";
 const correction="Correction: our launch is Thursday CORRECTION-USER-982";
 const privateMarker="LOCAL-ONLY-NOT-TO-SEND-453";
 const currentQuestion="Check the corrected schedule and cite the current report.";
 const answer=(text:string)=>JSON.stringify({answer:text}),search=(query:string)=>JSON.stringify({tool:"search_records",query});
 const logs={claude:join(dir,"claude-input"),codex:join(dir,"codex-input")};
 for(const [name,replies] of Object.entries({
  claude:[search(recordQuery),answer("Tuesday originally [R1]."),answer("Acknowledged the correction to Thursday.")],
  codex:[search(otherQuery),search(recordQuery),answer("Thursday [R2]. Unsupported [R88].")],
 })){
  const file=join(dir,name);
  writeFileSync(file,`#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(logs[name as keyof typeof logs])};
const seq=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];
const stdin=fs.readFileSync(0,"utf8");seq.push(stdin);fs.writeFileSync(log,JSON.stringify(seq));
const text=${JSON.stringify(replies)}[seq.length-1]??"UNEXPECTED_EXTRA_DISPATCH";
${name==="claude"?'console.log(JSON.stringify({type:"result",is_error:false,result:text}));':'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));console.log(JSON.stringify({type:"turn.completed"}));'}
`);
  runnable(file);
 }
 ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0,finishRestore:true});
 server=createSolumServer(ctx);await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
 const address=server.address() as {port:number};
 // Both application surfaces are separate clients of the same authenticated-in-app workspace scope.
 const client=()=>async(method:string,route:string,body?:unknown)=>{
  const response=await fetch(`http://127.0.0.1:${address.port}${route}`,{method,headers:{"Content-Type":"application/json","X-Solum-Request":"1","X-Solum-Workspace":ctx!.workspaceKey},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
 };
 const home=client(),timeline=client(),get=async(c:ReturnType<typeof client>)=>{
  const snapshot=await c("GET","/api/home/conversation");
  expect(snapshot.status).toBe(200);return snapshot.data;
 };
 const save=async(c:ReturnType<typeof client>,value:string,modelId:string,onDevice=false)=>{
  const live=await get(c);
  const response=await c("PATCH","/api/home/draft",{value,modelId,onDevice,attachmentIds:[],expectedRevision:live.draft.revision});
  expect(response.status).toBe(200);return response.data.draft;
 };
 const send=async(c:ReturnType<typeof client>,message:string,modelId:string,onDevice=false)=>{
  const draft=await save(c,message,modelId,onDevice);
  const response=await c("POST","/api/home/ask",{message,modelId,onDevice,attachmentIds:[],expectedRevision:draft.revision});
  expect(response.status,response.data.error).toBe(200);return response.data;
 };
 const original=ctx.db.createRecord({type:"note",title:"Fixtureprojectalpha schedule",body:"Fixtureprojectalpha prior Tuesday VERIFIED-OLD-RECORD",provenance:"user_direct"});
 const other=ctx.db.createRecord({type:"note",title:"Fixturedecoybeta background",body:"Fixturedecoybeta unrelated background VERIFIED-DECOY-RECORD",provenance:"user_direct"});
 expect((await get(home)).conversation).toBeNull();
 const first=await send(home,oldUser,"claude");
 expect(first.recordContext.sources).toEqual([expect.objectContaining({recordId:original.id,cited:true,updatedAt:original.updatedAt})]);
 expect(first.reply).toContain("[R1]");
 const corrected=ctx.db.updateRecord(original.id,{body:"Fixtureprojectalpha corrected Thursday VERIFIED-CURRENT-RECORD"})!;
 expect(corrected.id).toBe(original.id);
 // This is the Timeline client's correction to the same conversation, not a new session.
 const second=await send(timeline,correction,"claude");
 expect(second.conversation.id).toBe(first.conversation.id);
 const local=await send(home,privateMarker,"solum-local",true);
 expect(local.conversation.id).toBe(first.conversation.id);
 // Timeline edits the shared question. Home switches its model via the same revisioned draft.
 const prior=await save(timeline,currentQuestion,"claude");
 const switched=await home("PATCH","/api/home/draft",{value:currentQuestion,modelId:"codex",attachmentIds:[],onDevice:false,expectedRevision:prior.revision});
 expect(switched.status).toBe(200);
 const next=await get(timeline);expect(next.draft).toMatchObject({modelId:"codex",value:currentQuestion,revision:switched.data.draft.revision});
 // A stale request from the former model must not be dispatched at all.
 expect((await timeline("POST","/api/home/ask",{message:currentQuestion,modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:prior.revision})).status).toBe(409);
 // Two surfaces press Send almost simultaneously with the same revision. Exactly one claim succeeds.
 const ask={message:currentQuestion,modelId:"codex",onDevice:false,attachmentIds:[],expectedRevision:next.draft.revision};
 const replies=await Promise.all([home("POST","/api/home/ask",ask),timeline("POST","/api/home/ask",ask)]);
 expect(replies.map(r=>r.status).sort()).toEqual([200,409]);
 const final=replies.find(r=>r.status===200)!.data;
 expect(final.conversation.id).toBe(first.conversation.id);
 expect(final.modelUsed).toBe("codex");
 expect(final.reply).toContain("Thursday [R2]");expect(final.reply).toContain("[?]");expect(final.reply).not.toContain("[R88]");
 // [R1] formerly referred to original; it now refers to other. Actual stable ID mapping must reflect this turn's retrieved records.
 expect(final.recordContext.sources).toEqual([
  expect.objectContaining({recordId:other.id,cited:false}),expect.objectContaining({recordId:original.id,cited:true,updatedAt:corrected.updatedAt}),
 ]);
 const snapshot=await get(timeline);
 expect(snapshot.conversation.id).toBe(first.conversation.id);
 expect(snapshot.turns.map((t:{message:string})=>t.message)).toEqual([oldUser,correction,privateMarker,currentQuestion]);
 expect(snapshot.turns[0].recordContext.sources[0].recordId).toBe(original.id);
 expect(snapshot.turns[3].recordContext).toEqual(final.recordContext);
 expect(snapshot.draft.value).toBe("");expect(snapshot.draft.modelId).toBe("codex");
 const claude=JSON.parse(readFileSync(logs.claude,"utf8")) as string[],codex=JSON.parse(readFileSync(logs.codex,"utf8")) as string[];
 expect(claude).toHaveLength(3);expect(codex).toHaveLength(3);
 expect([...claude,...codex].join("\n")).not.toContain(privateMarker);
 const prompt=codex.at(-1)!;
 // What was said in the chat names the correction once; the Home work list names the turn that ended with it once more, and nothing else repeats it.
 const asked=JSON.parse(prompt.slice(prompt.indexOf('{"question"'))) as {question:string;earlier:{text:string}[]};
 const chat=[asked.question,...asked.earlier.map(({text})=>text)].join("\n");
 expect(chat.split("CORRECTION-USER-982").length-1).toBe(1);
 expect(chat).toContain("ESTABLISHED-USER-731");expect(chat.indexOf("ESTABLISHED-USER-731")).toBeLessThan(chat.indexOf("CORRECTION-USER-982"));
 expect(prompt.split("CORRECTION-USER-982").length-1).toBe(2);
 expect(prompt).toContain("VERIFIED-CURRENT-RECORD");expect(prompt).toContain("VERIFIED-DECOY-RECORD");expect(prompt).not.toContain("VERIFIED-OLD-RECORD");
 expect(prompt.length).toBeLessThan(40_000);
 expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM conversations").get()?.n).toBe(1);
 // Memory is still selected by the model and may complete from one tool result + one answer decision.
 const memoryDir=join(ctx.memoryHub.rootDir,"02-ltm");mkdirSync(memoryDir,{recursive:true});
 writeFileSync(join(memoryDir,"owl-fixture.md"),"# Daily fixture\nowl fixture OWL-MEMORY-ONLY-71");
 const memoryLog=join(dir,"memory-prompt");
 runnable(join(dir,"claude"),`#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(memoryLog)};
const seq=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];seq.push(fs.readFileSync(0,"utf8"));fs.writeFileSync(log,JSON.stringify(seq));
const reply=${JSON.stringify([JSON.stringify({tool:"search_memory",query:"owl fixture"}),answer("Memory result [M1].")])}[seq.length-1]??"UNEXPECTED";
console.log(JSON.stringify({type:"result",result:reply}));`);
 const memory=await send(home,"Look for owl fixture","claude");
 expect(memory.reply).toBe("Memory result [M1].");expect(memory.memoryContext.sources).toEqual([expect.objectContaining({path:"02-ltm/owl-fixture.md"})]);
 const memoryInputs=JSON.parse(readFileSync(memoryLog,"utf8")) as string[];
 expect(memoryInputs).toHaveLength(2);expect(memoryInputs[0]).not.toContain("OWL-MEMORY-ONLY-71");expect(memoryInputs[1]).toContain("OWL-MEMORY-ONLY-71");

 // Web remains a separate actual fake CLI invocation enabled only by the user-word capability.
 // The combined decision receives context; the web invocation never receives workspace source bodies or earlier assistant answers.
 const webLog=join(dir,"web-boundary-prompt");
 runnable(join(dir,"claude"),`#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(webLog)};
const seq=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];
const web=process.argv.includes("WebSearch");seq.push({web,input:fs.readFileSync(0,"utf8")});fs.writeFileSync(log,JSON.stringify(seq));
const replies=${JSON.stringify([JSON.stringify({tool:"search_web"}),JSON.stringify({done:true}),JSON.stringify({answer:"Synthetic public result.",pages:[{title:"Fixture public page",url:"https://example.invalid/fixture"}]}),"Public answer [1]."])};
if(web)console.log(JSON.stringify({type:"assistant",message:{content:[{type:"tool_use",name:"WebSearch",input:{query:"fixture public topic"}}]}}));
console.log(JSON.stringify({type:"result",result:replies[seq.length-1]??"UNEXPECTED"}));`);
 const webDraft=await save(timeline,"Look up public fixture topic","claude");
 const web=await timeline("POST","/api/home/ask",{message:webDraft.value,modelId:"claude",web:"claude",onDevice:false,attachmentIds:[],expectedRevision:webDraft.revision});
 expect(web.status,web.data.error).toBe(200);expect(web.data.reply).toBe("Public answer [1].");
 expect(web.data.web.searched).toEqual(["fixture public topic"]);expect(web.data.web.pages[0]).toMatchObject({url:"https://example.invalid/fixture",cited:true});
 const webCalls=JSON.parse(readFileSync(webLog,"utf8")) as {web:boolean;input:string}[];
 expect(webCalls.map(call=>call.web)).toEqual([false,false,true,false]);
 expect(webCalls[2]!.input).toContain("Look up public fixture topic");
 for(const marker of ["OWL-MEMORY-ONLY-71","Memory result [M1]","VERIFIED-CURRENT-RECORD","LOCAL-ONLY-NOT-TO-SEND-453"])expect(webCalls[2]!.input).not.toContain(marker);

},20_000);
