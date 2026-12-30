import { told } from "../texts.js";
import type { ReminderDraft, ReminderFields, ReminderItem, ReminderList, ReminderPriority, ReminderProvider } from "../reminders/reminders.js";
import type { CalDav } from "./caldav.js";
import { parseIcs, type IcsDateTime, type IcsTodo } from "./ics.js";
import { CalendarError } from "./provider.js";
import { knownZone, momentOf, wallAt } from "./recurrence.js";

/** As much as the parser takes. A text of that length may have been cut, so it is never written back. */
const MOST = { title: 2000, notes: 20_000 };
/** Both sides are compared like this, so that a line end or a space at the end is no change. */
const clean = (text: string, most: number) => text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").slice(0, most).trim();
export const cleanTitle = (text: string) => clean(text, MOST.title);
export const cleanNotes = (text: string) => clean(text, MOST.notes) || undefined;

/** A task as its file has it. */
export interface TaskFile {
  href: string; etag?: string; text: string; todo: IcsTodo;
  /** It repeats, has more than one part, or something in it is not understood. So Solum reads it and never writes it. */
  onlyRead: boolean;
  completed: boolean; cancelled: boolean; started: boolean;
  /** When it was changed last there. Missing when the server does not say. */
  changedAt?: string; completedAt?: string;
}

const atOf = ({ value, kind }: IcsDateTime) => Date.parse(kind === "date" ? `${value}T00:00:00Z` : `${value.replace(/:60$/, ":59")}Z`);
/** The zone that the time on the wall is of. A time without one is a time of this computer. Undefined for a zone that Solum does not know. */
const zoneOf = ({ utc, timeZone }: IcsDateTime, here: string) => (utc ? "UTC" : timeZone === undefined ? here : knownZone(timeZone));
const PRIORITIES = (value = 0): ReminderPriority => (!value ? "none" : value < 5 ? "high" : value === 5 ? "medium" : "low");
const NUMBERS: Record<ReminderPriority, string | null> = { none: null, high: "PRIORITY:1", medium: "PRIORITY:5", low: "PRIORITY:9" };

/** A deadline in one form: a day, or a moment to the second. Undefined when it is neither. */
export function deadline(value: string): string | undefined {
  const at = Date.parse(value), text = Number.isNaN(at) ? "" : new Date(Math.floor(at / 1000) * 1000).toISOString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return text.startsWith(value) ? value : undefined;
  return /^\d{4}-/.test(text) ? text : undefined;
}

/** What a file has, or undefined when that is not one task that Solum can read. */
export function readTask({ href, etag, text = "" }: { href: string; etag?: string; text?: string }, here: string): { file: TaskFile; fields: ReminderFields } | undefined {
  let todos: IcsTodo[], skipped: number;
  try { ({ todos, skippedTodos: skipped } = parseIcs(text)); } catch { return undefined; }
  const whole = todos.filter(({ recurrenceId }) => !recurrenceId), [todo] = whole;
  if (skipped || whole.length !== 1 || !todo?.uid) return undefined;
  const zone = todo.due && zoneOf(todo.due, here), status = todo.status?.toUpperCase();
  if (todo.due && !zone) return undefined;
  const dueAt = todo.due && deadline(todo.due.kind === "date" ? todo.due.value : new Date(momentOf(atOf(todo.due), zone!)).toISOString());
  if (todo.due && !dueAt) return undefined;
  const title = cleanTitle(todo.summary), notes = cleanNotes(todo.description ?? ""), cancelled = status === "CANCELLED";
  // Without a status, the day on which it was done says the same.
  const completed = cancelled || status === "COMPLETED" || (!status && !!todo.completed);
  return {
    file: {
      href, etag, text, todo, completed, cancelled, started: status === "IN-PROCESS",
      onlyRead: !etag || todos.length > 1 || !!todo.recurrence || !!todo.duration || /^BEGIN:VTODO\s*$(?:(?!^END:VTODO)[^])*?^RDATE[;:]/im.test(text) || todo.summary.length >= MOST.title || (todo.description?.length ?? 0) >= MOST.notes,
      ...(todo.modified && { changedAt: new Date(atOf(todo.modified)).toISOString() }), ...(todo.completed && { completedAt: new Date(atOf(todo.completed)).toISOString() }),
    },
    fields: {
      title, ...(notes && { notes }), priority: PRIORITIES(todo.priority), completed,
      ...(dueAt && { dueAt }),
    },
  };
}

/** The same as when the server refuses it: this one stays as it is, and the others go on. */
const cannot = () => Object.assign(told(CalendarError, "This task cannot be changed at the server."), { status: 422 });
const escapeText = (text: string) => text.replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");
const compact = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d+/g, "");
const utc = (at: number) => compact(Math.floor(at / 1000) * 1000);

