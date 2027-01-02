import {spawn,type ChildProcess} from "node:child_process";
import {once} from "node:events";
import {appendFileSync,chmodSync,existsSync,linkSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,statSync,symlinkSync,writeFileSync} from "node:fs";
import {open} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename,join} from "node:path";
import {afterEach,beforeEach,expect,it as test,vi} from "vitest";
import {AUDIO,createBackup,exportAll,findPlaces,MeetingCompletion,OneDb,prepareRestore,Recordings,updateSettings} from "@solum/core";
import { freePort } from "../../../scripts/testing/free-port.mjs";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";
import {diagnose} from "./doctor.js";
import {DaemonSpeechOwner,NativeSpeechService} from "./nativeSpeechOwner.js";
import {clearSpeechCopies,makeSpeechCopy,speechCopiesLeft,tidySpeechCopies} from "./speechCopies.js";

// Only the app on a Mac has the program that such a copy is made for, and what is removed is known by modes that Windows does not have.
const it=test.skipIf(process.platform==="win32") as typeof test;
vi.setConfig({testTimeout:40_000});
let dir:string,workspace:string,db:OneDb;
const started:ChildProcess[]=[];
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"solum-speech-copies-"));workspace=join(dir,"workspace");
  db=new OneDb({workspaceDir:workspace});updateSettings(db,{privacy:{meetingAutoSummary:"solum-local"}});
});
afterEach(async()=>{
  vi.restoreAllMocks();
  for(const child of started.splice(0))await kill(child);
  if(db.sqlite.isOpen)db.close();
  rmSync(dir,{recursive:true,force:true});
});
async function kill(child:ChildProcess,signal:NodeJS.Signals="SIGKILL"){
  if(child.exitCode!==null||child.signalCode!==null)return;
  const gone=once(child,"exit");child.kill(signal);await gone;
}
/** The made-up sound of a meeting that has just ended. */
function finished(seconds:number,on=db){
  const recordings=new Recordings(on),{record,lease}=recordings.start("Made-up meeting"),part=Buffer.alloc(AUDIO.bytesPerSecond*20,3);
  for(let at=0;at<seconds*AUDIO.bytesPerSecond;at+=part.length)recordings.add(lease,at,part);
  const done=recordings.stop(lease,undefined,true)!;
  return {id:record.id,path:join(on.workspaceDir,done.attachments[0]!.relativePath)};
}
/** In place of the program of the Mac. It says who it is and then waits, longer than its solumd lives. */
function helper():{path:string;pid():number}{
  const path=join(dir,"helper"),said=join(dir,"helper-pid");
  writeFileSync(path,`#!${process.execPath}
const fs=require("node:fs"),[version,mode,sound]=JSON.parse(fs.readFileSync(0,"utf8"));
if(mode==="spokenLanguages"){console.log(JSON.stringify({version,status:"languages",languages:["en-US"]}));process.exit();}
fs.readFileSync(sound);fs.writeFileSync(${JSON.stringify(said)},String(process.pid));setInterval(()=>{},1000);`);
  chmodSync(path,0o700);
  return {path,pid:()=>Number(readFileSync(said,"utf8"))};
}
/** Another process that transcribes the recording, in the place of a solumd in the packaged app of a Mac. */
function transcribe(id:string,program:string):ChildProcess{
  const script=join(dir,"transcribe.mts"),at=(path:string)=>JSON.stringify(new URL(path,import.meta.url).href);
  writeFileSync(script,`import {OneDb} from ${at("../../core/dist/index.js")};
import {DaemonSpeechOwner,NativeSpeechService} from ${at("./nativeSpeechOwner.ts")};
const db=new OneDb({workspaceDir:${JSON.stringify(workspace)}});
const speech=new NativeSpeechService(db,new DaemonSpeechOwner(db,{path:${JSON.stringify(program)},current:()=>true},()=>true));
speech.offer(${JSON.stringify(id)});await speech.running();`);
  const child=spawn(process.execPath,["--no-warnings","--import","tsx",script],{cwd:join(import.meta.dirname,".."),stdio:["ignore","ignore","inherit"],env:{...process.env,TMPDIR:dir}});
  started.push(child);
  return child;
}
/** The real solumd, which looks for what the last one has left. */
async function solumd():Promise<{child:ChildProcess;log():string}>{
  const port = await freePort();
  let log="";
  const child=spawn(process.execPath,["--no-warnings","--import","tsx","src/server.ts"],{cwd:join(import.meta.dirname,".."),stdio:["ignore","pipe","pipe"],
    env:{...surroundings,PATH:dir,HOME:dir,USERPROFILE:dir,TMPDIR:dir,TEMP:dir,SOLUM_WORKSPACE_DIR:workspace,SOLUM_PORT:String(port),OLLAMA_HOST:"127.0.0.1:1"}});
  started.push(child);
  for(const stream of [child.stdout!,child.stderr!])stream.on("data",part=>{log+=part;});
  await vi.waitFor(()=>{if(!log.includes("listening on"))throw Error(`solumd is not ready: ${log}`);},{timeout:15_000,interval:50});
  return {child,log:()=>log};
}
const copies=()=>readdirSync(workspace).filter(name=>name.startsWith(".solum-speech-"));
const notes=()=>existsSync(join(workspace,"locks"))?readdirSync(join(workspace,"locks")).filter(name=>name.startsWith("speech-")):[];
/** A copy that was cut off, as a killed solumd leaves it: this process only lets go of its note. */
async function leftover(on:Pick<OneDb,"dbPath"|"workspaceDir">=db):Promise<string>{
  const copy=await makeSpeechCopy(on,on.workspaceDir),file=await open(join(copy.dir,"recording.wav"),"wx",0o600);
  await copy.made("recording.wav",file);await file.writeFile("made-up sound");await file.close();
  copy.end(false);
  return copy.dir;
}

