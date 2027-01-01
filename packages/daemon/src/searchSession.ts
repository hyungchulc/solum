import { createHash, randomUUID } from "node:crypto";
import { RecordSearch, checkedChatMemoryContext, type MemoryCitation, type RecordSearchFilters, type MemorySearchHit, type RecordSearchHit, type LocalSearchSnapshot } from "@solum/core";
import type { SolumContext } from "./app.js";
import { withMeaningRecords } from "./meaning.js";
import { HttpError, refuse } from "./refuse.js";


type Entry = {
  snapshot:LocalSearchSnapshot;
  expires:number;
  records:Map<string,string>;
  memoryChanges:number;
  memory?:{ changes:number; revision:string; pages:Map<string,string>; };
  saved?:ReturnType<RecordSearch["save"]>;
};
const MAX_SESSIONS=16, TTL=15*60_000, MAX_BYTES=512*1024, MAX_RECORDS=50, MAX_MEMORY=12;
const caches=new WeakMap<SolumContext,Map<string,Entry>>();
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const expired=()=>refuse(409,"What was found has changed since. Search again.");
function cache(ctx:SolumContext) {
  let map=caches.get(ctx);
  if(!map) { map=new Map(); caches.set(ctx,map); }
  for (const [id,entry] of map) if(entry.expires<=Date.now()||entry.snapshot.workspaceKey!==ctx.workspaceKey) map.delete(id);
  return map;
}
export function requireSearchWorkspace(ctx:SolumContext,key:unknown) {
  if(typeof key!=="string"||key!==ctx.workspaceKey) throw new HttpError(409,"The local search is for another workspace.");
}
function recordFingerprint(ctx:SolumContext, id:string) {
  const record=ctx.db.getRecord(id);
  return record ? digest(record) : undefined;
}
function aborted(signal:AbortSignal) { if(signal.aborted) throw new HttpError(409,"The local search was stopped."); }

