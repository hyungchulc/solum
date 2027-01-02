import {chmodSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync,existsSync,realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join} from "node:path";
import {createHash} from "node:crypto";
import {afterEach,beforeEach,expect,it as test,vi} from "vitest";
import {AUDIO,MeetingCompletion,OneDb,Recordings,transcriptOf,updateSettings,wavHeader,findPlaces} from "@solum/core";
import {DaemonSpeechOwner,installedSpeechHelper,NativeSpeechService,speechTerminal} from "./nativeSpeechOwner.js";

// Only the app on a Mac has this program, and its copies are private by modes that Windows does not have.
const it=test.skipIf(process.platform==="win32");
let dir:string,db:OneDb,service:NativeSpeechService|undefined;
let helper:string,control:string,receipt:string,temp:string,history:string;
beforeEach(()=>{
  dir=realpathSync(mkdtempSync(join(tmpdir(),"solum-speech-owner-fixture-")));temp=join(dir,"copies");mkdirSync(temp);
  db=new OneDb({workspaceDir:join(dir,"workspace")});updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"},general:{language:"ko"}});
  helper=join(dir,"fake-helper");control=join(dir,"control");receipt=join(dir,"receipt");history=join(dir,"history");
  writeFileSync(helper,`#!${process.execPath}
const fs=require("node:fs"),crypto=require("node:crypto");
const request=JSON.parse(fs.readFileSync(0,"utf8"));
const [version,mode,path,locale,ms]=request;
if(mode==="spokenLanguages"){const command=fs.readFileSync(${JSON.stringify(control)},"utf8");console.log(JSON.stringify(command==="deny"?{version,status:"failed",code:"authorizationNotDetermined"}:{version,status:"languages",languages:command==="Korean"?["en-US","ko-KR"]:["ko-KR"]}));process.exit(0);}
const digest=crypto.createHash("sha256").update(fs.readFileSync(path)).digest("hex");
const entry=JSON.stringify({version,mode,path,locale,ms,digest,argv:process.argv.slice(2),pid:process.pid,modeBits:fs.statSync(path).mode&511,bytes:fs.statSync(path).size});
fs.writeFileSync(${JSON.stringify(receipt)},entry);
fs.appendFileSync(${JSON.stringify(history)},entry+"\\n");
const count=fs.readFileSync(${JSON.stringify(history)},"utf8").trim().split("\\n").length;
const command=fs.readFileSync(${JSON.stringify(control)},"utf8");
if(command==="hold")setInterval(()=>{},1000);
else if(command==="hold-second"&&count>=2){const timer=setInterval(()=>{if(fs.readFileSync(${JSON.stringify(control)},"utf8")==="success"){clearInterval(timer);console.log(JSON.stringify({version:1,status:"transcribed",text:"We decided to ship the synthetic fixture."}));}},20);}
else if(command==="overflow")process.stdout.write("x".repeat(2*1024*1024+1));
else if(command==="duplicate")process.stdout.write('{"version":1,"status":"failed","code":"authorizationDenied","code":"authorizationNotDetermined"}\\n');
else if(command==="deny")console.log(JSON.stringify({version:1,status:"failed",code:"authorizationNotDetermined"}));
else if(command==="Korean")console.log(JSON.stringify({version:1,status:"transcribed",...(locale==="ko-KR"?{text:"이 견본을 내기로 했어요.",confidence:0.92}:{text:"E gyunbon",confidence:0.31}),spokenMs:900}));
else console.log(JSON.stringify({version:1,status:"transcribed",text:"We decided to ship the synthetic fixture."}));
`);chmodSync(helper,0o700);
});
afterEach(async()=>{await service?.close();service=undefined;db.close();rmSync(dir,{recursive:true,force:true});vi.restoreAllMocks();});
function finished(seconds=0,language?:string){
  const recording=new Recordings(db),{record,lease}=recording.start("Synthetic fixture");
  const bytes=seconds?Buffer.alloc(seconds*AUDIO.bytesPerSecond,1):Buffer.from([0,0,0,0]);
  for(let pos=0;pos<bytes.length;pos+=1024*1024)recording.add(lease,pos,bytes.subarray(pos,pos+1024*1024));
  return recording.stop(lease,undefined,true,language)!;
}
function owner(timeout=8000){return new DaemonSpeechOwner(db,{path:helper,current:()=>existsSync(helper)},()=>true,temp,timeout);}
function original(record:ReturnType<typeof finished>){return join(db.workspaceDir,record.attachments[0]!.relativePath);}
const sha=(path:string)=>createHash("sha256").update(readFileSync(path)).digest("hex");

