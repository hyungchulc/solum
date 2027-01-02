import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { addColumn, type CreateRecordInput, type OneDb } from "../db/oneDb.js";
import type { RepeatScope } from "../calendar/repeat.js";
import type { RowScope } from "../calendar/rows.js";
import { dayIn, nextSlot } from "../scheduler/cron.js";
import { CONNECTION_ASK, type ConnectionWish } from "../connectors/connectionAsks.js";
import { settingPaths } from "../settings/settings.js";
import type { SchedulerJob, SettingsPatch, SolumSettings } from "../types.js";
import type { DuplicateNotice } from "../db/recordDuplicates.js";
import { scrubSecrets } from "./scrubSecrets.js";

/**
 * Changes that agents over MCP want to make and that wait for a yes of the user (#188). They are in the database, because
 * `solum-mcp` is a program of its own and the user answers in the app.
 *
 *   waiting -> doing -> done | unclear
 *      |-> refused
 *      '-> expired
 *
 * A row leaves `waiting` once, in the same transaction as what the yes allows, or as the start of it. So no yes counts twice, and none
 * is used up for nothing. Only a job is `doing` for longer than that. When Solum ends meanwhile, nobody knows what the job has done, and
 * the row says so (`unclear`) until the user has looked, or for a day.
 * One that nobody answers in time is `expired` for a day (#730). Nothing can take it any more. It keeps only enough to say what it was, and
 * the agent hears of it once.
 * What is over stays for a while without its content, so that the same call again hears what became of it and does nothing twice.
 */
const TABLE = `
CREATE TABLE IF NOT EXISTS agent_asks (
  id TEXT PRIMARY KEY,
  way TEXT NOT NULL,
  -- What the agent calls itself. NULL when it has said no name.
  agent TEXT,
  tool TEXT NOT NULL,
  -- Stands for this way in, name, tool and content. Of an expired one that the agent has heard of, it is with TOLD behind it, so that the same call is a new question.
  key TEXT NOT NULL UNIQUE,
  -- What would be done, as JSON. NULL once it is over. Of an unclear one it stays, because the user has to know what to look at. Of an expired
  -- one it is an AskBrief, and NULL once the user has let it go or the agent has asked again. The row stays then, so that what is older than it is no news.
  input TEXT,
  at INTEGER NOT NULL,
  until INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'doing', 'done', 'refused', 'unclear', 'expired')),
  -- The id of what it made. Never the content, which the user can delete where it is.
  result TEXT,
  -- 1 when it came with the key of an agent that the user has let in, so that the name is more than what it calls itself.
  known INTEGER
);`;
const TOLD = " told";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const AGENT_ASK_LIMITS = {
  /** Nobody expects an old question to change something. The user can choose longer, see `askUntil`. */
  waitMs: HOUR,
  /** Of one name, and of all together, because a name costs nothing. */
  waiting: 5, waitingAll: 20,
  /** New ones in an hour, whatever became of them. */
  hour: 30,
  /** In characters. More than that nobody reads before a yes. */
  content: 20_000,
  /** How long the same call hears that nobody knows whether it was done. */
  unclearMs: DAY,
  /** How long one that nobody answered is listed, from when Solum has noticed it. It can have been closed over a weekend. */
  expiredMs: DAY,
  /** So many of these are shown of one name, and of all together. The others are counted. */
  expired: 5, expiredAll: 20,
  /** In characters, of a title in that list. */
  brief: 80,
} as const;

/** The hour by the clock of the user until which a question waits with "evening". */
const EVENING = "0 21 * * *";
/** Until when a question of now waits. With "evening" it is never less than an hour, and in the evening it is an hour, not the evening of tomorrow. */
export function askUntil(wait: SolumSettings["privacy"]["agentAskWait"], now: number, timeZone = ""): number {
  if (wait === "day") return now + DAY;
  const hour = now + AGENT_ASK_LIMITS.waitMs;
  if (wait !== "evening") return hour;
  const evening = nextSlot(EVENING, new Date(now), timeZone);
  return evening && dayIn(timeZone, evening) === dayIn(timeZone, new Date(now)) ? Math.max(hour, evening.getTime()) : hour;
}

