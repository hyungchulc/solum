import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,expect,it,vi } from "vitest";
import { OneDb, MemoryHub, ForestAgent, ForestPasses, PLUGIN_DIRS_KEY, updateSettings } from "@solum/core";
import { afterManagedSetup,managedSetupReady } from "./managedSetup.js";
import { createSolumContext } from "./app.js";

afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});
it("admits background work once only after explicit setup, and cancels an unadmitted startup",async()=>{
 vi.useFakeTimers();
 let ready=false;
 const calls=vi.fn();
 const stop=afterManagedSetup(()=>ready,async signal=>{expect(signal.aborted).toBe(false);calls()},{intervalMs:20});
 await vi.advanceTimersByTimeAsync(100);
 expect(calls).not.toHaveBeenCalled();
 ready=true;await vi.advanceTimersByTimeAsync(100);
 expect(calls).toHaveBeenCalledTimes(1);
 await vi.advanceTimersByTimeAsync(100);expect(calls).toHaveBeenCalledTimes(1);
 await stop();
 ready=false;const cancelled=afterManagedSetup(()=>ready,calls,{intervalMs:20});
 await cancelled();ready=true;await vi.advanceTimersByTimeAsync(100);
 expect(calls).toHaveBeenCalledTimes(1);
 const already=afterManagedSetup(()=>true,calls);
 await vi.advanceTimersByTimeAsync(0);expect(calls).toHaveBeenCalledTimes(2);await already();
});
it("fresh managed setup starts no Forest or plugin work and requires an exact saved boolean",async()=>{
 const root=mkdtempSync(join(tmpdir(),"solum-managed-fresh-"));
 const plugin=vi.spyOn(MemoryHub.prototype,"usePlugin").mockResolvedValue("custom:fixture");
 const forest=vi.spyOn(ForestAgent.prototype,"start").mockImplementation(()=>{});
 const recover=vi.spyOn(ForestPasses.prototype,"recover").mockResolvedValue(undefined);
 let ctx:Awaited<ReturnType<typeof createSolumContext>>|undefined;
 try{
  ctx=await createSolumContext({workspaceDir:join(root,".solum"),port:0,finishRestore:true,deferUntilOnboarding:true,cliPlace:{home:root,env:{}}});
  expect(managedSetupReady(ctx.db)).toBe(false);
  await ctx.followSettings();await ctx.activateStartupForest?.();
  expect(plugin).not.toHaveBeenCalled();expect(forest).not.toHaveBeenCalled();expect(recover).not.toHaveBeenCalled();
  ctx.db.setSetting("general.onboardingCompleted","true");
  expect(managedSetupReady(ctx.db)).toBe(false);
  expect(ctx.inboxServer.status().agentsOff).toBe(true);
 }finally{await ctx?.inboxServer.close();ctx?.db.close();rmSync(root,{recursive:true,force:true});}
});
it("preserves a legacy enabled workspace without following integrations during managed setup",async()=>{
 const root=mkdtempSync(join(tmpdir(),"solum-managed-setup-")),workspaceDir=join(root,".solum");
 const db=new OneDb({workspaceDir});
 const record=db.createRecord({type:"note",title:"Fixture existing",body:"preserve",provenance:"user_direct"});
 db.setSetting("reprise.enabled",true);
 db.setSetting(PLUGIN_DIRS_KEY,{fixture:join(root,"inert-plugin")});
 db.setSetting("general.onboardingCompleted","malformed");
 db.close();
 const plugin=vi.spyOn(MemoryHub.prototype,"usePlugin").mockResolvedValue("custom:fixture");
 const forest=vi.spyOn(ForestAgent.prototype,"start").mockImplementation(()=>{});
 const recover=vi.spyOn(ForestPasses.prototype,"recover").mockResolvedValue(undefined);
 let ctx:Awaited<ReturnType<typeof createSolumContext>>|undefined;
 try{
  ctx=await createSolumContext({workspaceDir,port:0,finishRestore:true,deferUntilOnboarding:true,cliPlace:{home:root,env:{}}});
  expect(managedSetupReady(ctx.db)).toBe(false);
  expect(ctx.db.getRecord(record.id)?.body).toBe("preserve");
  expect(ctx.db.listRecords()).toHaveLength(1);
  expect(ctx.db.getSetting("connections.repriseCaptureEnabled")).toBe(true);
  expect(ctx.repriseCapture.status().enabled).toBe(false);
  await ctx.followSettings();await ctx.activateStartupForest?.();
  expect(plugin).not.toHaveBeenCalled();expect(forest).not.toHaveBeenCalled();expect(recover).not.toHaveBeenCalled();
  expect(ctx.inboxServer.status().agentsOff).toBe(true);
  updateSettings(ctx.db,{general:{onboardingCompleted:true}});
  await ctx.followSettings();await ctx.activateStartupForest?.();await ctx.activateStartupForest?.();
  expect(managedSetupReady(ctx.db)).toBe(true);
  expect(plugin).toHaveBeenCalledTimes(1);
  expect(forest).toHaveBeenCalledTimes(1);expect(recover).toHaveBeenCalledTimes(1);
  expect(ctx.repriseCapture.status().enabled).toBe(true);
  expect(ctx.db.getRecord(record.id)?.body).toBe("preserve");
  await ctx.inboxServer.close();ctx.db.close();ctx=undefined;
  const reopened=new OneDb({workspaceDir});try{expect(managedSetupReady(reopened)).toBe(true);expect(reopened.getRecord(record.id)?.body).toBe("preserve");}finally{reopened.close();}
 }finally{await ctx?.inboxServer.close();ctx?.db.close();rmSync(root,{recursive:true,force:true});}
});
