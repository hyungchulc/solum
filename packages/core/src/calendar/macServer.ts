import { askProgram } from "../connectors/automation.js";
import { told } from "../texts.js";
import { parseIcs } from "./ics.js";
import { isFixed, isRow, macEventChange, macEventText, macTaskChange, macTaskText, macUid, type MacEvent, type MacTask } from "./macRows.js";
import { CalendarError, digest, type CalendarServer, type Change, type FoundCalendar, type KnownFiles } from "./provider.js";
import { sameFile } from "./rows.js";

/** Solum's own program, started a second time to ask EventKit one thing. See `apple_calendar.rs`. */
export interface MacProgram { /** Missing where solumd was not started by the Mac app. */ program?: string; platform?: NodeJS.Platform; /** Only a test has less time or room. */ timeoutMs?: number; maxBytes?: number }
export const MAC_ASKED = "--apple-calendar";

/** The host that the exclusion rules see. It is no address. */
export const MAC_HOST = "this-mac";
const PLACE = "solum-mac:/calendar/", TASKS = "solum-mac:/list/", ITEM = "/item/";
const DAY = 86_400_000, WITHIN_MS = 60_000, MOST_ANSWER = 48 * 1024 * 1024, MOST = 20_000;
/** EventKit looks through four years at once and no more. */
const FAR = 4 * 365 * DAY;

/** What the program says when it has no answer. The same numbers are in `apple_calendar.m`. */
export const MAC_CODES = { refused: 1, notAsked: 2, writeOnly: 3, gone: 4, changed: 5, notTaken: 6, damaged: 7 } as const;
interface RawCalendar { id: string; name?: string; source?: string; /** EKSourceType. */ sourceType?: number; /** EKCalendarType. */ type?: number; subscribed?: boolean; writable?: boolean; tasks?: boolean }

const failure = (status: number) => Object.assign(told(CalendarError, "Calendar or Reminders on this Mac did not take this change."), { status });
const damaged = () => told(CalendarError, "The server's answer is damaged, so Solum has not used it.");
const numbers = (...values: unknown[]) => values.every((value) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 8.64e15);
const isItem = (one: unknown): one is { id: string } => !!one && typeof (one as { id?: unknown }).id === "string";
const isEvent = (one: unknown): one is MacEvent => isItem(one) && numbers((one as MacEvent).start, (one as MacEvent).end) && ((one as MacEvent).occurrence == null || numbers((one as MacEvent).occurrence));
/** When it was changed last is not in it: iCloud touches that also where nothing is new. */
const versionOf = (text: string) => digest(text.replace(/^LAST-MODIFIED:.*\r\n/gm, ""));

/**
 * The Calendar and Reminders apps of this Mac (#143, #144), dressed as the calendar server that everything else here knows. It is asked through EventKit,
 * by the app itself started once more, because macOS knows the permission by the app. An event that repeats comes as its times in the window, as
 * EventKit works them out, and is only read. New events and tasks are not made there: EventKit gives them an id of its own, which nobody would know when the answer is lost.
 */
export class MacServer implements CalendarServer {
  readonly dropsPast = false;
  private known?: Promise<RawCalendar[]>;

  /** `window` is how far back and ahead Solum looks. */
  constructor(private readonly mac: MacProgram, private readonly options: { now: () => Date; window: { back: number; ahead: number } }) {}

  static supported({ program, platform = process.platform }: MacProgram): boolean { return platform === "darwin" && !!program; }

  private async ask<T extends object>(wanted: { what: string } & Record<string, unknown>, signal: AbortSignal): Promise<T> {
    const { program, timeoutMs = WITHIN_MS, maxBytes = MOST_ANSWER } = this.mac;
    if (!MacServer.supported(this.mac)) throw told(CalendarError, "Only the Solum app on a Mac can read Calendar and Reminders of that Mac.");
    const end = await askProgram(program!, [MAC_ASKED], wanted, { timeoutMs, maxBytes, signal });
    signal.throwIfAborted();
    if ("answer" in end) { if (end.answer && typeof end.answer === "object" && !Array.isArray(end.answer)) return end.answer as T; throw damaged(); }
    if (end.failed === "much") throw told(CalendarError, "This calendar has more events than Solum can take in.");
    if (end.failed === "late") throw told(CalendarError, "Calendar and Reminders on this Mac did not answer in time.");
    const code = "code" in end ? end.code : 0;
    if (code === MAC_CODES.notAsked) throw told(CalendarError, "Solum has not asked for this yet. Press “Allow on Mac” under Apple device connections, for Calendar or for Reminders.");
    if (code === MAC_CODES.refused || code === MAC_CODES.writeOnly) throw told(CalendarError, "macOS does not let Solum read this. Allow full access in System Settings, Privacy & Security, under Calendars or Reminders.");
    if (code === MAC_CODES.gone) throw failure(404);
    if (code === MAC_CODES.changed) throw failure(412);
    if (code === MAC_CODES.notTaken) throw failure(403);
    throw told(CalendarError, "Solum could not ask Calendar and Reminders on this Mac.");
  }

