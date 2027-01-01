import {access,constants,mkdtemp,realpath,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {delimiter,join} from "node:path";
import {endTree,inGroup} from "../processTree.js";
import {startProgram} from "../startProgram.js";
import {buildProbeArgs} from "./cliCapabilityProbe.js";
import {programNames} from "./commandFiles.js";
import {chosenProgram} from "./programChoice.js";

/** Every program with this name on the PATH, in its order. */
async function* onPath(command:string,env:NodeJS.ProcessEnv):AsyncGenerator<string>{
  for(const names of programNames(command,process.platform,env.PATHEXT))for(const dir of (env.PATH??"").split(delimiter).filter(Boolean))for(const name of names){
    const path=join(dir,name);
    if(await canStart(path))yield path;
  }
}
const canStart=async(path:string)=>{try{await access(path,constants.X_OK);return (await stat(path)).isFile();}catch{return false;}};

/** The one program that Solum uses for a command: the first on the PATH, or the one that the user has chosen. When that one is gone there
 * is none, because another one in its place would be a choice of Solum. Shared by model execution and fixed metadata probes. */
export async function findExecutable(command:string,env:NodeJS.ProcessEnv=process.env):Promise<string|undefined>{
  const own=chosenProgram(command);
  if(own!==undefined)return await canStart(own)?own:undefined;
  for await(const path of onPath(command,env))return path;
}

/** All that are there, whatever was chosen. Two names of the same file count once. */
export async function findExecutables(command:string,env:NodeJS.ProcessEnv=process.env):Promise<string[]>{
  const found=new Map<string,string>();
  for await(const path of onPath(command,env)){
    const real=await realpath(path).catch(()=>path);
    if(!found.has(real))found.set(real,path);
  }
  return [...found.values()];
}

/** `executable` is the file behind the path, for comparing. A chat starts the path itself, with a look at `key` right before that: Volta and
 * mise have one file for all of their programs, which are links to it, and that file goes by the name that it was started with. */
export interface CatalogIdentity{executable:string;key:string}
export async function catalogIdentity(path:string):Promise<CatalogIdentity|undefined>{
  try{
    const executable=await realpath(path),info=await stat(executable,{bigint:true}),lexical=await stat(path,{bigint:true});
    const fingerprint=(value:typeof info)=>[value.dev,value.ino,value.size,value.mode,value.mtimeNs,value.ctimeNs].map(String).join(":");
    if(!info.isFile()||fingerprint(info)!==fingerprint(lexical)||await realpath(path)!==executable)return;
    return {executable,key:JSON.stringify([path,executable,fingerprint(info)])};
  }catch{return;}
}

/** These are fixed CLI metadata commands, never a prompt or a sign-in. Keep
 * output bounded, temporary working directory, no shell, no raw output logs.
 * The AGY list is an account catalog read; callers gate it after setup. */
export async function metadataCommand(executable:string,command:"codex-help"|"codex-version"|"claude-help"|"agy-help"|"agy-models"|"grok-models"|"version"):Promise<{stdout:string;stderr:string}|undefined>{
  let cwd:string;try{cwd=await mkdtemp(join(tmpdir(), "solum-model-catalog-"));}catch{return;}
  const codex=command==="codex-help"||command==="codex-version";
  const args=codex?buildProbeArgs("codex")![command==="codex-help"?"help":"version"]:command==="agy-models"||command==="grok-models"?["models"]:command==="version"?["--version"]:["--help"];
  try{
    return await new Promise(resolve=>{
      const child=startProgram(executable,args,{cwd,stdio:["ignore","pipe","pipe"],windowsHide:true,detached:inGroup(),
        env:codex?{
          ...Object.fromEntries(Object.entries(process.env).filter(([name])=>/^(PATH|PATHEXT|SystemRoot|WINDIR|TEMP|TMP|TMPDIR|LANG)$/i.test(name))),
          HOME:cwd,USERPROFILE:cwd,CODEX_HOME:cwd,
        }:{...process.env,...((command==="claude-help"||command==="version")&&{DISABLE_AUTOUPDATER:"1",CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"}),...((command==="grok-models"||command==="version")&&{GROK_MEMORY:"0",GROK_DISABLE_AUTOUPDATER:"1",GROK_SUBAGENTS:"0",GROK_GOAL:"0",GROK_WEB_FETCH:"0",GROK_WRITE_FILE:"0",GROK_SANDBOX:"read-only"})}});
      let done=false,bytes=0,stdout:Buffer[]=[],stderr:Buffer[]=[];
      const finish=(good:boolean,terminate=false)=>{if(done)return;done=true;clearTimeout(timer);if(terminate)endTree(child);
        if(!good){resolve(undefined);return;}
        try{const decode=new TextDecoder("utf-8",{fatal:true});resolve({stdout:decode.decode(Buffer.concat(stdout)),stderr:decode.decode(Buffer.concat(stderr))});}catch{resolve(undefined);}
      };
      const timer=setTimeout(()=>finish(false,true),command==="agy-models"||command==="grok-models"?12_000:4_000);
      const append=(into:Buffer[])=>(chunk:Buffer)=>{if(done)return;bytes+=chunk.length;if(bytes>128*1024){finish(false,true);return;}into.push(chunk);};
      child.stdout.on("data",append(stdout));child.stderr.on("data",append(stderr));
      child.once("error",()=>finish(false,true));child.once("close",code=>finish(code===0));
    });
  }catch{return;}finally{await rm(cwd,{recursive:true,force:true}).catch(()=>{});}
}