/** No model turn, custom adapter invocation, saved history, or persisted content. The cache only lives in this daemon context. */
export async function createLocalSearch(ctx:SolumContext,query:string,filters:RecordSearchFilters,signal:AbortSignal,includeMemory=true):Promise<LocalSearchSnapshot> {
  if(query.length>1024 || (filters.app?.length??0)>256) throw new HttpError(400,"The local search is too long.");
  ctx.meaning.wake();
  aborted(signal);
  const hub=ctx.memoryHub, kind=hub.activeKind, instance=hub.instance(), changes=hub.changes;
  const workspaceKey=ctx.workspaceKey;
  const eligible=includeMemory&&!kind.startsWith("custom:")&&!hub.unavailableDir();
  const memory:LocalSearchSnapshot["memory"]={system:kind,instance,hits:[],skipped:!eligible};
  let proof:Entry["memory"];
  const rec=new RecordSearch(ctx.db);
  // Moments are a group of their own (#957): many that match the same word push no record out of what was found.
  const none={hits:[] as RecordSearchHit[]};
  const {captures:_noCaptures,...momentBase}=filters;
  const group=filters.type==="capture"
    ? {records:Promise.resolve(none),moments:rec.searchSoon(query,{...momentBase,type:"capture",limit:MAX_RECORDS})}
    : {records:rec.searchSoon(query,{...filters,captures:false,limit:MAX_RECORDS}),moments:filters.type?Promise.resolve(none):rec.searchSoon(query,{...momentBase,type:"capture",limit:MAX_RECORDS})};
  const tasks=await Promise.allSettled([
    group.records,
    eligible ? (async()=>{
      const adapter=hub.active;
      const status=await adapter.status();
      if(hub.changes!==changes||hub.instance()!==instance||status.problem||status.unavailableDir) throw expired();
      const hits=(await hub.search(query,{limit:MAX_MEMORY})).filter(hit=>hit.system===kind).slice(0,MAX_MEMORY);
      const pages=new Map<string,string>();
      // Page fingerprints protect against edits/deletion outside Solum that don't increment an adapter revision.
      for(const path of new Set(hits.map(hit=>hit.path))) {
        aborted(signal);
        pages.set(path,digest((await adapter.read(path)).content));
      }
      const after=await adapter.status();
      if(hub.changes!==changes||hub.instance()!==instance||status.currentRevision!==after.currentRevision||after.problem||after.unavailableDir) throw expired();
      proof={changes,revision:after.currentRevision,pages};
      return hits;
    })() : Promise.resolve([] as MemorySearchHit[]),
    group.moments,
  ]);
  aborted(signal);
  if(ctx.workspaceKey!==workspaceKey || hub.changes!==changes || hub.instance()!==instance) throw expired();
  const {hits:recordWords,indexing:recordIndexing}:Awaited<ReturnType<RecordSearch["searchSoon"]>>=tasks[0].status==="fulfilled"?tasks[0].value:{hits:[]};
  const {hits:momentWords,indexing:momentIndexing}:Awaited<ReturnType<RecordSearch["searchSoon"]>>=tasks[2].status==="fulfilled"?tasks[2].value:{hits:[]};
  const indexing=recordIndexing??momentIndexing;
  // Records and captures that only the meaning found, when the user turned the search by meaning on for them (#951): each stays in its own group (#957).
  const records=tasks[0].status==="fulfilled"?await withMeaningRecords(ctx,query,{...filters,captures:false},recordWords,MAX_RECORDS):recordWords;
  const moments=tasks[2].status==="fulfilled"?await withMeaningRecords(ctx,query,{...momentBase,type:"capture"},momentWords,MAX_RECORDS):momentWords;
  const fingerprints=new Map<string,string>();
  for(const hit of [...records,...moments]) {
    const fingerprint=recordFingerprint(ctx,hit.recordId);
    if(!fingerprint)throw expired();
    fingerprints.set(hit.recordId,fingerprint);
  }
  if(tasks[1].status==="fulfilled")memory.hits=tasks[1].value;
  else memory.problem=true;
  const failed=([0,2] as const).some(i=>tasks[i].status==="rejected");
  const meaningProblem=ctx.meaning.fallbackCode();
  const snapshot:LocalSearchSnapshot={
    sessionId:randomUUID(),workspaceKey,query,filters,records,moments,memory,
    ...(failed&&{recordProblem:true}),...(indexing&&{indexing}),...(meaningProblem&&{meaningProblem}),createdAt:new Date().toISOString(),
  };
  if(Buffer.byteLength(JSON.stringify(snapshot))>MAX_BYTES)throw new HttpError(409,"The local search has too many results to keep together.");
  const map=cache(ctx);
  while(map.size>=MAX_SESSIONS)map.delete(map.keys().next().value!);
  map.set(snapshot.sessionId,{snapshot,records:fingerprints,memory:proof,memoryChanges:changes,expires:Date.now()+TTL});
  return snapshot;
}

/** Synchronous last-mile guard; async revalidation additionally verifies exact memory pages before the tool/read. */
function entryCurrent(ctx:SolumContext,id:string,entry:Entry):boolean {
  try {
    const {snapshot,records,memory}=entry,hub=ctx.memoryHub;
    return cache(ctx).get(id)===entry && ctx.workspaceKey===snapshot.workspaceKey && hub.activeKind===snapshot.memory.system &&
      hub.instance()===snapshot.memory.instance && hub.changes===entry.memoryChanges &&
      (!memory || (!hub.activeKind.startsWith("custom:")&&!hub.unavailableDir())) &&
      [...records].every(([ref,hash])=>recordFingerprint(ctx,ref)===hash);
  } catch { return false; }
}

