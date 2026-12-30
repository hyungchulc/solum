import {
  detectAvailableModels, parseTaskExecutionTarget, readTaskExecutionTarget, workspaceKey, planTaskRouting as buildTaskRoutingPlan, privateMode,
  resolveRecordTaskRouting, taskRoutingEnvironmentOf, taskRoutingEnvironmentSnapshot, taskRoutingSummaryOf, TaskRoutingStore,
  type OneDb, type OneDbRecord, type QuotaHeadroomSignal, type RecordStatus, type RecordTaskRoutingDecision,
  type TaskRoutingAuditPage, type TaskRoutingAuditRecord, type TaskRoutingEnvironment, type TaskRoutingEnvironmentSnapshot, type TaskRoutingNeeds,
  type TaskRoutingPlan, type TaskRoutingPlanTask, type TaskRoutingSummary,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { asObject, InputError, optBoolean, optCount, optString, optStrings, type Input } from "./validate.js";

/**
 * The daemon's part of One DB task execution target routing (#517, Slice 3): the selector a task keeps (`delegate` /
 * `auto` / `local` / `cloud`), how the task routes under current conditions, a plan for the waiting tasks together and
 * the routing audit log. The decision itself is the pure core of `taskRouting.ts` and `taskRoutingStore.ts`; this
 * module only reads and changes it for the user.
 *
 * The conditions around the tasks are the workspace's own, read by the core adapter `taskRoutingEnvironmentOf` (#517,
 * Slice 4): private mode (`privateOnly`, and `localOnly` with "only models on this computer"), the last limit reports
 * of the model programs (`LimitLog`), the user's budget and caps, the agent inbox (`cloudAvailable`), the models
 * detected on this computer (`localAvailable`), and whether this computer has a network address at all (`offline`).
 * Nothing is assumed: a condition or need the caller names in the query or body is a "what if" on top of those,
 * while a workspace policy that is on — private mode — cannot be switched off by the caller. Cloud quota headroom is
 * never optimistically `true`: without a fresh limit report that leaves room it stays `"unknown"`, so Auto withholds
 * cloud unless headroom is confirmed. A selector change (`PUT` / `DELETE`) and a plan with `record: true` keep their
 * decision in `task_routing_audit` as the desktop UI; a plain plan and every read keep nothing. An audit entry holds
 * fixed codes, ids and the fixed explanation only — never a title, body or credential.
 */

const UI_ACTOR = "desktop_ui";

interface TaskCall {
  ctx: SolumContext;
  params: string[];
  query: Input;
  body: Input;
  workspaceSeen?: string;
  signal?: AbortSignal;
}

/** One store per workspace database: it creates `task_routing_audit` the first time the database needs it. */
const stores = new WeakMap<OneDb, TaskRoutingStore>();
export function taskRoutingOf(db: OneDb): TaskRoutingStore {
  let store = stores.get(db);
  if (!store) {
    store = new TaskRoutingStore(db);
    stores.set(db, store);
  }
  return store;
}

const ENVIRONMENT_KEYS: readonly string[] = ["localAvailable", "cloudAvailable", "hasQuotaHeadroom", "offline", "privateOnly", "localOnly"];
const NEEDS_KEYS: readonly string[] = ["requiresLocal", "localOnly", "privateOnly", "offline"];
const WAITING_STATUSES: readonly RecordStatus[] = ["inbox", "todo", "in_progress"];

/** A yes or no, as a JSON boolean or as the text of a query parameter. */
function flagOf(input: Input, key: string, prefix: string): boolean | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new InputError(`${prefix}${key} must be true or false.`);
}

/** Only `true` is confirmed headroom; `"unknown"` and a missing value stay unknown. */
function quotaOf(input: Input, key: string, prefix: string): QuotaHeadroomSignal {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean" || value === "unknown") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new InputError(`${prefix}${key} must be true, false or "unknown".`);
}

