import type { OneDb } from "./db/oneDb.js";
import type { MemoryHub } from "./memory/memoryHub.js";
import { budgetStatus } from "./models/usage.js";
import { getSettings } from "./settings/settings.js";
import type { SchedulerJob, SchedulerRunRecord } from "./types.js";

const SCHEMA = "CREATE TABLE IF NOT EXISTS notices_seen (id TEXT PRIMARY KEY, seen_at TEXT NOT NULL) WITHOUT ROWID;";
/** A seen notice that is over is forgotten after this. Until then it cannot come back as new, such as while a memory folder is away. */
const FORGET_AFTER_MS = 90 * 86_400_000;

export type Notice = {
  /** The same for as long as it is about the same run, proposal or budget. */
  id: string;
  at: string;
  seen: boolean;
} & (
  | { kind: "job_failed"; job: Pick<SchedulerJob, "id" | "type" | "name">; summary: string }
  | { kind: "eval_low"; job: Pick<SchedulerJob, "id" | "type" | "name">; score: number; mark: number }
  | { kind: "proposal"; title: string; author: string }
  | { kind: "budget"; usedUp: boolean; spentUsd: number; limitUsd: number }
);
type Fresh<T = Notice> = T extends unknown ? Omit<T, "seen"> : never;

const SCORES: Partial<Record<SchedulerJob["type"], string>> = { retrieval_eval: "top1Pct", answer_eval: "groundedPct" };

/**
 * What the user should know about, worked out from how things are now. Nothing is written when something happens, so there is
 * one notice for one thing, and it goes away by itself when the job works again or the proposal is decided. Only which ones the
 * user has seen is stored.
 */
export class Notices {
  constructor(private readonly db: OneDb, private readonly hub: MemoryHub) {
    db.sqlite.exec(SCHEMA);
  }

  /** Newest first. */
  async list(now = new Date()): Promise<Notice[]> {
    const seen = new Set(this.db.sqlite.prepare("SELECT id FROM notices_seen").all().map((row) => row.id));
    const all: Fresh[] = [...this.jobs(), ...await this.proposals(), ...this.budget(now)];
    return all.map((notice) => ({ ...notice, seen: seen.has(notice.id) }) as Notice).sort((a, b) => b.at.localeCompare(a.at));
  }

  /** Ids that stand for nothing now are left out. */
  async markSeen(ids: readonly string[], now = new Date()): Promise<void> {
    const current = (await this.list(now)).map(({ id }) => id);
    this.db.transaction(() => {
      const mark = this.db.sqlite.prepare("INSERT OR IGNORE INTO notices_seen (id, seen_at) VALUES (?, ?)");
      for (const id of current) if (ids.includes(id)) mark.run(id, now.toISOString());
      this.db.sqlite.prepare("DELETE FROM notices_seen WHERE seen_at < ? AND id NOT IN (SELECT value FROM json_each(?))")
        .run(new Date(now.getTime() - FORGET_AFTER_MS).toISOString(), JSON.stringify(current));
    });
  }

  /** By the last run of each job that is on. While the scheduler is paused, only the user starts jobs, and sees how they end. */
  private jobs(): Fresh[] {
    const { scheduler } = getSettings(this.db);
    if (!scheduler.enabled) return [];
    const rows = this.db.sqlite.prepare(
      `SELECT j.id, j.name, j.type, r.id AS run, r.finished_at, r.status, r.summary, r.metrics FROM scheduler_jobs j
       JOIN scheduler_runs r ON r.rowid = (SELECT MAX(rowid) FROM scheduler_runs WHERE job_id = j.id) WHERE j.enabled = 1`,
    ).all();
    return rows.flatMap((row): Fresh[] => {
      const job = { id: row.id as string, name: row.name as string, type: row.type as SchedulerJob["type"] };
      const at = row.finished_at as string;
      if (row.status === "error") return [{ id: `run:${row.run}`, kind: "job_failed", at, job, summary: row.summary as string }];
      const metrics = JSON.parse(row.metrics as string) as SchedulerRunRecord["metrics"];
      const score = metrics[SCORES[job.type] ?? ""];
      // Without a page to test, the score is 0 and says nothing.
      return typeof score === "number" && Number(metrics.cases) > 0 && score < scheduler.evalAlertPct
        ? [{ id: `run:${row.run}`, kind: "eval_low", at, job, score, mark: scheduler.evalAlertPct }] : [];
    });
  }

  private async proposals(): Promise<Fresh[]> {
    // The hub would answer with its built-in folder, which is another memory. A plugin that fails says so in its own status.
    if (this.hub.unavailableDir()) return [];
    const proposals = await this.hub.listProposals().catch(() => []);
    // The user knows of the ones that they wrote themselves.
    return proposals.filter(({ status, provenance }) => status === "pending" && provenance !== "user_direct")
      .map(({ id, system, path, authorModel, createdAt }) => ({ id: `proposal:${system}:${id}`, kind: "proposal", at: createdAt, title: path, author: authorModel }));
  }

  /** Once at the user's warning mark and once at the limit, in each budget period. Another limit is another budget. */
  private budget(now: Date): Fresh[] {
    const { limitUsd, spentUsd, since, warning, usedUp } = budgetStatus(this.db, now);
    if (!warning && !usedUp) return [];
    const last = this.db.sqlite.prepare("SELECT MAX(at) AS at FROM model_usage WHERE cost_usd IS NOT NULL AND at >= ?").get(since)!.at;
    return [{ id: `budget:${since}:${limitUsd}:${usedUp ? "used" : "warning"}`, kind: "budget", at: (last as string | null) ?? since, usedUp, spentUsd, limitUsd }];
  }
}