/** Never returns old private text if a result was removed/changed, backup restored, or active memory changed. */
async function validEntry(ctx:SolumContext,id:string,signal:AbortSignal):Promise<Entry> {
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))throw expired();
  const map=cache(ctx), entry=map.get(id);
  if(!entry)throw expired();
  const {snapshot,records,memory}=entry,hub=ctx.memoryHub;
  const current=()=>ctx.workspaceKey===snapshot.workspaceKey && hub.activeKind===snapshot.memory.system && hub.instance()===snapshot.memory.instance &&
    hub.changes===entry.memoryChanges;
  try {
    aborted(signal);
    if(!current())throw expired();
    if(memory) {
      if(hub.activeKind.startsWith("custom:")||hub.unavailableDir())throw expired();
      const adapter=hub.active;
      const status=await adapter.status();
      if(status.problem||status.unavailableDir||status.currentRevision!==memory.revision)throw expired();
      for(const [path,hash] of memory.pages) {
        aborted(signal); if(!current()||digest((await adapter.read(path)).content)!==hash)throw expired();
      }
      const after=await adapter.status();
      if(after.currentRevision!==memory.revision||after.problem||after.unavailableDir)throw expired();
    }
    aborted(signal);
    if(!current()||cache(ctx).get(id)!==entry)throw expired();
    for(const [ref,hash] of records)if(recordFingerprint(ctx,ref)!==hash)throw expired();
    entry.expires=Date.now()+TTL;
    return entry;
  } catch {
    map.delete(id);
    throw expired();
  }
}
export async function getLocalSearch(ctx:SolumContext,id:string,signal:AbortSignal) {
  return (await validEntry(ctx,id,signal)).snapshot;
}
/** An ephemeral, request-scoped local search attachment. It is not a prompt, tool authorization, or queue record. */
export interface VerifiedComposerSearch {
  snapshot:LocalSearchSnapshot;
  memoryRevision?:string;
  memoryCitations:MemoryCitation[];
  current:()=>boolean;
  /** Revalidates source hashes/revision, never reruns a query. Call at tool invocation/just before a dispatch using it. */
  revalidate:(signal:AbortSignal)=>Promise<LocalSearchSnapshot>;
}

/** A composer may attach an existing exact session only for the same effective query and current workspace. */
export async function resolveComposerSearch(ctx:SolumContext,id:string,message:string,signal:AbortSignal):Promise<VerifiedComposerSearch> {
  const entry=await validEntry(ctx,id,signal);
  if(entry.snapshot.query.trim()!==message.trim())throw new HttpError(409,"The lookup query changed. Remove its context or search again.");
  const current=()=>entryCurrent(ctx,id,entry);
  const revalidate=async(nextSignal:AbortSignal)=>{
    if(!current() || await validEntry(ctx,id,nextSignal)!==entry)throw expired();
    return structuredClone(entry.snapshot);
  };
  const memoryRevision=entry.memory?.revision, memoryCitations:MemoryCitation[]=[];
  if(memoryRevision && entry.snapshot.memory.instance) {
    const {memory}=entry.snapshot;
    for(const hit of memory.hits) {
      // Core validates logical path/system/instance/line/title; never relabel malformed sources.
      const checked=checkedChatMemoryContext({revision:memoryRevision,sources:[{
        system:hit.system,instance:memory.instance,path:hit.path,line:hit.line,title:hit.title,
      }]});
      if(checked)memoryCitations.push(checked.sources[0]!);
    }
  }
  return {snapshot:structuredClone(entry.snapshot),memoryRevision,memoryCitations,current,revalidate};
}

/** Only an explicit main-app search saves history; repeated reopens/folds never do. */
export async function rememberLocalSearch(ctx:SolumContext,id:string,signal:AbortSignal) {
  const entry=await validEntry(ctx,id,signal), {query,filters,records,moments}=entry.snapshot;
  entry.saved ??= new RecordSearch(ctx.db).save(query,filters,[...records,...moments??[]]);
  return {search:entry.saved};
}
