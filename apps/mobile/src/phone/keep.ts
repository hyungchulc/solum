import type { Change, Full } from "./records";

/** What of SQLite is used. On the phone it is expo-sqlite, and in the tests the one of Node. */
export interface Sql { exec(sql: string): void; run(sql: string, ...values: (string | number | null)[]): void; all(sql: string, ...values: (string | number | null)[]): Record<string, unknown>[] }

/** A note that is not on the computer yet, as far as this phone knows. */
export interface WaitingNote {
  /** Stands for this one note. Made when it is written, so that sent twice it is there once. */
  key: string;
  text: string;
  writtenAt: number;
  /** As which device it was sent, before there was an answer. So it may be there already, and its text stays as it is. */
  sentAs?: string;
  /** The computer does not take it, whenever it is sent. */
  refused?: boolean;
}

/** A task that was checked off here, or taken back, and that the computer has not answered yet. */
export interface WaitingCheck { key: string; id: string; done: boolean; at: number; sentAs?: string }

/** A photo or a file of a note that waits. It lies in the storage of the app at `place`. */
export interface WaitingFile { key: string; note: string; name: string; place: string; size: number; /** The person wants to send it with the place where it was taken. */ keepPlace?: boolean; /** Why the computer does not take it as it is. The person decides. */ why?: string; /** It was spoken here, so the computer writes down what is said. */ spoken?: boolean }

/** A question for the chat that is not on the computer yet, as far as this phone knows. `to` is who was shown as the one who answers. */
export interface Unasked { key: string; text: string; at: number; to?: string; sentAs?: string }

/** A record as it was when it was opened. */
export interface Page { value: Full; at: number }
/** A change of a record that is not on the computer yet. `now` is the record there, when somebody else has changed it too, and `why` is that it cannot be done. */
export interface WaitingChange { id: string; key: string; title: string; version: string; change: Change; at: number; now?: Full; why?: string }

/**
 * All that the app keeps, except the token. Each change is on the disk before anything goes out, so that closing the app, an empty
 * battery or a restart lose no note.
 */
