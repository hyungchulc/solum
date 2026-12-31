import { told } from "../texts.js";
import { buildAlarm, buildEvent, MOST_ALARMS, limitText, parseDateTime, parseProperty, skippedOf, unescapeText, type IcsAlarm, type IcsCalendar, type IcsEvent, type Prop } from "./ics.js";
import { ask, CalendarError, problemOf, type CalendarProvider, type Change, type FoundCalendar, type KnownFiles } from "./provider.js";
import { isOver } from "./recurrence.js";

// A subscription gives the whole calendar each time, from its first day on. So it is read while it comes, and what is over is not even kept.

/** What is taken in of a subscription. All but the first two are about what is kept, and not about the file. */
export const FEED_LIMITS = {
  bytes: 100 * 1024 * 1024, withinMs: 180_000,
  events: 5000,
  /** Letters in the titles, places and notes of all of them. */
  letters: 20_000_000,
  /** Letters of one line, and of all lines of one event that count here. */
  line: 256 * 1024, event: 1024 * 1024,
  /** Damaged events whose UID is known, and rows that are over and may still have a date that was moved. */
  skipped: 1000, ended: 5000,
};
type Limits = typeof FEED_LIMITS;

/** What a subscription has from the beginning of the window on. */
export type Feed = Pick<IcsCalendar, "name" | "events" | "skippedEvents" | "skipped">;

/** The properties of an event that Solum goes by. Guests, files and everything else can be long, and none of it is looked at. */
const USED = new Set(["UID", "SUMMARY", "DESCRIPTION", "LOCATION", "URL", "DTSTART", "DTEND", "DURATION", "RRULE", "RDATE", "EXDATE", "RECURRENCE-ID", "SEQUENCE", "STATUS", "LAST-MODIFIED"]);
/** And of its alarms. */
const ALARM = new Set(["TRIGGER", "ACTION", "X-APPLE-PROXIMITY"]);
/** Those that are shortened anyway. Any other one would mean something else without its end. */
const TEXTS = new Set(["SUMMARY", "DESCRIPTION", "LOCATION", "URL"]);
const DEEPEST = 50;

/** Puts lines together that come in pieces, and those that go on in the next one (RFC 5545, 3.1). It never holds more than one line, and of that one `most` letters. */
export class ContentLines {
  private line = "";
  private cut = false;
  /** There is a line that can still go on. */
  private open = false;
  /** The next letter is the first one after a line end, so it decides whether the line goes on. */
  private fresh = false;
  /** The last piece ended with a CR, and an LF would belong to it. */
  private cr = false;

  constructor(private readonly most: number, private readonly take: (line: string, cut: boolean) => void) {}

  write(text: string): void {
    if (!text) return;
    let at = this.cr && text[0] === "\n" ? 1 : 0;
    this.cr = false;
    const ends = /[\r\n]/g;
    while (at < text.length) {
      if (this.fresh) {
        this.fresh = false;
        if (text[at] === " " || text[at] === "\t") at++; else this.end();
      }
      ends.lastIndex = at;
      const end = ends.exec(text)?.index ?? text.length, room = this.most - this.line.length;
      this.open = true;
      this.line += text.slice(at, Math.min(end, at + room));
      this.cut ||= end - at > room;
      at = end;
      if (at === text.length) return;
      this.fresh = true;
      if (text[at++] === "\r") { if (at === text.length) this.cr = true; else if (text[at] === "\n") at++; }
    }
  }

  end(): void {
    const { line, cut } = this;
    if (!this.open) return;
    this.line = ""; this.cut = false; this.open = false;
    this.take(line, cut);
  }
}

/** One event while its lines come. `lost`: one of them could not be read or its end is not where it has to be, so nobody knows what is missing. */
interface Draft { props: Record<string, Prop[]>; alarms: IcsAlarm[]; alarm?: Record<string, Prop[]>; letters: number; lost: boolean }

const none = () => told(CalendarError, "What is at this address is not a calendar that Solum can read.");

/**
 * Reads a calendar event by event. Unlike `parseIcs`, which is for the one event of a file that may be written back, it goes on after everything that
 * is damaged: that costs the event it is in, and nothing else. `from` is where the window begins.
 */
