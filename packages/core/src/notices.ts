import { join } from "node:path";
import { getDefaultChannelAdapters } from "./adapters/channels.js";
import { DEVICE_HOME_KEY, type DeviceHome } from "./adapters/devices.js";
import { accountIn } from "./models/accountIds.js";
import { accountPlace } from "./models/aiAccounts.js";
import { PROGRAM_NAMES } from "./models/programNames.js";
import { MeetingCompletion, type MeetingNotice } from "./meetings/meetingCompletion.js";
import { delayedCapture } from "./capture/interruptions.js";
import { diskState } from "./db/diskSpace.js";
import { CONNECTION_ASK, connectionAskWaits, type ConnectionWish } from "./connectors/connectionAsks.js";
import { Outages, type Outage } from "./connectors/outages.js";
import { addColumn, type OneDb } from "./db/oneDb.js";
import { workspaceKey } from "./db/workspaceKey.js";
import { ForestReadGrants } from "./memory/forestGrants.js";
import { titleOf } from "./memory/memoryForest.js";
import type { MemoryHub } from "./memory/memoryHub.js";
import { proposedChange, proposedText, type ProposedChange } from "./memory/proposedChange.js";
import { stopNotice, stoppedRuns, type StopNotice } from "./recovery/stopped.js";
import { DueReminders, type DueNotice } from "./reminders/due.js";
import { LimitLog, type LimitReading } from "./models/limits.js";
import { budgetStatus } from "./models/usage.js";
import { modelUpdatePolicy } from "./models/modelUpdateCatalog.js";
import { foundModels, MODEL_UPDATES_FILE, readModelUpdatesFile, type FoundModels } from "./models/modelUpdates.js";
import { homePolicy } from "./models/homePolicy.js";
import { isSafeMode } from "./recovery/recovery.js";
import { wasCutOff } from "./scheduler/taskLifecycleSchema.js";
import { dayIn, isOnce } from "./scheduler/cron.js";
import { OwnJobs } from "./scheduler/ownJobs.js";
import { AGENT_ASK_LIMITS, AgentAsks } from "./security/agentAsks.js";
import { outages, type JobState, type Outage as JobOutage } from "./scheduler/outages.js";
import { passwordGate } from "./security/passwordGate.js";
import { getSettings } from "./settings/settings.js";
import type { MemoryAdapter, MemoryProposal, MemorySystemKind, RunLate, SchedulerJob, SchedulerRunRecord } from "./types.js";

const SCHEMA = "CREATE TABLE IF NOT EXISTS notices_seen (id TEXT PRIMARY KEY, seen_at TEXT NOT NULL, over_since TEXT) WITHOUT ROWID;";
/** A seen notice is forgotten when it has been over for this long. Until then it cannot come back as new. */
const FORGET_AFTER_MS = 90 * 86_400_000;
/** For what is over at once, and that the user still has to hear of. */
const TELL_FOR_MS = 30 * 86_400_000;
/** A Task that has ended and a run that came late need nothing more, so they are not listed for as long. */
const TASK_FOR_MS = 7 * 86_400_000;

