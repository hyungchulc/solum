import { describe,expect,it } from "vitest";
import { NativeMeetingConsent,consentMatches,type NativeMeetingObservation } from "./nativeMeetingConsent.js";
const joined:NativeMeetingObservation={at:0,workspaceKey:"fixture",optedIn:true,interactiveSession:"active",nativeRecorderReady:true,microphone:"allowed",includesSystemAudio:false,systemAudio:"unknown",sourcePrivacy:"clear",evidence:{kind:"joined",appId:"fixture.provider",sessionId:"call-1"}};
const next=(s:NativeMeetingObservation,patch:Partial<NativeMeetingObservation>={}):NativeMeetingObservation=>({...s,at:s.at+1000,...patch});
describe("native per-session consent (invented verified event fixtures)",()=>{
  it("never offers or grants from metadata, unknown, or absent device opt-in",()=>{
    const gate=new NativeMeetingConsent(()=>0);
    for(const s of [{...joined,evidence:{kind:"hint" as const}},{...joined,evidence:{kind:"unknown" as const}},{...joined,optedIn:false},{...joined,microphone:"unknown" as const}]){
      expect(gate.offer(s)).toBeUndefined();expect(gate.accept("forged",s)).toBe(false);expect(gate.observe(s)).toBeUndefined();
    }
  });
  it("requires exact explicit offer, expires old prompt and binds workspace/provider/session/audio scope",()=>{
    let clock=0;const gate=new NativeMeetingConsent(()=>clock);
    const a=gate.offer(joined)!;expect(gate.observe(joined)).toBeUndefined();expect(gate.accept("wrong",joined)).toBe(false);
    const b=next(joined,{evidence:{kind:"joined",appId:"fixture.provider",sessionId:"call-2"}});clock=1000;
    expect(gate.accept(a.id,b)).toBe(false);const offer=gate.offer(b)!;expect(gate.accept(offer.id,b)).toBe(true);
    const grant=gate.observe(b)!;expect(consentMatches(b,grant)).toBe(true);
    for(const changed of [{...b,workspaceKey:"other"},{...b,includesSystemAudio:true,systemAudio:"allowed" as const},{...b,evidence:{kind:"joined" as const,appId:"other",sessionId:"call-2"}}])expect(consentMatches(changed,grant)).toBe(false);
    gate.revoke();const expired=gate.offer(b)!;clock=17_000;expect(gate.accept(expired.id,next(b))).toBe(false);
  });
  it("permits normal exact end only for the completed consent, never rejoin, stale, loss or forged end",()=>{
    let clock=0;const gate=new NativeMeetingConsent(()=>clock);
    expect(gate.accept(gate.offer(joined)!.id,joined)).toBe(true);expect(gate.observe(joined)).toBeDefined();
    const ended=next(joined,{evidence:{kind:"ended",appId:"fixture.provider",sessionId:"call-1"}});clock=1000;
    expect(gate.observe(ended)).toBeDefined();expect(gate.observe(ended)).toBeDefined();
    const rejoined=next(ended,{evidence:joined.evidence});clock=2000;expect(gate.observe(rejoined)).toBeUndefined();
    expect(gate.accept(gate.offer(rejoined)!.id,rejoined)).toBe(true);
    clock=3000;const blocked=next(rejoined,{sourcePrivacy:"blocked"});expect(gate.observe(blocked)).toBeUndefined();
    expect(gate.observe(next(blocked,{sourcePrivacy:"clear"}))).toBeUndefined();
    expect(gate.observe(ended)).toBeUndefined();
  });
});
