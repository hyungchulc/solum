import type { OneDb } from "../db/oneDb.js";
import { getSettings } from "../settings/settings.js";
import { isPrivatePlace } from "./privatePlace.js";
import { namesInRecord } from "./personalText.js";
import { placeholdersIn, readableName, redactOutbound, restoreOutbound, type OutboundKind, type OutboundReplacement } from "./outboundRedaction.js";

/** A value that is known already. */
export type HiddenValue = Pick<OutboundReplacement, "kind" | "value">;
/** How many different values of each kind were taken out. */
export type HiddenCounts = Partial<Record<OutboundKind, number>>;

/** Only when something was taken out, or can be later on. It says nothing about the values. */
const ABOUT = `Personal data was taken out of this request. A text like [EMAIL_1] or [PERSON_2] stands for one real value that you do not see, [BIRTH_1] for a date of birth and [PLACE_1] for an address. Where that value belongs, write the text exactly as it is, with its brackets. Do not guess what it stands for, and do not ask for it.`;

/** It is in no text that the user has written, so what is on its two sides can be told apart again. */
const BETWEEN = "\u0000\u0000";

const looksLikeJson = (text: string) => /^\s*(?:```(?:json)?\s*)?[[{]/.test(text);

/**
 * Private mode for one request: takes personal data out of what goes to a model that does not run on this computer, and puts it back into what
 * comes from there. What stands for what is only in here, and is gone with the request.
 */
export class PrivateCover {
  private known: OutboundReplacement[] = [];
  private readonly avoid = new Set<string>();

  /** Those `outside` are known from somewhere else and are taken out wherever they stand. With `only` nothing else is looked for. */
  constructor(private readonly names: readonly string[], private readonly outside: readonly HiddenValue[] = [], private readonly only = false) {}

  hide(text: string): string {
    const { text: clean, replacements } = redactOutbound(text, {
      names: this.names, known: this.known, avoid: [...this.avoid], onlyValues: this.only,
      // A name that was sure in the message is not in what a tool says of the same person.
      values: [...this.outside, ...this.known.filter(({ kind }) => kind === "person")],
    });
    for (const one of placeholdersIn(text)) this.avoid.add(one);
    this.known = replacements;
    return clean;
  }

  /** Both at once, so that a placeholder stands for the same value in each. With `more`, tools can bring personal data later. */
  hideRequest(system: string, prompt: string, more = false): { system: string; prompt: string } {
    const clean = this.hide(system + BETWEEN + prompt), at = clean.indexOf(BETWEEN);
    const rules = clean.slice(0, at);
    return { system: this.known.length || more ? `${rules}${rules && "\n\n"}${ABOUT}` : rules, prompt: clean.slice(at + BETWEEN.length) };
  }

  /** What a placeholder is in an answer. A name can have stood in the escapes of JSON, which nobody wants to read. */
  private get values(): OutboundReplacement[] {
    return this.known.map((one) => (one.kind === "person" ? { ...one, value: readableName(one.value) } : one));
  }

  show(text: string): string {
    // A value with a quote or a line break would break an answer that a program reads.
    return restoreOutbound(text, looksLikeJson(text) ? this.values.map((one) => ({ ...one, value: JSON.stringify(one.value).slice(1, -1) })) : this.values);
  }

  /** Of an answer that is still written. A placeholder that is cut in two at its end is not there yet, so nobody sees half of one. */
  showPart(text: string): string {
    return this.show(text.replace(/\[(?:[A-Z]{1,6}(?:_\d*)?)?$/, ""));
  }

  /** The same in every text of what a model wants a tool to do. */
  showIn(value: unknown): unknown {
    if (typeof value === "string") return restoreOutbound(value, this.values);
    if (Array.isArray(value)) return value.map((one) => this.showIn(one));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, this.showIn(one)]));
    return value;
  }

  /** Whether something in what a tool should get would be taken out of a request, and of which kinds. */
  finds(value: unknown): OutboundKind[] {
    const { replacements } = redactOutbound(JSON.stringify(value) ?? "", { names: this.names, values: [...this.outside, ...this.known], onlyValues: this.only });
    return [...new Set(replacements.map(({ kind }) => kind))];
  }

  get counts(): HiddenCounts {
    const counts: HiddenCounts = {};
    for (const { kind } of this.known) counts[kind] = (counts[kind] ?? 0) + 1;
    return counts;
  }
}

/** Private mode as it is now, by the settings or by the place that asks. All of it is read each time, so a change counts from the next request on. */
export function privateMode(db: Pick<OneDb, "sqlite">): { on: boolean; localOnly: boolean; cover(): PrivateCover } {
  const { privateMode: always, privateLocalOnly, privateNames } = getSettings(db).privacy, on = always || isPrivatePlace();
  return { on, localOnly: on && privateLocalOnly, cover: () => new PrivateCover(privateNames, [...namesInRecords(db), ...keptValues(db)]) };
}

/**
 * What a request to a model somewhere else goes through. Outside of private mode it still takes out what stood in a private message before,
 * because the conversation goes along with later messages, and what was kept back once would go out with the next one.
 */
export function outgoingCover(db: Pick<OneDb, "sqlite">): PrivateCover | undefined {
  const mode = privateMode(db);
  if (mode.on) return mode.cover();
  const values = keptValues(db);
  return values.length ? new PrivateCover([], values, true) : undefined;
}

/** What would go out instead of a text of the user. Nothing is sent or kept, and it does not matter whether private mode is on. */
export function tryPrivateMode(db: Pick<OneDb, "sqlite">, text: string): { text: string; counts: HiddenCounts } {
  const cover = privateMode(db).cover();
  return { text: cover.hide(text), counts: cover.counts };
}

const has = (sqlite: OneDb["sqlite"], table: string) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;

const kept = new WeakMap<OneDb["sqlite"], Map<number, { text: string; values: HiddenValue[] }>>();
/** The values in the private messages and their answers. They are written down nowhere: they are found again in the messages, and go with them. */
function keptValues(db: Pick<OneDb, "sqlite">): HiddenValue[] {
  const { sqlite } = db;
  if (!has(sqlite, "conversation_turns") || !sqlite.prepare("SELECT 1 FROM pragma_table_info('conversation_turns') WHERE name = 'private_mode'").get()) return [];
  const before = kept.get(sqlite), now = new Map<number, { text: string; values: HiddenValue[] }>();
  for (const { id, message, reply } of sqlite.prepare("SELECT id, message, reply FROM conversation_turns WHERE private_mode = 1").all()) {
    const text = `${message}\n\n${reply}`, known = before?.get(id as number);
    now.set(id as number, known?.text === text ? known : { text, values: valuesIn(text, getSettings(db).privacy.privateNames) });
  }
  kept.set(sqlite, now);
  return [...new Map([...now.values()].flatMap(({ values }) => values).map((one) => [`${one.kind}\0${one.value}`, one])).values()];
}
const valuesIn = (text: string, names: readonly string[]): HiddenValue[] => redactOutbound(text, { names }).replacements.map(({ kind, value }) => ({ kind, value }));

/** The newest records of each workspace are enough, and only the beginning of a long note: all of this is read before a request goes out. */
const RECORDS = 2000, BODY = 1000;
const people = new WeakMap<OneDb["sqlite"], { records: Map<string, { at: string; names: string[] }>; mark: string }>();
/** Names in the user's own tasks, events, notes and projects, where the text shows that they are names. There "Lunch with Ana Silva" says who Ana Silva is. */
function namesInRecords(db: Pick<OneDb, "sqlite">): HiddenValue[] {
  const { sqlite } = db;
  if (!has(sqlite, "records")) return [];
  const which = "type IN ('task', 'event', 'note', 'project')", { n, at } = sqlite.prepare(`SELECT count(*) AS n, max(updated_at) AS at FROM records WHERE ${which}`).get()!;
  const mark = `${n} ${at}`;
  let known = people.get(sqlite);
  if (known?.mark !== mark) {
    const before = known?.records, records = new Map<string, { at: string; names: string[] }>();
    for (const row of sqlite.prepare(`SELECT id, title, substr(body, 1, ${BODY}) AS body, updated_at FROM records WHERE ${which} ORDER BY updated_at DESC LIMIT ${RECORDS}`).all()) {
      const id = row.id as string, changed = row.updated_at as string, same = before?.get(id);
      records.set(id, same?.at === changed ? same : { at: changed, names: namesInRecord(row.title as string, row.body as string) });
    }
    people.set(sqlite, known = { records, mark });
  }
  return [...new Set([...known.records.values()].flatMap(({ names }) => names))].map((value) => ({ kind: "person", value }));
}
