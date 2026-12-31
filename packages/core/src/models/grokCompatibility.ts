import {realpath,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import type {Effort,GrokCompatibility} from "../types.js";
import {endTree,inGroup} from "../processTree.js";
import {startProgram} from "../startProgram.js";
import {metadataCommand} from "./catalogProcess.js";

/** A local CLI's help contract is checked only on an explicit model/sign-in request.
 * Do not send a prompt, create a prompt file, or relax the safety flags to make an
 * incompatible Grok build work. Help is compatibility evidence, not a proof of isolation.
 */
async function grokHelp(path: string, signal?: AbortSignal): Promise<string | null> {
  const timeout = AbortSignal.timeout(3_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (combined.aborted) return null;
  return new Promise<string | null>((resolve) => {
    const child = startProgram(path, ["--help"], {
      cwd: tmpdir(), detached: inGroup(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
      env: { ...process.env, GROK_MEMORY: "0", GROK_DISABLE_AUTOUPDATER: "1" },
    });
    let stdout = "", oversized = false;
    const end = () => { endTree(child); child.stdout.destroy(); };
    combined.addEventListener("abort", end, { once: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (oversized) return;
      if (stdout.length + chunk.length > 64 * 1024) { oversized = true; end(); return; }
      stdout += chunk;
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => { combined.removeEventListener("abort", end); resolve(code === 0 && !oversized && !combined.aborted ? stdout : null); });
    // Windows throws at once when the file is no program.
  }).catch(() => null);
}

function grokHasOption(help: string, option: string): boolean {
  // Only an option's own declaration, not an example or prose mention.
  return help.split(/\r?\n/).some((line) => {
    const declared = line.trimStart().match(/^(?:-[a-zA-Z],\s+)?(--[a-zA-Z0-9-]+)(?:\s|$)/)?.[1];
    return declared === option;
  });
}
function grokCanRun(help: string): boolean {
  return ["--no-auto-update", "--no-memory", "--prompt-file", "--output-format", "--verbatim",
    "--tools", "--disallowed-tools", "--no-subagents", "--no-plan", "--disable-web-search",
    "--max-turns", "--sandbox", "--permission-mode"].every((flag) => grokHasOption(help, flag));
}
/** Only a line of its own in the list of commands, not an example. */
export function helpHasCommand(help: string, command: string): boolean {
  const commands = help.split(/(?:^|\r?\n)Commands:\s*\r?\n/)[1];
  return !!commands?.split(/\r?\n\s*Options:/)[0]?.split(/\r?\n/).some((line) => /^\s{2,4}([\w-]+)(?:[\s|]|$)/.exec(line)?.[1] === command);
}
const grokHasWhoami = (help: string) => helpHasCommand(help, "whoami");

/** Passive inventory does not execute Grok or claim an account is signed in. A current bounded explicit help
 * probe is the only compatibility evidence; a changed executable or old observation must be checked again.
 * Help is a required contract, not proof of complete CLI isolation. */
export const GROK_COMPATIBILITY_TTL_MS=5*60_000;
export interface GrokIdentity { key:string; executable:string }
export interface GrokEvidence { identity:GrokIdentity;status:Exclude<GrokCompatibility,"unchecked">;whoami:boolean;effort:boolean;modelCatalog:boolean;namedEfforts:readonly Effort[];checkedAt:number }
let grokEvidence:GrokEvidence|undefined;

export async function grokIdentity(lexical:string):Promise<GrokIdentity|undefined>{
  try{
    const executable=await realpath(lexical);
    const info=await stat(executable,{bigint:true}),current=await stat(lexical,{bigint:true});
    const keyOf=(value:typeof info)=>[value.dev,value.ino,value.size,value.mode,value.mtimeNs,value.ctimeNs].map(String);
    const fingerprint=JSON.stringify(keyOf(info));
    if(!info.isFile()||fingerprint!==JSON.stringify(keyOf(current))||await realpath(lexical)!==executable)return;
    return {key:JSON.stringify([lexical,executable,fingerprint]),executable};
  }catch{return;}
}
export async function cachedGrok(path:string):Promise<GrokEvidence|undefined>{
  const observed=await grokIdentity(path),cached=grokEvidence,age=cached?performance.now()-cached.checkedAt:Infinity;
  return observed&&cached?.identity.key===observed.key&&age>=0&&age<GROK_COMPATIBILITY_TTL_MS?cached:undefined;
}
export async function probeGrok(path:string,signal?:AbortSignal):Promise<GrokEvidence|undefined>{
  const identity=await grokIdentity(path);
  if(!identity)return;
  const help=await grokHelp(identity.executable,signal);
  const after=await grokIdentity(path);
  if(after?.key!==identity.key){
    // The path changed during the local help probe; no evidence applies to the replacement.
    return;
  }
  const evidence:GrokEvidence={identity,status:help===null||!help.trim()?"unknown":grokCanRun(help)?"compatible":"incompatible",
    whoami:help!==null&&grokHasWhoami(help),effort:help!==null&&grokHasOption(help,"--effort"),modelCatalog:help!==null&&grokHasOption(help,"--model")&&grokHasModels(help),namedEfforts:help===null?[]:grokNamedEfforts(help),checkedAt:performance.now()};
  grokEvidence=evidence;
  return evidence;
}

/** Evaluate only the command entry and actual effort option declaration. */
function grokHasModels(help:string):boolean{
  const commands=help.split(/\r?\nCommands:\s*\r?\n/)[1];
  return !!commands?.split(/\r?\n\s*Options:/)[0]?.split(/\r?\n/).some(line=>/^\s{2,}models\s+List (?:available )?models\b/i.test(line));
}
function grokNamedEfforts(help:string):readonly Effort[]{
  const block=help.split(/\r?\n/),start=block.findIndex(line=>/^(?:-[a-zA-Z],\s+)?--effort(?:\s|$)/.test(line.trimStart()));
  if(start<0)return [];
  let text=block[start]!;
  for(let i=start+1;i<Math.min(block.length,start+8);i++){
    const line=block[i]!;
    if(!/^\s{4,}/.test(line)||/^\s*(?:-[a-zA-Z],\s+)?--[a-zA-Z]/.test(line))break;
    text+=" "+line;
  }
  return (["low","medium","high","xhigh","max"] as const).filter(level=>new RegExp("\\b"+level+"\\b").test(text));
}

/** Only data tokens from actual catalogue rows, no raw metadata or account details. */
export function parseGrokModels(output:string):string[]{
  const ids=new Set<string>(),duplicates=new Set<string>();
  for(const line of output.split(/\r?\n/)){
    const match=line.match(/^\s*[-*]\s+(grok-[A-Za-z0-9][A-Za-z0-9._-]{0,94})(?:\s|$)/);
    if(!match)continue;
    const id=match[1]!;
    if(ids.has(id))duplicates.add(id);else ids.add(id);
    if(ids.size>250)return [];
  }
  return [...ids].filter(id=>!duplicates.has(id));
}

type Listing={key:string;models:string[];efforts:readonly Effort[];at:number};
let listed:Listing|undefined;
const listingInFlight=new Map<string,Promise<Listing|undefined>>();
/** Never probe compatibility here. A still-current explicit help observation is
 * a prerequisite, and only the exact declared read-only models command is run.
 * Revalidate the same binary and positive evidence once it returns. */
export async function listedGrokModels(path:string,refresh=false):Promise<Listing|undefined>{
  const evidence=await cachedGrok(path);
  if(evidence?.status!=="compatible"||!evidence.modelCatalog)return;
  const key=evidence.identity.key,age=listed?performance.now()-listed.at:Infinity;
  if(!refresh&&listed?.key===key&&age>=0&&age<GROK_COMPATIBILITY_TTL_MS)return listed;
  let operation=refresh?undefined:listingInFlight.get(key);
  if(!operation){
    operation=(async()=>{
      const output=await metadataCommand(evidence.identity.executable,"grok-models");
      const current=await cachedGrok(path);
      if(!output||current?.status!=="compatible"||!current.modelCatalog||current.identity.key!==key){if(listed?.key===key)listed=undefined;return;}
      const result={key,models:parseGrokModels(output.stdout),efforts:current.namedEfforts,at:performance.now()};
      listed=result;return result;
    })();
    if(!refresh)listingInFlight.set(key,operation);
  }
  try{return await operation;}finally{if(listingInFlight.get(key)===operation)listingInFlight.delete(key);}
}
