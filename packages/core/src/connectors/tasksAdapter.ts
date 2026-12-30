import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { ConnectorCapability } from "./registry.js";
import type { TaskDetail, TaskListsResult, TasksListResult, TasksReader } from "./tasks.js";

/**
 * The Google Tasks read-only connection adapter for the broker (#521, slice 3d of docs/research/connector-catalog.md).
 *
 * It exposes exactly the three read operations of `TasksReader` — `listTaskLists`, `listTasks` and `getTask` — and
 * nothing else. Adding, changing, completing and deleting tasks are not in this build: the adapter refuses any
 * capability but `read` and any action outside the three, and `ConnectionGrants` / the broker refuse `tasks` write
 * before an adapter is called. Every result keeps the provenance `tasks` from `TasksReader`: it is external data and
 * can never authorize an action. The only scope behind it is `tasks.readonly`.
 */

export const TASKS_READ_ACTIONS = ["listTaskLists", "listTasks", "getTask"] as const;
export type TasksReadAction = typeof TASKS_READ_ACTIONS[number];

export class TasksAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "TasksAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TasksAdapterError("The Tasks input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new TasksAdapterError(`Unexpected Tasks input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new TasksAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TasksAdapterError(`${field} must be text.`, "invalid_input");
  return value;
}

export class TasksReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "tasks";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: TasksReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? TASKS_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<TaskListsResult | TasksListResult | TaskDetail> {
    if (call.capability !== "read") {
      throw new TasksAdapterError("Tasks reading is the only capability in this build; writing is not available.", "not_available");
    }
    if (!(TASKS_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new TasksAdapterError("That is not a Google Tasks read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "listTaskLists") {
      assertKeys(input, ["maxResults", "pageToken"]);
      const maxResults = optionalNumber(input.maxResults, "maxResults");
      const pageToken = optionalString(input.pageToken, "pageToken");
      return this.reader.listTaskLists({
        ...(maxResults !== undefined && { maxResults }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "listTasks") {
      assertKeys(input, ["taskListId", "maxResults", "pageToken"]);
      if (typeof input.taskListId !== "string") throw new TasksAdapterError("taskListId must be text.", "invalid_input");
      const maxResults = optionalNumber(input.maxResults, "maxResults");
      const pageToken = optionalString(input.pageToken, "pageToken");
      return this.reader.listTasks(input.taskListId, {
        ...(maxResults !== undefined && { maxResults }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "getTask") {
      assertKeys(input, ["taskListId", "taskId", "maxNotesChars"]);
      if (typeof input.taskListId !== "string") throw new TasksAdapterError("taskListId must be text.", "invalid_input");
      if (typeof input.taskId !== "string") throw new TasksAdapterError("taskId must be text.", "invalid_input");
      const maxNotesChars = optionalNumber(input.maxNotesChars, "maxNotesChars");
      return this.reader.getTask(input.taskListId, input.taskId, {
        ...(maxNotesChars !== undefined && { maxNotesChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new TasksAdapterError("That is not a Google Tasks read-only action.", "unknown_action");
  }
}