/** Over MCP for changes, and in the inbox for the right to use a connection. */
export type AgentWay = "mcp_http" | "mcp_stdio" | "inbox";
export type AgentAskState = "waiting" | "doing" | "done" | "refused" | "unclear" | "expired";
/** Exactly what would be done, with what it is about as that is now. */
export type AgentChange =
  | { kind: "record"; record: Omit<CreateRecordInput, "provenance"> }
  /** Of an event, with what each field is now and what it would be. `scope` is there when it goes to the calendar for that much of a row. */
  | { kind: "event"; event: { id: string; title: string; startAt?: string; calendar?: string }; /** The change goes to that calendar too. */ sends: boolean; scope?: RowScope; changes: { field: "title" | "startAt" | "endAt" | "location" | "body"; from: string | null; to: string | null }[] }
  /**
   * Of a task, another date or whether it is done. `scope` is there for the date of one that Solum repeats, and `next` is when the next one comes once this one is done. `takesNext`: it is opened again, so
   * the one that came after it goes. `sends`: the change goes to that list too.
   */
  | { kind: "task"; task: { id: string; title: string; dueAt?: string; list?: string }; sends: boolean; scope?: RepeatScope; next?: string; takesNext?: true; changes: { field: "dueAt" | "status"; from: string | null; to: string | null }[] }
  | { kind: "job"; job: Pick<SchedulerJob, "id" | "type" | "name" | "description">; /** Of its steps, when it has some. */ version?: number }
  | { kind: "settings"; changes: { path: string; from: unknown; to: unknown }[] }
  /** To use a connection, for `ttlMs` from the yes on. `scopes` are those of the provider, in words. `reason` is what the agent says. */
  | { kind: "connection"; connection: { connector: string; service: string; account?: string; capabilities: ConnectionWish["capabilities"]; scopes: string[]; ttlMs: number }; reason?: string };

export interface AgentAsk {
  id: string;
  /** Stands for all that is shown here. A yes sends it back, and counts for nothing else. */
  digest: string;
  at: string;
  until: string;
  way: AgentWay;
  /** What the agent calls itself. Solum cannot check it, unless it is `known` by its key (`LocalAgents`). */
  agent?: string;
  known?: true;
  change: AgentChange;
  /**
   * #903: records that look like the one that it asks to add, shown beside the question to the person. A notice only:
   * nothing is merged or dropped, and it is left out of the digest so that a change to another record does not undo a yes.
   */
  similar?: DuplicateNotice;
}

/** A job that the user has allowed, and that was cut off. It may have been done. */
export interface UnclearAsk extends Pick<AgentAsk, "id" | "at" | "way" | "agent" | "known"> { job: Pick<SchedulerJob, "id" | "type" | "name"> }

/** All that is kept of a question that nobody answered: what kind of change it was and about what, without the content or a value. */
export type AskBrief =
  | { kind: "record"; type: CreateRecordInput["type"]; title: string }
  | { kind: "event" | "task"; recordId: string }
  | { kind: "job"; jobId: string }
  | { kind: "settings"; paths: string[] }
  | { kind: "connection"; connectorId: string; serviceId: string };
/** By the name of the tool. Undefined for one that this version does not know. */
function briefOf(tool: string, input: unknown): AskBrief | undefined {
  if (tool === "scheduler_run") return { kind: "job", jobId: (input as { jobId: string }).jobId };
  if (tool === CONNECTION_ASK) { const { connectorId, serviceId } = input as ConnectionWish; return { kind: "connection", connectorId, serviceId }; }
  if (tool === "settings_update") return { kind: "settings", paths: settingPaths(input as SettingsPatch) };
  if (tool === "db_change_event" || tool === "db_change_task") return { kind: tool === "db_change_task" ? "task" : "event", recordId: (input as { id: string }).id };
  if (tool !== "db_create_record") return undefined;
  // Cut only after that, because a part of a key does not look like one.
  const { type, title } = input as CreateRecordInput, all = [...scrubSecrets(title)];
  return { kind: "record", type, title: all.length > AGENT_ASK_LIMITS.brief ? all.slice(0, AGENT_ASK_LIMITS.brief - 1).join("") + "…" : all.join("") };
}

