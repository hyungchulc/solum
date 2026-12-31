import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { addColumn, type CreateRecordInput, type OneDb } from "../db/oneDb.js";
import type { SchedulerJob } from "../types.js";

/**
 * Changes that agents over MCP want to make and that wait for a yes of the user (#188). They are in the database, because
 * `solum-mcp` is a program of its own and the user answers in the app.
 *
 *   waiting -> doing -> done | unclear
 *      '-> refused
 *
 * A row leaves `waiting` once, in the same transaction as what the yes allows, or as the start of it. So no yes counts twice, and none
 * is used up for nothing. Only a job is `doing` for longer than that. When Solum ends meanwhile, nobody knows what the job has done, and
 * the row says so (`unclear`) until the user has looked, or for a day.
 * What is over stays for a while without its content, so that the same call again hears what became of it and does nothing twice.
 */
const TABLE = `
CREATE TABLE IF NOT EXISTS agent_asks (
  id TEXT PRIMARY KEY,
  way TEXT NOT NULL,
  -- What the agent calls itself. NULL when it has said no name.
  agent TEXT,
  tool TEXT NOT NULL,
  -- Stands for this way in, name, tool and content.
  key TEXT NOT NULL UNIQUE,
  -- What would be done, as JSON. NULL once it is over. Of an unclear one it stays, because the user has to know what to look at.
  input TEXT,
  at INTEGER NOT NULL,
  until INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'doing', 'done', 'refused', 'unclear')),
  -- The id of what it made. Never the content, which the user can delete where it is.
  result TEXT,
  -- 1 when it came with the key of an agent that the user has let in, so that the name is more than what it calls itself.
  known INTEGER
);`;

const MINUTE = 60_000, HOUR = 60 * MINUTE;
export const AGENT_ASK_LIMITS = {
  /** Nobody expects an old question to change something. */
  waitMs: HOUR,
  /** Of one name, and of all together, because a name costs nothing. */
  waiting: 5, waitingAll: 20,
  /** New ones in an hour, whatever became of them. */
  hour: 30,
  /** In characters. More than that nobody reads before a yes. */
  content: 20_000,
  /** How long the same call hears that nobody knows whether it was done. */
  unclearMs: 24 * HOUR,
} as const;

export type AgentWay = "mcp_http" | "mcp_stdio";
export type AgentAskState = "waiting" | "doing" | "done" | "refused" | "unclear";
/** Exactly what would be done, with what it is about as that is now. */
export type AgentChange =
  | { kind: "record"; record: Omit<CreateRecordInput, "provenance"> }
  | { kind: "job"; job: Pick<SchedulerJob, "id" | "type" | "name" | "description">; /** Of its steps, when it has some. */ version?: number }
  | { kind: "settings"; changes: { path: string; from: unknown; to: unknown }[] };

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
}

/** A job that the user has allowed, and that was cut off. It may have been done. */
export interface UnclearAsk extends Pick<AgentAsk, "id" | "at" | "way" | "agent" | "known"> { job: Pick<SchedulerJob, "id" | "type" | "name"> }

export interface AgentAskRow { id: string; way: AgentWay; agent?: string; known?: true; tool: string; input: unknown; at: number; until: number; state: AgentAskState; result?: string }
type Asked = Pick<AgentAskRow, "way" | "agent" | "known" | "tool" | "input"> & { key: string };

const toRow = (row: Record<string, unknown>): AgentAskRow => ({
  id: row.id as string, way: row.way as AgentWay, ...(row.agent !== null && { agent: row.agent as string }), ...(row.known === 1 && { known: true as const }), tool: row.tool as string, input: row.input === null ? undefined : JSON.parse(row.input as string),
  at: row.at as number, until: row.until as number, state: row.state as AgentAskState, ...(row.result !== null && { result: row.result as string }),
});

