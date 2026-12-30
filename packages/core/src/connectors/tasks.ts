import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Tasks read-only for the Google account (#521, slice 3d of docs/research/connector-catalog.md): list the task
 * lists of the account (`tasklists.list`), list the tasks of one task list (`tasks.list`) and read one task
 * (`tasks.get`). The only scope the default consent asks for is the least-privilege `tasks.readonly`; the write scope
 * `tasks` stays listed for the consent text and is refused by the registry, the grant store and the broker in this
 * build. Two-way sync of Google Tasks with One DB records (the `google-tasks` reminders provider) stays in #144
 * (`src/reminders/reminders.ts`) and is not part of this file: here Solum only reads.
 *
 * Everything is bounded: at most `mostList` task lists or tasks per page (default 25), task list ids and task ids
 * validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded, a task list or task title cut at `title` characters,
 * and a task's notes returned only for one task (`getTask`), cut at `maxNotesChars` (500 by default, up to 2,000;
 * `notesLength` and `notesTruncated` say when it was cut).
 *
 * Everything that comes back was written by somebody else: every result carries the provenance `tasks`, which the
 * execution gate treats as untrusted data that cannot authorize an action. A task title or note is never an
 * instruction.
 */

export const TASKS_LIMITS = {
  taskListId: 256,
  taskId: 256,
  pageToken: 2000,
  title: 200,
  notes: 2000,
  position: 64,
  link: 2000,
  time: 40,
  defaultList: 25,
  mostList: 100,
  defaultNotesChars: 500,
  mostNotesChars: 2_000,
  /** Bytes of one answer that are read. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

export type TaskStatus = "needsAction" | "completed";

export interface TaskListSummary {
  /** Google's task list id. */
  id: string;
  title?: string;
  /** RFC 3339 timestamp, as Google gave it. */
  updated?: string;
  provenance: "tasks";
}

export interface TaskSummary {
  /** Google's task id. */
  id: string;
  taskListId: string;
  title?: string;
  /** `needsAction` or `completed`. */
  status?: TaskStatus;
  /** RFC 3339 timestamp: when the task is due. */
  due?: string;
  /** RFC 3339 timestamp: when the task was completed. */
  completed?: string;
  /** RFC 3339 timestamp: when the task was last changed. */
  updated?: string;
  /** Id of the parent task when this is a subtask. */
  parent?: string;
  position?: string;
  hidden?: boolean;
  deleted?: boolean;
  provenance: "tasks";
}

export interface TaskDetail extends TaskSummary {
  /** The task's notes: at most `maxNotesChars` characters. */
  notes?: string;
  /** Characters the notes had before the cut. */
  notesLength?: number;
  notesTruncated?: boolean;
  /** An `https:` link to open the task in Google Tasks. */
  webViewLink?: string;
  provenance: "tasks";
}

export interface TaskListsResult {
  taskLists: TaskListSummary[];
  nextPageToken?: string;
  provenance: "tasks";
}

export interface TasksListResult {
  taskListId: string;
  tasks: TaskSummary[];
  nextPageToken?: string;
  provenance: "tasks";
}

/** Tasks did not do its part. `waitMs`: Tasks asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class TasksError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const TASK_LIST_ID = /^[A-Za-z0-9_-]{1,256}$/;
const TASK_ID = /^[A-Za-z0-9_-]{1,256}$/;
const PAGE_TOKEN = /^[\x21-\x7e]{1,2000}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const NOTES_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const STATUSES = new Set<TaskStatus>(["needsAction", "completed"]);

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** One field as a single line: control characters and runs of blanks become one space, cut at `max`. */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : undefined;
}

/** Notes keep their line breaks; control characters other than line breaks and tabs are dropped. */
function cleanBlock(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").replace(NOTES_CONTROL, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

function taskListIdOf(value: unknown): string | undefined {
  return typeof value === "string" && TASK_LIST_ID.test(value) ? value : undefined;
}

function taskIdOf(value: unknown): string | undefined {
  return typeof value === "string" && TASK_ID.test(value) ? value : undefined;
}

function timeOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > TASKS_LIMITS.time) return undefined;
  return TIMESTAMP.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function linkOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > TASKS_LIMITS.link) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? value : undefined;
  } catch { return undefined; }
}

function countOf(value: number | undefined, fallback: number, most: number, name: string): number {
  const count = value ?? fallback;
  if (!Number.isInteger(count) || count < 1 || count > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return count;
}

function statusOf(value: unknown): TaskStatus | undefined {
  return typeof value === "string" && STATUSES.has(value as TaskStatus) ? value as TaskStatus : undefined;
}

function taskListOf(raw: unknown): TaskListSummary | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  const id = taskListIdOf(node.id);
  if (!id) return undefined;
  const title = cleanText(node.title, TASKS_LIMITS.title);
  const updated = timeOf(node.updated);
  return {
    id,
    ...(title && { title }),
    ...(updated && { updated }),
    provenance: "tasks",
  };
}

function taskOf(raw: unknown, taskListId: string): TaskSummary | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  const id = taskIdOf(node.id);
  if (!id) return undefined;
  const title = cleanText(node.title, TASKS_LIMITS.title);
  const status = statusOf(node.status);
  const due = timeOf(node.due);
  const completed = timeOf(node.completed);
  const updated = timeOf(node.updated);
  const parent = taskIdOf(node.parent);
  const position = cleanText(node.position, TASKS_LIMITS.position);
  return {
    id,
    taskListId,
    ...(title && { title }),
    ...(status && { status }),
    ...(due && { due }),
    ...(completed && { completed }),
    ...(updated && { updated }),
    ...(parent && { parent }),
    ...(position && { position }),
    ...(node.hidden === true && { hidden: true }),
    ...(node.deleted === true && { deleted: true }),
    provenance: "tasks",
  };
}

