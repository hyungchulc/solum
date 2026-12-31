import { totalmem } from "node:os";
import type { OneDb } from "../db/oneDb.js";
import type { LiveWait } from "../activity/liveActivity.js";
import { planQueue, type QueueTaskState } from "./queuePlan.js";
import { needsNoAccount } from "../models/modelsHere.js";
import { STEPS, type PipelineStep, type StepKind } from "./steps.js";
import type { StepState } from "./pipeline.js";

/**
 * What a step works on. The order of the list counts only where two steps meet at one place and one of them changes it. Then the later
 * one waits, because it would read half of something, or both would write the same.
 */
type Place = "captures" | "meetings" | "lines" | "proposals" | "memory" | "forest";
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

/** For each step, the earlier ones that it waits for, by their place in the list. A step that is off holds nobody. */
export function waitsFor(steps: readonly PipelineStep[], /** The memory in use is the forest that the passes write in. */ memoryIsForest = false): number[][] {
  const at = steps.map(({ kind, enabled }) => {
    const { reads = [], changes = [] } = enabled && PLACES[kind] || {};
    return { reads, changes: memoryIsForest && changes.includes("forest") ? [...changes, "memory" as const] : changes };
  });
  const meet = (one: readonly Place[], other: readonly Place[]) => one.some((place) => other.includes(place));
  return at.map(({ reads, changes }, index) => at.flatMap((earlier, before) => before < index && (meet(earlier.changes, [...reads, ...changes]) || meet(earlier.reads, changes)) ? [before] : []));
}

const GIB = 1024 ** 3;
/** Programs of models that Solum has at work by itself at one time, for Tasks and the nightly run together. Each can take hundreds of megabytes. */
export const programsAtOnce = (memory = totalmem()): number => (memory < 12 * GIB ? 2 : 4);
/** More of them never run in one night, whatever the computer has. A Task has the same limit for each provider. */
const NIGHT_PROGRAMS = 2;

const asksModel = (kind: string) => Object.hasOwn(STEPS, kind) && STEPS[kind as StepKind].model !== "none";
const isLocal = ({ prompt }: PipelineStep) => !!prompt && (prompt.onDevice || needsNoAccount(prompt.modelId));
const has = ({ sqlite }: OneDb, table: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);

/** Steps of jobs that have a model at work now, in this process or another. */
export function jobPrograms(db: OneDb): number {
  if (!has(db, "scheduler_open_runs")) return 0;
  return db.sqlite.prepare("SELECT json_extract(s.step, '$.kind') AS kind FROM scheduler_run_steps s JOIN scheduler_open_runs o ON o.run_id = s.run_id WHERE s.state = 'running'").all().filter(({ kind }) => asksModel(String(kind))).length;
}
function taskPrograms(db: OneDb, now: number): number {
  return has(db, "task_dispatch_workers") ? Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_dispatch_workers WHERE state IN ('claimed', 'sending') AND lease_until > ?").get(now)!.n) : 0;
}

/** How many workers of a Task may run now. One always may, so that a Task and the nightly run never wait for each other for good. */
export const taskRoom = (db: OneDb, most: number, programs = programsAtOnce()): number => Math.min(most, Math.max(1, programs - jobPrograms(db)));

export interface PlannedStep { step: PipelineStep; state: StepState; waitsFor: readonly number[] }
export interface StepPlan { /** May begin now. */ ready: number[]; /** Will never begin, because one that it needs failed and that one says so. */ held: number[]; waits: Map<number, LiveWait> }

/** Work of Solum itself has places of its own, so no model that takes long holds it up. */
const OWN_WORK = 4;

/** What the steps of a run may do now, by the rules that the workers of a Task go by, and why the others wait. */
export function planSteps(db: OneDb, steps: readonly PlannedStep[], { programs = programsAtOnce(), now = Date.now() } = {}): StepPlan {
  const local = steps.some(({ step, state }) => isLocal(step) && (state === "waiting" || state === "running"));
  // A model on this computer needs the most memory, so there is one at a time and it counts as a program.
  const most = Math.max(1, Math.min(NIGHT_PROGRAMS, programs - taskPrograms(db, now) - Number(local)));
  const lanes = { own: OWN_WORK, model: most, local: 1 };
  const stateOf = ({ step, state }: PlannedStep): QueueTaskState => state === "waiting" ? "queued" : state === "running" ? "running" : state === "not_run" || state === "stopped" || state === "interrupted" || state === "error" && step.onFailure === "stop" ? "failed" : "succeeded";
  // One that only reads or copies waits for the end of another, whatever that end was. A failed cleanup is no reason to have no backup.
  const needs = ({ step: { kind }, waitsFor: earlier }: PlannedStep) => PLACES[kind]?.changes ? earlier : earlier.filter((index) => ["waiting", "running"].includes(steps[index]!.state));
  const plan = planQueue(steps.map((item, index) => ({
    id: String(index), state: stateOf(item), dependsOn: needs(item).map(String), lane: isLocal(item.step) ? "local" : asksModel(item.step.kind) ? "model" : "own",
  })), { concurrent: OWN_WORK + most + 1, lanes });
  const waits = new Map<number, LiveWait>(), held: number[] = [];
  for (const wait of plan.waiting) {
    const index = Number(wait.id);
    if (wait.reason === "dependency_failed") held.push(index);
    else if ("waitingFor" in wait) waits.set(index, { why: "after", names: wait.waitingFor.map((id) => { const { kind, prompt } = steps[Number(id)]!.step; return prompt?.name ?? STEPS[kind].title; }) });
    else waits.set(index, { why: "room", most: lanes[isLocal(steps[index]!.step) ? "local" : asksModel(steps[index]!.step.kind) ? "model" : "own"] });
  }
  return { ready: plan.candidates.map(Number), held, waits };
}
