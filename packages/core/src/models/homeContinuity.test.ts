import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {describe,it,expect} from "vitest";
import {Conversations} from "../db/conversations.js";
import {OneDb} from "../db/oneDb.js";
import {prepareHomeContinuity} from "./homeContinuity.js";
describe("single Home history continuity",()=>{
  it("preserves recent exchange across models; separates, validates and clears durable summaries",async()=>{
    const dir=await mkdtemp(join(tmpdir(),"solum-home-context-")),db=new OneDb({workspaceDir:dir});
    try{
      const chat=new Conversations(db);let id:string|undefined;
      for(let i=0;i<18;i++)id=chat.add(id,{message:`Turn ${i} ${"A".repeat(1100)}`,reply:`Answer ${i} ${"B".repeat(1100)} end-${i}`,modelUsed:i%2?"claude":"codex",onDevice:false,context:[],files:[]})!.id;
      chat.add(id,{message:"LOCAL-PRIVATE-MARKER",reply:"PRIVATE ANSWER",modelUsed:"ollama/local",onDevice:true,context:[],files:[]});
      const share=prepareHomeContinuity(db,id!,false)!;
      expect(share.recent.map(x=>x.text).join("")).toContain("end-17");
      expect(share.compact).toBeDefined();expect(JSON.stringify(share)).not.toContain("LOCAL-PRIVATE-MARKER");
      expect(share.save("Prior allowed decisions","claude")?.text).toContain("Prior allowed decisions");
      expect(prepareHomeContinuity(db,id!,false)?.summary?.text).toContain("Prior allowed decisions");
      const local=prepareHomeContinuity(db,id!,true)!;
      expect(local.recent.map(x=>x.text).join("")).toContain("LOCAL-PRIVATE-MARKER");
      expect(local.summary).toBeUndefined();
      local.save("Local private summary","ollama/local");
      expect(prepareHomeContinuity(db,id!,false)?.summary?.text).not.toContain("Local private summary");
      const row=share.compact!.sourceIds[0]!;
      db.sqlite.prepare("UPDATE conversation_turns SET reply=? WHERE id=?").run("changed fixture",row);
      expect(share.current()).toBe(false);expect(share.save("stale","claude")).toBeUndefined();
      expect(prepareHomeContinuity(db,id!,false)?.summary).toBeUndefined();
      expect(db.sqlite.prepare("SELECT count(*) AS n FROM home_conversation_summaries").get()?.n).toBe(0);
      expect(chat.delete(id!)).toBe(true);expect(prepareHomeContinuity(db,id!,false)).toBeUndefined();
    }finally{db.close();await rm(dir,{recursive:true,force:true});}
  });
  it("rolls oldest-first beyond the recent window without dropping earlier covered context",async()=>{
    const dir=await mkdtemp(join(tmpdir(),"solum-roll-context-")),db=new OneDb({workspaceDir:dir});
    try{
      const chats=new Conversations(db);let id:string|undefined;
      for(let i=0;i<140;i++)id=chats.add(id,{message:`Decision ${i} ${"x".repeat(800)}`,reply:`Confirmed ${i} ${"y".repeat(800)}`,modelUsed:"claude",onDevice:false,context:[],files:[]})!.id;
      const first=prepareHomeContinuity(db,id!,false)!;
      expect(first.compact?.text).toContain("Decision 0");
      first.save("Earliest retained decision","claude");
      const next=prepareHomeContinuity(db,id!,false)!;
      expect(next.compact?.text).toContain("Earliest retained decision");
      expect(next.compact?.sourceIds[0]).toBeGreaterThan(first.compact!.sourceIds.at(-1)!);
      next.save("Earlier decision and later notes","codex");
      const after=prepareHomeContinuity(db,id!,false)!;
      expect(after.summary?.text).toContain("Earlier decision and later notes");
      expect(after.recent.at(-1)?.text).toContain("Confirmed 139");
      expect(after.compact?.text).toContain("Earlier decision and later notes");
    }finally{db.close();await rm(dir,{recursive:true,force:true});}
  });

});
