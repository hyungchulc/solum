import { createHash, randomUUID } from "node:crypto";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { isOnce, nextSlot, parseCron, parseOnce } from "./cron.js";
import { DAY_MINUTES, isOwnEvent } from "./ownEvents.js";
import { readPrompt, type PipelineStep, type PromptSettings } from "./steps.js";

/** What a job of the user is: a prompt at set times, or when something happens. All of it is on the card that they say yes to. */
export interface OwnJobSettings extends PromptSettings {
  /** A cron schedule, a single time such as "@once 2026-12-31T08:00", or one of `OWN_EVENTS`. */
  schedule: string;
  /** An IANA zone such as Europe/Stockholm, or empty to follow the schedule of Solum, which is in the zone of this computer unless set. */
  timeZone: string;
  /** What goes to the model with the prompt. It only reads. */
  reads: { records: boolean; memory: boolean };
  /**
   * Where the answer goes. It always stays with the run too. `chat` is the connection of a messenger chat, so one that is connected anew
   * is another one. With `task`, no model is asked: each run puts down a Task with the prompt, and that waits for the user.
   */
  result: { note: boolean; notice: boolean; chat?: string; task?: true };
  /** A watch of something that changes: a run asks whether there is anything new and may stay silent with "NEW: no". A job without it tells every time. */
  watch?: boolean;
  /** Of an event: which ones, by a word in their title, or all of them when it is empty. And how long after a run nothing starts the next one. */
  event?: { about: string; everyMinutes: number };
  /** When it ends by itself: after this day, after so many answers, or when the model says that this has come true. */
  stop?: { until?: string; runs?: number; when?: string };
}

/** Why a job is off without the user having switched it off. */
export type OwnJobEnd = "until" | "runs" | "when";

/** One messenger chat that the user has connected. */
export interface OwnJobChat {
  id: string;
  messenger: string;
  name: string;
  /** Everybody who reads there. */
  people: string[];
  on: boolean;
}

export interface OwnJob extends OwnJobSettings {
  id: string;
  /** Goes up with every change. A change names the one that it was made for. */
  version: number;
  /** The proposal in the conversation that it came from. */
  proposalId?: string;
  /** How many answers count against `stop.runs`. */
  answers?: number;
  ended?: OwnJobEnd;
  /** A watch that has stayed silent: how many runs it had since yesterday, when every one of them found nothing new. Shown by the list of jobs, never saved. */
  silentRuns?: number;
}

/** A job as the conversation proposes it. With `pickChat`, the user wants the answer in a messenger, and still has to say in which chat. */
export interface JobDraft { job: OwnJobSettings; pickChat?: true }

/** What the user says yes to, read back by the one who will run it. */
export interface OwnJobPreview {
  job: OwnJobSettings;
  /** The zone of the times. Never empty. */
  zoneName: string;
  /** Whether that is the job's own one, that of the schedule of Solum, or that of this computer. */
  timeZoneSource: "job" | "shared" | "computer";
  /** False while the schedule is paused, or in safe mode or incognito. The times are those of when it is not. */
  active: boolean;
  /** Of an event, only what is known now: it can move, and more can come. None for an event that nobody knows ahead. */
  nextRuns: string[];
  /** Where the answer is sent. */
  chat?: Omit<OwnJobChat, "on">;
  /** Stands for exactly this: the job, the zone, the times of a schedule, and who reads in the chat. It comes back with the yes. */
  yes: string;
}

