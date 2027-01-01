import { addColumn, type OneDb, type UpdateRecordInput } from "../db/oneDb.js";
import type { RecordTrash } from "../db/recordTrash.js";
import { isIncognito } from "../incognito/session.js";
import { planReminderSync, type ReminderDraft, type ReminderFields, type ReminderItem, type ReminderLink, type ReminderTask } from "../reminders/reminders.js";
import { applyView } from "../db/recordViews.js";
import { SavedViews } from "../db/savedViews.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { told } from "../texts.js";
import type { ExclusionRules, OneDbRecord } from "../types.js";
import { alarmList } from "./alarmTimes.js";
import { deadline, nextMoment, notTaken, pathFor, tooMany } from "./icsText.js";
import { digest, type CalendarError, type CalendarServer, type FoundCalendar } from "./provider.js";
import { atOfDue, ownRule, type TaskRepeat } from "./repeat.js";
import { CalDavTasks, cleanNotes, cleanTitle, readTask, type TaskFile } from "./tasks.js";

export const TASK_TABLES = `
CREATE TABLE IF NOT EXISTS calendar_task_lists (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES calendar_accounts(id) ON DELETE CASCADE,
  href TEXT NOT NULL,
  name TEXT NOT NULL,
  -- Read it. Writing is a yes of its own, and so is that new tasks go there. That one has the time from which on they do.
  chosen INTEGER NOT NULL DEFAULT 0,
  writes INTEGER NOT NULL DEFAULT 0,
  new_since TEXT,
  -- What the server says of this account.
  readonly INTEGER NOT NULL DEFAULT 0,
  -- As long as the server has the same mark, nothing in the list has changed.
  mark TEXT,
  synced_at TEXT,
  unread INTEGER NOT NULL DEFAULT 0,
  withheld INTEGER NOT NULL DEFAULT 0,
  -- So many tasks are missing at once that Solum waits for the user, and what the user has said to that.
  missing INTEGER NOT NULL DEFAULT 0,
  missing_go TEXT,
  UNIQUE (account_id, href)
);
-- Which task of a list is which record. It stays when the record goes, so that what the user has deleted does not come back.
CREATE TABLE IF NOT EXISTS calendar_tasks (
  list_id TEXT NOT NULL REFERENCES calendar_task_lists(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  href TEXT NOT NULL,
  etag TEXT,
  record_id TEXT NOT NULL,
  -- A digest of each field as both sides had it last, to tell a change there from one here.
  seen TEXT NOT NULL,
  -- When the record was changed last at that time. Null when it has something that the list does not have.
  record_at TEXT,
  -- It is on its way to the server for the first time, and nobody knows yet whether it got there.
  sent INTEGER NOT NULL DEFAULT 0,
  gone INTEGER NOT NULL DEFAULT 0,
  -- 1: it is only read, such as one that repeats. 2: the exclusion rules keep its notes out. 3: the server has refused the last change.
  held INTEGER NOT NULL DEFAULT 0,
  -- What the user wants there for one that was deleted here: "delete" or "keep". Null is a question.
  wish TEXT,
  PRIMARY KEY (list_id, uid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_calendar_tasks_record ON calendar_tasks(record_id);
-- New tasks of a project or a saved view go to this list, from this time on, whichever list takes the others. One list for each of them.
CREATE TABLE IF NOT EXISTS calendar_task_places (
  -- "project:" with the id of its record, or "view:" with the id of the view.
  place TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES calendar_task_lists(id) ON DELETE CASCADE,
  since TEXT NOT NULL
) WITHOUT ROWID;
`;

/** What was done for longer is not taken in. */
const BACK = 90 * 86_400_000;
const MOST_TASKS = 10_000, AT_ONCE = 100;
const FIELDS = ["title", "notes", "dueAt", "priority", "completed", "alarms"] as const;

export interface TaskListInfo {
  id: string; name: string; chosen: boolean; syncedAt?: string;
  /** Changes here go there. `readonly`: the server does not let this account change anything. */
  writes: boolean; readonly: boolean;
  /** New tasks go there. One list at most has that. */
  takesNew: boolean;
  tasks: number;
  /** Tasks that Solum could not read, that it only reads, that the exclusion rules keep out in whole or in part, and whose last change the server has refused. */
  unread: number; onlyRead: number; withheld: number; refused: number;
  /** So many are missing at the server at once that nothing happens before the user has said what to do. */
  missing: number;
  /** Tasks that the user has deleted here and that are still there. */
  asks: { id: string; title: string }[];
  /** The projects and saved views whose new tasks go there. */
  places: TaskPlace[];
}
/** The list of a task. `writes`: a change of the task goes there. */
export interface CalendarTaskFacts { list: string; writes: boolean; google?: true }
/** The same from the database alone, because an agent can ask through a program of its own. */
export function taskPlaceOf({ sqlite }: OneDb, record: string): CalendarTaskFacts | null {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'calendar_tasks'").get()) return null;
  const row = sqlite.prepare(`SELECT l.name, a.kind, a.enabled AND l.chosen AND l.writes AND NOT l.readonly AND t.held IN (0, 3) AS writes FROM calendar_tasks t JOIN calendar_task_lists l ON l.id = t.list_id
    JOIN calendar_accounts a ON a.id = l.account_id WHERE t.record_id = ? AND t.gone = 0`).get(record) as Row | undefined;
  return row ? { list: row.name as string, writes: !!row.writes, ...(row.kind === "google" && { google: true as const }) } : null;
}
/** `project:` with the id of its record, or `view:` with the id of a saved view. */
export interface TaskPlace { place: string; kind: "project" | "view"; name: string }
export type TaskListChange = { place: string; on: boolean } | { chosen: boolean } | { writes: boolean } | { takesNew: boolean } | { missing: "trash" | "keep" } | { task: string; there: "delete" | "keep" };