export class Keep {
  constructor(private readonly sql: Sql) {
    sql.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;
CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY, text TEXT NOT NULL, written_at INTEGER NOT NULL, sent_as TEXT, refused INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS checks (key TEXT PRIMARY KEY, id TEXT NOT NULL, done INTEGER NOT NULL, at INTEGER NOT NULL, sent_as TEXT);
CREATE TABLE IF NOT EXISTS files (key TEXT PRIMARY KEY, note TEXT NOT NULL, name TEXT NOT NULL, place TEXT NOT NULL, size INTEGER NOT NULL, keep_place INTEGER NOT NULL DEFAULT 0, why TEXT, spoken INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS questions (key TEXT PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL, whom TEXT, sent_as TEXT);
CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS changes (id TEXT PRIMARY KEY, key TEXT NOT NULL, title TEXT NOT NULL, version TEXT NOT NULL, change TEXT NOT NULL, at INTEGER NOT NULL, now TEXT, why TEXT);
CREATE TABLE IF NOT EXISTS things (name TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  }

  notes(): WaitingNote[] {
    return this.sql.all("SELECT * FROM notes ORDER BY written_at, rowid").map(({ key, text, written_at, sent_as, refused }) => ({ key: key as string, text: text as string, writtenAt: written_at as number, ...(sent_as != null && { sentAs: sent_as as string }), ...(refused ? { refused: true } : {}) }));
  }
  /** With its files, all or nothing. */
  add(note: WaitingNote, files: readonly WaitingFile[] = []) {
    if (!files.length) { this.addNote(note); return; }
    this.sql.exec("BEGIN");
    try {
      this.addNote(note);
      for (const { key, name, place, size, spoken } of files) this.sql.run("INSERT INTO files (key, note, name, place, size, spoken) VALUES (?, ?, ?, ?, ?, ?)", key, note.key, name, place, size, spoken ? 1 : 0);
      this.sql.exec("COMMIT");
    } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
  }
  private addNote(note: WaitingNote) { this.sql.run("INSERT INTO notes (key, text, written_at) VALUES (?, ?, ?)", note.key, note.text, note.writtenAt); }
  /** Only as long as it was never sent. Another text would be another note there. */
  rewrite(key: string, text: string) { this.sql.run("UPDATE notes SET text = ?, refused = 0 WHERE key = ? AND sent_as IS NULL", text, key); }
  sentAs(key: string, device: string | null) { this.sql.run("UPDATE notes SET sent_as = ? WHERE key = ?", device, key); }
  refuse(key: string) { this.sql.run("UPDATE notes SET refused = 1 WHERE key = ?", key); }
  drop(key: string) { this.sql.run("DELETE FROM notes WHERE key = ?", key); }

  files(): WaitingFile[] {
    return this.sql.all("SELECT * FROM files ORDER BY rowid").map(({ key, note, name, place, size, keep_place, why, spoken }) => ({ key: key as string, note: note as string, name: name as string, place: place as string, size: size as number, ...(keep_place ? { keepPlace: true } : {}), ...(why != null && { why: why as string }), ...(spoken ? { spoken: true } : {}) }));
  }
  fileWhy(key: string, why: string | null) { this.sql.run("UPDATE files SET why = ? WHERE key = ?", why, key); }
  fileWithPlace(key: string) { this.sql.run("UPDATE files SET why = NULL, keep_place = 1 WHERE key = ?", key); }
  dropFile(key: string) { this.sql.run("DELETE FROM files WHERE key = ?", key); }

  /** In the order in which they were made, because the last one counts. */
  checks(): WaitingCheck[] {
    return this.sql.all("SELECT * FROM checks ORDER BY rowid").map(({ key, id, done, at, sent_as }) => ({ key: key as string, id: id as string, done: !!done, at: at as number, ...(sent_as != null && { sentAs: sent_as as string }) }));
  }
  addCheck({ key, id, done, at }: WaitingCheck) { this.sql.run("INSERT INTO checks (key, id, done, at) VALUES (?, ?, ?, ?)", key, id, done ? 1 : 0, at); }
  checkSentAs(key: string, device: string) { this.sql.run("UPDATE checks SET sent_as = ? WHERE key = ?", device, key); }
  dropCheck(key: string) { this.sql.run("DELETE FROM checks WHERE key = ?", key); }

  questions(): Unasked[] {
    return this.sql.all("SELECT * FROM questions ORDER BY rowid").map(({ key, text, at, whom, sent_as }) => ({ key: key as string, text: text as string, at: at as number, ...(whom != null && { to: whom as string }), ...(sent_as != null && { sentAs: sent_as as string }) }));
  }
  addQuestion({ key, text, at, to }: Unasked) { this.sql.run("INSERT INTO questions (key, text, at, whom) VALUES (?, ?, ?, ?)", key, text, at, to ?? null); }
  questionSentAs(key: string, device: string | null) { this.sql.run("UPDATE questions SET sent_as = ? WHERE key = ?", device, key); }
  /** The person wants it all the same, as if it were written now. */
  renewQuestion(key: string, at: number, to?: string) { this.sql.run("UPDATE questions SET at = ?, whom = ?, sent_as = NULL WHERE key = ?", at, to ?? null, key); }
  dropQuestion(key: string) { this.sql.run("DELETE FROM questions WHERE key = ?", key); }

  /** Records that were opened, the last one first. */
  pages(): Page[] { return this.sql.all("SELECT value, at FROM pages ORDER BY at DESC, rowid DESC").map(({ value, at }) => ({ value: JSON.parse(value as string) as Full, at: at as number })); }
  keepPage(value: Full, at: number, most: { count: number; characters: number }) {
    this.sql.run("INSERT INTO pages (id, value, at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value, at = excluded.at", value.id, JSON.stringify(value), at);
    this.sql.run("DELETE FROM pages WHERE id NOT IN (SELECT id FROM (SELECT id, row_number() OVER newest AS place, sum(length(value)) OVER newest AS all_of FROM pages WINDOW newest AS (ORDER BY at DESC, rowid DESC)) WHERE place <= ? AND (all_of <= ? OR place = 1))", most.count, most.characters);
  }
  /** Without a choice all of them, and also what is half written about one and what the computer said of a change. */
  forgetPages(which?: (page: Page) => boolean) {
    if (which) { for (const page of this.pages()) if (which(page)) this.sql.run("DELETE FROM pages WHERE id = ?", page.value.id); return; }
    this.sql.exec("DELETE FROM pages; UPDATE changes SET now = NULL; DELETE FROM things WHERE name LIKE 'draft.record.%'");
  }

  changes(): WaitingChange[] {
    return this.sql.all("SELECT * FROM changes ORDER BY rowid").map(({ id, key, title, version, change, at, now, why }) => ({ id: id as string, key: key as string, title: title as string, version: version as string, change: JSON.parse(change as string) as Change, at: at as number, ...(now != null && { now: JSON.parse(now as string) as Full }), ...(why != null && { why: why as string }) }));
  }
  addChange({ id, key, title, version, change, at }: WaitingChange) { this.sql.run("INSERT INTO changes (id, key, title, version, change, at) VALUES (?, ?, ?, ?, ?, ?)", id, key, title, version, JSON.stringify(change), at); }
  changeNow(id: string, now: Full) { this.sql.run("UPDATE changes SET now = ? WHERE id = ?", JSON.stringify(now), id); }
  changeWhy(id: string, why: string) { this.sql.run("UPDATE changes SET why = ? WHERE id = ?", why, id); }
  dropChange(id: string) { this.sql.run("DELETE FROM changes WHERE id = ?", id); }

  get<T>(name: string): T | undefined {
    const [row] = this.sql.all("SELECT value FROM things WHERE name = ?", name);
    return row && JSON.parse(row.value as string) as T;
  }
  set(name: string, value: unknown) {
    if (value === undefined) this.sql.run("DELETE FROM things WHERE name = ?", name);
    else this.sql.run("INSERT INTO things (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value", name, JSON.stringify(value));
  }
}
