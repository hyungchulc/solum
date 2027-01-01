import { randomUUID } from "node:crypto";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { getSettings } from "../settings/settings.js";
import type { ModelRoutingMode } from "../types.js";
import type { SolumText } from "../texts.js";
import type { HitLimit } from "./limits.js";
import { accountChangedAt } from "./accountIds.js";
import { needsNoAccount } from "./modelsHere.js";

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
  /** Why this model was asked, and the same by its keys. */
  reason: string;
  why?: SolumText[];
  /** Who chose it. Missing for calls of earlier versions of Solum. */
  mode?: ModelRoutingMode;
  /** "stopped" means the user stopped waiting. The provider may have counted the call all the same. */
  status: "ok" | "limit" | "error" | "stopped";
  error?: string;
  /** For a call that ended at a limit: what the program said about it. */
  limit?: HitLimit;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Reported by the provider, estimated from the text, or unknown, as for a call that failed. Unknown tokens are stored as 0. */
  usageSource: "measured" | "estimated" | "unknown";
  /** As reported by the provider. Missing when it reports none, which does not mean free. */
  costUsd?: number;
  durationMs: number;
  /** The versions of the user's rules that went along. Missing for a model that takes none, and for calls of earlier versions of Solum. */
  rules?: number[];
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
  /** The sum of reported costs, which can be 0. Missing when no call reported one. */
  costUsd?: number;
  /** Calls whose cost nobody reported, so the sum is not complete. Calls to a model on this computer are among them. */
  callsWithoutCost: number;
}

type Row = Record<string, unknown>;

const cost = (value: unknown) => (typeof value === "number" ? { costUsd: value } : {});

const hit = (value: unknown) => (typeof value === "string" ? { limit: JSON.parse(value) as HitLimit } : {});

/** What the logs say about a request of an incognito chat or session, in place of its kind and its reason, which come from its words. */
export const INCOGNITO_USE = "incognito";
const INCOGNITO_REASON = "Incognito: only the time, how long it took, the model, where that runs, the tokens, the cost and how it ended are noted.";

/** Read-only even on a new workspace. Unlike opening a UsageLog for writing, a preview cannot create or upgrade tables. */
export function readUsageTotals(db: OneDb, since: Date, until: Date, byDay: boolean) {
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'model_usage'").get()) return [];
  const group = byDay ? "day, model" : "model", order = byDay ? "day, calls DESC, model" : "calls DESC, model";
  return db.sqlite
    .prepare(
      `SELECT model, date(at, 'localtime') day, COUNT(*) calls, SUM(status IN ('error', 'limit')) failures, SUM(input_tokens) input, SUM(cached_input_tokens) cached,
         SUM(output_tokens) output, SUM(usage_source = 'estimated') estimated, SUM(usage_source = 'unknown') unknown,
         SUM(cost_usd) cost, SUM(cost_usd IS NULL) without_cost
       FROM model_usage WHERE at >= ? AND at <= ? GROUP BY ${group} ORDER BY ${order}`,
    )
    .all(since.toISOString(), until.toISOString())
    .map((row: Row) => ({
      day: row.day as string,
      model: row.model as string,
      calls: row.calls as number,
      failures: row.failures as number,
      inputTokens: row.input as number,
      cachedInputTokens: row.cached as number,
      outputTokens: row.output as number,
      estimatedCalls: row.estimated as number,
      unknownCalls: row.unknown as number,
      ...cost(row.cost),
      callsWithoutCost: row.without_cost as number,
    }));
}