/** No line is longer than 75 bytes (RFC 5545, 3.1), and none ends inside of a letter. */
function fold(line: string): string {
  let out = "", bytes = 0;
  for (const letter of line) {
    const size = Buffer.byteLength(letter);
    if (bytes + size > 75) { out += "\r\n "; bytes = 1; }
    out += letter;
    bytes += size;
  }
  return out;
}

/**
 * Puts these lines of the task into the text and leaves every other one as it was written, such as alarms, zones and what only another
 * program knows. Null takes a property away. What stood beside a changed one, such as its language, was about the old text and goes with it.
 */
function edit(text: string, lines: Record<string, string | null>): string {
  const left = new Map(Object.entries(lines)), out: string[] = [], open: string[] = [], add = () => { for (const line of left.values()) if (line !== null) out.push(fold(line)); left.clear(); };
  // A line that goes on in the next ones stays together with them.
  for (const line of text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split(/\n(?![ \t])/)) {
    if (!line.trim()) continue;
    const name = /^[^:;]*/.exec(line.replace(/\n[ \t]/g, ""))![0].trim().toUpperCase(), inTask = open.at(-1) === "VTODO";
    // The properties of a task come before its alarms.
    if (inTask && (name === "BEGIN" || name === "END")) add();
    if (name === "BEGIN") open.push(line.slice(line.indexOf(":") + 1).trim().toUpperCase()); else if (name === "END") open.pop();
    else if (inTask && Object.hasOwn(lines, name)) {
      const next = left.get(name);
      if (next) out.push(fold(next));
      left.delete(name);
      continue;
    }
    out.push(line.replace(/\n/g, "\r\n"));
  }
  return `${out.join("\r\n")}\r\n`;
}

/** The lines for a deadline. It is written in the form that the task has already, and its start goes along when it would not come before it any more. */
function dates({ start, due }: Pick<IcsTodo, "start" | "due">, dueAt: string | undefined, here: string): Record<string, string | null> {
  const together = !!start && start.value === due?.value;
  if (!dueAt) return { DUE: null, ...(together && { DTSTART: null }) };
  const day = !dueAt.includes("T"), as = due ?? start, at = Date.parse(dueAt);
  let zone = as && as.kind !== "date" ? zoneOf(as, here) ?? "" : "UTC", form = as && as.kind !== "date" ? as : undefined;
  // A zone that is not known, or the hour that comes twice in autumn: only its first one can be written as a time on the wall.
  if (!zone || (!day && momentOf(wallAt(at, zone), zone) !== at)) { zone = "UTC"; form = undefined; }
  const wall = day ? at : wallAt(at, zone), line = (name: string, time: number) => (day ? `${name};VALUE=DATE:${compact(time).slice(0, 8)}`
    : !form || form.utc ? `${name}:${compact(time)}` : `${name}${form.timeZone === undefined ? "" : `;TZID=${/[:;,]/.test(form.timeZone) ? `"${form.timeZone}"` : form.timeZone}`}:${compact(time).slice(0, -1)}`);
  if (!start) return { DUE: line("DUE", wall) };
  const same = day === (start.kind === "date") && (day || (form?.utc === start.utc && form.timeZone === start.timeZone));
  if (same && !together && atOf(start) < wall) return { DUE: line("DUE", wall) };
  return { DTSTART: line("DTSTART", wall - (due ? Math.max(0, atOf(due) - atOf(start)) : 0)), DUE: line("DUE", wall) };
}

function linesOf(next: ReminderDraft, before: ReminderFields | undefined, todo: Pick<IcsTodo, "start" | "due" | "sequence">, now: number, here: string): Record<string, string | null> {
  const changed = (name: keyof ReminderFields) => (next[name] ?? null) !== (before?.[name] ?? null);
  return {
    ...(changed("title") && { SUMMARY: `SUMMARY:${escapeText(next.title)}` }),
    ...(changed("notes") && { DESCRIPTION: next.notes ? `DESCRIPTION:${escapeText(next.notes)}` : null }),
    ...(changed("dueAt") && dates(todo, next.dueAt, here)),
    ...(changed("priority") && { PRIORITY: NUMBERS[next.priority] }),
    ...((before ? changed("completed") : true) && (next.completed ? { STATUS: "STATUS:COMPLETED", COMPLETED: `COMPLETED:${utc(now)}`, "PERCENT-COMPLETE": "PERCENT-COMPLETE:100" }
      : { STATUS: "STATUS:NEEDS-ACTION", COMPLETED: null, "PERCENT-COMPLETE": null })),
    "LAST-MODIFIED": `LAST-MODIFIED:${utc(now)}`, DTSTAMP: `DTSTAMP:${utc(now)}`,
    ...(todo.sequence !== undefined && { SEQUENCE: `SEQUENCE:${Math.min(todo.sequence + 1, 2_147_483_647)}` }),
  };
}