it("removes the copies of a transcription whose solumd was killed, once its program has ended too, and keeps the recording",async()=>{
  const {id,path}=finished(80),sound=readFileSync(path),{path:program,pid}=helper();
  const child=transcribe(id,program);
  await vi.waitFor(()=>expect(pid()).toBeGreaterThan(0),{timeout:20_000,interval:20});
  await kill(child);
  const [left]=copies();
  // The first piece of the sound was with the program.
  expect(readdirSync(join(workspace,left!)).sort()).toEqual(["piece.wav","recording.wav"]);
  expect(readFileSync(join(workspace,left!,"recording.wav")).equals(sound)).toBe(true);
  expect(process.kill(pid(),0)).toBe(true);
  db.close();
  try{
    // It still reads it.
    const {child:first,log}=await solumd();
    // Beside the note is what SQLite keeps of the change that was the last one.
    expect([copies(),notes().filter(name=>!name.endsWith("-journal")).length,log().includes("could not be removed")]).toEqual([[left],1,false]);
    await kill(first);
  }finally{process.kill(pid(),"SIGKILL");}
  // Until the system has taken note of its end, which is not at once everywhere.
  await vi.waitFor(()=>expect(()=>process.kill(pid(),0)).toThrow(),{timeout:15_000,interval:20});
  const {child:second}=await solumd();
  expect([copies(),notes()]).toEqual([[],[]]);
  await kill(second,"SIGTERM");
  expect(readFileSync(path).equals(sound)).toBe(true);
  db=new OneDb({workspaceDir:workspace});
  expect(db.getRecord(id)?.attachments).toHaveLength(1);
  // It is said as before what became of it, and the user can ask again.
  expect(new MeetingCompletion(db).status(id,new Date(Date.now()+200_000))).toMatchObject({state:"failed",reason:"timedOut"});
  expect(new MeetingCompletion(db).canRetry(id)).toBe(true);
});

it("removes a copy that was only half written when the process was killed",async()=>{
  const {id,path}=finished(1200),size=statSync(path).size,child=transcribe(id,helper().path);
  await vi.waitFor(()=>expect(copies().some(name=>existsSync(join(workspace,name,"recording.wav")))).toBe(true),{timeout:20_000,interval:1});
  await kill(child);
  expect(copies()).toHaveLength(1);
  expect(await clearSpeechCopies(db)).toEqual({left:0,inUse:0});
  expect([copies(),notes(),statSync(path).size]).toEqual([[],[],size]);
});

