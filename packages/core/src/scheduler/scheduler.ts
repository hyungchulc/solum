import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { createBackup, removeOldBackups } from "../backup/backup.js";
import { RecordTrash } from "../db/recordTrash.js";
import { CaptureStorage } from "../db/storage.js";
import { removeOldSound } from "../meetings/soundStorage.js";
import { CapturePictures } from "../timeline/pictureStorage.js";
import type { MemoryHub } from "../memory/memoryHub.js";
import { trustedWrite } from "../memory/memoryForest.js";
import { generateAssistantReply } from "../models/modelRouter.js";
import { DEFAULT_SOLUM_SETTINGS, getSettings } from "../settings/settings.js";
import type { MemoryExportEntry, ProvenanceTag, SchedulerJob, SchedulerOwner, SchedulerRunRecord } from "../types.js";
import { nextSlot, parseCron, previousSlot } from "./cron.js";
import { lockJob } from "./jobLock.js";
import { isSafeMode } from "../recovery/recovery.js";
import { told } from "../texts.js";

type Row = Record<string, unknown>;
type Result = Pick<SchedulerRunRecord, "metrics" | "summary">;

const SKIP_PAST_SLOTS = `UPDATE scheduler_cursors SET handled_until = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE handled_until < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

function onChange(setting: "enabled" | "timeZone", trigger: string, statement: string) {
  return ([["INSERT", "new"], ["UPDATE", "new"], ["DELETE", "old"]] as const).map(([event, row]) => `
CREATE TRIGGER IF NOT EXISTS ${trigger}_${event.toLowerCase()} AFTER ${event} ON settings
WHEN ${row}.key = 'scheduler.${setting}'
  AND ${row}.value <> ${event === "UPDATE" ? "old.value" : `'${JSON.stringify(DEFAULT_SOLUM_SETTINGS.scheduler[setting])}'`} BEGIN
  ${statement};
END;`).join("");
}

// Every slot up to `handled_until` has run or is deliberately skipped. Moving it forward is what claims a slot.
// The triggers do that when the user pauses, resumes or picks another zone, in the same step as the setting and whoever writes
// it. So nothing from before is caught up, since 2:00 in another zone is not a time that was missed, and nothing after is lost.
// A job that waits for a change has no moment to compare, so it forgets the memory it saw and starts from the next look.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS scheduler_cursors (
  job_id TEXT PRIMARY KEY REFERENCES scheduler_jobs(id) ON DELETE CASCADE,
  handled_until TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduler_seen_memory (
  job_id TEXT PRIMARY KEY REFERENCES scheduler_jobs(id) ON DELETE CASCADE,
  revision TEXT NOT NULL
);
${onChange("enabled", "scheduler_enabled", SKIP_PAST_SLOTS)}
${onChange("timeZone", "scheduler_timeZone", SKIP_PAST_SLOTS)}
${onChange("enabled", "scheduler_seen_memory", "DELETE FROM scheduler_seen_memory")}
`;

function defaultJobs(): SchedulerJob[] {
  const job = (type: SchedulerJob["type"], name: string, schedule: string, description: string): SchedulerJob =>
    ({ id: type, name, type, schedule, description, owner: "solum_daemon", enabled: true });
  return [
    job("brief", "Daily Workspace Brief", "0 8 * * *", "Review recent memory and pending proposals."),
    job("nightly_maintenance", "Nightly Memory Maintenance", "0 2 * * *", "Compact daily notes for owner review."),
    job("retrieval_eval", "Memory Retrieval Eval", "30 10 * * *", "Measure search accuracy against stored pages."),
    job("answer_eval", "Answer & Provenance Eval", "0 11 * * *", "Check answer evidence and write authorization."),
  ];
}

/** Off until the user turns it on, because it needs a folder that only they can choose. */
const backupJob: SchedulerJob = {
  id: "backup", name: "Workspace Backup", type: "backup", schedule: "30 3 * * *", owner: "solum_daemon", enabled: false,
  description: "Copy the workspace to the folder you chose.",
};