export class FeedReader {
  private readonly decoder = new TextDecoder("utf-8");
  private readonly lines: ContentLines;
  private readonly open: string[] = [];
  private readonly feed: Feed & { skipped: NonNullable<Feed["skipped"]> } = { events: [], skippedEvents: 0, skipped: [] };
  /** By UID, without their words. A row can be over and one of its dates moved to next week, and that one is told in the time of the row. */
  private readonly ended = new Map<string, IcsEvent>();
  private began = false;
  private letters = 0;
  private draft?: Draft;

  constructor(private readonly from: number, private readonly limits: Limits = FEED_LIMITS) {
    this.lines = new ContentLines(limits.line, (line, cut) => this.take(line, cut));
  }

  write(piece: Uint8Array): void { this.lines.write(this.decoder.decode(piece, { stream: true })); }

  /** What there was. It throws for one that stops in the middle, because what is missing in it was not deleted. */
  end(): Feed {
    this.lines.write(this.decoder.decode());
    this.lines.end();
    if (!this.began) throw none();
    if (this.open.length) throw told(CalendarError, "The file of this calendar stops in the middle, so Solum has not used it.");
    const { events, skipped, ...rest } = this.feed, rows = new Set(events.filter(({ recurrenceId }) => !recurrenceId).map(({ uid }) => uid)), back = new Set(events.flatMap(({ uid }) => (uid !== undefined && !rows.has(uid) && this.ended.has(uid) ? [uid] : [])));
    return { ...rest, events: [...[...back].map((uid) => this.ended.get(uid)!), ...events], skipped };
  }

  private take(line: string, cut: boolean): void {
    if (!line.trim()) return;
    const name = /^[^:;]*/.exec(line)![0].trim().toUpperCase(), { open } = this, top = open.at(-1);
    if (name === "BEGIN" || name === "END") {
      const part = line.slice(line.indexOf(":") + 1).trim().toUpperCase();
      // A page that asks for a sign-in does not begin like this, and it is not read to its end.
      if (!this.began && (name !== "BEGIN" || part !== "VCALENDAR")) throw none();
      if (name === "BEGIN") this.begins(part); else this.ends(part);
      return;
    }
    if (!this.began) throw none();
    if (top === "VCALENDAR" && name === "X-WR-CALNAME" && this.feed.name === undefined) this.feed.name = limitText(unescapeText(parseProperty(line)?.value.trim() ?? ""), 1000) || undefined;
    const { draft } = this;
    // A damaged line of an alarm costs that alarm.
    if (top === "VALARM" && draft?.alarm && ALARM.has(name) && !cut) { const prop = parseProperty(line); if (prop) draft.alarm[name] ??= [prop]; }
    if (top !== "VEVENT" || !draft) return;
    if (!line.includes(":")) { draft.lost = true; return; }
    if (!USED.has(name)) return;
    const prop = parseProperty(line);
    draft.letters += line.length;
    if (!prop || (cut && !TEXTS.has(name)) || draft.letters > this.limits.event) draft.lost = true;
    // The others still say which event it was.
    else (draft.props[name] ??= []).push(prop);
  }

  private begins(part: string): void {
    const { open } = this;
    if (part === "VCALENDAR" || part === "VEVENT") {
      // Outside of a calendar nothing counts. Inside, whatever is still open has lost its end.
      if (part === "VEVENT" && !open.length) return;
      this.finish(true);
      open.splice(0, open.length, "VCALENDAR");
      this.began = true;
      if (part === "VEVENT") { open.push(part); this.draft = { props: Object.create(null) as Draft["props"], alarms: [], letters: 0, lost: false }; }
      return;
    }
    if (part === "VALARM" && this.draft && open.at(-1) === "VEVENT") this.draft.alarm = {};
    if (open.length && open.length < DEEPEST) open.push(part);
  }

  private ends(part: string): void {
    const { open } = this, at = open.lastIndexOf(part);
    if (at < 0) {
      if (this.draft) this.draft.lost = true;
      // Its beginning could not be read.
      else if (part === "VEVENT" && open.length) this.skip({});
      return;
    }
    if (part === "VALARM" && this.draft?.alarm) {
      const { alarm, alarms } = this.draft, one = buildAlarm(alarm);
      if (one && alarms.length < MOST_ALARMS) alarms.push(one);
      this.draft.alarm = undefined;
    }
    if (part === "VEVENT") this.finish(at !== open.length - 1); else if (part === "VCALENDAR") this.finish(true);
    open.length = at;
  }

