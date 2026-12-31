import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { enrollMeetingCompletion } from "./meetingCompletion.js";
import { assertRoomToStart, isLastRoom, NoSpaceError } from "../db/diskSpace.js";
import type { OneDb } from "../db/oneDb.js";
import { IncognitoError, isIncognito } from "../incognito/session.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { told } from "../texts.js";
import type { OneDbRecord } from "../types.js";
import { replaceFileSync } from "../replaceFile.js";

/** Audio as it comes from the microphone, 16-bit samples of one channel. It is whole at every moment, unlike a compressed file. */
export const AUDIO = { rate: 16_000, bytesPerSecond: 32_000, type: "audio/wav" } as const;
export const RECORDING_LIMITS = { seconds: 4 * 3600, pieceBytes: 4 * 1024 * 1024 };
/** A window that records says something at least this often, also while it pauses. */
const ALIVE_MS = 60_000;
const HEADER = 44;
/** What a window can choose for itself, so that it can end what it started also when the answer never came. */
const LEASE = /^[\w-]{20,80}$/;
export const RECORDINGS_FOLDER = "recordings";
/** Where the audio is while it is being made, and where it is in the end, in the workspace. */
export const recordingPaths = (attachmentId: string) => ({ live: `${RECORDINGS_FOLDER}/${attachmentId}.wav`, kept: `uploads/${attachmentId}-recording.wav` });

/** `lane` can only be 1, so there is never a second recording. The record cannot be deleted before its recording has ended. */
export const RECORDINGS_SCHEMA = `
CREATE TABLE IF NOT EXISTS recordings (
  lane INTEGER PRIMARY KEY CHECK (lane = 1),
  record_id TEXT NOT NULL REFERENCES records(id),
  lease TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  heard_at TEXT NOT NULL
);
`;

interface Row { recordId: string; lease: string; attachmentId: string; bytes: number; startedAt: string; heardAt: string }

export interface RecordingState {
  recordId: string;
  title: string;
  startedAt: string;
  /** How much of it is kept. */
  ms: number;
  /** False when the window that recorded has not been heard of for a while. */
  alive: boolean;
}