type Row = Record<string, string | number | null>;
type Seen = Partial<Record<typeof FIELDS[number], string>>;
/** What is known of a task and its file when a step of a pass begins. */
interface Pair { link?: Row; record: OneDbRecord; file?: TaskFile; remote?: ReminderFields; local: ReminderFields; held: number }
type Errand = { kind: "write"; uid: string; record: string; at: string; next: ReminderFields; revision?: string; lost: Partial<ReminderFields> } | { kind: "delete"; uid: string; revision: string };

const digests = (fields: ReminderFields): Seen => Object.fromEntries(FIELDS.map((name) => [name, digest(fields[name] === undefined ? null : String(fields[name]))]));
const differ = (a: ReminderFields, b: ReminderFields) => FIELDS.filter((name) => (a[name] ?? null) !== (b[name] ?? null));

/**
 * What both sides come to. A field that has changed on one side only is taken from there. One that has changed on both is the newer one,
 * and `lost` has what the server had there. What Solum may not write is never newer.
 */
function merge(local: ReminderFields, remote: ReminderFields, seen: Seen, mine: boolean): { next: ReminderFields; lost: Partial<ReminderFields> } {
  const next = { ...remote }, lost: Partial<ReminderFields> = {}, here = digests(local), there = digests(remote);
  for (const name of differ(local, remote)) {
    const both = here[name] !== seen[name] && there[name] !== seen[name];
    // One that was read before Solum looked at alarms: what the list has is news, and no change of the user.
    if (name === "alarms" && seen.alarms === undefined && remote.alarms) continue;
    if (both ? !mine : there[name] !== seen[name]) continue;
    Object.assign(next, { [name]: local[name] });
    if (both) Object.assign(lost, { [name]: remote[name] ?? null });
  }
  return { next, lost };
}

/** The task lists of the calendar accounts. Each is off, and read-only, until the user says otherwise. */
export class TaskLists {
  constructor(private readonly db: OneDb, private readonly trash: RecordTrash, private readonly rules: () => ExclusionRules, private readonly options: { now: () => Date; zone: () => string; actor: string }) {
    db.sqlite.exec(TASK_TABLES);
    // What a Mac says of a list, as in `calendars`.
    addColumn(db, "calendar_task_lists", "about", "TEXT");
  }

  of(account: string): TaskListInfo[] {
    return (this.db.sqlite.prepare(`SELECT l.*, COUNT(r.id) AS tasks, COALESCE(SUM(r.id IS NOT NULL AND t.held = 1), 0) AS only_read, COALESCE(SUM(r.id IS NOT NULL AND t.held = 3), 0) AS refused FROM calendar_task_lists l
      LEFT JOIN calendar_tasks t ON t.list_id = l.id AND t.gone = 0 LEFT JOIN records r ON r.id = t.record_id WHERE l.account_id = ? GROUP BY l.id ORDER BY l.name COLLATE NOCASE, l.id`).all(account) as Row[]).map((list) => ({
      id: list.id as string, name: list.name as string, chosen: !!list.chosen, ...(list.synced_at && { syncedAt: list.synced_at as string }), writes: !!list.writes, readonly: !!list.readonly, takesNew: list.new_since !== null,
      tasks: list.tasks as number, unread: list.unread as number, onlyRead: list.only_read as number, withheld: list.withheld as number, refused: list.refused as number, missing: list.missing as number,
      asks: list.chosen && list.writes && !list.readonly ? this.asks(list.id as string) : [], places: this.placesOf(list.id as string),
    }));
  }

  /** Projects that are not over and saved views, for the user to choose from. */
  allPlaces(): TaskPlace[] {
    return [...(this.db.sqlite.prepare("SELECT id, title FROM records WHERE type = 'project' AND status NOT IN ('done', 'archived') AND NOT (json_extract(properties, '$.demo') IS 1 AND created_at = updated_at) ORDER BY title COLLATE NOCASE, id").all() as Row[]).map(({ id, title }) => ({ place: `project:${id as string}`, kind: "project" as const, name: title as string })),
      ...new SavedViews(this.db).list().map(({ id, name }) => ({ place: `view:${id}`, kind: "view" as const, name }))];
  }
  private nameOf(place: string): TaskPlace | undefined {
    const [kind, id] = [place.slice(0, place.indexOf(":")), place.slice(place.indexOf(":") + 1)];
    if (kind === "view") { const view = new SavedViews(this.db).list().find((one) => one.id === id); return view && { place, kind, name: view.name }; }
    const project = kind === "project" ? this.db.sqlite.prepare("SELECT title FROM records WHERE id = ? AND type = 'project'").get(id) as Row | undefined : undefined;
    return project && { place, kind: "project", name: project.title as string };
  }
  /** One that was deleted is not there. When its record comes back from the trash, it is again. */
  private placesOf(list: string): TaskPlace[] {
    return (this.db.sqlite.prepare("SELECT place FROM calendar_task_places WHERE list_id = ? ORDER BY since, place").all(list) as Row[]).flatMap(({ place }) => this.nameOf(place as string) ?? []);
  }

  /** Deleted here, there still, and nothing said yet. One that is not even in the trash any more is not asked about, because nobody could see which one it is. */
  private asks(list: string): TaskListInfo["asks"] {
    return (this.db.sqlite.prepare(`SELECT json_extract(record, '$.id') AS id, json_extract(record, '$.title') AS title FROM trash WHERE json_extract(record, '$.id') IN (SELECT record_id FROM calendar_tasks t
      WHERE list_id = ? AND gone = 0 AND sent = 0 AND held IN (0, 3) AND wish IS NULL AND NOT EXISTS (SELECT 1 FROM records r WHERE r.id = t.record_id)) GROUP BY 1 ORDER BY MAX(id) DESC`).all(list) as Row[]).map(({ id, title }) => ({ id: id as string, title: String(title) }));
  }

