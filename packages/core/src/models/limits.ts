import { addColumn } from "../db/addColumn.js";
import type { OneDb } from "../db/oneDb.js";
import type { SolumText } from "../texts.js";
import { accountChangedAt } from "./accountIds.js";

/** The windows that programs name in their output, with how long each one lasts. A name that is not here is not known, and gives no value. */
export const WINDOW_MS = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000, seven_day_opus: 7 * 86_400_000, seven_day_sonnet: 7 * 86_400_000,
  /** The month that is paid for, or a shorter one of the plan. Only the program says when it ends, and this is the longest that it can be. */
  billing_period: 31 * 86_400_000 };
export const LIMIT_WINDOW_MS = WINDOW_MS;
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
  reached?: boolean;
  /** Its window has started over before the program was done, so this says nothing about the one that runs now. */
  over?: boolean;
}

type Json = Record<string, any>;

/** The words that Claude has for the state of a window. Any other word, or none, says nothing about it. */
const REACHED = new Map<unknown, boolean>([["rejected", true], ["allowed", false], ["allowed_warning", false]]);

const HOUR_MS = 3_600_000;
/** No window is longer than a month, and one with a name resets within its length. The hour is for a clock that is not exact. */
const furthest = (window?: LimitWindow) => (window ? LIMIT_WINDOW_MS[window] + HOUR_MS : 32 * 86_400_000);
/** A time further away, or one that is over, is not a reset that Solum understands. */
const resetTime = (ms: number, now: Date, window?: LimitWindow) => (ms > now.getTime() && ms < now.getTime() + furthest(window) ? { resetsAt: new Date(ms).toISOString() } : {});

function claudeReading(window: LimitWindow, info: Json, now: Date): LimitReading {
  const { utilization, resetsAt, status } = info, left = resetsAt * 1000 - now.getTime();
  return {
    window, ...(REACHED.has(status) && { reached: REACHED.get(status) }),
    // A part of 1, not of 100. Only all of it is 100, because nothing asks a program of which 100% is used.
    ...(typeof utilization === "number" && utilization >= 0 && utilization <= 1 && { usedPct: utilization === 1 ? 100 : Math.min(99, Math.round(utilization * 100)) }),
    ...(Number.isInteger(resetsAt) && { ...resetTime(resetsAt * 1000, now, window), ...(left <= 0 && left > -WINDOW_MS[window] && { over: true }) }),
  };
}

const CLAUDE_NAMES: Record<string, LimitWindow> = { session: "five_hour", weekly: "seven_day", opus: "seven_day_opus", sonnet: "seven_day_sonnet" };

/**
 * Claude reports its windows in events of its own. The words of an error only name the window, for when the event is missing.
 * Only an event that allows the same window takes back that it was reached. Whether there was an answer all the same is for the caller to say.
 */