export function wavHeader(bytes: number): Buffer {
  const header = Buffer.alloc(HEADER);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + bytes, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(AUDIO.rate, 24);
  header.writeUInt32LE(AUDIO.bytesPerSecond, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(bytes, 40);
  return header;
}

/** A write can take less than it was given, and then the rest is still to do. */
function writeFully(file: number, bytes: Uint8Array, position: number): void {
  for (let done = 0; done < bytes.byteLength;) {
    const written = writeSync(file, bytes, done, bytes.byteLength - done, position + done);
    if (!written) throw new Error("The disk took nothing of the recording.");
    done += written;
  }
}

/**
 * The one recording that is being made. Its audio is in a file from the first seconds on, so a window that is closed, a crash or a full
 * disk loses only what was not sent yet. It becomes an attachment of the meeting's record when it ends. Every step has the database
 * for itself from its first look to its last change, so two programs never work on the same file.
 */
export class Recordings {
  constructor(private readonly db: OneDb) {}

  private row(): Row | undefined {
    return this.db.sqlite.prepare("SELECT record_id AS recordId, lease, attachment_id AS attachmentId, bytes, started_at AS startedAt, heard_at AS heardAt FROM recordings").get() as Row | undefined;
  }

  private files({ attachmentId }: Row) {
    const { live, kept } = recordingPaths(attachmentId);
    return { live: join(this.db.workspaceDir, live), relativePath: kept, kept: join(this.db.workspaceDir, kept) };
  }

  state(now = Date.now()): RecordingState | null {
    const row = this.row();
    return row ? {
      recordId: row.recordId, title: this.db.getRecord(row.recordId)?.title ?? "", startedAt: row.startedAt,
      ms: Math.round(row.bytes / AUDIO.bytesPerSecond * 1000), alive: now - Date.parse(row.heardAt) < ALIVE_MS,
    } : null;
  }

  /**
   * Makes the record of the meeting. The lease is only for who started it. The same start again is the same recording. An earlier one
   * that nobody makes any more is finished first.
   */
  start(title: string, now = new Date(), lease = randomBytes(18).toString("base64url")): { record: OneDbRecord; lease: string } {
    if (!LEASE.test(lease)) throw new TypeError("lease must be 20 to 80 letters and digits.");
    return this.db.transaction(() => this.begin(title, now, lease));
  }

  /** Trusted native automatic capture never adopts or finalizes an existing (even abandoned) manual recording. */
  startNative(title: string, expectedWorkspace: string, preflight: () => boolean, now = new Date(), lease = randomBytes(18).toString("base64url")): { record: OneDbRecord; lease: string } {
    if (!LEASE.test(lease)) throw new TypeError("Invalid native recording lease.");
    return this.db.transaction(() => {
      if (workspaceKey(this.db) !== expectedWorkspace || this.row() || !preflight()) throw new Error("Native recording no longer allowed.");
      return this.begin(title, now, lease);
    });
  }

  nativeOwner(lease: string, expectedWorkspace: string): boolean {
    return workspaceKey(this.db) === expectedWorkspace && this.row()?.lease === lease;
  }

  /** Recheck the exact workspace, lease and native admission under the write lock. */
  addNative(lease: string, expectedWorkspace: string, offset: number, audio: Uint8Array, preflight: () => boolean, now = new Date()): { bytes: number } {
    return this.db.transaction(() => {
      if (!this.nativeOwner(lease, expectedWorkspace) || !preflight()) throw new Error("Native recording no longer allowed.");
      return this.put(lease, offset, audio, now);
    });
  }

  /** A restored workspace or another owner's recording must not be finished by an old native callback. */
  finishNative(lease: string, expectedWorkspace: string, normalComplete: boolean, now = new Date()): {record:OneDbRecord|null;complete:boolean} {
    return this.db.transaction(() => {
      if (!this.nativeOwner(lease, expectedWorkspace)) throw new Error("Native recording ownership changed.");
      const row=this.mine(lease),record=this.finish(now,normalComplete===true);
      // The exact owned attachment and byte count, never rounded missing ms or
      // another uploaded audio attachment, establish full completion.
      const sound=record?.attachments.find(a=>a.id===row.attachmentId);
      return {record,complete:normalComplete===true&&row.bytes>0&&sound?.relativePath===recordingPaths(row.attachmentId).kept&&sound.sizeBytes===HEADER+row.bytes};
    });
  }

  private begin(title: string, now: Date, lease: string): { record: OneDbRecord; lease: string } {
    this.allowed();
    const mine = this.row();
    if (mine?.lease === lease) return { record: this.db.getRecord(mine.recordId)!, lease };
    const before = this.state(now.getTime());
    if (before?.alive) throw told(Error, "Another recording is still running. End it first.");
    assertRoomToStart(this.db);
    if (before) this.finish();
    const row: Row = { recordId: randomUUID(), lease, attachmentId: randomUUID(), bytes: 0, startedAt: now.toISOString(), heardAt: now.toISOString() };
    const { live } = this.files(row);
    mkdirSync(dirname(live), { recursive: true, mode: 0o700 });
    const file = openSync(live, "wx", 0o600);
    try {
      writeFully(file, wavHeader(0), 0);
    } finally {
      closeSync(file);
    }
    try {
      const record = this.db.createRecord({ id: row.recordId, type: "event", title, startAt: row.startedAt, provenance: "user_direct", properties: { kind: "meeting" } });
      this.db.sqlite.prepare("INSERT INTO recordings (lane, record_id, lease, attachment_id, started_at, heard_at) VALUES (1, ?, ?, ?, ?, ?)")
        .run(row.recordId, row.lease, row.attachmentId, row.startedAt, row.heardAt);
      return { record, lease };
    } catch (error) {
      rmSync(live, { force: true });
      throw error;
    }
  }

  /**
   * Adds a piece at its place and tells how much is kept by then. The same piece again changes nothing, because an answer can get lost.
   * Other audio at a place that is kept is refused. An empty one only says that the window is still there.
   */
  add(lease: string, offset: number, audio: Uint8Array, now = new Date()): { bytes: number } {
    return this.db.transaction(() => this.put(lease, offset, audio, now));
  }

  private put(lease: string, offset: number, audio: Uint8Array, now: Date): { bytes: number } {
    const row = this.mine(lease);
    this.allowed();
    if (audio.byteLength % 2 || audio.byteLength > RECORDING_LIMITS.pieceBytes) throw told(TypeError, "This piece of the recording is not audio that Solum can keep.");
    if (offset > row.bytes || offset < 0 || offset % 2) throw told(TypeError, "A piece of the recording before this one is missing.");
    const end = Math.max(row.bytes, offset + audio.byteLength);
    if (end > RECORDING_LIMITS.seconds * AUDIO.bytesPerSecond) throw told(TypeError, "A recording can be {hours} hours long.", { hours: RECORDING_LIMITS.seconds / 3600 });
    if (audio.byteLength) {
      const file = openSync(this.files(row).live, "r+");
      try {
        // Nothing goes behind a gap, and nothing that is not there is confirmed, also when it was only silence.
        if (fstatSync(file).size < HEADER + row.bytes) throw told(Error, "Stale recording: a part of what was kept is missing on the disk. Nothing was added to it.");
        const known = Buffer.alloc(Math.min(row.bytes - offset, audio.byteLength));
        for (let done = 0; done < known.length;) {
          const read = readSync(file, known, done, known.length - done, HEADER + offset + done);
          if (!read) throw told(Error, "Stale recording: a part of what was kept is missing on the disk. Nothing was added to it.");
          done += read;
        }
        if (!known.equals(audio.subarray(0, known.length))) throw told(Error, "Stale piece of the recording: other sound is kept at its place.");
        if (end > row.bytes) writeFully(file, audio.subarray(row.bytes - offset), HEADER + row.bytes);
        if (end > row.bytes) {
          // The file can be played as it is, whatever happens next.
          writeFully(file, wavHeader(end), 0);
          fsyncSync(file);
        }
      } finally {
        closeSync(file);
      }
    }
    this.db.sqlite.prepare("UPDATE recordings SET bytes = ?, heard_at = ? WHERE lease = ?").run(end, now.toISOString(), lease);
    return { bytes: end };
  }

  /** What was recorded before can still be finished. */
  private allowed(): void {
    if (isIncognito(this.db)) throw told(IncognitoError, "Solum is incognito, so it records nothing. Leave that first.");
  }

  private mine(lease: string): Row {
    const row = this.row();
    if (!row && isLastRoom(this.db)) throw told(NoSpaceError, "The disk is almost full, so this recording was ended. What was recorded until then is kept.");
    if (!row || row.lease !== lease) throw told(Error, "Stale recording: it was ended somewhere else. What came until then is kept.");
    return row;
  }

  /** Ends it, for who holds the lease. Null when nothing was recorded, and then there is no record either. */
  stop(lease: string, now = new Date(), confirmedComplete = false,language?:string): OneDbRecord | null {
    return this.db.transaction(() => { this.mine(lease); return this.finish(now,confirmedComplete===true,language); });
  }

  /** Ends the recording of this record without its lease, because a user asked for it in another window, or the window is gone. */
  end(recordId: string, now = new Date()): OneDbRecord | null {
    return this.db.transaction(() => {
      const row = this.row();
      if (row?.recordId !== recordId) throw told(Error, "Stale recording: it was ended somewhere else. What came until then is kept.");
      return this.finish(now.getTime() - Date.parse(row.heardAt) < ALIVE_MS ? now : new Date(row.heardAt));
    });
  }

  /**
   * A recording that is running goes on when everything else that can wait has stopped: nobody can say it again, and an hour of it
   * takes 115 MB. It ends, whole and as an attachment, before the disk is so full that this could fail.
   */
  endOnLastRoom(now = new Date()): boolean {
    const running = isLastRoom(this.db) ? this.row() : undefined;
    if (running) this.end(running.recordId, now);
    return !!running;
  }

  /**
   * Can be done again when it was interrupted anywhere. A record of which something was recorded always stays. When its sound is not
   * there, or not all of it, it says how much is missing.
   */
  private finish(now?: Date,ownedStop=false,language?:string): OneDbRecord | null {
    const row = this.row()!, { live, kept, relativePath } = this.files(row);
    const endAt = (now ?? new Date(row.heardAt)).toISOString();
    if (existsSync(live) && row.bytes) {
      const file = openSync(live, "r+");
      let bytes: number;
      try {
        // Never more than was confirmed, and never more than is there.
        bytes = Math.max(0, Math.min(row.bytes, fstatSync(file).size - HEADER));
        ftruncateSync(file, HEADER + bytes);
        writeFully(file, wavHeader(bytes), 0);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      mkdirSync(dirname(kept), { recursive: true });
      replaceFileSync(live, kept);
    }
    const found = existsSync(kept) ? Math.max(0, statSync(kept).size - HEADER) : 0, before = this.db.getRecord(row.recordId)!;
    this.db.sqlite.prepare("DELETE FROM recordings").run();
    let record: OneDbRecord | null = null;
    // Without sound from the start, only a record that somebody has written in stays.
    if (!row.bytes && !before.body.trim() && !before.attachments.length) this.db.deleteRecord(row.recordId);
    else {
      if (found) {
        const name = `${before.title.replace(/[/\\]/g, "-").slice(0, 120)}.wav`;
        this.db.listFile({ id: row.attachmentId, name, mimeType: AUDIO.type, sizeBytes: HEADER + found, relativePath, kind: "file", uploadedAt: endAt }, row.recordId);
      }
      const missingMs = Math.round((row.bytes - found) / AUDIO.bytesPerSecond * 1000);
      record = this.db.updateOwnRecord(row.recordId, { endAt, ...(missingMs > 0 && { properties: { ...before.properties, missingRecordingMs: missingMs } }) });
    }
    if(ownedStop&&record&&found===row.bytes&&found>0) enrollMeetingCompletion(this.db,record,row.attachmentId,endAt,language);
    rmSync(live, { force: true });
    return record;
  }
}