  /** Where a task is, for the app to know what can be changed of it there. Null for one that is in no list. */
  facts(record: string): CalendarTaskFacts | null { return taskPlaceOf(this.db, record); }

  chosen(account: string): string[] { return (this.db.sqlite.prepare("SELECT id FROM calendar_task_lists WHERE account_id = ? AND chosen = 1 ORDER BY id").all(account) as Row[]).map(({ id }) => id as string); }

  /** What came from the lists of this account. A task that was made here and only went there is not among it. */
  cameFrom(account: string): string[] {
    return (this.db.sqlite.prepare("SELECT DISTINCT r.id FROM calendar_tasks t JOIN calendar_task_lists l ON l.id = t.list_id JOIN records r ON r.id = t.record_id WHERE l.account_id = ? AND t.gone = 0 AND json_extract(r.properties, '$.calendarTask') IS NOT NULL").all(account) as Row[]).map(({ id }) => id as string);
  }

  /** Solum does not read these any more, so nobody else makes the next one of a task that repeats. From now on Solum does. The caller holds the transaction. */
  private release(where: string, id: string) {
    for (const row of this.db.sqlite.prepare(`SELECT r.id, r.repeats FROM records r JOIN calendar_tasks t ON t.record_id = r.id JOIN calendar_task_lists l ON l.id = t.list_id WHERE ${where} AND json_extract(r.repeats, '$.elsewhere')`).all(id) as Row[]) {
      const { elsewhere: _, ...repeat } = JSON.parse(row.repeats as string) as TaskRepeat;
      this.db.sqlite.prepare("UPDATE records SET repeats = ? WHERE id = ?").run(JSON.stringify({ ...repeat, rule: ownRule(repeat.rule, repeat.at) ?? repeat.rule }), row.id!);
    }
  }
  /** Before the account goes. */
  releaseAccount(account: string): void { this.release("l.account_id = ?", account); }

  /** The caller holds the transaction. What is not chosen and not there any more goes. What was chosen stays, with what came from it. */
  keep(account: string, found: readonly FoundCalendar[]): void {
    const { sqlite } = this.db, lists = found.filter(({ tasks }) => tasks);
    const save = sqlite.prepare("INSERT INTO calendar_task_lists (id, account_id, href, name, readonly, about) VALUES (lower(hex(randomblob(16))), ?, ?, ?, ?, ?) ON CONFLICT (account_id, href) DO UPDATE SET name = excluded.name, readonly = excluded.readonly, about = excluded.about");
    for (const { href, name, tasks, about } of lists) save.run(account, href, name, Number(tasks!.readonly ?? false), about ? JSON.stringify(about) : null);
    for (const { id, href } of sqlite.prepare("SELECT id, href FROM calendar_task_lists l WHERE account_id = ? AND chosen = 0 AND NOT EXISTS (SELECT 1 FROM calendar_tasks t WHERE t.list_id = l.id)").all(account) as Row[]) {
      if (!lists.some((one) => one.href === href)) sqlite.prepare("DELETE FROM calendar_task_lists WHERE id = ?").run(id!);
    }
  }

  /** What the user decides about a list. False when it is not there. The mark is forgotten, so that the next pass looks at everything. */
  change(account: string, id: string, change: TaskListChange): boolean {
    const { sqlite } = this.db;
    return this.db.transaction(() => {
      const list = sqlite.prepare("SELECT * FROM calendar_task_lists WHERE id = ? AND account_id = ?").get(id, account) as Row | undefined, set = (sql: string, ...values: (string | number | null)[]) => sqlite.prepare(`UPDATE calendar_task_lists SET mark = NULL, ${sql} WHERE id = ?`).run(...values, id);
      if (!list) return false;
      // A yes to delete something there ends with the yes to write there.
      if (("chosen" in change && !change.chosen) || ("writes" in change && !change.writes)) sqlite.prepare("UPDATE calendar_tasks SET wish = NULL WHERE list_id = ? AND wish = 'delete'").run(id);
      // Whoever does not read a list any more has not said that it may be written to when it is read again.
      if ("chosen" in change) {
        if (change.chosen) set("chosen = 1");
        else { this.release("l.id = ?", id); set("chosen = 0, writes = 0, new_since = NULL, missing = 0, missing_go = NULL"); this.forget(id); }
        return true;
      }
      if ("missing" in change) { if (Number(list.missing)) set("missing_go = ?", change.missing); return true; }
      if ("task" in change) {
        // Only for one that the list asks about now, so it is deleted here, and never for more than this one.
        if (!list.writes || !this.asks(id).some((one) => one.id === change.task)) throw told(Error, "Stale choice: this calendar was changed elsewhere. Look at it again.");
        sqlite.prepare("UPDATE calendar_tasks SET wish = ? WHERE list_id = ? AND record_id = ?").run(change.there, id, change.task);
        return true;
      }
      const on = "place" in change ? change.on : "writes" in change ? change.writes : change.takesNew;
      if (on && (!list.chosen || list.readonly || (!("writes" in change) && !list.writes))) throw told(TypeError, "Solum cannot write to this list. Either it is not chosen, or the server only lets you read it.");
      if ("writes" in change) { if (on) set("writes = 1"); else { set("writes = 0, new_since = NULL"); this.forget(id); } return true; }
      if ("place" in change) {
        if (on && !this.nameOf(change.place)) throw told(Error, "Stale choice: this calendar was changed elsewhere. Look at it again.");
        // What was made in it before and waits for no list stays where it is.
        if (on) sqlite.prepare("INSERT INTO calendar_task_places (place, list_id, since) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET list_id = excluded.list_id, since = excluded.since").run(change.place, id, this.options.now().toISOString());
        else sqlite.prepare("DELETE FROM calendar_task_places WHERE place = ? AND list_id = ?").run(change.place, id);
        set("chosen = 1");
        return true;
      }
      // What waits for another list of the same account goes to this one now. In another account, only what is made from now on.
      const since = sqlite.prepare("SELECT new_since FROM calendar_task_lists WHERE account_id = ? AND new_since IS NOT NULL").get(account)?.new_since as string | undefined;
      if (on) sqlite.exec("UPDATE calendar_task_lists SET new_since = NULL");
      set("new_since = ?", on ? since ?? this.options.now().toISOString() : null);
      return true;
    });
  }

