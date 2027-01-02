import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,expect,it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { beginIncognito } from "../incognito/session.js";
import { updateSettings } from "../settings/settings.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { setSafeMode } from "../recovery/recovery.js";
import { Notices } from "../notices.js";
import { addRecording,Recordings,wavHeader } from "./recordings.js";
import { MeetingCompletion } from "./meetingCompletion.js";
import { makeMeetingTasks,undoMeetingTasks } from "./meetingTasks.js";
import { leftOpen,tickItems,todosOf } from "./todos.js";
import { summaryOf,transcriptOf,withSummary } from "./transcript.js";

let dir:string,db:OneDb;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"solum-auto-summary-fixture-"));db=new OneDb({workspaceDir:dir});});
afterEach(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
const enable=()=>updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"}});
const stopOwned=(owned=true)=>{
  const recordings=new Recordings(db),{record,lease}=recordings.start("Synthetic fixture");
  recordings.add(lease,0,new Uint8Array([0,0,0,0]));
  const completed=owned?recordings.stop(lease,undefined,true):recordings.end(record.id);
  return completed!;
};
const digest=(path:string)=>createHash("sha256").update(readFileSync(join(dir,path))).digest("hex");
const terminal={version:1,status:"transcribed",text:"We decided to test the fixture. I will review it tomorrow. The budget is important."};
const claim=async(id:string)=>{
  const attachment=db.getRecord(id)!.attachments[0]!;
  return (await new MeetingCompletion(db).claim(id,digest(attachment.relativePath),true))!;
};

it("defaults on only for an explicitly completed recording, preserves an explicit Off, and never enrolls arbitrary records or generic edits",async()=>{
  const normal=stopOwned();expect(new MeetingCompletion(db).status(normal.id)?.state).toBe("waiting_transcript");
  updateSettings(db,{privacy:{meetingAutoSummary:"off"}});const off=stopOwned();expect(new MeetingCompletion(db).status(off.id)).toBeNull();
  enable();
  const other=stopOwned(false);expect(new MeetingCompletion(db).status(other.id)).toBeNull();
  const manual=db.createRecord({type:"event",title:"Synthetic manual",provenance:"user_direct",body:"## Transcript\n- We decided",properties:{kind:"meeting"},endAt:new Date().toISOString()});
  db.updateRecord(manual.id,{body:manual.body+" edited"});expect(new MeetingCompletion(db).status(manual.id)).toBeNull();
  const completed=stopOwned();
  const service=new MeetingCompletion(db);
  expect(service.status(completed.id)?.state).toBe("waiting_transcript");
  expect(await service.claim(completed.id,"a".repeat(64),false)).toBeNull();
  expect(await service.claim(completed.id,"not-a-digest",true)).toBeNull();
  expect(await service.claim(completed.id,"a".repeat(64),true)).toBeNull();
  expect(service.notices()).toEqual([]);
});

it("makes the same meeting of a sound from elsewhere as of its own recording, and nothing of it while Solum is incognito",async()=>{
  const sound=join(dir,"from elsewhere.wav"),bytes=64_000,made=new Date("2026-12-30T09:00:00.000Z"),put=()=>writeFileSync(sound,Buffer.concat([wavHeader(bytes),Buffer.alloc(bytes,1)]));put();
  const meeting=addRecording(db,sound,{title:"Interview 1/2",startAt:made,bytes,language:"ko-KR"}),own=stopOwned(),shape=({type,provenance,properties,attachments}:typeof own)=>({type,provenance,properties,files:attachments.map(({name,mimeType,kind,relativePath,id})=>[name.slice(-4),mimeType,kind,relativePath.replace(id,"ID")])});
  expect(shape(meeting)).toEqual(shape(own));
  expect(meeting).toMatchObject({title:"Interview 1/2",startAt:made.toISOString(),endAt:"2026-12-30T09:00:02.000Z",attachments:[{name:"Interview 1-2.wav",sizeBytes:bytes+44}]});
  // The file has moved there, and is kept.
  expect(existsSync(sound)).toBe(false);db.removeDeletedFiles();expect(readFileSync(join(dir,meeting.attachments[0]!.relativePath))).toHaveLength(bytes+44);
  expect(new MeetingCompletion(db).status(meeting.id)).toMatchObject({state:"waiting_transcript",language:"ko-KR"});
  const service=new MeetingCompletion(db);expect(service.complete(await claim(meeting.id),terminal,true)?.state).toBe("done");
  put();beginIncognito(db,false);const before=readdirSync(join(dir,"uploads"));
  expect(()=>addRecording(db,sound,{title:"Later",startAt:made,bytes})).toThrow("incognito");
  expect(existsSync(sound)).toBe(true);expect(readdirSync(join(dir,"uploads"))).toEqual(before);expect(db.listRecords().filter(({title})=>title==="Later")).toEqual([]);
});

it("publishes an actual local transcript, summary and durable one-time notice receipt once across database restart",async()=>{
  enable();const completed=stopOwned(),ticket=await claim(completed.id);
  expect(ticket).toBeTruthy();
  expect(await new MeetingCompletion(db).claim(completed.id,ticket.sourceDigest,true)).toBeNull();
  expect(new MeetingCompletion(db).complete({...ticket,sourceDigest:"a".repeat(64)},terminal,true)).toBeNull();
  db.close();db=new OneDb({workspaceDir:dir});
  const service=new MeetingCompletion(db);
  expect(service.complete(ticket,terminal,true)?.state).toBe("done");
  const body=db.getRecord(completed.id)!.body;
  expect(transcriptOf(body)[0]?.text).toContain("We decided");
  expect(summaryOf(body)).toContain("Decisions");
  expect(summaryOf(body)).toContain("To do");
  expect(service.complete(ticket,terminal,true)?.state).toBe("done");
  expect(db.getRecord(completed.id)!.body).toBe(body);
  expect(service.notices()).toHaveLength(1);
  const hub=new MemoryHub(dir);await hub.init();
  expect((await new Notices(db,hub).list()).notices.filter(item=>item.kind==="meeting_summary")).toMatchObject([{kind:"meeting_summary",recordId:completed.id}]);
  const other=new OneDb({workspaceDir:dir});
  try{
    expect(service.claimNotice(completed.id)).toBe(true);
    expect(new MeetingCompletion(other).claimNotice(completed.id)).toBe(false);
  }finally{other.close();}
  db.close();db=new OneDb({workspaceDir:dir});
  expect(new MeetingCompletion(db).claimNotice(completed.id)).toBe(false);
});

it.each([["system","zh-TW","逐字稿","摘要"],["system","de-AT","Transkript","Zusammenfassung"],["system","sv-SE","Transkription","Sammanfattning"],["system","it-IT","Transcript","Summary"],["pt-BR","de-DE","Transcrição","Resumo"]] as const)(
  "writes its headings in the language of the app, or with %s in the one that was spoken: %s",async(language,spoken,transcript,summary)=>{
    updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"},general:{language}});
    const recordings=new Recordings(db),{lease}=recordings.start("Synthetic fixture");
    recordings.add(lease,0,new Uint8Array([0,0,0,0]));
    const {id}=recordings.stop(lease,undefined,true,spoken)!;
    expect(new MeetingCompletion(db).complete(await claim(id),terminal,true)?.state).toBe("done");
    expect(db.getRecord(id)!.body.match(/^## .+$/gm)).toEqual([`## ${summary}`,`## ${transcript}`]);
  });

it("keeps the language that was found in the sound, and only where nobody has chosen one",async()=>{
  updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"},general:{language:"system"}});
  const service=new MeetingCompletion(db),heard={version:1,status:"transcribedPieces",lines:[{ms:0,text:"Wir testen das Beispiel."}],missing:[],language:"de-DE"};
  const recorded=(language?:string)=>{const recordings=new Recordings(db),{lease}=recordings.start("Synthetic fixture");recordings.add(lease,0,new Uint8Array([0,0,0,0]));return recordings.stop(lease,undefined,true,language)!.id;};
  const free=recorded();
  expect(service.complete(await claim(free),heard,true)).toMatchObject({language:"de-DE"});
  expect(db.getRecord(free)!.body).toMatch(/^## Transkript$/m);
  const chosen=recorded("ko-KR");
  expect(service.complete(await claim(chosen),heard,true)).toMatchObject({state:"failed",language:"ko-KR"});
  expect(service.retry(chosen,"auto")).toMatchObject({state:"waiting_transcript"});
  expect(service.status(chosen)).not.toHaveProperty("language");
  expect(service.complete(await claim(chosen),heard,true)).toMatchObject({language:"de-DE"});
});

it("does not overwrite manual changes, removed/changed sound, or an older workspace generation",async()=>{
  enable();
  for(const change of [
    (id:string)=>db.updateRecord(id,{body:"## Summary\n\nUser-written summary"}),
    (id:string)=>{const file=db.getRecord(id)!.attachments[0]!;writeFileSync(join(dir,file.relativePath),Buffer.alloc(file.sizeBytes,1));},
    ()=>db.setSetting(GENERATION_KEY,"synthetic-restore"),
  ]) {
    const completed=stopOwned(),ticket=await claim(completed.id);change(completed.id);
    const before=db.getRecord(completed.id)!.body;
    expect(new MeetingCompletion(db).complete(ticket,terminal,true)?.state).toBe("cancelled");
    expect(db.getRecord(completed.id)!.body).toBe(before);
    expect(new MeetingCompletion(db).claimNotice(completed.id)).toBe(false);
  }
});
it("durably cancels after opt-out/off-on from a second DB, user cancellation or lost local authorization",async()=>{
  enable();
  const other=new OneDb({workspaceDir:dir});
  try{
    const first=stopOwned(),ticket=await claim(first.id);
    updateSettings(other,{privacy:{meetingAutoSummary:"off"}});enable();
    expect(new MeetingCompletion(db).complete(ticket,terminal,true)?.state).toBe("cancelled");
    const second=stopOwned(),secondTicket=await claim(second.id);
    expect(new MeetingCompletion(other).cancel(second.id)?.state).toBe("cancelled");
    expect(new MeetingCompletion(db).complete(secondTicket,terminal,true)?.state).toBe("cancelled");
    const third=stopOwned(),thirdTicket=await claim(third.id);
    expect(new MeetingCompletion(db).complete(thirdTicket,terminal,false)?.state).toBe("cancelled");
    expect(new MeetingCompletion(db).notices()).toEqual([]);
  }finally{other.close();}
});
it("no summary success for a missing, failed, malformed, expired or empty completed transcript",async()=>{
  enable();
  const service=new MeetingCompletion(db);
  for(const output of [{version:1,status:"failed",code:"recognitionFailed"},{...terminal,extra:"unexpected"},{version:1,status:"transcribed",text:"  "}]) {
    const completed=stopOwned(),ticket=await claim(completed.id);
    expect(service.complete(ticket,output,true)?.state).toBe("failed");
    expect(service.claimNotice(completed.id)).toBe(false);
  }
  const expired=stopOwned(),file=expired.attachments[0]!,at=new Date("2026-01-01T00:00:00Z");
  const ticket=(await service.claim(expired.id,digest(file.relativePath),true,at))!;
  expect(service.complete(ticket,terminal,true,new Date(at.getTime()+150_000))?.state).toBe("failed");
  const empty=stopOwned(),emptyTicket=await claim(empty.id);
  expect(service.complete(emptyTicket,{version:1,status:"transcribed",text:"Hello there."},true)?.state).toBe("no_summary");
  expect(transcriptOf(db.getRecord(empty.id)!.body)[0]?.text).toBe("Hello there.");
  expect(service.claimNotice(empty.id)).toBe(false);
  expect(service.notices()).toEqual([]);
});

it("only one concurrent native claim wins and off/on during file verification withdraws permission",async()=>{
  enable();
  const service=new MeetingCompletion(db),other=new OneDb({workspaceDir:dir});
  try{
    const one=stopOwned(),file=one.attachments[0]!,sha=digest(file.relativePath);
    const claims=await Promise.all([service.claim(one.id,sha,true),new MeetingCompletion(other).claim(one.id,sha,true)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const two=stopOwned(),file2=two.attachments[0]!,sha2=digest(file2.relativePath);
    const pending=service.claim(two.id,sha2,true);
    updateSettings(other,{privacy:{meetingAutoSummary:"off"}});enable();
    expect(await pending).toBeNull();expect(service.status(two.id)?.state).toBe("cancelled");
  }finally{other.close();}
});


it("Safe Mode blocks pending local completion and does not revive it afterward",async()=>{
  enable();const record=stopOwned(),ticket=await claim(record.id);
  setSafeMode(dir,true);
  expect(new MeetingCompletion(db).complete(ticket,terminal,true)?.state).toBe("cancelled");
  setSafeMode(dir,false);
  expect(new MeetingCompletion(db).complete(ticket,terminal,true)?.state).toBe("cancelled");
  expect(new MeetingCompletion(db).notices()).toEqual([]);
});

it("renews only exact current claim before expiry and rejects wrong receipt identity or out-of-range segmented offsets",async()=>{
 enable();const record=stopOwned(),service=new MeetingCompletion(db),file=record.attachments[0]!,at=new Date("2030-01-01T00:00:00Z");
 const ticket=(await service.claim(record.id,digest(file.relativePath),true,at))!;
 expect(service.renew({...ticket,sourceDigest:"0".repeat(64)},new Date(at.getTime()+100_000))).toBe(false);
 expect(service.renew({...ticket,workspaceKey:"wrong"},new Date(at.getTime()+100_000))).toBe(false);
 expect(service.renew({...ticket,relativePath:"wrong"},new Date(at.getTime()+100_000))).toBe(false);
 expect(service.renew(ticket,new Date(at.getTime()+140_000))).toBe(true);
 const result={version:1,status:"transcribedPieces",lines:[{ms:0,text:"We decided to test."}],missing:[]};
 expect(service.complete({...ticket,attachmentId:"wrong"},result,true,new Date(at.getTime()+200_000))).toBeNull();
 expect(service.complete({...ticket,sizeBytes:999},result,true,new Date(at.getTime()+200_000))).toBeNull();
 expect(service.complete(ticket,result,true,new Date(at.getTime()+200_000))?.state).toBe("done");
 const wrong=stopOwned(),other=await claim(wrong.id);
 expect(service.complete(other,{...result,lines:[{ms:-1,text:"invalid offset"}]},true)?.state).toBe("failed");
 expect(transcriptOf(db.getRecord(wrong.id)!.body)).toEqual([]);
 const expired=stopOwned(),old=(await service.claim(expired.id,digest(expired.attachments[0]!.relativePath),true,at))!;
 expect(service.renew(old,new Date(at.getTime()+150_000))).toBe(false);
});
it("restore forces explicit Off even when the saved workspace and fresh defaults enable local completion",async()=>{
 const {createBackup}=await import("../backup/backup.js"),{prepareRestore,applyRestore}=await import("../backup/restore.js"),{getSettings}=await import("../settings/settings.js");
 enable();const old=stopOwned();
 // The backup folder must not be nested in the live workspace.
 const external=mkdtempSync(join(tmpdir(),"solum-speech-restore-fixture-"));
 try{
  const {name}=await createBackup(db,external);
  await prepareRestore(db,external,name);db.close();await applyRestore(dir);db=new OneDb({workspaceDir:dir});
  expect(getSettings(db).privacy.meetingAutoSummary).toBe("off");
  expect(new MeetingCompletion(db).status(old.id)?.state).not.toBe("transcribing");
  expect(new MeetingCompletion(db).status(stopOwned().id)).toBeNull();
 }finally{rmSync(external,{recursive:true,force:true});}
});

it("points to where each item was said, and tells of what is left to do until that is dealt with",async()=>{
  enable();updateSettings(db,{scheduler:{timeZone:"UTC"}});
  const record=stopOwned(),service=new MeetingCompletion(db),ticket=await claim(record.id);
  db.updateRecord(record.id,{startAt:"2026-12-31T09:00:00.000Z"});
  // Of the four bytes of sound there is only the first moment.
  expect(service.complete(ticket,{version:1,status:"transcribedPieces",lines:[{ms:0,text:"We decided on blue. I will call them by Friday. The price is still not decided."}],missing:[]},true)?.state).toBe("done");
  expect(summaryOf(db.getRecord(record.id)!.body)).toBe("**Decisions**\n\n- We decided on blue. · [00:00]\n\n**To do**\n\n- [ ] I will call them by Friday. · Due: 2027-01-01 (inferred) · [00:00]\n\n**Open questions**\n\n- [ ] The price is still not decided. · [00:00]");
  const left=()=>service.notices().map(({todos,questions})=>[todos,questions]),body=()=>db.getRecord(record.id)!.body;
  expect(left()).toEqual([[1,1]]);
  const {made}=makeMeetingTasks(db,record.id,[todosOf(body())[0]!.key])!;expect(left()).toEqual([[0,1]]);
  db.updateRecord(record.id,{body:tickItems(body(),leftOpen(body(),new Set()).map(({line})=>line),true)});expect(left()).toEqual([]);
  // An unticked one is open again.
  db.updateRecord(record.id,{body:body().replace("[x] The price","[ ] The price")});expect(left()).toEqual([[0,1]]);
  expect(undoMeetingTasks(db,record.id,made,"user").undone).toBe(1);
});

it("tells of a summary that the user has saved only while something in it is open, and of none from before",()=>{
  const service=new MeetingCompletion(db),make=(summary:string)=>db.createRecord({type:"event",title:"Weekly",startAt:"2026-12-31T09:00:00.000Z",body:withSummary("",summary,"Summary"),provenance:"user_direct",properties:{kind:"meeting"}}).id;
  make("**To do**\n\n- Of an older summary");make("**Main points**\n\n- [ ] Not to do");make("**To do**\n\n- [x] Done");
  const id=make("**To do**\n\n- [ ] Call Ana\n- [ ] Send it\n\n**Open questions**\n\n- [ ] Who pays?");
  expect(service.notices()).toEqual([{id:`meeting-summary:${id}`,at:"2026-12-31T09:00:00.000Z",recordId:id,title:"Weekly",todos:2,questions:1}]);
  // The user has just saved it, so it is only behind the bell.
  expect(service.claimNotice(id)).toBe(false);
  expect(service.notices(new Date(Date.now()+31*86_400_000))).toEqual([]);
});
