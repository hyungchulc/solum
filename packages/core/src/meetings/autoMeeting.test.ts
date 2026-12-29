import { describe, expect, it } from "vitest";
import { AutoMeetingPolicy, type AutoMeetingSnapshot, type MeetingEvidence } from "./autoMeeting.js";

const meeting={sessionId:"fixture-call",appId:"fixture.agent"};
const joined={kind:"joined",...meeting} as const;
const ended={kind:"ended",...meeting} as const;
const sample=(at:number,more:Partial<AutoMeetingSnapshot>={}):AutoMeetingSnapshot=>({
  at,workspaceKey:"fixture-workspace",optedIn:true,interactiveSession:"active",nativeRecorderReady:true,
  microphone:"allowed",includesSystemAudio:false,systemAudio:"unknown",sourcePrivacy:"clear",recorder:"idle",evidence:joined,...more,
});
const policy=()=>new AutoMeetingPolicy("fixture-native-epoch");
function start(p:AutoMeetingPolicy,at=0) {
  expect(p.observe(sample(at))).toEqual([]);
  const [command]=p.observe(sample(at+2_000));
  if(command?.kind!=="start") throw new Error("No start");
  return command;
}
function running(p:AutoMeetingPolicy) {
  const command=start(p);
  expect(p.started(command.requestId,"fixture-lease",sample(2_000,{recorder:"owned"}))).toEqual({accepted:true,commands:[]});
  return command;
}

