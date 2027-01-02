import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { duplicateNoticeOf, lookForExisting, type DuplicateNotice } from "../db/recordDuplicates.js";
import { ForestReadGrants } from "../memory/forestGrants.js";
import { SentLog } from "../models/sentLog.js";
import { PermissionStore } from "../security/permissions.js";
import { told } from "../texts.js";
import { isIconPicture, takeFiles, type GivenFile, type TakenFile } from "./agentFiles.js";
import { AGENT_ICONS, TOKEN_DAYS } from "./agentIcons.js";
import type { KeptPort } from "./portKeeper.js";

/**
 * The inbox for agents that live in the cloud and cannot reach this computer, such as Pickle and Muse. The user leaves a task here,
 * and the agent looks for it, claims it and leaves its answer. Nothing in here knows how a request came in.
 *
 *   waiting -> claimed <-> silent -> done | failed | cancelled
 *      ^---------------------'  only when the user says so
 *
 * An agent that says nothing for `INBOX_LIMITS.leaseMs` can have stopped, or can be slow and still at work. Solum cannot tell which, and
 * a task that is given out again by itself is then done twice. So the task stays with that agent, its next word counts, and the user decides.
 *
 * What an agent writes is untrusted (`agent_service`). It is kept as text for the user and starts nothing. Files that come with an answer
 * stay in the database, where nothing opens them, until the user saves one into One DB.
 */
const TABLES = `
CREATE TABLE IF NOT EXISTS inbox_agents (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- SHA-256 of the token, never the token. NULL when none is good for this agent.
  token_hash TEXT,
  token_made_at INTEGER NOT NULL,
  -- Why there is none: "revoked" or "restored".
  token_ended TEXT,
  last_seen_at INTEGER,
  last_route TEXT,
  -- With the token of now: when it last took a task, and when an answer of it that says "done" last counted.
  -- Kept here, because the user can delete the task.
  last_claim_at INTEGER,
  last_done_at INTEGER,
  -- What it says about itself (JSON). Text of the agent, which allows it nothing.
  hello TEXT,
  hello_at INTEGER,
  -- What the user wrote down about it for themselves. No agent gets it.
  note TEXT,
  -- The name of one of Solum's own pictures, or a small picture as a data address. NULL for the usual one.
  icon TEXT,
  -- When the token of now ends by itself, and for how many days it was made. NULL for one without an end.
  token_ends_at INTEGER,
  token_days INTEGER
);
CREATE TABLE IF NOT EXISTS inbox_tasks (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL,
  -- Chosen by the app, so that a request that is sent twice leaves one task.
  post_key TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  finished_at INTEGER,
  -- How often it was given out, and the last claim, also when that is over.
  claims INTEGER NOT NULL DEFAULT 0,
  claim_id TEXT,
  -- While it is claimed: until when the agent can say nothing. While it is silent: since when. While it waits: when the user gave it out again.
  lease_until INTEGER,
  UNIQUE (agent_id, post_key)
);
CREATE INDEX IF NOT EXISTS idx_inbox_tasks_state ON inbox_tasks(state, agent_id);
CREATE TABLE IF NOT EXISTS inbox_claims (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  claim_key TEXT,
  at INTEGER NOT NULL,
  given INTEGER NOT NULL DEFAULT 1,
  -- The entry in sent_requests.
  sent_id TEXT NOT NULL,
  answer TEXT,
  answer_status TEXT,
  answered_at INTEGER,
  -- 1 when it did not become the answer of the task.
  late INTEGER,
  UNIQUE (agent_id, claim_key)
);
CREATE INDEX IF NOT EXISTS idx_inbox_claims_task ON inbox_claims(task_id);
CREATE TABLE IF NOT EXISTS inbox_notes (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  note_key TEXT,
  at INTEGER NOT NULL,
  text TEXT NOT NULL,
  UNIQUE (claim_id, note_key)
);
CREATE INDEX IF NOT EXISTS idx_inbox_notes_task ON inbox_notes(task_id);
CREATE TABLE IF NOT EXISTS inbox_files (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL,
  -- The claim with whose answer it came.
  claim_id TEXT NOT NULL,
  name TEXT NOT NULL,
  -- By its content.
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content BLOB NOT NULL,
  -- The record that the user has made of it.
  record_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_inbox_files_claim ON inbox_files(claim_id);
-- From a task of the user that is gone now. Whoever has it already hears of it with the next request.
CREATE TRIGGER IF NOT EXISTS inbox_task_record_deleted AFTER DELETE ON records
BEGIN
  UPDATE inbox_tasks SET state='cancelled',reason='user',finished_at=CAST(strftime('%s','now') AS INTEGER)*1000,lease_until=NULL
  WHERE state IN ('waiting','claimed','silent') AND post_key >= 'record:'||OLD.id||':' AND post_key < 'record:'||OLD.id||';' AND instr(substr(post_key,length(OLD.id)+9),':')=0;
END;`;

/** The key of a task that comes from a record of the user, so that the two find each other and one press leaves one task. */
const RECORD_KEY = /^record:(.+):[^:]*$/;

/** Whether agents can come in from outside. It is no setting, so that nothing that changes settings can switch it. */
const DOOR_KEY = "agentInbox.door", KEPT_KEY = "agentInbox.keptPorts";
export const INBOX_PORT = 47823;

