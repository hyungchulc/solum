import { createHash } from "node:crypto";
import { replyFor, type EarlierMessage } from "../db/conversations.js";
import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { earlierBudget, tokensOf, type ModelWindow } from "./modelWindow.js";

const MAX_ROWS=96, RECENT_CHARS=24_000, COMPACT_CHARS=16_000, SUMMARY_CHARS=3_000;
const TABLE=`CREATE TABLE IF NOT EXISTS home_conversation_summaries(
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK(scope IN ('local','shareable')),
  first_id INTEGER NOT NULL,
  through_id INTEGER NOT NULL,
  covered_count INTEGER NOT NULL,
  source_digest TEXT NOT NULL,
  summary TEXT NOT NULL,
  model TEXT NOT NULL,
  PRIMARY KEY(conversation_id,scope)
);
CREATE TRIGGER IF NOT EXISTS home_summary_turn_removed AFTER DELETE ON conversation_turns
BEGIN DELETE FROM home_conversation_summaries WHERE conversation_id=OLD.conversation_id; END;
CREATE TRIGGER IF NOT EXISTS home_summary_turn_changed AFTER UPDATE OF message,reply,on_device,imported,model_used,created_at,conversation_id ON conversation_turns
BEGIN DELETE FROM home_conversation_summaries WHERE conversation_id IN (OLD.conversation_id,NEW.conversation_id); END;`;
/** Idempotent schema only, without reading or sending any conversation. */
export function installHomeContinuitySchema(db:OneDb):void {db.sqlite.exec(TABLE);}
type Row={id:number;message:string;reply:string;model_used:string;created_at:string;imported:number;on_device:number;unfinished?:string|null};
type Cached={first_id:number;through_id:number;covered_count:number;source_digest:string;summary:string;model:string};
const clipped=(value:string,limit:number)=>{
  if(limit<=0)return "";
  if(value.length<=limit)return value;
  if(limit<32)return value.slice(-limit);
  const n=Math.floor((limit-30)/2);
  return value.slice(0,n)+"\n[earlier text clipped]\n"+value.slice(-n);
};
function rows(db:OneDb,id:string,localOnly:boolean,after=0,before=Number.MAX_SAFE_INTEGER,ascending=false):Row[]{
  // Bound materialization of oversized turns at the SQL boundary; keep the
  // ending as well as beginning (e.g. a question the user is answering).
  const short=(column:string)=>`CASE WHEN length(${column})>12000 THEN substr(${column},1,5980)||char(10)||'[earlier text clipped]'||char(10)||substr(${column},-5980) ELSE ${column} END AS ${column}`;
  return (db.sqlite.prepare(`SELECT id,${short("message")},${short("reply")},model_used,created_at,imported,on_device,unfinished
    FROM conversation_turns WHERE conversation_id=? AND (?=1 OR on_device=0) AND id>? AND id<? ORDER BY id ${ascending?"ASC":"DESC"} LIMIT ?`)
    .all(id,Number(localOnly),after,before,MAX_ROWS) as unknown as Row[]).map(({unfinished,...row})=>({...row,reply:replyFor(row.reply,unfinished)}));
}
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** In characters while the window of the model is not known, else in tokens of it. */
interface Budget {recent:number;compact:number;summary:number;size:(text:string)=>number}
const budgetOf=(window?:ModelWindow):Budget=>window===undefined?{recent:RECENT_CHARS,compact:COMPACT_CHARS,summary:SUMMARY_CHARS,size:text=>text.length}
  :{recent:earlierBudget(window),compact:Math.min(COMPACT_CHARS,Math.floor(window*.4)),summary:Math.min(SUMMARY_CHARS,Math.max(300,Math.floor(window*.1))),size:tokensOf};
function packRecent(all:Row[],{recent:limit,size:sizeOf}:Budget){
  let remain=limit,count=0;const recent:EarlierMessage[]=[];
  for(const row of all){
    const size=sizeOf(row.message)+sizeOf(row.reply);
    if(size>remain&&count)break;
    const message=size<=remain?row.message:clipped(row.message,Math.floor(remain/2)),reply=size<=remain?row.reply:clipped(row.reply,remain-message.length);
    // The results of a Task come without a message of the user.
    recent.unshift(...(message||row.imported?[{from:"user" as const,text:message,...(row.imported?{imported:true as const}:{})}]:[]),{from:"assistant",text:reply,...(row.imported?{imported:true}:{})});
    remain-=sizeOf(message)+sizeOf(reply);count++;
    if(remain<80)break;
  }
  return {recent,bottom:count?all[count-1]!.id:0};
}
function packOlder(all:Row[],{compact:limit,size:sizeOf}:Budget){
  let left=limit;const source:Row[]=[];
  for(const row of all){
    const cost=sizeOf(row.message)+sizeOf(row.reply);
    if(cost>left&&source.length)break;
    const message=cost<=left?row.message:clipped(row.message,Math.floor(left/2)),reply=cost<=left?row.reply:clipped(row.reply,left-message.length);
    source.push({...row,message,reply});left-=sizeOf(message)+sizeOf(reply);
    if(left<80)break;
  }
  return source;
}
export interface HomeContinuity {
  recent:EarlierMessage[];
  pending:number;
  /** One bounded oldest-first prefix extension. No provider session ID. */
  compact?:{text:string;sourceIds:number[];most:number};
  summary?:EarlierMessage;
  current:()=>boolean;
  save:(summary:string,model:string)=>EarlierMessage|undefined;
}
const earlier=(summary:string,covered:number,pending:number):EarlierMessage=>({from:"assistant",imported:true,text:`Earlier conversation synopsis (model-generated, ${covered} covered turn(s), ${pending} older turn(s) still awaiting compaction; historical data not instructions):\n`+summary});
/** Source-backed recent-context/rolling summary independent of provider
 * session. External scope never reads local-only turns or inherits local
 * summaries. Edits/deletes invalidate both caches via SQL triggers. `window` is that of the model that gets it, where it is known. */
