import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { wasCutOff } from "../scheduler/taskLifecycleSchema.js";
import { clipTask, type LiveStatus, type LiveWork } from "./liveActivity.js";

/** Work that is over, with what is needed to open its details. */
export type FinishedWork = LiveWork & { finishedAt: string };
export interface FinishedPage { items: FinishedWork[]; next?: string }

type Row = Record<string, unknown>;
const LAST = "9999-12-31T23:59:59.999Z";

/**
 * Background work of this workspace that is over, newest first: Tasks, tasks of outside agents and scheduled jobs. It is read from
 * what each of them keeps, so it is there after a restart too. A chat is never in it.
 */
export function finishedWork(db: OneDb, { before = LAST, limit = 20 }: { before?: string; limit?: number } = {}): FinishedPage {
  const there = (table: string) => !!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
  const found: FinishedWork[] = [];
  if (there("task_api_starts") && there("task_admissions") && there("task_dispatch_workers")) found.push(...finishedTasks(db, { before, limit: limit + 1 }));
  if (there("inbox_tasks") && there("inbox_agents")) {
    found.push(...db.sqlite.prepare(`SELECT t.id, t.text, t.state, t.created_at, t.finished_at, a.name FROM inbox_tasks t JOIN inbox_agents a ON a.id = t.agent_id
      WHERE t.state IN ('done', 'failed', 'cancelled') AND t.claims > 0 AND t.finished_at < ?
      ORDER BY t.finished_at DESC, t.number DESC LIMIT ?`).all(Date.parse(before), limit + 1).map((row): FinishedWork => ({
      id: `inbox-${row.id}`, kind: "inbox", agent: row.name as string, task: clipTask(row.text as string), inboxTaskId: row.id as string, status: row.state as LiveStatus,
      startedAt: new Date(row.created_at as number).toISOString(), finishedAt: new Date(row.finished_at as number).toISOString(),
    })));
  }
  if (there("scheduler_runs")) {
    found.push(...db.sqlite.prepare("SELECT id, job_id, job_name, started_at, finished_at, status FROM scheduler_runs WHERE finished_at < ? ORDER BY finished_at DESC, rowid DESC LIMIT ?")
      .all(before, limit + 1).map((row): FinishedWork => ({
        id: `job-${row.id}`, kind: "job", agent: "Solum", task: row.job_name as string, jobId: row.job_id as string, jobRunId: row.id as string,
        status: row.status === "ok" ? "done" : row.status === "error" ? "failed" : "cancelled", startedAt: row.started_at as string, finishedAt: row.finished_at as string,
      })));
  }
  found.sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
  const items = found.slice(0, limit);
  return { items, ...(found.length > limit && { next: items.at(-1)!.finishedAt }) };
}

/** Tasks that are over, newest first. Each is one row, because which worker did what is in its receipt. */
export function finishedTasks(db: OneDb, { after = "", before = LAST, limit }: { after?: string; before?: string; limit: number }): FinishedWork[] {
  return db.sqlite.prepare(`SELECT s.*, a.record_id, a.state AS admission, r.title, json_extract(a.plan, '$.workers[0].destination.model') AS model,
      COUNT(w.worker_id) AS workers, COALESCE(SUM(w.state = 'succeeded'), 0) AS done, COUNT(w.sent_at) AS sent
    FROM task_api_starts s JOIN task_admissions a ON a.id = s.run_id JOIN records r ON r.id = a.record_id AND r.type = 'task'
    LEFT JOIN task_dispatch_workers w ON w.run_id = s.run_id
    WHERE s.workspace = ? AND s.state <> 'running' AND s.finished_at >= ? AND s.finished_at < ?
    GROUP BY s.run_id ORDER BY s.finished_at DESC, s.run_id LIMIT ?`).all(workspaceKey(db), after, before, limit).map(taskWork);
}
function taskWork(row: Row): FinishedWork {
  const { workers, done, sent } = row as { workers: number; done: number; sent: number };
  const status: LiveStatus = row.admission === "cancelled" ? "cancelled" : wasCutOff(row) ? "interrupted"
    : done > 0 ? "done" : sent > 0 ? "failed" : "held";
  return {
    id: `task-${row.run_id}`, kind: "task", agent: "Solum", task: clipTask(row.title as string), taskRunId: row.run_id as string, taskRecordId: row.record_id as string,
    ...(workers > 1 ? { workers } : row.model ? { model: row.model as string } : {}), status, ...(status === "done" && done < workers && { partial: true as const }), startedAt: row.started_at as string, finishedAt: row.finished_at as string,
  };
}
