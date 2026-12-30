import { createHash, randomUUID } from "node:crypto";
import { relative } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import type { Readable } from "../db/recordSearch.js";
import type { MemoryHub } from "../memory/memoryHub.js";
import type { MemoryAdapter } from "../types.js";
import { Asking } from "./asking.js";
import type { RetrievalRbac } from "./retrievalGate.js";

/**
 * Who may read what on a server that a company shares. Everything that is not listed is for nobody. These tables are only in a
 * workspace where somebody has set up a team, and hold ids, names of people and rights, never the text of an entry. See docs/team-access.md.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS team_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
-- Somebody as a channel knows them, after a front end has verified it. A name out of a message is never one.
CREATE TABLE IF NOT EXISTS team_identities (
  channel TEXT NOT NULL, external_id TEXT NOT NULL, person_id TEXT NOT NULL REFERENCES team_people(id), verified_at TEXT NOT NULL,
  PRIMARY KEY (channel, external_id)
);
CREATE TABLE IF NOT EXISTS team_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS team_members (
  group_id TEXT NOT NULL REFERENCES team_groups(id), person_id TEXT NOT NULL REFERENCES team_people(id), PRIMARY KEY (group_id, person_id)
);
-- With a system, that system is asked at the time of a question, on top of the list here.
CREATE TABLE IF NOT EXISTS team_sources (id TEXT PRIMARY KEY, name TEXT NOT NULL, system TEXT, place TEXT, created_at TEXT NOT NULL);
-- An entry stays when what it stands for is deleted, so that it cannot come back with other rights.
CREATE TABLE IF NOT EXISTS team_entries (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, ref TEXT NOT NULL, source_id TEXT REFERENCES team_sources(id), own_list INTEGER NOT NULL DEFAULT 0,
  asker_id TEXT, agent TEXT, created_at TEXT NOT NULL
);
-- What a memory was made from, and what that was made from. Whoever reads it has to be able to read all of it.
CREATE TABLE IF NOT EXISTS team_made_from (entry_id TEXT NOT NULL, from_id TEXT NOT NULL, PRIMARY KEY (entry_id, from_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS team_access (object TEXT NOT NULL, who TEXT NOT NULL, can_write INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (object, who)) WITHOUT ROWID;
-- What the system of a source said about somebody last, and when it was asked. A failed or late answer is a no.
CREATE TABLE IF NOT EXISTS team_checks (
  person_id TEXT NOT NULL, source_id TEXT NOT NULL, allowed INTEGER NOT NULL, asked_at INTEGER NOT NULL, PRIMARY KEY (person_id, source_id)
);
CREATE TABLE IF NOT EXISTS team_log (
  id TEXT PRIMARY KEY, at TEXT NOT NULL, person_id TEXT, channel TEXT NOT NULL, agent TEXT, held INTEGER NOT NULL DEFAULT 0, model TEXT, tools TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS team_log_given (log_id TEXT NOT NULL REFERENCES team_log(id) ON DELETE CASCADE, entry_id TEXT NOT NULL, PRIMARY KEY (log_id, entry_id)) WITHOUT ROWID;
`;

export type Who = "everyone" | `person:${string}` | `group:${string}`;
export interface Access { who: Who; write?: boolean }
export type EntryKind = "record" | "page" | "tool";
/** Its kind, then what it is there: the id of a record, `memory:path` of a page, the name of a tool. */
export type EntryId = `${EntryKind}:${string}`;
/** Somebody as the channel that they wrote in has verified them. */
export interface Caller { channel: string; id: string; agent?: string }
export interface SourceSystem { system: string; place: string }

/**
 * Asks the system that a source is from whether somebody may read there now. Only `true` is a yes: a failure, or no answer in time, is a no.
 * `identities` are the ones that this person has, so that a connector finds the account in its own system.
 */
export type CheckSource = (
  person: { id: string; identities: { channel: string; id: string }[] }, source: SourceSystem & { id: string }, signal: AbortSignal,
) => Promise<boolean>;

export interface TeamOptions {
  check?: CheckSource;
  /** How long all checks for one look may take together. */
  patienceMs?: number;
  /** How long a yes of a system counts inside of a question. */
  freshMs?: number;
  now?: () => number;
}

export interface TeamLogEntry {
  id: string;
  at: string;
  /** Missing for somebody who is not known, or who is switched off. */
  personId?: string;
  channel: string;
  agent?: string;
  given: string[];
  /** How many were kept back. For whoever runs the server, and never for the one who asked. */
  held: number;
  model?: string;
  tools: string[];
}

/** Whether this workspace has a team. */
export const hasTeam = (sqlite: DatabaseSync) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'team_people'").get() !== undefined;

