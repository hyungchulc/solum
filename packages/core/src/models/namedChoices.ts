import { homedir } from "node:os";
import { join } from "node:path";
import type { Effort, ModelProviderInfo } from "../types.js";
import { openPlain, READ_NOW } from "../openPlain.js";
import {accountChangedAt,accountIn,withoutAccount} from "./accountIds.js";
import {accountHome,atAccount} from "./aiAccounts.js";
import { chosenProgram } from "./programChoice.js";
import {catalogIdentity,findExecutable,metadataCommand,type CatalogIdentity} from "./catalogProcess.js";
import { listedGrokModels } from "./grokCompatibility.js";
import { discoverCodexSearch } from "./codexSearch.js";

const SLUG=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const CLAUDE_ALIASES=["fable","opus","sonnet","haiku"] as const;
const EFFORTS:readonly Effort[]=["low","medium","high","xhigh","max"];
const MAX_BYTES=4*1024*1024;
export type NamedChoice={provider:"claude"|"codex"|"agy"|"grok"|"cursor-agent";model:string;serviceTier?:"fast";efforts?:readonly Effort[];label?:string};
export function namedChoice(id:string):NamedChoice|undefined {
  const [provider,model,mode,...other]=withoutAccount(id).split("/");
  if(other.length||!model||!SLUG.test(model))return;
  if(provider==="claude"&&mode===undefined&&CLAUDE_ALIASES.some(alias=>alias===model))return {provider,model};
  if(provider==="agy"&&mode===undefined)return {provider,model};
  if((provider==="grok"||provider==="cursor-agent")&&mode===undefined&&/^grok-[A-Za-z0-9]/.test(model))return {provider,model};
  if(provider==="codex"&&(mode===undefined||mode==="fast"))return {provider,model,...(mode&&{serviceTier:"fast" as const})};
}
export const providerOfChoice=(id:string)=>namedChoice(id)?.provider??withoutAccount(id);
/** What limits, usage and the sent log are counted for: the program with the login of this computer ("claude"), or one account ("claude@1a2b3c4d"). */
export const ledgerOf=(id:string)=>{const found=accountIn(id);return found&&accountHome(id)?`${found.program}@${found.account}`:providerOfChoice(id);};

