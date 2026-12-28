import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import type { OneDbRecord } from "../types.js";

/** Audio as it comes from the microphone, 16-bit samples of one channel. It is whole at every moment, unlike a compressed file. */
export const AUDIO = { rate: 16_000, bytesPerSecond: 32_000, type: "audio/wav" } as const;
export const RECORDING_LIMITS = { seconds: 4 * 3600, pieceBytes: 4 * 1024 * 1024 };
/** A window that records says something at least this often, also while it pauses. */
const ALIVE_MS = 60_000;
const HEADER = 44;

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

/**
 * The one recording that is being made. Its audio is in a file from the first seconds on, so a window that is closed, a crash or a full
 * disk loses only what was not sent yet. It becomes an attachment of the meeting's record when it ends.
 */
export class Recordings {
  constructor(private readonly db: OneDb) {}

  private row(): Row | undefined {
    return this.db.sqlite.prepare("SELECT record_id AS recordId, lease, attachment_id AS attachmentId, bytes, started_at AS startedAt, heard_at AS heardAt FROM recordings").get() as Row | undefined;
  }

  private files({ recordId, attachmentId }: Row) {
    const relativePath = `uploads/${attachmentId}-recording.wav`;
    return { live: join(this.db.workspaceDir, "recordings", `${attachmentId}.wav`), relativePath, kept: join(this.db.workspaceDir, relativePath), recordId };
  }

  state(now = Date.now()): RecordingState | null {
    const row = this.row();
    return row ? {
      recordId: row.recordId, title: this.db.getRecord(row.recordId)?.title ?? "", startedAt: row.startedAt,
      ms: Math.round(row.bytes / AUDIO.bytesPerSecond * 1000), alive: now - Date.parse(row.heardAt) < ALIVE_MS,
    } : null;
  }

  /** Makes the record of the meeting. The lease is only for who started it. An earlier recording that nobody makes any more is finished first. */
  start(title: string, now = new Date()): { record: OneDbRecord; lease: string } {
    const before = this.state(now.getTime());
    if (before?.alive) throw told(Error, "Another recording is still running. End it first.");
    if (before) this.finish();
    const row: Row = { recordId: randomUUID(), lease: randomBytes(18).toString("base64url"), attachmentId: randomUUID(), bytes: 0, startedAt: now.toISOString(), heardAt: now.toISOString() };
    const { live } = this.files(row);
    mkdirSync(dirname(live), { recursive: true, mode: 0o700 });
    const file = openSync(live, "wx", 0o600);
    try {
      writeSync(file, wavHeader(0));
    } finally {
      closeSync(file);
    }
    try {
      return this.db.transaction(() => {
        const record = this.db.createRecord({ id: row.recordId, type: "event", title, startAt: row.startedAt, provenance: "user_direct", properties: { kind: "meeting" } });
        this.db.sqlite.prepare("INSERT INTO recordings (lane, record_id, lease, attachment_id, started_at, heard_at) VALUES (1, ?, ?, ?, ?, ?)")
          .run(row.recordId, row.lease, row.attachmentId, row.startedAt, row.heardAt);
        return { record, lease: row.lease };
      });
    } catch (error) {
      rmSync(live, { force: true });
      throw error;
    }
  }

  /**
   * Adds a piece at its place and tells how much is kept by then. The same piece again changes nothing, because an answer can get lost.
   * An empty one only says that the window is still there.
   */
  add(lease: string, offset: number, audio: Uint8Array, now = new Date()): { bytes: number } {
    const row = this.mine(lease);
    if (audio.byteLength % 2 || audio.byteLength > RECORDING_LIMITS.pieceBytes) throw told(TypeError, "This piece of the recording is not audio that Solum can keep.");
    if (offset > row.bytes || offset < 0 || offset % 2) throw told(TypeError, "A piece of the recording before this one is missing.");
    const end = Math.max(row.bytes, offset + audio.byteLength);
    if (end > RECORDING_LIMITS.seconds * AUDIO.bytesPerSecond) throw told(TypeError, "A recording can be {hours} hours long.", { hours: RECORDING_LIMITS.seconds / 3600 });
    if (end > row.bytes) {
      const file = openSync(this.files(row).live, "r+");
      try {
        for (let done = row.bytes - offset; done < audio.byteLength;) done += writeSync(file, audio, done, audio.byteLength - done, HEADER + offset + done);
        // The file can be played as it is, whatever happens next.
        writeSync(file, wavHeader(end), 0, HEADER, 0);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
    }
    this.db.sqlite.prepare("UPDATE recordings SET bytes = ?, heard_at = ? WHERE lease = ?").run(end, now.toISOString(), lease);
    return { bytes: end };
  }

  private mine(lease: string): Row {
    const row = this.row();
    if (!row || row.lease !== lease) throw told(Error, "Stale recording: it was ended somewhere else. What came until then is kept.");
    return row;
  }

  /** Ends it, for who holds the lease. Null when nothing was recorded, and then there is no record either. */
  stop(lease: string, now = new Date()): OneDbRecord | null {
    this.mine(lease);
    return this.finish(now);
  }

  /** Ends the recording of this record without its lease, because a user asked for it in another window, or the window is gone. */
  end(recordId: string, now = new Date()): OneDbRecord | null {
    const row = this.row();
    if (row?.recordId !== recordId) throw told(Error, "Stale recording: it was ended somewhere else. What came until then is kept.");
    return this.finish(now.getTime() - Date.parse(row.heardAt) < ALIVE_MS ? now : new Date(row.heardAt));
  }

  /** Can be done again when it was interrupted anywhere. */
  private finish(now?: Date): OneDbRecord | null {
    const row = this.row()!, { live, kept, relativePath } = this.files(row);
    const endAt = (now ?? new Date(row.heardAt)).toISOString();
    if (existsSync(live) && row.bytes) {
      const file = openSync(live, "r+");
      let bytes: number;
      try {
        // Never more than was confirmed, and never more than is there.
        bytes = Math.min(row.bytes, fstatSync(file).size - HEADER);
        ftruncateSync(file, HEADER + bytes);
        writeSync(file, wavHeader(bytes), 0, HEADER, 0);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      mkdirSync(dirname(kept), { recursive: true });
      renameSync(live, kept);
    }
    const there = existsSync(kept);
    const record = this.db.transaction(() => {
      this.db.sqlite.prepare("DELETE FROM recordings").run();
      if (!there) {
        // Without audio, a record that somebody has written in stays.
        const { body } = this.db.getRecord(row.recordId)!;
        if (!body.trim()) { this.db.deleteRecord(row.recordId); return null; }
      } else {
        const title = this.db.getRecord(row.recordId)!.title;
        this.db.listFile({ id: row.attachmentId, name: `${title.replace(/[/\\]/g, "-").slice(0, 120)}.wav`, mimeType: AUDIO.type, sizeBytes: statSync(kept).size, relativePath, kind: "file", uploadedAt: endAt }, row.recordId);
      }
      return this.db.updateRecord(row.recordId, { endAt });
    });
    rmSync(live, { force: true });
    return record;
  }
}