it("removes what each step before the sound can leave, and is done when it looks again",async()=>{
  // Noted, and not made.
  const one=await makeSpeechCopy(db,workspace);one.end(false);rmSync(one.dir,{recursive:true});
  // Made, and not noted who it is.
  const two=await makeSpeechCopy(db,workspace);two.end(false);
  const {DatabaseSync}=await import("node:sqlite"),note=new DatabaseSync(join(workspace,"locks",`speech-${two.dir.slice(-6)}`));
  note.prepare("UPDATE speech_copy SET state=?").run('{"files":{}}');note.close();
  // The file was made, and not noted.
  const three=await makeSpeechCopy(db,workspace);writeFileSync(join(three.dir,"recording.wav"),"");three.end(false);
  // The note itself was not finished.
  writeFileSync(join(workspace,"locks","speech-abcdef"),"");
  expect(await clearSpeechCopies(db)).toEqual({left:0,inUse:0});
  expect([copies(),notes()]).toEqual([[],[]]);
  expect(await clearSpeechCopies(db)).toEqual({left:0,inUse:0});
});

it("leaves the copy that is worked with now, also of another process, and one of another workspace",async()=>{
  const other=new OneDb({workspaceDir:join(dir,"other")});
  try{
    const now=await makeSpeechCopy(db,workspace),file=await open(join(now.dir,"recording.wav"),"wx",0o600);
    await now.made("recording.wav",file);await file.writeFile("made-up sound");await file.close();
    const there=await leftover(other);
    expect(await clearSpeechCopies(db)).toEqual({left:0,inUse:1});
    expect(await speechCopiesLeft(workspace)).toBe(0);
    expect([readdirSync(now.dir),readdirSync(there)]).toEqual([["recording.wav"],["recording.wav"]]);
    // A note about one workspace moves no hand in another one, also with the same name there.
    const same=join(workspace,basename(there));renameSync(there,same);
    now.end(false);
    expect(await clearSpeechCopies(db)).toEqual({left:0,inUse:0});
    expect(copies()).toEqual([basename(there)]);
    expect(await clearSpeechCopies(other)).toEqual({left:0,inUse:0});
    expect(readFileSync(join(same,"recording.wav"),"utf8")).toBe("made-up sound");
  }finally{other.close();}
});

const changes:Record<string,(copy:string,recording:string)=>void>={
  "another folder has its place":(copy)=>{renameSync(copy,`${copy}-away`);mkdirSync(copy,{mode:0o700});writeFileSync(join(copy,"recording.wav"),"of somebody else");},
  "a link has its place":(copy)=>{renameSync(copy,join(dir,"away"));symlinkSync(join(dir,"away"),copy);},
  "it belongs to another account":()=>{const uid=process.getuid!();vi.spyOn(process as Required<typeof process>,"getuid").mockReturnValue(uid+1);},
  "other accounts can open it":(copy)=>chmodSync(copy,0o755),
  "there is a file of somebody else in it":(copy)=>writeFileSync(join(copy,"my letter.txt"),"mine"),
  "another file has the place of the copy":(copy)=>{renameSync(join(copy,"recording.wav"),join(dir,"moved.wav"));writeFileSync(join(copy,"recording.wav"),"of somebody else");},
  "the copy is a link to the recording":(copy,recording)=>{renameSync(join(copy,"recording.wav"),join(dir,"moved.wav"));symlinkSync(recording,join(copy,"recording.wav"));},
  "the recording itself is in it":(copy,recording)=>{renameSync(join(copy,"recording.wav"),join(dir,"moved.wav"));linkSync(recording,join(copy,"recording.wav"));},
  "its note cannot be read":(copy)=>writeFileSync(join(workspace,"locks",`speech-${copy.slice(-6)}`),"no database, only text ".repeat(50)),
};
it.each(Object.keys(changes))("touches nothing when %s, and says that something is there without its name",async(what)=>{
  const {path}=finished(20),sound=readFileSync(path),copy=await leftover();
  changes[what]!(copy,path);
  const files=readdirSync(copy),said=vi.spyOn(console,"error").mockImplementation(()=>{});
  await tidySpeechCopies(db);
  await tidySpeechCopies(db);
  expect([copies().includes(basename(copy)),readdirSync(copy),notes().length]).toEqual([true,files,1]);
  expect(readFileSync(path).equals(sound)).toBe(true);
  expect(said).toHaveBeenCalledTimes(2);
  expect(said.mock.calls.join()).not.toContain(basename(copy).slice(-6));
  const {checks}=await diagnose({workspaceDir:workspace,port:0}),about=checks.find(({id})=>id==="speech.copies");
  expect(about).toMatchObject({status:"warn",message:expect.stringContaining("Prepare to remove Solum")});
  expect(JSON.stringify(checks)).not.toContain(".solum-speech");
  expect((await findPlaces(db)).places[0]!.unsure).toContain(basename(copy));
});

