import type { OneDb } from "../db/oneDb.js";
import type { SolumText } from "../texts.js";

/** The windows that programs name in their output, with how long each one lasts. A name that is not here is not known, and gives no value. */
export const WINDOW_MS = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000, seven_day_opus: 7 * 86_400_000, seven_day_sonnet: 7 * 86_400_000 };
export type LimitWindow = keyof typeof WINDOW_MS;
/** Whether a limit counts for one model of a program. Those that are only for some models name them. `model` is missing when the program chooses. */
export const countsFor = (window: LimitWindow | undefined, model?: string): boolean => {
  const only = /_(opus|sonnet)$/.exec(window ?? "")?.[1];
  return !only || !!model?.toLowerCase().includes(only);
};
const isWindow = (value: unknown): value is LimitWindow => typeof value === "string" && Object.hasOwn(WINDOW_MS, value);

/** What is known about a limit that was hit. Nothing in it means that the program said no more than that. */
export interface HitLimit {
  window?: LimitWindow;
  resetsAt?: string;
}

/** What the program of a model reported about one of its limits. Everything that it did not report is missing. */
export interface LimitReading extends HitLimit {
  /** Of what the subscription includes, whoever used it. */
  usedPct?: number;
  reached: boolean;
  /** Its window has started over before the program was done, so this says nothing about the one that runs now. */
  over?: boolean;
}

type Json = Record<string, any>;

const HOUR_MS = 3_600_000;
/** No window is longer than a month, and one with a name resets within its length. The hour is for a clock that is not exact. */
const furthest = (window?: LimitWindow) => (window ? WINDOW_MS[window] + HOUR_MS : 32 * 86_400_000);
/** A time further away, or one that is over, is not a reset that Solum understands. */
const resetTime = (ms: number, now: Date, window?: LimitWindow) => (ms > now.getTime() && ms < now.getTime() + furthest(window) ? { resetsAt: new Date(ms).toISOString() } : {});

function claudeReading(window: LimitWindow, info: Json, now: Date): Partial<LimitReading> {
  const { utilization, resetsAt, status } = info, left = resetsAt * 1000 - now.getTime();
  return {
    // Without a status it does not take back what an event before it said.
    window, ...(typeof status === "string" && { reached: status === "rejected" }),
    // A part of 1, not of 100.
    ...(typeof utilization === "number" && utilization >= 0 && utilization <= 1 && { usedPct: Math.round(utilization * 100) }),
    ...(Number.isInteger(resetsAt) && { ...resetTime(resetsAt * 1000, now, window), ...(left <= 0 && left > -WINDOW_MS[window] && { over: true }) }),
  };
}

const CLAUDE_NAMES: Record<string, LimitWindow> = { session: "five_hour", weekly: "seven_day", opus: "seven_day_opus", sonnet: "seven_day_sonnet" };

/** Claude reports its windows in events of its own. The words of an error only name the window, for when the event is missing. */
export function claudeLimits(events: Json[], now: Date): LimitReading[] {
  const found = new Map<LimitWindow, LimitReading>();
  const add = (reading: Partial<LimitReading>) => found.set(reading.window!, { reached: false, ...found.get(reading.window!), ...(reading.resetsAt && { over: undefined }), ...reading });
  for (const { type, rate_limit_info: info } of events) {
    if (type !== "rate_limit_event" || !info || typeof info !== "object") continue;
    for (const [window, part] of Object.entries((info as Json).unifiedWindows ?? {})) {
      if (isWindow(window) && part && typeof part === "object") add(claudeReading(window, part, now));
    }
    if (isWindow(info.rateLimitType)) add(claudeReading(info.rateLimitType, info, now));
  }
  const failed = events.findLast(({ type }) => type === "result");
  const name = failed?.is_error === true && /\bhit your (session|weekly|opus|sonnet) limit\b/i.exec(String(failed.result))?.[1];
  if (name) add({ window: CLAUDE_NAMES[name.toLowerCase()]!, reached: true });
  const readings = [...found.values()], last = events.findLast(({ type }) => type === "rate_limit_event")?.rate_limit_info;
  // A limit that Solum has no name for is one all the same, unless there was an answer after it.
  const unnamed = last?.status === "rejected" && !isWindow(last.rateLimitType) && (!failed || failed.is_error === true) && !hitLimit(readings);
  return unnamed ? [...readings, { reached: true }] : readings;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Codex reports neither windows nor how much is used. When its limit is hit, its error says when to try again, in the local time of
 * this computer, and without a date when that is still today.
 */
export function codexLimits(events: Json[], began: Date, now: Date): LimitReading[] {
  if (events.some(({ type }) => type === "turn.completed")) return [];
  const message = String(events.findLast(({ type }) => type === "turn.failed")?.error?.message ?? events.findLast(({ type }) => type === "error")?.message);
  if (!/\bhit your usage limit\b/i.test(message)) return [];
  const [, month, day, year, hour, minute, half] = /\btry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) (AM|PM)(?:\.|$)/i.exec(message) ?? [];
  const at = { reached: true };
  if (!hour || +hour < 1 || +hour > 12 || +minute! > 59 || (month && !MONTHS.includes(month))) return [at];
  // Past midnight nobody can tell which day was meant.
  if (!month && began.toDateString() !== now.toDateString()) return [at];
  const hours = (+hour % 12) + (half!.toUpperCase() === "PM" ? 12 : 0);
  const time = new Date(month ? +year! : now.getFullYear(), month ? MONTHS.indexOf(month) : now.getMonth(), month ? +day! : now.getDate(),
    hours, +minute!);
  // JavaScript turns February 31 into March 3, and an hour that the clocks skip into the next one. One that they repeat can be either.
  if ((month && time.getDate() !== +day!) || time.getHours() !== hours || new Date(time.getTime() + HOUR_MS).getHours() === hours) return [at];
  return [{ ...at, ...resetTime(time.getTime(), now) }];
}

