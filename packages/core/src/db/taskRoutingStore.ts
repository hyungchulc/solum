// Where a One DB task keeps who runs it, how its record is routed under the conditions around it, and what is kept of a
// decision. taskRouting.ts decides a target; this file adapts that decision to a One DB record without a schema change.

import type { OneDbRecord } from "../types.js";
import type { OneDb } from "./oneDb.js";
import {
  parseTaskExecutionTarget,
  resolveTaskExecutionTarget,
  RESOLVED_TASK_EXECUTION_TARGETS,
  serializeTaskExecutionTarget,
  type QuotaHeadroomSignal,
  type ResolvedTaskExecutionTarget,
  type TaskExecutionResolution,
  type TaskExecutionTarget,
  type TaskExecutionTargetSpec,
  type TaskRoutingInput,
  type TaskRoutingReason,
} from "./taskRouting.js";

/** The record property that keeps the selector, as the canonical JSON text of taskRouting.ts. */
export const TASK_EXECUTION_TARGET_PROPERTY = "taskExecutionTarget";

/** A task with no stored selector is routed as Auto, which never sends local-only or private work to cloud. */
export const DEFAULT_TASK_EXECUTION_TARGET: Readonly<TaskExecutionTargetSpec> = Object.freeze({ target: "auto" });

const MAX_ACTOR_LENGTH = 200;

type RecordWithProperties = Pick<OneDbRecord, "properties">;

/** Null when the record has no stored selector. Fails when the stored value is not a valid target, rather than guessing. */
export function readTaskExecutionTarget(record: RecordWithProperties): TaskExecutionTargetSpec | null {
  if (typeof record !== "object" || record === null || typeof record.properties !== "object" || record.properties === null || Array.isArray(record.properties)) {
    throw new TypeError("A record with properties is needed to read its execution target.");
  }
  if (!Object.hasOwn(record.properties, TASK_EXECUTION_TARGET_PROPERTY)) return null;
  const stored = record.properties[TASK_EXECUTION_TARGET_PROPERTY];
  if (stored === undefined) return null;
  return parseTaskExecutionTarget(stored);
}

/** A copy of `properties` that holds the selector as its canonical text. The input is not changed. */
export function withTaskExecutionTarget(
  properties: Record<string, unknown>,
  value: TaskExecutionTarget | TaskExecutionTargetSpec,
): Record<string, unknown> {
  const text = serializeTaskExecutionTarget(value);
  return { ...properties, [TASK_EXECUTION_TARGET_PROPERTY]: text };
}

/** A copy of `properties` without the selector. The input is not changed. */
export function withoutTaskExecutionTarget(properties: Record<string, unknown>): Record<string, unknown> {
  const next = { ...properties };
  delete next[TASK_EXECUTION_TARGET_PROPERTY];
  return next;
}

/** Conditions outside the record when a task is routed. */
export interface TaskRoutingEnvironment {
  /** Whether a local executor exists. Missing means available. */
  localAvailable?: boolean;
  /** Whether an eligible connected cloud agent exists. Missing means available. */
  cloudAvailable?: boolean;
  /** Only `true` is confirmed cloud quota headroom. Missing, `null` and `"unknown"` are unknown and withhold cloud. */
  hasQuotaHeadroom?: QuotaHeadroomSignal;
  /** No network now, or a policy that forbids it: tasks stay on this computer or ask for a choice. */
  offline?: boolean;
  /** A workspace-wide policy: no task goes to a cloud agent right now. */
  privateOnly?: boolean;
  /** A workspace-wide policy: the work may not leave this computer right now. */
  localOnly?: boolean;
}

/** What the task itself needs, beyond its stored selector. */
export interface TaskRoutingNeeds {
  /** The task needs this computer's files, screen, workspace, installed CLIs or hardware. */
  requiresLocal?: boolean;
  localOnly?: boolean;
  privateOnly?: boolean;
  offline?: boolean;
}

/** The inputs a decision used. It holds no title, body, tag or other record text. */
export interface TaskRoutingDecisionInputs {
  requiresLocal: boolean;
  localOnly: boolean;
  privateOnly: boolean;
  offline: boolean;
  localAvailable: boolean;
  cloudAvailable: boolean;
  /** `"confirmed"` only for `true`. Unknown quota is never treated as headroom. */
  quotaHeadroom: "confirmed" | "exhausted" | "unknown";
}