export type Notice = {
  /** The same for as long as it is about the same outage, run, proposal, budget or window of a limit. */
  id: string;
  at: string;
  seen: boolean;
} & (
  /** The brief of today is there, with so many things in it. One for each day, and none when it has nothing to say. */
  | { kind: "brief"; day: string; count: number }
  /** `todos` and `questions` are how many of them nobody has dealt with yet, when there are any. */
  | ({ kind: "meeting_summary" } & Pick<MeetingNotice, "recordId" | "title" | "todos" | "questions">)
  /** `interrupted`: Solum ended while it ran. It is not started again by itself. */
  | { kind: "task_ended"; recordId: string; title: string; outcome: "done" | "partly" | "failed" | "interrupted" }
  /**
   * From the first run that failed for one cause until it is over, for all jobs that fail for it. `run`, `job` and `summary` are of
   * the last one, and `runs` counts those of all. `signIn` names the programs that need nothing but a new sign-in.
   */
  | { kind: "job_failed"; run: string; job: JobName; summary: string; problems?: SchedulerRunRecord["problems"]; since: string; runs: number; others?: JobName[]; signIn?: string[] }
  /** Something in this run has taken more than an hour, and goes on. It is over with the run. */
  | { kind: "job_long"; run: string; job: JobName }
  /** Solum stopped without a clean end. With no work, nothing was cut off. */
  | { kind: "stopped" } & Pick<StopNotice, "work" | "reason">
  /** A job of the user has an answer, and they wanted to hear of it. */
  | { kind: "job_done"; run: string; job: JobName; noteId?: string; /** It put down this Task, which waits for the user. */ taskId?: string; /** It still waits for a yes, so it has no notice of its own. */ waits?: true; /** The model has said that the condition of the user is true, so it was the last run. */ ended?: true }
  /** Runs by the schedule that came late, or that stand for earlier times without a run. One notice for all that were held up by the same thing. */
  | { kind: "jobs_late"; jobs: LateJob[] } & Pick<RunLate, "why" | "since" | "until">
  | { kind: "eval_low"; run: string; job: JobName; score: number; mark: number }
  | { kind: "case_failed"; run: string; job: JobName; failed: number; cases: number }
  | { kind: "agent_change"; /** What the agent calls itself, unless it is `known` by its key. */ agent?: string; known?: true; tool: string; /** It was allowed and cut off, so nobody knows whether it was done. */ unclear?: true; /** From an agent of the inbox, so the name is the one that the user gave it. */ viaInbox?: true; /** So many got no answer in time. `agent` and `tool` are those of the last one, `agent` only when all are by the same. */ expired?: number }
  /** A Task that a job has put down. Nothing of it begins before the user starts it. */
  | { kind: "task_waiting"; recordId: string; title: string }
  | { kind: "forest_ask"; agentId: string; /** What the agent calls itself, or for one of the inbox the name that the user gave it. */ agent: string; viaInbox?: true; /** Of this computer, with its key. */ onThisComputer?: true }
  /** The keychain does not give out what Solum has saved there. It goes away when it does, and until then what needs a password waits. */
  | { kind: "passwords_locked"; /** Windows has no keychain to unlock. */ windows?: true }
  /** Solum has stopped answering in a connected chat, in case a program writes there. It ends when somebody goes on. */
  | { kind: "channel_paused"; name: string }
  /** The user lets devices in from the network at home, and this computer is in another one, so nobody comes in there. One for each such network. */
  | { kind: "devices_elsewhere" }
  /** Somebody else wants to write into a page of the memory. */
  | { kind: "proposal"; system: MemorySystemKind } & ProposedPage & Pick<MemoryProposal, "agent" | "authorModel">
  | { kind: "memory_list"; system: MemorySystemKind; file: string }
  /** A connection that has stopped (#721): refused at once, and out of reach after a while. `of` is what stops with it. */
  | { kind: "connection_stopped"; of: Outage["kind"] } & Omit<Outage, "id" | "kind">
  | { kind: "budget"; usedUp: boolean; spentUsd: number; limitUsd: number }
  | { kind: "limit"; model: string } & LimitReading
  /** There is little room where the workspace is. `paused`: so little that Solum has stopped what can wait. It is over when there is room again. */
  | { kind: "disk_space"; paused: boolean; freeBytes?: number }
  /** Nothing is recorded although it is on. `failed`: nobody can do anything about it but Solum, which tries again. */
  | { kind: "capture_delayed"; permission: boolean; failed?: true }
  /** Tasks that are due and events that begin. What came together is one message. */
  | ({ kind: "due" } & Pick<DueNotice, "when" | "records">)
  /** All that one check has found. Nothing was switched. */
  | { kind: "new_models"; models: FoundModels["models"] }
);
type JobName = Pick<SchedulerJob, "id" | "type" | "name">;
type ProposedPage = { title: string; change: ProposedChange };
export type LateJob = JobName & Pick<RunLate, "due" | "missed"> & { run: string };
export interface NoticeList {
  /** Newest first. */
  notices: Notice[];
  /** Memories that did not answer. Whether something waits in them is not known. */
  unchecked: MemorySystemKind[];
  /** When the next task or event is to be told. */
  nextAt?: string;
}
type Fresh<T = Notice> = T extends unknown ? Omit<T, "seen"> : never;

