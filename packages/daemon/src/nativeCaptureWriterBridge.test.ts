import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex,PassThrough } from "node:stream";
import { afterEach,beforeEach,expect,it } from "vitest";
import { OneDb,RecordSearch,captureWindow,updateSettings,type NativeCaptureContext } from "@solum/core";
import { NativeCaptureWriterBridge,type NativeCaptureAdmissionAuthority,captureWriterKey,encodeCaptureWriterFrame,decodeCaptureWriterFrame } from "./nativeCaptureWriterBridge.js";

const challenge=Buffer.from("00".repeat(32),"ascii"),launchDigest=createHash("sha256").update(challenge).digest("hex");
const key=captureWriterKey(challenge);
const context:NativeCaptureContext={activeApp:{name:"Fixture editor",bundleId:"example.fixture"},windowTitle:"Invented window",windowIdentity:"fixture:1",displayId:1,
  visibleApps:[{name:"Fixture editor",bundleId:"example.fixture"}],visibleNotificationApps:[],visibleWindowTitles:["Invented window"],hasCompleteSourceInventory:true,secureFieldActive:false};
const helperNonce="ab".repeat(32),helperHostNonce="cd".repeat(32),acquisitionNonce="ef".repeat(32);
type P=Record<string,unknown>;
let dir:string,db:OneDb,other:OneDb,bridge:NativeCaptureWriterBridge|undefined,host:Duplex|undefined;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"solum-writer-bridge-fixture-"));db=new OneDb({workspaceDir:dir});other=new OneDb({workspaceDir:dir});updateSettings(db,{connections:{repriseCaptureEnabled:true}});});
afterEach(()=>{bridge?.close();host?.destroy();bridge=undefined;host=undefined;other.close();db.close();rmSync(dir,{recursive:true,force:true});});
function fixture(authority?:NativeCaptureAdmissionAuthority){
  const input=new PassThrough(),output=new PassThrough();
  host=Duplex.from({readable:output,writable:input});host.on("error",()=>{});
  let owned=true;
  bridge=new NativeCaptureWriterBridge(db,Duplex.from({readable:input,writable:output}),Buffer.from(key),launchDigest,()=>owned,authority??{bindHelper:()=>true,current:()=>owned});
  return {client:client(host),revoke:()=>{owned=false;}};
}
function client(stream:Duplex,token=key){
  let salt="initial",seq=0,binding:unknown,session:string,lastFrame:Buffer|undefined;
  const exchange=(type:string,fields:P={},raw?:Buffer):Promise<P|undefined>=>{
    return new Promise((resolve,reject)=>{
      let data=Buffer.alloc(0);
      const timer=setTimeout(()=>{cleanup();reject(new Error("Fixture stream timeout"));},3000);
      const cleanup=()=>{clearTimeout(timer);stream.off("data",receive);stream.off("end",closed);stream.off("close",closed);stream.off("error",closed);};
      const closed=()=>{cleanup();resolve(undefined);};
      const receive=(chunk:Buffer)=>{
        data=Buffer.concat([data,chunk]);const end=data.indexOf(10);if(end<0)return;
        cleanup();try{resolve(decodeCaptureWriterFrame(token,"daemon",salt,data.subarray(0,end)));}catch(e){reject(e);}
      };
      stream.on("data",receive);stream.once("end",closed);stream.once("close",closed);stream.once("error",closed);
      const bytes=raw??encodeCaptureWriterFrame(token,"host",salt,{type,version:1,seq:++seq,...fields});
      lastFrame=Buffer.from(bytes);stream.write(bytes);
    });
  };
  const hello=async()=>{
    const hostNonce="12".repeat(32),response=await exchange("hello",{hostNonce});
    if(response){expect(response.hostNonce).toBe(hostNonce);salt=hostNonce+response.daemonNonce;binding=response.binding;const b=binding as Record<string,string>;session=createHash("sha256").update(["solum-capture-session-v2",helperNonce,helperHostNonce,b.workspace,b.generation,b.policy].join("\0")).digest("hex");}
    return response;
  };
  const admitted=async(overrides:P={})=>exchange("admit",{binding,session,explicitConsent:true,helperNonce,helperHostNonce,helperPid:123,helperStartSeconds:1234567,helperStartMicros:42,...overrides});
  const prepare=async(c:NativeCaptureContext=context)=>exchange("prepare",{binding,session,context:c});
  const grant=async(prepared:P,overrides:P={})=>exchange("revalidate",{binding,session,context,receipt:prepared.receipt,contextDigest:prepared.context,acquisitionId:2,acquisitionNonce,...overrides});
  const commit=async(grant:P,overrides:P={})=>exchange("commit",{binding,session,receipt:grant.receipt,acquisitionId:2,acquisitionNonce,
    sample:{context,text:"invented writer bridge nightjar",capturedAt:new Date().toISOString()},...overrides});
  return {exchange,hello,admitted,prepare,grant,commit,lastFrame:()=>lastFrame!};
}
async function ready(c:ReturnType<typeof client>){
  const offer=await c.hello();expect(offer?.type).toBe("hello");expect(offer?.authorityReady).toBe(true);expect((await c.admitted())?.type).toBe("admitted");
  const p=await c.prepare();expect(p?.type).toBe("prepared");return p!;
}
it("private writer bridge stores only after exact receipt and independent grant",async()=>{
  const {client:c}=fixture();const p=await ready(c);
  expect(db.listRecords()).toEqual([]);
  const g=await c.grant(p);expect(g?.type).toBe("grant");expect(db.listRecords()).toEqual([]);
  expect((await c.commit(g!))?.stored).toBe(true);
  const [record]=db.listRecords();expect(record?.type).toBe("capture");
  expect((await new RecordSearch(db).search("nightjar"))[0]?.recordId).toBe(record?.id);
  expect(captureWindow(db).frames[0]?.id).toBe(record?.id);
});
it("independent cross-language HMAC vector and wrong helper session rejected",async()=>{
  expect(key.toString("hex")).toBe("62bf10e237439ca039d804d2dc0386ef3f9dc63653370d8903fecb19c770fd17");
  const frame=encodeCaptureWriterFrame(key,"host","initial",{type:"hello",version:1,seq:1,hostNonce:"12".repeat(32)});
  expect(JSON.parse(frame.toString()).mac).toBe("3b88ad23da9bea09ef101fd2c277a971a13159bcdfe7e6d09020ab362f08cac7");
  const {client:c}=fixture();await c.hello();
  expect(await c.admitted({session:"00".repeat(32)})).toBeUndefined();expect(db.listRecords()).toEqual([]);
});
it("wrong HMAC/public HTTP credential cannot establish writer session",async()=>{
  const input=new PassThrough(),output=new PassThrough();host=Duplex.from({readable:output,writable:input});host.on("error",()=>{});
  bridge=new NativeCaptureWriterBridge(db,Duplex.from({readable:input,writable:output}),Buffer.from(key),launchDigest,()=>true,{bindHelper:()=>true,current:()=>true});
  const wrong=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest();
  expect(await client(host,wrong).hello()).toBeUndefined();expect(db.listRecords()).toEqual([]);
});
it("captured admission frame cannot replay on another fresh daemon challenge",async()=>{
  const first=fixture();await first.client.hello();expect((await first.client.admitted())?.type).toBe("admitted");
  const prior=first.client.lastFrame();bridge?.close();host?.destroy();
  const second=fixture();await second.client.hello();
  expect(await second.client.exchange("admit",{},prior)).toBeUndefined();
  expect(db.listRecords()).toEqual([]);
});
it("rejects commit without grant, wrong context digest, receipt or helper challenge",async()=>{
  for(const mode of ["early","digest","receipt","challenge"]){
    const {client:c}=fixture();const p=await ready(c);
    if(mode==="early")expect(await c.commit(p)).toBeUndefined();
    else if(mode==="digest")expect(await c.grant(p,{contextDigest:"00".repeat(32)})).toBeUndefined();
    else if(mode==="receipt")expect(await c.grant(p,{receipt:"00".repeat(32)})).toBeUndefined();
    else{const g=await c.grant(p);expect(g?.type).toBe("grant");expect(await c.commit(g!,{acquisitionNonce:"00".repeat(32)})).toBeUndefined();}
    expect(db.listRecords()).toEqual([]);bridge?.close();host?.destroy();
  }
});
it("policy change/revert invalidates both admission and final DB write",async()=>{
  const first=fixture();expect((await first.client.hello())?.type).toBe("hello");
  const old=db.getSetting("connections.captureIntervalSec");
  updateSettings(other,{connections:{captureIntervalSec:17}});updateSettings(other,{connections:{captureIntervalSec:typeof old==="number"?old:5}});
  expect(await first.client.admitted()).toBeUndefined();expect(db.listRecords()).toEqual([]);
  const {client:c}=fixture();const p=await ready(c),g=await c.grant(p);expect(g?.type).toBe("grant");
  updateSettings(other,{connections:{repriseCaptureEnabled:false}});updateSettings(other,{connections:{repriseCaptureEnabled:true}});
  expect(await c.commit(g!)).toBeUndefined();expect(db.listRecords()).toEqual([]);
});
it("secure or excluded sources and revoked owned host never store",async()=>{
  const first=fixture();await first.client.hello();await first.client.admitted();
  expect(await first.client.prepare({...context,secureFieldActive:true})).toBeUndefined();
  const second=fixture();await second.client.hello();await second.client.admitted();
  expect(await second.client.prepare({...context,activeApp:{name:"Solum",bundleId:"dev.solum.app"}})).toBeUndefined();
  const third=fixture();const p=await ready(third.client),g=await third.client.grant(p);third.revoke();
  expect(await third.client.commit(g!)).toBeUndefined();expect(db.listRecords()).toEqual([]);
});
// Only the app on a Mac hands such a pipe over.
it.skipIf(process.platform==="win32")("actual isolated child inherited fd3 stores one synthetic record and no replay",async()=>{
  // No actual app, helper or personal workspace. The root launch challenge is
  // written to the child's owned stdin and the private fd3 is an anonymous pipe.
  const script=`import {Socket} from 'node:net'; import {createHash} from 'node:crypto';
    import {OneDb} from '@solum/core'; import {NativeCaptureWriterBridge,captureWriterKey} from './src/nativeCaptureWriterBridge.ts';
    const chunks=[]; for await(const c of process.stdin) chunks.push(c);
    const challenge=Buffer.concat(chunks); const digest=createHash('sha256').update(challenge).digest('hex');
    const db=new OneDb({workspaceDir:process.argv[1]}); const stream=new Socket({fd:3,readable:true,writable:true});
    new NativeCaptureWriterBridge(db,stream,captureWriterKey(challenge),digest,()=>!stream.destroyed,{bindHelper:()=>true,current:()=>!stream.destroyed});
    challenge.fill(0); stream.once('close',()=>db.close());`;
  const child=spawn(process.execPath,["--import","tsx","--input-type=module","-e",script,dir],{stdio:["pipe","ignore","ignore","pipe"],env:{PATH:"/usr/bin:/bin"}});
  const done=new Promise<number|null>((resolve,reject)=>{child.once("exit",resolve);child.once("error",reject);});
  try{
    child.stdin!.end(challenge);const stream=child.stdio[3] as Duplex,c=client(stream);
    const p=await ready(c),g=await c.grant(p);expect(g?.type).toBe("grant");expect((await c.commit(g!))?.stored).toBe(true);
    expect(await done).toBe(0);expect(db.listRecords()).toHaveLength(1);
  }finally{if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");await done.catch(()=>{});}
},10_000);

it("active writer stream proactively closes on policy drift while helper is waiting",async()=>{
  const {client:c}=fixture();const p=await ready(c);const g=await c.grant(p);expect(g?.type).toBe("grant");
  const closed=new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("writer did not revoke")),1000);
    host!.once("end",()=>{clearTimeout(timer);resolve();});host!.once("close",()=>{clearTimeout(timer);resolve();});});
  updateSettings(other,{connections:{repriseCaptureEnabled:false}});updateSettings(other,{connections:{repriseCaptureEnabled:true}});
  await closed;expect(db.listRecords()).toEqual([]);
});
it("independent native helper generation binding and revocation gate the writer even on valid consent wire",async()=>{
  let evidence:unknown;
  const first=fixture({bindHelper:e=>{evidence=e;return false;},current:()=>false});
  await first.client.hello();expect(await first.client.admitted()).toBeUndefined();
  expect(evidence).toEqual({pid:123,startSeconds:1234567,startMicros:42});expect(db.listRecords()).toEqual([]);
  let nativeLive=true;
  const second=fixture({bindHelper:()=>true,current:()=>nativeLive});
  const p=await ready(second.client),g=await second.client.grant(p);expect(g?.type).toBe("grant");
  nativeLive=false; // owned transport remains live, independent native proof revoked
  expect(await second.client.commit(g!)).toBeUndefined();expect(db.listRecords()).toEqual([]);
});
it("production-like default bridge gives only proof/offer and denies admission",async()=>{
  const input=new PassThrough(),output=new PassThrough();
  host=Duplex.from({readable:output,writable:input});host.on("error",()=>{});
  bridge=new NativeCaptureWriterBridge(db,Duplex.from({readable:input,writable:output}),Buffer.from(key),launchDigest,()=>true);
  const c=client(host);const offer=await c.hello();expect(offer?.type).toBe("hello");expect(offer?.authorityReady).toBe(false);
  expect(await c.admitted()).toBeUndefined();expect(db.listRecords()).toEqual([]);
});

it("caller cannot assert independent verifier readiness in hello",async()=>{
  const {client:c}=fixture();expect(await c.exchange("hello",{hostNonce:"12".repeat(32),authorityReady:true})).toBeUndefined();
  expect(db.listRecords()).toEqual([]);
});