/** The conditions around the tasks. `strict` refuses a key that is not a condition (for a nested body object). */
function environmentFrom(input: Input, options: { strict?: boolean; prefix?: string } = {}): TaskRoutingEnvironment {
  const prefix = options.prefix ?? "";
  if (options.strict) {
    for (const key of Object.keys(input)) {
      if (!ENVIRONMENT_KEYS.includes(key)) throw new InputError(`${prefix}${key.slice(0, 40)} is not a routing condition.`);
    }
  }
  const localAvailable = flagOf(input, "localAvailable", prefix), cloudAvailable = flagOf(input, "cloudAvailable", prefix);
  const offline = flagOf(input, "offline", prefix), privateOnly = flagOf(input, "privateOnly", prefix), localOnly = flagOf(input, "localOnly", prefix);
  const hasQuotaHeadroom = quotaOf(input, "hasQuotaHeadroom", prefix);
  return {
    ...(localAvailable !== undefined && { localAvailable }),
    ...(cloudAvailable !== undefined && { cloudAvailable }),
    ...(hasQuotaHeadroom !== undefined && { hasQuotaHeadroom }),
    ...(offline !== undefined && { offline }),
    ...(privateOnly !== undefined && { privateOnly }),
    ...(localOnly !== undefined && { localOnly }),
  };
}

/** What one task needs beyond its selector. `strict` refuses a key that is not a need. */
function needsFrom(input: Input, options: { strict?: boolean; prefix?: string } = {}): TaskRoutingNeeds {
  const prefix = options.prefix ?? "";
  if (options.strict) {
    for (const key of Object.keys(input)) {
      if (!NEEDS_KEYS.includes(key)) throw new InputError(`${prefix}${key.slice(0, 40)} is not a routing need.`);
    }
  }
  const requiresLocal = flagOf(input, "requiresLocal", prefix), localOnly = flagOf(input, "localOnly", prefix);
  const privateOnly = flagOf(input, "privateOnly", prefix), offline = flagOf(input, "offline", prefix);
  return {
    ...(requiresLocal !== undefined && { requiresLocal }),
    ...(localOnly !== undefined && { localOnly }),
    ...(privateOnly !== undefined && { privateOnly }),
    ...(offline !== undefined && { offline }),
  };
}

/**
 * The conditions around the tasks now: the workspace's own readings (private mode, the limit reports, the agent
 * inbox, the models detected on this computer, the network addresses), with what the caller asked in the query or
 * body on top for a "what if" question. The workspace policy still wins: with private mode on, no task goes to a
 * cloud agent, and with "only models on this computer" none leaves this computer, whatever the caller asks.
 */
async function routingEnvironment(ctx: SolumContext, asked: TaskRoutingEnvironment): Promise<TaskRoutingEnvironment> {
  const models = await detectAvailableModels();
  const real = taskRoutingEnvironmentOf(ctx.db, { models });
  const merged: TaskRoutingEnvironment = { ...real, ...asked };
  const mode = privateMode(ctx.db);
  if (mode.on) merged.privateOnly = true;
  if (mode.localOnly) merged.localOnly = true;
  return merged;
}

/** The task record with this id, or 404 when there is none and 400 when it is not a task. */
function taskOf(ctx: SolumContext, id: string): OneDbRecord {
  const record = ctx.db.getRecord(id);
  if (!record) throw new HttpError(404, "Task not found.");
  if (record.type !== "task") throw new HttpError(400, "Only a task record has an execution target routing decision.");
  return record;
}

/**
 * The task's selector (Auto when none is stored, `defaulted: true`) and how it routes now. Any condition or need may be
 * asked in the query as `true` / `false` (and `hasQuotaHeadroom=unknown`), for example `?offline=true&requiresLocal=true`.
 */
export async function readTaskRouting({ ctx, params, query }: TaskCall): Promise<{ routing: RecordTaskRoutingDecision }> {
  const id = params[0]!;
  taskOf(ctx, id);
  const environment = await routingEnvironment(ctx, environmentFrom(query));
  const routing = taskRoutingOf(ctx.db).resolve(id, environment, needsFrom(query));
  if (!routing) throw new HttpError(404, "Task not found.");
  return { routing };
}