  private raw(signal: AbortSignal): Promise<RawCalendar[]> {
    return this.known ??= this.ask<{ calendars?: unknown }>({ what: "calendars" }, signal).then(({ calendars }) => { if (!Array.isArray(calendars)) throw damaged(); return calendars.filter(isItem) as RawCalendar[]; });
  }
  async calendars(signal: AbortSignal): Promise<FoundCalendar[]> {
    return (await this.raw(signal)).map(({ id, name, source = "", sourceType, type, subscribed, writable, tasks }) => {
      const special = type === 4 || sourceType === 5 ? "birthdays" as const : subscribed || type === 3 || sourceType === 4 ? "subscribed" as const : undefined, readonly = !writable || !!special;
      return {
        href: `${tasks ? TASKS : PLACE}${encodeURIComponent(id)}`, name: name?.trim().slice(0, 200) || source || "?", readonly, about: { source: source.slice(0, 200), ...(special && { special }), ...(sourceType === 2 && { served: true }) },
        ...(tasks && { noEvents: true as const, tasks: { readonly } }),
      };
    });
  }
  /** Nothing there tells whether something has changed, so each pass reads all of it. */
  async standing(place: string, signal: AbortSignal): Promise<{ readonly?: boolean }> {
    return { readonly: (await this.placeOf(place, signal)).readonly };
  }
  /** One that is not there any more has not lost its events: macOS gives a calendar another id when it reads the account anew. */
  private async placeOf(href: string, signal: AbortSignal): Promise<FoundCalendar> {
    const one = (await this.calendars(signal)).find((each) => each.href === href);
    if (!one) throw told(CalendarError, "This Mac does not have this calendar or list any more, or Solum may not see it. Look for new calendars.");
    return one;
  }
  private idOf(href: string) { return decodeURIComponent(href.slice(href.lastIndexOf("/") + 1)); }
  private hrefOf(item: Parameters<typeof macUid>[0]) { return `${ITEM}${encodeURIComponent(macUid(item))}`; }

  private file(events: readonly MacEvent[], here: string) {
    const text = macEventText(events, here);
    return { etag: versionOf(text), text, ...(events.some(isFixed) && { fixed: true as const }) };
  }
  private zone({ zone }: { zone?: unknown }): string { if (typeof zone !== "string" || !zone) throw damaged(); return Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone; }

  async *changes({ href }: { href: string; token: string | null }, known: KnownFiles, signal: AbortSignal): AsyncGenerator<Change> {
    await this.placeOf(href, signal);
    const now = this.options.now().getTime(), { back, ahead } = this.options.window, from = now - back - 2 * DAY, calendar = this.idOf(href);
    // Beyond the window only what does not repeat, as everywhere else.
    const answer = await this.ask<{ events?: unknown; zone?: unknown }>({ what: "events", calendar, from, to: now + ahead + 2 * DAY, far: from + FAR }, signal), here = this.zone(answer);
    if (!Array.isArray(answer.events)) throw damaged();
    if (answer.events.length > MOST) throw told(CalendarError, "This calendar has more events than Solum can take in.");
    // One that cannot be read says nothing about what was deleted.
    const groups = new Map<string, MacEvent[]>(), unread = new Set<string>();
    for (const one of answer.events as unknown[]) {
      if (!isItem(one)) throw damaged();
      const path = this.hrefOf(one);
      if (isEvent(one)) { const group = groups.get(path); if (group) group.push(one); else groups.set(path, [one]); } else unread.add(path);
    }
    for (const path of unread) { groups.delete(path); yield { href: path, missing: true }; }
    for (const [path, events] of groups) {
      const file = this.file(events, here), before = known.get(path);
      if (!before || before.stale || before.etag !== file.etag) yield { href: path, ...file };
    }
    // What was over long ago, or is years ahead, is not in the answer and there all the same.
    const missing = [...known.keys()].filter((path) => !groups.has(path) && !unread.has(path));
    if (missing.length) {
      const still = await this.has(href, missing, signal);
      for (const path of missing) if (!still.has(path)) yield { href: path, gone: true };
    }
    yield { token: null };
  }