it("runs exactly one private file-only fake helper, validates digest, saves transcript/summary, deletes copy and retains original",async()=>{
  writeFileSync(control,"success");const record=finished(),source=original(record),before=sha(source);
  service=new NativeSpeechService(db,owner());
  expect(service.offer(record.id)).toMatchObject({state:"waiting_transcript"});
  expect((await service.running())?.state).toBe("done");
  const call=JSON.parse(readFileSync(receipt,"utf8"));
  expect(call).toMatchObject({version:1,mode:"transcribeOnDevice",locale:"ko-KR",digest:before,argv:[],modeBits:0o400});
  expect(call.path).not.toBe(source);expect(call.path.startsWith(temp+"/")).toBe(true);
  expect(existsSync(call.path)).toBe(false);expect(readdirSync(temp)).toEqual([]);expect(sha(source)).toBe(before);
  expect(db.getRecord(record.id)?.body).toContain("We decided to ship the synthetic fixture.");
  expect(service.retry(record.id)).toBeNull();
});
it("places default speech copies only inside the current canonical workspace and removes its exact copy",async()=>{
  const record=finished(),source=original(record),digest=sha(source);
  const otherName=".solum-speech-123abc",other=join(db.workspaceDir,otherName);
  mkdirSync(other,{mode:0o700});writeFileSync(join(other,"recording.wav"),"invented unrelated copy");
  writeFileSync(control,"success");
  service=new NativeSpeechService(db,new DaemonSpeechOwner(db,{path:helper,current:()=>existsSync(helper)},()=>true,undefined,8000));
  service.offer(record.id);
  expect(await service.running()).toMatchObject({state:"done"});
  const call=JSON.parse(readFileSync(receipt,"utf8"));
  expect(call.path.startsWith(realpathSync(db.workspaceDir)+"/.solum-speech-")).toBe(true);
  expect(call.path).not.toBe(source);expect(existsSync(call.path)).toBe(false);
  expect(readdirSync(db.workspaceDir).filter(name=>name.startsWith(".solum-speech-"))).toEqual([otherName]);
  expect(readFileSync(join(other,"recording.wav"),"utf8")).toBe("invented unrelated copy");
  expect(sha(source)).toBe(digest);
});
it("lists an actual in-flight default copy as uncertain and never offers it for removal",async()=>{
  const record=finished();writeFileSync(control,"hold");
  service=new NativeSpeechService(db,new DaemonSpeechOwner(db,{path:helper,current:()=>existsSync(helper)},()=>true,undefined,8000));
  service.offer(record.id);const pending=service.running()!;
  await vi.waitFor(()=>expect(existsSync(receipt)).toBe(true),{timeout:10_000});
  const call=JSON.parse(readFileSync(receipt,"utf8"));
  const folder=dirname(call.path);
  const inventory=await findPlaces(db,{platform:process.platform,home:dir,temporary:temp,env:{}});
  const listed=inventory.places.find(place=>place.kind==="workspace")!;
  expect(listed.unsure).toContain(basename(folder));
  expect(listed.items.some(item=>item.path===realpathSync(db.workspaceDir)||item.path===folder)).toBe(false);
  expect(existsSync(call.path)).toBe(true);
  service.cancel(record.id);expect(await pending).toMatchObject({state:"cancelled"});
  expect(existsSync(folder)).toBe(false);
});
it("keeps only a sanitized authorization reason and retries the same sealed record only after explicit request",async()=>{
  writeFileSync(control,"deny");const record=finished(),before=sha(original(record));
  service=new NativeSpeechService(db,owner());service.offer(record.id);
  expect(await service.running()).toMatchObject({state:"failed",reason:"authorizationNotDetermined"});
  expect(sha(original(record))).toBe(before);expect(readdirSync(temp)).toEqual([]);
  writeFileSync(control,"success");expect(service.retry(record.id)).toMatchObject({state:"waiting_transcript"});
  expect(await service.running()).toMatchObject({state:"done"});expect(sha(original(record))).toBe(before);
});
it("explicit cancellation kills and reaps only its owned fake child, retains the WAV and rejects late publication",async()=>{
  writeFileSync(control,"hold");const record=finished(),before=sha(original(record));
  service=new NativeSpeechService(db,owner());service.offer(record.id);const pending=service.running()!;
  await vi.waitFor(()=>expect(existsSync(receipt)).toBe(true),{timeout:10_000});
  const call=JSON.parse(readFileSync(receipt,"utf8"));
  expect(service.cancel(record.id)).toMatchObject({state:"cancelled"});
  expect(await pending).toMatchObject({state:"cancelled"});
  expect(()=>process.kill(call.pid,0)).toThrow();
  expect(readdirSync(temp)).toEqual([]);expect(sha(original(record))).toBe(before);
  expect(db.getRecord(record.id)?.body).not.toContain("We decided");
});
it("refuses old policy generation, changed source, duplicate/oversize protocol and absent helper",async()=>{
  const absent=finished();service=new NativeSpeechService(db);
  expect(service.offer(absent.id)).toMatchObject({state:"failed",reason:"helperUnavailable"});
  const missed=finished();updateSettings(db,{privacy:{meetingAutoSummary:"off"}});updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"}});
  expect(service.retry(missed.id)).toBeNull();
  service=new NativeSpeechService(db,owner());
  for(const mode of ["duplicate","overflow"]){
    writeFileSync(control,mode);const record=finished();service.offer(record.id);
    expect(await service.running()).toMatchObject({state:"failed",reason:"recognitionFailed"});
    expect(readdirSync(temp)).toEqual([]);
  }
  writeFileSync(control,"hold");rmSync(receipt);const record=finished();service.offer(record.id);const pending=service.running()!;
  await vi.waitFor(()=>expect(existsSync(receipt)).toBe(true),{timeout:10_000});
  const path=original(record),bytes=readFileSync(path);bytes[bytes.length-1]^=1;writeFileSync(path,bytes);
  expect(await pending).toMatchObject({state:"cancelled"});
  expect(service.retry(record.id)).toBeNull();expect(readdirSync(temp)).toEqual([]);
});
test("rejects untrusted launch hints on Linux, malformed/unknown envelopes and duplicate keys",()=>{
  expect(installedSpeechHelper(helper)).toBeUndefined();
  for(const raw of ['{"version":1,"status":"failed","code":"/private/fixture"}\n','{"version":1,"status":"transcribed","text":"a","text":"b"}\n','{"version":1,"status":"cancelled"}\n{}\n','{"version":1,"status":"transcribed","text":"partial"}'])expect(speechTerminal(Buffer.from(raw))).toEqual({version:1,status:"failed",code:"recognitionFailed"});
  expect(speechTerminal(Buffer.from('{"version":1,"status":"transcribed","text":"literal : \\"code\\""}\n'))).toMatchObject({status:"transcribed"});
});