const MINUTE = 60_000, DAY = 86_400_000;
export const INBOX_LIMITS = {
  agents: 20, name: 60, ownNote: 500,
  /** What an agent says about itself: one text, and a list of short ones. */
  about: 300, can: 12, canEach: 80,
  /** In characters. */
  task: 8_000, note: 2_000, answer: 20_000, key: 200,
  /** Of one agent. */
  openTasks: 20,
  /** Of one task. */
  notes: 100,
  /** How often one claim is answered again with the same key. */
  repeats: 5,
  leaseMs: 10 * MINUTE,
  /** Nobody expects a task to begin after that, or an answer after such a silence. */
  waitMs: 7 * DAY,
} as const;

export const INBOX_KINDS = ["pickle", "muse", "other"] as const;
export type InboxKind = typeof INBOX_KINDS[number];
export type InboxRoute = "http" | "mcp";
/** `silent`: an agent has it, and has said nothing for longer than its lease. */
export type InboxTaskState = "waiting" | "claimed" | "silent" | "done" | "failed" | "cancelled";
/** Why a task ended without an answer that says "done". */
export type InboxReason = "agent" | "leases" | "not_picked_up" | "user" | "revoked" | "restored";

export interface InboxNote { at: string; text: string }
/** `savedAs` is the record that the user has made of it. The content is given out only for that. */
export interface InboxFile { id: string; name: string; type: string; size: number; savedAs?: string }
export interface InboxAnswer { at: string; text: string; status: "done" | "failed"; files?: InboxFile[] }
export interface InboxTask {
  /** For the next page. */
  number: number;
  id: string;
  text: string;
  /** The task of the user that this came from. */
  recordId?: string;
  createdAt: string;
  state: InboxTaskState;
  reason?: InboxReason;
  finishedAt?: string;
  /** How often the agent has got it. */
  claims: number;
  /** While an agent has it. */
  leaseUntil?: string;
  /** While it is silent. */
  silentSince?: string;
  /** The newest ones, oldest first. `noteCount` is all of them. */
  notes: InboxNote[];
  noteCount: number;
  answer?: InboxAnswer;
  /** Answers that came when the task was cancelled, or when another claim had it. The agent may have done the work all the same. */
  late: InboxAnswer[];
}
/** What an agent says about itself. Nobody has checked it. */
export interface InboxHello { at: string; about: string; can: string[] }
export interface InboxAgent {
  id: string;
  kind: InboxKind;
  name: string;
  createdAt: string;
  token: "active" | "expired" | "revoked" | "restored";
  tokenMadeAt: string;
  /** Of a token that ends by itself, and for how many days it was made. */
  tokenEndsAt?: string;
  tokenDays?: number;
  /** One of `AGENT_ICONS`, or a small picture as a data address. */
  icon?: string;
  /** Any request with its token, and the way that it took. */
  lastSeenAt?: string;
  lastRoute?: InboxRoute;
  /** When it last took a task, and when it last sent an answer that says "done" and counted. Both since this token was made. */
  lastClaimAt?: string;
  lastDoneAt?: string;
  /** Only while its token is good. */
  hello?: InboxHello;
  /** The user's own words. They are for the user alone. */
  note?: string;
  waiting: number;
  claimed: number;
}
export interface InboxDoor { enabled: boolean; port: number; /** The https address of the tunnel. */ url: string; /** The address that the user has let Solum open with Tailscale. It is there only while solumd runs. */ funnel?: { address: string }; approved?: ApprovedDoor }

/** The user's last press that opened the inbox, for this exact workspace, port and address. Only with it does the inbox open again after a start. */
export interface ApprovedDoor { workspace: string; port: number; url: string }

export interface ClaimedTask { id: string; claim: string; text: string; /** 1 for the first time. */ attempt: number; leaseUntil: string }

/** More than can be open at the same time. */
const PAGE = 25, SHOWN_NOTES = 10;

/** A request of an agent that is not carried out. The message is for the agent, in English, and never holds what it sent. */
export class InboxRefusal extends Error {
  constructor(readonly code: "invalid" | "not_found" | "claim_over" | "conflict" | "too_long" | "too_many", message: string) { super(message); }
}

/** Of one agent, for the log of permissions. */
export const inboxPermission = (agentId: string) => `inbox-agent:${agentId}`;

type Row = Record<string, unknown>;
const iso = (ms: unknown) => new Date(ms as number).toISOString();
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** SQLite keeps no half of a character, and a NUL would end the text for some readers. */
const clean = (text: string) => Buffer.from(text).toString().replaceAll("\0", "");

export class AgentInbox {
  private readonly sent: SentLog;

  constructor(private readonly db: OneDb, private readonly now: () => number = Date.now) {
    db.sqlite.exec(TABLES);
    for (const [column, type] of [["last_claim_at", "INTEGER"], ["last_done_at", "INTEGER"], ["hello", "TEXT"], ["hello_at", "INTEGER"], ["note", "TEXT"], ["icon", "TEXT"], ["token_ends_at", "INTEGER"], ["token_days", "INTEGER"]] as const) addColumn(db, "inbox_agents", column, type);
    // For agents from before these columns, from the tasks that are still there.
    for (const [column, at, only] of [["last_claim_at", "at", ""], ["last_done_at", "answered_at", "AND answer_status = 'done' AND late = 0"]] as const) {
      db.sqlite.exec(`UPDATE inbox_agents SET ${column} = (SELECT MAX(${at}) FROM inbox_claims c WHERE c.agent_id = inbox_agents.id AND c.${at} >= token_made_at ${only}) WHERE ${column} IS NULL`);
    }
    this.sent = new SentLog(db, () => new Date(now()));
  }

