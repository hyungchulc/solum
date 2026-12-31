import {randomBytes} from "node:crypto";
import {lstatSync,mkdirSync,rmSync,type BigIntStats} from "node:fs";
import {lstat,mkdir,readdir,realpath,rmdir,unlink,type FileHandle} from "node:fs/promises";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {locksFolder,type OneDb} from "@solum/core";

type Workspace=Pick<OneDb,"dbPath"|"workspaceDir">;
/** A copy of the sound is in a private folder of the workspace, and its note has the same six characters at the end. */
const FOLDER=".solum-speech-",NOTE="speech-",NOTED=/^speech-[0-9a-f]{6}$/;
/** Also the ones of earlier versions, which have no note. A name proves nothing, so it only makes Solum say that they are there. */
const NAMED=/^\.solum-speech-[A-Za-z0-9]{6}$/;
const FILES=["recording.wav","piece.wav","words.json"] as const;
/** The helper of the Mac app ends by itself after two minutes at most, and whisper.cpp when it is done with one piece. */
const HELPER_MS=130_000,LOOKS=5,SQLITE_BUSY=5;

interface State{
  /** The folder, as `lasting` tells it. Without it, the folder was at most made and never written into. */
  folder?:string;
  files:Record<string,string>;
  /** The program that was given the sound last. It can outlive a solumd that was killed. */
  helper?:number;
}
/** The same after a restart of the computer, unlike the number of a disk, and another one for a copy with the same name. */
const lasting=(stat:BigIntStats)=>`${stat.ino} ${stat.birthtimeNs}`;
/** Nobody else may look into the folder. Windows says nothing with a mode: there the folder has the rights of the workspace, which is the user's own. */
export const privateMode=({mode,uid}:BigIntStats,platform:NodeJS.Platform=process.platform):boolean=>platform==="win32"||!(mode&0o077n)&&(!process.getuid||uid===BigInt(process.getuid()));
function isRunning(pid:number):boolean{
  try{return process.kill(pid,0);}catch(error){return (error as NodeJS.ErrnoException).code!=="ESRCH";}
}
const there=(path:string)=>lstat(path,{bigint:true}).catch((error:NodeJS.ErrnoException)=>{if(error.code==="ENOENT")return undefined;throw error;});

export interface SpeechCopy{
  dir:string;
  /** Before anything is written into the new and empty file. */
  made(name:typeof FILES[number],file:FileHandle):Promise<void>;
  /** Before the program is told where the sound is. */
  helper(pid:number):void;
  /** Lets go of the note. With false it stays, and the next start tries again. */
  end(gone:boolean):void;
}

/**
 * Makes the folder for one copy. Its note is on the disk first, in `locks` beside the database, so no backup, export or other device has
 * it, and a restore leaves it. It says which folder and files are Solum's own. It is locked for as long as this process works
 * with the copy, and the system drops the lock however the process ends.
 */
export async function makeSpeechCopy(workspace:Workspace,root:string):Promise<SpeechCopy>{
  const id=randomBytes(3).toString("hex"),dir=join(root,FOLDER+id),file=join(locksFolder(workspace),NOTE+id),state:State={files:{}};
  mkdirSync(locksFolder(workspace),{recursive:true});
  if(lstatSync(file,{throwIfNoEntry:false}))throw Error("Speech copy unavailable.");
  const note=new DatabaseSync(file);
  let open=true;
  const end=(gone:boolean)=>{if(!open)return;open=false;note.close();if(gone)removeNote(file);};
  const write=()=>{note.prepare("UPDATE speech_copy SET state=?").run(JSON.stringify(state));};
  try{
    // An exclusive one keeps its lock between two changes, while each change is on the disk at once.
    note.exec("PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE speech_copy (state TEXT NOT NULL)");
    note.prepare("INSERT INTO speech_copy (state) VALUES (?)").run(JSON.stringify(state));
    note.exec("COMMIT");
    await mkdir(dir,{mode:0o700});
  }catch(error){end(true);throw error;}
  try{state.folder=lasting(await lstat(dir,{bigint:true}));write();}
  catch(error){await rmdir(dir).then(()=>end(true),()=>end(false));throw error;}
  return {dir,end,
    async made(name,opened){state.files[name]=lasting(await opened.stat({bigint:true}));write();},
    helper(pid){state.helper=pid;write();},
  };
}
function removeNote(file:string):void{rmSync(file,{force:true});rmSync(`${file}-journal`,{force:true});}

