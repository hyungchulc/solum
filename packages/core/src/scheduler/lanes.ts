import { totalmem } from "node:os";
import type { OneDb } from "../db/oneDb.js";
import type { LiveWait } from "../activity/liveActivity.js";
import { planQueue, type QueueTaskState } from "./queuePlan.js";
import { needsNoAccount } from "../models/modelsHere.js";
import { STEPS, type PipelineStep, type StepKind } from "./steps.js";
import type { StepState } from "./pipeline.js";
import type { OwnJobs } from "./ownJobs.js";
import { providerOfChoice } from "../models/namedChoices.js";
import { getSettings, isChoosing } from "../settings/settings.js";
import type { SchedulerJob } from "../types.js";

/**
 * What a step works on. The order of the list counts only where two steps meet at one place and one of them changes it. Then the later
 * one waits, because it would read half of something, or both would write the same.
 */
type Place = "captures" | "meetings" | "lines" | "proposals" | "memory" | "forest";
interface Places { reads?: readonly string[]; changes?: readonly string[] }
const PLACES: Partial<Record<StepKind, { reads?: Place[]; changes?: Place[] }>> = {
  // Each of these deletes or rewrites captures or meetings, also those in the trash, with their files.
  old_captures: { changes: ["captures"] },
  old_pictures: { changes: ["captures"] },
  old_sound: { changes: ["meetings"] },
  // A memory puts its own changes one after another, so nobody waits for the earlier versions of pages that it removes.
  old_trash: { changes: ["captures", "meetings"] },
  collect_notes: { reads: ["memory"], changes: ["lines"] },
  leave_out_repeats: { changes: ["lines"] },
  propose_highlights: { reads: ["lines", "memory"], changes: ["proposals"] },
  retrieval_eval: { reads: ["memory"] },
  answer_eval: { reads: ["memory"] },
  // What comes before it in the list is in it, and nothing that comes after it is deleted before it is made.
  backup: { reads: ["captures", "meetings", "proposals"] },
  forest_check: { reads: ["forest"] },
  // Filing reads the days that the daily record has just written, upkeep the pages of both, and all three write the same pages.
  forest_daily: { changes: ["forest"] },
  forest_filing: { changes: ["forest"] },
  forest_upkeep: { changes: ["forest"] },
};

const meet = (one: readonly string[], other: readonly string[]) => one.some((place) => other.includes(place));
/** Whether one of the two changes what the other one reads or changes. Then they never run at the same time. */
const clash = ({ reads = [], changes = [] }: Places, other: Places) => meet(changes, [...other.reads ?? [], ...other.changes ?? []]) || meet(reads, other.changes ?? []);

/** For each step, the earlier ones that it waits for, by their place in the list. A step that is off holds nobody. */
export function waitsFor(steps: readonly PipelineStep[], /** The memory in use is the forest that the passes write in. */ memoryIsForest = false): number[][] {
  const at = steps.map(({ kind, enabled }) => {
    const { reads = [], changes = [] } = enabled && PLACES[kind] || {};
    return { reads, changes: memoryIsForest && changes.includes("forest") ? [...changes, "memory" as const] : changes };
  });
  return at.map((step, index) => at.flatMap((earlier, before) => before < index && clash(earlier, step) ? [before] : []));
}

const GIB = 1024 ** 3;
/** Programs of models that Solum has at work by itself at one time, for Tasks and jobs together. Each can take hundreds of megabytes. */
export const programsAtOnce = (memory = totalmem()): number => (memory < 12 * GIB ? 2 : 4);
/** More of them never run in one night, whatever the computer has. A Task has the same limit for each provider. */
const NIGHT_PROGRAMS = 2;
/** With room for more, all jobs together leave one place to the Tasks. */
const jobPlaces = (programs: number) => Math.max(NIGHT_PROGRAMS, programs - 1);
/** So many requests go to one program at one time. A model on this computer needs the most memory, so there is one of those. */
export const placesOf = (program: string) => (program === OLLAMA ? 1 : 2);
/** Work of Solum itself has places of its own, so no model that takes long holds it up. */
const OWN_WORK = 4;
const OLLAMA = "ollama";

