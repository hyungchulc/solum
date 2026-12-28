import type { OneDb } from "./db/oneDb.js";
import type { MemoryHub } from "./memory/memoryHub.js";
import { budgetStatus } from "./models/usage.js";
import { getSettings } from "./settings/settings.js";
import type { MemorySystemKind, SchedulerJob, SchedulerRunRecord } from "./types.js";

const SCHEMA = "CREATE TABLE IF NOT EXISTS notices_seen (id TEXT PRIMARY KEY, seen_at TEXT NOT NULL, last_there TEXT NOT NULL) WITHOUT ROWID;";
const DAY_MS = 86_400_000;
/** A seen notice is forgotten when it was not there for this long. Until then it cannot come back as new, such as while a memory folder is away. */
const FORGET_AFTER_MS = 90 * DAY_MS;

export type Notice = {
  /** The same for as long as it is about the same run, proposal or budget. */
  id: string;
  at: string;
  seen: boolean;
} & (
  | { kind: "job_failed"; job: Pick<SchedulerJob, "id" | "type" | "name">; summary: string }
  | { kind: "eval_low"; job: Pick<SchedulerJob, "id" | "type" | "name">; score: number; mark: number }
  | { kind: "proposal"; system: MemorySystemKind; title: string; author: string }
  | { kind: "budget"; usedUp: boolean; spentUsd: number; limitUsd: number }
);
export interface NoticeList {
  /** Newest first. */
  notices: Notice[];
  /** Memories that did not answer. Whether something waits in them is not known. */
  unchecked: MemorySystemKind[];
}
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

  async list(now = new Date()): Promise<NoticeList> {
    const { found, unchecked } = await this.proposals();
    const all: Fresh[] = [...this.jobs(), ...found, ...this.budget(now)];
    const seen = this.keepSeen(all.map(({ id }) => id), now);
    return { notices: all.map((notice) => ({ ...notice, seen: seen.has(notice.id) }) as Notice).sort((a, b) => b.at.localeCompare(a.at)), unchecked };
  }

  /** The seen ones among these. Notes once a day that they are still there, and forgets those that have not been for long. */
  private keepSeen(ids: string[], now: Date): Set<string> {
    const { sqlite } = this.db;
    const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
    sqlite.prepare("UPDATE notices_seen SET last_there = ? WHERE last_there < ? AND id IN (SELECT value FROM json_each(?))")
      .run(now.toISOString(), before(DAY_MS), JSON.stringify(ids));
    sqlite.prepare("DELETE FROM notices_seen WHERE last_there < ?").run(before(FORGET_AFTER_MS));
    return new Set(sqlite.prepare("SELECT id FROM notices_seen").all().map((row) => row.id as string));
  }

  /** Ids that stand for nothing now are left out. */
  async markSeen(ids: readonly string[], now = new Date()): Promise<void> {
    const current = (await this.list(now)).notices.map(({ id }) => id);
    const at = now.toISOString();
    this.db.transaction(() => {
      const mark = this.db.sqlite.prepare("INSERT OR IGNORE INTO notices_seen (id, seen_at, last_there) VALUES (?, ?, ?)");
      for (const id of current) if (ids.includes(id)) mark.run(id, at, at);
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

  /** Of every memory, because one that the user has switched away from can still have pages that wait. */
  private async proposals(): Promise<{ found: Fresh[]; unchecked: MemorySystemKind[] }> {
    const found: Fresh[] = [], unchecked: MemorySystemKind[] = [];
    for (const kind of this.hub.kinds) {
      // While a connected folder is away, the hub answers with its built-in one, which is another memory.
      const proposals = this.hub.unavailableDir(kind) ? null : await this.hub.getAdapter(kind).listProposals().catch(() => null);
      if (!proposals) { unchecked.push(kind); continue; }
      for (const { id, path, authorModel, createdAt, status, provenance } of proposals) {
        // The user knows of the ones that they wrote themselves.
        if (status === "pending" && provenance !== "user_direct") {
          found.push({ id: `proposal:${kind}:${id}`, kind: "proposal", system: kind, at: createdAt, title: path, author: authorModel });
        }
      }
    }
    return { found, unchecked };
  }

  /** Once at the user's warning mark and once at the limit, in each budget period. Another limit is another budget. */
  private budget(now: Date): Fresh[] {
    const { limitUsd, spentUsd, since, warning, usedUp } = budgetStatus(this.db, now);
    if (!warning && !usedUp) return [];
    const last = this.db.sqlite.prepare("SELECT MAX(at) AS at FROM model_usage WHERE cost_usd IS NOT NULL AND at >= ?").get(since)!.at;
    return [{ id: `budget:${since}:${limitUsd}:${usedUp ? "used" : "warning"}`, kind: "budget", at: (last as string | null) ?? since, usedUp, spentUsd, limitUsd }];
  }
}