/** Every call to a model, also one that failed or was stopped, kept in One DB. It holds no message text. */
export class UsageLog {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
    addColumn(db, "model_usage", "rules", "TEXT");
    addColumn(db, "model_usage", "hit_limit", "TEXT");
    addColumn(db, "model_usage", "why", "TEXT");
    addColumn(db, "model_usage", "mode", "TEXT");
  }

  /** An error can repeat what was asked, so it stays out while Solum is incognito, and for a request that began so. */
  record({ error, rules, why, mode, ...call }: Omit<ModelCall, "id">, incognito = isIncognito(this.db)): ModelCall {
    const saved: ModelCall = { id: randomUUID(), ...call, ...(incognito ? { task: INCOGNITO_USE, reason: INCOGNITO_REASON } : { error, rules, why, mode }) };
    this.db.sqlite
      .prepare(
        `INSERT INTO model_usage (id, at, model, task, reason, status, error, input_tokens, cached_input_tokens,
           output_tokens, usage_source, cost_usd, duration_ms, rules, hit_limit, why, mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        saved.id, saved.at, saved.model, saved.task, saved.reason, saved.status, saved.error ?? null, saved.inputTokens,
        saved.cachedInputTokens, saved.outputTokens, saved.usageSource, saved.costUsd ?? null, saved.durationMs,
        saved.rules ? JSON.stringify(saved.rules) : null, saved.limit ? JSON.stringify(saved.limit) : null, saved.why ? JSON.stringify(saved.why) : null, saved.mode ?? null,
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
      ...(row.why !== null && { why: JSON.parse(row.why as string) as SolumText[] }),
      ...(row.mode !== null && { mode: row.mode as ModelRoutingMode }),
      status: row.status as ModelCall["status"],
      ...(row.error !== null && { error: row.error as string }),
      ...hit(row.hit_limit),
      inputTokens: row.input_tokens as number,
      cachedInputTokens: row.cached_input_tokens as number,
      outputTokens: row.output_tokens as number,
      usageSource: row.usage_source as ModelCall["usageSource"],
      ...cost(row.cost_usd),
      durationMs: row.duration_ms as number,
      ...(row.rules !== null && { rules: JSON.parse(row.rules as string) as number[] }),
    }));
  }

  /** From `since` up to and including `until`. */
  totals(since: Date, until = new Date()): ModelUsageTotal[] {
    return readUsageTotals(this.db, since, until, false).map(({ day: _, ...total }) => total);
  }

  /** The same for each local day, oldest first. Days without a call are left out. */
  daily(since: Date, until = new Date()): (ModelUsageTotal & { date: string })[] {
    return readUsageTotals(this.db, since, until, true).map(({ day, ...total }) => ({ date: day, ...total }));
  }

  /** Historical proof that a provider answered or reported a limit, not a current authentication check. */
  providerActivity(): { model: string; at: string }[] {
    return this.db.sqlite.prepare("SELECT model, MAX(at) AS at FROM model_usage WHERE status IN ('ok', 'limit') GROUP BY model").all()
      .map(row => ({ model: row.model as string, at: row.at as string }));
  }

  /** The last time a model answered or said that its limit is used up. `named` says that Solum had told the program which of its models to use. */
  lastOutcome(model: string): Pick<ModelCall, "at" | "status" | "limit"> & { named: boolean } | undefined {
    const row = this.db.sqlite
      .prepare("SELECT at, status, hit_limit, why FROM model_usage WHERE model = ? AND at >= ? AND status IN ('ok', 'limit') ORDER BY rowid DESC LIMIT 1").get(model, accountChangedAt(model));
    return row && {
      at: row.at as string, status: row.status as ModelCall["status"], ...hit(row.hit_limit),
      named: row.why !== null && (JSON.parse(row.why as string) as SolumText[]).some(({ key }) => key === "Model: {model}."),
    };
  }

  /** Whether the last call of a model ended in an error that is not about a limit. */
  failedLast(model: string): boolean {
    return this.db.sqlite.prepare("SELECT status FROM model_usage WHERE model = ? AND status <> 'stopped' ORDER BY rowid DESC LIMIT 1").get(model)?.status === "error";
  }

  /** The one of these models that answered last. */
  lastAnswered(models: string[]): string | undefined {
    return this.db.sqlite.prepare("SELECT model FROM model_usage WHERE status = 'ok' AND model IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC LIMIT 1")
      .get(JSON.stringify(models))?.model as string | undefined;
  }
}

export interface ModelLimitStatus {
  model: string;
  limitTokens: number;
  /** In and out since the start of the budget period. */
  usedTokens: number;
  /** Some of these calls reported no tokens, so they are estimated or missing. */
  incomplete: boolean;
  usedUp: boolean;
}

/** A limit for a day, or for all models together, that the user has set. */
export interface TokenCap {
  /** Missing for all models together, without those in Ollama. */
  model?: string;
  period: "day" | "month";
  limitTokens: number;
  usedTokens: number;
  incomplete: boolean;
  usedUp: boolean;
  resetsAt: string;
}

/** Those of Ollama and of Apple use no subscription. */
export const countsForCap = (model: string) => !needsNoAccount(model);

export interface BudgetStatus {
  /** 0 means that there is no limit. */
  limitUsd: number;
  /** What providers reported since `since`. */
  spentUsd: number;
  /** Calls since then whose cost nobody reported, so `spentUsd` is not complete. */
  callsWithoutCost: number;
  since: string;
  resetsAt: string;
  /** The user's warning mark is reached. */
  warning: boolean;
  usedUp: boolean;
  /** Of the models that have a limit of their own. */
  models: ModelLimitStatus[];
  /** Missing when the user has set none. */
  caps?: TokenCap[];
}

/** The budget runs from the user's reset day to the next one. A month that is too short resets on its last day. */
export function budgetStatus(db: OneDb, now = new Date()): BudgetStatus {
  const { models, usage } = getSettings(db);
  const reset = (month: number) => {
    const lastDay = new Date(now.getFullYear(), month + 1, 0).getDate();
    return new Date(now.getFullYear(), month, Math.min(usage.resetDayOfMonth, lastDay));
  };
  const month = now.getMonth() - (now < reset(now.getMonth()) ? 1 : 0);
  const since = reset(month);
  // Calls after `now`, such as from before the clock was set back, belong to no budget yet.
  const totals = new UsageLog(db).totals(since, now);
  const spentUsd = totals.reduce((sum, { costUsd = 0 }) => sum + costUsd, 0);
  const limitUsd = models.monthlyBudgetUsd;
  const cap = (period: TokenCap["period"], limitTokens: number, counted: ModelUsageTotal[], resetsAt: Date, model?: string): TokenCap[] => {
    if (!limitTokens) return [];
    const usedTokens = counted.reduce((sum, { inputTokens, outputTokens }) => sum + inputTokens + outputTokens, 0);
    return [{
      ...(model && { model }), period, limitTokens, usedTokens, incomplete: counted.some((total) => total.estimatedCalls + total.unknownCalls > 0),
      usedUp: usedTokens >= limitTokens, resetsAt: resetsAt.toISOString(),
    }];
  };
  const day = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const today = models.tokenCapDay || Object.keys(models.dailyTokenLimits).length ? new UsageLog(db).totals(day(0), now) : [];
  const caps = [
    ...cap("day", models.tokenCapDay, today.filter(({ model }) => countsForCap(model)), day(1)),
    ...cap("month", models.tokenCapMonth, totals.filter(({ model }) => countsForCap(model)), reset(month + 1)),
    ...Object.entries(models.dailyTokenLimits).flatMap(([model, limit]) => cap("day", limit, today.filter((total) => total.model === model), day(1), model)),
  ];
  return {
    limitUsd, spentUsd, callsWithoutCost: totals.reduce((sum, total) => sum + total.callsWithoutCost, 0),
    since: since.toISOString(), resetsAt: reset(month + 1).toISOString(),
    warning: limitUsd > 0 && spentUsd >= (limitUsd * usage.quotaWarningThresholdPct) / 100,
    usedUp: limitUsd > 0 && spentUsd >= limitUsd,
    models: Object.entries(models.tokenLimits).map(([model, limitTokens]) => {
      const total = totals.find((item) => item.model === model);
      const usedTokens = total ? total.inputTokens + total.outputTokens : 0;
      return { model, limitTokens, usedTokens, incomplete: !!total && total.estimatedCalls + total.unknownCalls > 0, usedUp: usedTokens >= limitTokens };
    }),
    ...(caps.length && { caps }),
  };
}