  // The user, in the app

  door(): InboxDoor {
    return { enabled: false, port: INBOX_PORT, url: "", ...this.db.getSetting<Partial<InboxDoor>>(DOOR_KEY) };
  }

  setDoor(change: Partial<InboxDoor>): InboxDoor {
    const door = { ...this.door(), ...change };
    this.db.setSetting(DOOR_KEY, door);
    return door;
  }

  /** The ports that a program of Solum keeps when solumd ends, with what only that program and Solum know. Also those where it is not found any more. */
  keptPorts(): KeptPort[] { return this.db.getSetting<KeptPort[]>(KEPT_KEY) ?? []; }

  setKeptPorts(ports: KeptPort[]) { if (ports.length || this.keptPorts().length) this.db.setSetting(KEPT_KEY, ports); }

  agents(): InboxAgent[] {
    this.settleNow();
    return this.db.sqlite.prepare(`SELECT a.*, (SELECT COUNT(*) FROM inbox_tasks t WHERE t.agent_id = a.id AND t.state = 'waiting') AS waiting,
      (SELECT COUNT(*) FROM inbox_tasks t WHERE t.agent_id = a.id AND t.state = 'claimed') AS claimed FROM inbox_agents a ORDER BY a.created_at, a.rowid`).all().map((row) => toAgent(row, this.now()));
  }

  agent(id: string): InboxAgent | null { return this.agents().find((agent) => agent.id === id) ?? null; }

