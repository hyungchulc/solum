import type { OneDbRecord, RecordStatus, RecordType } from "../types.js";
import { isUntouchedExample } from "./exampleRecord.js";

// Before a record is made, look whether the matter is there already (#903). This file is the pure part: it writes nothing and
// never merges on words alone. Only the same outside thing (a calendar UID, a plugin key) is "the same record" without a
// model; everything else is a candidate for a model or the person to judge. The app imports this too, so no Node here.

/** The least of an incoming record this look needs, such as `CreateRecordInput`. */
export interface IncomingRecord {
  id?: string;
  type: RecordType;
  title: string;
  body?: string;
  status?: RecordStatus;
  dueAt?: string;
  startAt?: string;
  endAt?: string;
  tags?: string[];
  properties?: Record<string, unknown>;
}

/** Evidence that two records may be of the same matter. None of it decides alone, except `same-source`. */
export type DuplicateReason = "same-source" | "same-title" | "title-words" | "text-words" | "same-day" | "near-day";
/** What an incoming record says of a finished one that the finished one did not have. */
export type NewDetail = "date" | "place" | "text";

export interface DuplicateCandidate {
  recordId: string;
  title: string;
  type: RecordType;
  status: RecordStatus;
  dueAt?: string;
  startAt?: string;
  updatedAt: string;
  score: number;
  /** Words that both titles (or, for `text-words`, both texts) have, without particles and stop words. */
  matchedWords: string[];
  reasons: DuplicateReason[];
  /** The key both records came from, when they are the same outside thing. */
  sourceKey?: string;
  /** Of a finished record: what is new in the incoming one. Empty when nothing is. */
  newDetails: NewDetail[];
}

export interface DuplicateLookup {
  /** One record without a model: the same outside thing, or the same id. */
  sameSource: DuplicateCandidate[];
  /** May be the same matter. The model or the person decides; words alone never merge these. */
  candidates: DuplicateCandidate[];
  /** Finished records that came again with nothing new: they stay finished. */
  staysFinished: DuplicateCandidate[];
}

/**
 * What a writer notes beside a new record about the records that look like it (#903): only ids, titles and why. It is a
 * notice for the person or the agent to judge, never a reason to merge or drop anything.
 */
export interface DuplicateNotice {
  candidates: { recordId: string; title: string; reasons: DuplicateReason[] }[];
  staysFinished: { recordId: string; title: string; reasons: DuplicateReason[] }[];
}

export interface DuplicateOptions {
  /** How many days apart two dates may be and still count as near. Default: 1 for an event, 14 for a task. */
  nearDays?: number;
  /** Finished records older than this many days are left out. Default 30. */
  finishedDays?: number;
  /** Most candidates in `candidates` and `staysFinished`. `sameSource` is never cut. Default 10. */
  limit?: number;
  /** The day that recency is counted from. Default now. */
  now?: Date;
  /** Leave this record out, such as the record being edited. `incoming.id` is left out too. */
  exceptId?: string;
}

type SourceLike = Partial<IncomingRecord>;
type DateLike = Pick<IncomingRecord, "type" | "dueAt" | "startAt" | "endAt">;

const DAY = 86_400_000;
const STOP = new Set([
  "a", "an", "the", "and", "or", "of", "to", "in", "on", "at", "for", "with", "from", "by", "is", "are", "be",
  "this", "that", "it", "its", "my", "me", "i", "you", "your", "we", "our", "as", "if", "so", "remind", "please",
]);
// Korean particles that stick to a word: "여권을" and "여권" name the same thing.
const PARTICLES = /(?:을|를|이|가|은|는|에서|에게|한테|으로|로|와|과|의|도|만|까지|부터|보다|처럼|마다)$/u;
const WORD = /[\p{L}\p{N}]+/gu;

const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** Words as they are compared: whole letters, lower case, stop words left out. A Korean word that ends like a particle is
 * kept both as it is and without the ending, so that "휴가" and "휴가를" meet at "휴가" (and "회의" keeps "회의", not only
 * "회"). */
export function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  const add = (word: string) => {
    if (word && !STOP.has(word) && !(/^[a-z]+$/.test(word) && word.length < 2)) words.add(word);
  };
  for (const raw of text.normalize("NFKC").toLowerCase().match(WORD) ?? []) {
    add(raw);
    if (raw.length >= 2) {
      const stem = raw.replace(PARTICLES, "");
      if (stem && stem !== raw) add(stem);
    }
  }
  return words;
}

/**
 * What outside thing a record came from, where the source gives one. Two records with one of these keys are one record
 * without a model. A calendar event's key is its UID and day, not the calendar it is in, so the same appointment in two
 * calendars matches.
 */
