import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { assertConnectorAccountId, LEGACY_CONNECTOR_ACCOUNT_ID } from "./connectorStore.js";

/**
 * The Google Drive Picker's picked-file registry (#521, slice 3h of docs/research/connector-catalog.md).
 *
 * The `drive.file` scope lets Solum see only the files the user opened with Solum's picker (or that Solum created).
 * Until the Picker page itself is built, this store is where the files the user explicitly picked are kept so that a
 * later slice can show them and read them: one row per picked file in One DB (`drive_picked_files`), holding only
 * Google's file id, the name and MIME type the Picker gave, and when the user picked it.
 *
 * What is never here: the file's content, a token, a secret or the address of the Google account. Only the three
 * fields of `pickedDriveFileInputOf` are read; any other field a caller passes (a body, a token, an account) is
 * ignored and never written. The table holds no column for them.
 *
 * The selection belongs to this device's Google connection and to this workspace: the table is in `NOT_SYNCED` and
 * `LEFT_TABLES` (never exported, never synced), `clearRestoredPickedDriveFiles` empties it on a restore, and
 * `GoogleConnection.disconnect()` clears it when the Google account is disconnected (Google ends the `drive.file`
 * grant then anyway, so the ids mean nothing afterwards).
 *
 * Every input is bounded: a file id is `[A-Za-z0-9_-]{1,256}`, a name is one line of at most 300 characters
 * (NFC-normalized, control and format characters turned into spaces, runs of blanks collapsed) and a MIME type is a
 * lower-cased `type/subtype` of at most 200 characters. Picking the same file again is idempotent (one row per file);
 * a workspace keeps at most `maxFiles` picked files and a pick of a new file beyond that is refused, never dropped
 * silently.
 */