  private finish(lost: boolean): void {
    const { draft, from, ended, limits, feed } = this;
    if (!draft) return;
    this.draft = undefined;
    const { props } = draft, event = lost || draft.lost ? undefined : buildEvent(props);
    if (!event) {
      const start = props.DTSTART?.length === 1 ? parseDateTime(props.DTSTART[0]!) : undefined;
      // One that is long over is not missed, as long as it is certain that it did not repeat.
      if (lost || draft.lost || !start || props.RRULE || props.RDATE || props["RECURRENCE-ID"] || !isOver({ summary: "", start, allDay: start.kind === "date" }, from)) this.skip(props);
      return;
    }
    if (isOver(event, from)) {
      const { uid, start, end, allDay, duration, recurrence, sequence, status } = event;
      if (uid !== undefined && !event.recurrenceId && (recurrence || event.extraDates) && (ended.has(uid) || ended.size < limits.ended)) {
        ended.set(uid, copied({ uid, summary: "", start, allDay, ...(end && { end }), ...(duration !== undefined && { duration }), ...(recurrence && { recurrence }), ...(sequence !== undefined && { sequence }), ...(status && { status }) }));
      }
      return;
    }
    this.letters += event.summary.length + (event.description?.length ?? 0) + (event.location?.length ?? 0) + (event.url?.length ?? 0) + 20 * ((event.exceptDates?.length ?? 0) + (event.extraDates?.length ?? 0));
    if (feed.events.length >= limits.events) throw told(CalendarError, "This calendar has more than {count} events that repeat, are still to come, or were in the last three months. Solum cannot take in so many.", { count: limits.events });
    if (this.letters > limits.letters) throw told(CalendarError, "The events of this calendar have more text than Solum can take in.");
    feed.events.push(copied({ ...event, ...(draft.alarms.length > 0 && { alarms: draft.alarms }) }));
  }

  private skip(props: Draft["props"]): void {
    const { skipped } = this.feed;
    this.feed.skippedEvents++;
    // An empty UID stands for any: then nothing that is missing counts as deleted.
    if (skipped.length < this.limits.skipped) skipped.push(copied(skippedOf(props))); else if (skipped.length === this.limits.skipped) skipped.push({ uid: "" });
  }
}

/** A part of a text keeps all of that text in the memory, and here that would be the whole file, piece by piece. */
const copied = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** An address that gives a whole calendar as one file. Such an address is often its own key, so no text here names more of it than its host. */
export class IcsFeed implements CalendarProvider {
  readonly dropsPast = true;
  /** `from` says where the window begins now. */
  constructor(private readonly address: URL, private readonly from: () => number, private readonly limits: Limits = FEED_LIMITS) {}

  /** Undefined when it is what it was at that ETag. */
  async read(signal: AbortSignal, etag?: string | null): Promise<{ etag: string | null; feed: Feed } | undefined> {
    const { bytes, withinMs } = this.limits, reader = new FeedReader(this.from(), this.limits);
    const answer = await ask(this.address, this.address, {
      signal, secret: false, headers: { Accept: "text/calendar, text/plain;q=0.5, */*;q=0.1", ...(etag && { "If-None-Match": etag }) }, most: bytes, within: withinMs, take: (piece) => reader.write(piece),
      large: () => told(CalendarError, "The file of this calendar is larger than {size} MB. Solum does not read more.", { size: Math.round(bytes / 1024 / 1024) }),
      late: () => told(CalendarError, "This calendar did not arrive in full within {minutes} minutes.", { minutes: Math.round(withinMs / 60_000) }),
    });
    if (answer.status === 304 && etag) return undefined;
    const problem = problemOf(answer);
    if (problem) throw problem;
    return { etag: answer.headers.etag ?? null, feed: reader.end() };
  }

  async calendars(): Promise<FoundCalendar[]> { return [{ href: "", name: "" }]; }

  async *changes(_: unknown, known: KnownFiles, signal: AbortSignal): AsyncGenerator<Change> {
    const last = known.get(""), now = await this.read(signal, last?.stale ? null : last?.etag);
    if (now) yield { href: "", ...now };
    yield { token: null };
  }
}
