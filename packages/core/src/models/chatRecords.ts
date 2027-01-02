import { createHash } from "node:crypto";
import { Outages } from "../connectors/outages.js";
import { KEPT_BACK, withheldLines } from "../captions/withheld.js";
import type { OneDb } from "../db/oneDb.js";
import type { RecordSearchHit } from "../db/recordSearch.js";
import { summaryPlaces } from "../meetings/notes.js";
import { transcriptPlaces } from "../meetings/transcript.js";
import { taskResultsText } from "../scheduler/taskResults.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { getSettings, settingsToExclusionRules } from "../settings/settings.js";
import type { OneDbRecord, RecordType } from "../types.js";
import { passageOf } from "./recordAnswers.js";

const TYPES: readonly RecordType[] = ["task","event","note","project","artifact","capture","dashboard"];
/** What one answer can have been given. */
export const MAX_RECORD_SOURCES = 12;
const PASSAGE = 1200;
export interface PassageSize { limit?:number; onward?:boolean }
export interface ChatRecordCitation {
  recordId:string; type:RecordType; title:string; at:string; updatedAt:string; cited:boolean;
  /** The line of its text that the model got it for, counted from 1. */
  line?:number;
  /** Of a meeting: where that line is in the recording. */
  ms?:number;
}
export interface ChatRecordContext { sources:ChatRecordCitation[] }
const clean = (value:unknown,max:number):value is string=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const count = (value:unknown,least:number):value is number|undefined=>value===undefined||typeof value==="number"&&Number.isSafeInteger(value)&&value>=least;
export function checkedChatRecordContext(input:unknown):ChatRecordContext|undefined {
  if(!input||typeof input!=="object")return;
  const {sources}=input as Partial<ChatRecordContext>;
  if(!Array.isArray(sources)||!sources.length||sources.length>MAX_RECORD_SOURCES)return;
  const checked:ChatRecordCitation[]=[];
  for(const item of sources){
    if(!item||!clean(item.recordId,512)||!TYPES.includes(item.type)||!clean(item.title,512)||!clean(item.at,128)||!clean(item.updatedAt,128)||typeof item.cited!=="boolean"||!count(item.line,1)||!count(item.ms,0)
      // One long meeting can be a source for what was said at several times.
      ||checked.some(x=>x.recordId===item.recordId&&x.line===item.line))return;
    checked.push({recordId:item.recordId,type:item.type,title:item.title,at:item.at,updatedAt:item.updatedAt,cited:item.cited,...(item.line!==undefined&&{line:item.line}),...(item.ms!==undefined&&{ms:item.ms})});
  }
  return {sources:checked};
}
export function decodeChatRecordContext(value:unknown):ChatRecordContext|undefined {
  try {return typeof value==="string"&&value.length<=32_768?checkedChatRecordContext(JSON.parse(value)):undefined;} catch{return;}
}

const appOf=({properties}:Pick<OneDbRecord,"properties">,key:string)=>typeof properties[key]==="string"?properties[key] as string:undefined;
/**
 * Whether what the user excludes now lets a model have this. The writer of the captures asked the same, but by the rules of that day:
 * an app that was excluded since has older captures. Its title and text count too, as they do there.
 */
export function mayAnswerFrom(db:OneDb,record:Pick<OneDbRecord,"type"|"title"|"body"|"properties">,rules=settingsToExclusionRules(getSettings(db))):boolean {
  const appName=appOf(record,"appName"),bundleId=appOf(record,"bundleId"),url=appOf(record,"url"),site=url&&(URL.canParse(url)?new URL(url).host:url);
  if(record.type!=="capture"&&!appName&&!bundleId)return true;
  return evaluateIngestFilter({kind:"capture",appName,bundleId,site},rules).allowed&&(record.type!=="capture"||
    evaluateIngestFilter({kind:"capture",title:record.title},rules).allowed&&evaluateIngestFilter({kind:"notification",appName,bundleId,title:record.title,body:record.body},rules).allowed);
}

/** The lines around one, or from it on, as many as fit. A line that is too long for that alone is cut around the excerpt. */
function around(lines:readonly string[],line:number,excerpt:string,{limit=PASSAGE,onward=false}:PassageSize){
  let from=line-1,to=line-1,left=limit-lines[from]!.length;
  if(left<0)return {startLine:line,endLine:line,text:passageOf(lines[from]!,excerpt).slice(0,limit)};
  const fits=(next:string|undefined)=>next!==undefined&&next.length<left;
  for(;;){
    const down=fits(lines[to+1]);
    if(down)left-=lines[++to]!.length+1;
    const up=!onward&&fits(lines[from-1]);
    if(up)left-=lines[--from]!.length+1;
    if(!down&&!up)return {startLine:from+1,endLine:to+1,text:lines.slice(from,to+1).join("\n")};
  }
}

export interface ChatRecordReceipt {
  source:ChatRecordCitation; text:string; startLine:number; endLine:number; totalLines:number;
  /** Its calendar or task list cannot be read since then. See `Outages.lastReads`. */
  lastRead?:string;
  /** It says the same as when it was read. */
  current:()=>boolean;
  /** It is still there, and may still be used. */
  usable:()=>boolean;
}
/** What a model gets of a record: the lines around one of them, with where that is. Nothing of one that the user excludes, or that has changed since it was found. */
export function recordReceipt(db:OneDb,hit:Pick<RecordSearchHit,"recordId"|"type"|"title"|"at"|"excerpt"|"inText"|"line">,size:PassageSize={}):ChatRecordReceipt|undefined{
  const row=db.getRecord(hit.recordId);
  if(!row||row.type!==hit.type||row.title!==hit.title)return;
  const body=row.body.normalize("NFC"),lines=body.split(/\r?\n/),line=hit.line??1;
  if(hit.inText&&hit.excerpt&&!body.includes(hit.excerpt)||line>lines.length||!mayAnswerFrom(db,row))return;
  const places=row.properties.kind==="meeting"?new Map([...transcriptPlaces(body),...summaryPlaces(body)]):undefined,{startLine,endLine,text}=around(lines,line,hit.excerpt,size);
  const source=checkedChatRecordContext({sources:[{recordId:row.id,type:row.type,title:row.title,at:hit.at,updatedAt:row.updatedAt,cited:false,...(hit.inText&&{line}),...(hit.inText&&places?.has(line)&&{ms:places.get(line)})}]})?.sources[0];
  if(!source)return;
  // The notes of a Task have only what came of it together, and this can be another part of them.
  const results=()=>row.type==="task"?taskResultsText(db,row.id,text):undefined;
  const hash=()=>{const record=db.getRecord(row.id);return record&&mayAnswerFrom(db,record)&&createHash("sha256").update(JSON.stringify([record,results()])).digest("hex");};
  const before=hash();
  if(!before)return;
  // Of what was said in a meeting, the lines with a word that the user excludes stay here, as they do in the live captions.
  const shown=text.split("\n"),held=new Set(places?withheldLines(db,shown,lines.slice(Math.max(0,startLine-3),startLine-1),lines[endLine]??""):[]);
  const safe=held.size?shown.map((each,index)=>held.has(index)?KEPT_BACK:each).join("\n"):text;
  const lastRead=new Outages(db).lastReads([row.id]).get(row.id);
  return {source,text:[safe,results()].filter(Boolean).join("\n\n"),startLine,endLine,totalLines:lines.length,...(lastRead&&{lastRead}),current:()=>hash()===before,usable:()=>{const record=db.getRecord(row.id);return record?.type===row.type&&mayAnswerFrom(db,record);}};
}
