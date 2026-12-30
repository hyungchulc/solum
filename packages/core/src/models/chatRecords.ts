import { createHash } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import type { RecordSearchHit } from "../db/recordSearch.js";
import { taskResultsText } from "../scheduler/taskResults.js";
import type { RecordType } from "../types.js";
import { passage } from "./recordAnswers.js";

const TYPES: readonly RecordType[] = ["task","event","note","project","artifact","capture","dashboard"];
const MAX_SOURCES = 10;
export interface ChatRecordCitation {
  recordId:string; type:RecordType; title:string; at:string; updatedAt:string; cited:boolean;
}
export interface ChatRecordContext { sources:ChatRecordCitation[] }
const clean = (value:unknown,max:number):value is string=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
export function checkedChatRecordContext(input:unknown):ChatRecordContext|undefined {
  if(!input||typeof input!=="object")return;
  const {sources}=input as Partial<ChatRecordContext>;
  if(!Array.isArray(sources)||!sources.length||sources.length>MAX_SOURCES)return;
  const checked:ChatRecordCitation[]=[];
  for(const item of sources){
    if(!item||!clean(item.recordId,512)||!TYPES.includes(item.type)||!clean(item.title,512)||!clean(item.at,128)||!clean(item.updatedAt,128)||typeof item.cited!=="boolean"||checked.some(x=>x.recordId===item.recordId))return;
    checked.push({recordId:item.recordId,type:item.type,title:item.title,at:item.at,updatedAt:item.updatedAt,cited:item.cited});
  }
  return {sources:checked};
}
export function decodeChatRecordContext(value:unknown):ChatRecordContext|undefined {
  try {return typeof value==="string"&&value.length<=32_768?checkedChatRecordContext(JSON.parse(value)):undefined;} catch{return;}
}
export interface ChatRecordReceipt { source:ChatRecordCitation; text:string; current:()=>boolean }
export function recordReceipt(db:OneDb,hit:RecordSearchHit):ChatRecordReceipt|undefined{
  const row=db.getRecord(hit.recordId);
  if(!row||row.type!==hit.type||row.title!==hit.title||hit.inText&&hit.excerpt&&!row.body.normalize("NFC").includes(hit.excerpt))return;
  const source=checkedChatRecordContext({sources:[{recordId:row.id,type:row.type,title:row.title,at:hit.at,updatedAt:row.updatedAt,cited:false}]})?.sources[0];
  if(!source)return;
  // What the workers of a Task returned stays with its run, so the record alone would not say it.
  const results=()=>row.type==="task"?taskResultsText(db,row.id):undefined;
  const hash=()=>{const record=db.getRecord(row.id);return record&&createHash("sha256").update(JSON.stringify([record,results()])).digest("hex");};
  const before=hash(), text=[passage(db,hit),results()].filter(Boolean).join("\n\n");
  if(!before||hash()!==before)return;
  return {source,text,current:()=>hash()===before};
}