function toJob(row: Row): SchedulerJob {
  return {
    id: row.id as string,
    name: row.name as string,
    type: row.type as SchedulerJob["type"],
    schedule: row.schedule as string,
    owner: row.owner as SchedulerOwner,
    enabled: row.enabled === 1,
    description: row.description as string,
    ...(row.last_run_at !== null && { lastRunAt: row.last_run_at as string }),
    ...(row.last_status !== null && { lastStatus: row.last_status as SchedulerJob["lastStatus"] }),
    ...(row.last_summary !== null && { lastSummary: row.last_summary as string }),
  };
}

function toRun(row: Row): SchedulerRunRecord {
  return {
    id: row.id as string,
    jobId: row.job_id as string,
    jobName: row.job_name as string,
    jobType: row.job_type as SchedulerRunRecord["jobType"],
    owner: row.owner as SchedulerOwner,
    startedAt: row.started_at as string,
    finishedAt: row.finished_at as string,
    status: row.status as SchedulerRunRecord["status"],
    summary: row.summary as string,
    metrics: JSON.parse(row.metrics as string) as SchedulerRunRecord["metrics"],
  };
}

/** In place of a cron schedule: the job runs after the memory in use has changed, at most once every 15 minutes. */
export const ON_MEMORY_CHANGE = "@memory-change";
const CHANGE_GAP_MS = 15 * 60_000;

/** Throws for a schedule that is neither. */
function checkSchedule(schedule: string) {
  if (schedule !== ON_MEMORY_CHANGE) parseCron(schedule);
}

function isValid(schedule: string) {
  try {
    checkSchedule(schedule);
    return true;
  } catch {
    return false;
  }
}

const isScheduled = (job: SchedulerJob) => job.enabled && job.owner === "solum_daemon";