it("actual managed HTTP normal stop starts the installed-owner lane; only explicit authenticated exact retry can continue",async()=>{
  const {createSolumContext,createSolumServer}=await import("./app.js");
  const context=await createSolumContext({workspaceDir:join(dir,"http-workspace"),port:0,seedDemo:false});
  updateSettings(context.db,{privacy:{meetingAutoSummary:"solum-local"}});
  context.nativeSpeech=new NativeSpeechService(context.db,new DaemonSpeechOwner(context.db,{path:helper,current:()=>true},()=>true,temp,8000));
  const http=(await import("node:http")).default;
  const server=createSolumServer(context,http.createServer(),()=>true);
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const call=async(method:string,route:string,body?:object,confirmed=true,workspace=context.workspaceKey)=>{
    const response=await fetch(`http://127.0.0.1:${(server.address() as {port:number}).port}${route}`,{method,headers:{"Content-Type":"application/json","X-Solum-Workspace":workspace,...(confirmed&&{"X-Solum-Request":"1"})},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json()};
  };
  try{
    writeFileSync(control,"deny");
    const {data:{record,lease}}=await call("POST","/api/recording",{title:"Synthetic HTTP fixture"});
    await call("POST","/api/recording/audio",{lease,offset:0,contentBase64:Buffer.alloc(4).toString("base64")});
    expect((await call("POST","/api/recording/end",{lease,completed:true})).status).toBe(200);
    const endpoint=`/api/records/${record.id}/auto-summary`;
    expect(await context.nativeSpeech.running()).toMatchObject({state:"failed",reason:"authorizationNotDetermined"});
    expect((await call("GET",endpoint)).data).toMatchObject({completion:{state:"failed",reason:"authorizationNotDetermined"},speech:{here:true,canAsk:true}});
    expect((await call("POST",endpoint+"/retry",{},false)).status).toBe(403);
    expect((await call("POST",endpoint+"/retry",{} ,true,"wrong-workspace")).status).toBe(409);
    expect((await call("POST",endpoint+"/retry",{path:"/fixture/anything"})).status).toBe(400);
    writeFileSync(control,"success");
    expect((await call("POST",endpoint+"/retry",{})).status).toBe(200);
    expect(await context.nativeSpeech.running()).toMatchObject({state:"done"});
    expect((await call("POST",endpoint+"/retry",{})).status).toBe(409);
  }finally{
    await context.nativeSpeech.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));context.db.close();
  }
},20_000);