/** A schedule runs a model each time, so it has the same gap as a job that waits for a change. */
const GAP_MINUTES = 15;
export const MAX_OWN_JOBS = 50;
const MOST_ABOUT = 100, MOST_WHEN = 300, MOST_RUNS = 1000;
/** What a worker of a Task gets is no longer than this. */
export const MOST_TASK_PROMPT = 8000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS scheduler_own_jobs (
  job_id TEXT PRIMARY KEY REFERENCES scheduler_jobs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  model_id TEXT NOT NULL,
  on_device INTEGER NOT NULL,
  reads_records INTEGER NOT NULL,
  reads_memory INTEGER NOT NULL,
  to_note INTEGER NOT NULL,
  to_notice INTEGER NOT NULL,
  -- So that one yes in the conversation makes one job, also from two windows.
  proposal_id TEXT UNIQUE
);
`;

/** The schedule of a job of the user: at most every 15 minutes, or once. Not `ON_MEMORY_CHANGE`, which says nothing of pages. */
function checkOwnSchedule(schedule: string): void {
  if (isOwnEvent(schedule)) return;
  if (isOnce(schedule)) return void parseOnce(schedule);
  const { minutes, hours } = parseCron(schedule), sorted = [...minutes].sort((a, b) => a - b);
  const next = [...sorted.slice(1), ...(hours.length > 1 ? [sorted[0]! + 60] : [])];
  if (next.some((minute, index) => minute - sorted[index]! < GAP_MINUTES)) throw told(TypeError, "Your own job can run at most once every {count} minutes.", { count: GAP_MINUTES });
}

const flags = (value: unknown, ...names: string[]) => {
  const all = (value ?? {}) as Record<string, unknown>;
  if (names.some((name) => typeof all[name] !== "boolean")) throw new TypeError(`Say true or false for ${names.join(" and ")}.`);
  return all as Record<string, boolean>;
};

const words = (value: unknown, max: number, what: string) => {
  if (typeof value !== "string" || value.length > max || /[\0\r\n]/.test(value)) throw new TypeError(`${what} must be one line of at most ${max} characters.`);
  return value.trim();
};
const whole = (value: unknown, min: number, max: number, what: string) => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new TypeError(`${what} must be a whole number from ${min} to ${max}.`);
  return value;
};

function readStop(value: unknown): OwnJobSettings["stop"] {
  const { until, runs, when } = (value ?? {}) as Record<string, unknown>;
  if (until !== undefined) parseOnce(`@once ${String(until)}T00:00`);
  const stop = { ...(until !== undefined && { until: until as string }), ...(runs !== undefined && { runs: whole(runs, 1, MOST_RUNS, "The number of answers") }), ...(when !== undefined && words(when, MOST_WHEN, "The condition") && { when: words(when, MOST_WHEN, "The condition") }) };
  return Object.keys(stop).length ? stop : undefined;
}

/** As it came from outside. Only what is known gets in, so that what is shown is all there is. `readZone` throws for a zone that this computer does not know. */
export function readOwnJob(value: unknown, readZone: (timeZone: string) => string): OwnJobSettings {
  const { schedule: given, timeZone = "", reads, result, event, stop: end, watch } = (value ?? {}) as Record<string, unknown>;
  const { name, prompt, modelId, onDevice } = readPrompt(value);
  if (typeof given !== "string" || typeof timeZone !== "string") throw new TypeError("A job needs a schedule.");
  const schedule = given.trim();
  checkOwnSchedule(schedule);
  const { records, memory } = flags(reads, "records", "memory"), { note, notice } = flags(result, "note", "notice"), { chat, task } = result as Record<string, unknown>;
  if (chat !== undefined && (typeof chat !== "string" || !chat) || task !== undefined && task !== true) throw new TypeError("chat must name a connected chat, and task must be true.");
  if (watch !== undefined && typeof watch !== "boolean") throw new TypeError("watch must be true or false.");
  if (!note && !notice && !chat && !task) throw told(TypeError, "Choose where the answer goes.");
  const { about = "", everyMinutes = GAP_MINUTES } = (event ?? {}) as Record<string, unknown>, stop = readStop(end);
  if (isOnce(schedule) && stop) throw new TypeError("A single time ends by itself.");
  if (task) {
    // It asks no model and reads nothing, so nothing may be shown that it would not do.
    if (note || notice || chat || records || memory || stop?.when) throw told(TypeError, "A job that puts down a Task reads nothing, asks no model and has no answer. Leave the other places, what it reads and the condition out.");
    if (onDevice) throw told(TypeError, "A Task runs with Claude or Codex, not on this computer alone.");
    if (prompt.length > MOST_TASK_PROMPT) throw told(TypeError, "The prompt of a Task can have {count} characters at most.", { count: MOST_TASK_PROMPT });
  }
  return {
    name, prompt, modelId, onDevice, schedule, timeZone: readZone(timeZone), reads: { records: records!, memory: memory! },
    result: { note: note!, notice: notice!, ...(chat !== undefined && { chat: chat as string }), ...(task === true && { task }) },
    ...(isOwnEvent(schedule) && { event: { about: words(about, MOST_ABOUT, "The word in the title"), everyMinutes: whole(everyMinutes, GAP_MINUTES, DAY_MINUTES, "The pause") } }),
    ...(watch === true && !task && { watch: true }),
    ...(stop && { stop }),
  };
}

/** The end of its last day, by the clock of its zone. */
export function endOf({ stop }: Pick<OwnJobSettings, "stop">, timeZone: string): Date | undefined {
  return stop?.until ? new Date(nextSlot(`@once ${stop.until}T23:59`, new Date(0), timeZone)!.getTime() + 60_000) : undefined;
}

/** The next times, whether or not the schedule is paused now. Throws when there is none. */
export function nextTimes(schedule: string, from: Date, timeZone: string, count: number, end?: Date): string[] {
  const times: string[] = [];
  for (let after: Date | null = from; times.length < count && (after = nextSlot(schedule, after, timeZone)) && !(end && after >= end);) times.push(after.toISOString());
  if (!times.length) throw told(TypeError, "That time is over or never comes. Choose another one.");
  return times;
}

export const yesTo = (job: OwnJobSettings, zoneName: string, nextRuns: string[], chat?: OwnJobPreview["chat"]) => createHash("sha256").update(JSON.stringify([job, zoneName, nextRuns, ...(chat ? [chat] : [])])).digest("hex");

/** What a job has beyond the first version of these jobs, in one column. */
type More = Pick<OwnJobSettings, "event" | "stop" | "watch"> & Pick<OwnJobSettings["result"], "chat" | "task">;

/** The part of a job of the user that no other job has. Its name, schedule and zone are with all jobs. */
export class OwnJobs {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
    addColumn(db, "scheduler_own_jobs", "more", "TEXT");
    addColumn(db, "scheduler_own_jobs", "answers", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "scheduler_own_jobs", "ended", "TEXT");
  }

  list(): OwnJob[] {
    return this.db.sqlite.prepare("SELECT o.*, j.name, j.schedule, j.time_zone FROM scheduler_own_jobs o JOIN scheduler_jobs j ON j.id = o.job_id WHERE j.type = 'own' ORDER BY j.rowid").all().map((row) => { const { event, stop, watch, chat, task } = JSON.parse(row.more as string ?? "{}") as More; return {
      id: row.job_id as string, version: row.version as number, name: row.name as string, prompt: row.prompt as string, modelId: row.model_id as string, onDevice: row.on_device === 1,
      schedule: row.schedule as string, timeZone: row.time_zone as string, reads: { records: row.reads_records === 1, memory: row.reads_memory === 1 },
      result: { note: row.to_note === 1, notice: row.to_notice === 1, ...(chat && { chat }), ...(task && { task }) }, ...(watch && { watch: true }), ...(event && { event }), ...(stop && { stop }),
      ...(row.proposal_id !== null && { proposalId: row.proposal_id as string }), ...(row.answers !== 0 && { answers: row.answers as number }), ...(row.ended !== null && { ended: row.ended as OwnJobEnd }),
    }; });
  }
  /** Those of which the user has to hear after a run that worked, and why: they want the answer, a Task waits for them, or a model has ended it. */
  withNotice(): Map<string, "answer" | "task" | "when"> {
    return new Map(this.list().flatMap(({ id, result, ended }) => {
      const why = ended === "when" ? "when" as const : result.task ? "task" as const : result.notice && "answer" as const;
      return why ? [[id, why] as const] : [];
    }));
  }
  get(id: string): OwnJob | undefined { return this.list().find((job) => job.id === id); }
  ofProposal(proposalId: string): OwnJob | undefined { return this.list().find((job) => job.proposalId === proposalId); }

  /** The caller has saved the job itself in the same transaction. Its answers count anew. */
  write(id: string, version: number, { prompt, modelId, onDevice, reads, result: { chat, task, ...result }, event, stop, watch }: OwnJobSettings, proposalId?: string): void {
    const bit = (on: boolean) => (on ? 1 : 0), more: More = { event, stop, watch, chat, task };
    this.db.sqlite.prepare(`INSERT INTO scheduler_own_jobs (job_id, version, prompt, model_id, on_device, reads_records, reads_memory, to_note, to_notice, proposal_id, more) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (job_id) DO UPDATE SET version = excluded.version, prompt = excluded.prompt, model_id = excluded.model_id, on_device = excluded.on_device,
        reads_records = excluded.reads_records, reads_memory = excluded.reads_memory, to_note = excluded.to_note, to_notice = excluded.to_notice,
        more = excluded.more, answers = 0, ended = NULL`)
      .run(id, version, prompt, modelId, bit(onDevice), bit(reads.records), bit(reads.memory), bit(result.note), bit(result.notice), proposalId ?? null, JSON.stringify(more));
  }

  /** Off, and with the reason. The user can switch it on again, but for one that would end at once. */
  end(id: string, why: OwnJobEnd): void {
    this.db.sqlite.prepare("UPDATE scheduler_own_jobs SET ended = ? WHERE job_id = ?").run(why, id);
    this.db.sqlite.prepare("UPDATE scheduler_jobs SET enabled = 0 WHERE id = ?").run(id);
  }
  goesOn(id: string): void { this.db.sqlite.prepare("UPDATE scheduler_own_jobs SET ended = NULL WHERE job_id = ?").run(id); }
  /** One more answer of a run that began by itself. `over` says that the condition of the user has come true. The caller holds the transaction. */
  answered({ id, stop }: OwnJob, over: boolean): OwnJobEnd | undefined {
    const { answers } = this.db.sqlite.prepare("UPDATE scheduler_own_jobs SET answers = answers + 1 WHERE job_id = ? RETURNING answers").get(id) as { answers: number };
    const why = over ? "when" : stop?.runs && answers >= stop.runs ? "runs" : undefined;
    if (why) this.end(id, why);
    return why;
  }

  /** With its history, which has the prompt and every answer. The notes that it has made stay. The caller holds the transaction. */
  remove(id: string): void {
    for (const statement of ["DELETE FROM scheduler_run_steps WHERE job_id = ?", "DELETE FROM scheduler_runs WHERE job_id = ?", "DELETE FROM scheduler_jobs WHERE id = ?"]) this.db.sqlite.prepare(statement).run(id);
  }
}

/** Its run is one step, so that it is written down when it begins, can be stopped, and shows the prompt, the model and the answer like any other. */
export const stepOf = ({ name, prompt, modelId, onDevice }: OwnJobSettings): PipelineStep => ({ id: "prompt", kind: "prompt", enabled: true, onFailure: "stop", prompt: { name, prompt, modelId, onDevice } });
export const newOwnId = () => `own-${randomUUID()}`;