/** The tasks of an account over CalDAV. It changes the text that it has read last, so what Solum does not know in it stays. */
export class CalDavTasks implements ReminderProvider {
  readonly id = "caldav";
  /** What `listItems` found, by the UID. */
  readonly files = new Map<string, TaskFile>();
  /** Where the files are that are there and could not be read. */
  readonly unread = new Set<string>();

  constructor(private readonly server: CalDav, private readonly here: string, private readonly now: () => Date) {}

  async listLists(signal: AbortSignal): Promise<ReminderList[]> {
    return (await this.server.calendars(signal)).filter(({ tasks }) => tasks).map(({ href, name }) => ({ provider: this.id, id: href, name }));
  }

  async listItems(listId: string, signal: AbortSignal): Promise<ReminderItem[]> {
    this.files.clear();
    this.unread.clear();
    const items: ReminderItem[] = [];
    for (const one of await this.server.tasks(listId, signal)) {
      const read = readTask(one, this.here), uid = read?.file.todo.uid;
      // Two files with one UID are against the rules (RFC 4791, 4.1), and nobody knows which one counts.
      if (!read || !uid || this.files.has(uid)) { this.unread.add(one.href); continue; }
      this.files.set(uid, read.file);
      items.push(this.itemOf(listId, uid, read.fields, read.file));
    }
    return items;
  }

  private itemOf(listId: string, externalId: string, fields: ReminderFields, { etag, changedAt }: Pick<TaskFile, "etag" | "changedAt">): ReminderItem {
    // A clock that is ahead does not win against everything that comes later. Without a time, it was changed when Solum saw it.
    const now = this.now().toISOString();
    return { ...fields, provider: this.id, listId, externalId, ...(etag !== undefined && { revision: etag }), updatedAt: changedAt && changedAt < now ? changedAt : now };
  }

  /** Where a new task goes. It is known before it is sent, so that one whose answer is lost is found again. */
  pathOf(listId: string, uid: string): string { return `${new URL(listId).pathname.replace(/\/*$/, "/")}${encodeURIComponent(uid)}.ics`; }

  async createItem(listId: string, draft: ReminderDraft, { clientToken: uid, signal }: { clientToken: string; signal: AbortSignal }): Promise<ReminderItem> {
    const now = this.now().getTime(), lines = linesOf(draft, undefined, {}, now, this.here);
    const text = edit(`BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Solum//Tasks//EN\nBEGIN:VTODO\nUID:${uid}\nCREATED:${utc(now)}\nEND:VTODO\nEND:VCALENDAR`, lines);
    return this.send(listId, uid, this.pathOf(listId, uid), draft, text, null, signal);
  }

  async updateItem(listId: string, uid: string, draft: ReminderDraft, { ifRevision, signal }: { ifRevision?: string; signal: AbortSignal }): Promise<ReminderItem> {
    const file = this.files.get(uid), before = file && readTask(file, this.here)?.fields;
    if (!before || file.onlyRead || ifRevision === undefined || ifRevision !== file.etag) throw cannot();
    return this.send(listId, uid, file.href, draft, edit(file.text, linesOf(draft, before, file.todo, this.now().getTime(), this.here)), ifRevision, signal);
  }

  async deleteItem(listId: string, uid: string, { ifRevision, signal }: { ifRevision?: string; signal: AbortSignal }): Promise<void> {
    const file = this.files.get(uid);
    if (!file || file.onlyRead || ifRevision === undefined || ifRevision !== file.etag) throw cannot();
    await this.server.erase(listId, file.href, ifRevision, signal);
  }

  private async send(listId: string, uid: string, path: string, draft: ReminderDraft, text: string, etag: string | null, signal: AbortSignal): Promise<ReminderItem> {
    // Read back before it goes out: what Solum would not understand itself, it does not leave at a server.
    const read = readTask({ href: path, etag: "-", text }, this.here);
    if (read?.file.todo.uid !== uid || (["title", "notes", "dueAt", "priority", "completed"] as const).some((name) => (read.fields[name] ?? null) !== (draft[name] ?? null))) throw cannot();
    const next = await this.server.write(listId, path, text, etag, signal);
    return this.itemOf(listId, uid, draft, { etag: next, changedAt: undefined });
  }
}