  /** The token is in this one answer and nowhere else. */
  add(kind: InboxKind, name: string, { days = 0, icon = "" }: { days?: number; icon?: string } = {}): { agent: InboxAgent; token: string } {
    const title = clean(name).replace(/\s+/g, " ").trim(), id = randomUUID(), token = newToken();
    if (!title || title.length > INBOX_LIMITS.name) throw told(TypeError, "Give the agent a name of at most {count} characters.", { count: INBOX_LIMITS.name });
    checkDays(days);
    checkIcon(icon);
    this.db.transaction(() => {
      const names = this.db.sqlite.prepare("SELECT name FROM inbox_agents").all().map((row) => (row.name as string).toLowerCase());
      if (names.includes(title.toLowerCase())) throw told(TypeError, "There is an agent with this name already. Choose another name.");
      if (names.length >= INBOX_LIMITS.agents) throw told(TypeError, "These are {count} agents already. Remove one first.", { count: INBOX_LIMITS.agents });
      this.db.sqlite.prepare("INSERT INTO inbox_agents (id, kind, name, created_at, token_hash, token_made_at, token_ends_at, token_days, icon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, kind, title, this.now(), hash(token), this.now(), this.end(days), days || null, icon || null);
    });
    return { agent: this.agent(id)!, token };
  }

  private end(days: number) { return days ? this.now() + days * DAY : null; }

  /** The one before is no longer good from the next request on, and the new one is good for as long as that was made for, unless the user says otherwise. Open tasks stay. What was seen of the agent was with the token before, so it proves nothing any more. */
  renew(id: string, days = this.agent(id)?.tokenDays ?? 0): { agent: InboxAgent; token: string } | null {
    checkDays(days);
    const token = newToken();
    const { changes } = this.db.sqlite.prepare("UPDATE inbox_agents SET token_hash = ?, token_made_at = ?, token_ends_at = ?, token_days = ?, token_ended = NULL, last_seen_at = NULL, last_route = NULL, last_claim_at = NULL, last_done_at = NULL, hello = NULL, hello_at = NULL WHERE id = ?").run(hash(token), this.now(), this.end(days), days || null, id);
    return changes ? { agent: this.agent(id)!, token } : null;
  }

  /** Counts from the next request on, also for a claim that is open. A later token does not bring the open tasks back. */
  revoke(id: string): InboxAgent | null {
    this.act(() => {
      this.db.sqlite.prepare("UPDATE inbox_agents SET token_hash = NULL, token_ended = 'revoked', hello = NULL, hello_at = NULL WHERE id = ?").run(id);
      this.db.sqlite.prepare(`UPDATE inbox_tasks SET state = 'cancelled', reason = 'revoked', finished_at = ?, lease_until = NULL WHERE agent_id = ? AND state IN (${OPEN})`).run(this.now(), id);
    });
    // The token is what the agent's access was tied to, so its Memory Forest permission goes with it (#524).
    new ForestReadGrants(this.db).revoke(id);
    return this.agent(id);
  }

  /** For the user alone: no request of an agent gives it out. Empty for none. */
  setNote(id: string, given: string): InboxAgent | null {
    const note = clean(given).trim();
    if (note.length > INBOX_LIMITS.ownNote) throw told(TypeError, "A note can have at most {count} characters. This one has {length}.", { count: INBOX_LIMITS.ownNote, length: note.length });
    this.db.sqlite.prepare("UPDATE inbox_agents SET note = ? WHERE id = ?").run(note || null, id);
    return this.agent(id);
  }

  /** One of Solum's own, or a picture that the app has made small. Empty for the usual one. */
  setIcon(id: string, icon: string): InboxAgent | null {
    checkIcon(icon);
    this.db.sqlite.prepare("UPDATE inbox_agents SET icon = ? WHERE id = ?").run(icon || null, id);
    return this.agent(id);
  }

  /**
   * Makes a record of a file that an agent has sent, which is the user's own press. The same press again finds the record that is there. The
   * record says whose it is, so it counts as somebody else's words like everything of an agent.
   */
  saveFile(id: string): { record: string; similar?: DuplicateNotice } | null {
    const { sqlite } = this.db, row = sqlite.prepare("SELECT f.*, a.name AS agent FROM inbox_files f JOIN inbox_tasks t ON t.id = f.task_id JOIN inbox_agents a ON a.id = t.agent_id WHERE f.id = ?").get(id);
    if (!row) return null;
    if (row.record_id !== null && this.db.getRecord(row.record_id as string)) return { record: row.record_id as string };
    const name = row.name as string, record = randomUUID(), file = this.db.storeFile({ name, mimeType: row.type as string, bytes: row.content as Uint8Array });
    let similar: DuplicateNotice | undefined;
    try {
      this.db.transaction(() => {
        // #903: a file whose name looks like one that is here already is only noted beside the new record. Nothing is blocked or merged.
        similar = duplicateNoticeOf(lookForExisting({ type: "artifact", title: name, properties: { agent: row.agent as string } }, this.db.listRecords({ type: "artifact" })));
        this.db.createRecord({ id: record, type: "artifact", title: name, properties: { agent: row.agent as string }, provenance: "agent_service" });
        this.db.listFile(file, record);
        sqlite.prepare("UPDATE inbox_files SET record_id = ? WHERE id = ?").run(record, id);
      });
    } catch (error) {
      this.db.dropFile(file);
      throw error;
    }
    return { record, ...(similar && { similar }) };
  }

  /** With its tasks and their answers. What was sent stays in the list of what left this computer. */
  remove(id: string): boolean {
    return this.db.transaction(() => {
      for (const table of ["inbox_notes", "inbox_claims", "inbox_files"]) this.db.sqlite.prepare(`DELETE FROM ${table} WHERE task_id IN (SELECT id FROM inbox_tasks WHERE agent_id = ?)`).run(id);
      this.db.sqlite.prepare("DELETE FROM inbox_tasks WHERE agent_id = ?").run(id);
      const removed = this.db.sqlite.prepare("DELETE FROM inbox_agents WHERE id = ?").run(id).changes > 0;
      // An agent that is gone keeps no Memory Forest permission either (#524).
      if (removed) new ForestReadGrants(this.db).revoke(id);
      return removed;
    });
  }

  /** `key` stands for this one task. The same request again gives the task that is there. */
  post(agentId: string, { text: given, key }: { text: string; key: string }): InboxTask | null {
    const text = clean(given).trim();
    if (!text) throw told(TypeError, "Write the task first.");
    if (text.length > INBOX_LIMITS.task) throw told(TypeError, "A task can have at most {count} characters. This one has {length}.", { count: INBOX_LIMITS.task, length: text.length });
    if (!key || key.length > INBOX_LIMITS.key) throw new TypeError("key must have 1 to 200 characters.");
    const id = this.act(() => {
      const { sqlite } = this.db;
      const agent = sqlite.prepare("SELECT token_hash, token_ends_at FROM inbox_agents WHERE id = ?").get(agentId);
      if (!agent) return null;
      const before = sqlite.prepare("SELECT id, text FROM inbox_tasks WHERE agent_id = ? AND post_key = ?").get(agentId, key);
      if (before) {
        if (before.text !== text) throw new TypeError("This key belongs to another task.");
        return before.id as string;
      }
      if (agent.token_hash === null || isOver(agent, this.now())) throw told(TypeError, "This agent has no token, so it cannot come for a task. Make a new token first.");
      if (this.open(agentId) >= INBOX_LIMITS.openTasks) throw told(TypeError, "{count} tasks are open for this agent already. Wait for an answer, or cancel one.", { count: INBOX_LIMITS.openTasks });
      const task = randomUUID();
      sqlite.prepare("INSERT INTO inbox_tasks (id, agent_id, post_key, text, created_at, state) VALUES (?, ?, ?, ?, ?, 'waiting')").run(task, agentId, key, text, this.now());
      return task;
    });
    return id === null ? null : this.task(id);
  }

  /** One that an agent has can be half done already. It hears of this with its next request. Null when it is not open any more. */
  cancel(id: string): InboxTask | null {
    const changes = this.act(() => this.db.sqlite.prepare(`UPDATE inbox_tasks SET state = 'cancelled', reason = 'user', finished_at = ?, lease_until = NULL WHERE id = ? AND state IN (${OPEN})`).run(this.now(), id).changes);
    return changes ? this.task(id) : null;
  }

  /** The user's own decision, because the agent can still be at work and the task can be half done. Null when it is not silent any more. */
  again(id: string): InboxTask | null {
    const changes = this.act(() => this.db.sqlite.prepare("UPDATE inbox_tasks SET state = 'waiting', lease_until = ? WHERE id = ? AND state = 'silent'").run(this.now(), id).changes);
    return changes ? this.task(id) : null;
  }

  /** Only one that is over. */
  forget(id: string): boolean {
    return this.act(() => {
      if (!this.db.sqlite.prepare(`DELETE FROM inbox_tasks WHERE id = ? AND state NOT IN (${OPEN})`).run(id).changes) return false;
      for (const table of ["inbox_notes", "inbox_claims", "inbox_files"]) this.db.sqlite.prepare(`DELETE FROM ${table} WHERE task_id = ?`).run(id);
      return true;
    });
  }

  /** Newest first. */
  tasks(agentId: string, { before, limit = PAGE }: { before?: number; limit?: number } = {}): { tasks: InboxTask[]; next?: number } {
    this.settleNow();
    const rows = this.db.sqlite.prepare("SELECT * FROM inbox_tasks WHERE agent_id = ? AND number < ? ORDER BY number DESC LIMIT ?").all(agentId, before ?? Number.MAX_SAFE_INTEGER, limit + 1);
    const tasks = rows.slice(0, limit).map((row) => this.toTask(row));
    return { tasks, ...(rows.length > limit && { next: tasks.at(-1)!.number }) };
  }

  task(id: string): InboxTask | null {
    this.settleNow();
    const row = this.db.sqlite.prepare("SELECT * FROM inbox_tasks WHERE id = ?").get(id);
    return row ? this.toTask(row) : null;
  }

  /** What agents got from this record, the newest first. */
  ofRecord(recordId: string): { agentId: string; task: InboxTask }[] {
    this.settleNow();
    return this.db.sqlite.prepare("SELECT * FROM inbox_tasks WHERE post_key >= ? AND post_key < ? ORDER BY number DESC").all(`record:${recordId}:`, `record:${recordId};`)
      .map((row) => ({ agentId: row.agent_id as string, task: this.toTask(row) })).filter(({ task }) => task.recordId === recordId);
  }

  /** Whether this task is one of this agent. */
  has(agentId: string, id: string): boolean {
    return !!this.db.sqlite.prepare("SELECT 1 FROM inbox_tasks WHERE id = ? AND agent_id = ?").get(id, agentId);
  }

  // The agent. Every method gets the id that `whose` gave for the token of the same request.

  /** The agent that this token is good for at this moment. */
  whose(token: string): string | null {
    const found = this.standing(token);
    return found && !found.expired ? found.id : null;
  }

  /** The same, also for a token that has come to its end. Who has that one had the right one, so it may be told. */
  standing(token: string): { id: string; expired: boolean } | null {
    const given = hash(token);
    let found: { id: string; expired: boolean } | null = null;
    // Looks at all of them, so that the time says nothing about which one was close.
    for (const row of this.db.sqlite.prepare("SELECT id, token_hash, token_ends_at FROM inbox_agents WHERE token_hash IS NOT NULL").all()) if (same(given, row.token_hash as string)) found = { id: row.id as string, expired: isOver(row, this.now()) };
    return found;
  }

  seen(agentId: string, route: InboxRoute): void {
    this.db.sqlite.prepare("UPDATE inbox_agents SET last_seen_at = ?, last_route = ? WHERE id = ?").run(this.now(), route, agentId);
  }

  /** Kept for the user to read. It takes the place of the one before, opens nothing for the agent and is no task's answer. */
  hello(agentId: string, { about: given, can = [] }: { about: string; can?: string[] }): void {
    const about = checkText(given, INBOX_LIMITS.about, "about");
    if (can.length > INBOX_LIMITS.can) throw new InboxRefusal("too_long", `can takes at most ${INBOX_LIMITS.can} entries. This one has ${can.length}. Leave some out and send it again.`);
    // One line each, so that no entry looks like several.
    const list = can.map((one) => checkText(one, INBOX_LIMITS.canEach, "An entry of can").replace(/\s+/g, " "));
    this.db.sqlite.prepare("UPDATE inbox_agents SET hello = ?, hello_at = ? WHERE id = ?").run(JSON.stringify({ about, can: list }), this.now(), agentId);
  }

  /** How many tasks wait. */
  count(agentId: string): number {
    return this.act(() => this.db.sqlite.prepare("SELECT COUNT(*) AS n FROM inbox_tasks WHERE agent_id = ? AND state = 'waiting'").get(agentId)!.n as number);
  }

  /**
   * The oldest one that waits. This is where the text leaves this computer, so it is written down first. `key` stands for the claim that
   * is made. Without a task there is none, and the key stays free: an agent that always asks with the same one would never get a task.
   */
  claim(agentId: string, { key }: { key?: string } = {}): ClaimedTask | null {
    checkKey(key);
    return this.act(() => {
      const { sqlite } = this.db;
      const before = key === undefined ? undefined : sqlite.prepare("SELECT * FROM inbox_claims WHERE agent_id = ? AND claim_key = ?").get(agentId, key);
      if (before) {
        const task = this.taskRow(before.task_id);
        if (!isLive(task, before)) return over(task, "This key belongs to a claim that is over. Use a new key.");
        if ((before.given as number) > INBOX_LIMITS.repeats) return new InboxRefusal("too_many", "This claim was asked for too often.");
        sqlite.prepare("UPDATE inbox_claims SET given = given + 1, sent_id = ? WHERE id = ?").run(this.leaves(agentId, task), before.id as string);
        return toClaimed(task, before.id);
      }
      const task = sqlite.prepare("SELECT * FROM inbox_tasks WHERE agent_id = ? AND state = 'waiting' ORDER BY number LIMIT 1").get(agentId);
      if (!task) return null;
      const id = randomUUID();
      sqlite.prepare("INSERT INTO inbox_claims (id, task_id, agent_id, claim_key, at, sent_id) VALUES (?, ?, ?, ?, ?, ?)").run(id, task.id as string, agentId, key ?? null, this.now(), this.leaves(agentId, task));
      sqlite.prepare("UPDATE inbox_tasks SET state = 'claimed', claims = claims + 1, claim_id = ?, lease_until = ? WHERE id = ?").run(id, this.now() + INBOX_LIMITS.leaseMs, task.id as string);
      sqlite.prepare("UPDATE inbox_agents SET last_claim_at = ? WHERE id = ?").run(this.now(), agentId);
      return toClaimed(this.taskRow(task.id), id);
    });
  }

  /**
   * Also gives the agent more time, and after a silence the task is its own again, as long as nobody else has got it. When this is refused,
   * the task is not the agent's any more.
   */
  progress(agentId: string, { claim, text: given, key }: { claim: string; text: string; key?: string }): { leaseUntil: string; replayed: boolean } {
    checkKey(key);
    const text = checkText(given, INBOX_LIMITS.note);
    return this.act(() => {
      const { sqlite } = this.db, found = this.claimRow(agentId, claim);
      if (!found) return unknownClaim();
      const task = this.taskRow(found.task_id);
      if (task.claim_id !== claim || !["claimed", "silent", "waiting"].includes(task.state as string)) return over(task);
      const before = key === undefined ? undefined : sqlite.prepare("SELECT text FROM inbox_notes WHERE claim_id = ? AND note_key = ?").get(claim, key);
      if (before) return before.text === text ? { leaseUntil: iso(task.lease_until), replayed: true } : new InboxRefusal("conflict", "This key belongs to another note. Use a new key.");
      if (sqlite.prepare("SELECT COUNT(*) AS n FROM inbox_notes WHERE task_id = ?").get(task.id as string)!.n as number >= INBOX_LIMITS.notes) return new InboxRefusal("too_many", `A task takes at most ${INBOX_LIMITS.notes} notes. Send the answer.`);
      const until = this.now() + INBOX_LIMITS.leaseMs;
      sqlite.prepare("INSERT INTO inbox_notes (task_id, claim_id, note_key, at, text) VALUES (?, ?, ?, ?, ?)").run(task.id as string, claim, key ?? null, this.now(), text);
      sqlite.prepare("UPDATE inbox_tasks SET state = 'claimed', lease_until = ? WHERE id = ?").run(until, task.id as string);
      this.sent.end(found.sent_id as string, "ok");
      return { leaseUntil: iso(until), replayed: false };
    });
  }

  /**
   * The answer of the last claim counts however late it is, as long as nobody has got the task again, because the work is
   * done. Any other late one is refused, but kept for the user: the agent may have done something twice, or after a cancel.
   * The claim stands for the one answer. The same again is the same request, and another one never replaces it. Files come with it or not at
   * all: when one of them is not taken, the answer is not either, and the agent can send it again without that one.
   */
  reply(agentId: string, { claim, text: given, status, files: sent = [] }: { claim: string; text: string; status: "done" | "failed"; files?: GivenFile[] }): { task: string; state: InboxTaskState; replayed: boolean } {
    const text = checkText(given, INBOX_LIMITS.answer), files = takeFiles(sent);
    if (!Array.isArray(files)) throw new InboxRefusal(files.code, files.why);
    return this.act(() => {
      const { sqlite } = this.db, found = this.claimRow(agentId, claim);
      if (!found) return unknownClaim();
      const task = this.taskRow(found.task_id);
      if (found.answered_at !== null) {
        if (text !== found.answer || status !== found.answer_status || !this.hasFiles(claim, files)) return new InboxRefusal("conflict", "This claim has another answer already. Nothing was changed.");
        return found.late ? over(task, KEPT) : { task: task.id as string, state: task.state as InboxTaskState, replayed: true };
      }
      const counts = task.claim_id === claim && (["waiting", "claimed", "silent"].includes(task.state as string) || task.state === "failed" && (task.reason === "leases" || task.reason === "not_picked_up"));
      sqlite.prepare("UPDATE inbox_claims SET answer = ?, answer_status = ?, answered_at = ?, late = ? WHERE id = ?").run(text, status, this.now(), Number(!counts), claim);
      const keep = sqlite.prepare("INSERT INTO inbox_files (id, task_id, claim_id, name, type, size, sha256, content) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const { name, type, bytes, sha256 } of files) keep.run(randomUUID(), task.id as string, claim, name, type, bytes.length, sha256, bytes);
      this.sent.end(found.sent_id as string, "ok");
      if (!counts) return over(task, KEPT);
      sqlite.prepare("UPDATE inbox_tasks SET state = ?, reason = ?, finished_at = ?, lease_until = NULL WHERE id = ?").run(status, status === "failed" ? "agent" : null, this.now(), task.id as string);
      if (status === "done") sqlite.prepare("UPDATE inbox_agents SET last_done_at = ? WHERE id = ?").run(this.now(), agentId);
      return { task: task.id as string, state: status, replayed: false };
    });
  }

  /** How it stands with one of the agent's own tasks. Without the text of the task, which only a claim gives out. */
  result(agentId: string, taskId: string): { task: string; state: InboxTaskState; reason?: InboxReason; attempts: number; answer?: Omit<InboxAnswer, "files"> & { files?: { name: string; size: number }[] } } {
    return this.act(() => {
      const row = this.db.sqlite.prepare("SELECT * FROM inbox_tasks WHERE id = ? AND agent_id = ?").get(taskId, agentId);
      if (!row) return new InboxRefusal("not_found", "There is no such task for you.");
      const { id, state, reason, claims, answer } = this.toTask(row);
      // What the user has done with a file is none of the agent's business.
      return { task: id, state, ...(reason && { reason }), attempts: claims, ...(answer && { answer: { ...answer, ...(answer.files && { files: answer.files.map(({ name, size }) => ({ name, size })) }) } }) };
    });
  }

  /** What has ended by now ends first. A refusal is thrown after everything is saved, because some of them keep something. */
  private act<T>(work: () => T | InboxRefusal): T {
    const result = this.db.transaction(() => { this.settle(); return work(); });
    if (result instanceof InboxRefusal) throw result;
    return result;
  }

  private settleNow() {
    const due = this.db.sqlite.prepare("SELECT 1 FROM inbox_tasks WHERE (state = 'claimed' AND lease_until NOT BETWEEN ? AND ?) OR (state = 'waiting' AND COALESCE(lease_until, created_at) <= ?) OR (state = 'silent' AND lease_until <= ?) LIMIT 1");
    if (due.get(this.now() + 1, this.now() + INBOX_LIMITS.leaseMs, this.now() - INBOX_LIMITS.waitMs, this.now() - INBOX_LIMITS.waitMs)) this.act(() => undefined);
  }

  private settle() {
    const now = this.now(), { sqlite } = this.db;
    // Only after the clock was put back. The agent would keep the task for as long as that was.
    sqlite.prepare("UPDATE inbox_tasks SET lease_until = ? WHERE state = 'claimed' AND lease_until > ?").run(now + INBOX_LIMITS.leaseMs, now + INBOX_LIMITS.leaseMs);
    const long = now - INBOX_LIMITS.waitMs;
    // The time that it is silent since stays in lease_until. It is given to nobody else: see the top of this file.
    sqlite.prepare("UPDATE inbox_tasks SET state = 'silent' WHERE state = 'claimed' AND lease_until <= ?").run(now);
    sqlite.prepare("UPDATE inbox_tasks SET state = 'failed', reason = 'leases', finished_at = ?, lease_until = NULL WHERE state = 'silent' AND lease_until <= ?").run(now, long);
    sqlite.prepare("UPDATE inbox_tasks SET state = 'failed', reason = 'not_picked_up', finished_at = ?, lease_until = NULL WHERE state = 'waiting' AND COALESCE(lease_until, created_at) <= ?").run(now, long);
  }

  private hasFiles(claim: string, files: TakenFile[]): boolean {
    const kept = this.db.sqlite.prepare("SELECT name, sha256 FROM inbox_files WHERE claim_id = ? ORDER BY number").all(claim);
    return kept.length === files.length && kept.every((row, i) => row.name === files[i]!.name && row.sha256 === files[i]!.sha256);
  }

  private open(agentId: string) {
    return this.db.sqlite.prepare(`SELECT COUNT(*) AS n FROM inbox_tasks WHERE agent_id = ? AND state IN (${OPEN})`).get(agentId)!.n as number;
  }

  private leaves(agentId: string, task: Row): string {
    const name = this.db.sqlite.prepare("SELECT name FROM inbox_agents WHERE id = ?").get(agentId)!.name as string;
    new PermissionStore(this.db).noteFeature("used", { id: inboxPermission(agentId), name }, "inbox");
    return this.sent.begin({ usedFor: "agent_task", name, place: { at: "host", name }, allowed: [{ yes: "agent" }], parts: [{ kind: "task", count: 1 }], text: { task: task.text } });
  }

  private taskRow(id: unknown): Row { return this.db.sqlite.prepare("SELECT * FROM inbox_tasks WHERE id = ?").get(id as string)!; }
  private claimRow(agentId: string, id: string): Row | undefined { return this.db.sqlite.prepare("SELECT * FROM inbox_claims WHERE id = ? AND agent_id = ?").get(id, agentId); }

  private toTask(row: Row): InboxTask {
    const id = row.id as string, recordId = RECORD_KEY.exec(row.post_key as string)?.[1], { sqlite } = this.db;
    const answers = sqlite.prepare("SELECT * FROM inbox_claims WHERE task_id = ? AND answered_at IS NOT NULL ORDER BY answered_at, rowid").all(id);
    const filesOf = sqlite.prepare("SELECT id, name, type, size, (SELECT r.id FROM records r WHERE r.id = f.record_id) AS saved FROM inbox_files f WHERE claim_id = ? ORDER BY number");
    const toAnswer = (claim: Row): InboxAnswer => {
      const files = filesOf.all(claim.id as string).map(({ id, name, type, size, saved }): InboxFile => ({ id: id as string, name: name as string, type: type as string, size: size as number, ...(saved !== null && { savedAs: saved as string }) }));
      return { at: iso(claim.answered_at), text: claim.answer as string, status: claim.answer_status as InboxAnswer["status"], ...(files.length && { files }) };
    };
    const answer = answers.find(({ late }) => late === 0);
    return {
      number: row.number as number, id, text: row.text as string, ...(recordId && { recordId }), createdAt: iso(row.created_at), state: row.state as InboxTaskState,
      ...(row.reason !== null && { reason: row.reason as InboxReason }), ...(row.finished_at !== null && { finishedAt: iso(row.finished_at) }), claims: row.claims as number,
      ...(row.state === "claimed" && { leaseUntil: iso(row.lease_until) }), ...(row.state === "silent" && { silentSince: iso(row.lease_until) }),
      noteCount: sqlite.prepare("SELECT COUNT(*) AS n FROM inbox_notes WHERE task_id = ?").get(id)!.n as number,
      notes: sqlite.prepare("SELECT at, text FROM inbox_notes WHERE task_id = ? ORDER BY number DESC LIMIT ?").all(id, SHOWN_NOTES).reverse().map(({ at, text }) => ({ at: iso(at), text: text as string })),
      ...(answer && { answer: toAnswer(answer) }), late: answers.filter(({ late }) => late === 1).map(toAnswer),
    };
  }
}

/**
 * In a database that a restore has put in place. A token of then could have been revoked since, and a task of then could have been done
 * since, so none of them is good any more, and nobody can come in until the user opens the inbox again.
 */
export function closeRestoredInbox(sqlite: DatabaseSync, now = Date.now()): void {
  sqlite.prepare("DELETE FROM settings WHERE key = ?").run(DOOR_KEY);
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'inbox_agents'").get()) return;
  sqlite.exec("UPDATE inbox_agents SET token_hash = NULL, token_ended = 'restored' WHERE token_hash IS NOT NULL");
  sqlite.prepare(`UPDATE inbox_tasks SET state = 'cancelled', reason = 'restored', finished_at = ?, lease_until = NULL WHERE state IN (${OPEN})`).run(now);
}

/** The address as it goes into the text for the agent. Refuses what an agent in the cloud could not reach. Empty for none. */
export function publicAddress(text: string): string {
  if (!text.trim()) return "";
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : undefined;
  if (url?.protocol !== "https:") throw told(TypeError, "Give the whole address that your tunnel shows. It starts with https://.");
  // It ends up in a small script, so nothing in it may mean something there.
  if (url.username || url.password || url.search || url.hash || text.length > 300 || !/^[\w./~%-]*$/.test(url.pathname)) throw told(TypeError, "Give only the address, without a password, a question mark or a # in it.");
  // A name can have a quote or $(…) in it for `URL`, and it also goes into a command for the terminal.
  if (!/^[a-z\d-]+(\.[a-z\d-]+)+$/.test(url.hostname) || /^[\d.]+$|\.(local|internal|localhost|test)$/.test(url.hostname)) throw told(TypeError, "An agent in the cloud cannot reach this address. It needs a public name, such as the one that your tunnel shows.");
  return url.href.replace(/\/+$/, "");
}

/** With a beginning by which programs that look for secrets can know it. */
const newToken = () => `solum_inbox_${randomBytes(32).toString("base64url")}`;

/** The states of a task that is not over. */
const OPEN = "'waiting', 'claimed', 'silent'";
const KEPT = "Your answer was not taken as the answer of the task, but the user can read it. Do not send it again.";
const isLive = (task: Row, claim: Row) => task.state === "claimed" && task.claim_id === claim.id;
const unknownClaim = () => new InboxRefusal("not_found", "There is no such claim for you.");

function over(task: Row, more = "Stop working on it."): InboxRefusal {
  const why = task.state === "cancelled" ? "The user has cancelled this task." : task.state === "claimed" || task.state === "silent" || task.state === "waiting" ? "The time of this claim ran out." : "This task is over.";
  return new InboxRefusal("claim_over", `${why} ${more}`);
}

function checkKey(key: string | undefined) {
  if (key !== undefined && (!key.trim() || key.length > INBOX_LIMITS.key)) throw new InboxRefusal("invalid", `key must have 1 to ${INBOX_LIMITS.key} characters.`);
}

function checkText(given: string, most: number, what = "text"): string {
  const text = clean(given).trim();
  if (!text) throw new InboxRefusal("invalid", `${what} must not be empty.`);
  if (text.length > most) throw new InboxRefusal("too_long", `${what} can have at most ${most} characters. This one has ${text.length}. Shorten it and send it again.`);
  return text;
}

const toClaimed = (task: Row, claim: unknown): ClaimedTask => ({ id: task.id as string, claim: claim as string, text: task.text as string, attempt: task.claims as number, leaseUntil: iso(task.lease_until) });

const isOver = (agent: Row, now: number) => agent.token_ends_at !== null && (agent.token_ends_at as number) <= now;

function checkDays(days: number) { if (!(TOKEN_DAYS as readonly number[]).includes(days)) throw new TypeError(`days must be one of ${TOKEN_DAYS.join(", ")}.`); }
function checkIcon(icon: string) { if (icon && !AGENT_ICONS.includes(icon) && !isIconPicture(icon)) throw told(TypeError, "This picture cannot be used as an icon. Choose another one."); }

const toAgent = (row: Row, now: number): InboxAgent => ({
  id: row.id as string, kind: row.kind as InboxKind, name: row.name as string, createdAt: iso(row.created_at),
  token: row.token_hash !== null ? (isOver(row, now) ? "expired" : "active") : row.token_ended === "restored" ? "restored" : "revoked", tokenMadeAt: iso(row.token_made_at),
  ...(row.token_hash !== null && row.token_ends_at !== null && { tokenEndsAt: iso(row.token_ends_at) }), ...(row.token_days !== null && { tokenDays: row.token_days as number }), ...(row.icon !== null && { icon: row.icon as string }),
  ...(row.last_seen_at !== null && { lastSeenAt: iso(row.last_seen_at), lastRoute: row.last_route as InboxRoute }),
  ...(row.last_claim_at !== null && { lastClaimAt: iso(row.last_claim_at) }), ...(row.last_done_at !== null && { lastDoneAt: iso(row.last_done_at) }),
  ...(row.token_hash !== null && !isOver(row, now) && row.hello !== null && { hello: { at: iso(row.hello_at), ...JSON.parse(row.hello as string) as { about: string; can: string[] } } }),
  ...(row.note !== null && { note: row.note as string }),
  waiting: row.waiting as number, claimed: row.claimed as number,
});