export const PICKED_DRIVE_FILE_LIMITS = {
  fileId: 256,
  name: 300,
  mimeType: 200,
  /** Most picked files one workspace keeps. A pick of a new file beyond it is refused until the user removes one. */
  maxFiles: 200,
  /** Picked files returned when a list call names no limit. */
  listDefault: 50,
  /** Most picked files one list call returns. */
  listMax: 200,
} as const;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS drive_picked_files (
  account_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  name TEXT,
  mime_type TEXT,
  picked_at TEXT NOT NULL,
  PRIMARY KEY (account_id, file_id)
);`;

const FILE_ID = /^[A-Za-z0-9_-]{1,256}$/;
const MIME_TYPE = /^[a-z0-9.+-]+\/[a-z0-9.+-]{1,100}$/;
/** Control characters (C0, DEL, C1) and format characters (bidi overrides and the like). */
const CONTROL = /[\p{Cc}\p{Cf}]/gu;

/** One file the user picked in the Google Drive Picker. */
export interface PickedDriveFile {
  /** Google's id of the picked file. */
  fileId: string;
  /** The file's name at the pick: one line, at most 300 characters. */
  name?: string;
  /** The file's MIME type at the pick, lower-cased (for example `application/pdf`). */
  mimeType?: string;
  /** When the user picked the file, in UTC ISO 8601. */
  pickedAt: string;
}

/** What a pick may carry. Any other field is ignored and never stored. */
export interface PickDriveFileInput {
  fileId: string;
  name?: string;
  mimeType?: string;
}

export interface PickDriveFileResult {
  file: PickedDriveFile;
  /** False when the file was already in the registry: picking it again keeps one row. */
  created: boolean;
}

/** A pick the registry refuses for what it is, not for a bad field: the list is full. */
export class PickedDriveFilesError extends Error {
  constructor(message: string, readonly code: "limit_reached" = "limit_reached") {
    super(message);
    this.name = "PickedDriveFilesError";
  }
}

/** Google's file id: `A-Z a-z 0-9 _ -`, at most 256 characters. Anything else is refused. */
export function cleanPickedDriveFileId(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("A Google Drive file id must be text.");
  const id = value.trim();
  if (!FILE_ID.test(id)) throw new TypeError("That is not a Google Drive file id.");
  return id;
}

/** One line, NFC-normalized, control and format characters turned into spaces, at most 300 characters. */
export function cleanPickedDriveFileName(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError("The Google Drive file name must be text.");
  const name = value.normalize("NFC").replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, PICKED_DRIVE_FILE_LIMITS.name).trim();
  return name || undefined;
}

/** A lower-cased MIME type (`type/subtype`, parameters dropped), at most 200 characters. */
export function cleanPickedDriveFileMime(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError("The Google Drive MIME type must be text.");
  const bare = value.replace(CONTROL, " ").replace(/\s+/g, " ").trim().toLowerCase().split(";")[0]!.trim();
  if (!bare) return undefined;
  if (bare.length > PICKED_DRIVE_FILE_LIMITS.mimeType || !MIME_TYPE.test(bare)) throw new TypeError("That is not a MIME type.");
  return bare;
}

/**
 * Validates what a pick carries and returns only the clean fields. Only `fileId`, `name` and `mimeType` are read; a
 * body, a token, an account address or anything else on the input is ignored and never reaches the store.
 */
export function pickedDriveFileInputOf(input: unknown): PickDriveFileInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("A picked Google Drive file must be an object.");
  const raw = input as Record<string, unknown>;
  const fileId = cleanPickedDriveFileId(raw.fileId);
  const name = cleanPickedDriveFileName(raw.name);
  const mimeType = cleanPickedDriveFileMime(raw.mimeType);
  return { fileId, ...(name !== undefined && { name }), ...(mimeType !== undefined && { mimeType }) };
}

type Row = Record<string, unknown>;

function fileOf(row: Row): PickedDriveFile {
  return {
    fileId: row.file_id as string,
    ...(typeof row.name === "string" && row.name && { name: row.name }),
    ...(typeof row.mime_type === "string" && row.mime_type && { mimeType: row.mime_type }),
    pickedAt: row.picked_at as string,
  };
}

export class PickedDriveFiles {
  constructor(private readonly db: OneDb, private readonly now: () => number = Date.now, readonly accountId: string = LEGACY_CONNECTOR_ACCOUNT_ID) {
    assertConnectorAccountId(accountId);
    db.transaction(() => {
      db.sqlite.exec(SCHEMA);
      if (db.sqlite.prepare("PRAGMA table_info(drive_picked_files)").all().some(column => column.name === "account_id")) return;
      db.sqlite.exec("ALTER TABLE drive_picked_files RENAME TO drive_picked_files_single_account");
      db.sqlite.exec(SCHEMA);
      db.sqlite.prepare("INSERT INTO drive_picked_files (account_id, file_id, name, mime_type, picked_at) SELECT ?, file_id, name, mime_type, picked_at FROM drive_picked_files_single_account").run(LEGACY_CONNECTOR_ACCOUNT_ID);
      db.sqlite.exec("DROP TABLE drive_picked_files_single_account");
    });
  }

  belongsTo(db: OneDb): boolean { return this.db === db; }

  /** The picked files, newest pick first. 1 to 200 at a time (50 by default). */
  list(options: { limit?: number } = {}): PickedDriveFile[] {
    const limit = options.limit ?? PICKED_DRIVE_FILE_LIMITS.listDefault;
    if (!Number.isInteger(limit) || limit < 1 || limit > PICKED_DRIVE_FILE_LIMITS.listMax) {
      throw new RangeError(`limit must be 1 to ${PICKED_DRIVE_FILE_LIMITS.listMax}.`);
    }
    return (this.db.sqlite.prepare("SELECT * FROM drive_picked_files WHERE account_id = ? ORDER BY picked_at DESC, rowid DESC LIMIT ?").all(this.accountId,limit) as Row[]).map(fileOf);
  }

  /** How many picked files are kept now. */
  count(): number {
    return Number((this.db.sqlite.prepare("SELECT COUNT(*) AS n FROM drive_picked_files WHERE account_id = ?").get(this.accountId) as Row).n);
  }

  /** One picked file, when it was picked. A bad file id is refused with a TypeError. */
  get(fileId: string): PickedDriveFile | undefined {
    const id = cleanPickedDriveFileId(fileId);
    const row = this.db.sqlite.prepare("SELECT * FROM drive_picked_files WHERE account_id = ? AND file_id = ?").get(this.accountId,id) as Row | undefined;
    return row ? fileOf(row) : undefined;
  }

  /**
   * Whether this file id is in the registry right now, read fresh from One DB. A value that is not a valid Google
   * file id is simply not picked (false), never an error: the read path asks this per call and fails closed.
   */
  has(fileId: string): boolean {
    if (typeof fileId !== "string") return false;
    let id: string;
    try { id = cleanPickedDriveFileId(fileId); } catch { return false; }
    return this.db.sqlite.prepare("SELECT 1 FROM drive_picked_files WHERE account_id = ? AND file_id = ?").get(this.accountId,id) !== undefined;
  }

  /** Every picked file id right now, newest pick first. */
  ids(): string[] {
    return (this.db.sqlite.prepare("SELECT file_id FROM drive_picked_files WHERE account_id = ? ORDER BY picked_at DESC, rowid DESC").all(this.accountId) as Row[]).map((row) => row.file_id as string);
  }

  /**
   * Records a file the user picked in the Google Drive Picker. Picking the same file again is idempotent: one row per
   * file, the cleaned name and MIME type are refreshed when given (kept as they were when left out) and `pickedAt`
   * moves to now, with `created: false`. A new file beyond `maxFiles` is refused with `PickedDriveFilesError`
   * (`limit_reached`); nothing is dropped to make room.
   */
  pick(input: PickDriveFileInput, options: { at?: number } = {}): PickDriveFileResult {
    const clean = pickedDriveFileInputOf(input);
    return this.db.transaction(() => {
      const existing = this.get(clean.fileId);
      if (!existing && Number(this.db.sqlite.prepare("SELECT COUNT(*) AS n FROM drive_picked_files").get()?.n) >= PICKED_DRIVE_FILE_LIMITS.maxFiles) {
        throw new PickedDriveFilesError(`Solum keeps at most ${PICKED_DRIVE_FILE_LIMITS.maxFiles} picked Google Drive files. Remove one first.`);
      }
      const at = new Date(options.at ?? this.now()).toISOString();
      const name = clean.name ?? existing?.name ?? null;
      const mimeType = clean.mimeType ?? existing?.mimeType ?? null;
      if (existing) {
        this.db.sqlite.prepare("UPDATE drive_picked_files SET name = ?, mime_type = ?, picked_at = ? WHERE account_id = ? AND file_id = ?").run(name, mimeType, at, this.accountId, clean.fileId);
      } else {
        this.db.sqlite.prepare("INSERT INTO drive_picked_files (account_id, file_id, name, mime_type, picked_at) VALUES (?, ?, ?, ?, ?)").run(this.accountId, clean.fileId, name, mimeType, at);
      }
      const file: PickedDriveFile = {
        fileId: clean.fileId,
        ...(name && { name }),
        ...(mimeType && { mimeType }),
        pickedAt: at,
      };
      return { file, created: !existing };
    });
  }

  /** Removes one picked file. Returns whether a row was there; removing a file that is not kept is not an error. */
  remove(fileId: string): boolean {
    const id = cleanPickedDriveFileId(fileId);
    return Number(this.db.sqlite.prepare("DELETE FROM drive_picked_files WHERE account_id = ? AND file_id = ?").run(this.accountId,id).changes) > 0;
  }

  /** Removes every picked file and returns how many there were. */
  clear(): number {
    return Number(this.db.sqlite.prepare("DELETE FROM drive_picked_files WHERE account_id = ?").run(this.accountId).changes);
  }
}

const hasTable = (sqlite: DatabaseSync, name: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name);

/**
 * In a database that a restore has put in place: the picked files start over empty. A pick belonged to the Google
 * connection of this device (whose tokens are not in a backup either) and to this workspace's `drive.file` grant,
 * so nothing picked before a restore counts after it.
 */
export function clearRestoredPickedDriveFiles(sqlite: DatabaseSync): void {
  if (hasTable(sqlite, "drive_picked_files")) sqlite.exec("DELETE FROM drive_picked_files");
}
