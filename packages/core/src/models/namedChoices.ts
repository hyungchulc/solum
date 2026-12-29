import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Effort, ModelProviderInfo } from "../types.js";

const SLUG=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const CLAUDE_ALIASES=["haiku","sonnet","opus"] as const;
const EFFORTS:readonly Effort[]=["low","medium","high","xhigh","max"];
const MAX_BYTES=4*1024*1024;
export type NamedChoice={provider:"claude"|"codex";model:string;serviceTier?:"fast";efforts?:readonly Effort[];label?:string};
export function namedChoice(id:string):NamedChoice|undefined {
  const [provider,model,mode,...other]=id.split("/");
  if(other.length||!model||!SLUG.test(model))return;
  if(provider==="claude"&&mode===undefined&&CLAUDE_ALIASES.some(alias=>alias===model))return {provider,model};
  if(provider==="codex"&&(mode===undefined||mode==="fast"))return {provider,model,...(mode&&{serviceTier:"fast" as const})};
}
export const providerOfChoice=(id:string)=>namedChoice(id)?.provider??id;

/** Bounded noncredential catalog only: never read config.toml, auth.json or custom model/provider paths. */
export async function codexCatalog(home=process.env.CODEX_HOME||join(homedir(),".codex")):Promise<NamedChoice[]> {
  let file:Awaited<ReturnType<typeof open>>|undefined;
  try {
    file=await open(join(home,"models_cache.json"),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const identity=await file.stat();
    if(!identity.isFile()||identity.size<=0||identity.size>MAX_BYTES)return [];
    const buffer=Buffer.alloc(identity.size+1);
    const {bytesRead}=await file.read(buffer,0,buffer.length,0);
    if(bytesRead!==identity.size)return [];
    return parseCodexCatalog(JSON.parse(buffer.subarray(0,bytesRead).toString("utf8")));
  }catch{return [];}finally{await file?.close().catch(()=>{});}
}
export function parseCodexCatalog(raw:unknown):NamedChoice[]{
  if(!raw||typeof raw!=="object"||!Array.isArray((raw as {models?:unknown}).models))return [];
  const entries=(raw as {models:unknown[]}).models;
  if(entries.length>500)return [];
  const priority=(value:unknown)=>value&&typeof value==="object"&&Number.isFinite((value as {priority?:number}).priority)?(value as {priority:number}).priority:9999;
  const parsed:NamedChoice[]=[];
  const seen=new Set<string>(), duplicates=new Set<string>();
  for(const value of [...entries].sort((a,b)=>priority(a)-priority(b))){
    if(!value||typeof value!=="object")continue;
    const {slug,visibility,supported_reasoning_levels,service_tiers,display_name}=value as Record<string,unknown>;
    if(typeof slug!=="string"||!SLUG.test(slug)||visibility!=="list")continue;
    if(seen.has(slug)){duplicates.add(slug);continue;}
    seen.add(slug);
    const levels=Array.isArray(supported_reasoning_levels)?supported_reasoning_levels.map(level=>typeof level==="object"&&level? (level as {effort?:unknown}).effort:level):[];
    const efforts=EFFORTS.filter(level=>levels.includes(level));
    const label=typeof display_name==="string"&&/^[A-Za-z0-9][A-Za-z0-9 ._()+:-]{0,99}$/.test(display_name)?display_name:undefined;
    const named={provider:"codex",model:slug,efforts,...(label&&{label})} as const;
    parsed.push(named);
    if(Array.isArray(service_tiers)&&service_tiers.some(tier=>tier&&typeof tier==="object"&&["fast","priority"].includes((tier as {id?:string}).id??"")))parsed.push({...named,serviceTier:"fast"});
  }
  return parsed.filter(row=>!duplicates.has(row.model));
}
export async function namedModelRows(models:ModelProviderInfo[]):Promise<ModelProviderInfo[]>{
  const rows:ModelProviderInfo[]=[];
  for(const provider of models.filter(model=>model.available&&model.takesModel)){
    const choices:NamedChoice[]=provider.id==="claude"?CLAUDE_ALIASES.map(model=>({provider:"claude" as const,model,efforts:provider.efforts})):provider.id==="codex"?await codexCatalog():[];
    for(const {label,...choice} of choices)rows.push({...provider,...choice,id:[choice.provider,choice.model,choice.serviceTier].filter(Boolean).join("/"),name:choice.provider==="claude"?`Claude ${choice.model[0]!.toUpperCase()+choice.model.slice(1)}`:`${label??choice.model} (Codex)${choice.serviceTier?" · Fast":""}`,note:choice.serviceTier?"Fast may consume more subscription usage or billed credits.":"Explicit model selection; account access is verified by the CLI on send."});
  }
  return rows;
}