export interface RecordTaskRoutingDecision {
  recordId: string;
  /** The selector the record keeps, or the default Auto when none is stored. */
  spec: TaskExecutionTargetSpec;
  /** True when the record has no stored selector and Auto was used. */
  defaulted: boolean;
  resolution: TaskExecutionResolution;
  inputs: TaskRoutingDecisionInputs;
}

function quotaHeadroomOf(value: QuotaHeadroomSignal): "confirmed" | "exhausted" | "unknown" {
  return value === true ? "confirmed" : value === false ? "exhausted" : "unknown";
}

function decisionInputsFor(needs: TaskRoutingNeeds, environment: TaskRoutingEnvironment): TaskRoutingDecisionInputs {
  return {
    requiresLocal: needs.requiresLocal === true,
    localOnly: needs.localOnly === true || environment.localOnly === true,
    privateOnly: needs.privateOnly === true || environment.privateOnly === true,
    offline: needs.offline === true || environment.offline === true,
    localAvailable: environment.localAvailable !== false,
    cloudAvailable: environment.cloudAvailable !== false,
    quotaHeadroom: quotaHeadroomOf(environment.hasQuotaHeadroom),
  };
}

/** The pure resolver input for a selector under a task's needs and the conditions around it. */
export function taskRoutingInputFor(
  spec: TaskExecutionTargetSpec,
  needs: TaskRoutingNeeds = {},
  environment: TaskRoutingEnvironment = {},
): TaskRoutingInput {
  const parsed = parseTaskExecutionTarget(spec);
  const inputs = decisionInputsFor(needs, environment);
  return {
    target: parsed.target,
    ...(parsed.assignee !== undefined && { assignee: parsed.assignee }),
    requiresLocal: inputs.requiresLocal,
    localOnly: inputs.localOnly,
    privateOnly: inputs.privateOnly,
    offline: inputs.offline,
    localAvailable: inputs.localAvailable,
    cloudAvailable: inputs.cloudAvailable,
    hasQuotaHeadroom: inputs.quotaHeadroom === "confirmed" ? true : inputs.quotaHeadroom === "exhausted" ? false : "unknown",
  };
}

/**
 * Routes one task record: its stored selector (Auto when none is stored) with the task's needs and the conditions around
 * it. Fails on a record that is not a task and on a stored selector that cannot be read, instead of guessing a target.
 */
export function resolveRecordTaskRouting(
  record: Pick<OneDbRecord, "id" | "type" | "properties">,
  environment: TaskRoutingEnvironment = {},
  needs: TaskRoutingNeeds = {},
): RecordTaskRoutingDecision {
  if (typeof record !== "object" || record === null) throw new TypeError("A task record is needed for routing.");
  if (record.type !== "task") throw new TypeError("Only a task record has an execution target routing decision.");
  if (typeof record.id !== "string" || record.id.trim() === "") throw new TypeError("A task record needs an id to be routed.");
  const stored = readTaskExecutionTarget(record);
  const spec: TaskExecutionTargetSpec = stored ?? { target: DEFAULT_TASK_EXECUTION_TARGET.target };
  const resolution = resolveTaskExecutionTarget(taskRoutingInputFor(spec, needs, environment));
  return { recordId: record.id, spec, defaulted: stored === null, resolution, inputs: decisionInputsFor(needs, environment) };
}

/** What is kept of one routing decision: fixed codes and the fixed explanation, without task text or credentials. */
export interface TaskRoutingAuditEntry {
  recordId: string;
  /** The selector that was routed, with its assignee when there is one. */
  selected: TaskExecutionTargetSpec;
  /** True when Auto was used because the record had no stored selector. */
  defaulted: boolean;
  resolved: ResolvedTaskExecutionTarget;
  reason: TaskRoutingReason;
  /** Fixed explanation from the resolver. It never contains record text or credentials. */
  detail: string;
  /** The trimmed assignee when the resolved target is `delegate`. */
  assignee?: string;
  inputs: TaskRoutingDecisionInputs;
  /** When the decision was made, as a UTC ISO 8601 time. */
  at: string;
  actor?: string;
}

export interface TaskRoutingAuditOptions {
  /** Defaults to now. */
  at?: string | Date;
  actor?: string;
}

function isoTime(value: string | Date | undefined): string {
  const date = value === undefined ? new Date() : value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("The audit time is not a valid date.");
  return date.toISOString();
}

