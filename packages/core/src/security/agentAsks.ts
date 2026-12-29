import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CreateRecordInput, OneDb } from "../db/oneDb.js";
import type { SchedulerJob } from "../types.js";

/**
 * Changes that agents over MCP want to make and that wait for a yes of the user (#188). They are in the database, because
 * `solum-mcp` is a program of its own and the user answers in the app.
 *
 *   waiting -> doing -> done | failed
 *      '-> refused
 *
 * A row leaves `waiting` once, in one statement, before anything is changed. So no yes counts twice, whatever happens after it.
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
  -- What would be done, as JSON. NULL once the user has decided.
  input TEXT,
  at INTEGER NOT NULL,
  until INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'doing', 'done', 'failed', 'refused')),
  -- The id of what it made, or why it did not work. Never the content, which the user can delete where it is.
  result TEXT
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
} as const;

export type AgentWay = "mcp_http" | "mcp_stdio";
export type AgentAskState = "waiting" | "doing" | "done" | "failed" | "refused";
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
  /** What the agent calls itself. Solum cannot check it. */
  agent?: string;
  change: AgentChange;
}

export interface AgentAskRow { id: string; way: AgentWay; agent?: string; tool: string; input: unknown; at: number; until: number; state: AgentAskState; result?: string }
type Asked = Pick<AgentAskRow, "way" | "agent" | "tool" | "input"> & { key: string };

const toRow = (row: Record<string, unknown>): AgentAskRow => ({
  id: row.id as string, way: row.way as AgentWay, ...(row.agent !== null && { agent: row.agent as string }), tool: row.tool as string, input: row.input === null ? undefined : JSON.parse(row.input as string),
  at: row.at as number, until: row.until as number, state: row.state as AgentAskState, ...(row.result !== null && { result: row.result as string }),
});

export class AgentAsks {
  constructor(private readonly db: OneDb, private readonly now: () => number = Date.now) {
    db.sqlite.exec(TABLE);
  }

  /** The same change by the same agent, if it waits or was decided a short while ago. */
  find(key: string): AgentAskRow | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM agent_asks WHERE key = ? AND (state = 'doing' OR at <= ?2 AND until > ?2)").get(key, this.now());
    return row && toRow(row);
  }

  /** Null when too many wait already, or too many came in the last hour. */
  add({ way, agent, tool, key, input }: Asked): AgentAskRow | null {
    const now = this.now(), { sqlite } = this.db;
    return this.db.transaction(() => {
      // Also what is from later than now, after the clock was put back. It would wait for as long as that was.
      sqlite.prepare("DELETE FROM agent_asks WHERE state <> 'doing' AND (until <= ?1 OR at > ?1)").run(now);
      const same = this.find(key);
      if (same) return same;
      const count = (where: string, ...values: (string | number | null)[]) => sqlite.prepare(`SELECT COUNT(*) AS n FROM agent_asks WHERE ${where}`).get(...values)!.n as number;
      if (count("state = 'waiting'") >= AGENT_ASK_LIMITS.waitingAll || count("state = 'waiting' AND way = ? AND agent IS ?", way, agent ?? null) >= AGENT_ASK_LIMITS.waiting || count("at > ?", now - HOUR) >= AGENT_ASK_LIMITS.hour) return null;
      sqlite.prepare("INSERT INTO agent_asks (id, way, agent, tool, key, input, at, until, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting')")
        .run(randomUUID(), way, agent ?? null, tool, key, JSON.stringify(input), now, now + AGENT_ASK_LIMITS.waitMs);
      return this.find(key)!;
    });
  }

  /** Oldest first. */
  waiting(): AgentAskRow[] {
    return this.db.sqlite.prepare("SELECT * FROM agent_asks WHERE state = 'waiting' AND at <= ?1 AND until > ?1 ORDER BY at, rowid").all(this.now()).map(toRow);
  }

  /** From here on it is decided. False when it does not wait any more, and then nothing may be done. */
  take(id: string): boolean {
    return this.db.sqlite.prepare("UPDATE agent_asks SET state = 'doing', input = NULL WHERE id = ?1 AND state = 'waiting' AND at <= ?2 AND until > ?2").run(id, this.now()).changes === 1;
  }

  /** Keeps what became of it for `keepMs`, for the same call again. */
  end(id: string, state: "done" | "failed" | "refused", keepMs: number, result?: string): void {
    this.db.sqlite.prepare("UPDATE agent_asks SET state = ?, input = NULL, result = ?, until = ? WHERE id = ?").run(state, result ?? null, this.now() + keepMs, id);
  }

  forget(id: string): void { this.db.sqlite.prepare("DELETE FROM agent_asks WHERE id = ?").run(id); }
}

const exists = (sqlite: DatabaseSync) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'agent_asks'").get();
/** At a start of solumd. Nobody knows how far one got that was being done, so the same call asks again. */
export function endOpenAsks({ sqlite }: OneDb): void {
  if (exists(sqlite)) sqlite.exec("DELETE FROM agent_asks WHERE state IN ('waiting', 'doing')");
}

/** In a database that a restore has put in place: what waited or was decided then says nothing about now. */
export function clearRestoredAsks(sqlite: DatabaseSync): void {
  if (exists(sqlite)) sqlite.exec("DELETE FROM agent_asks");
}