it("finds out what is spoken in a recording of which nobody has said it, from its first piece on",async()=>{
  writeFileSync(control,"Korean");const record=finished(65);
  service=new NativeSpeechService(db,owner());service.offer(record.id);
  expect(await service.running()).toMatchObject({language:"ko-KR"});
  expect(calls().map(row=>row.locale)).toEqual(["en-US","ko-KR","ko-KR"]);
  expect(transcriptOf(db.getRecord(record.id)!.body).map(line=>line.text)).toEqual(["이 견본을 내기로 했어요.","이 견본을 내기로 했어요."]);
  // One who has chosen a language gets exactly that one.
  const other=finished(0,"en-US");service.offer(other.id);
  expect(await service.running()).toMatchObject({language:"en-US"});expect(calls().at(-1)!.locale).toBe("en-US");
},20_000);

const calls=()=>existsSync(history)?readFileSync(history,"utf8").trim().split("\n").map(line=>JSON.parse(line)):[];
it("transcribes a >120-second synthetic WAV with sequential exact private pieces, progress, locale, ordered offsets and concurrent human notes",async()=>{
  const record=finished(125,"ja-JP"),before=sha(original(record));writeFileSync(control,"hold-second");
  service=new NativeSpeechService(db,owner());service.offer(record.id);const pending=service.running()!;
  await vi.waitFor(()=>expect(calls().length).toBe(2),{timeout:8_000});
  expect(service.progress(record.id)).toMatchObject({doneMs:60_000,totalMs:125_000});
  db.updateRecord(record.id,{title:"Human renamed",body:"My meeting notes."});
  writeFileSync(control,"success");
  expect(await pending).toMatchObject({state:"done",language:"ja-JP"});
  const historyRows=calls();expect(historyRows).toHaveLength(3);
  expect(historyRows.map(row=>row.bytes-44)).toEqual([60,60,5].map(s=>s*AUDIO.bytesPerSecond));
  const originalBytes=readFileSync(original(record));let offset=44;
  for(const row of historyRows){const length=row.bytes-44;expect(row.digest).toBe(createHash("sha256").update(Buffer.concat([wavHeader(length),originalBytes.subarray(offset,offset+length)])).digest("hex"));offset+=length;}expect(offset).toBe(originalBytes.length);
  expect(historyRows.every(row=>row.locale==="ja-JP"&&row.modeBits===0o400&&row.path!==original(record)&&!existsSync(row.path))).toBe(true);
  expect(sha(original(record))).toBe(before);expect(readdirSync(temp)).toEqual([]);
  const saved=db.getRecord(record.id)!;expect(saved.title).toBe("Human renamed");expect(saved.body).toContain("My meeting notes.");
  expect(transcriptOf(saved.body).map(line=>line.ms)).toEqual([0,60_000,120_000]);
},20_000);
it.each(["cancel","revoke","change"] as const)("stops and reaps second piece on %s without a partial transcript or later replay",async(mode)=>{
  const record=finished(125);writeFileSync(control,"hold-second");
  service=new NativeSpeechService(db,owner());service.offer(record.id);const pending=service.running()!;
  await vi.waitFor(()=>expect(calls().length).toBe(2),{timeout:8_000});
  const pid=calls()[1].pid;
  if(mode==="cancel")service.cancel(record.id);
  else if(mode==="revoke")updateSettings(db,{privacy:{meetingAutoSummary:"off"}});
  else{const path=original(record),data=readFileSync(path);data[data.length-1]^=1;writeFileSync(path,data);}
  const digest=sha(original(record));
  expect(await pending).toMatchObject({state:"cancelled"});
  expect(()=>process.kill(pid,0)).toThrow();expect(calls()).toHaveLength(2);
  expect(readdirSync(temp)).toEqual([]);expect(sha(original(record))).toBe(digest);
  expect(transcriptOf(db.getRecord(record.id)!.body)).toEqual([]);
  if(mode!=="cancel")expect(service.retry(record.id)).toBeNull();
},20_000);
it("begins once more by itself when the computer slept while it was transcribing, and not a second time",async()=>{
  // On a Mac the steady clock goes on during sleep too, and with it every deadline of Node, which is over at once after it.
  const steady=performance.now.bind(performance);let slept=0;
  vi.spyOn(performance,"now").mockImplementation(()=>steady()+slept);
  const deadlines:{at:number;stop:AbortController}[]=[];
  vi.spyOn(AbortSignal,"timeout").mockImplementation(ms=>{const stop=new AbortController();deadlines.push({at:performance.now()+ms,stop});return stop.signal;});
  const night=(ms=8*3600_000)=>{slept+=ms;vi.setSystemTime(Date.now()+ms);for(const {at,stop} of deadlines)if(performance.now()>=at)stop.abort();};
  const sleep=async(record:ReturnType<typeof finished>,runs:number)=>{
    await vi.waitFor(()=>expect(calls().length).toBe(runs),{timeout:10_000});
    // The lid was closed. Nothing of this program ran meanwhile, and then the window asks how it stands.
    night();
    expect(new MeetingCompletion(db).status(record.id)).toMatchObject({state:"failed",reason:"timedOut"});
  };
  vi.useFakeTimers({toFake:["Date"]});
  try{
    writeFileSync(control,"hold");const record=finished(130,"en-US");
    service=new NativeSpeechService(db,owner());service.offer(record.id);
    const running=service.running()!;
    await sleep(record,1);writeFileSync(control,"success");
    expect(await running).toMatchObject({state:"done"});
    expect(db.getRecord(record.id)!.body).toContain("synthetic fixture");
    rmSync(history);writeFileSync(control,"hold");
    const second=finished(130,"en-US");service.offer(second.id);
    const again=service.running()!;
    await sleep(second,1);await sleep(second,2);
    expect(await again).toMatchObject({state:"failed",reason:"timedOut"});
    expect(calls()).toHaveLength(2);
    expect(readdirSync(temp)).toEqual([]);
    expect(service.canRetry(second.id)).toBe(true);
    // Stopped by the user before the lid was closed, it stays stopped.
    rmSync(history);const third=finished(130,"en-US");service.offer(third.id);
    const stopped=service.running()!;
    await vi.waitFor(()=>expect(calls().length).toBe(1),{timeout:10_000});
    service.cancel(third.id);night();
    expect(await stopped).toMatchObject({state:"cancelled"});
    expect(calls()).toHaveLength(1);
    // Too short for the claim to run out, but the helper has given up over it.
    await service.close();rmSync(history);writeFileSync(control,"hold");
    const short=finished();service=new NativeSpeechService(db,owner(1500));service.offer(short.id);
    const last=service.running()!;
    await vi.waitFor(()=>expect(calls().length).toBe(1),{timeout:10_000});
    night(130_000);writeFileSync(control,"success");
    expect(await last).toMatchObject({state:"done"});
    expect(calls()).toHaveLength(2);
    // Without a sleep, one that takes too long is not begun again.
    rmSync(history);writeFileSync(control,"hold");
    const slow=finished();service.offer(slow.id);
    expect(await service.running()).toMatchObject({state:"failed",reason:"timedOut"});
    expect(calls()).toHaveLength(1);
  }finally{vi.useRealTimers();}
},60_000);
