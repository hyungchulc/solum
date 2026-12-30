import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { beginIncognito,endIncognito,OneDb,NativeCaptureWriter,RecordSearch,captureWindow,updateSettings,workspaceKey,type NativeCaptureContext } from "@solum/core";
import { NativeCaptureRuntime,type NativeCapturePort } from "./nativeCaptureRuntime.js";

let dir:string,db:OneDb,other:OneDb,runtime:NativeCaptureRuntime|undefined;
const context:NativeCaptureContext={activeApp:{name:"Fixture editor",bundleId:"example.fixture"},windowTitle:"Invented window",windowIdentity:"fixture:1",displayId:1,
  visibleApps:[{name:"Fixture editor",bundleId:"example.fixture"}],visibleNotificationApps:[],visibleWindowTitles:["Invented window"],hasCompleteSourceInventory:true,secureFieldActive:false};
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"solum-native-runtime-fixture-"));
  db=new OneDb({workspaceDir:dir});other=new OneDb({workspaceDir:dir});
  updateSettings(db,{connections:{repriseCaptureEnabled:true}});
});
afterEach(async()=>{await runtime?.close();runtime=undefined;other.close();db.close();rmSync(dir,{recursive:true,force:true});});
function clock(){
  const work=new Map<ReturnType<typeof setTimeout>,()=>void>();
  let id=0;
  return {work,after:(_delay:number,callback:()=>void)=>{
    const timer=(++id as unknown) as ReturnType<typeof setTimeout>;work.set(timer,callback);return timer;
  },cancel:(timer:ReturnType<typeof setTimeout>)=>{work.delete(timer);},fire:()=>{
    const next=work.entries().next().value;if(!next)throw Error("No fixture timer");
    work.delete(next[0]);next[1]();
  }};
}
function fixture(beforeCommit?:()=>Promise<void>){
  const timer=clock();
  let verified=true,granted=true,spawned=0,acquisitions=0,asked=0;
  runtime=new NativeCaptureRuntime(db,{verified:()=>verified,owner:(stillAuthorized)=>{
    spawned++;
    let armed=false;
    const writer=new NativeCaptureWriter(db,()=>armed&&stillAuthorized(),true);
    const port:NativeCapturePort={
      arm:async()=>{armed=true;return writer.arm()},
      isArmed:()=>armed&&stillAuthorized(),
      pause:()=>{armed=false;writer.pause()},
      captureOnce:async()=>{
        asked++;
        const ticket=writer.begin(context);
        if(!ticket||!writer.revalidate(ticket,context))return false;
        acquisitions++;
        await beforeCommit?.();
        return !!writer.commit(ticket,{context,text:"invented native runtime nightjar",capturedAt:new Date().toISOString()});
      },
    };return port;
  }},timer);
  return {runtime,timer,grant:{workspaceKey:workspaceKey(db),valid:()=>granted},spawned:()=>spawned,acquisitions:()=>acquisitions,asked:()=>asked,
    deny:()=>{verified=false},revoke:()=>{granted=false}};
}
it("managed context without a verified native authority never arms even with persisted preference on",async()=>{
  runtime=new NativeCaptureRuntime(db);
  expect(runtime.status()).toEqual({state:"unavailable",captured:0});
  expect(await runtime.arm({workspaceKey:workspaceKey(db),valid:()=>true})).toBe(false);
  runtime.reconcile();expect(db.listRecords()).toEqual([]);
});
it("unverified or stale workspace grants do not create a child",async()=>{
  const now=fixture();
  expect(await now.runtime.arm({...now.grant,workspaceKey:"other-workspace"})).toBe(false);
  now.deny();expect(await now.runtime.arm(now.grant)).toBe(false);
  expect(now.spawned()).toBe(0);expect(now.timer.work.size).toBe(0);
});
it("one explicitly granted synthetic capture writes the existing searchable Timeline path",async()=>{
  const now=fixture();expect(await now.runtime.arm(now.grant)).toBe(true);
  expect(now.acquisitions()).toBe(0);expect(now.timer.work.size).toBe(1);
  now.timer.fire();
  await vi.waitFor(()=>expect(now.runtime.status()).toEqual({state:"running",captured:1}));
  expect(now.timer.work.size).toBe(1);
  const [record]=db.listRecords();expect(record?.type).toBe("capture");
  expect((await new RecordSearch(db).search("nightjar"))[0]?.recordId).toBe(record?.id);
  expect(captureWindow(db).frames[0]?.id).toBe(record?.id);
  await now.runtime.close();expect(now.timer.work.size).toBe(0);
});
it("does not ask the native owner for anything while Solum is incognito, and goes on after it",async()=>{
  const now=fixture();expect(await now.runtime.arm(now.grant)).toBe(true);
  beginIncognito(other,true);
  for(let i=0;i<3;i++){now.timer.fire();await vi.waitFor(()=>expect(now.timer.work.size).toBe(1));}
  expect([now.asked(),now.acquisitions(),db.listRecords()]).toEqual([0,0,[]]);
  endIncognito(other);now.timer.fire();
  await vi.waitFor(()=>expect(now.runtime.status()).toEqual({state:"running",captured:1}));
  expect([now.asked(),now.acquisitions()]).toEqual([1,1]);
});
it("revoking a grant during an in-flight attempt invalidates final persistence and never reschedules",async()=>{
  let finish!:()=>void;const hold=new Promise<void>(resolve=>{finish=resolve});
  const now=fixture(()=>hold);expect(await now.runtime.arm(now.grant)).toBe(true);
  now.timer.fire();await vi.waitFor(()=>expect(now.acquisitions()).toBe(1));
  expect(now.timer.work.size).toBe(0);
  now.revoke();finish();
  await vi.waitFor(()=>expect(now.runtime.status().state).toBe("blocked"));
  expect(db.listRecords()).toEqual([]);expect(now.timer.work.size).toBe(0);
});
it("policy changes require a fresh grant and no automatic resume even if reverted",async()=>{
  const now=fixture();expect(await now.runtime.arm(now.grant)).toBe(true);
  updateSettings(other,{privacy:{excludeApps:["Fixture editor"]}});now.runtime.reconcile();
  expect(now.runtime.status().state).toBe("blocked");expect(now.timer.work.size).toBe(0);
  updateSettings(other,{privacy:{excludeApps:[]}});now.runtime.reconcile();
  expect(now.runtime.status().state).toBe("blocked");expect(now.spawned()).toBe(1);
});