  /**
   * One pass over a list: everything that is there is compared with everything that is here. First come the changes in One DB, in steps of their
   * own, and then what goes to the server, one task at a time. `check` throws when the user has switched something off meanwhile.
   */
  async sync(server: CalendarServer, id: string, host: string, check: () => void, signal: AbortSignal): Promise<void> {
    const { sqlite } = this.db, here = this.options.zone(), row = () => sqlite.prepare("SELECT * FROM calendar_task_lists WHERE id = ?").get(id) as Row | undefined;
    // Nothing of a list comes in or goes out while Solum is incognito. The next pass catches up.
    if (isIncognito(this.db)) return;
    const before = row();
    if (!before) return;
    const href = before.href as string, standing = await server.standing(href, signal), step = <T>(work: (list: Row) => T): T | undefined => this.settled(() => {
      check();
      const list = row();
      return list?.chosen && !isIncognito(this.db) ? work(list) : undefined;
    });
    const mayWrite = ({ writes, readonly }: Row) => !!writes && !readonly, now = () => this.options.now().toISOString();
    const quiet = step((list) => {
      sqlite.prepare("UPDATE calendar_task_lists SET readonly = ? WHERE id = ?").run(Number(standing.readonly ?? false), id);
      if (!standing.mark || standing.mark !== list.mark || (mayWrite({ ...list, readonly: Number(standing.readonly ?? false) }) && this.waits(list))) return false;
      sqlite.prepare("UPDATE calendar_task_lists SET synced_at = ? WHERE id = ?").run(now(), id);
      return true;
    });
    if (quiet !== false) return;

    const tasks = new CalDavTasks(server, here, this.options.now), items = new Map((await tasks.listItems(href, signal)).map((item) => [item.externalId, item]));
    const plan = step((list) => this.plan(list, host, tasks, items, mayWrite(list)));
    if (!plan) return;
    const errands: Errand[] = [];
    for (let index = 0; index < plan.steps.length; index += AT_ONCE) {
      const done = step((list) => { for (const one of plan.steps.slice(index, index + AT_ONCE)) { const errand = one(mayWrite(list)); if (errand) errands.push(errand); } return true; });
      if (!done) return;
      // A long list does not keep solumd from everything else.
      await new Promise(setImmediate);
    }
    for (const errand of errands) if (!(await this.carryOut(errand, tasks, before, step, mayWrite, signal))) return;
    // What was written has changed the mark, so the next pass looks at everything once more and sees what the server has made of it.
    step(() => sqlite.prepare("UPDATE calendar_task_lists SET mark = ?, synced_at = ? WHERE id = ?").run(errands.length ? null : standing.mark ?? null, now(), id));
  }

  /** A transaction that ends in a later millisecond than everything in it. */
  private settled<T>(work: () => T): T {
    return this.db.transaction(() => { const done = work(); nextMoment(); return done; });
  }

  /** Whether something here is to go to this list. */
  private waits(list: Row): boolean {
    return !!this.db.sqlite.prepare(`SELECT 1 FROM calendar_tasks t LEFT JOIN records r ON r.id = t.record_id WHERE t.list_id = ? AND t.gone = 0 AND t.held IN (0, 3)
      AND (t.wish = 'delete' OR (r.type = 'task' AND r.updated_at IS NOT t.record_at) OR (t.sent = 1 AND t.held = 0)) LIMIT 1`).get(list.id!) || this.fresh(list, 1).length > 0;
  }

  /** Nothing new goes to a list that Solum does not write to any more. */
  private forget(list: string) { this.db.sqlite.prepare("DELETE FROM calendar_task_places WHERE list_id = ?").run(list); }