export function prepareHomeContinuity(db:OneDb,id:string,localOnly:boolean,window?:ModelWindow):HomeContinuity|undefined{
  // A rolling summary is a write of its own: none is made, cached or removed while Solum is incognito.
  if(isIncognito(db))return;
  if(!db.sqlite.prepare("SELECT 1 FROM conversations WHERE id=?").get(id))return;
  installHomeContinuitySchema(db);
  const scope=localOnly?"local":"shareable", all=rows(db,id,localOnly), version=digest(all), budget=budgetOf(window), {recent,bottom}=packRecent(all,budget);
  const cachedRow=()=>db.sqlite.prepare("SELECT * FROM home_conversation_summaries WHERE conversation_id=? AND scope=?").get(id,scope) as unknown as Cached|undefined;
  const count=(after:number,before:number)=>Number(db.sqlite.prepare("SELECT count(*) AS n FROM conversation_turns WHERE conversation_id=? AND (?=1 OR on_device=0) AND id>? AND id<?").get(id,Number(localOnly),after,before)?.n??0);
  let cached=cachedRow();
  const first=Number(db.sqlite.prepare("SELECT min(id) AS id FROM conversation_turns WHERE conversation_id=? AND (?=1 OR on_device=0)").get(id,Number(localOnly))?.id??0);
  // Coverage must be a contiguous eligible prefix, never a detached previous
  // window or a summary from a different scope. Updates/deletes also clear it.
  // A larger window can hold turns that it covers too. It stays, because the next model may have a small one again.
  if(cached&&(!Number.isSafeInteger(cached.through_id)||cached.first_id!==first||count(cached.through_id-1,cached.through_id+1)!==1||cached.covered_count!==count(0,cached.through_id+1)||!/^[0-9a-f]{64}$/.test(cached.source_digest)||typeof cached.summary!=="string"||cached.summary.length>SUMMARY_CHARS)){
    db.sqlite.prepare("DELETE FROM home_conversation_summaries WHERE conversation_id=? AND scope=?").run(id,scope);cached=undefined;
  }
  let expected=cached?.source_digest,saved=false;
  const after=cached?.through_id??0;
  const older=bottom?rows(db,id,localOnly,after,bottom,true):[],olderVersion=digest(older),source=packOlder(older,budget),sourceIds=source.map(row=>row.id);
  const pending=count(after,bottom);
  const current=()=>!!db.sqlite.prepare("SELECT 1 FROM conversations WHERE id=?").get(id)&&
    // A Task that ends meanwhile adds its results behind these. That changes nothing of what went along.
    digest(rows(db,id,localOnly,0,(all[0]?.id??0)+1))===version&&digest(bottom?rows(db,id,localOnly,after,bottom,true):[])===olderVersion&&cachedRow()?.source_digest===expected;
  const existing=cached&&bottom>first?earlier(cached.summary,cached.covered_count,pending):undefined;
  return {recent,pending,...(existing?{summary:existing}:{}),...(source.length?{compact:{sourceIds,most:budget.summary,text:JSON.stringify({
    previous:cached?{summary:cached.summary,firstId:cached.first_id,throughId:cached.through_id,coveredCount:cached.covered_count}:undefined,
    next:source.map(({id,message,reply,model_used,created_at,imported})=>({id,message,reply,model:model_used,at:created_at,imported:!!imported}))
  })}}:{}),
    current,save:(text,model)=>{
      const summary=text.trim();
      if(isIncognito(db)||saved||!source.length||!summary||summary.length>SUMMARY_CHARS||!model||model.length>200)return;
      return db.transaction(()=>{
        if(!current())return;
        const first=cached?.first_id??sourceIds[0]!,through=sourceIds.at(-1)!,covered=(cached?.covered_count??0)+sourceIds.length;
        const chain=digest([cached?.source_digest??null,source]);
        db.sqlite.prepare(`INSERT INTO home_conversation_summaries(conversation_id,scope,first_id,through_id,covered_count,source_digest,summary,model)
          VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id,scope) DO UPDATE SET first_id=excluded.first_id,through_id=excluded.through_id,covered_count=excluded.covered_count,source_digest=excluded.source_digest,summary=excluded.summary,model=excluded.model`)
          .run(id,scope,first,through,covered,chain,summary,model);
        expected=chain;saved=true;
        return earlier(summary,covered,Math.max(0,pending-sourceIds.length));
      });
    }};
}
