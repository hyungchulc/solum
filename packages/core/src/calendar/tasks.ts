import { told } from "../texts.js";
import type { ReminderDraft, ReminderFields, ReminderItem, ReminderList, ReminderPriority, ReminderProvider } from "../reminders/reminders.js";
import { alarmText, moveAlarms } from "./alarms.js";
import type { CalDav } from "./caldav.js";
import { parseIcs, type IcsTodo } from "./ics.js";
import { atOf, clean, deadline, edit, escapeText, pathFor, utc, writtenLike, zoneOf } from "./icsText.js";
import { CalendarError } from "./provider.js";
import { momentOf } from "./recurrence.js";

/** As much as the parser takes. A text of that length may have been cut, so it is never written back. */
const MOST = { title: 2000, notes: 20_000 };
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
  /** In minutes before it is due, see `alarmText`. */
  alarms?: string;
}

const PRIORITIES = (value = 0): ReminderPriority => (!value ? "none" : value < 5 ? "high" : value === 5 ? "medium" : "low");
const NUMBERS: Record<ReminderPriority, string | null> = { none: null, high: "PRIORITY:1", medium: "PRIORITY:5", low: "PRIORITY:9" };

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
  /** The moment of a date. A day begins when it does on this computer. */
  const moment = (date: NonNullable<IcsTodo["due"]>, own = zoneOf(date, here)) => (own === undefined ? NaN : date.kind === "date" ? momentOf(atOf(date), here) : momentOf(atOf(date), own));
  const due = todo.due && moment(todo.due), start = todo.start ? moment(todo.start) : due, alarms = due === undefined || start === undefined || Number.isNaN(start) ? null : alarmText(todo.alarms, { date: due, start, end: due });
  const title = cleanTitle(todo.summary), notes = cleanNotes(todo.description ?? ""), cancelled = status === "CANCELLED";
  // Without a status, the day on which it was done says the same.
  const completed = cancelled || status === "COMPLETED" || (!status && !!todo.completed);
  return {
    file: {
      href, etag, text, todo, completed, cancelled, started: status === "IN-PROCESS",
      onlyRead: !etag || todos.length > 1 || !!todo.recurrence || !!todo.duration || /^BEGIN:VTODO\s*$(?:(?!^END:VTODO)[^])*?^RDATE[;:]/im.test(text) || todo.summary.length >= MOST.title || (todo.description?.length ?? 0) >= MOST.notes,
      ...(alarms && { alarms }), ...(todo.modified && { changedAt: new Date(atOf(todo.modified)).toISOString() }), ...(todo.completed && { completedAt: new Date(atOf(todo.completed)).toISOString() }),
    },
    fields: {
      title, ...(notes && { notes }), priority: PRIORITIES(todo.priority), completed,
      ...(dueAt && { dueAt }),
    },
  };
}

/** The same as when the server refuses it: this one stays as it is, and the others go on. */
const cannot = () => Object.assign(told(CalendarError, "This task cannot be changed at the server."), { status: 422 });

/** The lines for a deadline. It is written in the form that the task has already, and its start goes along when it would not come before it any more. */
function dates({ start, due }: Pick<IcsTodo, "start" | "due">, dueAt: string | undefined, here: string): Record<string, string | null> {
  const together = !!start && start.value === due?.value;
  if (!dueAt) return { DUE: null, ...(together && { DTSTART: null }) };
  const day = !dueAt.includes("T"), { wall, form, line } = writtenLike(due ?? start, dueAt, here);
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

  async createItem(listId: string, draft: ReminderDraft, { clientToken: uid, signal }: { clientToken: string; signal: AbortSignal }): Promise<ReminderItem> {
    const now = this.now().getTime(), lines = linesOf(draft, undefined, {}, now, this.here);
    const text = edit(`BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Solum//Tasks//EN\nBEGIN:VTODO\nUID:${uid}\nCREATED:${utc(now)}\nEND:VTODO\nEND:VCALENDAR`, "VTODO", lines);
    return this.send(listId, uid, pathFor(listId, uid), draft, text, null, signal);
  }

  async updateItem(listId: string, uid: string, draft: ReminderDraft, { ifRevision, signal }: { ifRevision?: string; signal: AbortSignal }): Promise<ReminderItem> {
    const file = this.files.get(uid), before = file && readTask(file, this.here)?.fields;
    if (!before || file.onlyRead || ifRevision === undefined || ifRevision !== file.etag) throw cannot();
    const at = (due: string) => (due.includes("T") ? Date.parse(due) : momentOf(Date.parse(due), this.here)), text = before.dueAt && draft.dueAt && before.dueAt !== draft.dueAt ? moveAlarms(file.text, "VTODO", at(before.dueAt), at(draft.dueAt) - at(before.dueAt)) : file.text;
    return this.send(listId, uid, file.href, draft, edit(text, "VTODO", linesOf(draft, before, file.todo, this.now().getTime(), this.here)), ifRevision, signal);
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