/** A question that nobody answered in time. It can do nothing any more. */
export interface ExpiredAsk extends Pick<AgentAsk, "id" | "at" | "way" | "agent" | "known"> {
  change: Exclude<AskBrief, { kind: "job" | "event" | "task" | "connection" }> | { kind: "connection"; service: string } | { kind: "event" | "task"; /** Missing when it is not there any more. */ title?: string } | { kind: "job"; job: Pick<SchedulerJob, "id" | "type" | "name"> };
  /** The agent has heard of it, so the same call of it is a new question already. */
  told?: true;
}

export interface AgentAskRow { id: string; way: AgentWay; agent?: string; known?: true; tool: string; input: unknown; at: number; until: number; state: AgentAskState; result?: string; /** Of an expired one: the agent has heard of it. */ told?: true }
type Asked = Pick<AgentAskRow, "way" | "agent" | "known" | "tool" | "input"> & { key: string; /** Until when it waits. An hour, unless it is said. */ until?: (now: number) => number };

const toRow = (row: Record<string, unknown>): AgentAskRow => ({
  id: row.id as string, way: row.way as AgentWay, ...(row.agent !== null && { agent: row.agent as string }), ...(row.known === 1 && { known: true as const }), tool: row.tool as string, input: row.input === null ? undefined : JSON.parse(row.input as string),
  at: row.at as number, until: row.until as number, state: row.state as AgentAskState, ...(row.result !== null && { result: row.result as string }), ...(row.state === "expired" && (row.key as string).endsWith(TOLD) && { told: true as const }),
});

/** A clock that is put right goes back by a moment. What is from later than that is from before the clock was changed. */
const WAITS = `state = 'waiting' AND until > ?1 AND at <= ?1 + ${MINUTE}`;

/** Makes the table, or one from before 'expired' into one of now with all that is in it. */
function openTable(db: OneDb): void {
  const { sqlite } = db, old = () => {
    const sql = sqlite.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'agent_asks'").get()?.sql as string | undefined;
    return sql !== undefined && !sql.includes("'expired'") && sql;
  };
  if (old()) db.transaction(() => {
    // Another program on the workspace can have done it in between.
    const sql = old();
    // Only a test of this had a table without 'unclear'. Nothing can be taken from it.
    if (sql && !sql.includes("'unclear'")) sqlite.exec("DROP TABLE agent_asks");
    else if (sql) {
      const columns = "id, way, agent, tool, key, input, at, until, state, result";
      sqlite.exec(`ALTER TABLE agent_asks RENAME TO agent_asks_before; ${TABLE} INSERT INTO agent_asks (${columns}) SELECT ${columns} FROM agent_asks_before ORDER BY rowid; DROP TABLE agent_asks_before`);
    }
  });
  sqlite.exec(TABLE);
}

export class AgentAsks {
  constructor(private readonly db: OneDb, private readonly now: () => number = Date.now) {
    openTable(db);
    addColumn(db, "agent_asks", "known", "INTEGER");
  }

