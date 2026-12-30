import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { isAbsolute,join } from "node:path";
import { lstatSync,realpathSync } from "node:fs";
import {
  getSettings, NativeCaptureWriter, type OneDb, type NativeCaptureContext, type NativeCaptureSample,
} from "@solum/core";

type Child = ChildProcessByStdio<Writable, Readable, null>;
type Packet = Record<string, unknown>;
const WIRE_BYTES=7*1024*1024; // JSON escaping of writer's byte-bound text + inventory, not a pixel transport.
const STATUS_MS=10_000, CAPTURE_MS=120_000;
const packet=(value:unknown):Packet|undefined=>value&&typeof value==="object"&&!Array.isArray(value)?value as Packet:undefined;
const privacy=(db:OneDb)=>{
  const {connections,privacy:p}=getSettings(db);
  return { enabled:connections.repriseCaptureEnabled, excludedApps:p.excludeApps, excludedTitles:p.excludeApps,
    excludedNotificationApps:p.excludeNotificationApps, excludedNotificationKeywords:p.excludeNotificationKeywords,skipSecureFields:true };
};

/** Only a daemon-owned process may supply these claims: inherited anonymous pipes, never an HTTP/MCP handler.
 * The constructor seam is internal code/test dependency injection; it must never take an executable from user input. */
export class NativeCaptureOwner {
  private child?:Child;
  private permitted=false;
  private busy=false;
  private serial=0;
  private writer:NativeCaptureWriter;
  private pending?:{
    id:number;type:string;resolve:(result:Packet|undefined)=>void;timer:ReturnType<typeof setTimeout>;
    grant?:{ticket:string;checked:boolean;allowed:boolean};
  };
  private input=Buffer.alloc(0);
  private epoch=0;

  constructor(private readonly db:OneDb, private readonly launchOwned:()=>Child, private readonly stillAuthorized:()=>boolean=()=>true) {
    this.writer=new NativeCaptureWriter(db,()=>this.authorized()&&this.permitted&&!!this.child&&this.child.exitCode===null&&this.child.signalCode===null,true);
  }

  private authorized():boolean{try{return this.stillAuthorized()===true;}catch{return false;}}

  /** Explicit internal arm. Does not capture, request OS permissions, or launch when saved preference is OFF. */
  async arm():Promise<boolean> {
    this.pause();
    if(!this.authorized()||!privacy(this.db).enabled)return false;
    let child:Child;
    try{child=this.launchOwned();}catch{return false;}
    this.child=child;
    child.stdout.on("data",(chunk:Buffer)=>{if(this.child===child)this.consume(chunk);});
    child.on("error",()=>{if(this.child===child)this.pause();});
    child.on("close",()=>{if(this.child===child)this.pause();});
    child.stdin.on("error",()=>{if(this.child===child)this.pause();});
    const answer=await this.exchange("status",{},STATUS_MS);
    if(this.child!==child || answer?.permitted!==true || !this.authorized()){if(this.child===child)this.pause();return false;}
    this.permitted=true;
    if(!this.writer.arm()){this.pause();return false;}
    return true;
  }