const SCORES: Partial<Record<SchedulerJob["type"], string>> = { retrieval_eval: "top1Pct", answer_eval: "groundedPct" };

/** What a proposal would do to which page. Nothing when that page cannot be read at the moment. */
async function proposedPage(memory: MemoryAdapter, proposal: MemoryProposal): Promise<ProposedPage | undefined> {
  const before = await memory.read(proposal.path).then(({ content }) => content, (error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : undefined));
  return before === undefined ? undefined : { title: titleOf(proposal.path, before ?? proposal.content), change: proposedChange(before, proposedText(proposal, before)) };
}

/**
 * What the user should know about, worked out from how things are now. Nothing is written when something happens, so there is
 * one notice for one thing, and it goes away by itself when the job works again or the proposal is decided. Only which ones the
 * user has seen is stored.
 */
export class Notices {
  /** By the id of the proposal, as the last look has found them. */
  private pages = new Map<string, ProposedPage>();

  constructor(private readonly db: OneDb, private readonly hub: MemoryHub) {
    db.sqlite.exec(SCHEMA);
    // The scheduler adds them as well, and may not have been here yet.
    addColumn(db, "scheduler_runs", "late", "TEXT");
    addColumn(db, "scheduler_runs", "problems", "TEXT");
    addColumn(db, "scheduler_jobs", "time_zone", "TEXT NOT NULL DEFAULT ''");
  }

  async list(now = new Date()): Promise<NoticeList> {
    const { found, unchecked } = await this.proposals();
    const meetings=new MeetingCompletion(this.db).notices(now).map(item=>({...item,kind:"meeting_summary" as const}));
    const stop = this.stop(now), told = stop.length ? stoppedRuns(this.db.workspaceDir) : [];
    // A run that the stop has cut off is named there already.
    const { notices: jobs, held } = this.jobs(now, told);
    const waiting = this.proposedTasks();
    for (const job of jobs) if (job.kind === "job_done" && waiting.some(({ recordId }) => recordId === job.taskId)) job.waits = true;
    const all: Fresh[] = [...stop, ...waiting.filter((task) => !jobs.some((job) => job.kind === "job_done" && job.taskId === task.recordId)), ...[...jobs, ...this.tasks(now)].filter(({ id }) => !told.includes(id.slice(id.indexOf(":") + 1))), ...found, ...await this.damagedLists(now), ...this.agentChanges(now), ...this.forestAsks(), ...this.passwords(now), ...this.outages(now), ...this.pausedChats(), ...this.devicesElsewhere(), ...this.budget(now), ...this.limits(now), ...meetings];
    const unknown = (id: string) => held.has(id) || unchecked.some((kind) => id.startsWith(`proposal:${kind}:`));
    all.push(...this.longJobs(), ...this.newModels(now), ...this.diskSpace(), ...delayedCapture(this.db, now), ...this.brief(now));
    const due = new DueReminders(this.db).look(now);
    all.push(...due.notices.map((notice): Fresh => ({ ...notice, kind: "due" })));
    const seen = this.keepSeen(new Set(all.map(({ id }) => id)), unknown, now);
    return { notices: all.map((notice) => ({ ...notice, seen: seen.has(notice.id) }) as Notice).sort((a, b) => b.at.localeCompare(a.at)), unchecked, ...(due.nextAt && { nextAt: due.nextAt }) };
  }

  /**
   * The seen ones. One is over only when Solum looked and it was not there, and is forgotten long after that. What could not be
   * looked at now says nothing, however long Solum was closed before.
   */
  private keepSeen(there: Set<string>, unknown: (id: string) => boolean, now: Date): Set<string> {
    const { sqlite } = this.db;
    const forgotten = new Date(now.getTime() - FORGET_AFTER_MS).toISOString();
    const seen = new Set<string>();
    for (const row of sqlite.prepare("SELECT id, over_since FROM notices_seen").all()) {
      const id = row.id as string, over = row.over_since as string | null;
      if (there.has(id)) {
        if (over) sqlite.prepare("UPDATE notices_seen SET over_since = NULL WHERE id = ?").run(id);
      } else if (!unknown(id)) {
        if (!over) sqlite.prepare("UPDATE notices_seen SET over_since = ? WHERE id = ?").run(now.toISOString(), id);
        else if (over < forgotten) {
          sqlite.prepare("DELETE FROM notices_seen WHERE id = ?").run(id);
          continue;
        }
      }
      seen.add(id);
    }
    return seen;
  }

