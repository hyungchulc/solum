import { createHash, randomUUID } from "node:crypto";
import { relative } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import type { Readable } from "../db/recordSearch.js";
import type { MemoryHub } from "../memory/memoryHub.js";
import { cleanRetrievalMemberships, RETRIEVAL_RBAC_LIMITS, validateRetrievalPolicy, type RetrievalAccessPolicy } from "../security/retrievalRbac.js";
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
  id TEXT PRIMARY KEY, at TEXT NOT NULL, person_id TEXT, channel TEXT NOT NULL, agent TEXT, held INTEGER NOT NULL DEFAULT 0, model TEXT, tools TEXT NOT NULL DEFAULT '[]',
  policy_id TEXT, policy_revision INTEGER
);
CREATE TABLE IF NOT EXISTS team_log_given (log_id TEXT NOT NULL REFERENCES team_log(id) ON DELETE CASCADE, entry_id TEXT NOT NULL, PRIMARY KEY (log_id, entry_id)) WITHOUT ROWID;
-- The role and group keys of one person as a company retrieval policy names them (#159). Not the groups of team_members, which give lists.
CREATE TABLE IF NOT EXISTS team_rbac_people (person_id TEXT PRIMARY KEY REFERENCES team_people(id), roles TEXT NOT NULL DEFAULT '[]', groups TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL) WITHOUT ROWID;
-- A company policy for the retrieval gate (#159). One is active at a time, and its revision goes up with every save.
CREATE TABLE IF NOT EXISTS team_rbac_policies (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 0, policy TEXT NOT NULL, updated_at TEXT NOT NULL
) WITHOUT ROWID;
`;

export type Who = "everyone" | `person:${string}` | `group:${string}`;
export interface Access { who: Who; write?: boolean }
export type EntryKind = "record" | "page" | "tool";
/** Its kind, then what it is there: the id of a record, `memory:path` of a page, the name of a tool. */
export type EntryId = `${EntryKind}:${string}`;
/** Somebody as the channel that they wrote in has verified them. */
export interface Caller { channel: string; id: string; agent?: string }
export interface SourceSystem { system: string; place: string }
/** The role and group keys of one person, as a company retrieval policy names them (#159). */
export interface MembershipKeys { roles: string[]; groups: string[] }
/** A stored company retrieval policy with its id and revision (#159). */
export interface StoredRetrievalPolicy { id: string; revision: number; active: boolean; policy: RetrievalAccessPolicy; updatedAt: string }
/** The stored role and group keys of one person, with when they were last saved (#159). */
export interface StoredMembership extends MembershipKeys { personId: string; updatedAt: string }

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
  /** The stored company retrieval policy that was in effect for the question, when one was (#159). Never what it kept back. */
  policyId?: string;
  policyRevision?: number;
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

/** The id of a stored policy: 1 to 200 characters, trimmed, without control characters (the limit the filter reads ids with). */
function cleanPolicyId(value: string): string {
  if (typeof value !== "string") throw new TypeError("The policy id must be text.");
  if (/[\x00-\x1f\x7f]/.test(value)) throw new TypeError("The policy id must not contain control characters.");
  const clean = value.trim();
  if (!clean) throw new TypeError("The policy id must not be empty.");
  if (clean.length > RETRIEVAL_RBAC_LIMITS.id) throw new TypeError(`The policy id must be at most ${RETRIEVAL_RBAC_LIMITS.id} characters.`);
  return clean;
}

/** People, groups, sources and lists, for whoever runs the server. Reading for somebody goes through `ask`, and only there. */
export class Team {
  private constructor(readonly db: OneDb, readonly hub: MemoryHub, readonly options: TeamOptions) {}

  /** Makes a team of this workspace. From then on nobody reads anything through `ask` that is not listed. */
  static setUp(db: OneDb, hub: MemoryHub, options: TeamOptions = {}): Team {
    Team.install(db);
    return new Team(db, hub, options);
  }

  /** Null in a personal workspace, which this leaves as it is. An older team gets the tables and columns added since. */
  static of(db: OneDb, hub: MemoryHub, options: TeamOptions = {}): Team | null {
    if (!hasTeam(db.sqlite)) return null;
    Team.install(db);
    return new Team(db, hub, options);
  }

  private static install(db: OneDb): void {
    db.sqlite.exec(SCHEMA);
    // A team made before the policy was stored (#159) gets its columns here; a new one already has them.
    const logColumns = new Set(db.sqlite.prepare("SELECT name FROM pragma_table_info('team_log')").all().map(({ name }) => name as string));
    if (!logColumns.has("policy_id")) db.sqlite.exec("ALTER TABLE team_log ADD COLUMN policy_id TEXT");
    if (!logColumns.has("policy_revision")) db.sqlite.exec("ALTER TABLE team_log ADD COLUMN policy_revision INTEGER");
  }

  /** Opens a question of somebody. Who is not known gets one too, and it finds nothing. With a company's `rbac`, the roles and groups
   * of the asker are a second gate in front of every retrieval candidate (#159). Without one, the stored active policy and the
   * caller's stored role and group keys are that gate; with no stored policy nothing changes. With both a stored policy and
   * an explicit `rbac`, a candidate has to pass both: the explicit one cannot loosen what is stored. */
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

  /**
   * The role and group keys of one person as a company retrieval policy names them, or null when none is stored (#159).
   * They are the second gate only: the lists of a source, an entry and its groups still decide what may be read.
   */
  memberships(personId: string): MembershipKeys | null {
    const row = this.db.sqlite.prepare("SELECT roles, groups FROM team_rbac_people WHERE person_id = ?").get(personId);
    if (!row) return null;
    try {
      const roles: unknown = JSON.parse(row.roles as string), groups: unknown = JSON.parse(row.groups as string);
      if (!Array.isArray(roles) || !Array.isArray(groups)) return null;
      return { roles: roles as string[], groups: groups as string[] };
    } catch { return null; }
  }
  /** Saves the role and group keys of one person, checked and normalized as the retrieval filter reads them. Both empty removes
   * the mapping, which leaves a person under an active policy with nothing to retrieve. */
  setMemberships(personId: string, { roles, groups }: MembershipKeys): void {
    if (!this.db.sqlite.prepare("SELECT 1 FROM team_people WHERE id = ?").get(personId)) throw new TypeError("There is no such person.");
    const cleanRoles = cleanRetrievalMemberships(roles, "The roles"), cleanGroups = cleanRetrievalMemberships(groups, "The groups");
    this.db.transaction(() => {
      if (!cleanRoles.length && !cleanGroups.length) this.run("DELETE FROM team_rbac_people WHERE person_id = ?", personId);
      else this.run(`INSERT INTO team_rbac_people (person_id, roles, groups, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (person_id) DO UPDATE SET roles = excluded.roles, groups = excluded.groups, updated_at = excluded.updated_at`,
        personId, JSON.stringify(cleanRoles), JSON.stringify(cleanGroups), new Date().toISOString());
    });
  }
  /** Takes away the role and group keys of one person. With an active policy the person then retrieves nothing. */
  clearMemberships(personId: string): void { this.run("DELETE FROM team_rbac_people WHERE person_id = ?", personId); }
  /** Every person's stored role and group keys, ordered by person id (#159). A row that cannot be read back is left out,
   * so a damaged row is never shown as keys. */
  listMemberships(): StoredMembership[] {
    const rows = this.db.sqlite.prepare("SELECT person_id, roles, groups, updated_at FROM team_rbac_people ORDER BY person_id").all();
    const out: StoredMembership[] = [];
    for (const row of rows) {
      try {
        const roles: unknown = JSON.parse(row.roles as string), groups: unknown = JSON.parse(row.groups as string);
        if (!Array.isArray(roles) || !Array.isArray(groups)) continue;
        out.push({ personId: row.person_id as string, roles: roles as string[], groups: groups as string[], updatedAt: row.updated_at as string });
      } catch { /* A damaged row gives no keys. */ }
    }
    return out;
  }

  /**
   * Saves a company retrieval policy under an id and makes it the active one (#159). The revision goes up with every save of
   * the same id. A malformed policy is refused here and never stored.
   */
  saveRetrievalPolicy(id: string, policy: RetrievalAccessPolicy): StoredRetrievalPolicy {
    const key = cleanPolicyId(id);
    validateRetrievalPolicy(policy);
    const at = new Date().toISOString();
    let revision = 1;
    this.db.transaction(() => {
      const row = this.db.sqlite.prepare("SELECT revision FROM team_rbac_policies WHERE id = ?").get(key);
      revision = row ? (row.revision as number) + 1 : 1;
      this.run("UPDATE team_rbac_policies SET active = 0 WHERE id <> ?", key);
      this.run(`INSERT INTO team_rbac_policies (id, revision, active, policy, updated_at) VALUES (?, ?, 1, ?, ?)
        ON CONFLICT (id) DO UPDATE SET revision = excluded.revision, active = 1, policy = excluded.policy, updated_at = excluded.updated_at`,
        key, revision, JSON.stringify(policy), at);
    });
    return { id: key, revision, active: true, policy: JSON.parse(JSON.stringify(policy)) as RetrievalAccessPolicy, updatedAt: at };
  }
  /** The active company retrieval policy, or null when none is stored or all are switched off. A policy that cannot be read back
   * is given as null policy, which the filter denies everything for, so a damaged row never opens a question. */
  retrievalPolicy(): StoredRetrievalPolicy | null {
    const row = this.db.sqlite.prepare("SELECT id, revision, active, policy, updated_at FROM team_rbac_policies WHERE active = 1 ORDER BY updated_at DESC, id DESC LIMIT 1").get();
    if (!row) return null;
    let policy: RetrievalAccessPolicy | null;
    try { policy = JSON.parse(row.policy as string) as RetrievalAccessPolicy; } catch { policy = null; }
    return { id: row.id as string, revision: row.revision as number, active: true, policy: policy as RetrievalAccessPolicy, updatedAt: row.updated_at as string };
  }
  /** Every stored policy, active or switched off, ordered by id (#159). As in `retrievalPolicy()`, a row whose policy cannot
   * be read back is given with a null policy, which the filter denies everything for. */
  listRetrievalPolicies(): StoredRetrievalPolicy[] {
    return this.db.sqlite.prepare("SELECT id, revision, active, policy, updated_at FROM team_rbac_policies ORDER BY id").all()
      .map((row) => {
        let policy: RetrievalAccessPolicy | null;
        try { policy = JSON.parse(row.policy as string) as RetrievalAccessPolicy; } catch { policy = null; }
        return { id: row.id as string, revision: row.revision as number, active: row.active === 1, policy: policy as RetrievalAccessPolicy, updatedAt: row.updated_at as string };
      });
  }
  /** Switches a stored policy on or off. Switching one on switches the others off, so one policy is active at a time. */
  setRetrievalPolicyActive(id: string, active: boolean): void {
    if (!this.db.sqlite.prepare("SELECT 1 FROM team_rbac_policies WHERE id = ?").get(id)) throw new TypeError("There is no such policy.");
    this.db.transaction(() => {
      if (active) this.run("UPDATE team_rbac_policies SET active = 0 WHERE id <> ?", id);
      this.run("UPDATE team_rbac_policies SET active = ? WHERE id = ?", active ? 1 : 0, id);
    });
  }
  /** Deletes a stored policy. A question opened afterwards reads under the lists alone, as without a policy. */
  deleteRetrievalPolicy(id: string): void {
    if (!this.run("DELETE FROM team_rbac_policies WHERE id = ?", id)) throw new TypeError("There is no such policy.");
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
        ...(typeof row.policy_id === "string" && { policyId: row.policy_id }), ...(typeof row.policy_revision === "number" && { policyRevision: row.policy_revision }),
      }));
  }
}
