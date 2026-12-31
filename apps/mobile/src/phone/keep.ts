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

/**
 * All that the app keeps, except the token. Each change is on the disk before anything goes out, so that closing the app, an empty
 * battery or a restart lose no note.
 */
export class Keep {
  constructor(private readonly sql: Sql) {
    sql.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;
CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY, text TEXT NOT NULL, written_at INTEGER NOT NULL, sent_as TEXT, refused INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS things (name TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  }

  notes(): WaitingNote[] {
    return this.sql.all("SELECT * FROM notes ORDER BY written_at, rowid").map(({ key, text, written_at, sent_as, refused }) => ({ key: key as string, text: text as string, writtenAt: written_at as number, ...(sent_as != null && { sentAs: sent_as as string }), ...(refused ? { refused: true } : {}) }));
  }
  add(note: WaitingNote) { this.sql.run("INSERT INTO notes (key, text, written_at) VALUES (?, ?, ?)", note.key, note.text, note.writtenAt); }
  /** Only as long as it was never sent. Another text would be another note there. */
  rewrite(key: string, text: string) { this.sql.run("UPDATE notes SET text = ?, refused = 0 WHERE key = ? AND sent_as IS NULL", text, key); }
  sentAs(key: string, device: string | null) { this.sql.run("UPDATE notes SET sent_as = ? WHERE key = ?", device, key); }
  refuse(key: string) { this.sql.run("UPDATE notes SET refused = 1 WHERE key = ?", key); }
  drop(key: string) { this.sql.run("DELETE FROM notes WHERE key = ?", key); }

  get<T>(name: string): T | undefined {
    const [row] = this.sql.all("SELECT value FROM things WHERE name = ?", name);
    return row && JSON.parse(row.value as string) as T;
  }
  set(name: string, value: unknown) {
    if (value === undefined) this.sql.run("DELETE FROM things WHERE name = ?", name);
    else this.sql.run("INSERT INTO things (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value", name, JSON.stringify(value));
  }
}
