import { createHash } from "node:crypto";
import type { MemoryHub } from "../memory/memoryHub.js";
import { isPluginKind } from "../memory/memoryHub.js";
import { validatePath } from "../memory/memoryForest.js";
import type { MemorySearchHit, MemorySystemKind, MemoryLayer } from "../types.js";

/** Logical in-memory source, never an OS file/URL. */
export interface MemoryCitation {
  system: MemorySystemKind;
  instance: string;
  path: string;
  line: number;
  title: string;
}
export interface ChatMemoryContext {
  /** Compared to the current adapter status when showing historic provenance. */
  revision: string;
  sources: MemoryCitation[];
}

const MAX_HITS = 5;
const clean = (value:unknown, max:number): value is string =>
  typeof value==="string" && value.length>0 && value.length<=max && !/[\x00-\x1f\x7f]/.test(value);
const validSystem = (value:unknown):value is MemorySystemKind =>
  value==="memory-forest" || value==="llm-wiki" || typeof value==="string"&&/^custom:[a-z0-9][a-z0-9-]{0,39}$/.test(value);
const validInstance = (value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function validCitation(input:unknown):MemoryCitation|undefined {
  if (!input || typeof input!=="object") return;
  const {system,instance,path,line,title}=input as Partial<MemoryCitation>;
  if(!validSystem(system)||!validInstance(instance)||!clean(path,1024)||!path.endsWith(".md")||!clean(title,512)
    ||typeof line!=="number"||!Number.isSafeInteger(line)||line<1) return;
  try{validatePath(path)}catch{return}
  return {system,instance,path,line,title};
}
/** Reject invalid legacy/corrupt metadata without inventing or exposing references. */
export function checkedChatMemoryContext(input:unknown):ChatMemoryContext|undefined {
  if(!input||typeof input!=="object")return;
  const {revision,sources}=input as Partial<ChatMemoryContext>;
  if(!clean(revision,256)||!Array.isArray(sources)||sources.length===0||sources.length>MAX_HITS)return;
  const checked=sources.map(validCitation);
  if(checked.some(source=>!source))return;
  const refs=checked as MemoryCitation[];
  if(refs.some(source=>source.instance!==refs[0]!.instance||source.system!==refs[0]!.system))return;
  return {revision,sources:refs};
}
export function decodeChatMemoryContext(value:unknown):ChatMemoryContext|undefined {
  try {
    if(typeof value!=="string"||value.length>16_384)return;
    return checkedChatMemoryContext(JSON.parse(value));
  } catch {return}
}

export class ChatMemoryChanged extends Error {
  constructor(){super("Memory changed while the answer was being prepared.")}
}
export interface ChatMemorySnapshot {
  hits:MemorySearchHit[];
  /** Of the memory before the search. A later one can have changed any page, so it says nothing about these. */
  revision:string;
  citations:MemoryCitation[];
  /** Cheap registration guard for final dispatch (incl switch away/back). */
  current:()=>boolean;
  /** Whether looking at whole pages costs little. A connected forest starts its program for each. */
  cheap:boolean;
  /** A mark of the page as it is now. It is another one after any change of its text, and undefined once the page is gone. */
  mark:(source:MemoryCitation)=>Promise<string|undefined>;
  /** The same source on its page as it is now: the search once more on this page alone, or the lines that stand there. Undefined once the page is gone. */
  again:(source:MemoryCitation,query:string)=>Promise<{hit:MemorySearchHit;citation:MemoryCitation}|undefined>;
  /** Bounded local context around one exact source already returned by this snapshot. Undefined once its page is gone. */
  readSource:(source:MemoryCitation)=>Promise<{startLine:number;endLine:number;text:string}|undefined>;
}
export interface ChatMemorySearch {
  layer?:MemoryLayer;
  /** How to search. Without it, by words alone. */
  search?:(query:string,options:{limit:number;layer?:MemoryLayer})=>Promise<MemorySearchHit[]>;
}
const BEFORE=3,AFTER=9,MAX_READ=2400;
const whole=(text:string)=>text.replace(/[\uD800-\uDBFF]$/,"");

/** Only one registered adapter, no discovery/fan-out. Custom code is called only
 * when the caller has established active plugin trust. Another memory or another
 * connection of it ends everything here; a page that changes meanwhile does not. */
export async function snapshotChatMemory(hub:MemoryHub,message:string,allowPlugin:()=>boolean,{layer,search}:ChatMemorySearch={}):Promise<ChatMemorySnapshot|undefined> {
  const system=hub.activeKind,instance=hub.instance(system),changes=hub.changes;
  if(!validSystem(system)||!validInstance(instance)||hub.unavailableDir(system)||isPluginKind(system)&&!allowPlugin())return;
  const adapter=hub.active;
  const current=()=>hub.activeKind===system&&hub.instance(system)===instance&&hub.changes===changes&&!hub.unavailableDir(system)&&(!isPluginKind(system)||allowPlugin());
  const ensure=()=>{if(!current())throw new ChatMemoryChanged()};
  /** Whatever comes back after the memory has become another one is of no use, an error too. */
  const held=async <T>(work:Promise<T>):Promise<T>=>{try{return await work}finally{ensure()}};
  const status=await held(adapter.status());
  if(status.unavailableDir||status.problem||status.kind!==system||!clean(status.currentRevision,256))return;
  const found=await held(search?search(message,{limit:MAX_HITS,...(layer&&{layer})}):adapter.search(message,{limit:MAX_HITS,...(layer&&{layer})}));
  const hits:MemorySearchHit[]=[],citations:MemoryCitation[]=[];
  for(const hit of found.slice(0,MAX_HITS)){
    // Do not silently relabel a hit from an unexpected system.
    if(hit.system!==system||layer&&hit.layer!==layer||typeof hit.excerpt!=="string"||!hit.excerpt.trim())continue;
    const source=validCitation({system,instance,path:hit.path,line:hit.line,title:hit.title});
    if(!source)continue;
    hits.push(hit);citations.push(source);
  }
  // The model may refer only to a returned citation, never choose a path. The line of one can have moved with its page.
  const known=(source:MemoryCitation)=>citations.some(c=>c.path===source.path&&c.instance===source.instance&&c.system===source.system);
  const page=async(source:MemoryCitation,...range:[number,number]|[])=>{
    if(!known(source))return;
    ensure();
    const got=await held(adapter.read(source.path,...range)).catch(error=>{
      if((error as NodeJS.ErrnoException).code==="ENOENT")return undefined;
      throw error;
    });
    if(got&&(got.path!==source.path||!Number.isSafeInteger(got.totalLines)||typeof got.content!=="string"))throw new Error("The memory returned another page than the one that was asked for.");
    return got;
  };
  const readSource:ChatMemorySnapshot["readSource"]=async source=>{
    const startLine=Math.max(1,source.line-BEFORE),requestedEnd=Math.min(Number.MAX_SAFE_INTEGER,source.line+AFTER),got=await page(source,startLine,requestedEnd);
    return got&&{startLine,endLine:Math.min(requestedEnd,got.totalLines),text:whole(got.content.split(/\r?\n/).slice(0,requestedEnd-startLine+1).join("\n").slice(0,MAX_READ))};
  };
  return {hits,revision:status.currentRevision,citations,current,readSource,cheap:!status.readOnly,
    mark:async source=>{const got=await page(source);return got&&createHash("sha256").update(got.content).digest("hex")},
    again:async(source,query)=>{
      const got=await page(source),old=hits[citations.findIndex(c=>c.path===source.path)];
      if(!got||!old)return;
      const [fresh]=await held(adapter.search(query,{limit:1,only:path=>path===source.path})).catch(error=>{ensure();return []as MemorySearchHit[]});
      if(fresh?.path===source.path&&fresh.excerpt.trim()){
        const citation=validCitation({system,instance,path:fresh.path,line:fresh.line,title:fresh.title});
        if(citation)return {hit:fresh,citation};
      }
      // Found by its meaning, or by words that are gone: the old text where it stands now, else what stands in its place.
      const lines=got.content.split(/\r?\n/),said=old.excerpt.split("\n")[0]!.trim(),there=lines.findIndex(line=>line.includes(said)),line=there<0?Math.min(source.line,Math.max(1,got.totalLines)):there+1;
      const excerpt=there<0?whole(lines.slice(Math.max(0,line-2),line+3).join("\n").trim().slice(0,600)):old.excerpt;
      if(!excerpt)return;
      const {date:_,dateOf:__,also:___,...rest}=old;
      return {hit:{...rest,line,excerpt},citation:{...source,line}};
    }};
}