/** Desktop writers preserve the exact selector they reviewed, including the absence of a selector. */
function taskWriteCheck(call: TaskCall, record: OneDbRecord) {
  const { ctx, body } = call;
  const key = workspaceKey(ctx.db);
  const observed = JSON.stringify(record.properties.taskExecutionTarget);
  if (Object.hasOwn(body, "expectedRouting")) {
    const expected = body.expectedRouting === null ? null : parseTaskExecutionTarget(body.expectedRouting);
    if (JSON.stringify(expected) !== JSON.stringify(readTaskExecutionTarget(record))) throw new HttpError(409, "The task execution target changed. Refresh it before changing it again.");
  }
  const check = () => {
    call.signal?.throwIfAborted();
    if (ctx.recoveryOnly || ctx.workspaceKey !== key || workspaceKey(ctx.db) !== key || (call.workspaceSeen !== undefined && call.workspaceSeen !== key))
      throw new HttpError(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
    if (JSON.stringify(taskOf(ctx, record.id).properties.taskExecutionTarget) !== observed)
      throw new HttpError(409, "The task execution target changed. Refresh it before changing it again.");
  };
  check();
  return check;
}

/**
 * The user's choice of who runs a task: `{ target: "delegate", assignee }`, `{ target: "auto" }`, `local` or `cloud`.
 * The body is the selector plus an optional `expectedRouting` reviewed by the desktop (null for no stored selector);
 * unknown selector fields are refused. The selector is kept on the record as the desktop
 * UI's change, and the decision it makes now is kept in the routing audit log.
 */
export async function setTaskRouting(call: TaskCall): Promise<{ routing: RecordTaskRoutingDecision; audit: TaskRoutingAuditRecord }> {
  const { ctx, params, body } = call, id = params[0]!;
  const { expectedRouting: _expected, ...selector } = body;
  const spec = parseTaskExecutionTarget(selector);
  const check = taskWriteCheck(call, taskOf(ctx, id));
  const store = taskRoutingOf(ctx.db);
  const environment = await routingEnvironment(ctx, {});
  return ctx.db.transaction(() => {
    check();
    const updated = store.set(id, spec, { actor: UI_ACTOR });
    if (!updated) throw new HttpError(404, "Task not found.");
    const routing = resolveRecordTaskRouting(updated, environment);
    const audit = store.recordAudit(routing, { actor: UI_ACTOR });
    return { routing, audit };
  });
}

/** Clears the task's selector so it routes as Auto again, and keeps that decision in the routing audit log. */
export async function clearTaskRouting(call: TaskCall): Promise<{ routing: RecordTaskRoutingDecision; audit: TaskRoutingAuditRecord }> {
  const { ctx, params } = call, id = params[0]!;
  const check = taskWriteCheck(call, taskOf(ctx, id));
  const store = taskRoutingOf(ctx.db);
  const environment = await routingEnvironment(ctx, {});
  return ctx.db.transaction(() => {
    check();
    const updated = store.clear(id, { actor: UI_ACTOR });
    if (!updated) throw new HttpError(404, "Task not found.");
    const routing = resolveRecordTaskRouting(updated, environment);
    const audit = store.recordAudit(routing, { actor: UI_ACTOR });
    return { routing, audit };
  });
}

/**
 * Routes the waiting tasks together under one set of conditions, such as a switch to offline, private-only or a changed
 * cloud quota. `ids` names the tasks (tasks that are not `done` or `archived` when omitted); `environment` holds the
 * conditions and `needs` maps a task id to what that task needs (`requiresLocal`, `localOnly`, `privateOnly`,
 * `offline`). With `record: true` every decision is kept in the routing audit log; otherwise nothing is written.
 */
export async function planTaskRouting({ ctx, body }: TaskCall): Promise<{ plan: TaskRoutingPlan; recorded: number }> {
  const ids = optStrings(body, "ids");
  const environment = await routingEnvironment(ctx, body.environment === undefined
    ? {} : environmentFrom(asObject(body.environment, "environment"), { strict: true, prefix: "environment." }));
  const needsBody = body.needs === undefined ? {} : asObject(body.needs, "needs");
  const records = ids === undefined
    ? ctx.db.listRecords({ type: "task" }).filter(({ status }) => WAITING_STATUSES.includes(status))
    : ids.map((id) => taskOf(ctx, id));
  const known = new Set(records.map(({ id }) => id));
  const needsById = new Map<string, TaskRoutingNeeds>();
  for (const [id, raw] of Object.entries(needsBody)) {
    if (!known.has(id)) throw new InputError(`needs names a task that is not in this plan: ${id.slice(0, 100)}.`);
    needsById.set(id, needsFrom(asObject(raw, `needs.${id.slice(0, 100)}`), { strict: true, prefix: `needs.${id.slice(0, 40)}.` }));
  }
  const tasks: TaskRoutingPlanTask[] = records.map((record) => ({ record, ...(needsById.has(record.id) && { needs: needsById.get(record.id)! }) }));
  const plan = buildTaskRoutingPlan(tasks, environment);
  let recorded = 0;
  if (optBoolean(body, "record") === true) {
    const store = taskRoutingOf(ctx.db), at = new Date();
    recorded = ctx.db.transaction(() => plan.decisions.reduce((count, decision) => {
      store.recordAudit(decision, { actor: UI_ACTOR, at });
      return count + 1;
    }, 0));
  }
  return { plan, recorded };
}

/** A page cursor: the row id of the last entry of the page before, as whole digits. */
function beforeOf(query: Input): number | undefined {
  const raw = query.before;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || !/^\d{1,15}$/.test(raw)) throw new InputError("before must be a whole number.");
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new InputError("before must be a whole number.");
  return value;
}

