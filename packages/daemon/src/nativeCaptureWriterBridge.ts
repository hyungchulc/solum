/** Private native-owned capture writer bridge. No HTTP/MCP/renderer route.
 * The existing managed launch does NOT open this stream yet. Call only with
 * the exact anonymously inherited stream, private launch key and owned-host
 * lifecycle closure. Never infer authority from config, environment or wire.
 */
import { createHash,createHmac,randomBytes,timingSafeEqual } from "node:crypto";
import type { Duplex } from "node:stream";
import { getSettings,NativeCaptureWriter,workspaceKey,type OneDb,type NativeCaptureContext,type NativeCaptureSample } from "@solum/core";
type ObjectValue=Record<string,unknown>;
type Binding={workspace:string;generation:string;policy:string};
const MAX_BODY=7*1024*1024, MAX_FRAME=Math.ceil(MAX_BODY/3)*4+256, FRESH_MS=15_000, REVIEW_MS=45_000;
const HEX=/^[0-9a-f]{64}$/;
const hex=(value:unknown):value is string=>typeof value==="string"&&value.length===64&&HEX.test(value);
const nonce=()=>randomBytes(32).toString("hex");
const object=(value:unknown):value is ObjectValue=>!!value&&typeof value==="object"&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const exact=(value:unknown,keys:string[]):value is ObjectValue=>object(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const hash=(domain:string,bytes:Buffer|string)=>createHash("sha256").update(domain+"\0").update(bytes).digest("hex");
function fail():never{throw new Error("Private capture writer bridge rejected.");}
/** Derived only from the exact private launch frame, not the public digest.
 * Caller transfers ownership of the resulting raw key to the bridge. */
export function captureWriterKey(challenge:Buffer):Buffer{
  if(challenge.length!==64||!hex(challenge.toString("latin1")))fail();
  return createHash("sha256").update("solum-capture-writer-key-v1\0").update(challenge).digest();
}
function canonical(value:unknown):Buffer{return Buffer.from(JSON.stringify(value),"utf8");}
function decodeCanonical(bytes:Buffer):ObjectValue{
  const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  if(!object(value)||!canonical(value).equals(bytes))fail(); // duplicates, noncanonical encoding, extra lexical data
  return value;
}
type Direction="host"|"daemon";
function mac(key:Buffer,direction:Direction,salt:string,body:Buffer):Buffer{
  return createHmac("sha256",key).update("solum-capture-writer-frame-v1\0"+direction+"\0"+salt+"\0").update(body).digest();
}
/** Wire codec shared with synthetic host only. Every frame is authenticated
 * over actual canonical UTF-8 body; no plaintext token ever travels. */
export function encodeCaptureWriterFrame(key:Buffer,direction:Direction,salt:string,value:ObjectValue):Buffer{
  const body=canonical(value);
  if(body.length>MAX_BODY)fail();
  return Buffer.from(JSON.stringify({body:body.toString("base64"),mac:mac(key,direction,salt,body).toString("hex")})+"\n");
}
export function decodeCaptureWriterFrame(key:Buffer,direction:Direction,salt:string,frame:Buffer):ObjectValue{
  if(frame.length>MAX_FRAME)fail();
  const envelope=decodeCanonical(frame);
  if(!exact(envelope,["body","mac"])||typeof envelope.body!=="string"||!hex(envelope.mac))fail();
  const body=Buffer.from(envelope.body,"base64");
  if(body.length>MAX_BODY||body.toString("base64")!==envelope.body||
     !timingSafeEqual(mac(key,direction,salt,body),Buffer.from(envelope.mac,"hex")))fail();
  return decodeCanonical(body);
}
function app(v:unknown):boolean{return exact(v,["name","bundleId"])&&typeof v.name==="string"&&typeof v.bundleId==="string";}
function source(v:unknown):v is NativeCaptureContext{
  if(!exact(v,["activeApp","windowTitle","windowIdentity","displayId","visibleApps","visibleNotificationApps","visibleWindowTitles","hasCompleteSourceInventory","secureFieldActive"]))return false;
  return app(v.activeApp)&&typeof v.windowTitle==="string"&&typeof v.windowIdentity==="string"&&Number.isSafeInteger(v.displayId)&&
    Array.isArray(v.visibleApps)&&v.visibleApps.every(app)&&Array.isArray(v.visibleNotificationApps)&&v.visibleNotificationApps.every(app)&&
    Array.isArray(v.visibleWindowTitles)&&v.visibleWindowTitles.every(x=>typeof x==="string")&&
    v.hasCompleteSourceInventory===true&&v.secureFieldActive===false&&canonical(v).length<=64*1024;
}
function contextHash(v:NativeCaptureContext):string{
  // Stable structure from actual parsed fields, not source-supplied digest or
  // object insertion order. Keep secure state and source inventory explicit.
  const pair=(a:{name:string;bundleId:string})=>[a.name,a.bundleId];
  return hash("solum-capture-writer-context-v1",canonical([pair(v.activeApp),v.windowTitle,v.windowIdentity,v.displayId,
    v.visibleApps.map(pair),v.visibleNotificationApps.map(pair),v.visibleWindowTitles,v.hasCompleteSourceInventory,v.secureFieldActive]));
}
function sample(v:unknown):v is NativeCaptureSample{
  return exact(v,["context","text","capturedAt"])&&source(v.context)&&typeof v.text==="string"&&Buffer.byteLength(v.text)<=1024*1024&&typeof v.capturedAt==="string";
}
function snapshot(db:OneDb,writer:NativeCaptureWriter,launchDigest:string){
  const {connections,privacy}=getSettings(db);
  const ws=workspaceKey(db);
  const policy=JSON.stringify([writer.policyGeneration(),connections.repriseCaptureEnabled,connections.captureIntervalSec,
    privacy.excludeApps,privacy.excludeNotificationApps,privacy.excludeNotificationKeywords,true,privacy.scrubCaptures]);
  return {workspaceKey:ws,launchDigest,canonicalPolicy:policy,binding:{
    workspace:hash("solum-capture-workspace-v2",ws),generation:hash("solum-capture-generation-v2",launchDigest),
    policy:hash("solum-capture-policy-v2",policy)}};
}
function matches(a:unknown,b:Binding):boolean{return exact(a,["workspace","generation","policy"])&&a.workspace===b.workspace&&a.generation===b.generation&&a.policy===b.policy;}
/** One admission, one acquisition, one commit. Every failure revokes the
 * writer and closes the same private stream. A successful commit isn't
 * replayed on a lost response. Future persistent scheduler needs separately
 * reviewed heartbeat/renewal; no automatic re-arm here. */
/** Actual native attestation owns the peer/helper kernel identity.
 * No wire boolean or renderer claim creates this authority. Synthetic
 * tests supply a fixture; production supplies none until signed addon load
 * and verified native confirmation composition. */
export interface NativeCaptureAuthorityEvidence {pid:number;startSeconds:number;startMicros:number}
export interface NativeCaptureAdmissionAuthority {
  bindHelper(evidence:NativeCaptureAuthorityEvidence):boolean;
  current():boolean;
}
export class NativeCaptureWriterBridge {
  private closed=false;
  private phase:"hello"|"admit"|"prepare"|"revalidate"|"commit"="hello";
  private input=Buffer.alloc(0);
  private salt="initial";
  private deadline?:number;
  private timer?:ReturnType<typeof setTimeout>;
  private policyWatch?:ReturnType<typeof setInterval>;
  private writer?:NativeCaptureWriter;
  private bound?:Binding;
  private session?:string;
  private ticket?:string;
  private receipt?:string;
  private context?:string;
  private acquisition?:{id:number;nonce:string};
  private seq=0;
  private key:Buffer;
  private baseSnapshot?:ReturnType<typeof snapshot>;
  constructor(private readonly db:OneDb,private readonly stream:Duplex,key:Buffer,private readonly launchDigest:string,
      private readonly stillOwned:()=>boolean,private readonly admissionAuthority?:NativeCaptureAdmissionAuthority){
    if(key.length!==32||!hex(launchDigest)){key.fill(0);fail();}
    this.key=key;
    // No write/schema work, timeout or admission before the first frame.
    // A dormant inherited channel can wait for an actual native gesture.
    // Admission is independently fail-closed by default.
    stream.on("data",this.consume);stream.once("end",this.close);stream.on("error",this.close);stream.once("close",this.close);
  }
  private livePolicy():boolean{
    try{return !this.closed&&this.deadline!==undefined&&performance.now()<=this.deadline&&!this.stream.destroyed&&!this.stream.readableEnded&&
      this.stillOwned()===true&&!!this.bound&&!!this.writer&&matches(snapshot(this.db,this.writer,this.launchDigest).binding,this.bound);}
    catch{return false;}
  }
  private authorized():boolean{
    try{return this.livePolicy()&&this.admissionAuthority?.current()===true;}catch{return false;}
  }
  close=()=>{
    if(this.closed)return;this.closed=true;if(this.timer)clearTimeout(this.timer);if(this.policyWatch)clearInterval(this.policyWatch);this.writer?.pause();this.ticket=undefined;this.receipt=undefined;
    this.input.fill(0);this.input=Buffer.alloc(0);this.key.fill(0);this.stream.off("data",this.consume);this.stream.destroy();
  };
  private send(value:ObjectValue,finish=false){
    const bytes=encodeCaptureWriterFrame(this.key,"daemon",this.salt,value);
    if(finish){
      // Commit already consumed even if this last reply fails; no retry.
      if(this.policyWatch)clearInterval(this.policyWatch);this.writer?.pause();this.stream.end(bytes,()=>this.close());
    }else if(!this.stream.write(bytes)){this.close();fail();}
  }
  private consume=(chunk:Buffer)=>{
    try{
      if(this.closed||!Buffer.isBuffer(chunk)||this.input.length+chunk.length>MAX_FRAME+1)fail();
      if(this.deadline===undefined){this.deadline=performance.now()+REVIEW_MS;this.timer=setTimeout(()=>this.close(),REVIEW_MS);this.timer.unref();}
      this.input=Buffer.concat([this.input,chunk]); const nl=this.input.indexOf(10);
      if(nl<0)return;
      // Native request/response is strictly serial; reject pipelining before
      // mutating DB or accepting a partial next request.
      if(nl!==this.input.length-1)fail();
      const message=decodeCaptureWriterFrame(this.key,"host",this.salt,this.input.subarray(0,nl));
      this.input.fill(0);this.input=Buffer.alloc(0);
      this.handle(message);
    }catch{this.close();}
  };
  private handle(v:ObjectValue){
    if(this.closed||this.deadline===undefined||performance.now()>this.deadline||this.stillOwned()!==true||v.version!==1||v.seq!==this.seq+1)fail();
    this.seq++;
    if(this.phase==="hello"){
      if(!exact(v,["type","version","seq","hostNonce"])||v.type!=="hello"||!hex(v.hostNonce))fail();
      const hostNonce=v.hostNonce,daemonNonce=nonce();
      if(hostNonce===daemonNonce)fail();
      this.writer=new NativeCaptureWriter(this.db,()=>this.authorized(),true);
      const state=snapshot(this.db,this.writer,this.launchDigest);this.baseSnapshot=state;
      // Merely advertises that the already independently constructed native
      // verifier exists; never a grant. Default production remains false.
      this.send({type:"hello",version:1,seq:this.seq,hostNonce,daemonNonce,...state,authorityReady:this.admissionAuthority!==undefined});
      this.salt=hostNonce+daemonNonce;this.phase="admit";return;
    }
    const common=["type","version","seq","binding","session"];
    if(this.phase==="admit"){
      if(!exact(v,[...common,"explicitConsent","helperNonce","helperHostNonce","helperPid","helperStartSeconds","helperStartMicros"])||v.type!=="admit"||v.explicitConsent!==true||!hex(v.session)||
        !hex(v.helperNonce)||!hex(v.helperHostNonce)||v.helperNonce===v.helperHostNonce||
        !this.baseSnapshot||!matches(v.binding,this.baseSnapshot.binding))fail();
      const b=this.baseSnapshot.binding;
      const helperSession=createHash("sha256").update(["solum-capture-session-v2",v.helperNonce,v.helperHostNonce,b.workspace,b.generation,b.policy].join("\0")).digest("hex");
      if(v.session!==helperSession||
        typeof v.helperPid!=="number"||!Number.isSafeInteger(v.helperPid)||v.helperPid<=1||v.helperPid>2147483647||
        typeof v.helperStartSeconds!=="number"||!Number.isSafeInteger(v.helperStartSeconds)||v.helperStartSeconds<=0||
        typeof v.helperStartMicros!=="number"||!Number.isSafeInteger(v.helperStartMicros)||v.helperStartMicros<0||v.helperStartMicros>999999||
        this.admissionAuthority?.bindHelper({pid:v.helperPid,startSeconds:v.helperStartSeconds,startMicros:v.helperStartMicros})!==true)fail();
      this.bound=this.baseSnapshot.binding;this.session=v.session;
      if(!this.authorized()||!this.writer?.arm())fail();
      // Review interval is not an acquisition lease. Reset once, only after
      // exact helper binding and policy/native authority admission.
      if(this.timer)clearTimeout(this.timer);
      this.deadline=performance.now()+FRESH_MS;this.timer=setTimeout(()=>this.close(),FRESH_MS);this.timer.unref();
      // While helper is preparing/acquiring, revoke on owner or policy drift
      // even without another request. This cheap watch does not repeatedly
      // invoke expensive native signature verification; authority is still
      // independently checked at every transactional boundary.
      this.policyWatch=setInterval(()=>{if(!this.livePolicy())this.close();},50);this.policyWatch.unref();
      this.phase="prepare";this.send({type:"admitted",version:1,seq:this.seq,session:this.session,binding:this.bound});return;
    }
    if(!this.authorized()||!this.writer||v.session!==this.session||!matches(v.binding,this.bound!))fail();
    const base={version:1,seq:this.seq,session:this.session,binding:this.bound};
    if(this.phase==="prepare"){
      if(!exact(v,[...common,"context"])||v.type!=="prepare"||!source(v.context))fail();
      const ticket=this.writer.begin(v.context);if(!ticket)fail();
      this.ticket=ticket;this.context=contextHash(v.context);this.receipt=nonce();this.phase="revalidate";
      this.send({type:"prepared",...base,receipt:this.receipt,context:this.context});return;
    }
    if(this.phase==="revalidate"){
      if(!exact(v,[...common,"receipt","context","acquisitionId","acquisitionNonce","contextDigest"])||v.type!=="revalidate"||
        v.receipt!==this.receipt||!source(v.context)||contextHash(v.context)!==this.context||v.contextDigest!==this.context||
        typeof v.acquisitionId!=="number"||!Number.isSafeInteger(v.acquisitionId)||v.acquisitionId<=0||!hex(v.acquisitionNonce)||
        !this.ticket||!this.writer.revalidate(this.ticket,v.context))fail();
      this.acquisition={id:v.acquisitionId,nonce:v.acquisitionNonce};this.receipt=nonce();this.phase="commit";
      this.send({type:"grant",...base,receipt:this.receipt,acquisitionId:this.acquisition.id,acquisitionNonce:this.acquisition.nonce,context:this.context});return;
    }
    if(!exact(v,[...common,"receipt","acquisitionId","acquisitionNonce","sample"])||v.type!=="commit"||v.receipt!==this.receipt||
      v.acquisitionId!==this.acquisition?.id||v.acquisitionNonce!==this.acquisition?.nonce||!sample(v.sample)||
      contextHash(v.sample.context)!==this.context||!this.ticket)fail();
    // Consume all bridge receipts before the writer transaction. The writer
    // independently checks current policy/permission, secure context and DB lock.
    const ticket=this.ticket;this.ticket=undefined;this.receipt=undefined;
    const record=this.writer.commit(ticket,v.sample);if(!record)fail();
    this.send({type:"committed",...base,stored:true},true);
  }
}