  /**
   * Ends what nobody has answered in time, and forgets what has been listed for a day. solumd does this whenever it looks at the questions.
   * `solum-mcp` leaves it alone while Solum is not open, because the day would go by before the user could see it.
   */
  settle(): void {
    const now = this.now(), { sqlite } = this.db;
    const due = () => sqlite.prepare(`SELECT id, state, tool, input, until FROM agent_asks WHERE state = 'waiting' AND NOT (${WAITS}) OR state = 'expired' AND (until <= ?1 OR until > ?1 + ${AGENT_ASK_LIMITS.expiredMs}) ORDER BY at, rowid`).all(now);
    // Nearly always there is nothing, and then nothing is written.
    if (!due().length) return;
    this.db.transaction(() => {
      const until = now + AGENT_ASK_LIMITS.expiredMs;
      for (const row of due()) {
        if (row.state === "waiting") {
          const brief = briefOf(row.tool as string, JSON.parse(row.input as string));
          sqlite.prepare("UPDATE agent_asks SET state = 'expired', input = ?, at = MIN(at, ?), until = ? WHERE id = ?").run(brief ? JSON.stringify(brief) : null, now, until, row.id!);
        } else if (row.until as number <= now) sqlite.prepare("DELETE FROM agent_asks WHERE id = ?").run(row.id!);
        // The clock was put back. It stays for a day from now, and not for as long as that was.
        else sqlite.prepare("UPDATE agent_asks SET at = MIN(at, ?), until = ? WHERE id = ?").run(now, until, row.id!);
      }
    });
  }

  /** The same change by the same agent, if it waits, was decided a short while ago, or has ended without the agent having heard of it. */
  find(key: string): AgentAskRow | undefined {
    const row = this.db.sqlite.prepare(`SELECT * FROM agent_asks WHERE key = ?2 AND (state = 'doing' OR until > ?1 AND (state = 'unclear' OR at <= ?1 + ${MINUTE}))`).get(this.now(), key);
    return row && toRow(row);
  }

  /** Null when too many wait already, or too many came in the last hour. */
  add({ way, agent, known, tool, key, input, until }: Asked): AgentAskRow | null {
    const now = this.now(), { sqlite } = this.db;
    return this.db.transaction(() => {
      this.settle();
      // Also what is from later than now, after the clock was put back. It would stay for as long as that was.
      sqlite.prepare(`DELETE FROM agent_asks WHERE state <> 'doing' AND (until <= ?1 OR at > ?1 + ${MINUTE} AND state <> 'unclear')`).run(now);
      const same = this.find(key);
      if (same) return same;
      const count = (where: string, ...values: (string | number | null)[]) => sqlite.prepare(`SELECT COUNT(*) AS n FROM agent_asks WHERE ${where}`).get(...values)!.n as number;
      if (count("state = 'waiting'") >= AGENT_ASK_LIMITS.waitingAll || count("state = 'waiting' AND way = ? AND agent IS ?", way, agent ?? null) >= AGENT_ASK_LIMITS.waiting || count("at > ?", now - HOUR) >= AGENT_ASK_LIMITS.hour) return null;
      // The user is asked about it again, so it is not listed as unanswered beside that.
      sqlite.prepare("UPDATE agent_asks SET key = id, input = NULL WHERE key = ?").run(key + TOLD);
      sqlite.prepare("INSERT INTO agent_asks (id, way, agent, known, tool, key, input, at, until, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')")
        .run(randomUUID(), way, agent ?? null, known ? 1 : null, tool, key, JSON.stringify(input), now, until?.(now) ?? now + AGENT_ASK_LIMITS.waitMs);
      return this.find(key)!;
    });
  }

  /** Oldest first. */
  waiting(): AgentAskRow[] {
    return this.db.sqlite.prepare(`SELECT * FROM agent_asks WHERE ${WAITS} ORDER BY at, rowid`).all(this.now()).map(toRow);
  }

  /** What nobody has answered in time, newest first, with an `AskBrief` as its input. */
  expired(): AgentAskRow[] {
    return this.db.sqlite.prepare("SELECT * FROM agent_asks WHERE state = 'expired' AND input IS NOT NULL AND until > ? ORDER BY until DESC, rowid DESC").all(this.now()).map(toRow);
  }

