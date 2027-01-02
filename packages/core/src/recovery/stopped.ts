import { rmSync } from "node:fs";
import { join } from "node:path";
import { HOME_TURN_TABLES, installHomeConversationSchema } from "../db/homeConversationSchema.js";
import type { OneDb } from "../db/oneDb.js";
import { isOnce } from "../scheduler/cron.js";
import type { SchedulerJob } from "../types.js";
import { isoTime, readCrashLog, readJsonObject, recoveryDir, thisRun, writeAtomic, type ErrorPlace } from "./recovery.js";

/**
 * What a stop has cut off (#724). The start after it looks at what the run before had begun and not ended, before anything of it is
 * settled, and writes down which work that was in `<workspace>/recovery/stop.json`: only the kinds and the ids. The names come from
 * One DB when somebody looks. Nothing here sends or starts anything again.
 */
const STOP_FILE = "stop.json";
/** What an import that goes on is noted as, so that the next start knows of it. An import lives only in memory otherwise. */
export const IMPORTS = ["reprise", "chats", "notes", "notion"] as const;
export type ImportKind = typeof IMPORTS[number];
const importFile = (workspaceDir: string, what: ImportKind) => join(recoveryDir(workspaceDir), `import-${what}.json`);

type CutOff =
  /** `id` is of the turn in Home, or of a message that was being sent later. */
  | { kind: "home"; id: string }
  | { kind: "task"; id: string; recordId: string }
  | { kind: "recording"; id: string }
  | { kind: "import"; id: ImportKind }
  | { kind: "job"; id: string; jobId: string };

interface StopFile {
  /** Of the run that found it, by when that began. */
  id: string;
  at: string;
  work: CutOff[];
  /** In which run the app has told it. It is told in no later one. */
  told?: string;
  /** The user has closed it. */
  closed?: true;
}

/** Work by the name that the user knows. */
export type StoppedWork =
  | { kind: "home"; title?: string }
  | { kind: "task"; recordId: string; title: string }
  | { kind: "recording"; recordId: string; title: string }
  | { kind: "import"; what: ImportKind }
  | { kind: "job"; job: Pick<SchedulerJob, "id" | "type" | "name">; /** It had only this one time. */ over?: true };

export interface StopNotice {
  id: string;
  /** About when Solum stopped. */
  at: string;
  work: StoppedWork[];
  /** The error that ended it, when solumd could still note one. */
  reason?: ErrorPlace;
  /** Whether the app has yet to tell it, or is telling it in this run. */
  tell: boolean;
  closed: boolean;
}

const KINDS = ["home", "task", "recording", "import", "job"];
const isWork = (value: unknown): value is CutOff => typeof value === "object" && value !== null && KINDS.includes((value as CutOff).kind) && typeof (value as CutOff).id === "string";

function readStop(workspaceDir: string): StopFile | undefined {
  const read = readJsonObject(join(recoveryDir(workspaceDir), STOP_FILE));
  if (!read.exists || !read.value) return undefined;
  const { value } = read, id = isoTime(value.id), at = isoTime(value.at), told = isoTime(value.told);
  return id && at && Array.isArray(value.work) ? { id, at, work: value.work.filter(isWork), ...(told && { told }), ...(value.closed === true && { closed: true as const }) } : undefined;
}
const writeStop = (workspaceDir: string, stop: StopFile) => writeAtomic(join(recoveryDir(workspaceDir), STOP_FILE), JSON.stringify(stop) + "\n");

/** Notes that an import goes on. Call what it returns when the import has ended in any way. */
export function noteImport(workspaceDir: string, what: ImportKind, now = new Date()): () => void {
  const file = importFile(workspaceDir, what);
  writeAtomic(file, JSON.stringify({ startedAt: now.toISOString() }) + "\n");
  return () => rmSync(file, { force: true });
}

