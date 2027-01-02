import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pluginJobId } from "../appPlugins/jobs.js";
import { StoppedBackupError } from "../backup/errors.js";
import type { LiveWait } from "../activity/liveActivity.js";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { ForestAgent } from "../memory/forestAgent.js";
import { ForestPasses } from "../memory/forestPasses.js";
import type { MemoryHub } from "../memory/memoryHub.js";
import { ModelError } from "../models/providers.js";
import { DEFAULT_SOLUM_SETTINGS, getSettings } from "../settings/settings.js";
import type { RunLate, SchedulerJob, SchedulerJobType, SchedulerOwner, SchedulerRunRecord } from "../types.js";
import { isOnce, MOST_MISSED, nextSlot, parseCron, previousSlot, zoneOffset } from "./cron.js";
import { followTimeZone } from "./windowsZone.js";
import { BRIEF_SCHEMA, runBrief } from "./brief.js";
import { lockJob } from "./jobLock.js";
import { inTheWay, jobWait, roomFreed, untilRoom } from "./lanes.js";
import { hasSteps, isDone, Pipelines, runMetrics, type PipelineView, type RunDetail, type StepEnd } from "./pipeline.js";
import { comingUp, isOwnEvent, lookAtPages, lookFor, LOOK_BACK_MS, seesPages, type Happened, type Looked, type Seen } from "./ownEvents.js";
import { endOf, MAX_OWN_JOBS, newOwnId, nextTimes, OwnJobs, readOwnJob, stepOf, yesTo, type OwnJob, type OwnJobChat, type OwnJobPreview, type OwnJobSettings } from "./ownJobs.js";
import { runOwnJob, type OwnJobReach } from "./ownRun.js";
import type { AskLikeHome } from "../models/answerEvalCases.js";
import { isOutdated, STEPS, type PipelineStep, type StepCall, type StepKind } from "./steps.js";
import { isPausedForSpace } from "../db/diskSpace.js";
import { IncognitoError, isIncognito } from "../incognito/session.js";
import { isSafeMode } from "../recovery/recovery.js";
import { inEnglish, textOf, told, type RUN_TEXTS } from "../texts.js";
import { replaceFileSync } from "../replaceFile.js";

type Row = Record<string, unknown>;
type Result = Pick<SchedulerRunRecord, "metrics" | "summary">;
type RunText = typeof RUN_TEXTS[number];

const READ_ONLY: RunText = "Skipped. The connected memory is maintained outside Solum.";
const OFF_NOW: RunText = "The plugin was stopped in the middle of this run.";
const NOTHING: RunText = "The plugin says nothing about this run.";
const NO_ROOM: RunText = "Skipped. The disk is almost full, so this waits until there is room.";
/** What the scheduler does not begin on a disk that is almost full. All others need next to nothing, or make room. */
const NEEDS_ROOM: ReadonlySet<string> = new Set<SchedulerJobType | StepKind>(["backup", "reprise_sync"]);
/** No run says this any more. Those until 31 December 2026 did, and their history is still read in the language of the user. */
export const OLD_RUN_TEXTS: readonly RunText[] = ["Skipped. The job that does the same was running at that moment."];
const JOBS = "SELECT *, (SELECT problems FROM scheduler_runs r WHERE r.job_id = scheduler_jobs.id ORDER BY r.rowid DESC LIMIT 1) AS last_problems FROM scheduler_jobs";
const RUNS = "SELECT *, (SELECT COUNT(*) FROM scheduler_run_steps s WHERE s.run_id = scheduler_runs.id) AS steps FROM scheduler_runs";

const SKIP_PAST_SLOTS = `UPDATE scheduler_cursors SET handled_until = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE handled_until < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

/** Only jobs that follow the shared scheduler zone move with it. A job pinned to its own zone stays where it is. */
const SKIP_PAST_SHARED_SLOTS = `${SKIP_PAST_SLOTS}
  AND job_id IN (SELECT id FROM scheduler_jobs WHERE time_zone = '')`;

function onChange(setting: "enabled" | "timeZone", trigger: string, statement: string) {
  return ([["INSERT", "new"], ["UPDATE", "new"], ["DELETE", "old"]] as const).map(([event, row]) => `
CREATE TRIGGER IF NOT EXISTS ${trigger}_${event.toLowerCase()} AFTER ${event} ON settings
WHEN ${row}.key = 'scheduler.${setting}'
  AND ${row}.value <> ${event === "UPDATE" ? "old.value" : `'${JSON.stringify(DEFAULT_SOLUM_SETTINGS.scheduler[setting])}'`} BEGIN
  ${statement};
END;`).join("");
}

const TIME_ZONE_TRIGGERS = onChange("timeZone", "scheduler_timeZone", SKIP_PAST_SHARED_SLOTS);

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
${TIME_ZONE_TRIGGERS}
${onChange("enabled", "scheduler_seen_memory", "DELETE FROM scheduler_seen_memory")}
`;

/**
 * A workspace from before a job could have a zone of its own has triggers that moved every cursor when the shared zone
 * changed. They are made again, so that a job pinned to its own zone is left alone.
 */