/** Which program a model is of. Undefined while nobody knows, as when Solum chooses: such a one counts for the computer and for no program. */
const programOf = (modelId: string): string | undefined => {
  if (isChoosing(modelId)) return undefined;
  // Apple's model is on this computer too, and shares the one place there.
  if (needsNoAccount(modelId)) return OLLAMA;
  const provider = providerOfChoice(modelId);
  return provider === OLLAMA || provider.startsWith(OLLAMA + "/") ? OLLAMA : provider;
};
const asksModel = (kind: string) => Object.hasOwn(STEPS, kind) && STEPS[kind as StepKind].model !== "none";
const programOfStep = ({ prompt, pass }: PipelineStep) => (prompt?.onDevice ? OLLAMA : programOf(prompt?.modelId ?? pass?.modelId ?? "auto"));
const isLocal = (step: PipelineStep) => !!step.prompt && programOfStep(step) === OLLAMA;
const has = ({ sqlite }: OneDb, table: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);

type JobName = Pick<SchedulerJob, "id" | "type" | "name">;
/** A piece of a run that is not over: a step of a job with steps, or a job without. */
interface OpenWork { runId: string; job: JobName; kind: string; running: boolean; step?: PipelineStep }
/** Of all jobs, in this process or another. One of the user has a single step, and that has its place from the start. */
function openWork(db: OneDb, except?: string): OpenWork[] {
  if (!has(db, "scheduler_open_runs")) return [];
  return db.sqlite.prepare(`SELECT o.run_id, j.id, j.type, j.name, s.step, s.state FROM scheduler_open_runs o JOIN scheduler_jobs j ON j.id = o.job_id
    LEFT JOIN scheduler_run_steps s ON s.run_id = o.run_id AND s.state IN ('waiting', 'running')
    WHERE s.step IS NOT NULL OR NOT EXISTS (SELECT 1 FROM scheduler_run_steps a WHERE a.run_id = o.run_id) ORDER BY o.rowid, s.position`).all().flatMap((row): OpenWork[] => {
    if (row.run_id === except) return [];
    const step = row.step === null ? undefined : JSON.parse(row.step as string) as PipelineStep;
    return [{ runId: row.run_id as string, job: { id: row.id as string, type: row.type as SchedulerJob["type"], name: row.name as string }, kind: step?.kind ?? row.type as string, running: !step || row.state === "running" || row.type === "own", ...(step && { step }) }];
  });
}
export interface Limits { programs?: number; now?: number; /** The models that answer the user in a chat now. They wait for nobody here, and what begins by itself leaves them their place. */ chats?: readonly string[] }
/** A model that somebody has at work. */
interface AtWork { program?: string }
/** A brief asks one only when the user has picked it. */
const hasModel = (db: OneDb, kind: string) => asksModel(kind) || kind === "brief" && !!getSettings(db).scheduler.briefModel;
const modelsOf = (db: OneDb, open: readonly OpenWork[]): AtWork[] => open.filter(({ running, kind }) => running && hasModel(db, kind)).map(({ step }) => ({ program: step && programOfStep(step) }));

/** Workers of Tasks that have a model at work now, but for those of one run. */
function taskWork(db: OneDb, now: number, except = ""): AtWork[] {
  if (!has(db, "task_dispatch_workers")) return [];
  return db.sqlite.prepare(`SELECT (SELECT json_extract(p.value, '$.destination.model') FROM task_admissions a, json_each(a.plan, '$.workers') p WHERE a.id = w.run_id AND json_extract(p.value, '$.id') = w.worker_id) AS model
    FROM task_dispatch_workers w WHERE w.state IN ('claimed', 'sending') AND w.lease_until > ? AND w.run_id <> ?`).all(now, except).map(({ model }) => ({ program: typeof model === "string" ? programOf(model) : undefined }));
}
const count = (all: readonly AtWork[], program: string) => all.filter((one) => one.program === program).length;

export const taskLane = (modelId: string): string => programOf(modelId) ?? "auto";
/**
 * How many workers of one run may be at work now, with those that are, for the computer and for each program. The user has started it and
 * waits for it, so jobs leave one place to the Tasks, also when that is one more than the limit for a moment. Between Tasks it is exact.
 */