/** What the run before had begun and not ended. What was open before that run began was cut off by an earlier stop. */
function findCutOff(db: OneDb, since: string): CutOff[] {
  const { sqlite, workspaceDir } = db;
  const there = (table: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
  const rows = (table: string, sql: string) => there(table) ? sqlite.prepare(sql).all(since) as Record<string, string>[] : [];
  if (there("home_conversation")) installHomeConversationSchema(db);
  return [
    // A turn whose answer was kept right before the stop is only not cleared yet.
    ...HOME_TURN_TABLES.flatMap((table) => rows(table, `SELECT active_id AS id FROM ${table} WHERE active_id IS NOT NULL AND active_phase <> 'interrupted' AND active_started >= ? AND active_answer IS NULL ORDER BY active_started`))
      .map(({ id }): CutOff => ({ kind: "home", id: id! })),
    ...rows("chat_queue", "SELECT id FROM chat_queue WHERE state = 'sending' AND ? IS NOT NULL").map(({ id }): CutOff => ({ kind: "home", id: String(id) })),
    ...rows("task_api_starts", "SELECT s.run_id AS id, a.record_id AS record FROM task_api_starts s JOIN task_admissions a ON a.id = s.run_id WHERE s.state = 'running' AND s.started_at >= ? ORDER BY s.started_at")
      .map(({ id, record }): CutOff => ({ kind: "task", id: id!, recordId: record! })),
    // Without a piece of sound there is nothing to go on with, and no record of it stays.
    ...rows("recordings", "SELECT record_id AS id FROM recordings WHERE bytes > 0 AND started_at >= ?").map(({ id }): CutOff => ({ kind: "recording", id: id! })),
    ...IMPORTS.filter((what) => readJsonObject(importFile(workspaceDir, what)).exists).map((what): CutOff => ({ kind: "import", id: what })),
    // One that came with a restored backup was cut off by nothing here.
    ...rows("scheduler_open_runs", "SELECT run_id AS id, job_id AS job FROM scheduler_open_runs WHERE restored = 0 AND started_at >= ? ORDER BY started_at").map(({ id, job }): CutOff => ({ kind: "job", id: id!, jobId: job! })),
  ];
}

/**
 * For the start of solumd, before anything of the work is settled. A run that ended in good order leaves nothing to tell, and neither
 * does one that was asked to end and only took too long, unless something was cut off by that. After a restore One DB is another one.
 */
export function noteStop(db: OneDb, restored = false): void {
  const { workspaceDir } = db, run = thisRun(workspaceDir);
  if (run && !restored && (run.uncleanShutdown || run.afterQuit)) {
    // The entry that this start has made. Its marker can have been damaged, and then nothing is known but the time.
    const crash = readCrashLog(workspaceDir).find(({ at }) => at === run.startedAt), before = readStop(workspaceDir);
    // What an earlier stop has cut off, and nobody was told because the next run stopped too, is still to be told.
    const untold = before && !before.told && !before.closed ? before.work : [], work = [...untold, ...findCutOff(db, crash?.startedAt ?? "")];
    if (run.uncleanShutdown || work.length) {
      writeStop(workspaceDir, { id: run.startedAt, at: crash?.stoppedAt ?? run.startedAt, work: work.filter((item, index) => work.findIndex(({ kind, id }) => kind === item.kind && id === item.id) === index) });
    }
  }
  for (const what of IMPORTS) rmSync(importFile(workspaceDir, what), { force: true });
}

const EXCERPT = 120;
const short = (text: string) => text.length > EXCERPT ? `${Array.from(text).slice(0, EXCERPT - 1).join("").trimEnd()}…` : text;

/** Undefined for what the user has deleted since. */
function named({ sqlite }: OneDb, work: CutOff): StoppedWork | undefined {
  switch (work.kind) {
    case "home": {
      // Only while it is there. When the user has asked something else, Home no longer keeps the old question.
      const one = (sql: string) => { try { return sqlite.prepare(sql).get(work.id)?.text as string | undefined; } catch { return undefined; } };
      const text = HOME_TURN_TABLES.map((table) => one(`SELECT active_message AS text FROM ${table} WHERE active_id = ?`)).find((text) => text !== undefined) ?? one("SELECT message AS text FROM chat_queue WHERE CAST(id AS TEXT) = ?");
      return { kind: "home", ...(text?.trim() && { title: short(text.trim()) }) };
    }
    case "import": return { kind: "import", what: work.id };
    case "job": {
      const job = sqlite.prepare("SELECT id, name, type, schedule, enabled FROM scheduler_jobs WHERE id = ?").get(work.jobId);
      return job && { kind: "job", job: { id: job.id as string, name: job.name as string, type: job.type as SchedulerJob["type"] }, ...(isOnce(job.schedule as string) && !job.enabled && { over: true as const }) };
    }
    default: {
      const recordId = work.kind === "task" ? work.recordId : work.id, title = sqlite.prepare("SELECT title FROM records WHERE id = ?").get(recordId)?.title;
      return title === undefined ? undefined : { kind: work.kind, recordId, title: title as string };
    }
  }
}

/** The last stop, by the names that its work has now. */
export function stopNotice(db: OneDb): StopNotice | undefined {
  const stop = readStop(db.workspaceDir);
  if (!stop) return undefined;
  const reason = readCrashLog(db.workspaceDir).find(({ at }) => at === stop.id)?.reason, run = thisRun(db.workspaceDir);
  return {
    id: stop.id, at: stop.at, work: stop.work.map((item) => named(db, item)).filter((item) => item !== undefined), ...(reason && { reason }),
    tell: !stop.closed && (!stop.told || stop.told === run?.startedAt), closed: stop.closed === true,
  };
}

/** The ids of the runs that the last stop has cut off, so that nobody is told of one twice. */
export const stoppedRuns = (workspaceDir: string): string[] => (readStop(workspaceDir)?.work ?? []).filter(({ kind }) => kind === "job" || kind === "task").map(({ id }) => id);

/** `told` when the app shows it, and `closed` when the user has closed it. Another stop since then is left as it is. */
export function markStop(workspaceDir: string, id: string, as: "told" | "closed"): void {
  const stop = readStop(workspaceDir);
  if (stop?.id !== id || stop.closed) return;
  if (as === "closed") writeStop(workspaceDir, { ...stop, closed: true });
  else if (!stop.told) writeStop(workspaceDir, { ...stop, told: thisRun(workspaceDir)?.startedAt ?? stop.id });
}
