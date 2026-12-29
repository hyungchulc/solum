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
import { SUMMARY_HEADINGS, TRANSCRIPT_HEADINGS, TRANSCRIPT_LIMITS, summaryOf, transcriptOf, withSummary, withTranscript, type SpokenLine } from "./transcript.js";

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
  problem TEXT,
  language TEXT,
  asked INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
${Object.entries({insert:"NEW.key",delete:"OLD.key",update:"OLD.value <> NEW.value AND NEW.key"}).map(([write,key])=>`
CREATE TRIGGER IF NOT EXISTS meeting_completion_policy_${write} AFTER ${write} ON settings WHEN ${key}='${CHOICE}'
BEGIN UPDATE meeting_completion_policy SET generation=generation+1 WHERE lane=1; END;
`).join("")}`;

/** For a workspace that has the table from before. */
export function addMeetingCompletionColumns(add:(table:string,column:string,type:string)=>void):void {
  add("meeting_completion","problem","TEXT");add("meeting_completion","language","TEXT");add("meeting_completion","asked","INTEGER NOT NULL DEFAULT 0");
}

/** Why there is no transcript yet, for the page to say it. The first three can change without Solum, so the recording waits for them. */
export type SpeechProblem = "permission"|"denied"|"restricted"|"language"|"silent"|"failed";
export type MeetingCompletionState = "waiting_transcript"|"transcribing"|"done"|"no_summary"|"cancelled"|"failed";
export interface MeetingCompletionStatus { state:MeetingCompletionState; createdAt:string; finishedAt?:string; problem?:SpeechProblem; language?:string }
export interface MeetingTranscriptSource {
  recordId:string; attachmentId:string; workspaceKey:string;
  /** Exact sealed file in this workspace. Only a trusted native host receives this. */
  relativePath:string; sizeBytes:number;
  /** What is spoken, such as "ko-KR", when the app has said so. */
  language?:string;
}
export interface MeetingTranscriptClaim extends MeetingTranscriptSource {
  claim:string; sourceDigest:string;
}
type Row = { record_id:string; attachment_id:string; workspace_key:string; generation:number; record_revision:string;
  file_identity:string; state:MeetingCompletionState; claim:string|null; claim_at:string|null; claim_expires_at:string|null; source_digest:string|null; created_at:string;
  finished_at:string|null; notice_claimed_at:string|null; problem:SpeechProblem|null; language:string|null; asked:number };
const LANGUAGE=/^[a-z]{2,3}-[A-Z]{2}$/;
const CLAIM_MS=150_000; // #301 recognition at most 120s plus bounded host startup.
const hex64 = /^[0-9a-f]{64}$/;
const hash = (value:unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function policy(db:OneDb) {
  workspaceKey(db);
  const row=db.sqlite.prepare(`SELECT (SELECT value FROM settings WHERE key=?) AS choice,
    (SELECT generation FROM meeting_completion_policy WHERE lane=1) AS generation,
    (SELECT value FROM settings WHERE key=?) AS workspace_generation`).get(CHOICE,GENERATION_KEY)!;
  const safe=isSafeMode(db.workspaceDir);
  // On from the start: nothing of it leaves this computer. Only a choice of the user switches it off.
  return { allowed:(row.choice===null||row.choice==='"solum-local"')&&!safe, safe, generation:Number(row.generation),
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
      // Not the name and the notes: those can be written while it is transcribed, and the transcript is put beside them.
      revision:hash([record.id,record.endAt,attachment.id,attachment.relativePath,attachment.sizeBytes])};
  } catch {return undefined;}
}
const statusOf = (row:Row):MeetingCompletionStatus=>({state:row.state,createdAt:row.created_at,...(row.finished_at&&{finishedAt:row.finished_at}),...(row.problem&&{problem:row.problem}),...(row.language&&{language:row.language})});
const MISSING={en:"(This part could not be transcribed.)",ko:"(이 부분은 받아쓰지 못했습니다.)",ja:"（この部分は文字に起こせませんでした。）"} as const;
const labels={en:["Decisions","To do","Main points"],ko:["결정 사항","할 일","주요 내용"],ja:["決定事項","やること","主なポイント"]} as const;

/** Enroll only a successful, exact-lease finalization; called inside its DB transaction. No generic record update calls this. */
export function enrollMeetingCompletion(db:OneDb,record:OneDbRecord,attachmentId:string,now:string,language?:string):void {
  const current=policy(db), owned=source(db,record,attachmentId);
  if(!current.allowed||!owned||transcriptOf(record.body).length||summaryOf(record.body)) return;
  db.sqlite.prepare(`INSERT OR IGNORE INTO meeting_completion (record_id, attachment_id, workspace_key, generation,
    record_revision, file_identity, state, created_at, language) VALUES(?,?,?,?,?,?,'waiting_transcript',?,?)`)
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
  private finish(id:string,state:MeetingCompletionState,at:string,problem?:SpeechProblem) {
    this.db.sqlite.prepare("UPDATE meeting_completion SET state=?,finished_at=?,problem=? WHERE record_id=?").run(state,at,problem??null,id);
    return statusOf(this.row(id)!);
  }
  private valid(row:Row) {
    const current=policy(this.db);
    if(current.safe||current.workspaceKey!==row.workspace_key) return undefined;
    // What the user has asked for on the page goes on, also when it is not done for every recording.
    if(!row.asked&&(!current.allowed||current.generation!==row.generation)) return undefined;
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
      if(this.expired(row,now)) return this.finish(id,"failed",now.toISOString(),"failed");
      return statusOf(row);
    });
  }

  private recordingOf(record:OneDbRecord|null) {
    const file=record?.attachments.find(({id,relativePath})=>relativePath===`uploads/${id}-recording.wav`);
    const owned=record&&file&&!transcriptOf(record.body).length&&!summaryOf(record.body)?source(this.db,record,file.id):undefined;
    return owned&&!isSafeMode(this.db.workspaceDir)?owned:undefined;
  }
  /** Whether this meeting has a recording of Solum and no transcript yet, so that `ask` can begin with it. */
  canAsk(id:string):boolean {return !!this.recordingOf(this.db.getRecord(id));}
  /** The user wants this recording transcribed, for the first time or again. One that is at work goes on. */
  ask(id:string,language?:string,now=new Date()):MeetingCompletionStatus|null {
    if(language!==undefined&&!LANGUAGE.test(language))throw new TypeError("language must be such as ko-KR.");
    return this.db.transaction(()=>{
      const old=this.row(id);
      if(old?.state==="transcribing"&&this.valid(old)&&!this.expired(old,now))return statusOf(old);
      const owned=this.recordingOf(this.db.getRecord(id));
      if(!owned)return old?.state==="done"||old?.state==="no_summary"?statusOf(old):null;
      const current=policy(this.db);
      this.db.sqlite.prepare(`INSERT OR REPLACE INTO meeting_completion (record_id, attachment_id, workspace_key, generation,
        record_revision, file_identity, state, created_at, language, asked) VALUES(?,?,?,?,?,?,'waiting_transcript',?,?,1)`)
        .run(id,owned.attachment.id,current.workspaceKey,current.generation,owned.revision,owned.identity,now.toISOString(),language??old?.language??null);
      return statusOf(this.row(id)!);
    });
  }
  /** What waits, oldest first: everything after a start, when nobody can be at work any more, or what waits for the permission that was just given. */
  waiting(which:"start"|"permission"):string[] {
    return this.db.transaction(()=>{
      if(which==="start")this.db.sqlite.prepare("UPDATE meeting_completion SET state='waiting_transcript',claim=NULL,claim_at=NULL,claim_expires_at=NULL WHERE state='transcribing'").run();
      return (this.db.sqlite.prepare(`SELECT record_id FROM meeting_completion WHERE state='waiting_transcript'${which==="start"?"":" AND problem IS NOT NULL"} ORDER BY created_at`).all() as {record_id:string}[]).map(row=>row.record_id);
    });
  }
  /** A long recording takes longer than one claim lasts. False when it is not wanted any more. */
  renew(claim:MeetingTranscriptClaim,now=new Date()):boolean {
    return this.db.transaction(()=>{
      const row=this.row(claim.recordId);
      if(!row||row.claim!==claim.claim||row.state!=="transcribing"||this.expired(row,now))return false;
      if(!this.valid(row)){this.finish(row.record_id,"cancelled",now.toISOString());return false;}
      this.db.sqlite.prepare("UPDATE meeting_completion SET claim_at=?,claim_expires_at=? WHERE record_id=?").run(now.toISOString(),new Date(now.getTime()+CLAIM_MS).toISOString(),row.record_id);
      return true;
    });
  }
  /** It cannot go on. What only the user can allow lets it wait, and everything else ends it until the user tries again. */
  stopped(claim:MeetingTranscriptClaim,problem:SpeechProblem,now=new Date()):void {
    this.db.transaction(()=>{
      const row=this.row(claim.recordId);
      if(!row||row.claim!==claim.claim||row.state!=="transcribing")return;
      if(problem==="permission"||problem==="denied"||problem==="restricted")
        this.db.sqlite.prepare("UPDATE meeting_completion SET state='waiting_transcript',claim=NULL,claim_at=NULL,claim_expires_at=NULL,problem=? WHERE record_id=?").run(problem,row.record_id);
      else this.finish(row.record_id,"failed",now.toISOString(),problem);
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
      return {recordId:id,attachmentId:row.attachment_id,workspaceKey:row.workspace_key,relativePath:valid.owned.attachment.relativePath,sizeBytes:valid.owned.attachment.sizeBytes,...(row.language&&{language:row.language})};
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
      this.db.sqlite.prepare("UPDATE meeting_completion SET state='transcribing',problem=NULL,claim=?,claim_at=?,claim_expires_at=?,source_digest=? WHERE record_id=?").run(claim,now.toISOString(),new Date(now.getTime()+CLAIM_MS).toISOString(),sourceDigest,id);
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
      // The current file helper does not diarize. "Speech" is a neutral source label, not a speaker identification.
      return this.publish(row,data.record,[{speaker:"Speech",text:spoken}],[],now);
    });
  }
  /** The lines of a recording that was transcribed piece by piece. `missing` are the times of pieces of which nothing could be made. */
  completeLines(claim:MeetingTranscriptClaim,lines:readonly {ms:number;text:string}[],missing:readonly number[]=[],now=new Date()):MeetingCompletionStatus|null {
    return this.db.transaction(()=>{
      const row=this.row(claim.recordId);
      if(!row||row.claim!==claim.claim)return null;
      if(row.state!=="transcribing")return statusOf(row);
      if(this.expired(row,now))return this.finish(row.record_id,"failed",now.toISOString(),"failed");
      const data=this.valid(row);
      if(!data)return this.finish(row.record_id,"cancelled",now.toISOString());
      const spoken=lines.map(({ms,text})=>({ms,speaker:"",text:text.replace(/\s+/gu," ").trim()})).filter(({text})=>text);
      if(!spoken.length)return this.finish(row.record_id,"failed",now.toISOString(),missing.length?"failed":"silent");
      if(spoken.length>TRANSCRIPT_LIMITS.lines||spoken.reduce((sum,{text})=>sum+text.length,0)>TRANSCRIPT_LIMITS.characters)return this.finish(row.record_id,"failed",now.toISOString(),"failed");
      return this.publish(row,data.record,spoken,missing,now);
    });
  }
  /** The caller holds the transaction, and has checked the claim. */
  private publish(row:Row,record:OneDbRecord,spoken:readonly SpokenLine[],missing:readonly number[],now:Date):MeetingCompletionStatus {
    if(transcriptOf(record.body).length||summaryOf(record.body)) return this.finish(row.record_id,"cancelled",now.toISOString());
    const language=getSettings(this.db).general.language;
    // Where the app follows the system, what was spoken says more than nothing about the language to write in.
    const named=language==="system"?row.language?.split("-")[0]:language;
    const locale=named==="ko"||named==="ja"?named:"en";
    const lines=[...spoken,...missing.map(ms=>({ms,speaker:"",text:MISSING[locale]}))].sort((a,b)=>(a.ms??0)-(b.ms??0));
    const transcript=withTranscript(record.body,lines,TRANSCRIPT_HEADINGS[locale]);
    const notes=pickedNotes(spoken.map(({text})=>({speaker:"",text})));
    const text=[notes.decisions,notes.todos,notes.points].flatMap((items,i)=>items.length?
      [`**${labels[locale][i]}**\n\n${items.map(item=>"- "+item).join("\n")}`]:[]).join("\n\n");
    const body=text?withSummary(transcript,text,SUMMARY_HEADINGS[locale]):transcript;
    // Recheck the physical source immediately before publishing (the DB lock protects record/settings, not an external file writer).
    if(!this.valid(row))return this.finish(row.record_id,"cancelled",now.toISOString());
    // Both publication and the durable success receipt are one SQLite transaction; preserve history without nesting transactions.
    noteEdit(this.db.sqlite,record.id,"solum", [["body",body]]);
    this.db.updateRecord(record.id,{body});
    return this.finish(row.record_id,text?"done":"no_summary",now.toISOString());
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