  /**
   * Tasks that were made here after the user has said that new ones go to this list: all of them, or those of a project or a view. Not what came from elsewhere, or is in a list.
   * The next one of a series that Solum put there goes there too, whoever wrote its words last.
   */
  private fresh(list: Row, most: number): string[] {
    const { sqlite } = this.db, id = list.id as string, places = sqlite.prepare("SELECT * FROM calendar_task_places ORDER BY since, place").all() as Row[], since = [list.new_since, ...places.filter((one) => one.list_id === id).map((one) => one.since)].filter((one) => one !== null).sort()[0];
    if (since === undefined) return [];
    const found = sqlite.prepare(`SELECT id FROM records WHERE type = 'task' AND status <> 'archived' AND (provenance <> 'web' OR json_extract(repeats, '$.series') IN (SELECT json_extract(r.repeats, '$.series') FROM calendar_tasks t JOIN records r ON r.id = t.record_id WHERE t.list_id = ? AND t.uid = r.id)) AND created_at >= ? AND NOT (json_extract(properties, '$.demo') IS 1 AND created_at = updated_at)
      AND id NOT IN (SELECT record_id FROM calendar_tasks) ORDER BY created_at, id`).all(id, since!) as Row[], views = places.length ? new SavedViews(this.db).list() : [], mine: string[] = [];
    for (const { id: record } of found) {
      if (mine.length >= most) break;
      if (this.targetOf(record as string, places, views) === id) mine.push(record as string);
    }
    return mine;
  }
  /** Asked once more right before it goes, because the user can have chosen otherwise meanwhile. */
  private takes(list: Row, record: string): boolean {
    return this.targetOf(record, this.db.sqlite.prepare("SELECT * FROM calendar_task_places ORDER BY since, place").all() as Row[], new SavedViews(this.db).list()) === list.id;
  }
  /** The one list that a new task goes to: where the one before it in its series is, then the one of its project, then the one of a view that it is in, and then the one that takes all the others. */
  private targetOf(id: string, places: readonly Row[], views: ReturnType<SavedViews["list"]>): string | undefined {
    const { sqlite } = this.db, record = this.db.getRecord(id);
    if (!record) return undefined;
    const main = sqlite.prepare("SELECT id FROM calendar_task_lists WHERE new_since IS NOT NULL AND new_since <= ?").get(record.createdAt)?.id as string | undefined, takes = (list: unknown) => list === main || places.some((one) => one.list_id === list);
    const series = record.repeat && sqlite.prepare("SELECT t.list_id FROM calendar_tasks t JOIN records r ON r.id = t.record_id WHERE t.uid = r.id AND json_extract(r.repeats, '$.series') = ? ORDER BY r.created_at DESC LIMIT 1").get(record.repeat.series)?.list_id as string | undefined;
    if (series && takes(series)) return series;
    const now = this.options.now(), due = places.filter((one) => String(one.since) <= record.createdAt);
    const own = due.find(({ place }) => record.partOf?.some((whole) => place === `project:${whole}`)) ?? due.find(({ place }) => { const view = views.find((one) => place === `view:${one.id}`); return !!view && applyView([record], view.view, now).length > 0; });
    return own ? own.list_id as string : main;
  }

  private links(list: string) { return this.db.sqlite.prepare("SELECT * FROM calendar_tasks WHERE list_id = ?").all(list) as Row[]; }

  /** The record as the planner compares it. Undefined for one with a deadline that is no date. */
  private localOf(record: OneDbRecord, list: string, file?: Pick<TaskFile, "completed">): ReminderFields | undefined {
    const dueAt = record.dueAt === undefined ? undefined : deadline(record.dueAt), notes = cleanNotes(record.body), alarms = dueAt && alarmList(record.properties.alarms);
    if (record.dueAt !== undefined && dueAt === undefined) return undefined;
    // One that was put into the archive here is neither done nor open for the list.
    return { title: cleanTitle(record.title) || list, ...(notes && { notes }), ...(dueAt && { dueAt }), ...(alarms && { alarms }), priority: record.priority, completed: record.status === "archived" ? file?.completed ?? true : record.status === "done" };
  }

