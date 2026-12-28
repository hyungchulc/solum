import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS model_usage (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  model TEXT NOT NULL,
  task TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  input_tokens INTEGER NOT NULL,
  cached_input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  usage_source TEXT NOT NULL,
  cost_usd REAL,
  duration_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_usage_at ON model_usage(at);
`;

export interface ModelCall {
  id: string;
  at: string;
  model: string;
  task: string;
  /** Why this model was asked. */
  reason: string;
  /** "stopped" means the user stopped waiting. The provider may have counted the call all the same. */
  status: "ok" | "limit" | "error" | "stopped";
  error?: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Reported by the provider, estimated from the text, or unknown, as for a call that failed. Unknown tokens are stored as 0. */
  usageSource: "measured" | "estimated" | "unknown";
  /** As reported by the provider. Missing when it reports none, which does not mean free. */
  costUsd?: number;
  durationMs: number;
}

export interface ModelUsageTotal {
  model: string;
  calls: number;
  /** Calls that ended in an error or at a limit. */
  failures: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** How many of the calls are estimates, and how many are missing from the tokens and the cost. */
  estimatedCalls: number;
  unknownCalls: number;
  /** The sum of reported costs. Missing when no call reported one. */
  costUsd?: number;
}

type Row = Record<string, unknown>;

const cost = (value: unknown) => (typeof value === "number" ? { costUsd: value } : {});

/** Every call to a model, also one that failed or was stopped, kept in One DB. It holds no message text. */
export class UsageLog {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
  }

  record(call: Omit<ModelCall, "id">): ModelCall {
    const saved = { id: randomUUID(), ...call };
    this.db.sqlite
      .prepare(
        `INSERT INTO model_usage (id, at, model, task, reason, status, error, input_tokens, cached_input_tokens,
           output_tokens, usage_source, cost_usd, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        saved.id, saved.at, saved.model, saved.task, saved.reason, saved.status, saved.error ?? null, saved.inputTokens,
        saved.cachedInputTokens, saved.outputTokens, saved.usageSource, saved.costUsd ?? null, saved.durationMs,
      );
    return saved;
  }

  /** Newest first. */
  list(limit = 50): ModelCall[] {
    return this.db.sqlite.prepare("SELECT * FROM model_usage ORDER BY rowid DESC LIMIT ?").all(limit).map((row: Row) => ({
      id: row.id as string,
      at: row.at as string,
      model: row.model as string,
      task: row.task as string,
      reason: row.reason as string,
      status: row.status as ModelCall["status"],
      ...(row.error !== null && { error: row.error as string }),
      inputTokens: row.input_tokens as number,
      cachedInputTokens: row.cached_input_tokens as number,
      outputTokens: row.output_tokens as number,
      usageSource: row.usage_source as ModelCall["usageSource"],
      ...cost(row.cost_usd),
      durationMs: row.duration_ms as number,
    }));
  }

  totals(since: Date): ModelUsageTotal[] {
    return this.db.sqlite
      .prepare(
        `SELECT model, COUNT(*) calls, SUM(status IN ('error', 'limit')) failures, SUM(input_tokens) input, SUM(cached_input_tokens) cached,
           SUM(output_tokens) output, SUM(usage_source = 'estimated') estimated, SUM(usage_source = 'unknown') unknown,
           SUM(cost_usd) cost
         FROM model_usage WHERE at >= ? GROUP BY model ORDER BY calls DESC, model`,
      )
      .all(since.toISOString())
      .map((row: Row) => ({
        model: row.model as string,
        calls: row.calls as number,
        failures: row.failures as number,
        inputTokens: row.input as number,
        cachedInputTokens: row.cached as number,
        outputTokens: row.output as number,
        estimatedCalls: row.estimated as number,
        unknownCalls: row.unknown as number,
        ...cost(row.cost),
      }));
  }

  /** The last time a model answered or said that its limit is used up. */
  lastOutcome(model: string): Pick<ModelCall, "at" | "status"> | undefined {
    const row = this.db.sqlite
      .prepare("SELECT at, status FROM model_usage WHERE model = ? AND status IN ('ok', 'limit') ORDER BY rowid DESC LIMIT 1").get(model);
    return row && { at: row.at as string, status: row.status as ModelCall["status"] };
  }
}
