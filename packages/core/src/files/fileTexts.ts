import type { OneDb } from "../db/oneDb.js";
import type { FileKind, Unread } from "./read.js";

/** What was read in an attached file. It is kept with the file, so that a long one is read once, and goes with it. */
export const FILE_TEXTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS attachment_texts (
  attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  -- Which version of the reader it is from. What an older one has read is read again.
  reader INTEGER NOT NULL,
  kind TEXT NOT NULL,
  -- Why nothing of it can be read, or null.
  unread TEXT,
  text TEXT NOT NULL,
  -- The rest of FileText, as JSON.
  facts TEXT NOT NULL,
  read_at TEXT NOT NULL
);
`;

export interface FileText {
  kind: FileKind;
  unread?: Unread;
  /** Empty for a file that is text itself, since that is read from the file, and for a picture without words. */
  text: string;
  /** Only the start of it is here. */
  cut?: true;
  /** Of a PDF: how many pages it has, and which of them are only pictures. */
  pages?: number;
  scanned?: number[];
  /** Of a sound or a film: how long it is, and the language that was spoken. */
  seconds?: number;
  language?: string;
}

/** Goes up when files are read in another way, so that they are read again. */
const READER = 1;

export function fileText(db: OneDb, attachmentId: string): FileText | undefined {
  const row = db.sqlite.prepare("SELECT kind, unread, text, facts FROM attachment_texts WHERE attachment_id = ? AND reader = ?").get(attachmentId, READER);
  return row && { kind: row.kind as FileKind, ...(row.unread !== null && { unread: row.unread as Unread }), text: row.text as string, ...(JSON.parse(row.facts as string) as object) };
}

/** Nothing when the file is gone by now. */
export function keepFileText(db: OneDb, attachmentId: string, { kind, unread, text, ...facts }: FileText, now = new Date()): void {
  db.sqlite.prepare(`INSERT INTO attachment_texts (attachment_id, reader, kind, unread, text, facts, read_at)
    SELECT id, ?2, ?3, ?4, ?5, ?6, ?7 FROM attachments WHERE id = ?1
    ON CONFLICT (attachment_id) DO UPDATE SET reader = ?2, kind = ?3, unread = ?4, text = ?5, facts = ?6, read_at = ?7`)
    .run(attachmentId, READER, kind, unread ?? null, text, JSON.stringify(facts), now.toISOString());
}

/** It is read again when it is needed, such as after another language was chosen. */
export const forgetFileText = (db: OneDb, attachmentId: string) => void db.sqlite.prepare("DELETE FROM attachment_texts WHERE attachment_id = ?").run(attachmentId);