  /**
   * Asks the planner of `reminders.ts` what is to be done, and gives each action as a step. Undefined when nothing may happen now, because
   * too much is missing at once. The caller holds the transaction.
   */
  private plan(list: Row, host: string, tasks: CalDavTasks, items: Map<string, ReminderItem>, writable: boolean): { steps: ((writable: boolean) => Errand | undefined)[] } | undefined {
    const { sqlite } = this.db, id = list.id as string, name = cleanTitle(list.name as string) || "?", old = new Date(this.options.now().getTime() - BACK).toISOString();
    const allowed = (title: string, body = "") => evaluateIngestFilter({ kind: "notification", site: host, title, body }, this.rules()).allowed;
    const links = new Map(this.links(id).map((link) => [link.uid as string, link])), steps: ((writable: boolean) => Errand | undefined)[] = [], pairs = new Map<string, Pair>(), remotes = new Map<string, { file: TaskFile; fields: ReminderFields; held: number }>();
    const there = new Set(items.keys()), isThere = (link: Row) => there.has(link.uid as string) || tasks.unread.has(link.href as string);
    // A server that has lost everything, or shows another account, does not empty One DB.
    const live = [...links.values()].filter((link) => !link.gone && !link.sent && this.db.getRecord(link.record_id as string)), missing = live.filter((link) => !isThere(link));
    const many = tooMany(missing.length, live.length), go = missing.length <= Number(list.missing) ? list.missing_go : null;
    sqlite.prepare("UPDATE calendar_task_lists SET missing = ?, missing_go = NULL, unread = ? WHERE id = ?").run(many && !go ? missing.length : 0, tasks.unread.size, id);
    if (many && !go) { sqlite.prepare("UPDATE calendar_task_lists SET mark = NULL WHERE id = ?").run(id); return undefined; }

    let withheld = 0, room = MOST_TASKS - live.length;
    for (const [uid, item] of items) {
      const file = tasks.files.get(uid)!, link = links.get(uid), known = !!link && !link.gone, title = item.title || name;
      if (!allowed(item.title)) { withheld++; items.delete(uid); continue; }
      if (!known && file.completed && (file.completedAt ?? item.updatedAt) < old) { items.delete(uid); continue; }
      const kept = !allowed("", item.notes);
      if (kept) withheld++;
      // The list has no "medium" of its own, and Solum has no "none".
      remotes.set(uid, { file, held: file.onlyRead ? 1 : kept ? 2 : 0, fields: { title, ...(item.notes && !kept && { notes: item.notes }), ...(item.dueAt && { dueAt: item.dueAt }), ...(item.alarms && { alarms: item.alarms }), priority: item.priority === "none" ? "medium" : item.priority, completed: item.completed } });
    }
    sqlite.prepare("UPDATE calendar_task_lists SET withheld = ? WHERE id = ?").run(withheld, id);

    const planned: { tasks: ReminderTask[]; links: ReminderLink[]; items: ReminderItem[] } = { tasks: [], links: [], items: [] }, asOf = String(list.synced_at ?? this.options.now().toISOString());
    /** Both sides of one task for the planner. False when the record is none that can be compared. */
    const pair = (record: OneDbRecord, uid: string, link?: Row): boolean => {
      const remote = remotes.get(uid), local = record.type === "task" ? this.localOf(record, name, remote?.file) : undefined;
      if (!local) return false;
      // Notes that were kept out are not known here, so they are no change.
      const fields = remote && { ...remote.fields, ...(remote.held === 2 && { notes: local.notes }) };
      pairs.set(record.id, { link, record, file: remote?.file, remote: fields, local, held: remote?.held ?? 0 });
      planned.tasks.push({ ...local, id: record.id, viewId: id, updatedAt: record.updatedAt });
      return true;
    };
    const drop = (uid: string) => { items.delete(uid); remotes.delete(uid); };
    for (const [uid, link] of links) {
      let record = this.db.getRecord(link.record_id as string);
      if (link.gone) {
        // It was in the trash because the list did not have it any more. Now it has it again, or the user has taken the record out and it is only here.
        if (!items.has(uid)) continue;
        if (!record) {
          const trashed = sqlite.prepare("SELECT id FROM trash WHERE json_extract(record, '$.id') = ? AND deleted_by = ?").get(link.record_id!, this.options.actor);
          record = trashed ? this.trash.restore(trashed.id as number, this.options.actor) : null;
          if (!record) { links.delete(uid); sqlite.prepare("DELETE FROM calendar_tasks WHERE list_id = ? AND uid = ?").run(id, uid); continue; }
        }
      }
      if (!isThere(link)) {
        // It never got there. When the record is there still, it is sent once more under the same name.
        if (link.sent) { if (!record) sqlite.prepare("DELETE FROM calendar_tasks WHERE list_id = ? AND uid = ?").run(id, uid); else if (!(Number(link.held) === 3 && link.record_at === record.updatedAt)) pair(record, uid, link); continue; }
        steps.push(() => { this.missing(id, uid, go === "keep"); return undefined; });
        continue;
      }
      // It is there, and Solum could not read it or the exclusion rules keep it out by now. So what is here stays.
      if (!items.has(uid) || (record && !pair(record, uid, link))) { drop(uid); continue; }
      planned.links.push({
        taskId: link.record_id as string, provider: "caldav", listId: list.href as string, externalId: uid, lastSyncedAt: asOf,
        ...(link.etag !== null && { lastSyncedRevision: link.etag as string }), ...(link.record_at !== null && { lastSyncedTaskUpdatedAt: link.record_at as string }),
      });
    }
    // The record of a task whose connection was forgotten: one that came from there, or one that was made here and has its own id there.
    const free = new Map((sqlite.prepare(`SELECT id, json_extract(properties, '$.calendarTask') AS uid FROM records WHERE type = 'task' AND provenance = 'web' AND json_extract(properties, '$.calendarTask') IS NOT NULL
      AND id NOT IN (SELECT record_id FROM calendar_tasks)`).all() as Row[]).map((one) => [String(one.uid), one.id as string]));
    const linked = sqlite.prepare("SELECT 1 FROM calendar_tasks WHERE record_id = ?"), claims = new Map<string, string>();
    for (const uid of items.keys()) {
      if (links.has(uid)) continue;
      const record = this.db.getRecord(free.get(uid) ?? uid);
      if (record && !pairs.has(record.id) && !linked.get(record.id) && pair(record, uid)) claims.set(uid, record.id);
      else if (room-- <= 0) throw told(Error, "This list has more tasks than Solum can take in.");
    }
    for (const [uid, item] of items) planned.items.push({ ...item, ...remotes.get(uid)!.fields, ...(claims.has(uid) && { clientToken: claims.get(uid)! }) });
    if (writable) for (const fresh of this.fresh(list, MOST_TASKS)) if (!pairs.has(fresh)) pair(this.db.getRecord(fresh)!, fresh);

    for (const action of planReminderSync({ mappings: [{ viewId: id, provider: "caldav", listId: list.href as string }], ...planned }).actions) {
      if (action.kind === "import-local") { const { externalId: uid } = action; steps.push(() => { this.take(id, name, uid, remotes.get(uid)!); return undefined; }); continue; }
      if (action.kind === "delete-remote") { steps.push((may) => this.deleted(links.get(action.externalId)!, tasks.files.get(action.externalId)!, remotes.get(action.externalId)!.held, may)); continue; }
      const both = pairs.get(action.taskId!)!, uid = "externalId" in action ? action.externalId! : action.kind === "create-remote" ? action.clientToken : "";
      if (action.kind === "noop" && both.link && !both.link.wish && !both.link.sent && both.link.etag === (both.file?.etag ?? null) && both.link.record_at === both.record.updatedAt && Number(both.link.held) === both.held && this.repeatFrom(both.record, both.file) === undefined) continue;
      steps.push((may) => this.settle(id, uid, both, may));
    }
    return { steps };
  }

