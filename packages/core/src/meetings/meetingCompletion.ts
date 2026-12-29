import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { noteEdit } from "../db/recordTrash.js";
import { GENERATION_KEY, keyOf, workspaceKey } from "../db/workspaceKey.js";
import { isSafeMode } from "../recovery/recovery.js";
import { getSettings } from "../settings/settings.js";
import type { OneDbRecord } from "../types.js";
import { pickedNotes } from "./summary.js";
import { SUMMARY_HEADINGS, TRANSCRIPT_HEADINGS, TRANSCRIPT_LIMITS, summaryOf, transcriptOf, withSummary, withTranscript } from "./transcript.js";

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
  notice_claimed_at TEXT
) WITHOUT ROWID;
${Object.entries({insert:"NEW.key",delete:"OLD.key",update:"OLD.value <> NEW.value AND NEW.key"}).map(([write,key])=>`
CREATE TRIGGER IF NOT EXISTS meeting_completion_policy_${write} AFTER ${write} ON settings WHEN ${key}='${CHOICE}'
BEGIN UPDATE meeting_completion_policy SET generation=generation+1 WHERE lane=1; END;
`).join("")}`;

export type MeetingCompletionState = "waiting_transcript"|"transcribing"|"done"|"no_summary"|"cancelled"|"failed";
export interface MeetingCompletionStatus { state:MeetingCompletionState; createdAt:string; finishedAt?:string }
export interface MeetingTranscriptSource {
  recordId:string; attachmentId:string; workspaceKey:string;
  /** Exact sealed file in this workspace. Only a trusted native host receives this. */
  relativePath:string; sizeBytes:number;
}
export interface MeetingTranscriptClaim extends MeetingTranscriptSource {
  claim:string; sourceDigest:string;
}
type Row = { record_id:string; attachment_id:string; workspace_key:string; generation:number; record_revision:string;
  file_identity:string; state:MeetingCompletionState; claim:string|null; claim_at:string|null; claim_expires_at:string|null; source_digest:string|null; created_at:string;
  finished_at:string|null; notice_claimed_at:string|null };
const CLAIM_MS=150_000; // #301 recognition at most 120s plus bounded host startup.
const hex64 = /^[0-9a-f]{64}$/;
const hash = (value:unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function policy(db:OneDb) {
  workspaceKey(db);
  const row=db.sqlite.prepare(`SELECT (SELECT value FROM settings WHERE key=?) AS choice,
    (SELECT generation FROM meeting_completion_policy WHERE lane=1) AS generation,
    (SELECT value FROM settings WHERE key=?) AS workspace_generation`).get(CHOICE,GENERATION_KEY)!;
  return { allowed:row.choice==='"solum-local"'&&!isSafeMode(db.workspaceDir), generation:Number(row.generation),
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
      revision:hash([record.id,record.title,record.body,record.endAt,attachment.id,attachment.relativePath,attachment.sizeBytes])};
  } catch {return undefined;}
}
const statusOf = (row:Row):MeetingCompletionStatus=>({state:row.state,createdAt:row.created_at,...(row.finished_at&&{finishedAt:row.finished_at})});
const labels={en:["Decisions","To do","Main points"],ko:["결정 사항","할 일","주요 내용"],ja:["決定事項","やること","主なポイント"]} as const;

/** Enroll only a successful, exact-lease finalization; called inside its DB transaction. No generic record update calls this. */
export function enrollMeetingCompletion(db:OneDb,record:OneDbRecord,attachmentId:string,now:string):void {
  const current=policy(db), owned=source(db,record,attachmentId);
  if(!current.allowed||!owned||transcriptOf(record.body).length||summaryOf(record.body)) return;
  db.sqlite.prepare(`INSERT OR IGNORE INTO meeting_completion (record_id, attachment_id, workspace_key, generation,
    record_revision, file_identity, state, created_at) VALUES(?,?,?,?,?,?,'waiting_transcript',?)`)
    .run(record.id,attachmentId,current.workspaceKey,current.generation,owned.revision,owned.identity,now);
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
  private finish(id:string,state:MeetingCompletionState,at:string) {
    this.db.sqlite.prepare("UPDATE meeting_completion SET state=?,finished_at=? WHERE record_id=?").run(state,at,id);
    return statusOf(this.row(id)!);
  }
  private valid(row:Row) {
    const current=policy(this.db);
    if(!current.allowed||current.workspaceKey!==row.workspace_key||current.generation!==row.generation) return undefined;
    const record=this.db.getRecord(row.record_id);
    if(!record) return undefined;
    const owned=source(this.db,record,row.attachment_id);
    if(!owned||owned.revision!==row.record_revision||owned.identity!==row.file_identity) return undefined;
    return {record,owned};
  }
  private pending(row:Row) {return row.state==="waiting_transcript"||row.state==="transcribing";}
  private expired(row:Row,now:Date):boolean {
    return row.state==="transcribing"&&(!row.claim_at||!row.claim_expires_at||now.toISOString()<row.claim_at||now.toISOString()>=row.claim_expires_at);
  }
  status(id:string,now=new Date()):MeetingCompletionStatus|null {
    return this.db.transaction(()=>{
      const row=this.row(id);
      if(!row) return null;
      if(this.pending(row)&&!this.valid(row)) return this.finish(id,"cancelled",now.toISOString());
      if(this.expired(row,now)) return this.finish(id,"failed",now.toISOString());
      return statusOf(row);
    });
  }
  cancel(id:string,now=new Date()):MeetingCompletionStatus|null {
    return this.db.transaction(()=>{
      const row=this.row(id);
      return !row?null:this.pending(row)?this.finish(id,"cancelled",now.toISOString()):statusOf(row);
    });
  }

  /** Current enrolled exact source, for a trusted native owner only, never HTTP/MCP. */
  pendingSource(id:string):MeetingTranscriptSource|null {
    return this.db.transaction(()=>{
      const row=this.row(id);
      if(!row||row.state!=="waiting_transcript")return null;
      const valid=this.valid(row);
      if(!valid){this.finish(id,"cancelled",new Date().toISOString());return null;}
      return {recordId:id,attachmentId:row.attachment_id,workspaceKey:row.workspace_key,relativePath:valid.owned.attachment.relativePath,sizeBytes:valid.owned.attachment.sizeBytes};
    });
  }

  /** Only the trusted native transcription owner can call this, after independent local authorization and immutable copy verification. */
  async claim(id:string,sourceDigest:string,authorizedOnDevice:boolean,now=new Date(),signal?:AbortSignal):Promise<MeetingTranscriptClaim|null> {
    if(authorizedOnDevice!==true||typeof sourceDigest!=="string"||!hex64.test(sourceDigest)||signal?.aborted) return null;
    const previous=this.row(id);
    const before=previous&&previous.state==="waiting_transcript"?this.valid(previous):undefined;
    if(!previous||!before) return null;
    // Verify the native owner's immutable-copy digest against the actual sealed local file.
    // Hash asynchronously outside the write transaction; revalidate the source fingerprint/consent under lock later.
    let digest:string;
    try{
      const file=await open(before.owned.path,constants.O_RDONLY|constants.O_NOFOLLOW);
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
      if(!row||row.state!=="waiting_transcript"||row.record_revision!==previous.record_revision||row.file_identity!==previous.file_identity) return null;
      const data=this.valid(row);
      if(!data){this.finish(id,"cancelled",now.toISOString());return null;}
      const claim=randomUUID();
      this.db.sqlite.prepare("UPDATE meeting_completion SET state='transcribing',claim=?,claim_at=?,claim_expires_at=?,source_digest=? WHERE record_id=?").run(claim,now.toISOString(),new Date(now.getTime()+CLAIM_MS).toISOString(),sourceDigest,id);
      return {claim,recordId:id,attachmentId:row.attachment_id,workspaceKey:row.workspace_key,
        relativePath:data.owned.attachment.relativePath,sizeBytes:data.owned.attachment.sizeBytes,sourceDigest};
    });
  }

  /** Exact matching receipt only; duplicate/late/cancelled claims cannot publish a second summary or notice. */
  complete(claim:MeetingTranscriptClaim,terminal:unknown,stillAuthorizedOnDevice:boolean,now=new Date()):MeetingCompletionStatus|null {
    return this.db.transaction(()=>{
      const row=this.row(claim.recordId);
      if(!row||row.claim!==claim.claim||row.source_digest!==claim.sourceDigest||row.workspace_key!==claim.workspaceKey||row.attachment_id!==claim.attachmentId) return null;
      if(row.state!=="transcribing") return statusOf(row);
      if(this.expired(row,now)) return this.finish(row.record_id,"failed",now.toISOString());
      const data=this.valid(row);
      if(!data||stillAuthorizedOnDevice!==true||claim.relativePath!==data.owned.attachment.relativePath||claim.sizeBytes!==data.owned.attachment.sizeBytes) return this.finish(row.record_id,"cancelled",now.toISOString());
      const output=terminal as Record<string,unknown>|null;
      // #301 v1 success is one private terminal object; no partial output, timestamps, or speaker identity are implied.
      if(!output||typeof output!=="object"||Array.isArray(output)||output.version!==1||output.status!=="transcribed"||
        Object.keys(output).sort().join(",")!=="status,text,version"||typeof output.text!=="string"||
        output.text.length>TRANSCRIPT_LIMITS.characters||Buffer.byteLength(JSON.stringify(output),"utf8")+1>2*1024*1024) return this.finish(row.record_id,output?.status==="cancelled"?"cancelled":"failed",now.toISOString());
      const spoken=output.text.replace(/\s+/gu," ").trim();
      if(!spoken) return this.finish(row.record_id,"failed",now.toISOString());
      const {record}=data;
      if(transcriptOf(record.body).length||summaryOf(record.body)) return this.finish(row.record_id,"cancelled",now.toISOString());
      const language=getSettings(this.db).general.language;
      const locale=language==="ko"||language==="ja"?language:"en";
      // The current file helper does not diarize. "Speech" is a neutral source label, not a speaker identification.
      const transcript=withTranscript(record.body,[{speaker:"Speech",text:spoken}],TRANSCRIPT_HEADINGS[locale]);
      const notes=pickedNotes([{speaker:"",text:spoken}]);
      const text=[notes.decisions,notes.todos,notes.points].flatMap((items,i)=>items.length?
        [`**${labels[locale][i]}**\n\n${items.map(item=>"- "+item).join("\n")}`]:[]).join("\n\n");
      const body=text?withSummary(transcript,text,SUMMARY_HEADINGS[locale]):transcript;
      // Recheck the physical source immediately before publishing (the DB lock protects record/settings, not an external file writer).
      if(!this.valid(row))return this.finish(row.record_id,"cancelled",now.toISOString());
      // Both publication and the durable success receipt are one SQLite transaction; preserve history without nesting transactions.
      noteEdit(this.db.sqlite,record.id,"solum", [["body",body]]);
      this.db.updateRecord(record.id,{body});
      return this.finish(row.record_id,text?"done":"no_summary",now.toISOString());
    });
  }

  /** A stable completion notice; no audio, transcript or private source digest leaves this local record. */
  notices():{id:string;at:string;recordId:string;title:string}[] {
    return (this.db.sqlite.prepare("SELECT record_id,finished_at FROM meeting_completion WHERE state='done' AND workspace_key=? ORDER BY finished_at DESC").all(workspaceKey(this.db)) as {record_id:string;finished_at:string}[])
      .flatMap(row=>{
        const record=this.db.getRecord(row.record_id);
        return record&&summaryOf(record.body)?[{id:`meeting-summary:${row.record_id}`,at:row.finished_at,recordId:row.record_id,title:record.title}]:[];
      });
  }
  /** At-most-once announcement across windows/restarts. The bell remains regardless of delivery. */
  claimNotice(id:string,now=new Date()):boolean {
    return this.db.transaction(()=>{
      const row=this.row(id), record=row&&this.db.getRecord(id);
      if(!row||row.state!=="done"||row.workspace_key!==workspaceKey(this.db)||!record||!summaryOf(record.body)) return false;
      return this.db.sqlite.prepare("UPDATE meeting_completion SET notice_claimed_at=? WHERE record_id=? AND notice_claimed_at IS NULL").run(now.toISOString(),id).changes===1;
    });
  }
}
