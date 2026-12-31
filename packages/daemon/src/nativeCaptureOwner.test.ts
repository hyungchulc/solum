import { spawn } from "node:child_process";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,describe,expect,it } from "vitest";
import { OneDb, RecordSearch, updateSettings, SECURE_SKIPS_KEY, captureWindow } from "@solum/core";
import { NativeCaptureOwner } from "./nativeCaptureOwner.js";

let dir:string,db:OneDb,other:OneDb,owner:NativeCaptureOwner|undefined;
const source={activeApp:{name:"Fixture editor",bundleId:"example.fixture"},windowTitle:"Synthetic fixture",windowIdentity:"fixture:1",
  displayId:1,visibleApps:[{name:"Fixture editor",bundleId:"example.fixture"}],visibleNotificationApps:[],visibleWindowTitles:["Synthetic fixture"],
  hasCompleteSourceInventory:true,secureFieldActive:false};
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"solum-owned-capture-"));
  db=new OneDb({workspaceDir:dir});other=new OneDb({workspaceDir:dir});
  updateSettings(db,{connections:{repriseCaptureEnabled:true}});
});
afterEach(()=>{owner?.pause();owner=undefined;other.close();db.close();rmSync(dir,{recursive:true,force:true});});

function fake(mode="good",beforeRevalidate?:()=>void){
  const file=join(dir,"synthetic-native-child.cjs");
  writeFileSync(file,`
const mode=${JSON.stringify(mode)},source=${JSON.stringify(source)};
const send=x=>process.stdout.write(JSON.stringify(x)+"\\n");
let id,captured;
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const p=JSON.parse(line);
 if(p.type==="status")return send({type:"status",id:p.id,permitted:mode!=="denied"});
 if(p.type==="prepare"){const context={...source};if(mode==="unknown")delete context.secureFieldActive;return send({type:"prepared",id:p.id,permitted:true,context});}
 if(p.type==="capture"){id=p.id;if(mode==="ungranted")return send({type:"sample",id,permitted:true,sample:{context:source,text:"synthetic nightjar",capturedAt:new Date().toISOString()}});
   return setTimeout(()=>send({type:"revalidate",id,permitted:true,context:source}),mode==="slow"?200:0);}
 if(p.type==="grant"){if(!p.allowed)return send({type:"sample",id,permitted:true});
   return setTimeout(()=>send({type:"sample",id,permitted:mode!=="lost",sample:{context:{...source,secureFieldActive:mode==="post-secure"},text:"synthetic nightjar 예산안",capturedAt:new Date().toISOString()}}),mode==="slow"?200:0);}
 process.exit(9);
});
`);
  owner=new NativeCaptureOwner(db,()=>{
    const child=spawn(process.execPath,[file],{stdio:["pipe","pipe","ignore"],env:{PATH:"/usr/bin:/bin"}});
    if(beforeRevalidate)child.stdout.on("data",chunk=>{if(chunk.toString().includes('"type":"revalidate"'))beforeRevalidate();});
    return child;
  });
  return owner;
}
async function empty(){
  expect(db.listRecords()).toEqual([]);
  expect(await new RecordSearch(db).search("nightjar")).toEqual([]);
}
// Only a Mac captures, and the pipes and time limits here are those of its helper.
describe.skipIf(process.platform==="win32")("owned capture pipe boundary",()=>{
  it("explicit arm + persisted opt-in + permission, private pre-pixel grant and final commit write searchable Korean OCR",async()=>{
    const transport=fake();
    expect(await transport.captureOnce()).toBe(false);
    updateSettings(other,{connections:{repriseCaptureEnabled:false}});
    expect(await transport.arm()).toBe(false);
    updateSettings(other,{connections:{repriseCaptureEnabled:true}});
    expect(await transport.arm()).toBe(true);
    expect(await transport.captureOnce()).toBe(true);
    const records=db.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({type:"capture",provenance:"ocr",body:"synthetic nightjar 예산안",properties:{source:"solum-native-screen"}});
    expect(await new RecordSearch(db).search("예산안")).toMatchObject([{recordId:records[0]?.id}]);
    expect(captureWindow(db).frames).toMatchObject([{id:records[0]?.id,app:"Fixture editor",text:"synthetic nightjar 예산안"}]);
    transport.pause();expect(await transport.captureOnce()).toBe(false);
  });
  it("refuses permission denial and an unknown or later secure field",async()=>{
    expect(await fake("denied").arm()).toBe(false);await empty();
    let transport=fake("unknown");expect(await transport.arm()).toBe(true);expect(await transport.captureOnce()).toBe(false);transport.pause();
    transport=fake("post-secure");expect(await transport.arm()).toBe(true);expect(await transport.captureOnce()).toBe(false);
    expect(db.getSetting(SECURE_SKIPS_KEY)).toBe(2);await empty();
  });
  it("native owned transport refuses unknown and secure fields even when the legacy setting is off",async()=>{
    updateSettings(other,{privacy:{skipSecureFields:false}});
    let transport=fake("unknown");expect(await transport.arm()).toBe(true);expect(await transport.captureOnce()).toBe(false);transport.pause();
    transport=fake("post-secure");expect(await transport.arm()).toBe(true);expect(await transport.captureOnce()).toBe(false);
    await empty();
  });
  it("fails closed when policy is changed and reverted before the final pre-pixel grant",async()=>{
    const transport=fake("good",()=>{
      updateSettings(other,{privacy:{excludeApps:["Fixture editor"]}});
      updateSettings(other,{privacy:{excludeApps:[]}});
    });
    expect(await transport.arm()).toBe(true);
    expect(await transport.captureOnce()).toBe(false);
    await empty();
  });
  it("rejects an ungranted sample, final permission loss, and an in-flight pause",async()=>{
    let transport=fake("ungranted");expect(await transport.arm()).toBe(true);expect(await transport.captureOnce()).toBe(false);transport.pause();
    transport=fake("lost");expect(await transport.arm()).toBe(true);expect(await transport.captureOnce()).toBe(false);transport.pause();
    transport=fake("slow");expect(await transport.arm()).toBe(true);
    const attempt=transport.captureOnce();transport.pause();expect(await attempt).toBe(false);await empty();
  });
  it.skipIf(!process.env.SOLUM_SYNTHETIC_SWIFT_FIXTURE)("runs a deterministic Swift native payload over the real inherited pipes into One DB, FTS and Timeline",async()=>{
    const binary=process.env.SOLUM_SYNTHETIC_SWIFT_FIXTURE!;
    owner=new NativeCaptureOwner(db,()=>spawn(binary,["--synthetic-owned-capture-test"],{stdio:["pipe","pipe","ignore"],env:{PATH:"/usr/bin:/bin",LANG:"en_US.UTF-8"}}));
    expect(await owner.arm()).toBe(true);
    expect(await owner.captureOnce()).toBe(true);
    const records=db.listRecords();expect(records).toHaveLength(1);
    expect(records[0]!.body.toLowerCase()).toContain("nightjar");
    expect(await new RecordSearch(db).search("nightjar")).toMatchObject([{recordId:records[0]!.id}]);
    expect(captureWindow(db).frames).toMatchObject([{id:records[0]!.id,app:"Fixture Editor"}]);
  },30_000);
});