  /** The list does not have it any more, so it goes to the trash, where the user can take it out again. */
  private missing(list: string, uid: string, keep: boolean) {
    const link = this.db.sqlite.prepare("SELECT * FROM calendar_tasks WHERE list_id = ? AND uid = ?").get(list, uid) as Row | undefined;
    if (!link || link.gone) return;
    if (keep || this.trash.put(link.record_id as string, this.options.actor)) this.db.sqlite.prepare("UPDATE calendar_tasks SET gone = 1, wish = NULL WHERE list_id = ? AND uid = ?").run(list, uid);
    // The user has deleted it here before, and there is nothing left to ask. It stays known, so it does not come in again.
    else this.db.sqlite.prepare("UPDATE calendar_tasks SET wish = 'keep' WHERE list_id = ? AND uid = ?").run(list, uid);
  }

  private note(list: string, uid: string, one: { href: string; etag?: string; record: string; seen: Seen; at: string | null; held: number; sent?: boolean }) {
    this.db.sqlite.prepare(`INSERT INTO calendar_tasks (list_id, uid, href, etag, record_id, seen, record_at, sent, held) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET href = excluded.href, etag = excluded.etag, record_id = excluded.record_id, seen = excluded.seen, record_at = excluded.record_at, sent = excluded.sent, held = excluded.held, gone = 0, wish = NULL`)
      .run(list, uid, one.href, one.etag ?? null, one.record, JSON.stringify(one.seen), one.at, Number(one.sent ?? false), one.held);
  }

  /** How the list repeats a task, where the record does not say that already. Null for one that it does not repeat any more. Solum shows it and never writes it. */
  private repeatFrom(record: Pick<OneDbRecord, "repeat">, file: TaskFile | undefined, fields?: ReminderFields): TaskRepeat | null | undefined {
    const { repeat } = record, { uid, recurrence: rule, start } = file?.todo ?? {};
    if (!rule) return file && repeat?.elsewhere ? null : undefined;
    const due = (fields ?? readTask(file!, this.options.zone())?.fields)?.dueAt ?? start?.value.slice(0, 10) ?? this.options.now().toISOString().slice(0, 10), at = atOfDue(due, this.options.zone());
    return repeat?.elsewhere && repeat.rule === rule && repeat.at === at ? undefined : { rule, at, series: uid!, elsewhere: true };
  }

  private take(list: string, name: string, uid: string, { file, fields, held }: { file: TaskFile; fields: ReminderFields; held: number }) {
    const link = file.todo.url, url = link && /^https?:\/\//i.test(link) && URL.canParse(link) ? link : undefined;
    const repeat = this.repeatFrom({}, file, fields), record = this.db.createRecord({
      ...(repeat && { repeat }), type: "task", provenance: "web", title: fields.title, body: fields.notes ?? "", status: statusOf(file), priority: fields.priority === "none" ? "medium" : fields.priority, ...(fields.dueAt && { dueAt: fields.dueAt }),
      properties: { calendar: name, calendarTask: uid, ...(url && { link: url }), ...(fields.alarms && { alarms: fields.alarms }) },
    });
    this.note(list, uid, { href: file.href, etag: file.etag, record: record.id, seen: digests(fields), at: record.updatedAt, held });
  }

  /** The user has deleted the record. There, it is deleted only after a yes for this very task, and only as it was then. */
  private deleted(link: Row, file: TaskFile, held: number, writable: boolean): Errand | undefined {
    const same = link.etag === file.etag, wish = this.db.sqlite.prepare("SELECT wish FROM calendar_tasks WHERE list_id = ? AND uid = ?").get(link.list_id!, link.uid!)?.wish;
    if (same && wish === "delete" && writable && !held) return { kind: "delete", uid: link.uid as string, revision: file.etag! };
    // It was changed there after the yes, so that yes was for something else.
    this.db.sqlite.prepare("UPDATE calendar_tasks SET href = ?, etag = ?, held = ?, sent = 0, wish = CASE WHEN ? OR wish = 'keep' THEN wish END WHERE list_id = ? AND uid = ?").run(file.href, file.etag ?? null, held, Number(same), link.list_id!, link.uid!);
    return undefined;
  }

  /** Brings the record to what both sides come to, and says what is left to do at the server. */
  private settle(list: string, uid: string, { link, record: planned, file, remote, local, held }: Pair, writable: boolean): Errand | undefined {
    const record = this.db.getRecord(planned.id);
    // The user has changed it since it was compared. The next pass sees that.
    if (!record || record.updatedAt !== planned.updatedAt) return undefined;
    if (!file || !remote) return writable ? { kind: "write", uid, record: record.id, at: record.updatedAt, next: local, lost: {} } : undefined;
    const mine = writable && !held, seen = link ? JSON.parse(link.seen as string) as Seen : {}, changedAt = file.changedAt ?? this.options.now().toISOString();
    const { next, lost } = merge(local, remote, seen, mine && Date.parse(record.updatedAt) > Date.parse(changedAt)), repeat = this.repeatFrom(record, file, remote);
    // Done here, and the list has gone on to the next date. So this is the next one, and not the one that was done.
    if (file.todo.recurrence && !remote.completed && digests(remote).dueAt !== seen.dueAt) next.completed = false;
    const brought = this.bring(record, local, next, file), changed = repeat === undefined ? brought : this.db.updateRecord(record.id, { repeat }, this.options.actor)!, open = differ(next, remote);
    // The server has refused exactly this already.
    const refused = mine && open.length > 0 && Number(link?.held) === 3 && link!.etag === file.etag && link!.record_at === record.updatedAt;
    this.note(list, uid, { href: file.href, etag: file.etag, record: record.id, seen: digests(remote), at: open.length && !refused ? null : changed.updatedAt, held: refused ? 3 : held });
    // `seen` is what the server has. Until that is something else, a field that differs is a change of the user that is still to go there.
    return open.length && mine && !refused ? { kind: "write", uid, record: record.id, at: changed.updatedAt, next, revision: file.etag, lost } : undefined;
  }

