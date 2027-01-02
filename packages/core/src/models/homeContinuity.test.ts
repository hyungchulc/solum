import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {describe,it,expect} from "vitest";
import {Conversations} from "../db/conversations.js";
import {OneDb} from "../db/oneDb.js";
import {prepareHomeContinuity,shortened} from "./homeContinuity.js";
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
  it("lets two turns that run side by side each go on when one of them extends the synopsis, but not when a turn in it changes",async()=>{
    const dir=await mkdtemp(join(tmpdir(),"solum-beside-context-")),db=new OneDb({workspaceDir:dir});
    try{
      const chats=new Conversations(db);let id:string|undefined;
      for(let i=0;i<140;i++)id=chats.add(id,{message:`Decision ${i} ${"x".repeat(800)}`,reply:`Confirmed ${i} ${"y".repeat(800)}`,modelUsed:"claude",onDevice:false,context:[],files:[]})!.id;
      const kept=()=>prepareHomeContinuity(db,id!,false)!.summary?.text;
      for(const words of ["First","Second","Third"]){
        // As an earlier Solum has written it.
        if(words==="Third")db.sqlite.exec("UPDATE home_conversation_summaries SET generation=NULL");
        const one=prepareHomeContinuity(db,id!,false)!,other=prepareHomeContinuity(db,id!,false)!;
        expect(one.save(`${words} synopsis`,"claude")?.text).toContain(`${words} synopsis`);
        expect(other.current()).toBe(true);
        // It serves the turn that has made it. What is kept is the one that was there first.
        expect(other.save("Another one","claude")?.text).toContain("Another one");
        expect(kept()).toContain(`${words} synopsis`);
        expect(one.current()&&other.current()).toBe(true);
      }
      const one=prepareHomeContinuity(db,id!,false)!,other=prepareHomeContinuity(db,id!,false)!,covered=chats.turns(id!)[0]!.id!;
      db.sqlite.prepare("UPDATE conversation_turns SET reply='Changed' WHERE id=?").run(covered);
      expect([one.current(),other.current(),kept()]).toEqual([false,false,undefined]);
      // Made anew with the words as they are now, it is not the one that they have got.
      prepareHomeContinuity(db,id!,false)!.save("Made anew","claude");
      expect([one.current(),other.current()]).toEqual([false,false]);
    }finally{db.close();await rm(dir,{recursive:true,force:true});}
  });
  it("asks for a synopsis only now and then once a conversation is long, and still leaves no turn out",async()=>{
    const dir=await mkdtemp(join(tmpdir(),"solum-often-synopsis-")),db=new OneDb({workspaceDir:dir});
    try{
      const chats=new Conversations(db);let id:string|undefined,asked=0;const covered=new Set<number>();
      for(let i=0;i<120;i++){
        id=chats.add(id,{message:`Question ${i} ${"x".repeat(300)}`,reply:`Reply ${i} ${"y".repeat(1200)}`,modelUsed:"claude",onDevice:false,context:[],files:[]})!.id;
        const now=prepareHomeContinuity(db,id,false)!;
        if(now.compact){asked++;for(const one of now.compact.sourceIds)covered.add(one);expect(now.save(`Up to ${i}`,"claude")?.text).toContain("0 older turn(s) still awaiting");}
        // Each turn goes along as it is, or in the synopsis.
        const next=prepareHomeContinuity(db,id,false)!,words=next.recent.map(({text})=>text).join("\n");
        expect(next.compact).toBeUndefined();expect(next.pending).toBe(0);
        chats.turns(id).forEach(turn=>expect(covered.has(turn.id!)||words.includes(turn.message)).toBe(true));
        expect(covered.has(chats.lastTurn(id)!)).toBe(false);
      }
      expect(asked).toBeGreaterThan(8);expect(asked).toBeLessThan(20);
    }finally{db.close();await rm(dir,{recursive:true,force:true});}
  });
  // The window of a large model has room for more than the most turns that go along, and so have very short messages in any.
  it.each([["short",60,400,200_000],["very short",2,4,undefined]] as const)("asks for one only now and then where the messages are %s too, and leaves no turn out",async(_name,question,answer,window)=>{
    const dir=await mkdtemp(join(tmpdir(),"solum-short-synopsis-")),db=new OneDb({workspaceDir:dir});
    try{
      const chats=new Conversations(db);let id:string|undefined;const asked:number[]=[],covered=new Set<number>();
      for(let i=0;i<400;i++){
        id=chats.add(id,{message:`Q${i}. ${"x".repeat(question)}`,reply:"y".repeat(answer),modelUsed:"claude",onDevice:false,context:[],files:[]})!.id;
        const now=prepareHomeContinuity(db,id,false,window)!;
        if(now.compact){asked.push(i);for(const one of now.compact.sourceIds)covered.add(one);expect(now.save(`Up to ${i}`,"claude")?.text).toContain("0 older turn(s) still awaiting");}
        // Those that go along as they are begin right behind the last one of the synopsis, or before it.
        const next=prepareHomeContinuity(db,id,false,window)!;
        expect(next.pending).toBe(0);expect(next.compact).toBeUndefined();expect(covered.size+next.recent.length/2).toBeGreaterThanOrEqual(i+1);
      }
      // 304 of the 400 no longer go along as they are. Without a limit in turns that was a call for each of them.
      expect(asked.length).toBeGreaterThan(5);expect(asked.length).toBeLessThan(12);
      asked.slice(1).forEach((at,index)=>expect(at-asked[index]!).toBeGreaterThan(20));
    }finally{db.close();await rm(dir,{recursive:true,force:true});}
  },60_000);
  it("follows the window of the model, and keeps a synopsis through a larger one",async()=>{
    const dir=await mkdtemp(join(tmpdir(),"solum-window-context-")),db=new OneDb({workspaceDir:dir});
    try{
      const chats=new Conversations(db);let id:string|undefined;
      for(let i=0;i<60;i++)id=chats.add(id,{message:`Decision ${i} ${"가".repeat(200)}`,reply:`Confirmed ${i} ${"나".repeat(200)}`,modelUsed:"claude",onDevice:false,context:[],files:[]})!.id;
      const length=(window?:number)=>prepareHomeContinuity(db,id!,false,window)!.recent.length/2;
      expect([length(4096),length(32_768),length(1_000_000)]).toEqual([2,32,60]);
      expect(length()).toBe(56);
      const small=prepareHomeContinuity(db,id!,false,4096)!;
      expect(small.compact!.most).toBeLessThan(500);expect(small.compact!.text).toContain("Decision 0 ");expect(small.pending).toBe(58);
      small.save("Kept synopsis","ollama/small");
      // The large one holds everything itself, and the next small one still has what was made for it.
      const large=prepareHomeContinuity(db,id!,false,1_000_000)!;
      expect([large.summary,large.compact,large.pending]).toEqual([undefined,undefined,0]);
      const again=prepareHomeContinuity(db,id!,false,4096)!;
      expect(again.summary?.text).toContain("Kept synopsis");
      expect(again.compact!.sourceIds[0]).toBe(small.compact!.sourceIds.at(-1)!+1);
    }finally{db.close();await rm(dir,{recursive:true,force:true});}
  });
  it("shortens a synopsis that is too long at the end of a sentence, else of a word, and never within a character",()=>{
    expect(shortened(" It fits. ",20)).toBe("It fits.");
    expect(shortened("One sentence here. Two sentences here. Three",30)).toBe("One sentence here.");
    expect(shortened("Rent was 3.5 thousand then. Later it was more",28)).toBe("Rent was 3.5 thousand then.");
    // A sentence that ends too early would lose most of it.
    expect(shortened("No. A very long sentence without any end to it at all",30)).toBe("No. A very long sentence");
    expect(shortened("한 문장입니다. 두 번째 문장입니다. 세 번째",22)).toBe("한 문장입니다. 두 번째 문장입니다.");
    expect(shortened("一つ目の文です。二つ目の文です。三つ目",18)).toBe("一つ目の文です。二つ目の文です。");
    expect("東京都の会議は月曜日です".startsWith(shortened("東京都の会議は月曜日です",7))).toBe(true);
    for(let limit=1;limit<12;limit++){
      const cut=shortened("👩‍👩‍👧".repeat(3),limit);
      expect(cut.length%8,String(limit)).toBe(0);
      expect(/[\uD800-\uDBFF]$/.test(shortened("𠮷".repeat(9),limit))).toBe(false);
    }
  });
  it("asks for clearly less than it takes, keeps one that is longer, and waits after two failures until there are new older turns",async()=>{
    const dir=await mkdtemp(join(tmpdir(),"solum-long-synopsis-")),db=new OneDb({workspaceDir:dir});
    try{
      const chats=new Conversations(db);let id:string|undefined;
      const add=(i:number)=>{id=chats.add(id,{message:`Decision ${i} ${"x".repeat(800)}`,reply:`Confirmed ${i} ${"y".repeat(800)}`,modelUsed:"claude",onDevice:false,context:[],files:[]})!.id;};
      for(let i=0;i<20;i++)add(i);
      const now=()=>prepareHomeContinuity(db,id!,false)!;
      expect(now().compact!.most).toBe(2000);
      now().failed();
      expect(now().compact).toBeDefined();
      now().failed();
      expect(now().compact).toBeUndefined();
      expect(now().pending).toBeGreaterThan(0);
      add(20);
      expect(now().compact).toBeDefined();
      // One more try for each new older turn, not two.
      now().failed();
      expect(now().compact).toBeUndefined();
      add(21);
      const kept=now().save("A decision was made here. ".repeat(140),"claude")!;
      expect(kept.text.length).toBeLessThan(3200);
      expect(kept.text).toMatch(/A decision was made here\.$/);
      expect(now().summary!.text).toContain("A decision was made here.");
      // For a small window, less is asked for and less is taken.
      const small=prepareHomeContinuity(db,id!,false,4096)!;
      expect(small.compact!.most).toBe(409);
      expect(small.save("Short. ".repeat(500),"ollama/small")!.text.length).toBeLessThan(409*1.5+200);
    }finally{db.close();await rm(dir,{recursive:true,force:true});}
  });
});