function taskDetailOf(raw: unknown, taskListId: string, maxNotesChars: number): TaskDetail | undefined {
  const summary = taskOf(raw, taskListId);
  if (!summary) return undefined;
  const node = raw as Record<string, unknown>;
  const detail: TaskDetail = { ...summary };
  const whole = cleanBlock(node.notes);
  if (whole) {
    detail.notes = whole.slice(0, maxNotesChars);
    detail.notesLength = whole.length;
    detail.notesTruncated = whole.length > maxNotesChars;
  }
  const webViewLink = linkOf(node.webViewLink);
  if (webViewLink) detail.webViewLink = webViewLink;
  return detail;
}

export interface TasksOptions {
  maxNotesChars?: number;
  now?: () => number;
}

export class TasksReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: TasksOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** The task lists of the account, a page at a time: id, title and when it last changed. */
  async listTaskLists(options: { maxResults?: number; pageToken?: string; signal?: AbortSignal } = {}): Promise<TaskListsResult> {
    this.assertConnected();
    const maxResults = countOf(options.maxResults, TASKS_LIMITS.defaultList, TASKS_LIMITS.mostList, "maxResults");
    if (options.pageToken !== undefined && (typeof options.pageToken !== "string" || !PAGE_TOKEN.test(options.pageToken))) throw new TypeError("That is not a Google Tasks page token.");

    const { body } = await this.call("/users/@me/lists", {
      maxResults: String(maxResults), ...(options.pageToken && { pageToken: options.pageToken }),
    }, { ...(options.signal && { signal: options.signal }) });
    const listed = Array.isArray(body.items) ? body.items as unknown[] : [];
    const taskLists: TaskListSummary[] = [];
    for (const entry of listed.slice(0, maxResults)) {
      const summary = taskListOf(entry);
      if (summary) taskLists.push(summary);
    }
    this.connected();
    const nextPageToken = typeof body.nextPageToken === "string" && PAGE_TOKEN.test(body.nextPageToken) ? body.nextPageToken : undefined;
    return { taskLists, ...(nextPageToken && { nextPageToken }), provenance: "tasks" };
  }

  /** The tasks of one task list, a page at a time: title, status, due and completed time, parent id. Notes are left for `getTask`. */
  async listTasks(taskListId: string, options: { maxResults?: number; pageToken?: string; signal?: AbortSignal } = {}): Promise<TasksListResult> {
    this.assertConnected();
    const id = taskListIdOf(taskListId);
    if (!id) throw new TypeError("That is not a Google Tasks list id.");
    const maxResults = countOf(options.maxResults, TASKS_LIMITS.defaultList, TASKS_LIMITS.mostList, "maxResults");
    if (options.pageToken !== undefined && (typeof options.pageToken !== "string" || !PAGE_TOKEN.test(options.pageToken))) throw new TypeError("That is not a Google Tasks page token.");

    const { body } = await this.call(`/lists/${encodeURIComponent(id)}/tasks`, {
      maxResults: String(maxResults), ...(options.pageToken && { pageToken: options.pageToken }),
    }, { ...(options.signal && { signal: options.signal }) });
    const listed = Array.isArray(body.items) ? body.items as unknown[] : [];
    const tasks: TaskSummary[] = [];
    for (const entry of listed.slice(0, maxResults)) {
      const summary = taskOf(entry, id);
      if (summary) tasks.push(summary);
    }
    this.connected();
    const nextPageToken = typeof body.nextPageToken === "string" && PAGE_TOKEN.test(body.nextPageToken) ? body.nextPageToken : undefined;
    return { taskListId: id, tasks, ...(nextPageToken && { nextPageToken }), provenance: "tasks" };
  }

  /** One task of one task list, with its notes bounded to `maxNotesChars`. */
  async getTask(taskListId: string, taskId: string, options: { maxNotesChars?: number; signal?: AbortSignal } = {}): Promise<TaskDetail> {
    this.assertConnected();
    const list = taskListIdOf(taskListId);
    if (!list) throw new TypeError("That is not a Google Tasks list id.");
    const task = taskIdOf(taskId);
    if (!task) throw new TypeError("That is not a Google Tasks task id.");
    const maxNotesChars = countOf(options.maxNotesChars ?? this.options.maxNotesChars, TASKS_LIMITS.defaultNotesChars, TASKS_LIMITS.mostNotesChars, "maxNotesChars");

    const { body } = await this.call(`/lists/${encodeURIComponent(list)}/tasks/${encodeURIComponent(task)}`, {}, { ...(options.signal && { signal: options.signal }) });
    this.connected();
    const detail = taskDetailOf(body, list, maxNotesChars);
    if (!detail) throw new TasksError("Google Tasks answered with a task Solum does not understand.", 200);
    return detail;
  }

  /** Tasks reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "tasks");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new TasksError("Tasks reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "tasks"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, query: Record<string, string | undefined>, options: { signal?: AbortSignal }): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.tasks.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.append(name, value);
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(options.signal && { signal: options.signal }), most: TASKS_LIMITS.answerBytes, within: TASKS_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Tasks' answer too; anything else means Tasks could not be reached.
      if (error instanceof TasksError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "Google Tasks could not be reached.";
      this.markError(text);
      throw new TasksError(text);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new TasksError("Google Tasks answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): TasksError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new TasksError("Google Tasks asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Tasks reading was not granted or was revoked at Google.", "tasks"); } catch { /* Already marked. */ }
      return new TasksError("Tasks reading was not granted. Connect Google Tasks again under Connections.", status, undefined, true);
    }
    const text = `Google Tasks answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a task list or a task is not there; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new TasksError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "tasks"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