export function taskPlaces(db: OneDb, runId: string, models: readonly string[], most: number, { programs = programsAtOnce(), now = Date.now(), chats = [] }: Limits = {}): { concurrent: number; lanes: Record<string, number> } {
  const others = taskWork(db, now, runId), jobs = modelsOf(db, openWork(db));
  const total = Math.max(Number(!others.length), programs - jobs.length - chats.length - others.length);
  return { concurrent: Math.min(most, total), lanes: Object.fromEntries(models.map((model) => {
    const lane = taskLane(model), theirs = count(others, lane);
    // Two models of this computer never begin beside each other, whoever has the first.
    return [lane, Math.max(lane === OLLAMA ? 0 : Number(!theirs), placesOf(lane) - count(jobs, lane) - theirs)];
  })) };
}

/** What a job without steps, or one of the user, works on. A plugin may do anything with what is its own, and one messenger chat gets one answer after another. */
function placesOfJob({ id, type }: JobName, own: OwnJobs): Places {
  if (type === "app_plugin") return { changes: [`plugin:${id.split(":")[1]}`] };
  const chat = type === "own" ? own.get(id)?.result.chat : undefined;
  return chat ? { changes: [`chat:${chat}`] } : placesOfKind(type);
}
/** Seen from another run, a pass in a forest changes the memory in use too, which usually is that forest. */
const placesOfKind = (kind: string): Places => { const places = PLACES[kind as StepKind]; return places?.changes?.includes("forest") ? { changes: ["forest", "memory"] } : places ?? {}; };

/** A job that works on the same as this one, one of them changing it. `soon`: also one that a run which has begun still has before it. */
export function inTheWay(db: OneDb, job: JobName, own: OwnJobs, soon = true): JobName | undefined {
  const places = placesOfJob(job, own), isStep = (work: OpenWork) => work.step && work.job.type !== "own";
  return openWork(db).find((work) => work.job.id !== job.id && (clash(places, isStep(work) ? placesOfKind(work.kind) : placesOfJob(work.job, own)) && (work.running || soon) || isStep(work) && work.running && work.kind === job.type))?.job;
}

/** Why a job without steps, or one of the user, may not begin by itself now. One with steps begins, and its steps wait. */
export function jobWait(db: OneDb, job: JobName, own: OwnJobs, { programs = programsAtOnce(), now = Date.now(), chats = [] }: Limits = {}): LiveWait | undefined {
  const other = inTheWay(db, job, own);
  if (other) return { why: "job", job: other };
  const open = openWork(db), jobs = modelsOf(db, open), mine = job.type === "own" ? own.get(job.id) : undefined;
  // One that puts down a Task asks nobody.
  if (mine ? mine.result.task : !hasModel(db, job.type)) return open.filter(({ running, kind }) => running && !hasModel(db, kind)).length >= OWN_WORK ? { why: "room", most: OWN_WORK } : undefined;
  const others = [...jobs, ...taskWork(db, now), ...chats.map((id) => ({ program: programOf(id) }))], program = mine && (mine.onDevice ? OLLAMA : programOf(mine.modelId));
  if (jobs.length >= jobPlaces(programs)) return { why: "room", most: jobPlaces(programs) };
  if (others.length >= programs) return { why: "room", most: programs };
  return program && count(others, program) >= placesOf(program) ? { why: "room", most: placesOf(program) } : undefined;
}

export interface PlannedStep { step: PipelineStep; state: StepState; waitsFor: readonly number[] }
export interface StepPlan { /** May begin now. */ ready: number[]; /** Will never begin, because one that it needs failed and that one says so. */ held: number[]; waits: Map<number, LiveWait> }