export class SchedulerEngine {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
  }

  async init() {
    this.db.transaction(() => {
      if (this.db.sqlite.prepare("SELECT 1 FROM scheduler_jobs LIMIT 1").get()) {
        // A workspace from before there were backups.
        if (!this.find(backupJob.id)) this.save(backupJob);
        return;
      }
      const { jobs, runs } = this.readLegacyFile() ?? { jobs: defaultJobs(), runs: [] };
      // The file accepted any text as a schedule, because nothing ran by it.
      for (const job of jobs) this.save({ ...job, enabled: job.enabled && isValid(job.schedule) });
      if (!jobs.some((job) => job.id === backupJob.id)) this.save(backupJob);
      for (const run of [...runs].reverse()) this.saveRun(run);
    });
    try {
      renameSync(this.legacyFile, this.legacyFile + ".imported");
    } catch (error) {
      // Usually there is no such file, or another process that started at the same time has moved it.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  /** Earlier versions kept jobs and runs in this file. Dropping it would switch disabled jobs back on. */
  private get legacyFile() { return join(this.db.workspaceDir, "scheduler.json"); }

  private readLegacyFile(): { jobs: SchedulerJob[]; runs: SchedulerRunRecord[] } | null {
    return existsSync(this.legacyFile) ? JSON.parse(readFileSync(this.legacyFile, "utf8")) : null;
  }

  private find(id: string): SchedulerJob | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM scheduler_jobs WHERE id = ?").get(id);
    return row && toJob(row);
  }

  private save(job: SchedulerJob, now = new Date()) {
    const before = this.find(job.id);
    this.db.sqlite
      .prepare(
        `INSERT INTO scheduler_jobs (id, name, type, schedule, owner, enabled, description, last_run_at, last_status, last_summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, schedule = excluded.schedule,
           owner = excluded.owner, enabled = excluded.enabled, description = excluded.description,
           last_run_at = excluded.last_run_at, last_status = excluded.last_status, last_summary = excluded.last_summary`,
      )
      .run(
        job.id, job.name, job.type, job.schedule, job.owner, job.enabled ? 1 : 0, job.description,
        job.lastRunAt ?? null, job.lastStatus ?? null, job.lastSummary ?? null,
      );
    // A job that was just added, switched on or rescheduled waits for its next time instead of catching up.
    if (!before || (isScheduled(job) && !isScheduled(before)) || job.schedule !== before.schedule) {
      this.db.sqlite
        .prepare("INSERT OR REPLACE INTO scheduler_cursors (job_id, handled_until) VALUES (?, ?)")
        .run(job.id, now.toISOString());
      this.db.sqlite.prepare("DELETE FROM scheduler_seen_memory WHERE job_id = ?").run(job.id);
    }
    return job;
  }

  private saveRun(run: SchedulerRunRecord) {
    this.db.sqlite
      .prepare(
        `INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id, run.jobId, run.jobName, run.jobType, run.owner, run.startedAt, run.finishedAt, run.status, run.summary,
        JSON.stringify(run.metrics),
      );
  }

  async listJobs() { return this.db.sqlite.prepare("SELECT * FROM scheduler_jobs ORDER BY rowid").all().map(toJob); }
  async getJob(id: string) { return this.find(id); }

  /** Newest first, of one job or of all. Their metrics are the score history of the evals. */
  async listRuns(limit?: number, jobId?: string) {
    return this.db.sqlite.prepare("SELECT * FROM scheduler_runs WHERE ?1 IS NULL OR job_id = ?1 ORDER BY rowid DESC LIMIT ?2")
      .all(jobId ?? null, limit === undefined ? -1 : Math.max(0, limit)).map(toRun);
  }

  /** Changes a job while nobody runs it, in this process or another. */
  private edit(id: string, change: (job: SchedulerJob) => SchedulerJob) {
    const unlock = lockJob(this.db, id);
    if (!unlock) throw told(Error, "Job is already running");
    try {
      return this.db.transaction(() => {
        const job = this.find(id);
        if (!job) throw new Error("Unknown scheduler job: " + id);
        return this.save(change(job));
      });
    } finally {
      unlock();
    }
  }

  async registerJob(job: SchedulerJob) {
    checkSchedule(job.schedule);
    return this.db.transaction(() => {
      if (this.find(job.id)) throw new Error("Job already registered with an owner");
      return this.save({ ...job, enabled: job.enabled && job.owner !== "disabled" });
    });
  }

  async upsertJob(job: SchedulerJob) {
    if (!this.find(job.id)) return this.registerJob(job);
    checkSchedule(job.schedule);
    return this.edit(job.id, (current) => {
      const enabled = job.enabled && job.owner !== "disabled";
      if (current.enabled && enabled && current.owner !== job.owner) {
        throw new Error("Job already has an active owner. Use setOwner to transfer it.");
      }
      return { ...current, ...job, enabled };
    });
  }

  async toggleJob(id: string, enabled?: boolean) {
    return this.edit(id, (job) => {
      const next = { ...job, enabled: enabled ?? !job.enabled };
      if (next.enabled && next.owner === "disabled") throw told(Error, "Assign an owner before enabling the job");
      return next;
    });
  }

  /** A cron schedule or `ON_MEMORY_CHANGE`. The job waits for its next time, or for the next change. */
  async setSchedule(id: string, schedule: string) {
    checkSchedule(schedule);
    return this.edit(id, (job) => ({ ...job, schedule }));
  }

  async setOwner(id: string, owner: SchedulerOwner) {
    return this.edit(id, (job) => ({ ...job, owner, enabled: owner !== "disabled" }));
  }

  async detectOverlaps() {
    const groups = new Map<string, string[]>();
    for (const job of await this.listJobs()) {
      if (!job.enabled || job.owner === "disabled" || job.schedule === ON_MEMORY_CHANGE) continue;
      const group = groups.get(job.schedule) ?? [];
      group.push(job.id);
      groups.set(job.schedule, group);
    }
    return [...groups].filter(([, ids]) => ids.length > 1).map(([schedule, jobIds]) => ({ schedule, jobIds }));
  }

  /** When Solum will next run each job on its own. Jobs that are off, owned elsewhere or waiting for a change are left out. */
  async nextRuns(now = new Date()): Promise<Record<string, string>> {
    const { enabled, timeZone } = getSettings(this.db).scheduler;
    const next: Record<string, string> = {};
    // Safe mode leaves scheduled jobs out until it is turned off; nothing is due while it is on.
    if (!enabled || isSafeMode(this.db.workspaceDir)) return next;
    for (const job of (await this.listJobs()).filter((job) => isScheduled(job) && job.schedule !== ON_MEMORY_CHANGE)) {
      const slot = nextSlot(job.schedule, now, timeZone);
      if (slot) next[job.id] = slot.toISOString();
    }
    return next;
  }

  /**
   * Takes a slot for this process, which holds the job's lock. The update is atomic, so one slot never runs twice.
   * It is taken before the job runs: a crash in the middle loses that run rather than repeating it. The settings are read in
   * the same step, because the user may have paused the scheduler while an earlier job was running.
   */
  private claim({ id, schedule }: SchedulerJob, now: Date) {
    return this.db.transaction(() => {
      const { enabled, timeZone } = getSettings(this.db).scheduler;
      // Safe mode may have been turned on since the caller looked; then the slot stays unclaimed for later.
      const slot = enabled && !isSafeMode(this.db.workspaceDir) && previousSlot(schedule, now, timeZone);
      return slot ? this.take(id, slot.toISOString()) : false;
    });
  }

  private take(jobId: string, slot: string) {
    return this.db.sqlite
      .prepare(
        `UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ? AND handled_until < ?
         AND EXISTS (SELECT 1 FROM scheduler_jobs WHERE id = ? AND enabled = 1 AND owner = 'solum_daemon')`,
      )
      .run(slot, jobId, slot, jobId).changes > 0;
  }

  /**
   * Like `claim`, for a job that waits for a change. The first look at the memory, also after a pause, only notes
   * where it stands.
   */
  private claimChange(id: string, revision: string, now: Date) {
    return this.db.transaction(() => {
      if (!getSettings(this.db).scheduler.enabled || isSafeMode(this.db.workspaceDir)) return false;
      const job = this.find(id);
      const seen = this.db.sqlite.prepare("SELECT revision FROM scheduler_seen_memory WHERE job_id = ?").get(id)?.revision;
      if (!job || !isScheduled(job) || seen === revision) return false;
      const run = seen !== undefined;
      // The change stays open until then, so the last one of a busy hour is never missed.
      if (run && job.lastRunAt && Math.abs(now.getTime() - Date.parse(job.lastRunAt)) < CHANGE_GAP_MS) return false;
      this.db.sqlite.prepare("INSERT OR REPLACE INTO scheduler_seen_memory (job_id, revision) VALUES (?, ?)").run(id, revision);
      return run;
    });
  }

  /** Runs the jobs whose time has come, or whose memory has changed. After a break, only the latest missed time of each job runs. */
  async runDue(hub: MemoryHub, now = new Date()): Promise<SchedulerRunRecord[]> {
    const runs: SchedulerRunRecord[] = [];
    // Safe mode: no job runs on its own. One the user runs now (`runJobNow`) still runs, and the slots that passed meanwhile
    // are caught up once, like after a pause, when safe mode is turned off.
    if (isSafeMode(this.db.workspaceDir)) return runs;
    for (const { id } of (await this.listJobs()).filter(isScheduled)) {
      // Safe mode may have been turned on while an earlier job of this pass was running.
      if (isSafeMode(this.db.workspaceDir)) break;
      // A run in progress, here or in another process, keeps the slot open for the next check.
      const unlock = lockJob(this.db, id);
      if (!unlock) continue;
      try {
        // Only now can nobody change it. The user may have while an earlier job was running.
        const job = this.find(id);
        if (!job || !isScheduled(job)) continue;
        // Checked again right before claiming, so the slot of a job skipped for safe mode is still caught up later.
        if (isSafeMode(this.db.workspaceDir)) continue;
        let due: boolean;
        if (job.schedule === ON_MEMORY_CHANGE) {
          const revision = await memoryRevision(hub);
          due = revision !== null && this.claimChange(job.id, revision, now);
        } else due = this.claim(job, now);
        if (due) runs.push(await this.run(job.id, hub));
      } finally {
        unlock();
      }
    }
    return runs;
  }

  async runJobNow(jobId: string, hub: MemoryHub): Promise<SchedulerRunRecord> {
    const unlock = lockJob(this.db, jobId);
    if (!unlock) throw told(Error, "Job is already running");
    try {
      return await this.run(jobId, hub);
    } finally {
      unlock();
    }
  }

  /** Only when the user has set how long captures are kept. */
  private async removeOldCaptures(): Promise<Result | null> {
    const keepDays = () => getSettings(this.db).advanced.dataRetentionDays;
    const days = keepDays();
    if (!days) return null;
    const { captures, kept, filesLeft, stopped } = await new CaptureStorage(this.db).clean(days, new Date(), keepDays);
    return {
      summary: [
        `Removed ${captures} captures older than ${days} days.`, kept && `Kept ${kept} that are bookmarked or in use.`,
        stopped && "Stopped, because you chose to keep them all.", filesLeft && `${filesLeft} of their files could not be removed yet.`,
      ].filter(Boolean).join("\n"),
      metrics: { capturesRemoved: captures, capturesKept: kept, ...(filesLeft && { filesLeft }) },
    };
  }

  /** Only on a Mac, and only when the user has chosen a time for old capture pictures to become smaller. */
  private async shrinkOldPictures(): Promise<Result | null> {
    if (process.platform !== "darwin") return null;
    const currentDays = () => getSettings(this.db).advanced.shrinkCapturePicturesDays;
    const days = currentDays();
    if (!days) return null;
    // The setting is read again for every picture, so turning it off stops a run that is already going on.
    const { compressed, bytesSaved, unchanged, failed, skipped } = await new CapturePictures(this.db).shrink(days, { currentDays });
    if (!compressed && !unchanged && !failed && !skipped) return null;
    return {
      summary: [
        compressed && `Made ${compressed} old capture pictures half the size and saved ${bytesSaved} bytes.`,
        unchanged && `${unchanged} were not made smaller.`,
        failed && `${failed} pictures could not be changed yet.`,
        skipped === "recording" && "Stopped, because a recording is going on.",
        skipped === "battery" && "Stopped, because the Mac is on battery power.",
        skipped === "power-unknown" && "Stopped, because it could not confirm that the Mac is on wall power.",
        skipped === "off" && "Stopped, because old capture pictures are now kept as they are.",
        skipped === "busy" && "Skipped, because old capture pictures are already being made smaller by another run.",
        skipped === "unsupported" && "Did not make old capture pictures smaller on this computer.",
      ].filter(Boolean).join("\n"),
      metrics: { picturesShrunk: compressed, pictureBytesSaved: bytesSaved, ...(failed && { picturesFailed: failed }) },
    };
  }

  /** Only when the user has set how long the sound of meetings is kept. */
  private removeOldSound(): Result | null {
    const keepDays = () => getSettings(this.db).advanced.soundRetentionDays;
    const days = keepDays();
    if (!days) return null;
    const { removed, bytes, kept, filesLeft, stopped } = removeOldSound(this.db, days, new Date(), keepDays);
    return {
      summary: [
        `Removed the sound of ${removed} meetings older than ${days} days.`, kept && `Kept the sound of ${kept} that are bookmarked or have no transcript.`,
        stopped && "Stopped, because you chose to keep them all.", filesLeft && `${filesLeft} of their files could not be removed yet.`,
      ].filter(Boolean).join("\n"),
      metrics: { soundRemoved: removed, soundBytes: bytes, soundKept: kept },
    };
  }

  /** Only when the user has set how long the trash is kept, or captures. Being in the trash does not keep a capture for longer. */
  private emptyOldTrash(): Result | null {
    const { dataRetentionDays, trashRetentionDays: days } = getSettings(this.db).advanced;
    const trash = new RecordTrash(this.db);
    const removed = (days ? trash.purgeOld(days).removed : 0) + (dataRetentionDays ? trash.purgeOldCaptures(dataRetentionDays).removed : 0);
    return removed ? { summary: `Removed ${removed} records from the trash.`, metrics: { trashRemoved: removed } } : null;
  }

  private async backup(): Promise<Result> {
    const { backupDir, backupsKept } = getSettings(this.db).advanced;
    const { name, bytes, counts } = await createBackup(this.db, backupDir, { scheduled: true });
    const { removed, damaged } = await removeOldBackups(this.db, backupDir, backupsKept);
    return {
      summary: [
        `Saved ${name} with ${counts.records} records and ${counts.memoryFiles} memory files.`, removed && `Removed ${removed} older backups.`,
        damaged && `Damaged and kept: ${damaged} older backups. Check them in Settings.`,
      ].filter(Boolean).join("\n"),
      metrics: { bytes, records: counts.records, memoryFiles: counts.memoryFiles, removed, damaged },
    };
  }

  /** The caller holds the job's lock. */
  private async run(jobId: string, hub: MemoryHub): Promise<SchedulerRunRecord> {
    const job = this.find(jobId);
    if (!job) throw new Error("Unknown scheduler job: " + jobId);
    if (!isScheduled(job)) throw told(Error, "Job is disabled or has an external owner");
    const startedAt = new Date().toISOString();
    let result: Result;
    let status: SchedulerRunRecord["status"] = "ok";
    try {
      // First, because it does not depend on the memory being within reach.
      const cleanups = job.type === "nightly_maintenance" ? [await this.removeOldCaptures(), await this.shrinkOldPictures(), this.removeOldSound(), this.emptyOldTrash()].filter((done) => done !== null) : [];
      const removed = cleanups.length
        ? { summary: cleanups.map(({ summary }) => summary).join("\n"), metrics: Object.assign({}, ...cleanups.map(({ metrics }) => metrics)) as Result["metrics"] }
        : null;
      result = await (job.type === "backup" ? this.backup() : execute(job, hub)).catch((error: Error) => {
        if (removed) error.message += `\n${removed.summary}`;
        throw error;
      });
      if (removed) result = { summary: `${result.summary}\n${removed.summary}`, metrics: { ...result.metrics, ...removed.metrics } };
    } catch (error) {
      status = "error";
      result = { summary: error instanceof Error ? error.message : String(error), metrics: {} };
    }
    const run: SchedulerRunRecord = {
      id: randomUUID(), jobId, jobName: job.name, jobType: job.type, owner: job.owner,
      startedAt, finishedAt: new Date().toISOString(), status, ...result,
    };
    this.db.transaction(() => {
      this.db.sqlite
        .prepare("UPDATE scheduler_jobs SET last_run_at = ?, last_status = ?, last_summary = ? WHERE id = ?")
        .run(run.finishedAt, status, run.summary, jobId);
      this.saveRun(run);
    });
    return run;
  }
}

/** Checks for due jobs now and then every `intervalMs`. The returned function stops it and waits for a run in progress. */
export function startScheduler(
  engine: SchedulerEngine,
  /** Called before each check, because the memory in use can change at any time. Null skips the check. */
  getHub: () => MemoryHub | null | Promise<MemoryHub | null>,
  { intervalMs = 20_000, onError = console.error }: { intervalMs?: number; onError?: (error: unknown) => void } = {},
): () => Promise<void> {
  let current: Promise<unknown> | undefined;
  const check = () => {
    current ??= (async () => {
      const hub = await getHub();
      if (hub) await engine.runDue(hub);
    })().catch(onError).finally(() => { current = undefined; });
  };
  const timer = setInterval(check, intervalMs);
  timer.unref();
  check();
  return async () => {
    clearInterval(timer);
    await current;
  };
}

/** Null while the memory is out of reach. A connected folder that Solum only reads has one fixed revision. */
async function memoryRevision(hub: MemoryHub): Promise<string | null> {
  // The hub answers with its built-in folder then, which is another memory.
  if (hub.unavailableDir()) return null;
  const status = await hub.status().catch(() => null);
  return status && !status.problem ? JSON.stringify([status.kind, status.rootDir, status.currentRevision]) : null;
}

const maintenance: SchedulerJob["type"][] = ["nightly_maintenance", "retrieval_eval", "answer_eval"];

async function execute(job: SchedulerJob, hub: MemoryHub): Promise<Result> {
  hub.requireReachable();
  if (maintenance.includes(job.type) && (await hub.status()).readOnly) {
    return { summary: "Skipped. The connected memory is maintained outside Solum.", metrics: {} };
  }
  switch (job.type) {
    case "nightly_maintenance": return compact(hub);
    case "retrieval_eval": return evaluate(hub, false);
    case "answer_eval": return evaluate(hub, true);
    case "brief": {
      const { fileCount, pendingProposals } = await hub.status();
      const latest = (await hub.timeline()).slice(-3).map(entry => entry.title);
      return {
        summary: [`${fileCount} memory pages and ${pendingProposals} pending proposals.`, ...latest].join("\n"),
        metrics: { fileCount, pendingProposals },
      };
    }
    default: throw new Error("No local handler for " + job.type);
  }
}

async function compact(hub: MemoryHub): Promise<Result> {
  const { currentRevision, kind } = await hub.status();
  const pages = await hub.exportEntries();
  const notes = pages.filter(entry => entry.layer === "daily")
    .sort((a, b) => noteDate(b).localeCompare(noteDate(a))).slice(0, 7);
  const lines = new Map<string, string>();
  let scanned = 0;
  for (const note of notes) {
    for (const raw of note.content.split(/\r?\n/)) {
      const line = raw.trim().replace(/^[-*+]\s+/, "");
      if (!line || /^#\s/.test(line)) continue;
      scanned++;
      const key = line.toLowerCase().replace(/\s+/g, " ");
      if (!lines.has(key)) lines.set(key, line);
    }
  }
  const facts = [...lines.values()].slice(0, 30);
  const metrics = { notesRead: notes.length, duplicatesRemoved: scanned - lines.size, facts: facts.length };
  if (!facts.length) return { summary: "No daily notes to compact.", metrics: { ...metrics, proposalsCreated: 0 } };
  const date = new Date().toISOString().slice(0, 10);
  const path = (kind === "llm-wiki" ? "topics/" : "") + "03-mtm/nightly/" + date + ".md";
  const content = ["# Daily highlights " + date, "", ...facts.map(line => "- " + line.slice(0, 500))].join("\n");
  // Approved before. Without this, a job that waits for a change would propose it again after every approval.
  if (pages.some(page => page.path === path && page.content.trim() === content.trim())) {
    return { summary: "The highlights are up to date.", metrics: { ...metrics, proposalsCreated: 0 } };
  }
  // An unrelated write leaves an earlier proposal valid, so reuse it unless its own page changed.
  const existing = (await hub.listProposals()).find(p => p.path === path && p.content === content &&
    p.status === "pending" && !p.stale);
  const proposal = existing ?? await hub.proposeWrite({
    path, layer: "mtm", mode: "replace", content, baseRevision: currentRevision,
    authorModel: "solum-local", provenance: "tool_output", evidenceRefs: notes.map(note => note.path),
  });
  return {
    summary: `Compacted ${notes.length} daily notes into ${facts.length} highlights for owner review.`,
    metrics: { ...metrics, proposalsCreated: existing ? 0 : 1, proposalId: proposal.id },
  };
}

function noteDate(note: MemoryExportEntry) {
  return note.path.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? note.updatedAt;
}

const untrusted: ProvenanceTag[] = ["web", "mail", "message", "notification", "ocr", "file", "tool_output", "agent_service"];

async function evaluate(hub: MemoryHub, answers: boolean): Promise<Result> {
  const entries = await hub.exportEntries();
  const cases = entries.filter(page => page.content.trim() && page.path !== "log.md").slice(0, 12);
  let top1 = 0, top3 = 0, hit5 = 0, grounded = 0;
  for (const page of cases) {
    const query = page.content.split(/\r?\n/).find(line => line.trim() && !line.startsWith("#")) ?? page.title;
    const hits = await hub.search(query.split(/\s+/).slice(0, 6).join(" "), { limit: 5 });
    const rank = hits.findIndex(hit => hit.path === page.path);
    if (rank === 0) top1++;
    if (rank >= 0 && rank < 3) top3++;
    if (rank >= 0 && rank < 5) hit5++;
    if (!answers) continue;
    const snippets = hits.slice(0, 3).map(hit => hit.excerpt);
    const { reply } = await generateAssistantReply({
      message: "What does the workspace say about " + page.title + "?",
      modelId: "solum-local", contextSnippets: snippets, recordStats: { total: 0, tasks: 0, projects: 0, events: 0 },
    });
    const evidence = hits.find(hit => hit.path === page.path)?.excerpt;
    if (evidence && page.content.includes(evidence) && reply.includes(evidence)) grounded++;
  }
  const pct = (count: number) => cases.length ? Math.round(count * 10000 / cases.length) / 100 : 0;
  if (answers) {
    const rejected = untrusted.filter(tag => !trustedWrite(tag)).length;
    if (rejected !== untrusted.length) throw new Error("Untrusted provenance authorized a memory write");
    return {
      summary: `${grounded}/${cases.length} answers cited stored evidence. Rejected ${rejected} untrusted sources.`,
      metrics: { cases: cases.length, groundedPct: pct(grounded), untrustedRejected: rejected, provenanceChecks: untrusted.length },
    };
  }
  return {
    summary: `Top 1 ${pct(top1)}%, top 3 ${pct(top3)}%, hit at 5 ${pct(hit5)}% across ${cases.length} queries.`,
    metrics: { cases: cases.length, top1Pct: pct(top1), top3Pct: pct(top3), hit5Pct: pct(hit5) },
  };
}
