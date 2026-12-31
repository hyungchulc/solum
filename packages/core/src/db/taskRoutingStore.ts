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

/** The label of a quota headroom signal: `"confirmed"` only for `true`, `"exhausted"` only for `false`, else `"unknown"`. */
export function quotaHeadroomLabel(value: QuotaHeadroomSignal): "confirmed" | "exhausted" | "unknown" {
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
    quotaHeadroom: quotaHeadroomLabel(environment.hasQuotaHeadroom),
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

const RESOLVED_TARGET_SQL = RESOLVED_TASK_EXECUTION_TARGETS.map((target) => `'${target}'`).join(", ");

/**
 * The routing audit log (#517, Slice 3). One row per routing decision kept; created with the store, and never synced or
 * restored. Only the fixed audit fields of `TaskRoutingAuditEntry` have a column: no title, body, other property or
 * credential can be stored.
 */
const TASK_ROUTING_AUDIT_TABLE = `
CREATE TABLE IF NOT EXISTS task_routing_audit (
  id INTEGER PRIMARY KEY,
  record_id TEXT NOT NULL,
  selected TEXT NOT NULL,
  defaulted INTEGER NOT NULL CHECK (defaulted IN (0, 1)),
  resolved TEXT NOT NULL CHECK (resolved IN (${RESOLVED_TARGET_SQL})),
  reason TEXT NOT NULL,
  detail TEXT NOT NULL,
  assignee TEXT,
  inputs TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  actor TEXT
);
CREATE INDEX IF NOT EXISTS idx_task_routing_audit_record ON task_routing_audit(record_id, id);`;

/** How many kept decisions a listing returns by default, and at most. */
export const TASK_ROUTING_AUDIT_LIMITS = { default: 50, max: 200 } as const;

/**
 * Safe bounds for pruning the routing audit log. Each bound is clamped into its range, so a call can never delete
 * decisions younger than a day or cut the kept history below the newest 100 rows.
 */
export const TASK_ROUTING_AUDIT_PRUNE_LIMITS = {
  maxAgeDays: { default: 90, min: 1, max: 36_500 },
  maxRows: { default: 10_000, min: 100, max: 1_000_000 },
} as const;

const DAY_MS = 86_400_000;

/** One decision kept in `task_routing_audit`, with its row number. The newest row has the highest id. */
export interface TaskRoutingAuditRecord extends TaskRoutingAuditEntry {
  id: number;
}

export interface TaskRoutingAuditListOptions {
  /** Newest first. Defaults to 50 and is bounded to 1..200. */
  limit?: number;
  /** Only the decisions kept for this task record. */
  recordId?: string;
  /**
   * Page cursor: only rows with a smaller row id than this are returned. Pass the `nextBefore` of the previous page.
   * Rows are ordered by the stable row id, so decisions kept meanwhile do not shift older pages.
   */
  before?: number;
}

/** One page of kept routing decisions, newest first. */
export interface TaskRoutingAuditPage {
  entries: TaskRoutingAuditRecord[];
  /** The id to pass as `before` for the next, older page. Absent on the last page. */
  nextBefore?: number;
}

export interface TaskRoutingAuditPruneOptions {
  /** Delete decisions made more than this many days before `now`. Defaults to 90; clamped to 1..36,500. */
  maxAgeDays?: number;
  /** Keep at most the newest this many decisions and delete the rest. Defaults to 10,000; clamped to 100..1,000,000. */
  maxRows?: number;
  /** Defaults to now. */
  now?: string | Date;
}

export interface TaskRoutingAuditPruneResult {
  /** How many kept decisions were deleted. */
  deleted: number;
}

function clampedPruneValue(value: unknown, range: { default: number; min: number; max: number }): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return range.default;
  return Math.min(range.max, Math.max(range.min, Math.floor(value)));
}

