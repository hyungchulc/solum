import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,describe,expect,it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { workspaceKey, GENERATION_KEY } from "../db/workspaceKey.js";
import { updateSettings } from "../settings/settings.js";
import { MeetingCompletion } from "./meetingCompletion.js";
import { NativeMeetingCoordinator,NativeSpeechCompletion,type NativeSpeechOwner } from "./nativeSpeechCompletion.js";
import { setSafeMode } from "../recovery/recovery.js";
import { summaryOf,transcriptOf } from "./transcript.js";
import { Recordings } from "./recordings.js";
import { NativeMeetingRecorder, type NativeMeetingDriver, type NativeMeetingHandle } from "./nativeRecorder.js";
import { NativeMeetingConsent } from "./nativeMeetingConsent.js";
import type { AutoMeetingSnapshot } from "./autoMeeting.js";

let tmp:string,db:OneDb,raw:Omit<AutoMeetingSnapshot,"recorder">,visible:boolean,starts:NativeMeetingHandle[],stops:NativeMeetingHandle[],heldStart:Promise<void>|undefined,stopFails:boolean,partialStop:boolean,wrongStop:boolean,callbacks:Parameters<NativeMeetingDriver["start"]>[1]|undefined;
const pcm=new Uint8Array([1,0,2,0,3,0,4,0]);
let consent:NativeMeetingConsent, autoConfirmFixture:boolean;
const driver:NativeMeetingDriver={
  get consent(){return consent;},
  snapshot:()=>{
    if(autoConfirmFixture){const offer=consent.offer(raw);if(offer)consent.accept(offer.id,raw);}
    return {...raw};
  },
  visibleStop:()=>visible,
  start:async(handle,cb)=>{ if(!cb.check()) throw Error("preflight");starts.push(handle);callbacks=cb;await heldStart; },
  activate:async()=>{},
  stop:async(handle)=>{stops.push(handle);if(stopFails) throw Error("uncertain");return {requestId:handle.requestId,lease:wrongStop?"wrong":handle.lease,complete:!partialStop};},
};
beforeEach(()=>{
  tmp=mkdtempSync(join(tmpdir(),"solum-native-recorder-"));db=new OneDb({workspaceDir:join(tmp,"workspace")});
  raw={at:0,workspaceKey:workspaceKey(db),optedIn:true,interactiveSession:"active",nativeRecorderReady:true,microphone:"allowed",includesSystemAudio:false,systemAudio:"unknown",sourcePrivacy:"clear",evidence:{kind:"joined",sessionId:"fixture",appId:"fixture.test"}};
  consent=new NativeMeetingConsent(()=>raw.at);autoConfirmFixture=true;
  visible=true;starts=[];stops=[];heldStart=undefined;stopFails=false;partialStop=false;wrongStop=false;callbacks=undefined;
});
afterEach(()=>{db.close();rmSync(tmp,{recursive:true,force:true});});
const begin=async (rec:NativeMeetingRecorder)=>{await rec.observe();raw.at=2_000;await rec.observe()};
const advance=async(rec:NativeMeetingRecorder,patch:Partial<typeof raw>)=>{raw={...raw,...patch,at:raw.at+2_000};await rec.observe()};
describe("trusted native recorder bridge, synthetic only",()=>{
  it("device opt-in alone cannot open a recording, and withdrawing an exact session grant interrupts PCM",async()=>{
    autoConfirmFixture=false;
    const rec=new NativeMeetingRecorder(db,driver);await begin(rec);expect(starts).toEqual([]);
    const offer=consent.offer(raw)!;expect(consent.accept(offer.id,raw)).toBe(true);
    await advance(rec,{});await advance(rec,{});expect(starts).toHaveLength(1);
    expect(callbacks!.pcm(0,pcm)).toBe(true);consent.revoke();
    expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);await rec.retryStop();expect(rec.status.completed).toBeUndefined();
    await advance(rec,{evidence:{kind:"joined",sessionId:"next",appId:"fixture.test"}});await advance(rec,{});expect(starts).toHaveLength(1);
  });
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
  it("enrolls only confirmed normal native closure, then trusted owned local speech publishes one summary/notice",async()=>{
    updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"}});
    let transcribed=0,released=0,allowed=true;
    const owner:NativeSpeechOwner={
      authorized:()=>allowed,
      prepare:async(source)=>{
        // This is an invented disposable WAV. The synthetic driver retains a
        // private byte snapshot; no real Speech framework or user recording.
        const copy=Buffer.from(readFileSync(join(db.workspaceDir,source.relativePath))),digest=createHash("sha256").update(copy).digest("hex");
        return {sourceDigest:digest,current:()=>true,transcribe:async(claim)=>{
          expect(claim.sourceDigest).toBe(digest);expect(copy.toString("ascii",0,4)).toBe("RIFF");transcribed++;
          return {version:1,status:"transcribed",text:"We decided to validate the fixture. I will test it tomorrow."};
        },release:async()=>{released++;}};
      }
    };
    const flow=new NativeMeetingCoordinator(db,driver,owner);
    await flow.observe();raw.at=2000;await flow.observe();expect(callbacks!.pcm(0,pcm)).toBe(true);
    raw={...raw,at:4000,evidence:{kind:"ended",sessionId:"fixture",appId:"fixture.test"}};
    await flow.observe();
    const record=flow.recorder.status.completed!;
    expect(new MeetingCompletion(db).status(record.id)?.state).toBeDefined();
    const result=await flow.completion();expect(result?.state).toBe("done");
    expect(transcribed).toBe(1);expect(released).toBe(1);
    const saved=db.getRecord(record.id)!;
    expect(transcriptOf(saved.body)[0]?.text).toContain("fixture");expect(summaryOf(saved.body)).toContain("Decisions");
    expect(new MeetingCompletion(db).notices()).toHaveLength(1);
    expect(new MeetingCompletion(db).claimNotice(record.id)).toBe(true);
    expect(new MeetingCompletion(db).claimNotice(record.id)).toBe(false);
    await flow.stop();expect(transcribed).toBe(1);
    // Interrupted native record keeps audio but must not enroll speech.
    raw={...raw,at:6000,evidence:{kind:"joined",sessionId:"next",appId:"fixture.test"}};
    await flow.observe();raw.at=8000;await flow.observe();expect(callbacks!.pcm(0,pcm)).toBe(true);
    const interrupted=new Recordings(db).state()!.recordId;
    allowed=false;await flow.interrupt();
    expect(new MeetingCompletion(db).status(interrupted)).toBeNull();expect(transcribed).toBe(1);
  });

  it("Safe Mode refuses admission and interrupts active native recording before further samples",async()=>{
    const rec=new NativeMeetingRecorder(db,driver);
    setSafeMode(db.workspaceDir,true);await begin(rec);expect(starts).toHaveLength(0);
    setSafeMode(db.workspaceDir,false);await advance(rec,{});await advance(rec,{});
    expect(rec.status.phase).toBe("recording");expect(callbacks!.pcm(0,pcm)).toBe(true);
    const id=new Recordings(db).state()!.recordId;
    setSafeMode(db.workspaceDir,true);expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);
    await rec.retryStop();expect(rec.status.completed).toBeUndefined();
    expect(new MeetingCompletion(db).status(id)).toBeNull();
  });

  it("independent speech consent, immutable copy and terminal authorization gates never send on denial or revoke",async()=>{
    updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"}});
    const own=()=>{const recordings=new Recordings(db),{lease}=recordings.start("Synthetic");
      recordings.add(lease,0,pcm);return recordings.stop(lease,undefined,true)!;};
    const first=own();let allowed=false,prepared=0,recognized=0,releaseCount=0,mode:"revoke"|"wrong-digest"="revoke";
    const speech=new NativeSpeechCompletion(db,{
      authorized:()=>allowed,
      prepare:async(source)=>{
        prepared++;const digest=createHash("sha256").update(readFileSync(join(db.workspaceDir,source.relativePath))).digest("hex");
        return {sourceDigest:mode==="wrong-digest"?"0".repeat(64):digest,current:()=>true,transcribe:async()=>{
          recognized++;allowed=false;return {version:1,status:"transcribed",text:"We decided to test."};
        },release:async()=>{releaseCount++;}};
      }
    });
    expect(await speech.run(first.id)).toBeNull();expect(prepared).toBe(0);
    allowed=true;expect((await speech.run(first.id))?.state).toBe("cancelled");
    expect(recognized).toBe(1);expect(releaseCount).toBe(1);expect(summaryOf(db.getRecord(first.id)!.body)).toBeFalsy();
    const second=own();allowed=true;mode="wrong-digest";
    expect(await speech.run(second.id)).toBeNull();expect(recognized).toBe(1);expect(releaseCount).toBe(2);
    expect(new MeetingCompletion(db).status(second.id)?.state).toBe("waiting_transcript");
    expect(new MeetingCompletion(db).notices()).toEqual([]);
  });

  it("partial PCM stop never enrolls a complete summary, and a wrong lease receipt blocks restart",async()=>{
    updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"}});
    const rec=new NativeMeetingRecorder(db,driver);await begin(rec);
    expect(callbacks!.pcm(0,pcm)).toBe(true);const id=new Recordings(db).state()!.recordId;
    wrongStop=true;await rec.stop();expect(rec.status.phase).toBe("stopping");
    await advance(rec,{evidence:{kind:"joined",sessionId:"next",appId:"fixture.test"}});expect(starts).toHaveLength(1);
    wrongStop=false;partialStop=true;await rec.retryStop();expect(rec.status.phase).toBe("idle");
    expect(rec.status.completed).toBeUndefined();expect(new MeetingCompletion(db).status(id)).toBeNull();
    expect(db.getRecord(id)?.attachments).toHaveLength(1);
  });

  it("an exact end reported with concurrent revoked microphone consent is partial",async()=>{
    updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"}});
    const rec=new NativeMeetingRecorder(db,driver);await begin(rec);
    expect(callbacks!.pcm(0,pcm)).toBe(true);const id=new Recordings(db).state()!.recordId;
    await advance(rec,{evidence:{kind:"ended",sessionId:"fixture",appId:"fixture.test"},microphone:"denied"});
    expect(rec.status.completed).toBeUndefined();expect(new MeetingCompletion(db).status(id)).toBeNull();
  });

});
