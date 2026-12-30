import { createHash, randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { isOnce, nextSlot, parseCron, parseOnce } from "./cron.js";
import { readPrompt, type PipelineStep, type PromptSettings } from "./steps.js";

/** What a job of the user is: a prompt at set times. All of it is on the card that they say yes to. */
export interface OwnJobSettings extends PromptSettings {
  /** A cron schedule, or a single time such as "@once 2026-12-31T08:00". */
  schedule: string;
  /** An IANA zone such as Europe/Stockholm, or empty to follow the schedule of Solum, which is in the zone of this computer unless set. */
  timeZone: string;
  /** What goes to the model with the prompt. It only reads. */
  reads: { records: boolean; memory: boolean };
  /** Where the answer goes. It always stays with the run too. */
  result: { note: boolean; notice: boolean };
}

export interface OwnJob extends OwnJobSettings {
  id: string;
  /** Goes up with every change. A change names the one that it was made for. */
  version: number;
  /** The proposal in the conversation that it came from. */
  proposalId?: string;
}

/** What the user says yes to, read back by the one who will run it. */
export interface OwnJobPreview {
  job: OwnJobSettings;
  /** The zone of the times. Never empty. */
  zoneName: string;
  /** Whether that is the job's own one, that of the schedule of Solum, or that of this computer. */
  timeZoneSource: "job" | "shared" | "computer";
  /** False while the schedule is paused, or in safe mode or incognito. The times are those of when it is not. */
  active: boolean;
  nextRuns: string[];
  /** Stands for exactly this: the job, the zone and the times. It comes back with the yes. */
  yes: string;
}

/** A schedule runs a model each time, so it has the same gap as a job that waits for a change. */
const GAP_MINUTES = 15;
export const MAX_OWN_JOBS = 50;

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

/** The schedule of a job of the user: at most every 15 minutes, or once. Not for a change of the memory. */
function checkOwnSchedule(schedule: string): void {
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

/** As it came from outside. Only what is known gets in, so that what is shown is all there is. `readZone` throws for a zone that this computer does not know. */
export function readOwnJob(value: unknown, readZone: (timeZone: string) => string): OwnJobSettings {
  const { schedule, timeZone = "", reads, result } = (value ?? {}) as Record<string, unknown>;
  const { name, prompt, modelId, onDevice } = readPrompt(value);
  if (typeof schedule !== "string" || typeof timeZone !== "string") throw new TypeError("A job needs a schedule.");
  checkOwnSchedule(schedule.trim());
  const { records, memory } = flags(reads, "records", "memory"), { note, notice } = flags(result, "note", "notice");
  if (!note && !notice) throw told(TypeError, "Choose a note or a notice for the answer.");
  return { name, prompt, modelId, onDevice, schedule: schedule.trim(), timeZone: readZone(timeZone), reads: { records: records!, memory: memory! }, result: { note: note!, notice: notice! } };
}

/** The next times, whether or not the schedule is paused now. Throws when there is none. */
export function nextTimes(schedule: string, from: Date, timeZone: string, count: number): string[] {
  const times: string[] = [];
  for (let after: Date | null = from; times.length < count && (after = nextSlot(schedule, after, timeZone));) times.push(after.toISOString());
  if (!times.length) throw told(TypeError, "That time is over or never comes. Choose another one.");
  return times;
}

export const yesTo = (job: OwnJobSettings, zoneName: string, nextRuns: string[]) => createHash("sha256").update(JSON.stringify([job, zoneName, nextRuns])).digest("hex");

/** The part of a job of the user that no other job has. Its name, schedule and zone are with all jobs. */
export class OwnJobs {
  constructor(private readonly db: OneDb) { db.sqlite.exec(SCHEMA); }

  list(): OwnJob[] {
    return this.db.sqlite.prepare("SELECT o.*, j.name, j.schedule, j.time_zone FROM scheduler_own_jobs o JOIN scheduler_jobs j ON j.id = o.job_id WHERE j.type = 'own' ORDER BY j.rowid").all().map((row) => ({
      id: row.job_id as string, version: row.version as number, name: row.name as string, prompt: row.prompt as string, modelId: row.model_id as string, onDevice: row.on_device === 1,
      schedule: row.schedule as string, timeZone: row.time_zone as string, reads: { records: row.reads_records === 1, memory: row.reads_memory === 1 },
      result: { note: row.to_note === 1, notice: row.to_notice === 1 }, ...(row.proposal_id !== null && { proposalId: row.proposal_id as string }),
    }));
  }
  /** Those whose answer the user wants to hear of. */
  withNotice(): Set<string> { return new Set(this.db.sqlite.prepare("SELECT job_id FROM scheduler_own_jobs WHERE to_notice = 1").all().map((row) => row.job_id as string)); }
  get(id: string): OwnJob | undefined { return this.list().find((job) => job.id === id); }
  ofProposal(proposalId: string): OwnJob | undefined { return this.list().find((job) => job.proposalId === proposalId); }

  /** The caller has saved the job itself in the same transaction. */
  write(id: string, version: number, { prompt, modelId, onDevice, reads, result }: OwnJobSettings, proposalId?: string): void {
    const bit = (on: boolean) => (on ? 1 : 0);
    this.db.sqlite.prepare(`INSERT INTO scheduler_own_jobs (job_id, version, prompt, model_id, on_device, reads_records, reads_memory, to_note, to_notice, proposal_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (job_id) DO UPDATE SET version = excluded.version, prompt = excluded.prompt, model_id = excluded.model_id, on_device = excluded.on_device,
        reads_records = excluded.reads_records, reads_memory = excluded.reads_memory, to_note = excluded.to_note, to_notice = excluded.to_notice`)
      .run(id, version, prompt, modelId, bit(onDevice), bit(reads.records), bit(reads.memory), bit(result.note), bit(result.notice), proposalId ?? null);
  }

  /** With its history, which has the prompt and every answer. The notes that it has made stay. The caller holds the transaction. */
  remove(id: string): void {
    for (const statement of ["DELETE FROM scheduler_run_steps WHERE job_id = ?", "DELETE FROM scheduler_runs WHERE job_id = ?", "DELETE FROM scheduler_jobs WHERE id = ?"]) this.db.sqlite.prepare(statement).run(id);
  }
}

/** Its run is one step, so that it is written down when it begins, can be stopped, and shows the prompt, the model and the answer like any other. */
export const stepOf = ({ name, prompt, modelId, onDevice }: OwnJobSettings): PipelineStep => ({ id: "prompt", kind: "prompt", enabled: true, onFailure: "stop", prompt: { name, prompt, modelId, onDevice } });
export const newOwnId = () => `own-${randomUUID()}`;
