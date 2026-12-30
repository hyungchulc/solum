import type { MemoryHub } from "../memory/memoryHub.js";
import { isPluginKind } from "../memory/memoryHub.js";
import type { MemoryInUse } from "../profiles/profileInUse.js";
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
  revision:string;
  citations:MemoryCitation[];
  /** Cheap registration guard for final dispatch (incl switch away/back). */
  current:()=>boolean;
  /** Bounded local context around one exact source already returned by this snapshot. */
  readSource:(source:MemoryCitation)=>Promise<{startLine:number;endLine:number;text:string}|undefined>;
}

/** Only one registered adapter, no discovery/fan-out. Automatic Home retrieval
 * uses lexical search, not a new model or embedding service. Custom code is
 * called only when the caller has established active plugin trust. With `under`
 * it reads what a project profile allows: another memory, only a folder of one,
 * or the way of searching that it sets, and never more than the active one. */
export async function snapshotChatMemory(hub:MemoryHub,message:string,allowPlugin:()=>boolean,layer?:MemoryLayer,under?:MemoryInUse):Promise<ChatMemorySnapshot|undefined> {
  const scoped=!!under&&(under.kind!==undefined||under.folder!==undefined);
  let system=hub.activeKind,within:string|undefined;
  if(scoped){const scope=await hub.scopeFor(under!);system=scope.kind;within=scope.within;}
  const instance=hub.instance(system),changes=hub.changes;
  if(!validSystem(system)||!validInstance(instance)||hub.unavailableDir(system)||isPluginKind(system)&&!allowPlugin())return;
  const adapter=scoped?hub.getAdapter(system):hub.active;
  const current=()=>(scoped?hub.kinds.includes(system):hub.activeKind===system)&&hub.instance(system)===instance&&hub.changes===changes&&!hub.unavailableDir(system)&&(!isPluginKind(system)||allowPlugin());
  const ensure=()=>{if(!current())throw new ChatMemoryChanged()};
  const before=await adapter.status();
  ensure();
  if(before.unavailableDir||before.problem||before.kind!==system||!clean(before.currentRevision,256))return;
  const found=under?await hub.searchScoped(system,message,{limit:MAX_HITS,...(within!==undefined&&{within}),...(layer&&{layer})},under.mode):await adapter.search(message,{limit:MAX_HITS,...(layer&&{layer})});
  ensure();
  const after=await adapter.status();
  ensure();
  if(after.currentRevision!==before.currentRevision||after.unavailableDir||after.problem||after.kind!==system)throw new ChatMemoryChanged();
  const hits:MemorySearchHit[]=[],citations:MemoryCitation[]=[];
  for(const hit of found.slice(0,MAX_HITS)){
    // Do not silently relabel a hit from an unexpected system.
    if(hit.system!==system||layer&&hit.layer!==layer||within!==undefined&&!hit.path.startsWith(`${within}/`)||typeof hit.excerpt!=="string"||!hit.excerpt.trim())continue;
    const source=validCitation({system,instance,path:hit.path,line:hit.line,title:hit.title});
    if(!source)continue;
    hits.push(hit);citations.push(source);
  }
  const readSource:ChatMemorySnapshot["readSource"]=async source=>{
    // The model may refer only to a returned citation, never choose a path.
    if(!citations.some(c=>c.path===source.path&&c.line===source.line&&c.instance===source.instance&&c.system===source.system&&c.title===source.title))return;
    const check=async()=>{ensure();const status=await adapter.status();ensure();if(status.kind!==system||status.problem||status.unavailableDir||status.currentRevision!==before.currentRevision)throw new ChatMemoryChanged();};
    await check();
    const startLine=Math.max(1,source.line-3),requestedEnd=Math.min(Number.MAX_SAFE_INTEGER,source.line+9);
    const page=await adapter.read(source.path,startLine,requestedEnd).catch(error=>{
      if((error as NodeJS.ErrnoException).code==="ENOENT")throw new ChatMemoryChanged();
      throw error;
    });
    await check();
    if(page.path!==source.path||page.revision!==before.currentRevision||!Number.isSafeInteger(page.totalLines)||page.totalLines<source.line||typeof page.content!=="string")throw new ChatMemoryChanged();
    const text=page.content.split(/\r?\n/).slice(0,requestedEnd-startLine+1).join("\n").slice(0,2400).replace(/[\uD800-\uDBFF]$/g,"");
    return {startLine,endLine:Math.min(requestedEnd,page.totalLines),text};
  };
  return {hits,revision:before.currentRevision,citations,current,readSource};
}