  /** Changes the record where it differs. The history has what was there before. */
  private bring(record: OneDbRecord, from: ReminderFields, to: ReminderFields, file: TaskFile): OneDbRecord {
    const names = differ(from, to), patch: UpdateRecordInput = {};
    if (!names.length) return record;
    for (const name of names) {
      if (name === "title") patch.title = to.title; else if (name === "notes") patch.body = to.notes ?? ""; else if (name === "dueAt") patch.dueAt = to.dueAt ?? null;
      else if (name === "priority") patch.priority = to.priority as OneDbRecord["priority"];
      else if (name === "alarms") { const { alarms: _, ...others } = record.properties; patch.properties = { ...others, ...(to.alarms && { alarms: to.alarms }) }; } else patch.status = statusOf(file);
    }
    // From now on it has words that somebody else can have written, so it is not only the user's own any more. It never goes the other way.
    if (names.includes("title") || names.includes("notes")) this.db.sqlite.prepare("UPDATE records SET provenance = 'web' WHERE id = ?").run(record.id);
    return this.db.updateRecord(record.id, patch, this.options.actor)!;
  }

  /** One request to the server. False ends the pass. */
  private async carryOut(errand: Errand, tasks: CalDavTasks, { id, href, name }: Row, step: <T>(work: (list: Row) => T) => T | undefined, mayWrite: (list: Row) => boolean, signal: AbortSignal): Promise<boolean> {
    const { sqlite } = this.db, list = id as string, place = href as string, { uid } = errand, file = tasks.files.get(uid), mine = "record" in errand ? errand.record : "";
    // Asked again right before each one: the user can have switched it off or changed the task while the one before was on its way.
    const ready = step((row) => {
      if (!mayWrite(row)) return "stop";
      if (errand.kind === "delete") return sqlite.prepare("SELECT 1 FROM calendar_tasks WHERE list_id = ? AND uid = ? AND wish = 'delete' AND NOT EXISTS (SELECT 1 FROM records WHERE id = record_id)").get(list, uid) ? "go" : "skip";
      if (this.db.getRecord(mine)?.updatedAt !== errand.at) return "skip";
      // A new one goes to one list only, and only while this is the list for new ones. Noted before it goes out, so one whose answer is lost is known when it is seen there.
      const known = sqlite.prepare("SELECT list_id, uid FROM calendar_tasks WHERE record_id = ?").all(mine) as Row[];
      if (!errand.revision && (known.length ? !known.every((one) => one.list_id === list && one.uid === uid) : !this.takes(row, mine))) return "skip";
      if (!errand.revision) this.note(list, uid, { href: pathFor(place, uid), record: mine, seen: digests(errand.next), at: errand.at, held: 0, sent: true });
      return "go";
    });
    if (ready !== "go") return ready === "skip";
    let etag: string | undefined;
    try {
      if (errand.kind === "delete") await tasks.deleteItem(place, uid, { ifRevision: errand.revision, signal });
      else {
        const { next } = errand, before = file?.todo, draft: ReminderDraft = { ...next };
        // What Solum has only made up for a task that has none is not written there.
        if (next.priority === "medium" && !before?.priority) draft.priority = "none";
        if (before && !cleanTitle(before.summary) && next.title === (cleanTitle(name as string) || "?")) draft.title = "";
        etag = (errand.revision ? await tasks.updateItem(place, uid, draft, { ifRevision: errand.revision, signal }) : await tasks.createItem(place, draft, { clientToken: uid, signal })).revision;
      }
    } catch (error) {
      const { status = 0 } = error as CalendarError;
      if (errand.kind === "delete" && (status === 404 || status === 410)) { /* Somebody else has done it already. */ }
      // Changed there in between. The next pass reads what it is now.
      else if (status === 412) return true;
      else if (notTaken(status)) {
        this.db.transaction(() => sqlite.prepare("UPDATE calendar_tasks SET held = 3, wish = NULL, record_at = COALESCE(?, record_at) WHERE list_id = ? AND uid = ?").run("at" in errand ? errand.at : null, list, uid));
        return true;
      } else throw error;
    }
    // It has happened, so it is noted whatever the user has switched off meanwhile.
    this.settled(() => {
      if (errand.kind === "delete") { sqlite.prepare("DELETE FROM calendar_tasks WHERE list_id = ? AND uid = ?").run(list, uid); return; }
      if (!sqlite.prepare("SELECT 1 FROM calendar_task_lists WHERE id = ?").get(list)) return;
      let at = errand.at;
      const record = this.db.getRecord(mine), lost = Object.keys(errand.lost) as (keyof ReminderFields)[];
      if (record && record.updatedAt === at && lost.length && file) {
        // What the server had is overwritten there now. The history of the record keeps it.
        const other = this.bring(record, errand.next, { ...errand.next, ...Object.fromEntries(lost.map((key) => [key, errand.lost[key] ?? undefined])) }, file);
        at = this.db.updateRecord(mine, { title: record.title, body: record.body, status: record.status, priority: record.priority, dueAt: record.dueAt ?? null, properties: record.properties }, this.options.actor)?.updatedAt ?? other.updatedAt;
      }
      this.note(list, uid, { href: file?.href ?? pathFor(place, uid), etag, record: mine, seen: digests(errand.next), at, held: 0 });
    });
    return true;
  }
}

const statusOf = ({ completed, cancelled, started }: TaskFile): OneDbRecord["status"] => (cancelled ? "archived" : completed ? "done" : started ? "in_progress" : "todo");