/**
 * One page of the most recent kept routing decisions, newest first, bounded by the store (50 by default, 200 at most).
 * `before` is the `nextBefore` of the page before; the response carries `nextBefore` when an older page exists.
 */
export function listTaskRoutingAudit({ ctx, query }: TaskCall): TaskRoutingAuditPage {
  const limit = optCount(query, "limit"), recordId = optString(query, "recordId"), before = beforeOf(query);
  return taskRoutingOf(ctx.db).listAudit({
    ...(limit !== undefined && { limit }),
    ...(recordId !== undefined && { recordId }),
    ...(before !== undefined && { before }),
  });
}

/** The routing summary: task selector counts and kept audit decisions, with the workspace's own conditions now. */
export interface TaskRoutingRouteSummary extends TaskRoutingSummary {
  /** The conditions around tasks now, as a flat snapshot; quota headroom is `"unknown"` without a fresh signal. */
  environment: TaskRoutingEnvironmentSnapshot;
}

/**
 * `GET /api/tasks/routing/summary`: how many One DB tasks keep each selector (`delegate` / `auto` / `local` /
 * `cloud`), how many have no selector (`unassigned`, routed as Auto) or an unreadable one (`invalid`), how many routing
 * decisions were kept in the audit log in the last 24 hours and 7 days (in total and per resolved target), and the
 * workspace's own routing conditions now. One instant is used for the conditions, the 24h/7d windows and
 * `generatedAt`, so the snapshot and the counts describe the same moment; no caller "what if" applies, because this
 * is what the workspace's sources prove. A read: it writes nothing, creates no table, and never carries a task title,
 * body, path or token.
 */
export async function summarizeTaskRouting({ ctx }: TaskCall): Promise<TaskRoutingRouteSummary> {
  const now = new Date();
  const environment = taskRoutingEnvironmentOf(ctx.db, { models: await detectAvailableModels(), now });
  const summary = taskRoutingSummaryOf(ctx.db, { now });
  return { ...summary, environment: taskRoutingEnvironmentSnapshot(environment) };
}