/** What the steps of a run may do now, by the rules that the workers of a Task go by, and why the others wait. */
export function planSteps(db: OneDb, steps: readonly PlannedStep[], { programs = programsAtOnce(), now = Date.now(), chats = [], runId }: Limits & { runId?: string } = {}): StepPlan {
  const open = openWork(db, runId).filter(({ running }) => running), jobs = modelsOf(db, open), others = [...jobs, ...taskWork(db, now), ...chats.map((id) => ({ program: programOf(id) }))];
  const locals = Math.max(0, 1 - count(others, OLLAMA)), local = steps.some(({ step, state }) => isLocal(step) && (state === "running" || state === "waiting" && locals > 0));
  const total = Math.max(0, Math.min(programs - others.length, jobPlaces(programs) - jobs.length));
  // The one of this computer counts as a program.
  const lanes = { own: OWN_WORK, model: Math.max(0, Math.min(NIGHT_PROGRAMS, total - Number(local))), local: Math.min(locals, total) };
  // For what deletes after it, a backup that was left out is as good as one that failed.
  const failed = ({ step, state }: PlannedStep) => state === "error" || state === "skipped" && step.kind === "backup";
  const stateOf = (item: PlannedStep): QueueTaskState => { const { step, state } = item; return state === "waiting" ? "queued" : state === "running" ? "running" : state === "not_run" || state === "stopped" || state === "interrupted" || failed(item) && step.onFailure === "stop" ? "failed" : "succeeded"; };
  // One that only reads or copies waits for the end of another, whatever that end was. A failed cleanup is no reason to have no backup.
  const needs = ({ step: { kind }, waitsFor: earlier }: PlannedStep) => PLACES[kind]?.changes ? earlier : earlier.filter((index) => ["waiting", "running"].includes(steps[index]!.state));
  // A job on a schedule of its own can be at the same place. The other one has begun, so this one waits for it.
  // It waits for one that does the same too, and does its own after that: nobody knows yet how the other one ends, and a cleanup can go by this one.
  const blocked = steps.map(({ step }) => open.find(({ kind }) => clash(placesOfKind(step.kind), placesOfKind(kind)) || STEPS[step.kind].job === kind)?.job);
  const laneOf = (step: PipelineStep) => isLocal(step) ? "local" : asksModel(step.kind) ? "model" : "own";
  const began = steps.filter(({ state }) => state === "running").map(({ step }) => step);
  const isFull = (step: PipelineStep) => {
    const program = laneOf(step) === "model" ? programOfStep(step) : undefined;
    return program !== undefined && count(others, program) + began.filter((other) => laneOf(other) === "model" && programOfStep(other) === program).length >= placesOf(program);
  };
  const plan = planQueue(steps.map((item, index) => ({
    // A lane that is not there lets nobody begin.
    id: String(index), state: stateOf(item), dependsOn: needs(item).map(String), lane: item.state === "waiting" && (blocked[index] || isFull(item.step)) ? "held" : laneOf(item.step),
  })), { concurrent: OWN_WORK + lanes.model + lanes.local, lanes });
  const waits = new Map<number, LiveWait>(), held: number[] = [], ready: number[] = [];
  const room = (step: PipelineStep): LiveWait => ({ why: "room", most: laneOf(step) === "own" ? OWN_WORK : laneOf(step) === "local" && total ? 1 : isFull(step) || lanes.model === NIGHT_PROGRAMS ? NIGHT_PROGRAMS : programs });
  for (const wait of plan.waiting) {
    const index = Number(wait.id), { step } = steps[index]!, other = blocked[index];
    if (wait.reason === "dependency_failed") held.push(index);
    else if ("waitingFor" in wait) waits.set(index, { why: "after", names: wait.waitingFor.map((id) => { const { kind, prompt } = steps[Number(id)]!.step; return prompt?.name ?? STEPS[kind].title; }) });
    else if (other) waits.set(index, { why: "job", job: other });
    else waits.set(index, room(step));
  }
  for (const index of plan.candidates.map(Number)) {
    const { step } = steps[index]!;
    // Two that become ready together can be of one program that has a single place left.
    if (isFull(step)) waits.set(index, room(step));
    else { ready.push(index); began.push(step); }
  }
  return { ready, held, waits };
}

const waiting = new Set<() => void>();
/** Something is over, so whoever waits for a place looks again. */
export function roomFreed(): void { for (const look of [...waiting]) look(); }
/** Until something of this process is over. Another program on this workspace tells nobody, so it is a second at most. */
export const untilRoom = (most = 1000): Promise<void> => new Promise((resolve) => {
  const look = () => { clearTimeout(timer); waiting.delete(look); resolve(); }, timer = setTimeout(look, most);
  waiting.add(look);
});