/** Which memory a path is in. The same path in another folder is another page. A folder elsewhere is not named, since whoever asks sees this. */
export function memoryPlace({ workspaceDir }: OneDb, { kind, rootDir }: Pick<MemoryAdapter, "kind" | "rootDir">): string {
  const inside = relative(workspaceDir, rootDir);
  // A plugin has its state here, in a folder with its own id.
  return inside === kind || /^memory-plugins[\\/]/.test(inside) ? kind : `${kind}@${createHash("sha256").update(rootDir).digest("hex").slice(0, 12)}`;
}

/**
 * What somebody may read at this moment, as SQL: their identity, whether they are on, their groups, every list, and what the systems have
 * said. All of it is read again by each statement that has this in it, so nothing here can be old. An entry has to pass its source, the
 * list of its own when it has one, and everything that it was made from.
 */
export function readable(kind: EntryKind, person: string, caller: Caller, { write = false, now, freshMs }: { write?: boolean; now: number; freshMs: number }): { sql: string; values: Record<string, SQLInputValue> } {
  return {
    sql: `WITH me AS (SELECT p.id FROM team_identities i JOIN team_people p ON p.id = i.person_id
        WHERE i.channel = $t_channel AND i.external_id = $t_id AND p.id = $t_person AND p.active = 1),
      listed AS (SELECT object FROM team_access WHERE can_write >= $t_write AND EXISTS (SELECT 1 FROM me) AND (who = 'everyone'
        OR who IN (SELECT 'person:' || id FROM me) OR who IN (SELECT 'group:' || group_id FROM team_members WHERE person_id IN (SELECT id FROM me)))),
      sources AS (SELECT s.id FROM team_sources s WHERE s.id IN (SELECT object FROM listed) AND (s.system IS NULL OR EXISTS (SELECT 1 FROM team_checks c
        WHERE c.source_id = s.id AND c.person_id IN (SELECT id FROM me) AND c.allowed = 1 AND c.asked_at > $t_since AND c.asked_at <= $t_now))),
      parts AS (SELECT e.id FROM team_entries e
        WHERE (e.source_id IS NOT NULL OR e.own_list = 1 OR EXISTS (SELECT 1 FROM team_made_from d WHERE d.entry_id = e.id))
          AND (e.source_id IS NULL OR e.source_id IN (SELECT id FROM sources)) AND (e.own_list = 0 OR e.id IN (SELECT object FROM listed)))
      SELECT e.ref FROM team_entries e WHERE e.kind = $t_kind AND e.id IN (SELECT id FROM parts)
        AND NOT EXISTS (SELECT 1 FROM team_made_from d WHERE d.entry_id = e.id AND d.from_id NOT IN (SELECT id FROM parts))`,
    values: { $t_channel: caller.channel, $t_id: caller.id, $t_person: person, $t_write: write ? 1 : 0, $t_since: now - freshMs, $t_now: now, $t_kind: kind },
  };
}

/** The same for a query over `records r`. */
export const readableRecords = (...[person, caller, options]: [string, Caller, Parameters<typeof readable>[3]]): Readable => {
  const { sql, values } = readable("record", person, caller, options);
  // With the plus, SQLite looks each found record up in the list. Without it, it goes through the whole list for each of them.
  return { clause: `+r.id IN (${sql})`, values };
};

