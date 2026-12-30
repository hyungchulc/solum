import { expect,it } from "vitest";
import { captureAdmissionFromNativeAttestation } from "./nativeCaptureAttestation.js";
it("native attestation rejects absent/invalid opaque identity and cannot use pre-bind current",()=>{
  expect(captureAdmissionFromNativeAttestation({createAuthority:()=>null,current:()=>true,bindHelper:()=>true},64)).toBeUndefined();
  const handle={},module={createAuthority:(fd:number)=>fd===64?handle:null,current:(h:unknown)=>h===handle,bindHelper:()=>true};
  expect(captureAdmissionFromNativeAttestation(module,0)).toBeUndefined();
  expect(captureAdmissionFromNativeAttestation(module,64)?.current()).toBe(false);
});
it("native authority binds exact helper kernel generation once and revokes sticky",()=>{
  const handle={};let live=true,evidence:unknown;
  const authority=captureAdmissionFromNativeAttestation({createAuthority:()=>handle,current:h=>h===handle&&live,
    bindHelper:(h,pid,startSeconds,startMicros)=>{evidence=[pid,startSeconds,startMicros];return h===handle;}},64)!;
  expect(authority.current()).toBe(false);
  expect(authority.bindHelper({pid:123,startSeconds:456,startMicros:789})).toBe(true);
  expect(evidence).toEqual([123,456,789]);expect(authority.current()).toBe(true);
  live=false;expect(authority.current()).toBe(false);live=true;expect(authority.current()).toBe(false);
  expect(authority.bindHelper({pid:123,startSeconds:456,startMicros:789})).toBe(false);
});
it("native helper mismatch cannot be repaired by a second claim",()=>{
  const authority=captureAdmissionFromNativeAttestation({createAuthority:()=>({}),current:()=>true,bindHelper:()=>false},64)!;
  expect(authority.bindHelper({pid:123,startSeconds:456,startMicros:789})).toBe(false);
  expect(authority.current()).toBe(false);
  expect(authority.bindHelper({pid:124,startSeconds:457,startMicros:790})).toBe(false);
});