/** All of it is looked at before the first file goes. Throws, and has removed nothing, when a part of it is not exactly what the note says. */
async function removeNoted(root:string,name:string,{folder,files}:State):Promise<void>{
  const dir=join(root,name),found=await there(dir);
  if(!found)return;
  // Only an empty folder goes this way.
  if(folder===undefined)return rmdir(dir);
  const isOurs=(stat:BigIntStats|undefined)=>!!stat?.isDirectory()&&lasting(stat)===folder&&privateMode(stat);
  if(!isOurs(found)||found.dev!==(await lstat(root,{bigint:true})).dev)throw Error("It is another folder now.");
  const check=async(name:string)=>{
    const file=await lstat(join(dir,name),{bigint:true});
    // A file is noted before anything is in it, so one that is not noted yet is empty.
    const known=Object.hasOwn(files,name)&&files[name]===lasting(file)||(FILES as readonly string[]).includes(name)&&file.size===0n;
    if(!file.isFile()||file.nlink!==1n||!known)throw Error("Something else is in the folder.");
  };
  const names=await readdir(dir);
  for(const name of names)await check(name);
  for(const name of names){
    if(!isOurs(await there(dir)))throw Error("It is another folder now.");
    await check(name);await unlink(join(dir,name));
  }
  await rmdir(dir);
}

/** What the note says when nobody works with its copy: `inUse` when somebody does, and nothing when the copy was never begun. */
function readNote(note:DatabaseSync,hold:boolean):State|"inUse"|undefined{
  try{
    note.exec(`PRAGMA busy_timeout=0${hold?"; BEGIN IMMEDIATE":""}`);
    if(!note.prepare("SELECT 1 FROM sqlite_schema WHERE name='speech_copy'").get())return undefined;
    const text=note.prepare("SELECT state FROM speech_copy").get()?.state;
    if(text===undefined)return undefined;
    const state=JSON.parse(text as string) as State;
    return state.helper!==undefined&&isRunning(state.helper)?"inUse":state;
  }catch(error){if((error as {errcode?:number}).errcode===SQLITE_BUSY)return "inUse";throw error;}
}

/**
 * Removes the copies that a Solum has left which was ended in the middle of a transcription. Only what a note of this workspace
 * proves to be its own, and never while a process still works with it. Everything else stays, also the note, and Check setup says so.
 */
export async function clearSpeechCopies(workspace:Workspace):Promise<{left:number;inUse:number}>{
  const result={left:0,inUse:0},folder=locksFolder(workspace);
  for(const name of (await readdir(folder).catch(()=>[] as string[])).filter(name=>NOTED.test(name))){
    const file=join(folder,name);
    let note:DatabaseSync|undefined,gone=false;
    try{
      if(!(await lstat(file)).isFile())throw Error("The note is not a file.");
      note=new DatabaseSync(file);
      const state=readNote(note,true);
      if(state==="inUse"){result.inUse++;continue;}
      if(state)await removeNoted(await realpath(workspace.workspaceDir),FOLDER+name.slice(NOTE.length),state);
      gone=true;
    }catch{result.left++;}
    finally{note?.close();}
    if(gone)removeNote(file);
  }
  return result;
}

/** For the start of solumd. A helper that has outlived the last one still reads its copy, so that one gets a second look. */
export async function tidySpeechCopies(workspace:Workspace,again=LOOKS):Promise<void>{
  const {left,inUse}=await clearSpeechCopies(workspace);
  // Without a name or a path: the log can be shared.
  if(left)console.error(`Copies of a recording that an interrupted transcription has left and that could not be removed: ${left}. "solum doctor" says more.`);
  if(inUse&&again>0)setTimeout(()=>void tidySpeechCopies(workspace,again-1).catch(()=>{}),HELPER_MS).unref();
}

/** How many copies are there that no transcription works with now. Changes nothing. */
export async function speechCopiesLeft(workspaceDir:string):Promise<number>{
  const locks=locksFolder({dbPath:join(workspaceDir,"solum.db"),workspaceDir});
  let left=0;
  for(const name of (await readdir(workspaceDir)).filter(name=>NAMED.test(name))){
    let note:DatabaseSync|undefined;
    try{
      note=new DatabaseSync(join(locks,NOTE+name.slice(FOLDER.length)),{readOnly: true});
      if(readNote(note,false)==="inUse")continue;
    }catch{/* no note, or none that can be read */}
    finally{note?.close();}
    left++;
  }
  return left;
}
