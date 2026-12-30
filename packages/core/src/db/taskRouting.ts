// What one One DB task says about who runs it, and how "Auto" chooses. No Node modules: the app can use it too.

export const TASK_EXECUTION_TARGETS = ["delegate", "auto", "local", "cloud"] as const;
export type TaskExecutionTarget = (typeof TASK_EXECUTION_TARGETS)[number];
export const RESOLVED_TASK_EXECUTION_TARGETS = ["delegate", "local", "cloud", "manual_required"] as const;
export type ResolvedTaskExecutionTarget = (typeof RESOLVED_TASK_EXECUTION_TARGETS)[number];

export const MAX_ASSIGNEE_LENGTH = 80;

/** What is kept for a task: the selector value, and the person when it is `delegate`. */
export interface TaskExecutionTargetSpec {
  target: TaskExecutionTarget;
  /** Required for `delegate`; with `auto`, a named person asks for delegation once automatic routing can proceed. */
  assignee?: string;
}

export type TaskRoutingReason =
  | "explicit_delegate"
  | "explicit_local"
  | "explicit_cloud"
  | "missing_assignee"
  | "invalid_assignee"
  | "requires_local"
  | "local_only"
  | "private_only"
  | "offline"
  | "local_unavailable"
  | "cloud_unavailable"
  | "cloud_quota_exhausted"
  | "cloud_quota_unknown"
  | "assignee_selected"
  | "cloud_selected";

/** `true` only when cloud headroom is confirmed. Missing, null, `"unknown"` and `false` all withhold cloud. */
export type QuotaHeadroomSignal = boolean | "unknown" | null | undefined;

export interface TaskRoutingInput {
  /** The selector value that the user chose. */
  target: TaskExecutionTarget;
  /** A named person. Required for `delegate`; with `auto`, it delegates once automatic routing can proceed. */
  assignee?: string;
  /** The task needs this computer's files, screen, workspace, installed CLIs or hardware. */
  requiresLocal?: boolean;
  /** Policy: the work may not leave this computer. */
  localOnly?: boolean;
  /** Policy: the task holds private data that must not be sent to a cloud agent. */
  privateOnly?: boolean;
  /** No network is available, or the task must run without it. */
  offline?: boolean;
  /** Whether a local executor exists. Missing means available. */
  localAvailable?: boolean;
  /** Whether an eligible connected cloud agent exists. Missing means available. */
  cloudAvailable?: boolean;
  /** Whether the cloud target has quota headroom. Only `true` is treated as headroom. */
  hasQuotaHeadroom?: QuotaHeadroomSignal;
}

export interface TaskExecutionResolution {
  target: ResolvedTaskExecutionTarget;
  reason: TaskRoutingReason;
  /** Fixed explanation for the user; it never contains task text or credentials. */
  detail: string;
  /** The trimmed assignee when the resolved target is `delegate`. */
  assignee?: string;
}

export function isTaskExecutionTarget(value: unknown): value is TaskExecutionTarget {
  return typeof value === "string" && (TASK_EXECUTION_TARGETS as readonly string[]).includes(value);
}