  /** Invalidate immediately; terminate only the child this owner launched, never another application. */
  pause():void {
    ++this.epoch;
    this.permitted=false;this.writer.pause();this.busy=false;this.input=Buffer.alloc(0);
    const pending=this.pending;this.pending=undefined;
    if(pending){clearTimeout(pending.timer);pending.resolve(undefined);}
    const child=this.child;this.child=undefined;
    if(child){child.stdin.destroy();child.stdout.destroy();if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");}
  }

  /** Current owned process authorized by the status/capture protocol. */
  isArmed():boolean {return this.authorized()&&this.permitted&&!!this.child&&this.child.exitCode===null&&this.child.signalCode===null;}

  /** One attempt only. Scheduling is the trusted owner runtime, not this pipe reader. */
  async captureOnce():Promise<boolean> {
    if(!this.child||!this.permitted||this.busy)return false;
    if(!this.authorized()||!privacy(this.db).enabled){this.pause();return false;}
    this.busy=true;
    const token=this.epoch;
    let ticket:string|null=null;
    try{
      const prepared=await this.exchange("prepare",{privacy:privacy(this.db)},STATUS_MS);
      if(this.epoch!==token||!prepared)return false;
      this.permitted=prepared.permitted===true;
      if(!this.permitted){this.pause();return false;}
      if(!packet(prepared.context))return false;
      ticket=this.writer.begin(prepared.context as unknown as NativeCaptureContext);
      if(!ticket)return false;
      const grant={ticket,checked:false,allowed:false};
      const final=await this.exchange("capture",{privacy:privacy(this.db)},CAPTURE_MS,grant);
      if(this.epoch!==token||!final)return false;
      this.permitted=final.permitted===true;
      if(!this.permitted){this.pause();return false;}
      if(!grant.checked||!grant.allowed||!packet(final.sample))return false;
      const sample=final.sample as unknown as NativeCaptureSample;
      if(!packet(sample.context))return false;
      return !!this.writer.commit(ticket,sample);
    }catch{
      if(this.epoch===token)this.pause();
      return false;
    }finally{
      if(this.epoch===token){if(ticket)this.writer.cancel(ticket);this.busy=false;}
    }
  }

  private send(value:Packet) {
    if(!this.child)throw new Error("Native capture unavailable");
    const line=JSON.stringify(value)+"\n";
    if(Buffer.byteLength(line)>WIRE_BYTES)throw new Error("Native capture message too large");
    this.child.stdin.write(line);
  }
  private exchange(type:string,fields:Packet,ms:number,grant?:{ticket:string;checked:boolean;allowed:boolean}):Promise<Packet|undefined>{
    if(!this.child||this.pending)return Promise.resolve(undefined);
    const id=++this.serial;
    return new Promise(resolve=>{
      const timer=setTimeout(()=>this.pause(),ms);timer.unref();
      this.pending={id,type,resolve,timer,grant};
      try{this.send({type,id,...fields});}catch{this.pause();}
    });
  }
  private consume(chunk:Buffer) {
    if(this.input.length+chunk.length>WIRE_BYTES){this.pause();return;}
    this.input=Buffer.concat([this.input,chunk]);
    let newline:number;
    while((newline=this.input.indexOf(10))>=0){
      const line=this.input.subarray(0,newline);this.input=this.input.subarray(newline+1);
      let value:Packet|undefined;
      try{value=packet(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(line)));}catch{this.pause();return;}
      if(!value||!this.handle(value)){this.pause();return;}
    }
  }
  private handle(value:Packet):boolean {
    const pending=this.pending;
    if(!pending||value.id!==pending.id||typeof value.permitted!=="boolean")return false;
    if(value.type==="revalidate"){
      const grant=pending.grant;
      if(pending.type!=="capture"||!grant||grant.checked||!packet(value.context))return false;
      grant.checked=true;
      this.permitted=value.permitted;
      try {
        grant.allowed=this.permitted&&this.writer.revalidate(grant.ticket,value.context as unknown as NativeCaptureContext);
        this.send({type:"grant",id:pending.id,allowed:grant.allowed});
      } catch { return false; }
      return true;
    }
    const expected=pending.type==="prepare"?"prepared":pending.type==="capture"?"sample":"status";
    if(value.type!==expected)return false;
    // A child may decline before any pixels (therefore no revalidation), but it cannot return a sample before a grant.
    if(expected==="sample"&&value.sample!==null&&value.sample!==undefined&&(!pending.grant?.checked||!pending.grant.allowed))return false;
    clearTimeout(pending.timer);this.pending=undefined;pending.resolve(value);return true;
  }
}

/** Caller supplies only its own verified bundle resource directory (product packaging/signature wiring is separate).
 * Fixed filename, no symlink, shell, PATH lookup, user arguments, inherited API credentials or renderer access. */
export function bundledNativeCaptureOwner(db:OneDb,bundleResourceDir:string,stillAuthorized:()=>boolean):NativeCaptureOwner {
  return new NativeCaptureOwner(db,()=>{
    if(process.platform!=="darwin"||!isAbsolute(bundleResourceDir))throw new Error("Native helper unavailable");
    const resources=realpathSync(bundleResourceDir),helperPath=join(resources,"solum-native-capture");
    if(!lstatSync(helperPath).isFile()||realpathSync(helperPath)!==helperPath)throw new Error("Native helper unavailable");
    return spawn(helperPath,["--owned-capture-v1"],{stdio:["pipe","pipe","ignore"],shell:false,
      env:{PATH:"/usr/bin:/bin",LANG:"en_US.UTF-8"},windowsHide:true});
  },stillAuthorized);
}
