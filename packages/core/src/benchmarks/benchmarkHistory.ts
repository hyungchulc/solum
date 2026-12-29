import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { restoreStatus } from "../backup/restore.js";
import type { SchedulerRunRecord } from "../types.js";
import type { runRetrievalBenchmark } from "./retrievalBenchmark.js";

export const BENCHMARK_JOB_ID = "benchmark_eval" as const;
export const BENCHMARK_JOB_NAME = "Offline retrieval benchmark";
type Output = Awaited<ReturnType<typeof runRetrievalBenchmark>>;

/** Persist the fixed aggregate schema only. No dataset filename, content, questions, answers or free-form category labels. */
function benchmarkMetrics({ schemaVersion, dataset, retrieval, metrics }: Output): SchedulerRunRecord["metrics"] {
  const result: SchedulerRunRecord["metrics"] = {
    schemaVersion, manual: 1, datasetFormat: dataset.format, datasetSha256: dataset.sha256,
    availableQuestions: dataset.availableQuestions, evaluatedQuestions: dataset.evaluatedQuestions,
    retrievalMode: retrieval.mode, adapter: retrieval.adapter, unit: retrieval.unit, k: retrieval.k,
    keywordWeight: retrieval.weights.keyword, vectorWeight: retrieval.weights.vector, hierarchyWeight: retrieval.weights.hierarchy,
    rerank: Number(retrieval.rerank), embeddings: Number(retrieval.embeddings),
  };
  for (const key of ["questions", "evidenceQuestions", "abstentionQuestions", "unannotatedQuestions", "hitAt1", "hitAt3",
    "hitAt5", "recallAt5", "allEvidenceAt5", "mrrAt5", "p50SearchMs"] as const) {
    const value = metrics[key];
    // A null score is not a zero. Scheduler metrics omit scores with no denominator.
    if (value !== null) result[key] = value;
  }
  return result;
}

/** Validate before expensive scoring and again immediately before writing. */
export function benchmarkWorkspace(workspace: string): string {
  if (!isAbsolute(workspace)) throw new Error("Choose the absolute path of an existing Solum workspace.");
  const dir = realpathSync(workspace);
  if (!lstatSync(join(dir, "solum.db"), { throwIfNoEntry: false })?.isFile()) throw new Error("Choose an existing Solum workspace with a regular solum.db.");
  return dir;
}

/** Explicit manual report recording, not a registered job. Do not open or migrate a OneDb or touch its memory adapter. */
export function recordBenchmarkRun(workspace: string, output: Output, startedAt: Date, finishedAt: Date): string {
  const dir = benchmarkWorkspace(workspace), file = join(dir, "solum.db");
  // Share the restore module's lock so no database exchange occurs during this short write.
  const lockFile = join(dir, "restore.lock"), existingLock = lstatSync(lockFile, { throwIfNoEntry: false });
  if (existingLock && !existingLock.isFile()) throw new Error("The workspace restore lock is not a regular file.");
  const lock = new DatabaseSync(lockFile);
  try {
    lock.exec("PRAGMA busy_timeout = 5000; BEGIN EXCLUSIVE");
    const restore = restoreStatus(dir);
    if (restore && !restore.done) throw new Error("Finish the pending Solum restore before recording a benchmark.");
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error("The workspace database is no longer available.");
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON");
      const id = randomUUID();
      db.prepare(`INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, BENCHMARK_JOB_ID, BENCHMARK_JOB_NAME, BENCHMARK_JOB_ID,
        "solum_daemon", startedAt.toISOString(), finishedAt.toISOString(), "ok", BENCHMARK_JOB_NAME, JSON.stringify(benchmarkMetrics(output)));
      return id;
    } finally { db.close(); }
  } finally { lock.close(); }
}
