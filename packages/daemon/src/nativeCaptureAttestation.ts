import type { NativeCaptureAdmissionAuthority,NativeCaptureAuthorityEvidence } from "./nativeCaptureWriterBridge.js";

/** Native N-API verifier only. The actual module loading boundary must first
 * establish same-bundle signed nested code and hardened runtime library
 * validation; never accept a renderer module path or a generic JS plug-in.
 * No current production loader or signer is connected. */
export interface NativeAttestationModule {
  createAuthority(fd:number):unknown;
  current(handle:unknown):boolean;
  bindHelper(handle:unknown,pid:number,startSeconds:number,startMicros:number):boolean;
}

/** Compose the native opaque peer handle with one helper-generation binding.
 * The handle is retained inside this closure and never crosses the wire.
 * The caller must supply the actual verified native module, not an arbitrary
 * module from settings. A failed check is sticky; no repeat/re-acquire. */
export function captureAdmissionFromNativeAttestation(module:NativeAttestationModule,fd:number):NativeCaptureAdmissionAuthority|undefined{
  if(!Number.isSafeInteger(fd)||fd<64||fd>4096)return;
  let handle:unknown;
  try{handle=module.createAuthority(fd);if(!handle||module.current(handle)!==true)return;}catch{return;}
  let bound=false,invalid=false;
  return {
    bindHelper(evidence:NativeCaptureAuthorityEvidence){
      if(invalid||bound){invalid=true;return false;}
      try{
        if(!Number.isSafeInteger(evidence.pid)||evidence.pid<=1||evidence.pid>2147483647||
          !Number.isSafeInteger(evidence.startSeconds)||evidence.startSeconds<=0||
          !Number.isSafeInteger(evidence.startMicros)||evidence.startMicros<0||evidence.startMicros>999999||
          module.current(handle)!==true||module.bindHelper(handle,evidence.pid,evidence.startSeconds,evidence.startMicros)!==true||
          module.current(handle)!==true){invalid=true;return false;}
        bound=true;return true;
      }catch{invalid=true;return false;}
    },
    current(){
      if(invalid||!bound)return false;
      try{if(module.current(handle)===true)return true;}catch{/* sticky fail */}
      invalid=true;return false;
    },
  };
}