  /** Which of these are in this calendar or list, whenever they are. */
  async has(place: string, paths: readonly string[], signal: AbortSignal): Promise<Set<string>> {
    const { there } = await this.ask<{ there?: unknown }>({ what: "there", calendar: this.idOf(place), uids: paths.map((path) => this.idOf(path)) }, signal);
    if (!Array.isArray(there)) throw damaged();
    const found = new Set(there);
    return new Set(paths.filter((path) => found.has(this.idOf(path))));
  }

  /** One that repeats is left out: what it is there is not one text. */
  async files(place: string, asked: readonly string[], signal: AbortSignal): Promise<Map<string, { etag?: string; text: string } | null>> {
    const { items, here } = await this.items(place, asked, signal), found = new Map<string, { etag?: string; text: string } | null>();
    asked.forEach((path, index) => { const one = items[index]; if (one === null) found.set(path, null); else if (isEvent(one) && !isRow(one)) { const { etag, text } = this.file([one], here); found.set(path, { etag, text }); } });
    return found;
  }
  private async items(place: string, asked: readonly string[], signal: AbortSignal): Promise<{ items: unknown[]; here: string }> {
    const answer = await this.ask<{ items?: unknown; zone?: unknown }>({ what: "items", calendar: this.idOf(place), uids: asked.map((path) => this.idOf(path)) }, signal);
    if (!Array.isArray(answer.items) || answer.items.length !== asked.length) throw damaged();
    return { items: answer.items as unknown[], here: this.zone(answer) };
  }

  async tasks(list: string, signal: AbortSignal): Promise<{ href: string; etag?: string; text?: string }[]> {
    const { tasks } = await this.ask<{ tasks?: unknown }>({ what: "tasks", calendar: this.idOf(list) }, signal);
    if (!Array.isArray(tasks) || !tasks.every(isItem)) throw damaged();
    return (tasks as MacTask[]).map((one) => this.taskFile(one));
  }
  private taskFile(task: MacTask) { const text = macTaskText(task); return { href: this.hrefOf(task), etag: versionOf(text), text }; }

  /** As it is there at this moment, when that is what was read. The program looks at the time of the last change once more, right before it saves. */
  private async current(place: string, path: string, etag: string, signal: AbortSignal): Promise<{ item: MacEvent | MacTask; text: string; here: string }> {
    const { items: [item], here } = await this.items(place, [path], signal);
    if (item === null) throw failure(404);
    const task = place.startsWith(TASKS);
    if (!isItem(item) || (!task && (!isEvent(item) || isFixed(item)))) throw failure(403);
    const file = task ? this.taskFile(item) : this.file([item as MacEvent], here);
    if (file.etag !== etag) throw failure(412);
    return { item, text: file.text, here };
  }

  async write(place: string, path: string, text: string, etag: string | null, signal: AbortSignal): Promise<string | undefined> {
    if (etag === null) throw failure(403);
    const { item, text: before, here } = await this.current(place, path, etag, signal), task = place.startsWith(TASKS), next = parseIcs(text), old = parseIcs(before);
    const change = task ? next.todos[0] && old.todos[0] && macTaskChange(next.todos[0], old.todos[0]) : next.events[0] && old.events[0] && macEventChange(next.events[0], old.events[0], here);
    if (!change) throw failure(403);
    if (!Object.keys(change).length) return etag;
    const { item: saved } = await this.ask<{ item?: unknown }>({ what: "save", calendar: this.idOf(place), uid: this.idOf(path), modified: item.modified ?? null, change }, signal);
    // EventKit can have made something else of it. Then it is read once more.
    if (task) return isItem(saved) ? this.taskFile(saved).etag : undefined;
    if (!isEvent(saved)) return undefined;
    const file = this.file([saved], here);
    return sameFile(file.text, text) ? file.etag : undefined;
  }

  async erase(place: string, path: string, etag: string, signal: AbortSignal): Promise<void> {
    const { item } = await this.current(place, path, etag, signal);
    await this.ask({ what: "delete", calendar: this.idOf(place), uid: this.idOf(path), modified: item.modified ?? null }, signal);
  }
}