function checkedActor(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TypeError("An actor must be text.");
  const trimmed = value.trim();
  if (!trimmed) throw new TypeError("An actor cannot be empty.");
  if ([...trimmed].length > MAX_ACTOR_LENGTH) throw new TypeError(`An actor can be at most ${MAX_ACTOR_LENGTH} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new TypeError("An actor cannot contain control characters.");
  return trimmed;
}

function auditInputs(inputs: TaskRoutingDecisionInputs | undefined): TaskRoutingDecisionInputs {
  return {
    requiresLocal: inputs?.requiresLocal === true,
    localOnly: inputs?.localOnly === true,
    privateOnly: inputs?.privateOnly === true,
    offline: inputs?.offline === true,
    localAvailable: inputs?.localAvailable !== false,
    cloudAvailable: inputs?.cloudAvailable !== false,
    quotaHeadroom: inputs?.quotaHeadroom === "confirmed" || inputs?.quotaHeadroom === "exhausted" ? inputs.quotaHeadroom : "unknown",
  };
}

function selectedOf(spec: TaskExecutionTargetSpec): TaskExecutionTargetSpec {
  return spec.assignee !== undefined ? { target: spec.target, assignee: spec.assignee } : { target: spec.target };
}

/**
 * Builds what is kept of a routing decision. Only the known fields are copied, so a title, body, tag, property or
 * credential beside the decision never comes into the entry.
 */
export function buildTaskRoutingAuditEntry(decision: RecordTaskRoutingDecision, options: TaskRoutingAuditOptions = {}): TaskRoutingAuditEntry {
  if (typeof decision !== "object" || decision === null) throw new TypeError("A routing decision is needed for an audit entry.");
  if (typeof decision.recordId !== "string" || decision.recordId.trim() === "") throw new TypeError("An audit entry needs a record id.");
  const resolution = decision.resolution;
  if (typeof resolution !== "object" || resolution === null) throw new TypeError("A routing decision is needed for an audit entry.");
  if (!(RESOLVED_TASK_EXECUTION_TARGETS as readonly string[]).includes(resolution.target)) throw new TypeError("Unknown resolved execution target.");
  if (typeof resolution.reason !== "string" || (resolution.reason as string).trim() === "") throw new TypeError("An audit entry needs a reason.");
  if (typeof resolution.detail !== "string" || resolution.detail.trim() === "") throw new TypeError("An audit entry needs an explanation.");
  const actor = checkedActor(options.actor);
  const selected = selectedOf(parseTaskExecutionTarget(decision.spec));
  return {
    recordId: decision.recordId,
    selected,
    defaulted: decision.defaulted === true,
    resolved: resolution.target,
    reason: resolution.reason,
    detail: resolution.detail,
    ...(resolution.assignee !== undefined && { assignee: resolution.assignee }),
    inputs: auditInputs(decision.inputs),
    at: isoTime(options.at),
    ...(actor !== undefined && { actor }),
  };
}

/** Canonical JSON text of an audit entry with a fixed key order. Only the audit fields are written. */
export function serializeTaskRoutingAuditEntry(entry: TaskRoutingAuditEntry): string {
  if (typeof entry !== "object" || entry === null) throw new TypeError("An audit entry must be an object.");
  if (typeof entry.recordId !== "string" || entry.recordId.trim() === "") throw new TypeError("An audit entry needs a record id.");
  if (!(RESOLVED_TASK_EXECUTION_TARGETS as readonly string[]).includes(entry.resolved)) throw new TypeError("Unknown resolved execution target.");
  if (typeof entry.detail !== "string" || entry.detail.trim() === "") throw new TypeError("An audit entry needs an explanation.");
  const selected = selectedOf(parseTaskExecutionTarget(entry.selected));
  const ordered = {
    recordId: entry.recordId,
    selected,
    defaulted: entry.defaulted === true,
    resolved: entry.resolved,
    reason: entry.reason,
    detail: entry.detail,
    ...(entry.assignee !== undefined && { assignee: entry.assignee }),
    inputs: auditInputs(entry.inputs),
    at: isoTime(entry.at),
    ...(entry.actor !== undefined && { actor: checkedActor(entry.actor) }),
  };
  return JSON.stringify(ordered);
}

export interface TaskRoutingPlanTask {
  record: Pick<OneDbRecord, "id" | "type" | "properties">;
  needs?: TaskRoutingNeeds;
}

export interface TaskRoutingReasonCount {
  reason: TaskRoutingReason;
  resolved: ResolvedTaskExecutionTarget;
  count: number;
}

export interface TaskRoutingPlan {
  /** One decision per task, in the order given. */
  decisions: RecordTaskRoutingDecision[];
  /** How many tasks resolved to each target. */
  counts: Record<ResolvedTaskExecutionTarget, number>;
  /** One row per reason and resolved target, most tasks first, then by reason and target. */
  reasons: TaskRoutingReasonCount[];
}

/**
 * Routes the waiting tasks together under one set of conditions, such as a switch to offline, private-only or a changed
 * cloud quota. Fails on a record that is not a task, a selector that cannot be read, or the same record twice.
 */
export function planTaskRouting(tasks: readonly TaskRoutingPlanTask[], environment: TaskRoutingEnvironment = {}): TaskRoutingPlan {
  if (!Array.isArray(tasks)) throw new TypeError("A routing plan needs a list of tasks.");
  const seen = new Set<string>();
  const decisions: RecordTaskRoutingDecision[] = [];
  for (const task of tasks) {
    if (typeof task !== "object" || task === null) throw new TypeError("Each task in a plan needs a record.");
    const decision = resolveRecordTaskRouting(task.record, environment, task.needs ?? {});
    if (seen.has(decision.recordId)) throw new TypeError("A routing plan lists a task record more than once.");
    seen.add(decision.recordId);
    decisions.push(decision);
  }
  const counts: Record<ResolvedTaskExecutionTarget, number> = { delegate: 0, local: 0, cloud: 0, manual_required: 0 };
  const byReason = new Map<string, TaskRoutingReasonCount>();
  for (const { resolution } of decisions) {
    counts[resolution.target]++;
    const key = `${resolution.reason}\n${resolution.target}`;
    const found = byReason.get(key);
    if (found) found.count++;
    else byReason.set(key, { reason: resolution.reason, resolved: resolution.target, count: 1 });
  }
  const reasons = [...byReason.values()].sort(
    (a, b) => b.count - a.count || a.reason.localeCompare(b.reason) || a.resolved.localeCompare(b.resolved),
  );
  return { decisions, counts, reasons };
}

export interface TaskRoutingStoreWriteOptions {
  /** Recorded in the record's change history when given, as OneDb.updateRecord does. */
  actor?: string;
}

/** The execution target that One DB tasks keep in their own record, read and written through OneDb. */
export class TaskRoutingStore {
  constructor(private readonly db: OneDb) {}

  /** Null when the record is missing, is not a task, or has no stored selector. Fails on a value it cannot read. */
  get(recordId: string): TaskExecutionTargetSpec | null {
    const record = this.db.getRecord(recordId);
    if (!record || record.type !== "task") return null;
    return readTaskExecutionTarget(record);
  }

  /**
   * Stores a selector on a task. Returns the record as it is now, or null when no record has that id. Fails before
   * writing on an invalid selector or a record that is not a task. Storing the same value again changes nothing.
   */
  set(
    recordId: string,
    value: TaskExecutionTarget | TaskExecutionTargetSpec,
    options: TaskRoutingStoreWriteOptions = {},
  ): OneDbRecord | null {
    const text = serializeTaskExecutionTarget(value);
    const actor = checkedActor(options.actor);
    return this.db.transaction(() => {
      const record = this.db.getRecord(recordId);
      if (!record) return null;
      if (record.type !== "task") throw new TypeError("Only a task record can have an execution target.");
      if (record.properties[TASK_EXECUTION_TARGET_PROPERTY] === text) return record;
      return this.db.updateRecord(recordId, { properties: { ...record.properties, [TASK_EXECUTION_TARGET_PROPERTY]: text } }, actor);
    });
  }

  /** Removes the stored selector, so the task is routed as Auto again. Returns the record, or null when it is missing. */
  clear(recordId: string, options: TaskRoutingStoreWriteOptions = {}): OneDbRecord | null {
    const actor = checkedActor(options.actor);
    return this.db.transaction(() => {
      const record = this.db.getRecord(recordId);
      if (!record) return null;
      if (!Object.hasOwn(record.properties, TASK_EXECUTION_TARGET_PROPERTY)) return record;
      return this.db.updateRecord(recordId, { properties: withoutTaskExecutionTarget(record.properties) }, actor);
    });
  }

  /** Resolves a stored record's routing now. Null when there is no such record. */
  resolve(
    recordId: string,
    environment: TaskRoutingEnvironment = {},
    needs: TaskRoutingNeeds = {},
  ): RecordTaskRoutingDecision | null {
    const record = this.db.getRecord(recordId);
    return record ? resolveRecordTaskRouting(record, environment, needs) : null;
  }
}
