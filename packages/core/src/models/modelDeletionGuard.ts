import type { OneDb } from "../db/oneDb.js";
import { DEFAULT_SOLUM_SETTINGS, MODEL_ROLES, settingsIn } from "../settings/settings.js";
import { parseModelName, sameModel } from "./modelName.js";

/** Where a local model is still named. Only these fixed labels and counts leave this module, never chat text. */
export type ModelReferenceKind =
  | "settings"
  | "home_conversation"
  | "conversations"
  | "waiting_messages"
  | "scheduled_jobs"
  | "tasks"
  | "answer_cases"
  | "earlier_conversations";

export interface ModelReferenceLocation {
  kind: ModelReferenceKind;
  /** A fixed location code, such as `models.defaultProvider` or `draft`. No title, message or prompt. */
  location: string;
  count: number;
}

export interface ModelReferenceSummary {
  /** The canonical name of the local Ollama model. */
  model: string;
  total: number;
  counts: Record<ModelReferenceKind, number>;
  locations: ModelReferenceLocation[];
  /** False when some stored data could not be read, so Solum cannot tell whether the model is used. */
  complete: boolean;
  /** Fixed location codes that could not be read. */
  unread: string[];
}

const KINDS: readonly ModelReferenceKind[] = [
  "settings", "home_conversation", "conversations", "waiting_messages", "scheduled_jobs", "tasks", "answer_cases", "earlier_conversations",
];
const CHOOSING = new Set(["auto", "quota", "auto_quota"]);
const RELEVANT_SETTINGS = new Set([
  "models.defaultProvider", "models.providerPriority", "models.taskOverrides", "models.roles", "memory.embeddingModel", "scheduler.briefModel", "scheduler.questionModel",
]);
const TASK_LOCATIONS = ["main", "main.fallback", "worker", "worker.fallback"] as const;
type TaskLocation = typeof TASK_LOCATIONS[number];

type Row = Record<string, unknown>;

/** The name Ollama lists, without Solum's `ollama/` provider prefix. Invalid names return null. */
export function canonicalLocalModelName(modelId: string): string | null {
  const text = modelId.startsWith("ollama/") ? modelId.slice("ollama/".length) : modelId;
  const parsed = parseModelName(text);
  return typeof parsed === "string" ? null : parsed.name;
}

/** Whether a stored model id names this local Ollama model. Selecting mode names and other providers do not count. */
export function isLocalModelReference(reference: unknown, modelName: string): boolean {
  if (typeof reference !== "string") return false;
  const target = canonicalLocalModelName(modelName);
  if (!target) return false;
  const bare = reference.startsWith("ollama/") ? reference.slice("ollama/".length) : reference;
  if (CHOOSING.has(bare)) return false;
  const parsed = parseModelName(bare);
  return typeof parsed !== "string" && sameModel(parsed.name, target);
}

/** Recomputes the public summary from safe labels only. */
export function buildModelReferenceSummary(
  model: string,
  locations: readonly ModelReferenceLocation[],
  unread: readonly string[] = [],
): ModelReferenceSummary {
  const merged = new Map<string, ModelReferenceLocation>();
  for (const item of locations) {
    if (!item || !KINDS.includes(item.kind) || typeof item.location !== "string" || !item.location || !Number.isSafeInteger(item.count) || item.count <= 0) continue;
    const key = `${item.kind}\0${item.location}`;
    const old = merged.get(key);
    merged.set(key, old ? { ...old, count: old.count + item.count } : { ...item });
  }
  const order = new Map(KINDS.map((kind, index) => [kind, index]));
  const sorted = [...merged.values()].sort((a, b) =>
    order.get(a.kind)! - order.get(b.kind)! || a.location.localeCompare(b.location));
  const counts = Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<ModelReferenceKind, number>;
  for (const item of sorted) counts[item.kind] += item.count;
  const unreadSet = [...new Set(unread.filter((item): item is string => typeof item === "string" && item.length > 0))].sort();
  return {
    model,
    total: sorted.reduce((sum, item) => sum + item.count, 0),
    counts,
    locations: sorted,
    complete: unreadSet.length === 0,
    unread: unreadSet,
  };
}