export function sourceKeysOf(record: SourceLike): string[] {
  const properties = record.properties ?? {};
  if (isUntouchedExample(record)) return [];
  const keys: string[] = [];
  const calendarEvent = textOf(properties.calendarEvent);
  if (calendarEvent) keys.push(`calendar-event:${calendarEvent}`);
  const calendarTask = textOf(properties.calendarTask);
  if (calendarTask) keys.push(`calendar-task:${calendarTask}`);
  const plugin = textOf(properties.plugin), pluginKey = textOf(properties.pluginKey);
  if (plugin && pluginKey) keys.push(`plugin:${plugin}:${pluginKey}`);
  const admission = textOf(properties.taskAdmissionId);
  if (admission) keys.push(`task-admission:${admission}`);
  if (record.id?.startsWith("device-") && textOf(properties.device)) keys.push(`device:${record.id}`);
  return keys;
}

/** The source key that both have, or their id when it is the same. Undefined when they are not the same source. */
export function sameSourceKey(incoming: SourceLike, existing: SourceLike): string | undefined {
  if (isUntouchedExample(incoming) || isUntouchedExample(existing)) return undefined;
  if (incoming.id && existing.id && incoming.id === existing.id) return `id:${incoming.id}`;
  const existingKeys = new Set(sourceKeysOf(existing));
  return sourceKeysOf(incoming).find((key) => existingKeys.has(key));
}