/** Bounded noncredential catalog only: never read config.toml, auth.json or custom model/provider paths. */
async function codexCache(home=process.env.CODEX_HOME||join(homedir(),".codex")):Promise<unknown> {
  let file:Awaited<ReturnType<typeof openPlain>>|undefined;
  try {
    file=await openPlain(join(home,"models_cache.json"),READ_NOW);
    const identity=await file.stat();
    if(!identity.isFile()||identity.size<=0||identity.size>MAX_BYTES)return;
    const buffer=Buffer.alloc(identity.size+1);
    const {bytesRead}=await file.read(buffer,0,buffer.length,0);
    if(bytesRead!==identity.size)return;
    return JSON.parse(buffer.subarray(0,bytesRead).toString("utf8"));
  }catch{return;}finally{await file?.close().catch(()=>{});}
}
export const codexCatalog=async(home?:string):Promise<NamedChoice[]>=>parseCodexCatalog(await codexCache(home));
/** How many tokens Codex itself lets a model take, by the same file. Undefined when it names none, or more than one. */
export async function codexWindow(model:string,home?:string):Promise<number|undefined>{
  const {models}=(await codexCache(home)??{}) as {models?:unknown},rows=(Array.isArray(models)&&models.length<=500?models:[]).filter(row=>row?.slug===model);
  const {context_window:most,effective_context_window_percent:share=100}=rows.length===1?rows[0]:{} as Record<string,unknown>;
  if(!Number.isSafeInteger(most)||most<1000||most>100_000_000)return;
  return typeof share==="number"&&share>0&&share<=100?Math.floor(most*share/100):most;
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
/** Help's own declaration only, not arbitrary examples or error prose. */
function optionBlock(help:string,option:string):string|undefined{
  const lines=help.split(/\r?\n/);
  const declaration=(line:string)=>line.trimStart().match(/^(?:-[a-zA-Z],\s+)?(--[a-zA-Z0-9-]+)(?:\s|$)/)?.[1];
  const start=lines.findIndex(line=>declaration(line)===option);
  if(start<0)return;
  const block=[lines[start]!];
  for(let i=start+1;i<Math.min(lines.length,start+12);i++){
    const line=lines[i]!;
    if(!line.trim()||declaration(line)||!/^\s{4,}/.test(line))break;
    block.push(line);
  }
  return block.join(" ");
}
export function parseClaudeHelp(help:string):NamedChoice[]{
  const model=optionBlock(help,"--model"),thinking=optionBlock(help,"--effort")??"";
  if(!model||!model.toLowerCase().includes("alias"))return [];
  const efforts=EFFORTS.filter(level=>new RegExp("\\b"+level+"\\b").test(thinking));
  return CLAUDE_ALIASES.filter(alias=>new RegExp("['\"\x60]"+alias+"['\"\x60]").test(model))
    .map(model=>({provider:"claude",model,efforts,label:"Claude "+model[0]!.toUpperCase()+model.slice(1)+" (latest)"}));
}
export function agyCatalogSupported(help:string):boolean{
  return !!optionBlock(help,"--model")&&help.split(/\r?\n/).some(line=>/^\s{2,}models\s+List (?:available )?models\b/i.test(line));
}
/** Actual AGY rows carry the reasoning level inside some model IDs. Preserve
 * the exact listed ID/description, never invent a family or another effort. */
export function parseAgyModels(output:string):NamedChoice[]{
  const parsed:NamedChoice[]=[],seen=new Set<string>(),duplicates=new Set<string>();
  for(const line of output.split(/\r?\n/)){
    const [id,label,...rest]=line.split("\t");
    if(rest.length||!id||!label||!SLUG.test(id.trim()))continue;
    const model=id.trim(),name=label.trim();
    if(!name||name.length>120||!/^[-\p{L}\p{N} ._()+:,&/]+$/u.test(name))continue;
    if(seen.has(model)){duplicates.add(model);continue;}
    seen.add(model);parsed.push({provider:"agy",model,label:name,efforts:[]});
    if(parsed.length>250)return [];
  }
  return parsed.filter(row=>!duplicates.has(row.model));
}
type MetadataProvider="claude"|"agy";
type CatalogObservation={identity:CatalogIdentity;rows:NamedChoice[];at:number;scope:string};
const scopeOf = (provider: MetadataProvider) => JSON.stringify([chosenProgram(provider), process.env.PATH, accountChangedAt(provider)]);
const observations=new Map<MetadataProvider,CatalogObservation>();
const inFlight=new Map<string,Promise<CatalogObservation|undefined>>();
const CATALOG_TTL=5*60_000;
const seenCatalog = (provider: MetadataProvider) => { const seen = observations.get(provider); return seen?.scope === scopeOf(provider) ? seen : undefined; };
/** For a choice: what was listed last, while the list is read again beside it. Only the first one is waited for. */
export async function knownAgyCatalog(): Promise<readonly NamedChoice[]> {
  const fresh = providerCatalog("agy", true), seen = seenCatalog("agy");
  if (!seen) return fresh;
  fresh.catch(() => {});
  return seen.rows;
}
/** Synchronous previews can use a recent observation, never the stale picker
 * fallback. Execution still verifies the selected program and listed ID. */
export function recentAgyCatalog(): readonly NamedChoice[] {
  const cached = seenCatalog("agy");
  if (!cached) return [];
  const age = performance.now() - cached.at;
  return age >= 0 && age < CATALOG_TTL ? cached.rows : [];
}
async function observedCatalog(provider:MetadataProvider,path:string):Promise<CatalogObservation|undefined>{
  const scope=scopeOf(provider),identity=await catalogIdentity(path);
  if(!identity)return;
  const cached=observations.get(provider),age=cached?performance.now()-cached.at:Infinity;
  if(cached?.scope===scope&&cached.identity.key===identity.key&&age>=0&&age<CATALOG_TTL)return cached;
  const key=provider+":"+scope+":"+identity.key,existing=inFlight.get(key);
  if(existing)return existing;
  const promise=(async()=>{
    const help=await metadataCommand(path,provider==="claude"?"claude-help":"agy-help");
    if(!help||(await catalogIdentity(path))?.key!==identity.key)return;
    const text=help.stdout+"\n"+help.stderr;
    let rows:NamedChoice[];
    if(provider==="claude")rows=parseClaudeHelp(text);
    else if(agyCatalogSupported(text)){
      const listing=await metadataCommand(path,"agy-models");
      if (!listing) return;
      rows=parseAgyModels(listing.stdout);
    }else rows=[];
    if((await catalogIdentity(path))?.key!==identity.key)return;
    if (scope !== scopeOf(provider)) return;
    const observed={identity,rows,at:performance.now(),scope};
    observations.set(provider,observed);return observed;
  })();
  inFlight.set(key,promise);
  try{return await promise;}finally{if(inFlight.get(key)===promise)inFlight.delete(key);}
}
// Display history belongs to one open workspace. Sending and explicit
// verification never consult it, even when sharing an in-flight probe.
type DisplayCatalog = { observed: CatalogObservation; account: string; failures: number; retryAt: number };
const displayed = new WeakMap<object, Map<MetadataProvider, DisplayCatalog>>();

async function catalogForDisplay(scope: object, provider: MetadataProvider, path: string | undefined, at: string) {
  let history = displayed.get(scope);
  if (!history) displayed.set(scope, history = new Map());
  const account = JSON.stringify([at, accountChangedAt(at)]);
  const previous = history.get(provider);
  if (!path) {
    history.delete(provider);
    return [];
  }
  const sameProgram = async () => previous && previous.account === account
    && (await catalogIdentity(path))?.key === previous.observed.identity.key;
  if (previous && performance.now() < previous.retryAt && await sameProgram()) return previous.observed.rows;
  const observed = await observedCatalog(provider, path);
  if (observed) {
    history.set(provider, { observed, account, failures: 0, retryAt: 0 });
    return observed.rows;
  }
  if (previous && previous.failures < 2 && await sameProgram()) {
    previous.failures++;
    previous.retryAt = performance.now() + CATALOG_TTL;
    return previous.observed.rows;
  }
  history.delete(provider);
  return [];
}

export async function providerCatalog(provider:NamedChoice["provider"],includeAccountCatalogs=false,at=atAccount(provider),displayScope?:object):Promise<NamedChoice[]>{
  // Each account has a list of its own.
  if(provider==="codex")return codexCatalog(accountHome(at));
  if(provider!=="claude"&&!includeAccountCatalogs)return [];
  const path=await findExecutable(provider);
  if (provider === "grok" || provider === "cursor-agent") {
    if (accountIn(at) && accountIn(at)?.program !== provider) return [];
    const listing = path && await listedGrokModels(path, provider, accountHome(at), accountChangedAt(ledgerOf(at)));
    return listing ? listing.models.map(model => ({ provider, model, efforts: listing.efforts })) : [];
  }
  if (displayScope) return catalogForDisplay(displayScope, provider, path, at);
  return path?(await observedCatalog(provider,path))?.rows??[]:[];
}
/** Reconfirm the metadata identity/row before starting an explicit named CLI
 * request. Executable replacement or missing advertised option fails closed. */
export async function verifyMetadataChoice(provider:MetadataProvider,path:string,model:string):Promise<CatalogIdentity|undefined>{
  const observed=await observedCatalog(provider,path);
  return observed?.rows.some(row=>row.model===model)?observed.identity:undefined;
}
export async function namedModelRows(models:ModelProviderInfo[],{includeAccountCatalogs=false,includeCliCatalogs,at,displayScope}:{displayScope?:object;includeAccountCatalogs?:boolean;includeCliCatalogs?:boolean;/** Whose list, where that is another account than the one that is chosen. */at?:string}={}):Promise<ModelProviderInfo[]>{
  if (displayScope) {
    const history = displayed.get(displayScope);
    for (const provider of history?.keys() ?? []) {
      if (includeCliCatalogs===false || !models.some(model => model.id === provider && model.available)) history?.delete(provider);
    }
  }
  const groups=await Promise.all(models.filter(model=>model.available&&(model.takesModel||model.id==="agy"||model.id==="grok"||model.id==="cursor-agent")).map(async provider=>{
    if(!["claude","codex","agy","grok","cursor-agent"].includes(provider.id)||includeCliCatalogs===false&&provider.id!=="codex")return [];
    // Only an explicit post-Setup refresh may start Codex. Routing and draft validation use its local model list.
    if(provider.id==="codex"&&includeCliCatalogs===true)await discoverCodexSearch();
    const choices=await providerCatalog(provider.id as NamedChoice["provider"],includeAccountCatalogs,at&&withoutAccount(at).startsWith(provider.id)?at:undefined,displayScope);
    return choices.map(({label,...choice}):ModelProviderInfo=>({...provider,...choice,id:[choice.provider,choice.model,choice.serviceTier].filter(Boolean).join("/"),
      name:choice.provider!=="codex"?label??choice.model:`${label??choice.model} (Codex)${choice.serviceTier?" · Fast":""}`,
      note:choice.serviceTier?"Fast may consume more subscription usage or billed credits.":"Explicit model selection; account access is verified by the CLI on send."}));
  }));
  return groups.flat();
}