export function claudeLimits(events: Json[], now: Date): LimitReading[] {
  const found = new Map<LimitWindow, LimitReading>();
  const add = (reading: LimitReading) => {
    const before = found.get(reading.window!);
    // One is about the window that runs now and the other about the one before it, so they do not go together.
    if (before?.over && before.reached && reading.reached === undefined) return;
    if (before?.resetsAt && reading.over) return;
    found.set(reading.window!, { ...before, ...(reading.resetsAt && { over: undefined }), ...reading });
  };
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
  const readings = [...found.values()];
  // A limit that Solum has no name for is one all the same, and no later event is known to be about it.
  const refused = (window: unknown, part: unknown) => !isWindow(window) && (part as Json | null)?.status === "rejected";
  const unnamed = events.some(({ type, rate_limit_info: info }) => type === "rate_limit_event" && info && typeof info === "object"
    && (refused(info.rateLimitType, info) || Object.entries((info as Json).unifiedWindows ?? {}).some(([window, part]) => refused(window, part))));
  return unnamed && !hitLimit(readings) ? [...readings, { reached: true }] : readings;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Codex reports neither windows nor how much is used. When its limit is hit, its error says when to try again, in the local time of
 * this computer, and without a date when that is still today.
 */
export function codexLimits(events: Json[], began: Date, now: Date): LimitReading[] {
  // What fails after it, like a turn that then ends with "Request failed.", takes nothing back. Only an answer does, see `afterAnswer`.
  const message = events.map(({ type, message, error }) => String(type === "turn.failed" ? error?.message : type === "error" ? message : ""))
    .findLast((text) => /\bhit your usage limit\b/i.test(text));
  if (!message) return [];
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

/**
 * What is left of the readings once there was an answer: no limit stood in its way. One that is only for other models of the program
 * than the one that was asked for (`name`) can be reached all the same.
 */
export const afterAnswer = (readings: LimitReading[], name?: string): LimitReading[] =>
  readings.flatMap((reading) => (!reading.window ? [] : countsFor(reading.window, name) ? { ...reading, reached: false } : reading));

/** The limit that stands in the way. Of several, the one that lasts longest, because all of them have to be over. */
export function hitLimit(readings: LimitReading[] = []): HitLimit | undefined {
  const [last] = readings.filter(({ reached }) => reached).sort((a, b) => (b.resetsAt ?? "").localeCompare(a.resetsAt ?? ""));
  return last && { ...(last.window && { window: last.window }), ...(last.resetsAt && { resetsAt: last.resetsAt }) };
}

/** Commands report a used-up limit only in words. A full disk has a quota, too. */
const LIMIT_REPORT = /\b(rate|usage|session|weekly|daily|monthly|5-hour|spend(ing)?) limit|limit reached|hit your [\w -]*limit|(?<!\bdis[ck] )quota|too many requests|\b429\b/i;
export const saysLimit = (words: string): boolean => LIMIT_REPORT.test(words);

export const LIMIT_NAMES = { five_hour: "5-hour", seven_day: "weekly", seven_day_opus: "weekly Opus", seven_day_sonnet: "weekly Sonnet", billing_period: "billing period" } as const;

export function limitText({ window, resetsAt }: HitLimit): SolumText {
  const name = window && { window: { key: LIMIT_NAMES[window] } };
  if (name) return resetsAt ? { key: "Its {window} limit is used up. It resets on {resetsAt}.", params: { ...name, resetsAt } } : { key: "Its {window} limit is used up.", params: name };
  return resetsAt ? { key: "Its limit is used up. It resets on {resetsAt}.", params: { resetsAt } } : { key: "Its limit is used up." };
}

/** Whether this is why a program that was asked did not answer. Another one can answer instead then. */
export function isUsedUp({ key, params }: SolumText): boolean {
  const reason = params?.reason;
  return key === "{name} says that the credit or the spending limit of your account there is used up."
    || typeof reason === "object" && !Array.isArray(reason) && /^Its (\{window\} )?limit is used up\./.test(reason.key);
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
export const LIMIT_READING_FRESH_MS = 3_600_000;
const ROOM_PCT = 25;

export interface ModelLimit extends LimitReading {
  model: string;
  reached: boolean;
  /** When the program reported it. */
  at: string;
  /** It said so when it was asked for its usage, and not along with an answer. */
  asked?: true;
  /** It has started over since, so how much is used now is not known. */
  over: boolean;
  /** It resets soon and much of it is left, by a value that is fresh. */
  room: boolean;
}

/** The last thing that each program reported about each of its limits, along with an answer or when it was asked. */
export class LimitLog {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
    addColumn(db, "model_limits", "source", "TEXT");
  }

  /**
   * `answered` ends every limit that the program does not report again: it could not have answered otherwise. When it was told which
   * of its models to use (`name`), the limits of its others stay as they are. `null` is its own choice next to models with names: nobody
   * knows which one that was, so a limit that is only for some of them stays.
   *
   * `asked` is when the program was asked for its usage, for readings that came of that. The newest one of a window counts, whichever way it
   * came. A refusal is not ended by them here: `LimitChecks` knows whether they are enough for that.
   */
  save(model: string, readings: LimitReading[], { answered, name, now, asked }: { answered: boolean; name?: string | null; now: Date; asked?: Date }): void {
    const { sqlite } = this.db;
    this.db.transaction(() => {
      // Of another account, which was signed in there before.
      sqlite.prepare("DELETE FROM model_limits WHERE model = ? AND at < ?").run(model, accountChangedAt(model));
      if (answered) {
        const end = sqlite.prepare("UPDATE model_limits SET reached = 0, used_pct = NULL WHERE model = ? AND window = ? AND (reached = 1 OR used_pct >= 100)");
        for (const window of ["", ...Object.keys(WINDOW_MS)]) if (name === undefined || !window || countsFor(window as LimitWindow, name ?? undefined)) end.run(model, window);
      }
      for (const { window = "", usedPct, reached, resetsAt, over } of readings) {
        if (over) continue;
        const row = sqlite.prepare("SELECT reached, used_pct, resets_at, known_as, at, source FROM model_limits WHERE model = ? AND window = ?").get(model, window) as { reached: number; used_pct: number | null; resets_at: string | null; known_as: string | null; at: string; source: string | null } | undefined;
        if (asked && row && (row.reached === 1 && (row.resets_at ?? "~") > now.toISOString() || row.at >= asked.toISOString() && row.at <= now.toISOString())) {
          // The refusal stays as it is, and only this may tell when it ends.
          if (row.reached === 1 && row.resets_at === null && usedPct === 100 && resetsAt) sqlite.prepare("UPDATE model_limits SET resets_at = ?, known_as = ? WHERE model = ? AND window = ?").run(resetsAt, resetsAt, model, window);
          continue;
        }
        // A report without a time does not take back the one that it gave before for the same window.
        const reset = resetsAt ?? (row?.resets_at && row.resets_at > now.toISOString() ? row.resets_at : null);
        const same = row?.known_as && reset && Math.abs(Date.parse(row.known_as) - Date.parse(reset)) < SAME_WINDOW_MS;
        // A report that does not say whether the limit is reached leaves what was known, as long as it is about the same window.
        const running = row && (row.resets_at ? row.resets_at > now.toISOString() && same : Date.parse(row.at) > Date.parse(reset ?? now.toISOString()) - (window ? LIMIT_WINDOW_MS[window] : 0));
        // An answer often says only that its limit was not in the way. That is no newer number than the one that was asked for.
        const keeps = usedPct === undefined && !reached && running && row.source !== null && row.used_pct !== null && row.used_pct < 100;
        sqlite.prepare("INSERT OR REPLACE INTO model_limits (model, window, used_pct, reached, resets_at, known_as, at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(model, window, usedPct ?? (keeps ? row.used_pct : null), Number(reached ?? Boolean(running && row.reached === 1)), reset, same ? row.known_as : reset,
            keeps ? row.at : (asked ?? now).toISOString(), asked || keeps ? "asked" : null);
      }
    });
  }

  /** A limit that was hit just now, with its end from what the program has said before where it has not named one. `name` as in `save`. */
  withEnd(model: string, hit: HitLimit, name: string | null | undefined, now: Date): HitLimit {
    if (hit.resetsAt) return hit;
    const usedUp = this.list(now).filter((one) => one.model === model && (one.reached || one.usedPct === 100)
      && (hit.window ? one.window === hit.window : countsFor(one.window, name ?? undefined)));
    return hitLimit(usedUp.map(({ window, resetsAt }) => ({ window, resetsAt, reached: true }))) ?? hit;
  }

  list(now = new Date()): (ModelLimit & { knownAs?: string })[] {
    return this.db.sqlite.prepare("SELECT * FROM model_limits ORDER BY model, window").all().flatMap((row) => {
      const window = row.window as string, at = row.at as string, age = now.getTime() - Date.parse(at);
      if (window && !isWindow(window) || at < accountChangedAt(row.model as string)) return [];
      const length = window ? LIMIT_WINDOW_MS[window as LimitWindow] : undefined;
      const left = row.resets_at === null ? undefined : Date.parse(row.resets_at as string) - now.getTime();
      const over = left === undefined ? length !== undefined && age >= length : left <= 0;
      const usedPct = row.used_pct as number | null, reached = row.reached === 1;
      // Without a name there is nothing to say about it once it is over.
      if (!window && (over || !reached)) return [];
      return [{
        model: row.model as string, at, over, reached: reached && !over, ...(row.source !== null && { asked: true as const }),
        ...(window && { window: window as LimitWindow }),
        ...(usedPct !== null && !over && { usedPct }),
        ...(row.resets_at !== null && { resetsAt: row.resets_at as string }),
        ...(row.known_as !== null && { knownAs: row.known_as as string }),
        // The last fifth of the window: an hour of five, and a day and a half of a week.
        room: !over && !reached && usedPct !== null && usedPct <= 100 - ROOM_PCT && age >= 0 && age < LIMIT_READING_FRESH_MS && left !== undefined && length !== undefined && left <= length / 5,
      }];
    });
  }
}