/** Trims a named assignee. Length counts characters, so a Korean or emoji name is not cut by UTF-16 units. */
export function parseAssignee(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("An assignee must be text.");
  const trimmed = value.trim();
  if (!trimmed) throw new TypeError("An assignee cannot be empty.");
  if ([...trimmed].length > MAX_ASSIGNEE_LENGTH) throw new TypeError(`An assignee can be at most ${MAX_ASSIGNEE_LENGTH} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new TypeError("An assignee cannot contain control characters.");
  return trimmed;
}

/** Reads a stored selector value, a plain object or its JSON text. Fails on anything ambiguous. */
export function parseTaskExecutionTarget(value: unknown): TaskExecutionTargetSpec {
  let raw = value;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) throw new TypeError("A task execution target cannot be empty.");
    if (text.startsWith("{")) {
      try {
        raw = JSON.parse(text) as unknown;
      } catch {
        throw new TypeError("A task execution target is not valid JSON.");
      }
    } else {
      if (!isTaskExecutionTarget(text)) throw new TypeError("Unknown task execution target.");
      if (text === "delegate") throw new TypeError('A "delegate" target needs an assignee.');
      return { target: text };
    }
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("A task execution target must be a target name or an object.");
  const given = raw as Record<string, unknown>;
  const unknown = Object.keys(given).find((key) => key !== "target" && key !== "assignee");
  if (unknown) throw new TypeError(`A task execution target has no "${unknown.slice(0, 40)}".`);
  if (!isTaskExecutionTarget(given.target)) throw new TypeError("Unknown task execution target.");
  const target = given.target;
  if (given.assignee !== undefined) {
    if (target === "local" || target === "cloud") throw new TypeError(`"${target}" cannot have an assignee.`);
    return { target, assignee: parseAssignee(given.assignee) };
  }
  if (target === "delegate") throw new TypeError('A "delegate" target needs an assignee.');
  return { target };
}

/** Canonical JSON text for a record property or an export. The key order and trimming are stable. */
export function serializeTaskExecutionTarget(value: TaskExecutionTarget | TaskExecutionTargetSpec): string {
  const spec = parseTaskExecutionTarget(value);
  return JSON.stringify(spec.assignee ? { target: spec.target, assignee: spec.assignee } : { target: spec.target });
}

type AssigneeCheck =
  | { ok: true; assignee: string }
  | { ok: false; reason: "missing_assignee" | "invalid_assignee"; detail: string };

function checkAssignee(value: unknown): AssigneeCheck {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return { ok: false, reason: "missing_assignee", detail: "Delegation needs a named assignee." };
  }
  if (typeof value !== "string") {
    return { ok: false, reason: "invalid_assignee", detail: `An assignee must be 1-${MAX_ASSIGNEE_LENGTH} characters of text.` };
  }
  try {
    return { ok: true, assignee: parseAssignee(value) };
  } catch {
    return { ok: false, reason: "invalid_assignee", detail: `An assignee must be 1-${MAX_ASSIGNEE_LENGTH} characters without control characters.` };
  }
}

const hasNamedAssignee = (value: unknown): boolean =>
  value !== undefined && value !== null && !(typeof value === "string" && value.trim() === "");

/** Local when it can run, otherwise an explicit manual choice; never a silent cloud send. */
function localOrManual(input: TaskRoutingInput, reason: TaskRoutingReason, why: string): TaskExecutionResolution {
  if (input.localAvailable === false) {
    return { target: "manual_required", reason, detail: `${why} No local executor is available, so choose a target manually.` };
  }
  return { target: "local", reason, detail: `${why} Using the local executor.` };
}

const LOCAL_CONSTRAINTS = [
  ["requiresLocal", "requires_local", "The task requires local execution."],
  ["localOnly", "local_only", "Local-only policy applies."],
  ["privateOnly", "private_only", "Private-only policy applies; the task must not be sent to a cloud agent."],
  ["offline", "offline", "The task must run offline."],
] as const;

/**
 * Decides who runs a task. Explicit `delegate`, `local` and `cloud` are honored, except that local-only and private
 * work is never sent to cloud and an unavailable explicit target asks for a manual choice. `auto` goes to the local
 * executor for local work, missing cloud availability, or cloud quota that is exhausted or unknown; otherwise it goes
 * to an explicit assignee (delegate) or an eligible cloud agent with confirmed headroom.
 */
export function resolveTaskExecutionTarget(input: TaskRoutingInput): TaskExecutionResolution {
  if (typeof input !== "object" || input === null) throw new TypeError("Task routing input must be an object.");
  const { target } = input;
  if (!isTaskExecutionTarget(target)) throw new TypeError("Unknown task execution target.");

  // Human delegation is separate from AI execution and does not consume cloud quota.
  if (target === "delegate") {
    const check = checkAssignee(input.assignee);
    if (!check.ok) return { target: "manual_required", reason: check.reason, detail: check.detail };
    return { target: "delegate", reason: "explicit_delegate", detail: "Assigned to the named assignee.", assignee: check.assignee };
  }

  // Local-only and private policies always win over cloud, including under Auto.
  const enforced = LOCAL_CONSTRAINTS.find(([flag]) => input[flag] === true);
  if (enforced && (target === "auto" || target === "cloud")) {
    const [, reason, why] = enforced;
    return localOrManual(input, reason, why);
  }

  if (target === "local") {
    if (input.localAvailable === false) {
      return { target: "manual_required", reason: "local_unavailable", detail: "Local execution was chosen, but no local executor is available; choose a target manually." };
    }
    return { target: "local", reason: "explicit_local", detail: "Local execution was chosen." };
  }

  const cloudAvailable = input.cloudAvailable !== false;
  if (target === "cloud") {
    if (!cloudAvailable) {
      return { target: "manual_required", reason: "cloud_unavailable", detail: "Cloud execution was chosen, but no eligible cloud agent is available; choose a target manually." };
    }
    return { target: "cloud", reason: "explicit_cloud", detail: "Cloud execution was chosen." };
  }

  if (!cloudAvailable) return localOrManual(input, "cloud_unavailable", "No eligible cloud agent is available.");
  if (input.hasQuotaHeadroom !== true) {
    const exhausted = input.hasQuotaHeadroom === false;
    return localOrManual(
      input,
      exhausted ? "cloud_quota_exhausted" : "cloud_quota_unknown",
      exhausted ? "Cloud quota headroom is exhausted." : "Cloud quota headroom is unknown.",
    );
  }
  if (hasNamedAssignee(input.assignee)) {
    const check = checkAssignee(input.assignee);
    if (!check.ok) return { target: "manual_required", reason: check.reason, detail: check.detail };
    return { target: "delegate", reason: "assignee_selected", detail: "An explicit assignee is set, so the task is delegated.", assignee: check.assignee };
  }
  return { target: "cloud", reason: "cloud_selected", detail: "Cloud has an eligible agent with confirmed quota headroom." };
}
