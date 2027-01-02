import { createHash, randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { noteEdit } from "../db/recordTrash.js";
import { GENERATION_KEY, keyOf, workspaceKey } from "../db/workspaceKey.js";
import { ANY_LANGUAGE } from "../captions/captions.js";
import { languageFor } from "../languages.js";
import { isSafeMode } from "../recovery/recovery.js";
import { getSettings } from "../settings/settings.js";
import type { OneDbRecord } from "../types.js";
import { openPlain } from "../openPlain.js";
import { writtenNotes } from "./notes.js";
import { dayOfMeeting, pickedNotes } from "./summary.js";
import { meetingTaskKeys } from "./meetingTasks.js";
import { leftOpen } from "./todos.js";
import { MISSING_PARTS, SUMMARY_HEADINGS, TRANSCRIPT_HEADINGS, TRANSCRIPT_LIMITS, summaryOf, transcriptOf, withSummary, withTranscript, type SpokenLine } from "./transcript.js";

const CHOICE = "privacy.meetingAutoSummary";
export const MEETING_COMPLETION_SCHEMA = `
CREATE TABLE IF NOT EXISTS meeting_completion_policy (
  lane INTEGER PRIMARY KEY CHECK(lane=1), generation INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO meeting_completion_policy(lane,generation) VALUES(1,0);
CREATE TABLE IF NOT EXISTS meeting_completion (
  record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  generation INTEGER NOT NULL,
  record_revision TEXT NOT NULL,
  file_identity TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('waiting_transcript','transcribing','done','no_summary','cancelled','failed')),
  claim TEXT,
  claim_at TEXT,
  claim_expires_at TEXT,
  source_digest TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  notice_claimed_at TEXT,
  failure_reason TEXT,
  speech_language TEXT
) WITHOUT ROWID;
${Object.entries({insert:"NEW.key",delete:"OLD.key",update:"OLD.value <> NEW.value AND NEW.key"}).map(([write,key])=>`
CREATE TRIGGER IF NOT EXISTS meeting_completion_policy_${write} AFTER ${write} ON settings WHEN ${key}='${CHOICE}'
BEGIN UPDATE meeting_completion_policy SET generation=generation+1 WHERE lane=1; END;
`).join("")}`;

/** A summary that nobody has touched for this long is no news any more. */
const FOLLOW_UP_MS=30*86_400_000;
/** `todos` and `questions` are how many are left. Neither is there when nothing is. */
export interface MeetingNotice { id:string; at:string; recordId:string; title:string; todos?:number; questions?:number }
export type MeetingCompletionState = "waiting_transcript"|"transcribing"|"done"|"no_summary"|"cancelled"|"failed";
export const SPEECH_FAILURES=["authorizationNotDetermined","authorizationDenied","authorizationRestricted","authorizationUnknown","invalidLocale","invalidFile","invalidTimeout","invalidRequest","unavailable","onDeviceUnsupported","busy","recognitionFailed","emptyTranscript","transcriptTooLarge","responseTooLarge","timedOut","fileTooLarge","helperUnavailable"] as const;
export type SpeechFailure=typeof SPEECH_FAILURES[number];
export interface MeetingCompletionStatus { state:MeetingCompletionState; createdAt:string; finishedAt?:string;reason?:SpeechFailure;language?:string }
export interface MeetingTranscriptSource {
  recordId:string; attachmentId:string; workspaceKey:string;
  /** Exact sealed file in this workspace. Only a trusted native host receives this. */
  relativePath:string; sizeBytes:number;language?:string;
}
export interface MeetingTranscriptClaim extends MeetingTranscriptSource {
  claim:string; sourceDigest:string;
}
type Row = { record_id:string; attachment_id:string; workspace_key:string; generation:number; record_revision:string;
  file_identity:string; state:MeetingCompletionState; claim:string|null; claim_at:string|null; claim_expires_at:string|null; source_digest:string|null; created_at:string;
  finished_at:string|null; notice_claimed_at:string|null;failure_reason:string|null;speech_language:string|null };
const LANGUAGE=/^[a-z]{2,3}-[A-Z]{2}$/;
const CLAIM_MS=150_000; // #301 recognition at most 120s plus bounded host startup.
const hex64 = /^[0-9a-f]{64}$/;
const hash = (value:unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function policy(db:OneDb) {
  workspaceKey(db);
  const row=db.sqlite.prepare(`SELECT (SELECT value FROM settings WHERE key=?) AS choice,
    (SELECT generation FROM meeting_completion_policy WHERE lane=1) AS generation,
    (SELECT value FROM settings WHERE key=?) AS workspace_generation`).get(CHOICE,GENERATION_KEY)!;
  return { allowed:(row.choice===undefined||row.choice===null?getSettings(db).privacy.meetingAutoSummary==="solum-local":row.choice==='"solum-local"')&&!isSafeMode(db.workspaceDir), generation:Number(row.generation),
    workspaceKey:keyOf(db,JSON.parse(row.workspace_generation as string) as string) };
}

function source(db:OneDb,record:OneDbRecord,attachmentId:string) {
  // The trusted recording finalizer uses this exact relative path; do not accept
  // a generic record attachment, a symlink, a replaced parent, or missing sound.
  const attachment=record.attachments.find(item=>item.id===attachmentId);
  if(record.type!=="event" || record.properties.kind!=="meeting" || !record.endAt ||
    !attachment || attachment.relativePath!==`uploads/${attachmentId}-recording.wav` ||
    attachment.mimeType!=="audio/wav" || attachment.sizeBytes<=44 ||
    db.sqlite.prepare("SELECT 1 FROM recordings WHERE record_id=?").get(record.id)) return undefined;
  try {
    const root=realpathSync(db.workspaceDir), path=resolve(root,attachment.relativePath);
    const stat=lstatSync(path,{bigint:true});
    if(!path.startsWith(root+sep)||realpathSync(path)!==path||!stat.isFile()||stat.nlink!==1n||stat.size!==BigInt(attachment.sizeBytes)) return undefined;
    return {attachment,path,identity:hash([stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].map(String)),
      revision:hash([record.id,record.endAt,attachment.id,attachment.relativePath,attachment.sizeBytes]),
      legacyRevision:hash([record.id,record.title,record.body,record.endAt,attachment.id,attachment.relativePath,attachment.sizeBytes])};
  } catch {return undefined;}
}
const failureOf=(value:unknown):SpeechFailure|undefined=>typeof value==="string"&&SPEECH_FAILURES.includes(value as SpeechFailure)?value as SpeechFailure:undefined;
const statusOf = (row:Row):MeetingCompletionStatus=>({state:row.state,createdAt:row.created_at,...(row.finished_at&&{finishedAt:row.finished_at}),...(row.state==="failed"&&failureOf(row.failure_reason)&&{reason:failureOf(row.failure_reason)}),...(row.speech_language&&{language:row.speech_language})});
/** Enroll only a successful, exact-lease finalization; called inside its DB transaction. No generic record update calls this. */
export function enrollMeetingCompletion(db:OneDb,record:OneDbRecord,attachmentId:string,now:string,language?:string):void {
  // Nothing is enrolled while Solum is incognito: a completion would transcribe and write the record by itself.
  if(isIncognito(db)) return;
  const current=policy(db), owned=source(db,record,attachmentId);
  if(!current.allowed||!owned||transcriptOf(record.body).length||summaryOf(record.body)) return;
  db.sqlite.prepare(`INSERT OR IGNORE INTO meeting_completion (record_id, attachment_id, workspace_key, generation,
    record_revision, file_identity, state, created_at,speech_language) VALUES(?,?,?,?,?,?,'waiting_transcript',?,?)`)
    .run(record.id,attachmentId,current.workspaceKey,current.generation,owned.revision,owned.identity,now,language&&LANGUAGE.test(language)?language:null);
}

/**
 * Post-recording coordinator. No native call, permission, external provider, or
 * generic HTTP transcript-result endpoint. Trusted #301 host owns the immutable
 * audio copy, verifies its digest and local authorization separately, and passes
 * only a validated terminal envelope to the matching claim.
 */
export class MeetingCompletion {
  constructor(private readonly db:OneDb) {}
  private row(id:string):Row|undefined {
    return this.db.sqlite.prepare("SELECT * FROM meeting_completion WHERE record_id=?").get(id) as Row|undefined;
  }
  private finish(id:string,state:MeetingCompletionState,at:string,reason?:SpeechFailure) {
    this.db.sqlite.prepare("UPDATE meeting_completion SET state=?,finished_at=?,failure_reason=? WHERE record_id=?").run(state,at,reason??null,id);
    return statusOf(this.row(id)!);
  }
  private valid(row:Row) {
    const current=policy(this.db);
    if(!current.allowed||current.workspaceKey!==row.workspace_key||current.generation!==row.generation) return undefined;
    const record=this.db.getRecord(row.record_id);
    if(!record||transcriptOf(record.body).length||summaryOf(record.body)) return undefined;
    const owned=source(this.db,record,row.attachment_id);
    if(!owned||(owned.revision!==row.record_revision&&owned.legacyRevision!==row.record_revision)||owned.identity!==row.file_identity) return undefined;
    return {record,owned};
  }
  private pending(row:Row) {return row.state==="waiting_transcript"||row.state==="transcribing";}
  private expired(row:Row,now:Date):boolean {
    return row.state==="transcribing"&&(!row.claim_at||!row.claim_expires_at||now.toISOString()<row.claim_at||now.toISOString()>=row.claim_expires_at);
  }
  status(id:string,now=new Date()):MeetingCompletionStatus|null {
    if(isIncognito(this.db)) return null;
    return this.db.transaction(()=>{
      const row=this.row(id);
      if(!row) return null;
      if(this.pending(row)&&!this.valid(row)) return this.finish(id,"cancelled",now.toISOString());
      if(this.expired(row,now)) return this.finish(id,"failed",now.toISOString(),"timedOut");
      return statusOf(row);
    });
  }
  cancel(id:string,now=new Date()):MeetingCompletionStatus|null {
    if(isIncognito(this.db)) return null;
    return this.db.transaction(()=>{
      const row=this.row(id);
      return !row?null:this.pending(row)?this.finish(id,"cancelled",now.toISOString()):statusOf(row);
    });
  }

  /** A trusted owner may explain a failed preflight without claiming or reading the original audio. */
  failPending(id:string,reason:SpeechFailure,now=new Date()):MeetingCompletionStatus|null {
    if(isIncognito(this.db)) return null;
    return this.db.transaction(()=>{
      const row=this.row(id);
      if(!row||row.state!=="waiting_transcript")return row?statusOf(row):null;
      return this.valid(row)?this.finish(id,"failed",now.toISOString(),failureOf(reason)??"recognitionFailed"):this.finish(id,"cancelled",now.toISOString());
    });
  }
  canRetry(id:string):boolean{
    if(isIncognito(this.db)) return false;
    return this.db.transaction(()=>{const row=this.row(id);return !!row&&["failed","cancelled","waiting_transcript"].includes(row.state)&&!!this.valid(row);});
  }
  /** Explicit owning UI retry only. No old claim, altered source or changed consent survives. Without a language it stays with the one of before. */
  retry(id:string,language?:string):MeetingCompletionStatus|null{
    if(language!==undefined&&language!==ANY_LANGUAGE&&!LANGUAGE.test(language))throw new TypeError("language must be such as ko-KR, or auto.");
    if(isIncognito(this.db)) return null;
    return this.db.transaction(()=>{
      const row=this.row(id);
      if(!row||!["failed","cancelled","waiting_transcript"].includes(row.state)||!this.valid(row))return null;
      this.db.sqlite.prepare("UPDATE meeting_completion SET state='waiting_transcript',claim=NULL,claim_at=NULL,claim_expires_at=NULL,source_digest=NULL,finished_at=NULL,failure_reason=NULL,speech_language=NULLIF(COALESCE(?,speech_language),?) WHERE record_id=?").run(language??null,ANY_LANGUAGE,id);
      return statusOf(this.row(id)!);
    });
  }
  /** Current enrolled exact source, for a trusted native owner only, never HTTP/MCP. */
  pendingSource(id:string):MeetingTranscriptSource|null {
    if(isIncognito(this.db)) return null;
    return this.db.transaction(()=>{
      const row=this.row(id);
      if(!row||row.state!=="waiting_transcript")return null;
      const valid=this.valid(row);
      if(!valid){this.finish(id,"cancelled",new Date().toISOString());return null;}
      return {recordId:id,attachmentId:row.attachment_id,workspaceKey:row.workspace_key,relativePath:valid.owned.attachment.relativePath,sizeBytes:valid.owned.attachment.sizeBytes,...(row.speech_language&&{language:row.speech_language})};
    });
  }

  /** Only the trusted native transcription owner can call this, after independent local authorization and immutable copy verification. */
  async claim(id:string,sourceDigest:string,authorizedOnDevice:boolean,now=new Date(),signal?:AbortSignal):Promise<MeetingTranscriptClaim|null> {
    // A completion waits while Solum is incognito: it claims, transcribes and writes nothing then.
    if(isIncognito(this.db)||authorizedOnDevice!==true||typeof sourceDigest!=="string"||!hex64.test(sourceDigest)||signal?.aborted) return null;
    const previous=this.row(id);
    const before=previous&&previous.state==="waiting_transcript"?this.valid(previous):undefined;
    if(!previous||!before) return null;
    // Verify the native owner's immutable-copy digest against the actual sealed local file.
    // Hash asynchronously outside the write transaction; revalidate the source fingerprint/consent under lock later.
    let digest:string;
    try{
      const file=await openPlain(before.owned.path);
      try{
        const hasher=createHash("sha256"), buffer=Buffer.alloc(256*1024);
        const sameFile=async()=>{const stat=await file.stat({bigint:true});return stat.isFile()&&
          hash([stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].map(String))===previous.file_identity;};
        if(!await sameFile())return null;
        for(let position=0;;){
          if(signal?.aborted)return null;
          const {bytesRead}=await file.read(buffer,0,buffer.length,position);
          if(!bytesRead)break;
          hasher.update(buffer.subarray(0,bytesRead));position+=bytesRead;
          if(position>before.owned.attachment.sizeBytes)return null;
        }
        if(!await sameFile())return null;
        digest=hasher.digest("hex");
      }finally{await file.close();}
    }catch{return null;}
    if(digest!==sourceDigest||signal?.aborted)return null;
    return this.db.transaction(()=>{
      const row=this.row(id);
      if(!row||row.state!=="waiting_transcript"||row.record_revision!==previous.record_revision||row.file_identity!==previous.file_identity||row.speech_language!==previous.speech_language||row.generation!==previous.generation||row.workspace_key!==previous.workspace_key) return null;
      const data=this.valid(row);
      if(!data){this.finish(id,"cancelled",now.toISOString());return null;}
      const claim=randomUUID();
      this.db.sqlite.prepare("UPDATE meeting_completion SET state='transcribing',claim=?,claim_at=?,claim_expires_at=?,source_digest=?,record_revision=? WHERE record_id=?").run(claim,now.toISOString(),new Date(now.getTime()+CLAIM_MS).toISOString(),sourceDigest,data.owned.revision,id);
      return {claim,recordId:id,attachmentId:row.attachment_id,workspaceKey:row.workspace_key,
        relativePath:data.owned.attachment.relativePath,sizeBytes:data.owned.attachment.sizeBytes,sourceDigest,...(row.speech_language&&{language:row.speech_language})};
    });
  }

  private matches(row:Row,claim:MeetingTranscriptClaim):boolean{
    return row.claim===claim.claim&&row.source_digest===claim.sourceDigest&&row.workspace_key===claim.workspaceKey&&row.attachment_id===claim.attachmentId&&(row.speech_language??undefined)===claim.language;
  }
  /** Renewable only for the same sealed file, workspace, consent generation, language and token; never revives an expired job. */
  renew(claim:MeetingTranscriptClaim,now=new Date()):boolean{
    if(isIncognito(this.db)) return false;
    return this.db.transaction(()=>{
      const row=this.row(claim.recordId);
      if(!row||!this.matches(row,claim)||row.state!=="transcribing"||this.expired(row,now))return false;
      const data=this.valid(row);
      if(!data){this.finish(row.record_id,"cancelled",now.toISOString());return false;}
      if(claim.relativePath!==data.owned.attachment.relativePath||claim.sizeBytes!==data.owned.attachment.sizeBytes)return false;
      this.db.sqlite.prepare("UPDATE meeting_completion SET claim_at=?,claim_expires_at=? WHERE record_id=?").run(now.toISOString(),new Date(now.getTime()+CLAIM_MS).toISOString(),row.record_id);
      return true;
    });
  }
  /** Exact matching receipt only; duplicate/late/cancelled claims cannot publish a second summary or notice. */
  complete(claim:MeetingTranscriptClaim,terminal:unknown,stillAuthorizedOnDevice:boolean,now=new Date()):MeetingCompletionStatus|null {
    if(isIncognito(this.db)) return null;
    return this.db.transaction(()=>{
      const row=this.row(claim.recordId);
      if(!row||!this.matches(row,claim)) return null;
      if(row.state!=="transcribing") return statusOf(row);
      if(this.expired(row,now)) return this.finish(row.record_id,"failed",now.toISOString(),"timedOut");
      const data=this.valid(row);
      if(!data||stillAuthorizedOnDevice!==true) return this.finish(row.record_id,"cancelled",now.toISOString());
      if(claim.relativePath!==data.owned.attachment.relativePath||claim.sizeBytes!==data.owned.attachment.sizeBytes)return null;
      const output=terminal as Record<string,unknown>|null;
      // Only the trusted owner can construct a segmented final receipt.
      // Each helper remains the original one-file ABI, not a result endpoint.
      if(output?.version===1&&output.status==="transcribedPieces"){
        const lines=output.lines,missing=output.missing,keys=Object.keys(output).sort().join(",");
        const totalMs=(claim.sizeBytes-44)/32;
        // Found in the sound, when nobody had said what is spoken in it.
        const found=keys==="language,lines,missing,status,version"&&!row.speech_language&&typeof output.language==="string"&&LANGUAGE.test(output.language)?output.language:undefined;
        if(keys!=="lines,missing,status,version"&&!found||!Array.isArray(lines)||!Array.isArray(missing)||lines.length+missing.length>TRANSCRIPT_LIMITS.lines)
          return this.finish(row.record_id,"failed",now.toISOString(),"transcriptTooLarge");
        const validTime=(ms:unknown)=>typeof ms==="number"&&Number.isSafeInteger(ms)&&ms>=0&&ms<totalMs;
        let previous=-1,chars=0,bytes=0;const seen=new Set<number>(),spoken:SpokenLine[]=[];
        for(const line of lines){
          if(!line||typeof line!=="object"||Object.keys(line).sort().join(",")!=="ms,text"||!validTime(line.ms)||line.ms<=previous||typeof line.text!=="string")
            return this.finish(row.record_id,"failed",now.toISOString(),"recognitionFailed");
          const text=line.text.replace(/\s+/gu," ").trim();
          if(!text)return this.finish(row.record_id,"failed",now.toISOString(),"recognitionFailed");
          chars+=text.length;bytes+=Buffer.byteLength(text,"utf8");
          if(chars>TRANSCRIPT_LIMITS.characters||bytes>2*1024*1024)return this.finish(row.record_id,"failed",now.toISOString(),"transcriptTooLarge");
          previous=line.ms;seen.add(line.ms);spoken.push({ms:line.ms,speaker:"Speech",text});
        }
        previous=-1;
        for(const ms of missing){if(!validTime(ms)||ms<=previous||seen.has(ms))return this.finish(row.record_id,"failed",now.toISOString(),"recognitionFailed");previous=ms;}
        if(!spoken.length)return this.finish(row.record_id,"failed",now.toISOString(),missing.length?"recognitionFailed":"emptyTranscript");
        if(found){this.db.sqlite.prepare("UPDATE meeting_completion SET speech_language=? WHERE record_id=?").run(found,row.record_id);row.speech_language=found;}
        return this.publish(row,data.record,spoken,missing,now);
      }
      // #301 v1 success is one private terminal object; no partial output, timestamps, or speaker identity are implied.
      if(!output||typeof output!=="object"||Array.isArray(output)||output.version!==1||output.status!=="transcribed"||
        Object.keys(output).sort().join(",")!=="status,text,version"||typeof output.text!=="string"||
        output.text.length>TRANSCRIPT_LIMITS.characters||Buffer.byteLength(JSON.stringify(output),"utf8")+1>2*1024*1024) {
          const keys=output&&typeof output==="object"?Object.keys(output).sort().join(","):"";
          if(output?.version===1&&output.status==="cancelled"&&keys==="status,version")return this.finish(row.record_id,"cancelled",now.toISOString());
          const reason=output?.version===1&&output.status==="failed"&&keys==="code,status,version"?failureOf(output.code):output?.version===1&&output.status==="timedOut"&&keys==="status,version"?"timedOut":undefined;
          return this.finish(row.record_id,"failed",now.toISOString(),reason??"recognitionFailed");
        }
      const spoken=output.text.replace(/\s+/gu," ").trim();
      if(!spoken) return this.finish(row.record_id,"failed",now.toISOString(),"emptyTranscript");
      return this.publish(row,data.record,[{speaker:"Speech",text:spoken}],[],now);
    });
  }
  private publish(row:Row,record:OneDbRecord,spoken:SpokenLine[],missing:number[],now:Date):MeetingCompletionStatus{
      if(transcriptOf(record.body).length||summaryOf(record.body)) return this.finish(row.record_id,"cancelled",now.toISOString());
      const language=getSettings(this.db).general.language;
      const locale=language==="system"?languageFor(row.speech_language??"")??"en":language;
      const lines=[...spoken,...missing.map(ms=>({ms,speaker:"Speech",text:MISSING_PARTS[locale]}))].sort((a,b)=>(a.ms??0)-(b.ms??0));
      if(lines.reduce((sum,line)=>sum+line.text.length,0)>TRANSCRIPT_LIMITS.characters||lines.reduce((sum,line)=>sum+Buffer.byteLength(line.text,"utf8"),0)>2*1024*1024)return this.finish(row.record_id,"failed",now.toISOString(),"transcriptTooLarge");
      const transcript=withTranscript(record.body,lines,TRANSCRIPT_HEADINGS[locale]);
      const text=writtenNotes(pickedNotes(spoken.map(({ms,text})=>({...(ms!==undefined&&{ms}),speaker:"",text})),dayOfMeeting(this.db,record)),locale);
      const body=text?withSummary(transcript,text,SUMMARY_HEADINGS[locale]):transcript;
      if(!this.valid(row))return this.finish(row.record_id,"cancelled",now.toISOString());
      noteEdit(this.db.sqlite,record.id,"solum", [["body",body]]);
      this.db.updateRecord(record.id,{body});
      return this.finish(row.record_id,text?"done":"no_summary",now.toISOString());
  }

  /**
   * One notice for the summary of a meeting; no audio, transcript or private source digest leaves this local record. While something in it
   * is to be done or decided it says how much, and it is over when all of that is ticked or has its task. A summary that never had
   * anything to follow up is told once it is there. One that the user has asked for and saved is told only for what is left to do in it.
   */
  notices(now=new Date()):MeetingNotice[] {
    const {sqlite}=this.db,done=new Map((sqlite.prepare("SELECT record_id,finished_at FROM meeting_completion WHERE state='done' AND workspace_key=? ORDER BY finished_at DESC").all(workspaceKey(this.db)) as {record_id:string;finished_at:string}[]).map(row=>[row.record_id,row.finished_at]));
    // Only a summary that Solum has written since it gives these boxes has them, so older ones and those of an import are no news.
    const kept=sqlite.prepare("SELECT id FROM records WHERE type='event' AND json_extract(properties,'$.kind')='meeting' AND updated_at>=? AND body LIKE '%- [ ] %' ORDER BY start_at DESC").all(new Date(now.getTime()-FOLLOW_UP_MS).toISOString()).map(row=>row.id as string);
    return [...new Set([...done.keys(),...kept])].flatMap(id=>{
      const record=this.db.getRecord(id);
      if(!record||!summaryOf(record.body))return [];
      const at=done.get(id),open=leftOpen(record.body,meetingTaskKeys(this.db,id)).filter(item=>at!==undefined||item.done===false),questions=open.filter(({part})=>part==="questions").length;
      if(!open.length&&(at===undefined||leftOpen(record.body,new Set(),true).length))return [];
      return [{id:`meeting-summary:${id}`,at:at??record.endAt??record.startAt??record.updatedAt,recordId:id,title:record.title,...(open.length&&{todos:open.length-questions,questions})}];
    });
  }
  /** At-most-once announcement across windows/restarts. The bell remains regardless of delivery. */
  claimNotice(id:string,now=new Date()):boolean {
    if(isIncognito(this.db)) return false;
    return this.db.transaction(()=>{
      const row=this.row(id), record=row&&this.db.getRecord(id);
      if(!row||row.state!=="done"||row.workspace_key!==workspaceKey(this.db)||!record||!summaryOf(record.body)) return false;
      return this.db.sqlite.prepare("UPDATE meeting_completion SET notice_claimed_at=? WHERE record_id=? AND notice_claimed_at IS NULL").run(now.toISOString(),id).changes===1;
    });
  }
}