describe("automatic meeting lifecycle (synthetic metadata only)",()=>{
  it("never starts from a window title/candidate, unknown source, denied permission, or a default opt-out",()=>{
    for(const more of [
      {evidence:{kind:"hint"}}, {evidence:{kind:"unknown"}}, {optedIn:false}, {microphone:"unknown"},
      {microphone:"denied"}, {interactiveSession:"unknown"}, {interactiveSession:"blocked"},
      {sourcePrivacy:"unknown"}, {sourcePrivacy:"blocked"}, {nativeRecorderReady:false}, {recorder:"other"},
      {recorder:"unknown"}, {includesSystemAudio:true,systemAudio:"unknown"}, {includesSystemAudio:true,systemAudio:"denied"},
      {workspaceKey:""}, {evidence:{kind:"joined",appId:"",sessionId:"fixture"}},
    ] as Partial<AutoMeetingSnapshot>[]) {
      const p=policy();
      expect(p.observe(sample(0,more))).toEqual([]);
      expect(p.observe(sample(3000,more))).toEqual([]);
      expect(p.phase).toBe("idle");
    }
  });
  it("binds a stable verified joined signal to the exact workspace, app and session; gaps reset the debounce",()=>{
    const p=policy();
    expect(p.observe(sample(0))).toEqual([]);
    expect(p.observe(sample(1_000))).toEqual([]);
    expect(p.observe(sample(20_000))).toEqual([]); // Stale missing interval cannot start.
    expect(p.observe(sample(21_000,{workspaceKey:"different"}))).toEqual([]);
    expect(p.observe(sample(22_000))).toEqual([]);
    const [action]=p.observe(sample(24_000));
    expect(action).toMatchObject({kind:"start",binding:{...meeting,workspaceKey:"fixture-workspace",includesSystemAudio:false}});
    expect(p.observe(sample(26_000))).toEqual([]);expect(p.phase).toBe("starting");
  });
  it("stops only the acknowledged owned lease on verified meeting end",()=>{
    const p=policy(),command=running(p);
    expect(p.observe(sample(3000,{evidence:ended,recorder:"owned"}))).toEqual([{kind:"stop",requestId:command.requestId,lease:"fixture-lease",reason:"meeting-ended"}]);
    expect(p.stopped(command.requestId,"other-lease")).toBe(false);
    expect(p.observe(sample(4000))).toEqual([]);
    expect(p.retryStop()).toHaveLength(1);
    expect(p.stopped(command.requestId,"fixture-lease")).toBe(true);
    expect(p.phase).toBe("idle");
  });
  it("immediately stops on exclusion, permission, workspace, identity or source loss; never a manual recording",()=>{
    for(const more of [
      {sourcePrivacy:"blocked"}, {microphone:"denied"}, {optedIn:false}, {interactiveSession:"blocked"},
      {workspaceKey:"different"}, {recorder:"other"}, {evidence:{kind:"hint"}},
      {evidence:{kind:"joined",appId:"different",sessionId:meeting.sessionId}},
    ] as Partial<AutoMeetingSnapshot>[]) {
      const p=policy(),command=running(p);
      expect(p.observe(sample(3000,{recorder:"owned",...more}))).toMatchObject([{kind:"stop",requestId:command.requestId,lease:"fixture-lease"}]);
    }
    const p=policy();expect(p.observe(sample(0,{recorder:"other"}))).toEqual([]);expect(p.userStop()).toEqual([]);
  });
  it("requires separately allowed system audio and stops if its permission or selected source changes",()=>{
    const p=policy(),source={includesSystemAudio:true,systemAudio:"allowed" as const};
    expect(p.observe(sample(0,source))).toEqual([]);
    const [command]=p.observe(sample(2000,source));
    if(command?.kind!=="start") throw new Error("No start");
    expect(command.binding.includesSystemAudio).toBe(true);
    expect(p.started(command.requestId,"synthetic-audio",sample(2000,{...source,recorder:"owned"}))).toEqual({accepted:true,commands:[]});
    expect(p.observe(sample(3000,{...source,systemAudio:"denied",recorder:"owned"}))).toMatchObject([{kind:"stop",lease:"synthetic-audio",reason:"privacy-or-permission"}]);
  });
  it("manual stop suppresses restart until the same verified session ends, including opt-in changes",()=>{
    const p=policy(),command=running(p);
    expect(p.userStop()).toMatchObject([{kind:"stop",reason:"user-stop"}]);
    expect(p.stopped(command.requestId,"fixture-lease")).toBe(true);
    for(const s of [sample(3000),sample(4000,{optedIn:false}),sample(6000),sample(9000),sample(10000,{evidence:{kind:"unknown"}}),sample(13000)]) {
      expect(p.observe(s)).toEqual([]);
    }
    expect(p.observe(sample(14000,{evidence:ended}))).toEqual([]);
    expect(p.observe(sample(15000))).toEqual([]);
    expect(p.observe(sample(17000))).toMatchObject([{kind:"start"}]);
  });
  it("revokes a pending start, accepts its late success solely to stop the exact lease, and ignores old coordinator acknowledgements",()=>{
    const p=policy(),command=start(p);
    expect(p.observe(sample(3000,{optedIn:false}))).toEqual([{kind:"cancel-start",requestId:command.requestId}]);
    expect(p.observe(sample(4000))).toEqual([]);
    const next=new AutoMeetingPolicy("another-epoch"),other=start(next);
    expect(next.started(command.requestId,"fixture-old",sample(2000,{recorder:"owned"}))).toEqual({accepted:false,commands:[]});
    expect(next.phase).toBe("starting");
    expect(p.started(command.requestId,"fixture-late",sample(4000,{recorder:"owned"}))).toEqual({accepted:true,commands:[{kind:"stop",requestId:command.requestId,lease:"fixture-late",reason:"start-cancelled"}]});
    expect(p.stopped(other.requestId,"fixture-late")).toBe(false);
    expect(p.stopped(command.requestId,"fixture-late")).toBe(true);
  });
  it("failed starts and a dismissed candidate cannot spin up repeatedly; stale clocks fail closed",()=>{
    const p=policy(),command=start(p);
    expect(p.startFailed("wrong")).toBe(false);
    expect(p.startFailed(command.requestId)).toBe(true);
    expect(p.observe(sample(3000))).toEqual([]);expect(p.observe(sample(6000))).toEqual([]);
    const dismissed=policy();dismissed.observe(sample(0));dismissed.userStop();
    expect(dismissed.observe(sample(4000))).toEqual([]);expect(dismissed.observe(sample(7000))).toEqual([]);
    const suspended=policy();running(suspended);
    expect(suspended.observe(sample(30_000,{recorder:"owned"}))).toMatchObject([{kind:"stop",reason:"privacy-or-permission"}]);
    const stale=policy();running(stale);
    expect(stale.observe(sample(1000,{recorder:"owned"}))).toMatchObject([{kind:"stop",reason:"privacy-or-permission"}]);
  });
});
