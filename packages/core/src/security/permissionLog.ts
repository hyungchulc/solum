import type { OneDb } from "../db/oneDb.js";

const TABLE = `
CREATE TABLE IF NOT EXISTS permission_log (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  event TEXT NOT NULL,
  -- The id of the permission. What comes before its first colon is the area.
  subject TEXT NOT NULL,
  area TEXT NOT NULL,
  -- Of a server, a tool or a messenger. Never what was asked, sent or answered.
  name TEXT NOT NULL,
  level TEXT,
  by_whom TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_permission_log_subject ON permission_log(subject, event, number);
CREATE INDEX IF NOT EXISTS idx_permission_log_area ON permission_log(area, event, number);
-- What the log has said last about each permission, only to see what is new. Nobody asks it what is allowed.
CREATE TABLE IF NOT EXISTS permission_noted (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  level TEXT NOT NULL,
  at TEXT NOT NULL,
  -- It was there already when the log began, so nobody knows since when.
  from_before INTEGER NOT NULL
) WITHOUT ROWID;`;
const BEGAN_KEY = "permissions.recordedSince";

/** How many entries of one kind stay in each area. So nobody can push out what others did, by doing a lot. */
export const PERMISSION_LOG_KEPT = 1000;

/** `on` for what has no question of its own. `off` is something that is switched off as a whole, but keeps what it was allowed. */
export type PermissionLevel = "off" | "ask" | "on" | "free";
export type PermissionEvent = "grant" | "revoke" | "deny" | "use";
/** `model` is one that uses tools in a chat or a meeting. `solum` stands for what Solum changed by itself, such as after a restore. */
export type PermissionActor = "user" | "model" | "mcp_http" | "mcp_stdio" | "solum";

export interface PermissionLogEntry {
  number: number;
  at: string;
  event: PermissionEvent;
  subject: string;
  name: string;
  /** What it was from then on. */
  level?: PermissionLevel;
  by: PermissionActor;
}

const HEIGHT: Record<PermissionLevel, number> = { off: 0, ask: 1, on: 2, free: 2 };
const areaOf = (subject: string) => subject.split(":", 1)[0]!;

/**
 * What the user allowed, refused and took back, and what was used, by name and without contents. It is a record of what the features
 * themselves say, so nothing is ever allowed because of it.
 */
export class PermissionLog {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
  }

  add({ event, subject, name, level, by }: Pick<PermissionLogEntry, "event" | "subject" | "name" | "level" | "by">): void {
    const area = areaOf(subject);
    this.db.sqlite.prepare("INSERT INTO permission_log (at, event, subject, area, name, level, by_whom) VALUES (?, ?, ?, ?, ?, ?, ?)").run(this.now().toISOString(), event, subject, area, name.slice(0, 300), level ?? null, by);
    this.db.sqlite.prepare(`DELETE FROM permission_log WHERE area = ?1 AND event = ?2 AND number <=
      (SELECT number FROM permission_log WHERE area = ?1 AND event = ?2 ORDER BY number DESC LIMIT 1 OFFSET ?3)`).run(area, event, PERMISSION_LOG_KEPT);
  }

  /** Writes down what is another than the last time. The first time there is nothing to hold it against. */
  note(current: readonly { id: string; name: string; level: PermissionLevel }[], by: PermissionActor): void {
    const { sqlite } = this.db, noted = sqlite.prepare("SELECT id, name, level FROM permission_noted").all();
    // Most of the time nothing is new, and then nobody has to wait for the database.
    const same = new Set(noted.map(({ id, name, level }) => JSON.stringify([id, name, level])));
    if (this.began() && noted.length === current.length && current.every(({ id, name, level }) => same.has(JSON.stringify([id, name, level])))) return;
    this.db.transaction(() => {
      const first = !this.began(), at = this.now().toISOString();
      if (first) this.db.setSetting(BEGAN_KEY, at);
      const known = new Map(sqlite.prepare("SELECT id, name, level FROM permission_noted").all().map((row) => [row.id as string, { name: row.name as string, level: row.level as PermissionLevel }]));
      const keep = sqlite.prepare("INSERT OR REPLACE INTO permission_noted (id, name, level, at, from_before) VALUES (?, ?, ?, ?, ?)");
      for (const { id, name, level } of current) {
        const { level: was, name: called } = known.get(id) ?? {};
        known.delete(id);
        if (was === level) {
          if (called !== name) sqlite.prepare("UPDATE permission_noted SET name = ? WHERE id = ?").run(name, id);
          continue;
        }
        keep.run(id, name, level, at, Number(first));
        if (first || (was === undefined && level === "off")) continue;
        const more = HEIGHT[level] > HEIGHT[was ?? "off"];
        this.add({ event: more ? "grant" : "revoke", subject: id, name, level, by });
      }
      for (const [id, { name, level }] of known) {
        sqlite.prepare("DELETE FROM permission_noted WHERE id = ?").run(id);
        if (level !== "off") this.add({ event: "revoke", subject: id, name, level: "off", by });
      }
    });
  }

  /** When this record began. Nothing from before is known. */
  began(): string | undefined {
    return this.db.getSetting<string>(BEGAN_KEY) ?? undefined;
  }

  /** Since when it is allowed as it is now. With `before`, it was already like that then. */
  since(id: string, level: PermissionLevel): { since: string; before?: true } | undefined {
    const row = this.db.sqlite.prepare("SELECT at, from_before FROM permission_noted WHERE id = ? AND level = ?").get(id, level);
    return row && { since: row.at as string, ...(row.from_before === 1 && { before: true as const }) };
  }

  /** The last use that is still in the record. */
  lastUse(where: { subject: string } | { under: string } | { by: PermissionActor }): string | undefined {
    const [sql, value] = "subject" in where ? ["subject = ?", where.subject] : "by" in where ? ["by_whom = ?", where.by] : ["substr(subject, 1, length(?1)) = ?1", where.under];
    return this.db.sqlite.prepare(`SELECT at FROM permission_log WHERE event = 'use' AND ${sql} ORDER BY number DESC LIMIT 1`).get(value)?.at as string | undefined;
  }

  /** Newest first. */
  list({ before, limit = 50 }: { before?: number; limit?: number } = {}): { entries: PermissionLogEntry[]; next?: number } {
    const rows = this.db.sqlite.prepare("SELECT * FROM permission_log WHERE ?1 IS NULL OR number < ?1 ORDER BY number DESC LIMIT ?2").all(before ?? null, limit + 1);
    const entries = rows.slice(0, limit).map((row): PermissionLogEntry => ({
      number: row.number as number, at: row.at as string, event: row.event as PermissionEvent, subject: row.subject as string, name: row.name as string,
      ...(row.level !== null && { level: row.level as PermissionLevel }), by: row.by_whom as PermissionActor,
    }));
    return { entries, ...(rows.length > limit && { next: entries.at(-1)!.number }) };
  }
}