// Nothing keeps the root account from deleting.
it.skipIf(process.getuid?.()===0)("keeps what cannot be deleted now for the next time",async()=>{
  const copy=await leftover();
  chmodSync(copy,0o500);
  expect(await clearSpeechCopies(db)).toEqual({left:1,inUse:0});
  chmodSync(copy,0o700);
  expect(await clearSpeechCopies(db)).toEqual({left:0,inUse:0});
  expect([copies(),notes()]).toEqual([[],[]]);
});

it("never removes one of an earlier version, which has no note, by its name",async()=>{
  const old=join(workspace,".solum-speech-A1b2C3");
  mkdirSync(old,{mode:0o700});writeFileSync(join(old,"recording.wav"),"made-up sound");
  expect(await clearSpeechCopies(db)).toEqual({left:0,inUse:0});
  expect(readdirSync(old)).toEqual(["recording.wav"]);
  expect(await speechCopiesLeft(workspace)).toBe(1);
  rmSync(old,{recursive:true});
  expect((await diagnose({workspaceDir:workspace,port:0})).checks.some(({id})=>id==="speech.copies")).toBe(false);
});

it("leaves a copy that could not be removed at the end to the next start, after a stop of the user too",async()=>{
  const {id,path}=finished(20),{path:program,pid}=helper();
  const speech=new NativeSpeechService(db,new DaemonSpeechOwner(db,{path:program,current:()=>true},()=>true));
  speech.offer(id);
  await vi.waitFor(()=>expect(pid()).toBeGreaterThan(0),{timeout:10_000,interval:20});
  const [name]=copies(),strange=join(workspace,name!,"strange");
  appendFileSync(strange,"");
  const ended=speech.running();speech.cancel(id);
  expect(await ended).toMatchObject({state:"cancelled"});
  expect([copies(),notes().length]).toEqual([[name],1]);
  await vi.waitFor(()=>expect(()=>process.kill(pid(),0)).toThrow(),{interval:20});
  rmSync(strange);
  expect(await clearSpeechCopies(db)).toEqual({left:0,inUse:0});
  expect([copies(),notes(),existsSync(path)]).toEqual([[],[],true]);
  await speech.close();
});

it("is in no backup and no export, and goes at the start that puts a backup in place",async()=>{
  const {id,path}=finished(20),copy=await leftover();
  const backups=join(dir,"backups"),{name}=await createBackup(db,backups);
  const out=join(dir,"out");mkdirSync(out);
  const {folder}=await exportAll(db,{folder:out});
  for(const root of [join(backups,name),folder])
    expect(readdirSync(root,{recursive:true}).filter(path=>/speech-|(?<!-)recording\.wav|locks/.test(String(path)))).toEqual([]);
  await prepareRestore(db,backups,name);
  db.close();
  await kill((await solumd()).child,"SIGTERM");
  const aside=readdirSync(workspace).find(name=>name.startsWith("before-restore-"))!;
  expect([existsSync(copy),copies(),notes()]).toEqual([false,[],[]]);
  expect(readdirSync(join(workspace,aside),{recursive:true}).filter(name=>/speech-/.test(String(name)))).toEqual([]);
  // The recording is there as it was in the backup, and as it was before.
  db=new OneDb({workspaceDir:workspace});
  expect([db.getRecord(id)?.attachments.length,existsSync(path),existsSync(join(workspace,aside,"uploads",basename(path)))]).toEqual([1,true,true]);
});
