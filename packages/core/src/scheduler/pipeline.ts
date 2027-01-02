import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { addColumn, type OneDb } from "../db/oneDb.js";
import type { PageChange } from "../memory/forestPasses.js";
import { classifyTask, roleOf } from "../models/routing.js";
import { LOCAL_MODEL } from "../models/modelRouter.js";
import { needsNoAccount } from "../models/modelsHere.js";
import { programOrder } from "../models/programOrder.js";
import { DEFAULT_RESERVE, DEFAULT_SOLUM_SETTINGS, isChoosing, settingsIn, TIERS } from "../settings/settings.js";
import { told, type RUN_TEXTS, type SolumText } from "../texts.js";
import type { LiveWait } from "../activity/liveActivity.js";
import { planSteps, waitsFor, type PlannedStep } from "./lanes.js";
import type { ModelRole, SchedulerJob, SchedulerRunRecord, SolumSettings } from "../types.js";
import { defaultSteps, readSteps, STEPS, stepWarnings, type PipelineStep, type PromptSettings, type StepKind } from "./steps.js";

type Row = Record<string, unknown>;

/**
 * The steps of a job, and what each of them did. A run is written down when it begins, not only when it is over, so that one that
 * nobody lived to end still tells how far it came. `step` is the step as it was then, whatever the user changes later.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS scheduler_pipelines (
  job_id TEXT PRIMARY KEY REFERENCES scheduler_jobs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  steps TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduler_open_runs (
  job_id TEXT PRIMARY KEY REFERENCES scheduler_jobs(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  -- It came with a backup that was made while it went on.
  restored INTEGER NOT NULL DEFAULT 0,
  -- Since when something in it takes so long that it may hang.
  long_at TEXT
);
CREATE TABLE IF NOT EXISTS scheduler_run_steps (
  run_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  job_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  step TEXT NOT NULL,
  state TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  summary TEXT,
  problem TEXT,
  metrics TEXT NOT NULL DEFAULT '{}',
  log TEXT,
  -- Of a pass in a forest: what became of each page, as JSON.
  pages TEXT,
  -- The steps that it waits for, as a JSON list of their positions.
  waits_for TEXT,
  PRIMARY KEY (run_id, position)
);
CREATE INDEX IF NOT EXISTS idx_scheduler_run_steps ON scheduler_run_steps(job_id, step_id);
-- For each memory, what a night has proposed as a highlight, by the hash of what the line says. So it does not come back, whatever the user has decided.
CREATE TABLE IF NOT EXISTS highlight_lines (memory TEXT NOT NULL, line TEXT NOT NULL, PRIMARY KEY (memory, line)) WITHOUT ROWID;
`;

/**
 * "waiting" and "running" are only there while a run goes on. "skipped" had nothing to do, "stopped" was ended by the user in the
 * middle, "interrupted" by the end of Solum, "not_run" was never begun, and "off" was switched off.
 */
export type StepState = "waiting" | "running" | "ok" | "error" | "skipped" | "stopped" | "interrupted" | "not_run" | "off";

/** What one step did in one run. */
export interface StepRun {
  runId: string;
  stepId: string;
  kind: StepKind;
  /** Of the user's own step. */
  name?: string;
  modelId?: string;
  onFailure: PipelineStep["onFailure"];
  state: StepState;
  startedAt?: string;
  finishedAt?: string;
  /** One of RUN_TEXTS on each line, or an error in anyone's words. */
  summary?: string;
  /** The error by its key, when it is one of Solum's. */
  problem?: SolumText;
  metrics: SchedulerRunRecord["metrics"];
  hasLog: boolean;
  /** Why it has not begun yet, while the run goes on. */
  waits?: LiveWait;
}

export interface RunDetail {
  id: string;
  startedAt: string;
  /** Missing while it goes on. */
  run?: SchedulerRunRecord;
  steps: (StepRun & { log?: string; prompt?: PromptSettings; pages?: PageChange[] })[];
}

export interface Pipeline {
  /** Goes up with every change. A change names the one that it was made for. */
  version: number;
  steps: PipelineStep[];
}