  /** Ids that stand for nothing now are left out. */
  async markSeen(ids: readonly string[], now = new Date()): Promise<void> {
    const current = (await this.list(now)).notices.map(({ id }) => id);
    // The Tasks that a stop has cut off are named in its notice. The next stop takes its place, and then they are no news.
    const named = ids.some((id) => id.startsWith("stop:") && current.includes(id)) ? stoppedRuns(this.db.workspaceDir).map((id) => `task:${id}`) : [];
    this.db.transaction(() => {
      const mark = this.db.sqlite.prepare("INSERT OR IGNORE INTO notices_seen (id, seen_at) VALUES (?, ?)");
      for (const id of [...current.filter((id) => ids.includes(id)), ...named]) mark.run(id, now.toISOString());
    });
  }

  /**
   * By the last run of each job that is on, and for one that fails, by all that failed for the same cause. While the scheduler is paused, only the user starts jobs, and sees how they end.
   * `held` are the last runs of jobs that are off or paused. They are no notice now, and not over either.
   * An answer that the user wanted to hear of is there whatever has become of the job since. So is a single run that failed: it is off by then.
   */
  private jobs(now: Date, cutOff: string[]): { notices: Fresh[]; held: Set<string> } {
    const { scheduler } = getSettings(this.db);
    const rows = this.db.sqlite.prepare(
      `SELECT j.id, j.name, j.type, j.enabled, j.owner, j.schedule, r.id AS run, r.finished_at, r.status, r.summary, r.metrics, r.late,
              h.id AS heard_run, h.finished_at AS heard_at, h.status AS heard_status, h.metrics AS heard_metrics FROM scheduler_jobs j
       JOIN scheduler_runs r ON r.rowid = (SELECT MAX(rowid) FROM scheduler_runs WHERE job_id = j.id)
       LEFT JOIN scheduler_runs h ON h.rowid = (SELECT MAX(rowid) FROM scheduler_runs WHERE job_id = j.id AND COALESCE(json_extract(metrics, '$.nothingNew'), 0) = 0)`,
    ).all();
    const held = new Set<string>(), wanted = new OwnJobs(this.db).withNotice();
    const before = (ms: number) => new Date(now.getTime() - ms).toISOString(), told = before(TELL_FOR_MS), since = before(TASK_FOR_MS);
    const lates = new Map<string, Extract<Fresh, { kind: "jobs_late" }>>(), jobs = new Map<string, { job: JobName; state: JobState }>();
    // Without a page to test, the score is 0 and says nothing.
    const mark = scheduler.evalAlertPct, lowScore = (type: string, of: string) => {
      const { cases, [SCORES[type as SchedulerJob["type"]] ?? ""]: score } = JSON.parse(of) as SchedulerRunRecord["metrics"];
      return typeof score === "number" && Number(cases) > 0 && score < mark ? score : undefined;
    };
    let failing = false;
    const notices = rows.flatMap((row): Fresh[] => {
      const job = { id: row.id as string, name: row.name as string, type: row.type as SchedulerJob["type"] };
      const at = row.finished_at as string, run = row.run as string, metrics = JSON.parse(row.metrics as string) as SchedulerRunRecord["metrics"];
      const off = !scheduler.enabled || row.enabled !== 1 && !isOnce(row.schedule as string) || row.owner === "disabled";
      const late = typeof row.late === "string" ? JSON.parse(row.late) as RunLate : undefined;
      const lateId = late?.until ? `late:${late.why}:${late.until}` : `late:${run}`;
      jobs.set(job.id, { job, state: off ? "off" : isOnce(row.schedule as string) ? "once" : "on" });
      failing ||= row.status !== "ok" || lowScore(job.type, row.metrics as string) !== undefined;
      if (off) held.add(lateId);
      // While another job ran, Solum was at work all the time. The history of the run says that, and it is no news.
      // A run cannot be late for a time that is still to come (a clock that was set back, or a caller that passed a later time).
      else if (late && late.why !== "busy" && at >= since && at >= late.due) {
        const { due, missed, ...reason } = late, group = lates.get(lateId) ?? { id: lateId, kind: "jobs_late" as const, at, jobs: [], ...reason };
        group.jobs.push({ ...job, run, due, ...(missed && { missed }) });
        lates.set(lateId, { ...group, at: at > group.at ? at : group.at });
      }
      // A silent run takes no notice away that reached the user before: the notice is of the last run that was not silent, unless the job has ended: then that is told.
      const heard = !metrics.nothingNew || wanted.get(job.id) === "when" ? { run, at, status: row.status as string, metrics }
        : row.heard_run === null ? undefined
        : { run: row.heard_run as string, at: row.heard_at as string, status: row.heard_status as string, metrics: JSON.parse(row.heard_metrics as string) as SchedulerRunRecord["metrics"] };
      if (wanted.has(job.id) && heard && heard.status === "ok" && !(wanted.get(job.id) === "task" && !heard.metrics.taskId)) return heard.at < told ? [] : [{ id: `run:${heard.run}`, kind: "job_done", at: heard.at, run: heard.run, job, ...(heard.metrics.noteId && { noteId: heard.metrics.noteId as string }), ...(heard.metrics.taskId && { taskId: heard.metrics.taskId as string }), ...(wanted.get(job.id) === "when" && { ended: true as const }) }];
      if (off) {
        held.add(`cases:${run}`);
        return [];
      }
      if (row.status === "error") return [];
      // The user has saved these one by one, so each run that fails one is news. A case without an answer has not failed: whether it would is not known.
      const cases = Number(metrics.savedCases ?? 0), failed = cases - Number(metrics.savedPassed ?? 0) - Number(metrics.savedNotRun ?? 0);
      return failed > 0 ? [{ id: `cases:${row.run}`, kind: "case_failed", at, run, job, failed, cases }] : [];
    });
    // Usually nothing fails. Then there is no need to go through all runs.
    if (!failing) return { notices: [...notices, ...lates.values()], held };
    const { found, held: off } = outages(this.db, lowScore, (id) => jobs.get(id)?.state, cutOff), groups = new Map<string, JobOutage[]>();
    for (const id of off) held.add(id);
    for (const outage of found) groups.set(outage.id, [...groups.get(outage.id) ?? [], outage]);
    for (const [id, group] of groups) {
      const [last, ...others] = group.sort((a, b) => b.at.localeCompare(a.at)) as [JobOutage, ...JobOutage[]], { at, last: run, summary, problems, signIn, score } = last, { job } = jobs.get(last.jobId)!;
      notices.push(score !== undefined ? { id, kind: "eval_low", at, run, job, score, mark } : {
        id, kind: "job_failed", at, run, job, summary, since: group.map(({ since }) => since).sort()[0]!, runs: group.reduce((sum, { runs }) => sum + runs, 0),
        ...(others.length && { others: others.map(({ jobId }) => jobs.get(jobId)!.job) }), ...(signIn && { signIn }), ...(problems && { problems }),
      });
    }
    return { notices: [...notices, ...lates.values()], held };
  }