function tableExists(sqlite: OneDb["sqlite"], table: string): boolean {
  return !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
}

function isObject(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matches(reference: unknown, target: string): boolean {
  return isLocalModelReference(reference, target);
}

function parseJson(text: unknown): unknown | undefined {
  if (typeof text !== "string") return undefined;
  try { return JSON.parse(text) as unknown; } catch { return undefined; }
}

/** The model ids named by one scheduler step, or null when the step cannot be read. */
function stepModelIds(step: unknown): string[] | null {
  if (!isObject(step)) return null;
  const ids: string[] = [];
  for (const key of ["prompt", "pass"] as const) {
    if (!(key in step) || step[key] === undefined || step[key] === null) continue;
    const part = step[key];
    if (!isObject(part) || typeof part.modelId !== "string") return null;
    ids.push(part.modelId);
  }
  return ids;
}

function isLocalDestination(destination: unknown): { model: string; local: boolean; unknown: boolean } | null {
  if (!isObject(destination) || typeof destination.model !== "string") return null;
  const place = destination.place;
  if (!isObject(place) || typeof place.at !== "string") return null;
  if (place.at === "here") return { model: destination.model, local: true, unknown: false };
  if (place.at === "provider" || place.at === "host" || place.at === "program") {
    return { model: destination.model, local: false, unknown: false };
  }
  // An older or corrupt destination may not say whether it runs here. Only its model name is trusted to tell.
  return { model: destination.model, local: false, unknown: true };
}

type TaskReference = { location: TaskLocation; model: string; local: boolean; unknown: boolean };

/** Reads the destinations of one Task plan, failing closed only when shape or placement makes the answer unclear. */
function taskPlanReferences(plan: unknown): TaskReference[] | null {
  if (!isObject(plan) || !isObject(plan.main) || !Array.isArray(plan.workers)) return null;
  const refs: TaskReference[] = [];
  const addModelPlan = (part: unknown, destination: TaskLocation, fallback: TaskLocation): boolean => {
    if (!isObject(part)) return false;
    const main = isLocalDestination(part.destination);
    if (!main) return false;
    refs.push({ location: destination, ...main });
    const alternatives = part.fallback === undefined ? [] : part.fallback;
    if (!Array.isArray(alternatives)) return false;
    for (const alternative of alternatives) {
      const parsed = isLocalDestination(alternative);
      if (!parsed) return false;
      refs.push({ location: fallback, ...parsed });
    }
    return true;
  };
  if (!addModelPlan(plan.main, "main", "main.fallback")) return null;
  for (const worker of plan.workers) {
    if (!addModelPlan(worker, "worker", "worker.fallback")) return null;
  }
  return refs;
}

/**
 * Counts every stored place that uses this local Ollama model now or would use it next. Only fixed category/location
 * labels and counts are returned; chat titles, messages, prompts, Task text and worker roles never leave here.
 * A table that does not exist in this older workspace has nothing to say; a value that exists and cannot be read makes
 * `complete` false instead of being guessed.
 */
export function findModelReferences(db: Pick<OneDb, "sqlite">, modelId: string): ModelReferenceSummary {
  const target = canonicalLocalModelName(modelId);
  if (!target) return buildModelReferenceSummary(String(modelId), [], ["model"]);
  const entries: ModelReferenceLocation[] = [];
  const unread = new Set<string>();
  const add = (kind: ModelReferenceKind, location: string, count = 1) => {
    if (count > 0) entries.push({ kind, location, count });
  };

  // Settings: default provider, per-role choice and order, global priority list, and the embedding model.
  let settings = DEFAULT_SOLUM_SETTINGS;
  try {
    const read = settingsIn(db.sqlite);
    settings = read.settings;
    for (const key of read.unread) if (RELEVANT_SETTINGS.has(key)) unread.add(`settings.${key}`);
  } catch {
    unread.add("settings");
  }
  if (matches(settings.models.defaultProvider, target)) add("settings", "models.defaultProvider");
  if (settings.scheduler.briefModel && matches(settings.scheduler.briefModel, target)) add("settings", "scheduler.briefModel");
  for (const [role, id] of Object.entries(settings.models.taskOverrides)) {
    if (matches(id, target)) add("settings", `models.taskOverrides.${role}`);
  }
  for (const role of MODEL_ROLES) {
    const order = settings.models.roles[role]?.order ?? [];
    const count = Array.isArray(order) ? order.filter((id) => matches(id, target)).length : 0;
    if (!Array.isArray(order)) unread.add(`settings.models.roles.${role}.order`);
    if (count) add("settings", `models.roles.${role}.order`, count);
  }
  const priority = Array.isArray(settings.models.providerPriority)
    ? settings.models.providerPriority.filter((id) => matches(id, target)).length : 0;
  if (priority) add("settings", "models.providerPriority", priority);
  const embedding = settings.memory.embeddingModel;
  if (typeof embedding === "string" && embedding && sameModel(embedding, target)) add("settings", "memory.embeddingModel");

  if (matches(settings.scheduler.questionModel, target)) add("settings", "scheduler.questionModel");
  // The profiles of projects can name another default and other models for the kinds of work.
  if (tableExists(db.sqlite, "project_profiles")) {
    try {
      let count = 0;
      for (const row of db.sqlite.prepare("SELECT overrides FROM project_profiles").all() as Row[]) {
        const overrides = parseJson(row.overrides);
        if (!isObject(overrides)) { unread.add("project_profiles.overrides"); continue; }
        const named = isObject(overrides.models) ? overrides.models : {};
        count += [named.defaultProvider, ...(isObject(named.taskOverrides) ? Object.values(named.taskOverrides) : [])].filter((id) => matches(id, target)).length;
      }
      if (count) add("settings", "project_profiles", count);
    } catch { unread.add("project_profiles.overrides"); }
  }

  // Shared Home draft and live turns. Its conversation row follows this selector, not the other way around.
  let sharedHomeConversation: string | null = null, turns = 0;
  const going = (row: Row) => {
    // A stopped turn does not use the model and cannot resume.
    if (row.active_phase === "interrupted") return;
    if (row.active_phase !== "running" && row.active_phase !== "waiting" && row.active_phase !== "cancelling") unread.add("home_conversation.active_turn");
    else if (row.active_model === null || row.active_model === undefined) return;
    else if (typeof row.active_model !== "string") unread.add("home_conversation.active_model");
    else if (matches(row.active_model, target)) turns++;
  };
  if (tableExists(db.sqlite, "home_conversation")) {
    try {
      const row = db.sqlite.prepare(
        "SELECT conversation_id, draft_model, active_id, active_phase, active_model FROM home_conversation WHERE singleton = 1",
      ).get() as Row | undefined;
      if (row) {
        if (typeof row.conversation_id === "string") sharedHomeConversation = row.conversation_id;
        if (row.draft_model !== null && row.draft_model !== undefined) {
          if (typeof row.draft_model !== "string") unread.add("home_conversation.draft_model");
          else if (matches(row.draft_model, target)) add("home_conversation", "draft");
        }
        if (row.active_id !== null && row.active_id !== undefined) going(row);
      }
    } catch { unread.add("home_conversation"); }
  }
  if (tableExists(db.sqlite, "home_aside")) {
    try { for (const row of db.sqlite.prepare("SELECT active_phase, active_model FROM home_aside").all() as Row[]) going(row); }
    catch { unread.add("home_conversation"); }
  }
  add("home_conversation", "active_turn", turns);

  // What was sent during an answer and goes out by itself. A held one asks the user first.
  if (tableExists(db.sqlite, "home_next")) {
    try {
      const count = (db.sqlite.prepare("SELECT chosen FROM home_next WHERE state <> 'held'").all() as Row[]).filter(({ chosen }) => typeof chosen === "string" && matches(chosen, target)).length;
      if (count) add("home_conversation", "next_message", count);
    } catch { unread.add("home_next.chosen"); }
  }

  // Any ordinary chat whose next message would go to the selected model. Historical turn text is never read.
  if (tableExists(db.sqlite, "conversations")) {
    try {
      let count = 0;
      for (const row of db.sqlite.prepare("SELECT id, model FROM conversations WHERE model IS NOT NULL").all() as Row[]) {
        // The shared Home conversation is represented by its draft/active turn above, not as an ordinary chat.
        if (typeof row.id === "string" && row.id === sharedHomeConversation) continue;
        if (typeof row.model !== "string") { unread.add("conversations.model"); continue; }
        if (matches(row.model, target)) count++;
      }
      if (count) add("conversations", "selected_chat", count);
    } catch { unread.add("conversations.model"); }
  }

  // Messages that wait or are on their way. Held messages are not sent by Solum, so they do not use a model next.
  if (tableExists(db.sqlite, "chat_queue")) {
    try {
      let count = 0;
      for (const row of db.sqlite.prepare(
        "SELECT reach FROM chat_queue WHERE state IN ('waiting', 'sending')",
      ).all() as Row[]) {
        let used = false, unclear = false;
        const reach = parseJson(row.reach);
        if (!isObject(reach) || !Array.isArray(reach.to)) unclear = true;
        else {
          for (const destination of reach.to) {
            const parsed = isLocalDestination(destination);
            if (!parsed) { unclear = true; continue; }
            if (parsed.unknown) { if (matches(parsed.model, target)) unclear = true; continue; }
            if (parsed.local && matches(parsed.model, target)) used = true;
          }
        }
        if (used) count++;
        if (unclear) unread.add("chat_queue.reference");
      }
      if (count) add("waiting_messages", "queued_message", count);
    } catch { unread.add("chat_queue.reference"); }
  }

  // Enabled scheduler steps, and a step already running or waiting in an open run.
  if (tableExists(db.sqlite, "scheduler_pipelines")) {
    try {
      let count = 0;
      for (const row of db.sqlite.prepare("SELECT steps FROM scheduler_pipelines").all() as Row[]) {
        const steps = parseJson(row.steps);
        if (!Array.isArray(steps)) { unread.add("scheduler_pipelines.steps"); continue; }
        for (const step of steps) {
          if (isObject(step) && step.enabled === false) continue;
          const ids = stepModelIds(step);
          if (ids === null) { unread.add("scheduler_pipelines.steps"); continue; }
          for (const id of ids) if (matches(id, target)) count++;
        }
      }
      if (count) add("scheduled_jobs", "enabled_step", count);
    } catch { unread.add("scheduler_pipelines.steps"); }
  }
  if (tableExists(db.sqlite, "scheduler_own_jobs")) {
    try {
      const count = (db.sqlite.prepare("SELECT o.model_id FROM scheduler_own_jobs o JOIN scheduler_jobs j ON j.id = o.job_id WHERE j.enabled = 1").all() as Row[]).filter((row) => matches(row.model_id as string, target)).length;
      if (count) add("scheduled_jobs", "own_job", count);
    } catch { unread.add("scheduler_own_jobs.model_id"); }
  }
  if (tableExists(db.sqlite, "scheduler_run_steps")) {
    try {
      let count = 0;
      for (const row of db.sqlite.prepare(
        "SELECT step FROM scheduler_run_steps WHERE state IN ('running', 'waiting')",
      ).all() as Row[]) {
        const step = parseJson(row.step);
        const ids = stepModelIds(step);
        if (ids === null) { unread.add("scheduler_run_steps.steps"); continue; }
        for (const id of ids) if (matches(id, target)) count++;
      }
      if (count) add("scheduled_jobs", "active_run", count);
    } catch { unread.add("scheduler_run_steps.steps"); }
  }

  // Admitted Tasks not started yet, and Tasks with a live or uncertain start. A finished Task cannot be started again.
  const hasAdmissions = tableExists(db.sqlite, "task_admissions");
  const hasStarts = tableExists(db.sqlite, "task_api_starts");
  if (hasAdmissions || hasStarts) {
    try {
      const starts = hasStarts
        ? db.sqlite.prepare("SELECT run_id, state FROM task_api_starts").all() as Row[]
        : [];
      const startStates = new Map<string, string>();
      for (const row of starts) if (typeof row.run_id === "string" && typeof row.state === "string") startStates.set(row.run_id, row.state);
      const activeStarts = new Set([...startStates].filter(([, state]) => state === "running" || state === "uncertain").map(([id]) => id));
      if (activeStarts.size && !hasAdmissions) unread.add("task_admissions.plan");
      const admissions = hasAdmissions
        ? db.sqlite.prepare("SELECT id, state, plan FROM task_admissions").all() as Row[]
        : [];
      const admissionIds = new Set<string>();
      const taskCounts = new Map<TaskLocation, number>();
      for (const row of admissions) {
        if (typeof row.id !== "string") { unread.add("task_admissions.plan"); continue; }
        admissionIds.add(row.id);
        const activeStart = activeStarts.has(row.id);
        const notStarted = row.state === "admitted" && !startStates.has(row.id);
        if (!activeStart && !notStarted) continue;
        if (typeof row.plan !== "string") { unread.add("task_admissions.plan"); continue; }
        const plan = parseJson(row.plan);
        const refs = taskPlanReferences(plan);
        if (refs === null) { unread.add("task_admissions.plan"); continue; }
        for (const ref of refs) {
          if (!matches(ref.model, target)) continue;
          if (ref.unknown) unread.add("task_admissions.plan");
          else if (ref.local) taskCounts.set(ref.location, (taskCounts.get(ref.location) ?? 0) + 1);
        }
      }
      for (const id of activeStarts) if (!admissionIds.has(id)) unread.add("task_admissions.plan");
      for (const location of TASK_LOCATIONS) {
        const count = taskCounts.get(location) ?? 0;
        if (count) add("tasks", location, count);
      }
    } catch { unread.add("task_admissions.plan"); }
  }

  // A saved case of Answer Eval asks its model again at every run, also at the set times.
  if (tableExists(db.sqlite, "answer_eval_cases")) {
    try {
      const count = (db.sqlite.prepare("SELECT run_with FROM answer_eval_cases").all() as Row[]).filter((row) => matches(row.run_with, target)).length;
      if (count) add("answer_cases", "run_with", count);
    } catch { unread.add("answer_eval_cases.run_with"); }
  }

  // Pages from earlier conversations that are still being made, also while nothing runs. One that failed goes on only with a model that the user picks then.
  if (tableExists(db.sqlite, "agent_history_runs")) {
    try {
      let count = 0;
      for (const row of db.sqlite.prepare("SELECT run FROM agent_history_runs WHERE state = 'working'").all() as Row[]) {
        const run = parseJson(row.run);
        if (!isObject(run) || !isObject(run.maker) || typeof run.maker.modelId !== "string") { unread.add("agent_history_runs.run"); continue; }
        if (matches(run.maker.modelId, target)) count++;
      }
      if (count) add("earlier_conversations", "unfinished_run", count);
    } catch { unread.add("agent_history_runs.run"); }
  }

  return buildModelReferenceSummary(target, entries, [...unread]);
}

/** A per-database model-use gate, installed by solumd while a local model is being deleted. */
export interface ModelUseGate {
  withUse<T>(modelId: string, run: () => Promise<T>): Promise<T>;
}

const gates = new WeakMap<object, ModelUseGate>();

export function setModelUseGate(db: object, gate: ModelUseGate | undefined): void {
  if (gate) gates.set(db, gate);
  else gates.delete(db);
}

/** Runs one model send unless that local model is being deleted right now. */
export function withModelUse<T>(db: object, modelId: string, run: () => Promise<T>): Promise<T> {
  const gate = gates.get(db);
  return gate ? gate.withUse(modelId, run) : run();
}