/** The limit that stands in the way. Of several, the one that lasts longest, because all of them have to be over. */
export function hitLimit(readings: LimitReading[] = []): HitLimit | undefined {
  const [last] = readings.filter(({ reached }) => reached).sort((a, b) => (b.resetsAt ?? "").localeCompare(a.resetsAt ?? ""));
  return last && { ...(last.window && { window: last.window }), ...(last.resetsAt && { resetsAt: last.resetsAt }) };
}

export const LIMIT_NAMES = { five_hour: "5-hour", seven_day: "weekly", seven_day_opus: "weekly Opus", seven_day_sonnet: "weekly Sonnet" } as const;

export function limitText({ window, resetsAt }: HitLimit): SolumText {
  const name = window && { window: { key: LIMIT_NAMES[window] } };
  if (name) return resetsAt ? { key: "Its {window} limit is used up. It resets on {resetsAt}.", params: { ...name, resetsAt } } : { key: "Its {window} limit is used up.", params: name };
  return resetsAt ? { key: "Its limit is used up. It resets on {resetsAt}.", params: { resetsAt } } : { key: "Its limit is used up." };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS model_limits (
  model TEXT NOT NULL,
  window TEXT NOT NULL,
  used_pct INTEGER,
  reached INTEGER NOT NULL,
  resets_at TEXT,
  /* The reset time that was reported first. The later ones can differ by seconds, and it is the same window all the same. */
  known_as TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (model, window)
) WITHOUT ROWID;
`;
const SAME_WINDOW_MS = 5 * 60_000;

/** A value this old says little about now, because the subscription can have been used elsewhere. */
const FRESH_MS = 3_600_000;
const ROOM_PCT = 25;

export interface ModelLimit extends LimitReading {
  model: string;
  /** When the program reported it. */
  at: string;
  /** It has started over since, so how much is used now is not known. */
  over: boolean;
  /** It resets soon and much of it is left, by a value that is fresh. */
  room: boolean;
}

/** The last thing that each program reported about each of its limits. */
export class LimitLog {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
  }

  /**
   * `answered` ends every limit that the program does not report again: it could not have answered otherwise. When it was told which
   * of its models to use (`name`), the limits of its others stay as they are.
   */
  save(model: string, readings: LimitReading[], { answered, name, now }: { answered: boolean; name?: string; now: Date }): void {
    const { sqlite } = this.db;
    this.db.transaction(() => {
      if (answered) {
        const end = sqlite.prepare("UPDATE model_limits SET reached = 0, used_pct = NULL WHERE model = ? AND window = ? AND reached = 1");
        for (const window of ["", ...Object.keys(WINDOW_MS)]) if (!name || !window || countsFor(window as LimitWindow, name)) end.run(model, window);
      }
      for (const { window = "", usedPct, reached, resetsAt, over } of readings) {
        if (over) continue;
        const row = sqlite.prepare("SELECT resets_at, known_as FROM model_limits WHERE model = ? AND window = ?").get(model, window) as { resets_at: string | null; known_as: string | null } | undefined;
        // A report without a time does not take back the one that it gave before for the same window.
        const reset = resetsAt ?? (row?.resets_at && row.resets_at > now.toISOString() ? row.resets_at : null);
        const same = row?.known_as && reset && Math.abs(Date.parse(row.known_as) - Date.parse(reset)) < SAME_WINDOW_MS;
        sqlite.prepare("INSERT OR REPLACE INTO model_limits (model, window, used_pct, reached, resets_at, known_as, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(model, window, usedPct ?? null, Number(reached), reset, same ? row.known_as : reset, now.toISOString());
      }
    });
  }

  list(now = new Date()): (ModelLimit & { knownAs?: string })[] {
    return this.db.sqlite.prepare("SELECT * FROM model_limits ORDER BY model, window").all().flatMap((row) => {
      const window = row.window as string, at = row.at as string, age = now.getTime() - Date.parse(at);
      if (window && !isWindow(window)) return [];
      const length = window ? WINDOW_MS[window as LimitWindow] : undefined;
      const left = row.resets_at === null ? undefined : Date.parse(row.resets_at as string) - now.getTime();
      const over = left === undefined ? length !== undefined && age >= length : left <= 0;
      const usedPct = row.used_pct as number | null, reached = row.reached === 1;
      // Without a name there is nothing to say about it once it is over.
      if (!window && (over || !reached)) return [];
      return [{
        model: row.model as string, at, over, reached: reached && !over,
        ...(window && { window: window as LimitWindow }),
        ...(usedPct !== null && !over && { usedPct }),
        ...(row.resets_at !== null && { resetsAt: row.resets_at as string }),
        ...(row.known_as !== null && { knownAs: row.known_as as string }),
        // The last fifth of the window: an hour of five, and a day and a half of a week.
        room: !over && !reached && usedPct !== null && usedPct <= 100 - ROOM_PCT && age >= 0 && age < FRESH_MS && left !== undefined && length !== undefined && left <= length / 5,
      }];
    });
  }
}