  private longJobs(): Fresh[] {
    if (!this.db.sqlite.prepare("SELECT 1 FROM pragma_table_info('scheduler_open_runs') WHERE name = 'long_at'").get()) return [];
    return this.db.sqlite.prepare("SELECT o.run_id, o.long_at, j.id, j.type, j.name FROM scheduler_open_runs o JOIN scheduler_jobs j ON j.id = o.job_id WHERE o.long_at IS NOT NULL AND o.restored = 0").all()
      .map((row) => ({ id: `long:${row.run_id}`, kind: "job_long", at: row.long_at as string, run: row.run_id as string, job: { id: row.id as string, type: row.type as SchedulerJob["type"], name: row.name as string } }));
  }

  /** That of today alone. By its first run, so a second one on the same day is no news. */
  private brief(now: Date): Fresh[] {
    const row = this.db.sqlite.prepare("SELECT r.finished_at, r.metrics, j.time_zone FROM scheduler_runs r JOIN scheduler_jobs j ON j.id = r.job_id WHERE r.job_type = 'brief' AND r.status = 'ok' AND json_extract(r.metrics, '$.told') > 0 ORDER BY r.rowid DESC LIMIT 1").get();
    if (!row) return [];
    const { day, told } = JSON.parse(row.metrics as string) as { day: string; told: number };
    return day === dayIn((row.time_zone as string) || getSettings(this.db).scheduler.timeZone, now) ? [{ id: `brief:${day}`, kind: "brief", at: row.finished_at as string, day, count: told }] : [];
  }