function auditRecordFromRow(row: Record<string, unknown>): TaskRoutingAuditRecord {
  const id = Number(row.id);
  const recordId = row.record_id;
  if (typeof recordId !== "string" || recordId.trim() === "") throw new TypeError("A stored routing audit row has no record id.");
  const selected = selectedOf(parseTaskExecutionTarget(row.selected));
  const resolved = row.resolved;
  if (typeof resolved !== "string" || !(RESOLVED_TASK_EXECUTION_TARGETS as readonly string[]).includes(resolved)) {
    throw new TypeError("A stored routing audit row has an unknown resolved target.");
  }
  const reason = row.reason, detail = row.detail;
  if (typeof reason !== "string" || reason.trim() === "") throw new TypeError("A stored routing audit row has no reason.");
  if (typeof detail !== "string" || detail.trim() === "") throw new TypeError("A stored routing audit row has no explanation.");
  const assignee = row.assignee === null ? undefined : row.assignee;
  if (assignee !== undefined && (typeof assignee !== "string" || assignee.trim() === "")) {
    throw new TypeError("A stored routing audit row has a bad assignee.");
  }
  let inputs: unknown;
  try {
    inputs = JSON.parse(String(row.inputs));
  } catch {
    throw new TypeError("A stored routing audit row has unreadable inputs.");
  }
  if (typeof inputs !== "object" || inputs === null || Array.isArray(inputs)) {
    throw new TypeError("A stored routing audit row has unreadable inputs.");
  }
  if (typeof row.decided_at !== "string" || row.decided_at.trim() === "") throw new TypeError("A stored routing audit row has no time.");
  const actor = row.actor === null ? undefined : checkedActor(row.actor);
  return {
    id,
    recordId,
    selected,
    defaulted: row.defaulted === 1,
    resolved: resolved as ResolvedTaskExecutionTarget,
    reason: reason as TaskRoutingReason,
    detail,
    ...(assignee !== undefined && { assignee }),
    inputs: auditInputs(inputs as TaskRoutingDecisionInputs),
    at: isoTime(row.decided_at),
    ...(actor !== undefined && { actor }),
  };
}

export interface TaskRoutingStoreWriteOptions {
  /** Recorded in the record's change history when given, as OneDb.updateRecord does. */
  actor?: string;
}

