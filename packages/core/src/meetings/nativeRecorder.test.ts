import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,describe,expect,it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { workspaceKey, GENERATION_KEY } from "../db/workspaceKey.js";
import { Recordings } from "./recordings.js";
import { NativeMeetingRecorder, type NativeMeetingDriver, type NativeMeetingHandle } from "./nativeRecorder.js";
import type { AutoMeetingSnapshot } from "./autoMeeting.js";

let tmp:string,db:OneDb,raw:Omit<AutoMeetingSnapshot,"recorder">,visible:boolean,starts:NativeMeetingHandle[],stops:NativeMeetingHandle[],heldStart:Promise<void>|undefined,stopFails:boolean,callbacks:Parameters<NativeMeetingDriver["start"]>[1]|undefined;
const pcm=new Uint8Array([1,0,2,0,3,0,4,0]);
const driver:NativeMeetingDriver={
  snapshot:()=>({...raw}),
  visibleStop:()=>visible,
  start:async(handle,cb)=>{ if(!cb.check()) throw Error("preflight");starts.push(handle);callbacks=cb;await heldStart; },
  stop:async(handle)=>{stops.push(handle);if(stopFails) throw Error("uncertain");},
};
beforeEach(()=>{
  tmp=mkdtempSync(join(tmpdir(),"solum-native-recorder-"));db=new OneDb({workspaceDir:join(tmp,"workspace")});
  raw={at:0,workspaceKey:workspaceKey(db),optedIn:true,interactiveSession:"active",nativeRecorderReady:true,microphone:"allowed",includesSystemAudio:false,systemAudio:"unknown",sourcePrivacy:"clear",evidence:{kind:"joined",sessionId:"fixture",appId:"fixture.test"}};
  visible=true;starts=[];stops=[];heldStart=undefined;stopFails=false;callbacks=undefined;
});
afterEach(()=>{db.close();rmSync(tmp,{recursive:true,force:true});});
const begin=async (rec:NativeMeetingRecorder)=>{await rec.observe();raw.at=2_000;await rec.observe()};
const advance=async(rec:NativeMeetingRecorder,patch:Partial<typeof raw>)=>{raw={...raw,...patch,at:raw.at+2_000};await rec.observe()};
describe("trusted native recorder bridge, synthetic only",()=>{
  it("seals real owned WAV only when a verified end occurs, with no late sample or duplicate finish",async()=>{
    const rec=new NativeMeetingRecorder(db,driver);await begin(rec);
    expect(rec.status.phase).toBe("recording");expect(starts).toHaveLength(1);
    expect(callbacks!.pcm(0,pcm)).toBe(true);
    await advance(rec,{evidence:{kind:"ended",sessionId:"fixture",appId:"fixture.test"}});
    expect(stops).toEqual(starts);expect(rec.status.phase).toBe("idle");
    const record=rec.status.completed!,file=readFileSync(join(db.workspaceDir,record.attachments[0]!.relativePath));
    expect(file.toString("ascii",0,4)).toBe("RIFF");expect(file.readUInt32LE(40)).toBe(pcm.length);
    expect(file.subarray(44)).toEqual(Buffer.from(pcm));expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);
    await rec.stop();expect(stops).toHaveLength(1);
  });
  it("hints, invisible indicator and an abandoned manual recorder cannot open or replace audio",async()=>{
    const rec=new NativeMeetingRecorder(db,driver);raw.evidence={kind:"hint"};await begin(rec);expect(starts).toEqual([]);
    visible=false;await advance(rec,{evidence:{kind:"joined",sessionId:"fixture-2",appId:"fixture.test"}});await advance(rec,{});expect(starts).toEqual([]);
    visible=true;const manual=new Recordings(db).start("Manual fixture",new Date(0));await advance(rec,{evidence:{kind:"joined",sessionId:"fixture-3",appId:"fixture.test"}});await advance(rec,{});
    expect(starts).toEqual([]);expect(new Recordings(db).state()?.recordId).toBe(manual.record.id);
  });
  it("permission loss or a rejected PCM write cancels further samples and never marks a complete meeting",async()=>{
    const rec=new NativeMeetingRecorder(db,driver);await begin(rec);expect(callbacks!.pcm(0,pcm)).toBe(true);
    raw.microphone="denied";expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);
    await rec.retryStop();expect(rec.status.completed).toBeUndefined();expect(stops).toEqual(starts);
  });
  it("cancels a late start, never opens another until native stop is confirmed, retries exact owned handle",async()=>{
    let release!:()=>void;heldStart=new Promise<void>(resolve=>{release=resolve});
    const rec=new NativeMeetingRecorder(db,driver);await rec.observe();raw.at=2_000;const start=rec.observe();
    expect(starts).toHaveLength(1);await rec.interrupt();expect(callbacks!.signal.aborted).toBe(true);
    stopFails=true;release();await start;expect(rec.status.phase).toBe("stopping");
    await advance(rec,{evidence:{kind:"joined",sessionId:"another",appId:"fixture.test"}});expect(starts).toHaveLength(1);
    stopFails=false;await rec.retryStop();expect(rec.status.phase).toBe("idle");expect(stops.every(s=>s.lease===starts[0]!.lease)).toBe(true);
    expect(rec.status.completed).toBeUndefined();expect(new Recordings(db).state()).toBeNull();
  });
  it("an old PCM callback never stops the next owned meeting",async()=>{
    const rec=new NativeMeetingRecorder(db,driver);await begin(rec);
    const old=callbacks!;await advance(rec,{evidence:{kind:"ended",sessionId:"fixture",appId:"fixture.test"}});
    await advance(rec,{evidence:{kind:"joined",sessionId:"next",appId:"fixture.test"}});await advance(rec,{});
    expect(starts).toHaveLength(2);
    expect(old.pcm(0,pcm)).toBe(false);expect(rec.status.phase).toBe("recording");expect(stops).toHaveLength(1);
    expect(callbacks!.pcm(0,pcm)).toBe(true);await rec.stop();expect(stops).toEqual(starts);
  });
  it("an expired source sample stops before appending or claiming completion",async()=>{
    const rec=new NativeMeetingRecorder(db,driver);await begin(rec);expect(callbacks!.pcm(0,pcm)).toBe(true);
    raw.at+=16_000;expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);await rec.retryStop();
    expect(rec.status.completed).toBeUndefined();expect(stops).toEqual(starts);
  });
  it("cannot write or seal a restored/replaced workspace from an old native handle",async()=>{
    const rec=new NativeMeetingRecorder(db,driver);await begin(rec);expect(callbacks!.pcm(0,pcm)).toBe(true);
    db.setSetting(GENERATION_KEY,"restored-fixture");
    expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);await rec.retryStop();
    expect(rec.status.completed).toBeUndefined();expect(new Recordings(db).state()?.ms).toBe(Math.round(pcm.length/32_000*1000));
    expect(stops).toEqual(starts);
  });
});