  /** What a job has put down for the user to start. What they order themselves starts with the order. */
  private proposedTasks(): Extract<Fresh, { kind: "task_waiting" }>[] {
    const { sqlite } = this.db;
    if (!["task_api_starts", "task_admissions"].every((name) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name))) return [];
    // As the start of one asks: nothing begins in safe mode, and only what stays on this computer while nothing may leave it.
    if (isSafeMode(this.db.workspaceDir)) return [];
    return sqlite.prepare(
      `SELECT a.id, a.created_at, r.id AS record_id, r.title FROM task_admissions a JOIN records r ON r.id = a.record_id AND r.type = 'task' AND r.status NOT IN ('done', 'archived')
       WHERE a.submission_id LIKE 'job:%' AND a.state = 'admitted' AND a.plan IS NOT NULL AND a.workspace_key = ? AND (? = 0 OR json_extract(a.plan, '$.localOnly') = 1) AND NOT EXISTS (SELECT 1 FROM task_api_starts s WHERE s.run_id = a.id)`,
    ).all(workspaceKey(this.db), Number(homePolicy(this.db).localOnly)).map((row) => ({ id: `task-waits:${row.id}`, kind: "task_waiting", at: row.created_at as string, recordId: row.record_id as string, title: row.title as string }));
  }

  /** Tasks that Solum ran in the background. One that the user has cancelled is no news, and neither is one that is in the trash. */
  private tasks(now: Date): Fresh[] {
    const { sqlite } = this.db;
    if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'task_api_starts'").get()) return [];
    return sqlite.prepare(
      `SELECT s.*, r.id, r.title,
         EXISTS (SELECT 1 FROM task_dispatch_workers w WHERE w.run_id = s.run_id AND w.state IN ('failed', 'held')) AS failed,
         EXISTS (SELECT 1 FROM task_dispatch_workers w WHERE w.run_id = s.run_id AND w.state = 'succeeded') AS came
       FROM task_api_starts s JOIN task_admissions a ON a.id = s.run_id JOIN records r ON r.id = a.record_id AND r.type = 'task'
       WHERE s.finished_at >= ? AND a.state <> 'cancelled' AND s.state <> 'running'`,
    ).all(new Date(now.getTime() - TASK_FOR_MS).toISOString()).map((row): Fresh => ({
      // One that was run again has ended again, which is news.
      id: `task:${row.run_id}${row.again ? `:${row.again}` : ""}`, kind: "task_ended", at: row.finished_at as string, recordId: row.id as string, title: row.title as string,
      outcome: wasCutOff(row) ? "interrupted" : !row.failed ? "done" : row.came ? "partly" : "failed",
    }));
  }

  /** The last stop that was not a clean one, also when the app has told it: once, and for as long as the user may still look for it. */
  private stop(now: Date): Fresh[] {
    const stop = stopNotice(this.db);
    if (!stop || stop.at < new Date(now.getTime() - TELL_FOR_MS).toISOString()) return [];
    return [{ id: `stop:${stop.id}`, kind: "stopped", at: stop.at, work: stop.work, ...(stop.reason && { reason: stop.reason }) }];
  }

  /**
   * What an agent over MCP wants to change, which ends by itself after a time, and what a stop has left unclear. That is news also to who
   * has seen the question. So is that nobody answered in time, but in one notice for all, because an agent can ask all night. It is new
   * again only when another one has ended.
   */
  private agentChanges(now: Date): Fresh[] {
    const asks = new AgentAsks(this.db, () => now.getTime());
    asks.settle();
    const [last, ...more] = asks.expired(), same = last?.agent && more.every(({ agent }) => agent === last.agent);
    const expired: Fresh[] = last ? [{ id: `agent-ask:${asks.lastExpired()}:expired`, kind: "agent_change", at: new Date(last.until - AGENT_ASK_LIMITS.expiredMs).toISOString(), ...(same && { agent: last.agent }), ...(same && last.known && more.every(({ known }) => known) && { known: true as const }), ...(same && [last, ...more].every(({ way }) => way === "inbox") && { viaInbox: true as const }), tool: last.tool, expired: 1 + more.length }] : [];
    // What an agent of the inbox asks for is over with its token, with the right itself and in an incognito session.
    const waiting = asks.waiting().filter(({ tool, input }) => tool !== CONNECTION_ASK || connectionAskWaits(this.db, input as ConnectionWish, now));
    return [...expired, ...[...waiting, ...asks.unclear()].map(({ id, at, agent, known, way, tool, state }) =>
      ({ id: `agent-ask:${id}${state === "unclear" ? ":unclear" : ""}`, kind: "agent_change", at: new Date(at).toISOString(), ...(agent && { agent }), ...(known && { known }), ...(way === "inbox" && { viaInbox: true as const }), tool, ...(state === "unclear" && { unclear: true as const }) }) satisfies Fresh)];
  }

  /**
   * Agents that may not read the memory and have asked for it, once for each. A yes, a no or a restore ends it. The name
   * proves nothing, unless the agent came in with a token of the inbox.
   */
  private forestAsks(): Fresh[] {
    const asks = new ForestReadGrants(this.db).listPrompts().filter(({ state }) => state === "asked");
    if (!asks.length) return [];
    const { sqlite } = this.db;
    const idsOf = (table: "inbox_agents" | "local_agents") => new Set(sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table) ? sqlite.prepare(`SELECT id FROM ${table}`).all().map(({ id }) => id as string) : []);
    const inbox = idsOf("inbox_agents"), local = idsOf("local_agents");
    // With the time, because one that asks again after its permission has expired is news again.
    return asks.map(({ agentId, agentName, askedAt }) => ({ id: `forest-ask:${agentId}:${askedAt}`, kind: "forest_ask", at: askedAt, agentId, agent: agentName ?? agentId, ...(inbox.has(agentId) ? { viaInbox: true as const } : local.has(agentId) && { onThisComputer: true as const }) }));
  }

  private passwords(now: Date): Fresh[] {
    const trouble = passwordGate(this.db.workspaceDir).trouble(now.getTime());
    return trouble ? [{ id: `passwords:${trouble.id}`, kind: "passwords_locked", at: trouble.at, ...(process.platform === "win32" && { windows: true }) }] : [];
  }

  /** One for each outage. Its id stays over a restart, and goes when the connection works again, is switched off or is removed. */
  private outages(now: Date): Fresh[] {
    return new Outages(this.db, () => now.getTime()).list().map(({ id, kind, ...outage }) => ({ id: `stopped:${id}`, kind: "connection_stopped", at: outage.since, of: kind, ...outage }));
  }

  private devicesElsewhere(): Fresh[] {
    const home = this.db.getSetting<DeviceHome>(DEVICE_HOME_KEY);
    return home?.on && home.away ? [{ id: `devices-elsewhere:${home.away.id}`, kind: "devices_elsewhere", at: home.away.since }] : [];
  }

  /** Once for each pause, and only while the chat is switched on. */
  private pausedChats(): Fresh[] {
    return this.db.sqlite.prepare(
      `SELECT c.channel, c.id, c.chat, max(m.received_at) AS at, (SELECT count(*) FROM channel_connections o WHERE o.channel = c.channel) AS chats
        FROM channel_connections c JOIN channel_messages m ON m.connection = c.id AND m.state = 'halted' WHERE c.enabled = 1 GROUP BY c.id`,
    ).all().map(({ channel, id, chat, chats, at }) => {
      const name = getDefaultChannelAdapters().find((known) => known.id === channel)?.name ?? channel as string;
      // Of more than one chat, the user has to know which.
      return { id: `channel-pause:${id}:${at}`, kind: "channel_paused", at: at as string, name: Number(chats) > 1 ? `${name}: ${(JSON.parse(chat as string) as { name: string }).name}` : name };
    });
  }

  /** Of every memory, because one that the user has switched away from can still have pages that wait. */
  private async proposals(): Promise<{ found: Fresh[]; unchecked: MemorySystemKind[] }> {
    const found: Fresh[] = [], unchecked: MemorySystemKind[] = [], read = this.pages;
    this.pages = new Map();
    for (const kind of this.hub.kinds) {
      // While a connected folder is away, the hub answers with its built-in one, which is another memory.
      const memory = this.hub.unavailableDir(kind) ? undefined : this.hub.getAdapter(kind), proposals = await memory?.listProposals().catch(() => null);
      if (!memory || !proposals) { unchecked.push(kind); continue; }
      for (const proposal of proposals) {
        const { id, path, agent, authorModel, createdAt, status, provenance } = proposal;
        // The user knows of the ones that they wrote themselves.
        if (status !== "pending" || provenance === "user_direct") continue;
        // When its page is another one by now, a proposal does not hold any more. So that is read only once.
        const page = read.get(id) ?? await proposedPage(memory, proposal);
        if (page) this.pages.set(id, page);
        found.push({ id: `proposal:${kind}:${id}`, kind: "proposal", system: kind, at: createdAt, ...page ?? { title: titleOf(path, ""), change: "change" }, ...(agent && { agent }), authorModel });
      }
    }
    return { found, unchecked };
  }

  /** A memory whose list of proposals was damaged. The pages are there, and what waited for a yes is not. */
  private async damagedLists(now: Date): Promise<Fresh[]> {
    const since = new Date(now.getTime() - TELL_FOR_MS).toISOString(), found: Fresh[] = [];
    for (const kind of this.hub.kinds) {
      if (this.hub.unavailableDir(kind)) continue;
      for (const { file, at } of await this.hub.getAdapter(kind).damagedStates?.().catch(() => []) ?? []) {
        if (at >= since) found.push({ id: `memory_list:${kind}:${at}`, kind: "memory_list", system: kind, at, file });
      }
    }
    return found;
  }

  /** Once at the user's warning mark and once at the limit, in each budget period. Another limit is another budget. */
  private budget(now: Date): Fresh[] {
    const { limitUsd, spentUsd, since, warning, usedUp } = budgetStatus(this.db, now);
    if (!warning && !usedUp) return [];
    const last = this.db.sqlite.prepare("SELECT MAX(at) AS at FROM model_usage WHERE cost_usd IS NOT NULL AND at >= ?").get(since)!.at;
    return [{ id: `budget:${since}:${limitUsd}:${usedUp ? "used" : "warning"}`, kind: "budget", at: (last as string | null) ?? since, usedUp, spentUsd, limitUsd }];
  }

  /** Once for each window of a limit. Without a reset time nobody can tell one window from the next, so there is no warning then. */
  private limits(now: Date): Fresh[] {
    const { limitWarnings, limitWarningPct } = getSettings(this.db).models;
    if (!limitWarnings) return [];
    return new LimitLog(this.db).list(now).flatMap(({ model, window, usedPct, reached, resetsAt, at, over, knownAs }): Fresh[] =>
      over || !knownAs || !(reached || (usedPct ?? 0) >= limitWarningPct) ? []
        : [{ id: `limit:${model}:${window ?? ""}:${knownAs}`, kind: "limit", at, model: accountIn(model) ? accountPlace(model, PROGRAM_NAMES[accountIn(model)!.program]) : model, window, usedPct, reached, resetsAt }]);
  }

  /** One at a time. That something has stopped is news also to who knows that there is little room. */
  private diskSpace(): Fresh[] {
    const { low, paused, room } = diskState(this.db), at = paused ?? low;
    return at ? [{ id: paused ? `disk:paused:${paused}` : `disk:low:${low}`, kind: "disk_space", at, paused: paused !== undefined, ...(room && { freeBytes: room.free }) }] : [];
  }

  /** What a check for new models has found and the user has not decided about, by what stands in its file. */
  private newModels(now: Date): Fresh[] {
    const store = readModelUpdatesFile(join(this.db.workspaceDir, MODEL_UPDATES_FILE));
    return foundModels(store, modelUpdatePolicy(getSettings(this.db)), now).map(({ at, models }) => ({ id: `new-models:${at}`, kind: "new_models", at, models }));
  }
}
