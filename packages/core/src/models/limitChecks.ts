import { addColumn, type OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { privateMode } from "../privacy/privateMode.js";
import type { Effort } from "../types.js";
import { DEFAULT_RESERVE, getSettings } from "../settings/settings.js";
import { accountChangedAt, withoutAccount } from "./accountIds.js";
import { accountById, atAccount } from "./aiAccounts.js";
import { countsFor, LimitLog, type HitLimit, type LimitReading, type LimitWindow } from "./limits.js";
import { groupChoice, membership, type GroupWindow } from "./groupQuota.js";
import { ledgerOf, recentAgyCatalog, type NamedChoice } from "./namedChoices.js";
import { PROGRAMS } from "./programNames.js";
import { programOrder } from "./programOrder.js";
import type { QuotaRow, QuotaStatus } from "./quotaStatus.js";
import { noteSignIn } from "./signIns.js";
import { UsageLog } from "./usage.js";

// The time that comes with a limit is only a forecast. What a program says when it is asked later can end the limit sooner.

const HOUR_MS = 3_600_000, LONGEST_MS = 24 * HOUR_MS;
/** A number this old says little about a refusal now. */
const FRESH_MS = HOUR_MS;

/** It refused and nothing says until when, `times` in a row, so it is left alone until then. */
interface Wait { times: number; until: string }
interface Check {
  /** The last reading in which every limit was understood. `at` is when the asking began. */
  read?: { at: string; windows: GroupWindow[] };
  /** The last refusal that no answer has followed, with the name of the model that was asked for. */
  refused?: { at: string; window?: LimitWindow; name?: string };
  /** By which models the limit is for: "opus", or "" for all. */
  waits: Record<string, Wait>;
}

/** With each of its accounts. The company behind a key of the user has limits of its own, and those can be over in a moment. */
const isProgram = (model: string) => (PROGRAMS as readonly string[]).includes(withoutAccount(model));
/** No limit has this name. `LimitLog.list` leaves out what it does not know, and the row goes wherever the limits of the program go. */
const ROW = "*";
const scopeOf = (window?: LimitWindow) => /_(opus|sonnet)$/.exec(window ?? "")?.[1] ?? "";

/** No wait is longer than that, so one that seems to be is from before the clock was set back. */
const goesOn = ({ until }: Wait, now: Date) => until > now.toISOString() && Date.parse(until) <= now.getTime() + LONGEST_MS;

/** What the limits that count for a model say together. Undefined when one of them is not known, such as the one that was hit. */
function roomFor(program: string, windows: readonly GroupWindow[], hit: LimitWindow | undefined, name: string | undefined): "room" | "used" | undefined {
  const counting = windows.filter(({ window, group }) => group === undefined ? countsFor(window, name) || window === hit
    // A refusal need not name its group. Only an unambiguous recovery can clear it.
    : withoutAccount(program) !== "claude" || !!name?.toLowerCase().includes(group.toLowerCase()));
  if (counting.some(({ reached, usedPct }) => reached || (usedPct ?? 0) >= 100)) return "used";
  return counting.length && counting.every(({ usedPct }) => usedPct !== undefined) && (!hit || counting.some(({ window, group }) => window === hit && !group)) ? "room" : undefined;
}

/** What a reading says about the next message, one for each window, for the order of Quota and what the user keeps. */
function forRanking(program: string, readings: readonly QuotaRow[]): LimitReading[] {
  // The groups of Claude are weeks of single models, beside the one for all. Antigravity has nothing but groups.
  const known = readings.filter(({ over, usedPct, group }) => !over && usedPct !== undefined && (program === "agy" || !group));
  // Without a verified model the program can choose any of its named groups.
  const grouped = program === "agy" && known.some(({ group }) => group && membership.test(group));
  return [...new Set(known.map(({ window }) => window))].map((window) => {
    const rows = known.filter((row) => row.window === window), open = rows.filter(({ usedPct }) => usedPct! < 100);
    // Older opaque groups still report the least room among those open.
    const { usedPct, resetsAt } = (!grouped && open.length ? open : rows).sort((a, b) => b.usedPct! - a.usedPct! || (a.resetsAt ?? "~").localeCompare(b.resetsAt ?? "~"))[0]!;
    return { window, usedPct, ...(resetsAt && { resetsAt }) };
  });
}

function checked(db: OneDb, model: string): Check {
  const row = db.sqlite.prepare("SELECT * FROM model_limits WHERE model = ? AND window = ? AND at >= ?").get(model, ROW, accountChangedAt(model));
  return row?.checked ? JSON.parse(row.checked as string) as Check : { waits: {} };
}

export function hasRecentGroups(db: OneDb, now: Date): boolean {
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'model_limits'").get()) return false;
  const read = checked(db, "agy").read;
  if (!read) return false;
  const age = now.getTime() - Date.parse(read.at);
  return age >= 0 && age < FRESH_MS && read.windows.length >= 4 && read.windows.every(({ group }) => group && membership.test(group));
}

/** The selected ID and its two windows travel together. Never substitute a
 * group for a newer report or a refusal from the program itself. */
export function quotaLimits(db: OneDb, now: Date, catalog?: readonly NamedChoice[], effort?: Effort) {
  const limits = new LimitLog(db).list(now), agy = limits.filter((row) => row.model === "agy");
  const choices = catalog ?? recentAgyCatalog();
  if (agy.length === 2 && choices.length) {
    const read = checked(db, "agy").read;
    if (read && agy.every((row) => row.asked && !row.reached && row.at === read.at)) {
      const { models, general } = getSettings(db);
      const level = catalog || models.reasoningEffort === "auto" ? effort : models.reasoningEffort;
      const choice = general.onboardingCompleted && groupChoice(read, choices, now, models.reserves.agy ?? DEFAULT_RESERVE, level);
      if (choice) return { limits: [...limits.filter((row) => row.model !== "agy"), ...choice.limits], agyModel: choice.model };
    }
  }
  return { limits };
}

/** What is known about each program, and about each account that was added to one, beside its limits: what it said when it was asked, and how often it refused all the same. */
export class LimitChecks {
  constructor(private readonly db: OneDb) {
    new LimitLog(db);
    addColumn(db, "model_limits", "checked", "TEXT");
  }

  /** Nothing of whoever was signed in there before. */
  private get(model: string): Check {
    return checked(this.db, model);
  }

  private put(model: string, check: Check, now: Date): void {
    this.db.sqlite.prepare("INSERT INTO model_limits (model, window, reached, at, checked) VALUES (?, ?, 0, ?, ?) ON CONFLICT (model, window) DO UPDATE SET at = excluded.at, checked = excluded.checked")
      .run(model, ROW, now.toISOString(), JSON.stringify(check));
  }

  /** Takes in what programs have said. Nothing is stored in incognito, and nothing for one that failed or gave no number: that is not room. */
  read(statuses: readonly QuotaStatus[], now = new Date()): void {
    noteSignIn(this.db, statuses.filter(({ model, at }) => at >= accountChangedAt(model)).map(({ model, signedIn }) => ({ id: model, signedIn })));
    this.db.transaction(() => {
      if (isIncognito(this.db)) return;
      for (const { model, at, asked, signedIn, whole, readings } of statuses) {
        // Another account can have been noted since it was asked.
        if (!isProgram(model) || at < accountChangedAt(model)) continue;
        // Whoever signs in next can be somebody else, so no number of this account is used for them.
        if (signedIn === false) { this.db.sqlite.prepare("DELETE FROM model_limits WHERE model = ?").run(model); continue; }
        if (!readings.length || !asked || model === "agy" && signedIn !== true) continue;
        this.end(model, { asked, whole, readings }, now);
        new LimitLog(this.db).save(model, forRanking(model, readings), { answered: false, now, asked: new Date(asked) });
      }
    });
  }

  /** Ends the limits that a whole reading shows to be over. */
  private end(model: string, { asked, whole, readings }: Pick<QuotaStatus, "whole" | "readings"> & { asked: string }, now: Date): void {
    const check = this.get(model);
    if (!whole || check.read && check.read.at >= asked && check.read.at <= now.toISOString()) return;
    // A number about a window that is over says nothing about the one that runs now.
    const windows = readings.map(({ window, group, usedPct, reached, over, resetsAt }): GroupWindow => ({ window, reached, ...(group && { group }), ...(!over && { usedPct, resetsAt }) }));
    const waits = Object.fromEntries(Object.entries(check.waits).filter(([scope]) => roomFor(model, windows, undefined, scope || undefined) !== "used"));
    this.put(model, { ...check, read: { at: asked, windows }, waits }, now);
    for (const row of this.db.sqlite.prepare("SELECT window FROM model_limits WHERE model = ? AND window <> ? AND at < ? AND (reached = 1 OR used_pct >= 100)").all(model, ROW, asked)) {
      const window = (row.window || undefined) as LimitWindow | undefined;
      if (roomFor(model, windows, window, scopeOf(window) || undefined) === "room") this.db.sqlite.prepare("UPDATE model_limits SET reached = 0, used_pct = NULL WHERE model = ? AND window = ?").run(model, row.window!);
    }
  }

  /**
   * A refusal. When the program gives no time with it, or when its number had shown room since the one before it, so that the number is
   * no proof, the program is left alone: for one hour, then two, four and so on, and never beyond the time that it gave itself. `began`
   * is when the request went out.
   */
  refused(model: string, { window, resetsAt }: HitLimit, { name, began, now }: { name?: string | null; began: Date; now: Date }): void {
    if (!isProgram(model)) return;
    this.db.transaction(() => {
      const check = this.get(model), scope = scopeOf(window), wait = check.waits[scope], { read, refused } = check;
      const room = read && roomFor(model, read.windows, window, name ?? (scope || undefined));
      // Two that went out together are one refusal, and so is one that the user asks for in between.
      const isNew = !wait || wait.until <= began.toISOString();
      // The first refusal has a wait of its own when it comes with a time.
      const counts = !!wait || !resetsAt || room === "room" && !!refused && read!.at > refused.at && read!.at <= began.toISOString();
      if (room === "used") delete check.waits[scope];
      else if (counts && isNew) {
        const times = (wait?.times ?? 0) + 1, until = new Date(now.getTime() + Math.min(LONGEST_MS, HOUR_MS * 2 ** (times - 1))).toISOString();
        check.waits[scope] = { times, until: resetsAt && resetsAt > now.toISOString() && resetsAt < until ? resetsAt : until };
      }
      this.put(model, { ...check, refused: { at: now.toISOString(), ...(window && { window }), ...(name && { name }) } }, now);
    });
  }

  /** An answer ends what stood in its way. A limit of other models of the program than the one that was asked for can still be there. */
  answered(model: string, name: string | null | undefined, now: Date): void {
    this.db.transaction(() => {
      const check = this.get(model), ends = (scope: string) => !scope || name === undefined || !!name?.toLowerCase().includes(scope);
      if (!check.refused && !Object.keys(check.waits).length) return;
      const { refused, ...left } = check;
      this.put(model, { ...left, ...(refused && !ends(scopeOf(refused.window)) && { refused }), waits: Object.fromEntries(Object.entries(check.waits).filter(([scope]) => !ends(scope))) }, now);
    });
  }

  /** Until when a program is left alone. `own` says that it chooses the model itself, and that this is what met the limit before. */
  waits(model: string, name: string | undefined, own: boolean, now: Date): { until: string; only: boolean } | undefined {
    const [last] = Object.entries(this.get(model).waits).filter(([scope, wait]) => goesOn(wait, now) && (!scope || own || !!name?.toLowerCase().includes(scope)))
      .sort(([, a], [, b]) => b.until.localeCompare(a.until));
    return last && { until: last[1].until, only: !!last[0] };
  }

  /** Whether a reading that was taken after the refusal shows room in every limit that counts for this model. */
  ended(model: string, { limit, at }: { limit?: HitLimit; at: string }, name: string | undefined, now: Date): boolean {
    const { read, refused } = this.get(model), since = refused && refused.at > at ? refused.at : at;
    return !!read && read.at > since && read.at <= now.toISOString() && roomFor(model, read.windows, limit?.window, name ?? (scopeOf(limit?.window) || undefined)) === "room";
  }

  /** The programs that Solum would ask, were they not at a limit whose end somebody has to notice. */
  atLimit(now = new Date()): string[] {
    const { models } = getSettings(this.db), at = now.toISOString(), limits = new LimitLog(this.db).list(now), usage = new UsageLog(this.db);
    const listed = new Set([...programOrder(models), ...Object.values(models.taskOverrides), ...Object.values(models.roles).flatMap(({ order }) => order)].map((id) => ledgerOf(atAccount(id))));
    // Antigravity gives no time with a refusal, so nothing waits for one, and its maker does not want it to be asked in a loop.
    return [...listed].filter((model) => {
      const program = withoutAccount(model);
      if (program !== "codex" && program !== "claude" || model !== program && !accountById(model)) return false;
      const { waits, refused } = this.get(model), last = usage.lastOutcome(model);
      return Object.values(waits).some((wait) => goesOn(wait, now))
        || last?.status === "limit" && !!last.limit?.resetsAt && last.limit.resetsAt > at && !this.ended(model, last, refused?.name, now)
        || limits.some((one) => one.model === model && !one.over && !!one.resetsAt && (one.reached || one.usedPct === 100));
    });
  }
}

/** Whether Solum may ask by itself, with nobody there: not in incognito, and not when only models on this computer may be used. */
export function mayLook(db: OneDb): boolean {
  const { general, privacy } = getSettings(db);
  return general.onboardingCompleted && !isIncognito(db) && !privacy.homeLocalOnly && !privateMode(db).localOnly;
}