function momentOf(value?: string): number | undefined {
  if (!value) return undefined;
  // A day without a time is that day on this computer's clock, as everywhere in Solum.
  const at = value.length === 10 ? Date.parse(`${value}T00:00:00`) : Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

function dayOf(value?: string): string | undefined {
  const at = momentOf(value);
  if (at === undefined) return undefined;
  const date = new Date(at), pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dayGap(a?: string, b?: string): number | undefined {
  const first = dayOf(a), second = dayOf(b);
  if (!first || !second) return undefined;
  const number = (day: string) => {
    const [year, month, date] = day.split("-").map(Number) as [number, number, number];
    return Date.UTC(year, month - 1, date);
  };
  return Math.abs(number(first) - number(second)) / DAY;
}

const dateOf = (record: DateLike): string | undefined =>
  record.type === "event" ? (record.startAt ?? record.dueAt) : (record.dueAt ?? record.startAt);

const placeOf = (properties: Record<string, unknown> = {}): string | undefined => {
  const location = textOf(properties.location) ?? textOf(properties.meetingAt);
  return location ? plain(location) : undefined;
};

function saysAnotherDate(incoming: string, existing?: string): boolean {
  if (!existing) return true;
  // A day without a time only says the day. It does not overwrite a time that the old record has with another day.
  if (incoming.length === 10) return dayOf(incoming) !== dayOf(existing);
  const a = momentOf(incoming), b = momentOf(existing);
  return a === undefined || b === undefined ? incoming !== existing : a !== b;
}

/**
 * What an incoming record says of a finished one that the finished one did not have. Empty means nothing is new, so the
 * finished one stays finished and is not opened again. A date or place only counts when the incoming record gives one and
 * it differs; what the incoming record omits is not new.
 */
export function newDetailsOf(incoming: IncomingRecord, existing: OneDbRecord): NewDetail[] {
  const details: NewDetail[] = [];
  if (incoming.type === "event") {
    if (incoming.startAt !== undefined && saysAnotherDate(incoming.startAt, existing.startAt)) details.push("date");
    if (incoming.endAt !== undefined && saysAnotherDate(incoming.endAt, existing.endAt)) details.push("date");
  } else if (incoming.type === "task") {
    if (incoming.dueAt !== undefined && saysAnotherDate(incoming.dueAt, existing.dueAt)) details.push("date");
  }
  const place = placeOf(incoming.properties), was = placeOf(existing.properties);
  if (place && place !== was) details.push("place");
  const text = textOf(incoming.body);
  if (text && !plain(existing.body).includes(plain(text))) details.push("text");
  return details;
}

export const isFinishedRecord = (record: Pick<OneDbRecord, "status">): boolean =>
  record.status === "done" || record.status === "archived";

/**
 * The notice that a writer keeps beside a new record: the lookup's candidates and the finished records that came again,
 * as ids, titles and why. A record that shares only a day or a near day with the new one is left out, as in Home: two
 * appointments on one day stay two. Undefined when there is nothing to note. Nothing is merged or dropped because of it.
 */
export function duplicateNoticeOf(found: DuplicateLookup): DuplicateNotice | undefined {
  const worth = ({ reasons }: { reasons: readonly DuplicateReason[] }) => reasons.some((reason) => reason !== "same-day" && reason !== "near-day");
  const note = ({ recordId, title, reasons }: DuplicateCandidate) => ({ recordId, title, reasons });
  const candidates = [...found.sameSource, ...found.candidates].filter(worth).map(note), staysFinished = found.staysFinished.filter(worth).map(note);
  return candidates.length || staysFinished.length ? { candidates, staysFinished } : undefined;
}

/**
 * Looks through records for what is there already before a new one is made. `sameSource` is authoritative (the same
 * outside thing); `candidates` is what a model or the person should judge, including records that were finished lately;
 * `staysFinished` are finished records that came again with nothing new. Words alone never put anything in `sameSource`,
 * and nothing in `records` is changed.
 */
export function lookForExisting(
  incoming: IncomingRecord,
  records: readonly OneDbRecord[],
  options: DuplicateOptions = {},
): DuplicateLookup {
  const now = options.now ?? new Date();
  const finishedBefore = now.getTime() - (options.finishedDays ?? 30) * DAY;
  const limit = Math.max(0, Math.floor(options.limit ?? 10));
  const nearDays = Math.max(0, options.nearDays ?? (incoming.type === "event" ? 1 : 14));
  const incomingTitle = plain(incoming.title);
  const incomingWords = wordsOf(incoming.title);
  const incomingBody = incoming.body ? wordsOf(incoming.body.slice(0, 4000)) : new Set<string>();
  const incomingDate = dateOf(incoming);
  const sameSource: DuplicateCandidate[] = [], candidates: DuplicateCandidate[] = [], staysFinished: DuplicateCandidate[] = [];

  for (const record of records) {
    if (record.id === incoming.id || record.id === options.exceptId) continue;
    if (isUntouchedExample(record)) continue;
    const sourceKey = sameSourceKey(incoming, record);
    if (!sourceKey && record.type !== incoming.type) continue;
    const finished = isFinishedRecord(record);
    if (!sourceKey && finished && !(Date.parse(record.updatedAt) >= finishedBefore)) continue;
    const gap = dayGap(incomingDate, dateOf(record));
    if (!sourceKey && gap !== undefined && gap > nearDays) continue;

    const recordWords = wordsOf(record.title);
    const titleWords = [...incomingWords].filter((word) => recordWords.has(word));
    const sameTitle = !!incomingTitle && incomingTitle === plain(record.title);
    let bodyWords: string[] = [];
    if (!titleWords.length && !sameTitle && incomingBody.size) {
      const recordBody = wordsOf(record.body.slice(0, 4000));
      bodyWords = [...incomingBody].filter((word) => recordBody.has(word));
    }
    const sameDay = gap === 0;
    // A candidate needs something to go on: the same source, words in common, or the same day. Otherwise an open
    // record of the same type from another month would be shown for everything.
    if (!sourceKey && !titleWords.length && !sameTitle && bodyWords.length < 2 && !sameDay) continue;

    const details = finished ? newDetailsOf(incoming, record) : [];
    const titleShare = titleWords.length ? titleWords.length / Math.max(1, Math.min(incomingWords.size, recordWords.size)) : 0;
    let score = Math.round(titleShare * 20) + Math.min(bodyWords.length, 5) * 2;
    if (sameTitle) score += 5;
    if (gap !== undefined) score += sameDay ? 6 : Math.max(1, nearDays - gap + 1);
    if (sourceKey) score += 100;
    const reasons: DuplicateReason[] = [];
    if (sourceKey) reasons.push("same-source");
    if (sameTitle) reasons.push("same-title");
    if (titleWords.length) reasons.push("title-words");
    if (bodyWords.length) reasons.push("text-words");
    if (sameDay) reasons.push("same-day");
    else if (gap !== undefined) reasons.push("near-day");
    const candidate: DuplicateCandidate = {
      recordId: record.id, title: record.title, type: record.type, status: record.status,
      ...(record.dueAt && { dueAt: record.dueAt }), ...(record.startAt && { startAt: record.startAt }),
      updatedAt: record.updatedAt, score,
      matchedWords: [...new Set([...titleWords, ...bodyWords])].sort(),
      reasons, ...(sourceKey && { sourceKey }), newDetails: details,
    };
    if (sourceKey) sameSource.push(candidate);
    // A finished record stays finished only when the incoming one is the same thing: the same source (handled above)
    // or the same title. Sharing only a word or a day is not enough to call it the same task, so anything else goes to
    // `candidates` even when it is finished; otherwise a new task beside an old finished one would be dropped.
    else if (finished && details.length === 0 && sameTitle) staysFinished.push(candidate);
    else candidates.push(candidate);
  }

  const order = (a: DuplicateCandidate, b: DuplicateCandidate) =>
    b.score - a.score || b.updatedAt.localeCompare(a.updatedAt) || a.recordId.localeCompare(b.recordId);
  sameSource.sort(order);
  candidates.sort(order);
  staysFinished.sort(order);
  return { sameSource, candidates: candidates.slice(0, limit), staysFinished: staysFinished.slice(0, limit) };
}