export interface PipelineView extends Pipeline {
  isDefault: boolean;
  defaults: PipelineStep[];
  warnings: SolumText[];
  /** The last time of each step, by its id. */
  last: Record<string, StepRun>;
  running: RunDetail | null;
}

export type StepEnd = { state: Exclude<StepState, "waiting" | "running" | "off">; summary?: string; problem?: SolumText; metrics?: SchedulerRunRecord["metrics"]; log?: string; pages?: PageChange[] };

/** For now there is one job with steps. */
export const hasSteps = ({ type }: Pick<SchedulerJob, "type">) => type === "nightly_maintenance";

const now = () => new Date().toISOString();

function toStepRun(row: Row): StepRun {
  const step = JSON.parse(row.step as string) as PipelineStep;
  return {
    runId: row.run_id as string, stepId: row.step_id as string, kind: step.kind, onFailure: step.onFailure, state: row.state as StepState,
    ...(step.prompt && { name: step.prompt.name, modelId: step.prompt.modelId }), ...(step.pass && { modelId: step.pass.modelId }),
    ...(row.started_at !== null && { startedAt: row.started_at as string }), ...(row.finished_at !== null && { finishedAt: row.finished_at as string }),
    ...(row.summary !== null && { summary: row.summary as string }), ...(row.problem !== null && { problem: JSON.parse(row.problem as string) as SolumText }),
    metrics: JSON.parse(row.metrics as string) as StepRun["metrics"], hasLog: row.log !== null,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class Pipelines {
  /** The models that answer the user in a chat now. The daemon knows them. */
  chats: () => readonly string[] = () => [];
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
    addColumn(db, "scheduler_run_steps", "pages", "TEXT");
    addColumn(db, "scheduler_run_steps", "waits_for", "TEXT");
    addColumn(db, "scheduler_open_runs", "long_at", "TEXT");
  }

  /** Writes the default down, so that it stays what it is now when a later version has another one. */
  init(): void {
    for (const { id } of this.db.sqlite.prepare("SELECT id FROM scheduler_jobs WHERE type = 'nightly_maintenance'").all()) {
      this.db.sqlite.prepare("INSERT OR IGNORE INTO scheduler_pipelines (job_id, version, steps) VALUES (?, 1, ?)").run(id as string, JSON.stringify(defaultSteps()));
    }
  }

  read(jobId: string): Pipeline {
    const row = this.db.sqlite.prepare("SELECT version, steps FROM scheduler_pipelines WHERE job_id = ?").get(jobId);
    return row ? { version: row.version as number, steps: JSON.parse(row.steps as string) as PipelineStep[] } : { version: 0, steps: defaultSteps() };
  }

  /** Counts from the next run on. One that goes on has the steps that it began with. */
  save(jobId: string, version: number, steps: unknown, check: (step: PipelineStep) => void = () => {}): void {
    this.change(jobId, version, (current) => {
      const next = readSteps(steps, current);
      next.forEach(check);
      return next;
    });
  }

  /** Touches no history. */
  reset(jobId: string, version: number): void {
    this.change(jobId, version, defaultSteps);
  }

  private change(jobId: string, version: number, next: (current: PipelineStep[]) => PipelineStep[]): void {
    this.db.transaction(() => {
      const current = this.read(jobId);
      if (current.version !== version) throw told(Error, "Stale steps: they were changed somewhere else meanwhile, so nothing was changed from here. Look at them as they are now, and try again.");
      this.write(jobId, version + 1, next(current.steps));
    });
  }

  private write(jobId: string, version: number, steps: PipelineStep[]): void {
    this.db.sqlite.prepare("INSERT OR REPLACE INTO scheduler_pipelines (job_id, version, steps) VALUES (?, ?, ?)").run(jobId, version, JSON.stringify(steps));
  }

  /** The jobs in which a step of this kind is on. */
  withStep(kind: StepKind): string[] {
    return this.db.sqlite.prepare("SELECT job_id FROM scheduler_pipelines").all().map(({ job_id }) => job_id as string)
      .filter((id) => this.read(id).steps.some((step) => step.kind === kind && step.enabled));
  }

  /** In every job, also while it runs. The caller holds the transaction. */
  switchOff(kind: StepKind): void {
    for (const id of this.withStep(kind)) {
      const { version, steps } = this.read(id);
      this.write(id, version + 1, steps.map((step) => step.kind === kind ? { ...step, enabled: false } : step));
    }
  }

  /** When a step of this kind last did its work. */
  lastOf(kind: StepKind): string | undefined {
    return this.db.sqlite.prepare("SELECT finished_at FROM scheduler_run_steps WHERE step_id = ? AND state = 'ok' ORDER BY rowid DESC LIMIT 1").get(kind)?.finished_at as string | undefined;
  }

  view(jobId: string): PipelineView {
    return this.db.transaction(() => {
      const { version, steps } = this.read(jobId), defaults = defaultSteps(), last: PipelineView["last"] = {};
      const find = this.db.sqlite.prepare("SELECT * FROM scheduler_run_steps WHERE job_id = ? AND step_id = ? AND state NOT IN ('waiting', 'off') ORDER BY rowid DESC LIMIT 1");
      for (const { id } of steps) {
        const row = find.get(jobId, id);
        if (row) last[id] = toStepRun(row);
      }
      const open = this.open(jobId);
      return { version, steps, defaults, isDefault: same(steps, defaults), warnings: stepWarnings(steps), last, running: open ? { id: open.runId, startedAt: open.startedAt, steps: this.stepsOf(open.runId) } : null };
    });
  }

  private rows(runId: string): Row[] { return this.db.sqlite.prepare("SELECT * FROM scheduler_run_steps WHERE run_id = ? ORDER BY position").all(runId); }

  /** What may begin now in this run, and why the others wait. */
  plan(runId: string, /** One that the user has started leaves no place to a chat, which can be waiting for this very run. */ leavesPlaces = true, rows = this.rows(runId)) {
    return planSteps(this.db, rows.map((row): PlannedStep => ({ step: JSON.parse(row.step as string) as PipelineStep, state: row.state as StepState, waitsFor: row.waits_for === null ? [] : JSON.parse(row.waits_for as string) as number[] })), { runId, ...(leavesPlaces && { chats: this.chats() }) });
  }

  /** With the logs. */
  stepsOf(runId: string): RunDetail["steps"] {
    const rows = this.rows(runId), waits = rows.some(({ state }) => state === "waiting") ? this.plan(runId, true, rows).waits : undefined;
    return rows.map((row, index) => {
      const { prompt } = JSON.parse(row.step as string) as PipelineStep, wait = waits?.get(index);
      return { ...toStepRun(row), ...(wait && { waits: wait }), ...(row.log !== null && { log: row.log as string }), ...(prompt && { prompt }), ...(row.pages !== null && { pages: JSON.parse(row.pages as string) as PageChange[] }) };
    });
  }

  open(jobId: string): { runId: string; startedAt: string; restored: boolean } | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM scheduler_open_runs WHERE job_id = ?").get(jobId);
    return row && { runId: row.run_id as string, startedAt: row.started_at as string, restored: row.restored === 1 };
  }

  /** The caller holds the job's lock. `own` are the steps of a job that has none of its own here. */
  begin(jobId: string, startedAt: string, own?: PipelineStep[], memoryIsForest = false): { runId: string; steps: PipelineStep[] } {
    const runId = randomUUID();
    return this.db.transaction(() => {
      const steps = own ?? this.read(jobId).steps, waits = waitsFor(steps, memoryIsForest);
      this.db.sqlite.prepare("INSERT INTO scheduler_open_runs (job_id, run_id, started_at) VALUES (?, ?, ?)").run(jobId, runId, startedAt);
      const add = this.db.sqlite.prepare("INSERT INTO scheduler_run_steps (run_id, position, job_id, step_id, step, state, waits_for) VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const [position, step] of steps.entries()) add.run(runId, position, jobId, step.id, JSON.stringify(step), step.enabled ? "waiting" : "off", JSON.stringify(waits[position]));
      return { runId, steps };
    });
  }

  start(runId: string, position: number): void {
    this.db.sqlite.prepare("UPDATE scheduler_run_steps SET state = 'running', started_at = ? WHERE run_id = ? AND position = ?").run(now(), runId, position);
  }

  /** "running" writes down what there is up to now. A step that is cut off after that says nothing new, so it stays. */
  end(runId: string, position: number, { state, summary, problem, metrics = {}, log, pages }: Omit<StepEnd, "state"> & { state: StepEnd["state"] | "running" }): void {
    if (summary === undefined && (state === "stopped" || state === "interrupted")) {
      this.db.sqlite.prepare("UPDATE scheduler_run_steps SET state = ?, finished_at = ? WHERE run_id = ? AND position = ?").run(state, now(), runId, position);
      return;
    }
    this.db.sqlite.prepare("UPDATE scheduler_run_steps SET state = ?, finished_at = CASE WHEN started_at IS NULL THEN NULL ELSE ? END, summary = ?, problem = ?, metrics = ?, log = ?, pages = ? WHERE run_id = ? AND position = ?")
      .run(state, now(), summary ?? null, problem ? JSON.stringify(problem) : null, JSON.stringify(metrics), log ?? null, pages ? JSON.stringify(pages) : null, runId, position);
  }

  /** The caller saves the run in the same transaction. */
  close(jobId: string): void {
    this.db.sqlite.prepare("DELETE FROM scheduler_open_runs WHERE job_id = ?").run(jobId);
  }

  /**
   * Ends a run that nobody works on any more, by what is known of it. The caller holds the job's lock, so nobody does, and saves
   * the run in the same transaction.
   */
  settle(job: SchedulerJob): SchedulerRunRecord | null {
    const open = this.open(job.id);
    if (!open) return null;
    const { runId, startedAt, restored } = open;
    this.db.sqlite.prepare("UPDATE scheduler_run_steps SET state = 'interrupted' WHERE run_id = ? AND state = 'running'").run(runId);
    const left: typeof RUN_TEXTS[number] = restored ? "Not known. The backup was made before that." : "Not run, because the run ended before that.";
    this.db.sqlite.prepare("UPDATE scheduler_run_steps SET state = 'not_run', summary = ? WHERE run_id = ? AND state = 'waiting'").run(left, runId);
    const all = this.stepsOf(runId), steps = all.filter(({ state }) => state !== "off");
    // Of a job without steps, nothing more is known.
    const head = steps.length > 0 && `Finished steps: ${steps.filter(isDone).length} of ${steps.length}.`;
    this.close(job.id);
    return {
      id: runId, jobId: job.id, jobName: job.name, jobType: job.type, owner: job.owner, startedAt,
      // The last moment that is known.
      finishedAt: [startedAt, ...steps.flatMap(({ startedAt: from, finishedAt: to }) => [from, to])].filter((at) => at !== undefined).sort().at(-1)!,
      status: restored ? "stopped" : "error", ...(!restored && { problems: [] }),
      summary: [restored ? "This run was still going on when the backup was made that you restored." : "Solum was stopped or could not go on in the middle of this run.", head].filter(Boolean).join("\n"),
      metrics: runMetrics(steps), ...(all.length && { steps: all.length }),
    };
  }
}

/** Whether a step did all that it had to do. */
export const isDone = ({ state }: { state: StepState }) => state === "ok" || state === "skipped";

/** A number that two steps have counted is in the steps alone, because it would be about neither. */
export function runMetrics(steps: readonly { metrics?: SchedulerRunRecord["metrics"] }[]): SchedulerRunRecord["metrics"] {
  const all = steps.flatMap(({ metrics = {} }) => Object.entries(metrics));
  return Object.fromEntries(all.filter(([key]) => all.filter(([other]) => other === key).length === 1));
}

const has = (sqlite: DatabaseSync, table: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table);

/** The steps of each job, and the settings that decide how far they reach. Null for steps that cannot be read. */
export interface PipelinesThen { jobs: Record<string, Pipeline | null>; reach: ReturnType<typeof settingsIn> }
export const NO_PIPELINES: PipelinesThen = { jobs: {}, reach: { settings: DEFAULT_SOLUM_SETTINGS, unread: [] } };

/** For a database that no engine has open. One from before there were steps did the same as the default. */
export function pipelinesIn(sqlite: DatabaseSync): PipelinesThen {
  const stored = has(sqlite, "scheduler_pipelines") ? sqlite.prepare("SELECT version, steps FROM scheduler_pipelines WHERE job_id = ?") : undefined;
  const read = (row?: Row): Pipeline | null => {
    if (!row) return { version: 0, steps: defaultSteps() };
    try {
      const steps = JSON.parse(row.steps as string) as PipelineStep[];
      return Array.isArray(steps) && steps.every((step) => typeof step?.kind === "string") ? { version: row.version as number, steps } : null;
    } catch { return null; }
  };
  return {
    jobs: Object.fromEntries(sqlite.prepare("SELECT id FROM scheduler_jobs WHERE type = 'nightly_maintenance'").all().map(({ id }) => [id, read(stored?.get(id as string))])),
    reach: settingsIn(sqlite),
  };
}

const DAYS = { old_captures: ["dataRetentionDays"], old_pictures: ["shrinkCapturePicturesDays"], old_sound: ["soundRetentionDays"], old_trash: ["trashRetentionDays", "dataRetentionDays", "versionRetentionDays"] } as const;

/**
 * Whether a step could do more with the settings in `to` than with those in `from`: ask another model, spend more, or delete what
 * is newer. A setting that cannot be read counts as more, because its default is nobody's choice.
 */
function reachesFurther({ kind, prompt }: PipelineStep, from: PipelinesThen["reach"], to: PipelinesThen["reach"]): boolean {
  const unread = (...keys: string[]) => keys.some((key) => from.unread.includes(key) || to.unread.includes(key));
  // 0 is no limit, and for a number of days it is never.
  const above = (now: number, before: number) => before > 0 && (now === 0 || now > before);
  if (Object.hasOwn(DAYS, kind)) {
    const daysFurther = DAYS[kind as keyof typeof DAYS].some((field) => {
      const before = from.settings.advanced[field], now = to.settings.advanced[field];
      return unread(`advanced.${field}`) || now > 0 && (before === 0 || now < before);
    });
    // The cap on what captures take (GB) deletes more when it is on where it was off, or made smaller.
    const cutsMore = (() => {
      if (kind !== "old_captures") return false;
      const before = from.settings.advanced.captureStorageLimitGB, now = to.settings.advanced.captureStorageLimitGB;
      return unread("advanced.captureStorageLimitGB") || now > 0 && (before === 0 || now < before);
    })();
    return daysFurther || cutsMore;
  }
  // No other step asks a model that sends anything. A pass in a forest is always more: Solum is an agent there only after a new yes.
  if (STEPS[kind]?.model !== "chosen") return false;
  if (!prompt) return true;
  if (!prompt.onDevice && (unread("models.monthlyBudgetUsd") || above(to.settings.models.monthlyBudgetUsd, from.settings.models.monthlyBudgetUsd))) return true;
  // Another name is another model of the same program, and it can cost more.
  const { models: then } = from.settings, { models: next } = to.settings;
  const renamed = (id: string) => TIERS.some((tier) => then.tierModels[id]?.[tier] !== next.tierModels[id]?.[tier]);
  if (!prompt.onDevice && unread("models.tierModels")) return true;
  // The user has picked that one model for this step, whatever the order of the programs says.
  if (!isChoosing(prompt.modelId)) return renamed(prompt.modelId);
  if (unread("models.providerPriority", "models.taskOverrides", "models.roles", "models.providersOff", "models.tokenLimits", "models.dailyTokenLimits", "models.tokenCapDay", "models.tokenCapMonth", "models.reserves", "models.autoFallbackOnRateLimit")) return true;
  // With it, a limit of the first one sends the same prompt on to the next.
  if (to.settings.models.autoFallbackOnRateLimit && !from.settings.models.autoFallbackOnRateLimit) return true;
  const ofOllama = (id: string) => id === "ollama" || id.startsWith("ollama/");
  const task = classifyTask(prompt.prompt), roles: ModelRole[] = prompt.onDevice ? ["local_private"] : [roleOf(prompt.prompt, task), task];
  // As in `listed` of models/routing.ts: the first of the roles that has a choice of its own, and else what holds for all of them.
  const order = ({ models }: SolumSettings) => roles.map((role) => models.roles[role].order).find((own) => own.length) ?? programOrder(models);
  const asks = ({ settings }: PipelinesThen["reach"]) => new Set([roles.map((role) => settings.models.taskOverrides[role]).find(Boolean) ?? "", ...order(settings)]
    // Solum Local sends nothing. A prompt that stays here can only go to Ollama or to the model of this Mac.
    .filter((id) => id && id !== LOCAL_MODEL && (!prompt.onDevice || needsNoAccount(id))));
  const before = asks(from), now = asks(to);
  // "ollama" stands for the models on this computer alone, so a model of Ollama by its name can be more than that.
  if ([...now].some((id) => !before.has(id) && !(prompt.onDevice && before.has("ollama")))) return true;
  const limits = (["tokenLimits", "dailyTokenLimits"] as const).some((key) => Object.entries(from.settings.models[key]).some(([id, limit]) => (now.has(id) || ofOllama(id) && now.has("ollama")) && above(to.settings.models[key][id] ?? 0, limit)));
  if (limits || prompt.onDevice) return limits;
  if ((["tokenCapDay", "tokenCapMonth"] as const).some((key) => above(to.settings.models[key], from.settings.models[key]))) return true;
  // A stronger model than before, or less that is kept from what runs by itself.
  if ([...now].some((id) => renamed(id) || (next.reserves[id] ?? DEFAULT_RESERVE) < (then.reserves[id] ?? DEFAULT_RESERVE))) return true;
  return (["min", "max"] as const).some((end) => TIERS.indexOf(next.roles[roles[0]!][end]) > TIERS.indexOf(then.roles[roles[0]!][end]));
}

/**
 * For a restore. A step is on only when this workspace had the same one on, with the same prompt for the same model, and when the
 * settings that come back let it reach no further than those of this workspace did. So nothing is sent, deleted or copied because
 * it was so once. `off` has the names of the others, and `write` belongs into the transaction.
 */
export function restoredPipelines(sqlite: DatabaseSync, before: PipelinesThen): { off: string[]; write(): void } {
  const off: string[] = [], { jobs, reach } = pipelinesIn(sqlite);
  const all = Object.entries(jobs).flatMap(([id, pipeline]) => {
    // It stays as it is, and no run can begin with it.
    if (!pipeline) return [];
    const was = before.jobs[id] === undefined ? { version: 0, steps: defaultSteps() } : before.jobs[id];
    // Each one there lets only one be on.
    const allowed = (was?.steps ?? []).filter(({ enabled }) => enabled);
    const steps = pipeline.steps.map((step) => {
      if (!step.enabled) return step;
      const found = allowed.findIndex((other) => other.id === step.id && other.kind === step.kind && same(other.prompt, step.prompt));
      if (found !== -1 && !reachesFurther(allowed.splice(found, 1)[0]!, before.reach, reach)) return step;
      off.push(step.prompt?.name ?? STEPS[step.kind]?.title ?? step.kind);
      return { ...step, enabled: false };
    });
    // Above both, so that a change that was made for the steps from before is stale.
    return [[id, Math.max(pipeline.version, was?.version ?? 0) + 1, JSON.stringify(steps)] as const];
  });
  return { off, write() {
    sqlite.exec(SCHEMA);
    for (const row of all) sqlite.prepare("INSERT OR REPLACE INTO scheduler_pipelines (job_id, version, steps) VALUES (?, ?, ?)").run(...row);
    sqlite.exec("UPDATE scheduler_open_runs SET restored = 1");
  } };
}