/** The execution target that One DB tasks keep in their own record, read and written through OneDb. */
export class TaskRoutingStore {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(TASK_ROUTING_AUDIT_TABLE);
  }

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
      return this.db.updateOwnRecord(recordId, { properties: { ...record.properties, [TASK_EXECUTION_TARGET_PROPERTY]: text } }, actor);
    });
  }

  /** Removes the stored selector, so the task is routed as Auto again. Returns the record, or null when it is missing. */
  clear(recordId: string, options: TaskRoutingStoreWriteOptions = {}): OneDbRecord | null {
    const actor = checkedActor(options.actor);
    return this.db.transaction(() => {
      const record = this.db.getRecord(recordId);
      if (!record) return null;
      if (!Object.hasOwn(record.properties, TASK_EXECUTION_TARGET_PROPERTY)) return record;
      return this.db.updateOwnRecord(recordId, { properties: withoutTaskExecutionTarget(record.properties) }, actor);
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

  /**
   * Keeps one routing decision in `task_routing_audit`. The entry is built by `buildTaskRoutingAuditEntry`, which copies
   * only the audit fields, so a title, body, other property or credential beside the decision never comes in. Returns
   * the entry with its row id.
   */
  recordAudit(decision: RecordTaskRoutingDecision, options: TaskRoutingAuditOptions = {}): TaskRoutingAuditRecord {
    const entry = buildTaskRoutingAuditEntry(decision, options);
    const inserted = this.db.sqlite.prepare(`INSERT INTO task_routing_audit
      (record_id, selected, defaulted, resolved, reason, detail, assignee, inputs, decided_at, actor)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(entry.recordId, JSON.stringify(entry.selected), entry.defaulted ? 1 : 0, entry.resolved, entry.reason, entry.detail,
        entry.assignee ?? null, JSON.stringify(entry.inputs), entry.at, entry.actor ?? null);
    return { id: Number(inserted.lastInsertRowid), ...entry };
  }

  /** Routes the stored record under the conditions given and keeps that decision. Null when there is no such record. */
  recordResolution(
    recordId: string,
    environment: TaskRoutingEnvironment = {},
    needs: TaskRoutingNeeds = {},
    options: TaskRoutingAuditOptions = {},
  ): TaskRoutingAuditRecord | null {
    return this.db.transaction(() => {
      const decision = this.resolve(recordId, environment, needs);
      return decision ? this.recordAudit(decision, options) : null;
    });
  }

  /**
   * One page of the most recent kept routing decisions, newest first. `limit` defaults to 50 and is bounded to 1..200;
   * `recordId` narrows the list to one task; `before` returns only rows with a smaller row id than that cursor, and
   * `nextBefore` is present when an older page exists. Fails on a bad cursor, a bad record id or a row it cannot read
   * instead of guessing.
   */
  listAudit(options: TaskRoutingAuditListOptions = {}): TaskRoutingAuditPage {
    const raw = options.limit;
    const limit = typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(TASK_ROUTING_AUDIT_LIMITS.max, Math.max(1, Math.floor(raw))) : TASK_ROUTING_AUDIT_LIMITS.default;
    const recordId = options.recordId;
    if (recordId !== undefined && (typeof recordId !== "string" || recordId.trim() === "")) {
      throw new TypeError("The record id to list routing audit entries for cannot be empty.");
    }
    const before = options.before;
    if (before !== undefined && (typeof before !== "number" || !Number.isSafeInteger(before) || before < 0)) {
      throw new TypeError("The before cursor must be a non-negative whole number.");
    }
    const where: string[] = [], values: (string | number)[] = [];
    if (recordId !== undefined) {
      where.push("record_id = ?");
      values.push(recordId);
    }
    if (before !== undefined) {
      where.push("id < ?");
      values.push(before);
    }
    const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
    // One extra row says whether an older page exists without counting the rest of the table.
    const rows = this.db.sqlite.prepare(`SELECT * FROM task_routing_audit ${clause} ORDER BY id DESC LIMIT ?`)
      .all(...values, limit + 1) as Record<string, unknown>[];
    const entries = rows.slice(0, limit).map(auditRecordFromRow);
    return { entries, ...(rows.length > limit && { nextBefore: entries.at(-1)!.id }) };
  }

  /**
   * Deletes kept routing decisions older than `maxAgeDays` and any beyond the newest `maxRows`; an omitted bound uses
   * its default (90 days, 10,000 rows). Both bounds are clamped to `TASK_ROUTING_AUDIT_PRUNE_LIMITS`, so a call never
   * removes the newest kept rows or recent decisions. Only rows of `task_routing_audit` are deleted; records, their
   * title, body, properties and credentials are never read or touched. Returns how many rows were deleted.
   */
  pruneAudit(options: TaskRoutingAuditPruneOptions = {}): TaskRoutingAuditPruneResult {
    const now = Date.parse(isoTime(options.now));
    const ageDays = clampedPruneValue(options.maxAgeDays, TASK_ROUTING_AUDIT_PRUNE_LIMITS.maxAgeDays);
    const maxRows = clampedPruneValue(options.maxRows, TASK_ROUTING_AUDIT_PRUNE_LIMITS.maxRows);
    const cutoff = new Date(now - ageDays * DAY_MS).toISOString();
    const deleted = this.db.transaction(() => {
      const byAge = Number(this.db.sqlite.prepare("DELETE FROM task_routing_audit WHERE decided_at < ?").run(cutoff).changes);
      // The oldest row among the newest maxRows; NULL when there are fewer rows, so nothing is deleted then.
      const byRows = Number(this.db.sqlite.prepare(
        "DELETE FROM task_routing_audit WHERE id < (SELECT id FROM task_routing_audit ORDER BY id DESC LIMIT 1 OFFSET ?)",
      ).run(maxRows - 1).changes);
      return byAge + byRows;
    });
    return { deleted };
  }
}

/** Counts of One DB tasks by the selector each keeps on its record. No title, body, path or credential. */
export interface TaskSelectorCounts {
  delegate: number;
  auto: number;
  local: number;
  cloud: number;
}

/** How the workspace's One DB tasks are assigned: by stored selector, without one (routed as Auto), or unreadable. */
export interface TaskRoutingSummaryTasks {
  /** Every task record in One DB now. */
  total: number;
  /** Tasks whose stored selector names this target. `auto` includes Auto with an assignee. */
  assigned: TaskSelectorCounts;
  /** Tasks with no stored selector: they are routed as the default Auto. */
  unassigned: number;
  /** Tasks whose stored selector cannot be read (a corrupt value): counted as no target, never guessed. */
  invalid: number;
}

/** The routing audit log as counts: all kept decisions, the last day and week, and each resolved target. */
export interface TaskRoutingAuditSummary {
  total: number;
  /** Decisions kept in the last 24 hours up to `generatedAt` (the boundary itself included). */
  last24h: number;
  /** Decisions kept in the last 7 days up to `generatedAt` (the boundary itself included). */
  last7d: number;
  /** When the newest kept decision was made (UTC ISO 8601), or null when none is kept. */
  lastDecidedAt: string | null;
  /** Kept decisions by the target they resolved to (all time). */
  byResolved: Record<ResolvedTaskExecutionTarget, number>;
}

/**
 * The workspace's task routing summary (#517, Slice 6): task selector counts and routing audit counts at one instant.
 * It reads only the `properties` column of task records and `task_routing_audit` — never a title, body, tag, path or
 * credential — and creates no table: a read changes nothing.
 */
export interface TaskRoutingSummary {
  /** The one instant the 24h/7d audit windows and every count are taken at, as UTC ISO 8601. */
  generatedAt: string;
  tasks: TaskRoutingSummaryTasks;
  audit: TaskRoutingAuditSummary;
}

export interface TaskRoutingSummaryOptions {
  /** Defaults to now. */
  now?: string | Date;
}

/** Which bucket one stored task record belongs to: its selector target, unassigned (no selector) or invalid. */
function taskSelectorBucket(propertiesText: unknown): TaskExecutionTarget | "unassigned" | "invalid" {
  let properties: unknown = propertiesText;
  if (typeof propertiesText === "string") {
    try {
      properties = JSON.parse(propertiesText);
    } catch {
      return "invalid";
    }
  }
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) return "invalid";
  const record = properties as Record<string, unknown>;
  if (!Object.hasOwn(record, TASK_EXECUTION_TARGET_PROPERTY) || record[TASK_EXECUTION_TARGET_PROPERTY] === undefined) return "unassigned";
  try {
    return parseTaskExecutionTarget(record[TASK_EXECUTION_TARGET_PROPERTY]).target;
  } catch {
    return "invalid";
  }
}

/**
 * Summarizes task routing now: how many One DB tasks keep each selector (`delegate` / `auto` / `local` / `cloud`), how
 * many have none (`unassigned`, routed as Auto) or an unreadable one (`invalid`), and how many routing decisions were
 * kept in the audit log in the last 24 hours and 7 days, in total and per resolved target. `unassigned` and `invalid`
 * are never guessed into a target. Only the `properties` column of task records is read, and the audit table only
 * when it exists, so a read creates no table and never carries a title, body, path or credential. A bad `now` or a
 * stored audit row it cannot read throws instead of being counted.
 */
export function taskRoutingSummaryOf(db: OneDb, options: TaskRoutingSummaryOptions = {}): TaskRoutingSummary {
  const generatedAt = isoTime(options.now);
  const nowMs = Date.parse(generatedAt);
  const assigned: Record<TaskExecutionTarget, number> = { delegate: 0, auto: 0, local: 0, cloud: 0 };
  let total = 0, unassigned = 0, invalid = 0;
  const rows = db.sqlite.prepare("SELECT properties FROM records WHERE type = 'task'").all() as { properties: unknown }[];
  for (const row of rows) {
    total++;
    const bucket = taskSelectorBucket(row.properties);
    if (bucket === "unassigned") unassigned++;
    else if (bucket === "invalid") invalid++;
    else assigned[bucket]++;
  }
  const byResolved: Record<ResolvedTaskExecutionTarget, number> = { delegate: 0, local: 0, cloud: 0, manual_required: 0 };
  const audit: TaskRoutingAuditSummary = { total: 0, last24h: 0, last7d: 0, lastDecidedAt: null, byResolved };
  // Reading creates no table: a workspace that never kept a decision has an empty audit summary.
  if (db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'task_routing_audit'").get()) {
    const since24h = new Date(nowMs - DAY_MS).toISOString();
    const since7d = new Date(nowMs - 7 * DAY_MS).toISOString();
    const row = db.sqlite.prepare(
      "SELECT COUNT(*) AS total, MAX(decided_at) AS last, COALESCE(SUM(decided_at >= ?), 0) AS last24h, COALESCE(SUM(decided_at >= ?), 0) AS last7d FROM task_routing_audit",
    ).get(since24h, since7d) as { total: number; last: string | null; last24h: number; last7d: number };
    let last: string | null = null;
    if (typeof row.last === "string") {
      if (row.last.trim() === "") throw new TypeError("A stored routing audit row has no time.");
      if (Number.isNaN(Date.parse(row.last))) throw new TypeError("A stored routing audit row is not a valid date.");
      last = isoTime(row.last);
    }
    audit.total = Number(row.total);
    audit.last24h = Number(row.last24h);
    audit.last7d = Number(row.last7d);
    audit.lastDecidedAt = last;
    const grouped = db.sqlite.prepare("SELECT resolved, COUNT(*) AS n FROM task_routing_audit GROUP BY resolved").all() as { resolved: unknown; n: number }[];
    for (const group of grouped) {
      const resolved = group.resolved;
      if (typeof resolved !== "string" || !(RESOLVED_TASK_EXECUTION_TARGETS as readonly string[]).includes(resolved)) {
        throw new TypeError("A stored routing audit row has an unknown resolved target.");
      }
      byResolved[resolved as ResolvedTaskExecutionTarget] = Number(group.n);
    }
  }
  return { generatedAt, tasks: { total, assigned, unassigned, invalid }, audit };
}