  /** The one that ended last, also when the user has let it go. As long as it is the same, there is no news. */
  lastExpired(): string | undefined {
    return this.db.sqlite.prepare("SELECT id FROM agent_asks WHERE state = 'expired' AND until > ? ORDER BY until DESC, rowid DESC").get(this.now())?.id as string | undefined;
  }

  /** The agent hears that nobody answered. True for one call only, and from then on the same call is a new question. */
  tell(id: string): boolean {
    return this.db.sqlite.prepare("UPDATE agent_asks SET key = key || ?1 WHERE id = ?2 AND state = 'expired' AND input IS NOT NULL AND substr(key, -length(?1)) <> ?1").run(TOLD, id).changes === 1;
  }

  /** The user lets it be asked again. That allows nothing: the same call is a new question at once, that is all. */
  letAskAgain(id: string): void { this.db.sqlite.prepare("UPDATE agent_asks SET key = id, input = NULL WHERE id = ? AND state = 'expired'").run(id); }

  /** Oldest first, for as long as the user has not looked. */
  unclear(): AgentAskRow[] {
    return this.db.sqlite.prepare("SELECT * FROM agent_asks WHERE state = 'unclear' AND until > ? ORDER BY at, rowid").all(this.now()).map(toRow);
  }

  /** What was done for agents and is still kept, newest first. */
  done(tool: string): AgentAskRow[] {
    return this.db.sqlite.prepare("SELECT * FROM agent_asks WHERE state = 'done' AND tool = ? AND until > ? ORDER BY until DESC, rowid DESC").all(tool, this.now()).map(toRow);
  }

  /** From here on it is decided. False when it does not wait any more, and then nothing may be done. */
  take(id: string): boolean {
    return this.db.sqlite.prepare(`UPDATE agent_asks SET state = 'doing' WHERE id = ?2 AND ${WAITS}`).run(this.now(), id).changes === 1;
  }

  /** Keeps what became of one that was taken for `keepMs`, for the same call again. */
  end(id: string, state: "done" | "refused", keepMs: number, result?: string): void {
    this.db.sqlite.prepare("UPDATE agent_asks SET state = ?, input = NULL, result = ?, until = ? WHERE id = ? AND state = 'doing'").run(state, result ?? null, this.now() + keepMs, id);
  }

  /** It was begun, and nobody can say how it ended. */
  lose(id: string): void {
    this.db.sqlite.prepare("UPDATE agent_asks SET state = 'unclear', until = ? WHERE id = ? AND state = 'doing'").run(this.now() + AGENT_ASK_LIMITS.unclearMs, id);
  }

  /** Not while it is being done, because then the same call could do it a second time. */
  forget(id: string, state: Exclude<AgentAskState, "doing" | "expired">): void { this.db.sqlite.prepare("DELETE FROM agent_asks WHERE id = ? AND state = ?").run(id, state); }
}

const exists = (sqlite: DatabaseSync) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'agent_asks'").get();
/** At a start of solumd. What waits goes on waiting until its time is over. Nobody knows how far a job got that was being done. */
export function endOpenAsks(db: OneDb, now = Date.now()): void {
  if (!exists(db.sqlite)) return;
  const asks = new AgentAsks(db, () => now);
  db.sqlite.prepare("UPDATE agent_asks SET state = 'unclear', until = ? WHERE state = 'doing'").run(now + AGENT_ASK_LIMITS.unclearMs);
  asks.settle();
}

/** An agent on this computer that was taken back asks for nothing any more. */
export function withdrawAsks(db: OneDb, agent: string): void {
  new AgentAsks(db);
  db.sqlite.prepare("DELETE FROM agent_asks WHERE known = 1 AND agent = ? AND state IN ('waiting', 'refused')").run(agent);
}

/** In a database that a restore has put in place: what waited, was decided or was not answered then says nothing about now. */
export function clearRestoredAsks(sqlite: DatabaseSync): void {
  if (exists(sqlite)) sqlite.exec("DELETE FROM agent_asks");
}
