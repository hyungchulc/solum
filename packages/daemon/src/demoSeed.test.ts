import { mkdtempSync,mkdirSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect,it } from "vitest";
import { OneDb,createBackup,prepareRestore,seedExamples } from "@solum/core";
import { createSolumContext } from "./app.js";
import { acquireDaemonWorkspace } from "./daemonOwnership.js";

it("a fresh managed workspace stays empty; examples are put in only when asked and deleting them does not reseed",async()=>{
 const root=mkdtempSync(join(tmpdir(),"solum-demo-fresh-")),workspaceDir=join(root,".solum");
 let ctx:Awaited<ReturnType<typeof createSolumContext>>|undefined;
 const release=await acquireDaemonWorkspace(workspaceDir);

 try{
  ctx=await createSolumContext({workspaceDir,port:0,finishRestore:true,deferUntilOnboarding:true,cliPlace:{home:root,env:{}}});
  expect(ctx.db.createdDatabase).toBe(true);
  expect(ctx.db.listRecords()).toEqual([]);
  expect(ctx.db.listDashboards()).toEqual([]);
  expect(seedExamples(ctx.db)).toBe(true);
  const seeded=ctx.db.listRecords();expect(seeded).toHaveLength(13);expect(seeded.every(x=>x.properties.demo===true)).toBe(true);
  for(const sample of seeded)ctx.db.deleteRecord(sample.id);
  ctx.db.close();ctx=undefined;
  ctx=await createSolumContext({workspaceDir,port:0,finishRestore:true,deferUntilOnboarding:true,cliPlace:{home:root,env:{}}});
  expect(ctx.db.createdDatabase).toBe(false);expect(ctx.db.listRecords()).toEqual([]);
 }finally{ctx?.db.close();release();rmSync(root,{recursive:true,force:true});}
});
it("existing empty DB or older workspace with files and no DB does not gain samples; fixtures can explicitly opt in",async()=>{
 const root=mkdtempSync(join(tmpdir(),"solum-demo-old-"));
 const existing=join(root,"existing"),older=join(root,"older");
 mkdirSync(older);writeFileSync(join(older,"legacy-fixture.txt"),"unrelated old data");
 const raw=new OneDb({workspaceDir:existing});expect(raw.createdDatabase).toBe(true);raw.close();
 let ctx:Awaited<ReturnType<typeof createSolumContext>>|undefined;
 try{
  for(const workspaceDir of [existing,older]){
   ctx=await createSolumContext({workspaceDir,port:0,cliPlace:{home:root,env:{}}});
   expect(ctx.db.listRecords()).toEqual([]);
   ctx.db.close();ctx=undefined;
  }
  ctx=await createSolumContext({workspaceDir:existing,port:0,seedDemo:true,cliPlace:{home:root,env:{}}});
  expect(ctx.db.listRecords().length).toBeGreaterThan(0);
 }finally{ctx?.db.close();rmSync(root,{recursive:true,force:true});}
});
it("an intentionally empty backup restores empty, even over a newer nonempty DB",async()=>{
 const root=mkdtempSync(join(tmpdir(),"solum-demo-restore-")),workspaceDir=join(root,"workspace"),folder=join(root,"backups");
 mkdirSync(folder);let ctx:Awaited<ReturnType<typeof createSolumContext>>|undefined;
 try{
  ctx=await createSolumContext({workspaceDir,port:0,seedDemo:false,cliPlace:{home:root,env:{}}});
  expect(ctx.db.listRecords()).toEqual([]);
  const backup=await createBackup(ctx.db,folder);
  ctx.db.createRecord({type:"note",title:"Fixture after backup",body:"test",provenance:"user_direct"});
  await prepareRestore(ctx.db,folder,backup.name);ctx.db.close();ctx=undefined;
  ctx=await createSolumContext({workspaceDir,port:0,finishRestore:true,deferUntilOnboarding:true,cliPlace:{home:root,env:{}}});
  expect(ctx.db.listRecords()).toEqual([]);
 }finally{ctx?.db.close();rmSync(root,{recursive:true,force:true});}
});
