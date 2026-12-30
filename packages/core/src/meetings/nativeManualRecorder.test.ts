import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {OneDb} from "../db/oneDb.js";
import {workspaceKey,GENERATION_KEY} from "../db/workspaceKey.js";
import {updateSettings} from "../settings/settings.js";
import {setSafeMode} from "../recovery/recovery.js";
import {Recordings} from "./recordings.js";
import {NativeManualRecorder,ManualMeetingAdmission,type ManualMicrophoneSnapshot,type NativeManualDriver,type NativeManualHandle} from "./nativeManualRecorder.js";
import {MeetingCompletion} from "./meetingCompletion.js";
import {summaryOf,transcriptOf} from "./transcript.js";
let dir:string,db:OneDb,admission:ManualMeetingAdmission,snapshot:ManualMicrophoneSnapshot;
let starts:NativeManualHandle[],stops:NativeManualHandle[],go:boolean,wrong:boolean,partial:boolean,visible:boolean;
let callbacks:Parameters<NativeManualDriver["start"]>[1]|undefined,held:Promise<void>|undefined;
const pcm=new Uint8Array([1,0,2,0,3,0,4,0]);
const driver:NativeManualDriver={
  snapshot:()=>({...snapshot}),
  visibleStop:()=>visible,
  start:async(handle,cb)=>{if(!cb.check())throw Error("refused");starts.push(handle);callbacks=cb;await held;},
  activate:async()=>{if(!go)throw Error("activate failed");},
  stop:async(handle)=>{stops.push(handle);return {lease:wrong?"wrong":handle.lease,requestId:handle.requestId,complete:!partial};},
};
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"solum-manual-native-"));db=new OneDb({workspaceDir:dir});admission=new ManualMeetingAdmission();
  snapshot={at:0,workspaceKey:workspaceKey(db),requestId:"",interactiveSession:"active",microphone:"allowed",sourcePrivacy:"clear",includesSystemAudio:false,ready:true};
  starts=[];stops=[];go=true;wrong=false;partial=false;visible=true;held=undefined;callbacks=undefined;
  updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"}});
});
afterEach(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
const grant=()=>{const g=admission.issue(workspaceKey(db));snapshot.requestId=g.requestId;snapshot.at+=100;return g;};
describe("trusted manual native meeting recording, synthetic only",()=>{
  it("requires exact one-time user start, no provider join evidence, then normal stop enrolls sealed WAV and independently authorized speech",async()=>{
    let recognized=0;
    const recorder=new NativeManualRecorder(db,driver,admission,{
      authorized:()=>true,
      prepare:async(source)=>{
        const copy=readFileSync(join(dir,source.relativePath)),digest=createHash("sha256").update(copy).digest("hex");
        return {sourceDigest:digest,current:()=>true,transcribe:async()=>{
          recognized++;return {version:1,status:"transcribed",text:"We decided to test the fixture."};
        },release:async()=>{}};
      },
    });
    const g=grant();
    expect(await recorder.start({...g},"No forged admission")).toBeNull();
    const record=await recorder.start(g,"Manual fixture");expect(record).toBeTruthy();
    expect(await recorder.start(g,"Duplicate")).toBeNull();
    expect(starts).toHaveLength(1);expect(callbacks!.pcm(0,pcm)).toBe(true);
    await recorder.stop();
    const completed=recorder.status.completed!;expect(completed.id).toBe(record!.id);
    expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);
    expect(readFileSync(join(dir,completed.attachments[0]!.relativePath)).subarray(44)).toEqual(Buffer.from(pcm));
    await recorder.completion();
    const saved=db.getRecord(record!.id)!;
    expect(transcriptOf(saved.body)[0]?.text).toContain("fixture");expect(summaryOf(saved.body)).toContain("Decisions");
    expect(recognized).toBe(1);expect(new MeetingCompletion(db).notices()).toHaveLength(1);
  });
  it("rejects missing permission, invisible stop, system audio, safe mode or active manual lease without ever opening device",async()=>{
    const rec=new NativeManualRecorder(db,driver,admission);
    snapshot.microphone="denied";expect(await rec.start(grant(),"Denied")).toBeNull();
    snapshot.microphone="allowed";visible=false;expect(await rec.start(grant(),"Invisible")).toBeNull();
    visible=true;snapshot.includesSystemAudio=true;expect(await rec.start(grant(),"System audio")).toBeNull();
    snapshot.includesSystemAudio=false;setSafeMode(dir,true);expect(await rec.start(grant(),"Safe")).toBeNull();
    setSafeMode(dir,false);const existing=new Recordings(db).start("Other");
    expect(await rec.start(grant(),"Other")).toBeNull();expect(starts).toEqual([]);
    expect(new Recordings(db).state()?.recordId).toBe(existing.record.id);
  });
  it("revocation, partial receipt or wrong stop identity never becomes completed, and uncertain stop blocks new starts",async()=>{
    const rec=new NativeManualRecorder(db,driver,admission);
    const one=(await rec.start(grant(),"Revoke"))!;expect(callbacks!.pcm(0,pcm)).toBe(true);
    snapshot.microphone="denied";expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);await rec.retryStop();
    expect(rec.status.completed).toBeUndefined();expect(new MeetingCompletion(db).status(one.id)).toBeNull();
    expect(db.getRecord(one.id)?.attachments).toHaveLength(1);
    snapshot.microphone="allowed";const two=(await rec.start(grant(),"Uncertain"))!;expect(callbacks!.pcm(0,pcm)).toBe(true);
    wrong=true;await rec.stop();expect(rec.status.phase).toBe("stopping");
    expect(await rec.start(grant(),"Refused")).toBeNull();expect(starts).toHaveLength(2);
    wrong=false;partial=true;await rec.retryStop();expect(rec.status.phase).toBe("idle");
    expect(new MeetingCompletion(db).status(two.id)).toBeNull();
  });
  it("stopping a pending start never accepts late PCM; stale workspace cannot be finalized",async()=>{
    let release!:()=>void;held=new Promise<void>(r=>{release=r});
    const rec=new NativeManualRecorder(db,driver,admission),opening=rec.start(grant(),"Pending");
    expect(starts).toHaveLength(1);const old=callbacks!;
    await rec.stop();release();expect(await opening).toBeNull();expect(old.pcm(0,pcm)).toBe(false);
    expect(rec.status.phase).toBe("idle");expect(new Recordings(db).state()).toBeNull();
    held=undefined;const record=(await rec.start(grant(),"Restore"))!;expect(callbacks!.pcm(0,pcm)).toBe(true);
    db.setSetting(GENERATION_KEY,"fixture-restore");expect(callbacks!.pcm(pcm.length,pcm)).toBe(false);await rec.retryStop();
    expect(rec.status.completed).toBeUndefined();expect(new Recordings(db).state()?.recordId).toBe(record.id);
  });
});