const text = (value: string, what: string) => {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${what} must not be empty.`);
  return value;
};

/** People, groups, sources and lists, for whoever runs the server. Reading for somebody goes through `ask`, and only there. */
export class Team {
  private constructor(readonly db: OneDb, readonly hub: MemoryHub, readonly options: TeamOptions) {}

  /** Makes a team of this workspace. From then on nobody reads anything through `ask` that is not listed. */
  static setUp(db: OneDb, hub: MemoryHub, options: TeamOptions = {}): Team {
    db.sqlite.exec(SCHEMA);
    return new Team(db, hub, options);
  }

  /** Null in a personal workspace, which this leaves as it is. */
  static of(db: OneDb, hub: MemoryHub, options: TeamOptions = {}): Team | null {
    return hasTeam(db.sqlite) ? new Team(db, hub, options) : null;
  }

  /** Opens a question of somebody. Who is not known gets one too, and it finds nothing. With a company's `rbac`, the roles and groups
   * of the asker are a second gate in front of every retrieval candidate (#159). */
  ask(caller: Caller, { rbac }: { rbac?: RetrievalRbac } = {}): Promise<Asking> { return Asking.open(this, caller, rbac); }

  private run(sql: string, ...values: SQLInputValue[]) { return Number(this.db.sqlite.prepare(sql).run(...values).changes); }
  private add(table: "team_people" | "team_groups", name: string): string {
    const id = randomUUID();
    this.run(`INSERT INTO ${table} (id, name, created_at) VALUES (?, ?, ?)`, id, text(name, "The name"), new Date().toISOString());
    return id;
  }

  addPerson(name: string): string { return this.add("team_people", name); }
  /** Off counts at once, also for a question that is open. Nobody is deleted, so the log still says who it was. */
  setActive(personId: string, active: boolean): void {
    if (!this.run("UPDATE team_people SET active = ? WHERE id = ?", active ? 1 : 0, personId)) throw new TypeError("There is no such person.");
  }
  /** Only for what a front end has verified. One that somebody has already is refused, and has to be taken off them first. */
  link(personId: string, { channel, id }: Pick<Caller, "channel" | "id">): void {
    this.run("INSERT INTO team_identities VALUES (?, ?, ?, ?)", text(channel, "The channel"), text(id, "The id"), personId, new Date().toISOString());
  }
  unlink({ channel, id }: Pick<Caller, "channel" | "id">): void { this.run("DELETE FROM team_identities WHERE channel = ? AND external_id = ?", channel, id); }

  addGroup(name: string): string { return this.add("team_groups", name); }
  setMember(groupId: string, personId: string, member: boolean): void {
    if (member) this.run("INSERT OR IGNORE INTO team_members VALUES (?, ?)", groupId, personId);
    else this.run("DELETE FROM team_members WHERE group_id = ? AND person_id = ?", groupId, personId);
  }

  /** With a system, somebody needs the list here and the yes of that system. */
  addSource(name: string, access: Access[], from?: SourceSystem): string {
    const id = randomUUID();
    this.db.transaction(() => {
      this.run("INSERT INTO team_sources VALUES (?, ?, ?, ?, ?)", id, text(name, "The name"), from ? text(from.system, "The system") : null, from?.place ?? null, new Date().toISOString());
      this.list(id, access);
    });
    return id;
  }
  setSourceAccess(sourceId: string, access: Access[]): void {
    if (!this.db.sqlite.prepare("SELECT 1 FROM team_sources WHERE id = ?").get(sourceId)) throw new TypeError("There is no such source.");
    this.db.transaction(() => this.list(sourceId, access));
  }

  /**
   * Says where an entry is from and who may read it. With both, somebody needs both. With neither, nobody reads it. What a memory was
   * made from stays, whatever is said here.
   */
  file(id: EntryId, { source, access }: { source?: string; access?: Access[] }): void {
    const [, kind, ref] = /^(record|page|tool):([^]+)$/.exec(id) ?? [];
    if (!kind || !ref) throw new TypeError("This is not the id of an entry.");
    // Solum writes the titles and paths of all pages into these two.
    if (kind === "page" && /^llm-wiki(?:@[^:]*)?:(?:index|log)\.md$/.test(ref)) throw new TypeError("This page lists all others, so it is for nobody.");
    this.db.transaction(() => {
      this.run(`INSERT INTO team_entries (id, kind, ref, source_id, own_list, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET source_id = excluded.source_id, own_list = excluded.own_list`, id, kind, ref, source ?? null, access ? 1 : 0, new Date().toISOString());
      this.list(id, access ?? []);
    });
  }
  /** The id of a page in the memory that is in use now. */
  pageId(path: string): EntryId { return `page:${memoryPlace(this.db, this.hub.active)}:${path}`; }

  /** The caller holds the transaction. */
  private list(object: string, access: Access[]): void {
    this.run("DELETE FROM team_access WHERE object = ?", object);
    for (const { who, write } of access) {
      const [, kind, id] = /^(person|group):([^]+)$/.exec(who) ?? [];
      if (who !== "everyone" && !(kind && this.db.sqlite.prepare(`SELECT 1 FROM ${kind === "person" ? "team_people" : "team_groups"} WHERE id = ?`).get(id!))) throw new TypeError("There is no such person or group.");
      this.run("INSERT INTO team_access VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET can_write = max(can_write, excluded.can_write)", object, who, write ? 1 : 0);
    }
  }

  /** Newest first. Of one person, or of the questions that got something of one source. */
  log({ person, source, limit = 100 }: { person?: string; source?: string; limit?: number } = {}): TeamLogEntry[] {
    const given = this.db.sqlite.prepare("SELECT entry_id FROM team_log_given WHERE log_id = ? ORDER BY entry_id");
    return this.db.sqlite.prepare(`SELECT * FROM team_log l WHERE (?1 IS NULL OR person_id = ?1) AND (?2 IS NULL OR EXISTS (SELECT 1 FROM team_log_given g
        WHERE g.log_id = l.id AND EXISTS (SELECT 1 FROM team_entries e WHERE e.source_id = ?2 AND (e.id = g.entry_id OR e.id IN (SELECT from_id FROM team_made_from WHERE entry_id = g.entry_id)))))
      ORDER BY at DESC, rowid DESC LIMIT ?3`).all(person ?? null, source ?? null, Math.max(0, Math.floor(limit)))
      .map((row) => ({
        id: row.id as string, at: row.at as string, ...(row.person_id !== null && { personId: row.person_id as string }), channel: row.channel as string, ...(row.agent !== null && { agent: row.agent as string }),
        given: given.all(row.id!).map(({ entry_id }) => entry_id as string), held: row.held as number, ...(row.model !== null && { model: row.model as string }), tools: JSON.parse(row.tools as string) as string[],
      }));
  }
}