function refreshTimeZoneTriggers(db: OneDb) {
  const names = ["scheduler_timeZone_insert", "scheduler_timeZone_update", "scheduler_timeZone_delete"];
  const triggers = db.sqlite.prepare(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name IN (${names.map(() => "?").join(", ")})`).all(...names);
  if (triggers.length === names.length && triggers.every(({ sql }) => (sql as string).includes("time_zone"))) return;
  db.transaction(() => {
    for (const name of names) db.sqlite.exec(`DROP TRIGGER IF EXISTS ${name}`);
    db.sqlite.exec(TIME_ZONE_TRIGGERS);
  });
}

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
    ...(typeof row.time_zone === "string" && row.time_zone ? { timeZone: row.time_zone } : {}),
    ...(row.last_run_at !== null && { lastRunAt: row.last_run_at as string }),
    ...(row.last_status !== null && { lastStatus: row.last_status as SchedulerJob["lastStatus"] }),
    ...(row.last_summary !== null && { lastSummary: row.last_summary as string }),
    ...(row.last_status === "error" && typeof row.last_problems === "string" && { lastProblems: JSON.parse(row.last_problems) as SchedulerJob["lastProblems"] }),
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
    ...(!!row.steps && { steps: row.steps as number }),
    ...(typeof row.late === "string" && { late: JSON.parse(row.late) as RunLate }),
    ...(typeof row.problems === "string" && { problems: JSON.parse(row.problems) as SchedulerRunRecord["problems"] }),
  };
}

/** In place of a cron schedule: the job runs after the memory in use has changed, at most once every 15 minutes. */
export const ON_MEMORY_CHANGE = "@memory-change";
const CHANGE_GAP_MS = 15 * 60_000;
/**
 * How far ahead of the clock a handled time may be. Up to a day, the clock was set back, and what has run waits until that time is over
 * instead of running again. A time beyond that is from a clock that was wrong, and would keep a job from running until then.
 */
const MOST_AHEAD_MS = 86_400_000;

/** A run that begins this long after its time is late. Less is only the time between two looks, or a short wait for a place. */
const LATE_MS = 5 * 60_000;
/**
 * The scheduler looks at the clock every 20 seconds, also during a long run. When it has not for this long, the program did not go on at
 * all, as while the computer sleeps.
 */
const GAP_MS = 2 * 60_000;
/** The longest work with an end of its own is a pass in a forest, with 45 minutes. */
const LONG_MS = 60 * 60_000;
/** A stretch of time after `from` and up to `to`, in which the scheduler could not begin a job. */
interface Hold { from: number; to: number; why: "asleep" | "busy" | "safe_mode" | "incognito" | "no_room" }
const HOLDS_KEPT = 50;
/** What a run by the schedule was claimed for: its time, unless it waited for a change, and what there is to say when it begins too late. */
interface Due { slot?: Date; /** What a job of the user waited for. */ happened?: Happened[]; late?: RunLate; /** When it begins, by the clock that the caller goes by. */ begins?: Date }

/** Throws for a schedule that is neither. */
function checkSchedule(schedule: string) {
  if (schedule !== ON_MEMORY_CHANGE) parseCron(schedule);
}

/** A job's own zone: an IANA name such as Europe/Stockholm, or empty to follow the scheduler's setting. Throws for a name this computer does not know. */
function checkTimeZone(timeZone: string | undefined): string {
  const zone = (timeZone ?? "").trim();
  if (!zone) return "";
  try {
    zoneOffset(zone);
  } catch {
    throw told(TypeError, "{setting} must be a time zone such as Asia/Seoul, or empty for this computer's.", { setting: "timeZone" });
  }
  return zone;
}

function isValid(schedule: string) {
  try {
    checkSchedule(schedule);
    return true;
  } catch {
    return false;
  }
}

/** A job with the zone it is saved with: the zone when it has one, and no property at all when it follows the shared setting. */
function withTimeZone<T extends Pick<SchedulerJob, "timeZone">>(job: T, timeZone: string): T {
  const { timeZone: _, ...rest } = job;
  return (timeZone ? { ...rest, timeZone } : rest) as T;
}

/** Where the zone a job runs in comes from: the job's own pin, the shared scheduler setting, or this computer. */
export type JobTimeZoneSource = "job" | "shared" | "computer";

export interface JobTimeZone {
  /** An IANA name such as Europe/Stockholm, or "" for this computer's zone. */
  timeZone: string;
  timeZoneSource: JobTimeZoneSource;
}

/** The zone a job runs in: its own, else the shared scheduler setting, else "" for this computer's. */
export function jobTimeZone(job: Pick<SchedulerJob, "timeZone">, sharedTimeZone: string): JobTimeZone {
  const own = (job.timeZone ?? "").trim();
  if (own) return { timeZone: own, timeZoneSource: "job" };
  const shared = sharedTimeZone.trim();
  if (shared) return { timeZone: shared, timeZoneSource: "shared" };
  return { timeZone: "", timeZoneSource: "computer" };
}

/** How many runs a preview lists. */
const PREVIEW_RUNS = 3;

/** What a schedule will do, read back without saving or running anything. A zone shown here is one that is stored. */
export interface SchedulePreview {
  schedule: string;
  /** The zone the job runs in: an IANA name such as Europe/Stockholm, or "" for this computer's zone. */
  timeZone: string;
  timeZoneSource: JobTimeZoneSource;
  /** The zone name the listed runs fall in. Never empty; this computer's current zone when `timeZone` is "". */
  zoneName: string;
  /** True when the scheduler will claim this job's next time on its own; false when the job is off or owned elsewhere, or the scheduler is paused, in safe mode or incognito. */
  active: boolean;
  /** The next run instants, the same times `nextRuns` reports and `claim` takes. Empty for `@memory-change`, which has no time. */
  nextRuns: string[];
}

/** Runs one job of an app plugin, and gives what it says about it. `signal` ends it at once. */
export type PluginJobRunner = (plugin: string, job: string, signal: AbortSignal) => Promise<string>;
const isOfPlugin = ({ type }: Pick<SchedulerJob, "type">) => type === "app_plugin";

/** A step or a job ended because it was told to, and not by a failure. */
/** Some work ends with what stopped it, and some with an error of its own. */
const isStop = (error: unknown, signal: AbortSignal) => signal.aborted && error === signal.reason || error instanceof StoppedBackupError || error instanceof ModelError && error.kind === "stopped";
const stoppedBy = (user: boolean): RunText => user ? "You stopped this run." : "Solum was stopped in the middle of this run.";

const isScheduled = (job: SchedulerJob) => job.enabled && job.owner === "solum_daemon";

export class SchedulerEngine {
  private readonly pipelines: Pipelines;
  private readonly own: OwnJobs;
  /** Runs in this process that can be stopped, by their job. */
  private readonly running = new Map<string, AbortController>();
  /** When each run in this process began. */
  private readonly startedAt = new Map<string, string>();
  private readonly simpleRunIds = new Map<string,string>();
  /** Whether a job runs in this process now. */
  get works(): boolean { return this.running.size > 0 || this.startedAt.size > 0; }
  /** How long each piece of work has taken by now, which is a step or a job without steps. Time in which the computer slept is not in it. */
  private readonly pieces = new Map<string, { jobId: string; ms: number }>();
  private halted = false;
  /** When this program began to look for due jobs, and its last look, by the clock and by a watch that nobody can set. */
  private began?: number;
  private lastLook?: { at: number; watch: number };
  /** What this program has seen of itself, oldest first. In memory only: a run that comes late takes its reason along. */
  private readonly holds: Hold[] = [];
  private pluginRunner?: PluginJobRunner;
  private reach?: OwnJobReach;
  /** How Home answers, for the saved cases. The daemon sets it. */
  askLikeHome?: AskLikeHome;

  constructor(private readonly db: OneDb) {
    // A workspace from before a job had a zone of its own. Empty follows the shared scheduler setting, as every job did.
    addColumn(db, "scheduler_jobs", "time_zone", "TEXT NOT NULL DEFAULT ''");
    // Runs from before that have none, also those that were late.
    addColumn(db, "scheduler_runs", "late", "TEXT");
    addColumn(db, "scheduler_runs", "problems", "TEXT");
    db.sqlite.exec(SCHEMA + BRIEF_SCHEMA);
    refreshTimeZoneTriggers(db);
    this.pipelines = new Pipelines(db);
    this.own = new OwnJobs(db);
  }

  /** Safe mode and incognito leave out every job that would start by itself. What is missed is caught up once after that, like after a pause. */
  private resting() { return isSafeMode(this.db.workspaceDir) || isIncognito(this.db); }

  /** Also for a job that the user starts: its result would be kept, and it works on what a session leaves alone. */
  private assertAwake() {
    if (isIncognito(this.db)) throw told(IncognitoError, "Solum is incognito, so no job runs. Leave that first.");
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
    this.pipelines.init();
    for (const job of await this.listJobs()) this.settle(job.id);
    try {
      replaceFileSync(this.legacyFile, this.legacyFile + ".imported");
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
    const row = this.db.sqlite.prepare(`${JOBS} WHERE id = ?`).get(id);
    return row && toJob(row);
  }

  private save(job: SchedulerJob, now = new Date()) {
    const before = this.find(job.id);
    const timeZone = (job.timeZone ?? "").trim();
    this.db.sqlite
      .prepare(
        `INSERT INTO scheduler_jobs (id, name, type, schedule, owner, enabled, description, last_run_at, last_status, last_summary, time_zone)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, schedule = excluded.schedule,
           owner = excluded.owner, enabled = excluded.enabled, description = excluded.description,
           last_run_at = excluded.last_run_at, last_status = excluded.last_status, last_summary = excluded.last_summary,
           time_zone = excluded.time_zone`,
      )
      .run(
        job.id, job.name, job.type, job.schedule, job.owner, job.enabled ? 1 : 0, job.description,
        job.lastRunAt ?? null, job.lastStatus ?? null, job.lastSummary ?? null, timeZone,
      );
    // A job that was just added, switched on, rescheduled or moved to another zone waits for its next time instead of catching up.
    if (!before || (isScheduled(job) && !isScheduled(before)) || job.schedule !== before.schedule || timeZone !== (before.timeZone ?? "")) {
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
        `INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics, late, problems)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id, run.jobId, run.jobName, run.jobType, run.owner, run.startedAt, run.finishedAt, run.status, run.summary,
        JSON.stringify(run.metrics), run.late ? JSON.stringify(run.late) : null, run.problems ? JSON.stringify(run.problems) : null,
      );
  }

  async listJobs() { return this.db.sqlite.prepare(`${JOBS} ORDER BY rowid`).all().map(toJob); }
  async getJob(id: string) { return this.find(id); }

  /** What a run would do now. `version` is that of its steps, when it has some. */
  jobNow(id: string): { job: SchedulerJob; version?: number } | undefined {
    const job = this.find(id);
    return job && { job, ...(hasSteps(job) && { version: this.pipelines.read(id).version }) };
  }

  /** Newest first, of one job or of all. Their metrics are the score history of the evals. */
  async listRuns(limit?: number, jobId?: string) {
    return this.db.sqlite.prepare(`${RUNS} WHERE ?1 IS NULL OR job_id = ?1 ORDER BY rowid DESC LIMIT ?2`)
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
    const timeZone = checkTimeZone(job.timeZone);
    return this.db.transaction(() => {
      if (this.find(job.id)) throw new Error("Job already registered with an owner");
      return this.save(withTimeZone({ ...job, enabled: job.enabled && job.owner !== "disabled" }, timeZone));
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
      // A zone that the caller leaves out stays as it is; an empty one makes the job follow the shared setting again.
      const timeZone = checkTimeZone(job.timeZone === undefined ? current.timeZone : job.timeZone);
      return withTimeZone({ ...current, ...job, enabled }, timeZone);
    });
  }

  async toggleJob(id: string, enabled?: boolean) {
    return this.edit(id, (job) => {
      const next = { ...job, enabled: enabled ?? !job.enabled };
      if (next.enabled && next.owner === "disabled") throw told(Error, "Assign an owner before enabling the job");
      // Switched on without a time to come, it would look as if it did something.
      if (next.enabled && !job.enabled && isOnce(job.schedule)) nextTimes(job.schedule, new Date(), this.zoneOf(job).timeZone, 1);
      const own = next.enabled && !job.enabled && this.own.get(id);
      if (own && (this.isPast(own, new Date()) || own.stop?.runs && (own.answers ?? 0) >= own.stop.runs)) throw told(Error, "This job has come to the end that you set. Change its end to let it go on.");
      if (own) this.own.goesOn(id);
      return next;
    });
  }

  /** Also while it runs, when `toggleJob` has to wait: a run writes nothing back that could switch it on again. */
  switchOff(id: string): void {
    this.db.sqlite.prepare("UPDATE scheduler_jobs SET enabled = 0 WHERE id = ?").run(id);
  }

  /** What the user's own jobs can reach: chats and Tasks. Until it is there, none of them goes anywhere. */
  reachFor(reach: OwnJobReach): void { this.reach = reach; }

  /** Which models answer the user in a chat at this moment. What begins by itself leaves them their place. */
  chatsFrom(chats: () => readonly string[]): void { this.pipelines.chats = chats; }

  /** The plugins know what runs their jobs. Until they are there, none runs. */
  runPluginJobs(runner: PluginJobRunner): void { this.pluginRunner = runner; }

  pluginJobs(plugin: string): SchedulerJob[] {
    return this.db.sqlite.prepare(`${JOBS} WHERE type = 'app_plugin'`).all().map(toJob).filter(({ id }) => id.startsWith(pluginJobId(plugin, "")));
  }

  /**
   * The jobs of an app plugin are jobs like any other, so they are claimed, caught up and written down in the same way. While the plugin
   * may not run them, nobody owns them, and the switch of the user for each stays as it is. With `jobs`, exactly these are there from
   * now on. Unlike `edit`, it does not wait for a run, which writes nothing of this back. The caller holds a transaction with what it
   * goes by, and ends what runs with `stopPluginJobs`.
   */
  followPlugin(plugin: string, mayRun: boolean, jobs?: Pick<SchedulerJob, "id" | "name" | "schedule" | "description">[]): void {
    const owner = mayRun ? "solum_daemon" : "disabled", known = this.pluginJobs(plugin);
    for (const job of jobs ?? known) this.save({ type: "app_plugin", enabled: true, ...known.find(({ id }) => id === job.id), ...job, owner });
    if (jobs) for (const { id } of known) if (!jobs.some((job) => job.id === id)) this.db.sqlite.prepare("DELETE FROM scheduler_jobs WHERE id = ?").run(id);
  }

  /** At once, of one plugin or of all: when it may not run them any more, or when the user pauses the scheduler. */
  stopPluginJobs(plugin?: string, by: "plugin" | "user" = "plugin", except?: string): void {
    const from = plugin === undefined ? "app-plugin:" : pluginJobId(plugin, "");
    for (const [id, stop] of this.running) if (id.startsWith(from) && id !== from + except) stop.abort(by);
  }

  /** Whether backups are made without anybody asking: by the job for them, or by a step of the nightly run. */
  backupsByThemselves(): { on: boolean; lastRunAt?: string } {
    const job = this.find(backupJob.id), last = this.pipelines.lastOf("backup");
    const at = [job?.lastRunAt, last].filter((time) => time !== undefined).sort().at(-1);
    return { on: !!job?.enabled || this.pipelines.withStep("backup").some((id) => this.find(id)?.enabled), ...(at && { lastRunAt: at }) };
  }

  /** Both of them, together. One that is being made is thrown away. */
  stopBackups(): void {
    this.db.transaction(() => {
      this.switchOff(backupJob.id);
      this.pipelines.switchOff("backup");
    });
  }

  /** A cron schedule or `ON_MEMORY_CHANGE`. The job waits for its next time, or for the next change. */
  async setSchedule(id: string, schedule: string) {
    checkSchedule(schedule);
    return this.edit(id, (job) => {
      // The times are a part of what the user has said yes to.
      if (job.type === "own") throw new Error("Change your own job as a whole.");
      return { ...job, schedule };
    });
  }

  /**
   * An IANA zone such as Europe/Stockholm to pin the job to, or empty to follow the shared scheduler setting (which is this
   * computer's unless set). The job waits for its next time in the new zone instead of catching up on what passed in it.
   */
  async setTimeZone(id: string, timeZone: string) {
    const zone = checkTimeZone(timeZone);
    return this.edit(id, (job) => {
      if (job.type === "own") throw new Error("Change your own job as a whole.");
      return withTimeZone(job, zone);
    });
  }

  async setOwner(id: string, owner: SchedulerOwner) {
    return this.edit(id, (job) => ({ ...job, owner, enabled: owner !== "disabled" }));
  }

  /** Not of the jobs of plugins, whose times are not from the user. */
  async detectOverlaps() {
    const groups = new Map<string, string[]>();
    for (const job of await this.listJobs()) {
      // One of the user writes no memory.
      if (!job.enabled || job.owner === "disabled" || job.type === "own" || job.schedule === ON_MEMORY_CHANGE || isOfPlugin(job)) continue;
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
    // Safe mode and incognito leave scheduled jobs out until they are turned off; nothing is due while one of them is on.
    if (!enabled || this.resting()) return next;
    for (const job of (await this.listJobs()).filter((job) => isScheduled(job) && job.schedule !== ON_MEMORY_CHANGE)) {
      const own = this.own.get(job.id);
      if (own) {
        const [first] = this.timesOf(own, new Date(Math.max(now.getTime(), this.handledUntil(job.id, now).getTime())), jobTimeZone(job, timeZone).timeZone, 1);
        if (first) next[job.id] = first;
        continue;
      }
      const slot = nextSlot(job.schedule, new Date(Math.max(now.getTime(), this.handledUntil(job.id, now).getTime())), jobTimeZone(job, timeZone).timeZone);
      if (slot) next[job.id] = slot.toISOString();
    }
    return next;
  }

  /**
   * What a schedule would do if it were saved with this zone, without saving or running anything. A zone shown here is one
   * that the job stores, so a preview and the read-back of the saved job give the same answer.
   */
  previewSchedule({ schedule, timeZone }: { schedule: string; timeZone?: string }, now = new Date()): SchedulePreview {
    checkSchedule(schedule);
    const own = checkTimeZone(timeZone);
    const shared = getSettings(this.db).scheduler;
    const active = shared.enabled && !this.resting();
    return this.describePreview(schedule, jobTimeZone({ timeZone: own }, shared.timeZone), active, now);
  }

  /** A saved job as it will run: its persisted schedule and zone, without running it. Undefined when there is no such job. */
  previewJob(id: string, now = new Date()): SchedulePreview | undefined {
    const job = this.find(id);
    if (!job) return undefined;
    const shared = getSettings(this.db).scheduler;
    const active = shared.enabled && !this.resting() && isScheduled(job);
    const from = new Date(Math.max(now.getTime(), this.handledUntil(job.id, now).getTime()));
    return this.describePreview(job.schedule, jobTimeZone(job, shared.timeZone), active, from);
  }

  private describePreview(schedule: string, zone: JobTimeZone, active: boolean, from: Date): SchedulePreview {
    const nextRuns: string[] = [];
    if (active && schedule !== ON_MEMORY_CHANGE) {
      let after = from;
      for (let count = 0; count < PREVIEW_RUNS; count++) {
        const slot = nextSlot(schedule, after, zone.timeZone);
        if (!slot) break;
        nextRuns.push(slot.toISOString());
        after = slot;
      }
    }
    return { schedule, ...zone, zoneName: zone.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone, active, nextRuns };
  }

  /** Called with each look at the clock, also while a job runs. From it a late run knows what Solum was doing at its time. */
  look(now = new Date(), watch = performance.now()): void {
    const at = now.getTime(), last = this.lastLook;
    this.began ??= at;
    this.lastLook = { at, watch };
    // The clock was set back, so the time in between was there twice.
    if (!last || at <= last.at) return;
    if (at - last.at < GAP_MS) this.countWork(at - last.at, now);
    const hold = (why: Hold["why"]) => {
      const before = this.holds.at(-1);
      if (before?.why === why && before.to === last.at && why !== "asleep") before.to = at;
      else this.holds.push({ from: last.at, to: at, why });
      if (this.holds.length > HOLDS_KEPT) this.holds.shift();
    };
    // Only when the watch has gone on as well. Otherwise somebody may have set the clock.
    // On a Mac the watch goes on during sleep. On Linux it stands still then, so the reason stays unknown there.
    if (at - last.at >= GAP_MS) { if (watch - last.watch >= GAP_MS) hold("asleep"); }
    else if (isIncognito(this.db)) hold("incognito");
    else if (isSafeMode(this.db.workspaceDir)) hold("safe_mode");
    else if (this.startedAt.size) hold("busy");
    else if (isPausedForSpace(this.db)) hold("no_room");
  }

  /** The user hears once of a run in which something takes this long. It goes on, because nobody knows whether it hangs. */
  private countWork(ms: number, now: Date): void {
    for (const piece of this.pieces.values()) {
      if ((piece.ms += ms) >= LONG_MS) this.db.sqlite.prepare("UPDATE scheduler_open_runs SET long_at = ? WHERE job_id = ? AND long_at IS NULL").run(now.toISOString(), piece.jobId);
    }
  }

  /** What Solum knows of itself at a time that had no run. */
  private whyNot(at: number): Pick<RunLate, "why" | "since" | "until"> {
    if (this.began === undefined) return {};
    if (at < this.began) return { why: "started", until: new Date(this.began).toISOString() };
    const hold = this.holds.findLast(({ from, to }) => from < at && at <= to);
    return hold ? { why: hold.why, ...(hold.why === "asleep" && { since: new Date(hold.from).toISOString(), until: new Date(hold.to).toISOString() }) } : {};
  }

  /** What there is to say about a run for `slot` that begins now, when all times up to `handled` are done with. */
  private lateness(schedule: string, timeZone: string, handled: Date, slot: Date, begins: number): RunLate | undefined {
    let missed = 0, first: Date | undefined;
    for (let at = nextSlot(schedule, handled, timeZone); at && at < slot && missed < MOST_MISSED; at = nextSlot(schedule, at, timeZone)) { missed++; first ??= at; }
    const late = begins - slot.getTime() >= LATE_MS;
    if (!late && !(first && begins - first.getTime() >= LATE_MS)) return undefined;
    // One that is in time after others that were not is about the last of those.
    const at = late ? slot : previousSlot(schedule, new Date(slot.getTime() - 1), timeZone) ?? slot;
    return { due: slot.toISOString(), ...(missed && { missed }), ...this.whyNot(at.getTime()) };
  }

  private zoneOf(job: Pick<SchedulerJob, "timeZone">): JobTimeZone { return jobTimeZone(job, getSettings(this.db).scheduler.timeZone); }

  ownJobs(now = new Date()): OwnJob[] {
    return this.own.list().map((job) => {
      const silentRuns = this.silentRunsOf(job, now);
      return silentRuns === undefined ? job : { ...job, silentRuns };
    });
  }

  /**
   * A watch that has found nothing new since yesterday: how many runs it had since the start of yesterday in its zone, when every one of them
   * ended well with nothing new. A run that told something, failed or was stopped leaves it out, and so does a job that is not a watch.
   */
  private silentRunsOf(job: OwnJob, now: Date): number | undefined {
    if (!job.watch) return undefined;
    const { timeZone } = this.zoneOf(job), today = previousSlot("0 0 * * *", now, timeZone);
    const since = today && previousSlot("0 0 * * *", new Date(today.getTime() - 1), timeZone);
    if (!since) return undefined;
    const row = this.db.sqlite.prepare(
      `SELECT COUNT(*) AS runs, COALESCE(SUM(CASE WHEN status = 'ok' AND COALESCE(json_extract(metrics, '$.nothingNew'), 0) = 1 THEN 1 ELSE 0 END), 0) AS silent
         FROM scheduler_runs WHERE job_id = ? AND started_at >= ?`,
    ).get(job.id, since.toISOString()) as { runs: number; silent: number };
    return row.runs > 0 && row.silent === row.runs ? row.runs : undefined;
  }

  /** Where the answer of such a job can go, and what can start one, here and now. */
  ownJobPlaces(hub: MemoryHub): { chats: OwnJobChat[]; pages: boolean } { return { chats: this.reach?.chats() ?? [], pages: seesPages(hub) }; }

  private isPast(own: OwnJobSettings, now: Date): boolean { const end = endOf(own, this.zoneOf(own).timeZone); return !!end && now >= end; }

  /** The next times, or the next moments of an event as far as they are known. */
  private timesOf(own: OwnJobSettings & Pick<OwnJob, "answers">, from: Date, timeZone: string, count: number): string[] {
    const { schedule, event, stop } = own, end = endOf(own, timeZone), most = stop?.runs ? Math.min(count, stop.runs - (own.answers ?? 0)) : count;
    if (isOwnEvent(schedule)) return comingUp(this.db, schedule, event!.about, from, timeZone, most, end);
    try { return nextTimes(schedule, from, timeZone, most, end); } catch { return []; }
  }

  /** What a job of the user would be, with its next times and what stands for a yes to exactly that. Saves nothing. Throws for what cannot be a job. */
  previewOwnJob(value: unknown, now = new Date()): OwnJobPreview {
    const job = readOwnJob(value, checkTimeZone), { timeZone, timeZoneSource } = this.zoneOf(job), event = isOwnEvent(job.schedule);
    const zoneName = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone, nextRuns = this.timesOf(job, now, timeZone, PREVIEW_RUNS);
    if (event ? this.isPast(job, now) : !nextRuns.length) throw told(TypeError, "That time is over or never comes. Choose another one.");
    const found = job.result.chat === undefined ? undefined : this.reach?.chats().find(({ id }) => id === job.result.chat);
    if (job.result.chat !== undefined && !found) throw told(TypeError, "That chat is not connected any more. Choose another one.");
    if (found && !found.on) throw told(TypeError, "That chat is switched off in Connections. Switch it on first, or choose another place for the answer.");
    if (job.result.task) { if (this.reach) this.reach.checkTask(job.modelId); else throw new TypeError("No Tasks can be put down here."); }
    const chat = found && { id: found.id, messenger: found.messenger, name: found.name, people: found.people };
    // What is known of coming events changes all the time, so a yes does not hang on it.
    return { job, zoneName, timeZoneSource, active: getSettings(this.db).scheduler.enabled && !this.resting(), nextRuns, ...(chat && { chat }), yes: yesTo(job, zoneName, event ? [] : nextRuns, chat) };
  }

  /** `yes` is that of the preview which the user has seen. When anything of it is another one by now, nothing is saved. */
  private agreed(value: unknown, yes: string, now: Date) {
    const { job, yes: current } = this.previewOwnJob(value, now);
    if (yes !== current) throw told(Error, "Stale yes: the job or its next times are not the ones that you saw any more, so nothing was saved. Look at it again.");
    return job;
  }

  /** Makes a job of the user, which is on. One proposal makes one job, however often its yes comes in. */
  createOwnJob(value: unknown, yes: string, proposalId?: string, now = new Date()): SchedulerJob {
    return this.db.transaction(() => {
      const made = proposalId && this.own.ofProposal(proposalId);
      if (made) return this.find(made.id)!;
      const own = this.agreed(value, yes, now), id = newOwnId();
      // Those that are over by themselves do not count, such as a reminder of last month. They stay for their answers.
      if (this.own.list().filter(({ id, schedule, ended }) => this.find(id)!.enabled || !ended && !isOnce(schedule)).length >= MAX_OWN_JOBS) throw told(Error, "You can have {count} jobs of your own at most. Delete one that you no longer need.", { count: MAX_OWN_JOBS });
      const job = this.save(withTimeZone<SchedulerJob>({ id, name: own.name, type: "own", schedule: own.schedule, owner: "solum_daemon", enabled: true, description: "" }, own.timeZone), now);
      this.own.write(id, 1, own, proposalId);
      return job;
    });
  }

  private ownAt(id: string, version: number): OwnJob {
    const own = this.own.get(id);
    if (own?.version !== version) throw told(Error, "Stale job: it was changed or deleted somewhere else meanwhile, so nothing was changed from here. Look at it as it is now.");
    return own;
  }

  /** It stays on or off as it is. Only one that has come to its time or to the end that the user set is on again, because nothing else can be meant. */
  async changeOwnJob(id: string, version: number, value: unknown, yes: string, now = new Date()): Promise<SchedulerJob> {
    this.ownAt(id, version);
    return this.edit(id, (job) => {
      const before = this.ownAt(id, version), own = this.agreed(value, yes, now), over = isOnce(job.schedule) && !nextSlot(job.schedule, now, this.zoneOf(job).timeZone) || before.ended === "until" || before.ended === "runs";
      this.own.write(id, version + 1, own);
      return withTimeZone({ ...job, name: own.name, schedule: own.schedule, enabled: job.enabled || over }, own.timeZone);
    });
  }

  /** With its history. The notes that it has made stay. Not while it runs. */
  deleteOwnJob(id: string, version: number): void {
    this.ownAt(id, version);
    const unlock = lockJob(this.db, id);
    if (!unlock) throw told(Error, "Job is already running");
    try {
      this.db.transaction(() => { this.ownAt(id, version); this.own.remove(id); });
    } finally {
      unlock();
    }
  }

  /** Up to when the times of a job are done with. One that is too far ahead stands for nothing, and counts as now. */
  private handledUntil(jobId: string, now: Date): Date {
    const row = this.db.sqlite.prepare("SELECT handled_until FROM scheduler_cursors WHERE job_id = ?").get(jobId);
    const until = row ? new Date(row.handled_until as string) : now;
    return until.getTime() - now.getTime() > MOST_AHEAD_MS ? now : until;
  }

  /**
   * Takes a slot for this process, which holds the job's lock. The update is atomic, so one slot never runs twice.
   * It is taken before the job runs: a crash in the middle loses that run rather than repeating it. The settings are read in
   * the same step, because the user may have paused the scheduler while an earlier job was running.
   */
  private claim(job: SchedulerJob, now: Date, begins: number): Due | undefined {
    return this.db.transaction(() => {
      const { enabled, timeZone: shared } = getSettings(this.db).scheduler;
      const { id, schedule } = job;
      // Like a job that was just added, it waits for its next time. What ran while the clock was wrong does not run again.
      if (this.handledUntil(id, now) === now) this.db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ?").run(now.toISOString(), id);
      // Safe mode may have been turned on since the caller looked; then the slot stays unclaimed for later.
      const zone = jobTimeZone(job, shared).timeZone, handled = this.handledUntil(id, now);
      const own = this.own.get(id), end = own && endOf(own, zone), over = !!end && now >= end;
      const slot = enabled && !this.resting() && previousSlot(schedule, over ? new Date(end.getTime() - 1) : now, zone);
      if (!slot || !this.take(id, slot.toISOString())) {
        // Its last time was before that, or came while it was off.
        if (over && enabled && !this.resting()) this.own.end(id, "until");
        return undefined;
      }
      // Its only time is used up. A clock or a zone that is set back does not bring it again.
      if (isOnce(schedule)) this.switchOff(id);
      const late = this.lateness(schedule, zone, handled, slot, begins);
      return { slot, ...(late && { late }) };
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
      if (!getSettings(this.db).scheduler.enabled || this.resting()) return false;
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

  /**
   * Like `claim`, for a job of the user that waits for something to happen. What has happened up to now is dealt with, also what the job
   * was not made for, and all of it is one run. While the pause after the last run goes on, nobody looks, so nothing is lost.
   */
  private claimEvent(id: string, now: Date, pages?: Looked, before?: Seen): Happened[] | undefined {
    return this.db.transaction(() => {
      const { enabled, timeZone: shared } = getSettings(this.db).scheduler, job = this.find(id), own = this.own.get(id);
      if (!enabled || this.resting() || !job || !own?.event || !isScheduled(job) || !isOwnEvent(job.schedule) || this.pausing(job, own, now)) return undefined;
      // The schedule was paused and went on while the pages were read, so what happened before that counts no more.
      if (pages && JSON.stringify(this.seen(id)) !== JSON.stringify(before)) return undefined;
      const timeZone = jobTimeZone(job, shared).timeZone, end = endOf(own, timeZone), over = !!end && now >= end, handled = this.handledUntil(id, now), longest = now.getTime() - LOOK_BACK_MS - own.event.everyMinutes * 60_000;
      // As in `claim`, for a clock that was wrong. What happens from now on counts.
      if (handled === now) this.db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ?").run(now.toISOString(), id);
      const { happened, seen } = lookFor(this.db, job.schedule, own.event.about, { handled: new Date(Math.max(handled.getTime(), longest)), now: over ? new Date(end.getTime() - 1) : now, timeZone, seen: this.seen(id), pages });
      if (seen) this.db.sqlite.prepare("INSERT OR REPLACE INTO scheduler_seen_memory (job_id, revision) VALUES (?, ?)").run(id, JSON.stringify(seen));
      // Of a page or a summary nobody knows whether it was there before the end. They are known by what the job has seen, and not by the time.
      const counts = happened.length && (["@page-changed", "@meeting-summary"].includes(job.schedule) ? !over : this.take(id, now.toISOString()));
      if (!counts && over) this.own.end(id, "until");
      return counts ? happened : undefined;
    });
  }
  private pausing({ lastRunAt }: SchedulerJob, { event }: OwnJob, now: Date) { return !!lastRunAt && Math.abs(now.getTime() - Date.parse(lastRunAt)) < event!.everyMinutes * 60_000; }
  private seen(id: string): Seen | undefined {
    const row = this.db.sqlite.prepare("SELECT revision FROM scheduler_seen_memory WHERE job_id = ?").get(id);
    return row && JSON.parse(row.revision as string) as Seen;
  }

  /** Why a job may not begin by itself now, although its time has come. */
  private waitOf(job: SchedulerJob): LiveWait | undefined {
    if (NEEDS_ROOM.has(job.type) && isPausedForSpace(this.db)) return { why: "no_room" };
    // Its steps wait one by one.
    return hasSteps(job) ? undefined : jobWait(this.db, job, this.own, { chats: this.pipelines.chats() });
  }

  /**
   * Runs the jobs whose time has come, or whose memory has changed, beside each other as far as `waitOf` lets them, and ends when they
   * are over. One that waits is looked at again whenever one of them ends. After a break, only the latest missed time of each job runs.
   */
  async runDue(hub: MemoryHub, now = new Date()): Promise<SchedulerRunRecord[]> {
    const looked = performance.now(), clock = () => new Date(now.getTime() + performance.now() - looked);
    const runs: (SchedulerRunRecord | undefined)[] = [], failed: unknown[] = [], working = new Set<Promise<void>>();
    // What another program has left open when it was killed would be in the way for good.
    for (const { job_id } of this.db.sqlite.prepare("SELECT job_id FROM scheduler_open_runs").all()) this.settle(job_id as string);
    let left = (await this.listJobs()).filter(isScheduled).map(({ id }, index) => ({ id, index }));
    for (;;) {
      const waiting: typeof left = [];
      for (const one of left) {
        // Safe mode: no job runs on its own, also when it was turned on in the middle of this. One the user runs now (`runJobNow`)
        // still runs, and the slots that passed meanwhile are caught up once, like after a pause, when safe mode is turned off.
        if (this.halted || this.resting()) break;
        try {
          const begun = await this.beginDue(one.id, hub, now, clock);
          if (begun === "waits") waiting.push(one);
          else if (begun) {
            const work = begun.run.then((run) => { runs[one.index] = run; }, (error: unknown) => { failed.push(error); }).finally(() => working.delete(work));
            working.add(work);
          }
        } catch (error) { failed.push(error); }
      }
      if (!working.size) break;
      left = waiting;
      await Promise.race(working);
    }
    if (failed.length) throw failed[0];
    return runs.filter((run) => run !== undefined);
  }

  /** Its run, when its time has come and nothing is in the way. The job is locked until that is over. */
  private async beginDue(id: string, hub: MemoryHub, now: Date, clock: () => Date): Promise<{ run: Promise<SchedulerRunRecord> } | "waits" | undefined> {
    // A run in progress, here or in another process, keeps the slot open for the next check.
    const unlock = lockJob(this.db, id);
    if (!unlock) return undefined;
    let run: Promise<SchedulerRunRecord> | undefined;
    try {
      // Only now can nobody change it.
      const job = this.find(id);
      if (!job || !isScheduled(job)) return undefined;
      // Its time stays open too.
      if (this.waitOf(job)) return "waits";
      let claim: () => Due | undefined;
      if (job.schedule === ON_MEMORY_CHANGE) {
        const revision = await memoryRevision(hub);
        claim = () => revision !== null && this.claimChange(id, revision, now) ? {} : undefined;
      } else if (isOwnEvent(job.schedule)) {
        const own = this.own.get(id);
        if (!own?.event || this.pausing(job, own, now)) return undefined;
        const seen = this.seen(id), pages = job.schedule === "@page-changed" ? await lookAtPages(hub, own.event.about, seen, now) : undefined;
        claim = () => { const happened = pages === null ? undefined : this.claimEvent(id, now, pages, seen); return happened && { happened }; };
        // The jobs before it in this pass can have taken long.
      } else claim = () => this.claim(job, now, clock().getTime());
      // Together, so that no other program takes the place in between, and a time that is used up always has a run.
      const begun = this.db.transaction(() => {
        if (this.waitOf(job)) return "waits" as const;
        const due = claim();
        return due && this.start(id, hub, { ...due, begins: clock() });
      });
      if (!begun || begun === "waits") return begun;
      run = this.carryOut(begun, hub).finally(() => { unlock(); roomFreed(); });
      return { run };
    } finally {
      if (!run) unlock();
    }
  }

  /** `check` is called in the transaction in which the run begins. When it throws, nothing has begun, and otherwise the run is of what it saw. */
  async runJobNow(jobId: string, hub: MemoryHub, check?: () => void): Promise<SchedulerRunRecord> {
    this.assertAwake();
    const unlock = lockJob(this.db, jobId);
    if (!unlock) throw told(Error, "Job is already running");
    try {
      return await this.carryOut(this.start(jobId, hub, {}, check), hub);
    } finally {
      unlock();
      roomFreed();
    }
  }

  /** Writes down that a run has begun. The caller holds the job's lock until `carryOut` is over. `due` is empty for one that the user has started. */
  private start(jobId: string, hub: MemoryHub, due: Due, check?: () => void) {
    const startedAt = new Date().toISOString(), { slot } = due;
    // The steps can change without the lock, also by another program. So they are read together with the job.
    return this.db.transaction(() => {
      this.settleHeld(jobId);
      // Such a run would be cut off at once, so what allowed it is not used up.
      if (check && this.halted) throw told(Error, "Job is not started any more, because Solum is closing.");
      check?.();
      const job = this.find(jobId);
      if (!job) throw new Error("Unknown scheduler job: " + jobId);
      // Taking the only time of a single run has switched it off just now.
      if (!isScheduled(job) && !(slot && isOnce(job.schedule))) throw told(Error, "Job is disabled or has an external owner");
      this.assertAwake();
      // It waits for no place, because somebody does. But no two jobs ever write the same.
      if (!due.begins && !hasSteps(job) && inTheWay(this.db, job, this.own, false)) throw told(Error, "Another job works on the same things now. Try again when it is over.");
      const own = this.own.get(jobId), of = { job, startedAt, due, own: undefined };
      if (own) return { ...of, own, begun: this.pipelines.begin(jobId, startedAt, [stepOf(own)]), runId: "" };
      if (isOfPlugin(job) && isSafeMode(this.db.workspaceDir)) throw told(Error, "Plugins do not run in safe mode.");
      if (hasSteps(job)) return { ...of, begun: this.pipelines.begin(jobId, startedAt, undefined, new ForestAgent(this.db).info()?.dir === hub.rootDir), runId: "" };
      // Every run is written down when it begins. One that is cut off is known at the next start then.
      return { ...of, begun: undefined, runId: this.pipelines.begin(jobId, startedAt, []).runId };
    });
  }

  private async carryOut({ job, own, begun, runId, startedAt, due: { slot, late, begins, happened = [] } }: ReturnType<SchedulerEngine["start"]>, hub: MemoryHub): Promise<SchedulerRunRecord> {
    const stop = new AbortController();
    if (own && begun) {
      const when = { now: new Date(startedAt), timeZone: this.zoneOf(job).timeZone };
      return this.runSteps(job, hub, startedAt, begun, { late }, (call) => runOwnJob(call, own, when, { own: this.own, reach: this.reach, byItself: begins !== undefined, happened }));
    }
    if (begun) return this.runSteps(job, hub, startedAt, begun, { late, byItself: begins !== undefined });
    // The others are over in a moment and take no stop signal, so they are not put in `running`. A backup takes long, a plugin can hang, and a brief and an eval can ask models, so they are in it.
    const plugin = isOfPlugin(job);
    if (job.type === "backup" || job.type === "retrieval_eval" || job.type === "answer_eval" || job.type === "brief" && getSettings(this.db).scheduler.briefModel || plugin) this.running.set(job.id, stop);
    this.simpleRunIds.set(job.id, runId);
    this.startedAt.set(job.id, startedAt);
    this.pieces.set(runId, { jobId: job.id, ms: 0 });
    if (this.halted) stop.abort("halt");
    let result: Result;
    let status: SchedulerRunRecord["status"] = "ok";
    let problems: SchedulerRunRecord["problems"];
    try {
      const { state, summary = "", problem, metrics = {} }: StepEnd = plugin ? await this.runPlugin(job, stop.signal) : job.type === "brief" ? { state: "ok", ...await runBrief(this.db, hub, { now: begins ?? new Date(startedAt), timeZone: this.zoneOf(job).timeZone }, slot, stop.signal) } : await this.work(job.type, { db: this.db, hub, work: {}, isOn: () => !!this.find(job.id)?.enabled, askLikeHome: this.askLikeHome, signal: stop.signal });
      result = { summary, metrics };
      if (state === "error") { status = "error"; problems = [problem ?? summary]; }
    } catch (error) {
      const reason: unknown = stop.signal.reason, byUser = reason === "user" || reason === "incognito" || reason === "plugin", stopped = isStop(error, stop.signal) || plugin && stop.signal.aborted;
      status = byUser && stopped ? "stopped" : "error";
      if (status === "error") problems = stopped ? [] : [textOf(error) ?? (error instanceof Error ? error.message : String(error))];
      result = { summary: stopped ? (reason === "incognito" ? "Solum went incognito in the middle of this run." : reason === "plugin" ? OFF_NOW : stoppedBy(byUser)) : error instanceof Error ? error.message : String(error), metrics: {} };
    } finally {
      this.running.delete(job.id);
      this.startedAt.delete(job.id);
      this.simpleRunIds.delete(job.id);
      this.pieces.delete(runId);
    }
    return this.finish(job, { id: runId, startedAt, status, ...result, ...(problems && { problems }), ...(late && { late }) });
  }

  private async runPlugin({ id }: SchedulerJob, signal: AbortSignal): Promise<StepEnd> {
    const [, plugin, name] = id.split(":");
    if (!this.pluginRunner || !plugin || !name) throw new Error("No local handler for " + id);
    return { state: "ok", summary: await this.pluginRunner(plugin, name, signal) || NOTHING };
  }

  /** Jobs that are running in this process or still open after a stop. */
  runningJobs(): { id: string; name: string; type: SchedulerJob["type"]; startedAt: string; step?: string; model?: string; owned?: boolean; runId?: string; stoppable?:boolean }[] {
    const ids = new Set([...this.running.keys(), ...this.startedAt.keys()]);
    for (const row of this.db.sqlite.prepare("SELECT job_id FROM scheduler_open_runs").all()) ids.add(row.job_id as string);
    const jobs = [];
    for (const id of ids) {
      const job = this.find(id);
      if (!job) continue;
      const open = this.pipelines.open(id);
      const startedAt = this.startedAt.get(id) ?? open?.startedAt ?? new Date().toISOString();
      const steps = open ? this.pipelines.stepsOf(open.runId).filter((item) => item.state === "running") : [];
      const models = [...new Set(steps.flatMap(({ modelId }) => modelId ?? []))];
      const runId=open?.runId??this.simpleRunIds.get(id);
      jobs.push({
        id, name: job.name, type: job.type, startedAt, owned:this.running.has(id)||this.startedAt.has(id),stoppable:this.running.has(id), ...(runId&&{runId}),
        ...(steps.length && { step: steps.map((step) => step.name ?? step.kind).join(", "), ...(models.length === 1 && { model: models[0] }) }),
      });
    }
    return jobs;
  }

  /** Jobs whose time has come and that something holds up, with what that is. One that nothing holds up begins at the next look. */
  waitingJobs(now = new Date()): { id: string; name: string; since: string; waits: LiveWait }[] {
    const { enabled, timeZone } = getSettings(this.db).scheduler;
    if (!enabled) return [];
    const common: LiveWait | undefined = isIncognito(this.db) ? { why: "incognito" } : isSafeMode(this.db.workspaceDir) ? { why: "safe_mode" } : undefined;
    return this.db.sqlite.prepare(`${JOBS} ORDER BY rowid`).all().map(toJob).flatMap((job) => {
      // One that waits for a change and not for a time has none that could be over.
      if (!isScheduled(job) || this.startedAt.has(job.id) || job.schedule.startsWith("@")) return [];
      const waits = common ?? this.waitOf(job);
      const slot = waits && previousSlot(job.schedule, now, jobTimeZone(job, timeZone).timeZone);
      return waits && slot && slot > this.handledUntil(job.id, now) ? [{ id: job.id, name: job.name, since: slot.toISOString(), waits }] : [];
    });
  }

  /** Real persisted finishes only; no speculative completion from a live row. */
  activityRuns(now=Date.now()):SchedulerRunRecord[] {
    const from=new Date(now-10*60_000).toISOString(),until=new Date(now).toISOString();
    return this.db.sqlite.prepare(`${RUNS} WHERE finished_at>=? AND finished_at<=? ORDER BY finished_at DESC,rowid DESC LIMIT 12`).all(from,until).map(toRun);
  }

  private finish(job: SchedulerJob, result: Pick<SchedulerRunRecord, "id" | "startedAt" | "status" | "summary" | "problems" | "metrics" | "steps" | "late">): SchedulerRunRecord {
    const run: SchedulerRunRecord = { jobId: job.id, jobName: job.name, jobType: job.type, owner: job.owner, finishedAt: new Date().toISOString(), ...result };
    this.db.transaction(() => {
      this.pipelines.close(job.id);
      this.note(run);
    });
    return run;
  }

  /** The caller holds the transaction. */
  private note(run: SchedulerRunRecord) {
    this.db.sqlite
      .prepare("UPDATE scheduler_jobs SET last_run_at = ?, last_status = ?, last_summary = ? WHERE id = ?")
      .run(run.finishedAt, run.status, run.summary, run.jobId);
    this.saveRun(run);
  }

  /** One kind of work, as a job of its own or as a step. Its own checks come right before it, wherever it stands. */
  private async work(kind: string, call: StepCall): Promise<StepEnd> {
    if (!Object.hasOwn(STEPS, kind)) throw new Error("No local handler for " + kind);
    const step = STEPS[kind as StepKind];
    if (step.needs && !call.work[step.needs]) return { state: "skipped", summary: "Skipped. It works with what an earlier step reads, and that step has read nothing in this run." satisfies RunText };
    if (step.memory) {
      call.hub.requireReachable();
      if (!step.onlyReads && (await call.hub.status()).readOnly) return { state: "skipped", summary: READ_ONLY };
    }
    const result = await step.run(call);
    if (!result) return { state: "skipped", summary: step.unset };
    const { problem, ...rest } = result;
    return problem ? { ...rest, state: "error", problem, summary: inEnglish(problem) } : { ...rest, state: "ok" };
  }

  /** As a step, it must not run at the same time as the job that does the same. */
  private async runStep({ kind, prompt, pass }: PipelineStep, call: StepCall, signal: AbortSignal): Promise<StepEnd> {
    const { job } = STEPS[kind];
    const cutOff = (): StepEnd => ({ state: signal.reason === "user" || signal.reason === "incognito" ? "stopped" : "interrupted" });
    let unlock = job ? lockJob(this.db, job) : () => {};
    // No run of that job was at work at the look before this. So it is held for a moment, by somebody who changes it or by a run that is just over.
    while (!unlock && !signal.aborted) { await untilRoom(); unlock = lockJob(this.db, job!); }
    if (!unlock) return cutOff();
    const work = () => this.work(kind, { ...call, prompt, pass, signal });
    try {
      if (signal.aborted) return cutOff();
      if (NEEDS_ROOM.has(kind) && isPausedForSpace(this.db)) return { state: "skipped", summary: NO_ROOM };
      return await work().catch(async (error: unknown) => {
        if (signal.aborted || !isOutdated(textOf(error))) throw error;
        // It reads all of it anew, once. When that is outdated too, somebody is at work there, and the user hears of it.
        const end = await work();
        return { ...end, summary: [end.summary, "What it had read was changed before it went out, so it was read again." satisfies RunText].filter(Boolean).join("\n") };
      });
    } catch (error) {
      const known = textOf(error);
      if (signal.aborted && isStop(error, signal)) return cutOff();
      return { state: "error", summary: error instanceof Error ? error.message : String(error), ...(known && { problem: known }) };
    } finally {
      unlock();
    }
  }

  private async runSteps(job: SchedulerJob, hub: MemoryHub, startedAt: string, { runId, steps }: ReturnType<Pipelines["begin"]>, { late, byItself }: { late?: RunLate; byItself?: boolean }, own?: StepCall["own"]): Promise<SchedulerRunRecord> {
    const stop = new AbortController(), call = { db: this.db, hub, work: {}, askLikeHome: this.askLikeHome, ...(own && { own }) };
    this.running.set(job.id, stop);
    this.startedAt.set(job.id, startedAt);
    if (this.halted) stop.abort("halt");
    // By the place in the list. What is off is not in it.
    const done: (StepEnd & { step: PipelineStep })[] = [], working = new Map<number, Promise<void>>();
    const finish = (position: number, end: StepEnd) => {
      this.pipelines.end(runId, position, end);
      done[position] = { ...end, step: steps[position]! };
      roomFreed();
    };
    const begin = async (position: number) => {
      const step = steps[position]!;
      const piece = `${runId}:${position}`;
      this.pieces.set(piece, { jobId: job.id, ms: 0 });
      const said: StepCall["done"] = ({ problem: _, ...result }, goesOn) => this.pipelines.end(runId, position, { ...result, state: goesOn ? "running" : "ok" });
      const isOn = () => this.pipelines.read(job.id).steps.some(({ id, enabled }) => id === step.id && enabled);
      finish(position, await this.runStep(step, { ...call, run: { runId, position }, done: said, isOn }, stop.signal).finally(() => this.pieces.delete(piece)));
    };
    try {
      while (true) {
        // Another program on this workspace can have run the job.
        if (!stop.signal.aborted && isIncognito(this.db)) stop.abort("incognito");
        let elsewhere = false;
        if (!stop.signal.aborted) {
          // Two that begin together must not both see the same free place, also not in two programs, so they are written down with the look.
          const ready = this.db.transaction(() => {
            // The one step of a job of the user has its place already, or the user has started it and waits for none.
            const look = () => (own ? { ready: done[0] || working.size ? [] : [0], held: [], waits: undefined } : this.pipelines.plan(runId, byItself));
            let plan = look();
            // What needs one of these does not begin either.
            for (; plan.held.length; plan = look()) for (const position of plan.held) finish(position, { state: "not_run", summary: "Not run, because a step before it failed." satisfies RunText });
            for (const position of plan.ready) this.pipelines.start(runId, position);
            elsewhere = [...plan.waits?.values() ?? []].some(({ why }) => why !== "after");
            return plan.ready;
          });
          for (const position of ready) working.set(position, begin(position).finally(() => working.delete(position)));
        }
        if (!working.size && !elsewhere) break;
        await Promise.race([...working.values(), ...(elsewhere ? [untilRoom()] : [])]);
      }
    } catch (error) {
      // One that could not be written down. Nothing goes on that nobody keeps account of.
      stop.abort("halt");
      await Promise.allSettled(working.values());
      throw error;
    } finally {
      this.running.delete(job.id);
      this.startedAt.delete(job.id);
    }
    for (const [position, { enabled }] of steps.entries()) if (enabled && !done[position]) finish(position, { state: "not_run", summary: "Not run, because the run ended before that." satisfies RunText });
    const ends = done.filter(Boolean);
    const cut = stop.signal.aborted && ends.some(({ state }) => state === "stopped" || state === "interrupted" || state === "not_run");
    const errors = ends.filter(({ state }) => state === "error").map(({ step, summary = "", problem = summary }) => (step.prompt ? { key: "{name}: {reason}" as const, params: { name: step.prompt.name, reason: problem } } : problem));
    // Two that say the same are one line.
    const problems = [...new Map(errors.map((one) => [typeof one === "string" ? one : inEnglish(one), one])).entries()];
    const said = ends.filter(({ state, summary }) => state === "ok" || summary === READ_ONLY || summary === NO_ROOM).map(({ summary }) => summary);
    const byUser = stop.signal.reason === "user" || stop.signal.reason === "incognito";
    return this.finish(job, {
      id: runId, startedAt, ...(late && { late }), ...(steps.length && { steps: steps.length }), metrics: runMetrics(ends),
      status: errors.length || cut && !byUser ? "error" : cut ? "stopped" : "ok",
      ...((errors.length || cut && !byUser) && { problems: problems.map(([, one]) => one) }),
      summary: [...new Set([
        ...problems.map(([words]) => words), ...(cut ? [stop.signal.reason === "incognito" ? "Solum went incognito in the middle of this run." : stoppedBy(byUser), `Finished steps: ${ends.filter(isDone).length} of ${ends.length}.`] : []), ...said,
      ])].join("\n") || ("Nothing had to be done." satisfies RunText),
    });
  }

  /** The caller holds the job's lock, so a run that is still open is one that nobody works on. */
  private settleHeld(jobId: string) {
    if (!this.pipelines.open(jobId)) return;
    this.db.transaction(() => {
      const job = this.find(jobId), run = job && this.pipelines.settle(job);
      if (run) this.note(run);
    });
  }

  private settle(jobId: string) {
    if (this.running.has(jobId) || !this.pipelines.open(jobId)) return;
    const unlock = lockJob(this.db, jobId);
    if (!unlock) return;
    try {
      this.settleHeld(jobId);
    } finally {
      unlock();
    }
  }

  /** Undefined for a job without steps. */
  pipeline(jobId: string): PipelineView | undefined {
    const job = this.find(jobId);
    if (!job || !hasSteps(job)) return undefined;
    this.settle(jobId);
    return this.pipelines.view(jobId);
  }

  savePipeline(jobId: string, version: number, steps: unknown) {
    const passes = new ForestPasses(this.db), kept = this.pipelines.read(jobId).steps;
    // One that is only moved or switched can have a yes from before. It does nothing then, and says why.
    this.pipelines.save(jobId, version, steps, ({ kind, pass }) => {
      const was = kept.find((step) => step.kind === kind)?.pass;
      if (pass && !(was?.yes === pass.yes && was.modelId === pass.modelId) && !passes.allowed(STEPS[kind].pass!, pass)) throw told(Error, "Stale yes: the forest, the agent or the model is another one now. Look at this step and say yes again.");
    });
  }
  resetPipeline(jobId: string, version: number) { this.pipelines.reset(jobId, version); }

  /** What each step did, with its log. Undefined when there is no such run. */
  runDetail(jobId: string, runId: string): RunDetail | undefined {
    const open = this.pipelines.open(jobId);
    if (open?.runId === runId) return { id: runId, startedAt: open.startedAt, steps: this.pipelines.stepsOf(runId) };
    const simpleStart=this.simpleRunIds.get(jobId)===runId&&this.startedAt.get(jobId);
    if(simpleStart)return {id:runId,startedAt:simpleStart,steps:[]};
    const row = this.db.sqlite.prepare(`${RUNS} WHERE id = ? AND job_id = ?`).get(runId, jobId);
    return row && { id: runId, startedAt: row.started_at as string, run: toRun(row), steps: this.pipelines.stepsOf(runId) };
  }

  /** Ends a run after the steps that are at work, or in the middle of one that asks a model. */
  stopRun(jobId: string): void {
    const stop = this.running.get(jobId);
    if (stop) {
      stop.abort("user");
      // It may be waiting for a place.
      return roomFreed();
    }
    this.settle(jobId);
    throw this.pipelines.open(jobId) && !this.startedAt.has(jobId) ? told(Error, "Job is run by another program that uses this workspace, so it cannot be stopped from here.") : told(Error, "Job is not running any more.");
  }

  /** For the beginning of an incognito session. A step that asks a model ends at once, any other one when it is done. */
  rest(): number {
    for (const stop of this.running.values()) stop.abort("incognito");
    roomFreed();
    return this.running.size;
  }

  /** For the end of Solum: no further step begins. */
  halt(): void {
    this.halted = true;
    for (const stop of this.running.values()) stop.abort("halt");
    roomFreed();
  }
}

/** Checks for due jobs now and then every `intervalMs`. The returned function stops it and waits for the runs in progress. */
export function startScheduler(
  engine: SchedulerEngine,
  /** Called before each check, because the memory in use can change at any time. Null skips the check. */
  getHub: () => MemoryHub | null | Promise<MemoryHub | null>,
  { intervalMs = 20_000, onError = console.error }: { intervalMs?: number; onError?: (error: unknown) => void } = {},
): () => Promise<void> {
  const working = new Set<Promise<void>>();
  let asking = false, stopped = false;
  const check = () => {
    // Also during a long run, because the days and months of budgets go by the same zone.
    const asked = followTimeZone();
    try { engine.look(); } catch (error) { onError(error); }
    // Also while jobs of an earlier look run, so that a long one holds up no other.
    if (asking) return;
    asking = true;
    const work = (async () => {
      const hub = await (async () => {
        const now = await getHub();
        // So that no job runs by the zone from before.
        if (asked) await asked;
        return now;
      })().finally(() => { asking = false; });
      // A look that asked for the memory when Solum was stopped begins nothing any more.
      if (hub && !stopped) await engine.runDue(hub);
    })().catch(onError).finally(() => { working.delete(work); });
    working.add(work);
  };
  const timer = setInterval(check, intervalMs);
  timer.unref();
  check();
  return async () => {
    stopped = true;
    clearInterval(timer);
    engine.halt();
    await Promise.all(working);
  };
}

/** Null while the memory is out of reach. A connected folder that Solum only reads has one fixed revision. */
async function memoryRevision(hub: MemoryHub): Promise<string | null> {
  // The hub answers with its built-in folder then, which is another memory.
  if (hub.unavailableDir()) return null;
  const status = await hub.status().catch(() => null);
  return status && !status.problem ? JSON.stringify([status.kind, status.rootDir, status.currentRevision]) : null;
}