export class AgentAsks {
  constructor(private readonly db: OneDb, private readonly now: () => number = Date.now) {
    db.sqlite.exec(TABLE);
    addColumn(db, "agent_asks", "known", "INTEGER");
  }

  /** The same change by the same agent, if it waits or was decided a short while ago. */
  find(key: string): AgentAskRow | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM agent_asks WHERE key = ? AND (state = 'doing' OR until > ?2 AND (state = 'unclear' OR at <= ?2))").get(key, this.now());
    return row && toRow(row);
  }

  /** Null when too many wait already, or too many came in the last hour. */
  add({ way, agent, known, tool, key, input }: Asked): AgentAskRow | null {
    const now = this.now(), { sqlite } = this.db;
    return this.db.transaction(() => {
      // Also what is from later than now, after the clock was put back. It would wait for as long as that was.
      sqlite.prepare("DELETE FROM agent_asks WHERE state <> 'doing' AND (until <= ?1 OR at > ?1 AND state <> 'unclear')").run(now);
      const same = this.find(key);
      if (same) return same;
      const count = (where: string, ...values: (string | number | null)[]) => sqlite.prepare(`SELECT COUNT(*) AS n FROM agent_asks WHERE ${where}`).get(...values)!.n as number;
      if (count("state = 'waiting'") >= AGENT_ASK_LIMITS.waitingAll || count("state = 'waiting' AND way = ? AND agent IS ?", way, agent ?? null) >= AGENT_ASK_LIMITS.waiting || count("at > ?", now - HOUR) >= AGENT_ASK_LIMITS.hour) return null;
      sqlite.prepare("INSERT INTO agent_asks (id, way, agent, known, tool, key, input, at, until, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')")
        .run(randomUUID(), way, agent ?? null, known ? 1 : null, tool, key, JSON.stringify(input), now, now + AGENT_ASK_LIMITS.waitMs);
      return this.find(key)!;
    });
  }

  /** Oldest first. */
  waiting(): AgentAskRow[] {
    return this.db.sqlite.prepare("SELECT * FROM agent_asks WHERE state = 'waiting' AND at <= ?1 AND until > ?1 ORDER BY at, rowid").all(this.now()).map(toRow);
  }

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
    return this.db.sqlite.prepare("UPDATE agent_asks SET state = 'doing' WHERE id = ?1 AND state = 'waiting' AND at <= ?2 AND until > ?2").run(id, this.now()).changes === 1;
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
  forget(id: string, state: Exclude<AgentAskState, "doing">): void { this.db.sqlite.prepare("DELETE FROM agent_asks WHERE id = ? AND state = ?").run(id, state); }
}

const exists = (sqlite: DatabaseSync) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'agent_asks'").get();
/** At a start of solumd. What waited is over. Nobody knows how far a job got that was being done. */
export function endOpenAsks({ sqlite }: OneDb, now = Date.now()): void {
  if (!exists(sqlite)) return;
  // Only a test of this had a table without that state. It cannot take one that is unclear.
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'agent_asks' AND sql LIKE '%''unclear''%'").get()) return sqlite.exec("DROP TABLE agent_asks");
  sqlite.exec("DELETE FROM agent_asks WHERE state = 'waiting'");
  sqlite.prepare("UPDATE agent_asks SET state = 'unclear', until = ? WHERE state = 'doing'").run(now + AGENT_ASK_LIMITS.unclearMs);
}

/** An agent on this computer that was taken back asks for nothing any more. */
export function withdrawAsks(db: OneDb, agent: string): void {
  new AgentAsks(db);
  db.sqlite.prepare("DELETE FROM agent_asks WHERE known = 1 AND agent = ? AND state IN ('waiting', 'refused')").run(agent);
}

/** In a database that a restore has put in place: what waited or was decided then says nothing about now. */
export function clearRestoredAsks(sqlite: DatabaseSync): void {
  if (exists(sqlite)) sqlite.exec("DELETE FROM agent_asks");
}
