import { createHash } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import { ChangeReceipts } from "../db/changeReceipts.js";
import type { OneDb, UpdateRecordInput } from "../db/oneDb.js";
import { RecordSearch, type Readable } from "../db/recordSearch.js";
import { indexed } from "../db/searchIndex.js";
import { isIncognito } from "../incognito/session.js";
import { matchesPrefix, queryTerms } from "../memory/ranking.js";
import type { OneDbRecord, RecordStatus } from "../types.js";

/**
 * The records that a paired device may read, and the few things that it may change in them. The user chooses kinds and tags for each device.
 * `Readable` of that choice is in every query here, so what a device may not see is never found, and has the same answer as nothing at all.
 */

/** What the user can choose, one by one. The last three are never part of another one. The records that stand for a dashboard are for the computer only. */
export const DEVICE_KINDS = ["task", "event", "note", "project", "artifact", "meeting", "mail", "capture"] as const;
export type DeviceKind = typeof DEVICE_KINDS[number];
/** `mail` is where a record came from and not a kind of its own, so it opens nothing without one of the others. */
type ShownKind = Exclude<DeviceKind, "mail">;

export interface DeviceReads {
  kinds: DeviceKind[];
  /** Only what has one of these. Null is whatever its tags are, and an empty list is nothing. */
  tags: string[] | null;
}
/** Nothing, until the user chooses something. */
export const NO_READS: DeviceReads = { kinds: [], tags: null };

export const DEVICE_RECORD_LIMITS = {
  page: 50, mostPage: 100,
  /** In characters. */
  query: 200, listTitle: 300, body: 200_000,
  links: 200, files: 100,
  /** What a device can write. */
  title: 1_000, tags: 50, tag: 100,
  /** Tags that the user can choose for one device. */
  chosenTags: 50,
} as const;

/** What a person writes by hand. Everything else a device can only read. */
const WRITTEN: readonly ShownKind[] = ["task", "event", "note", "project"];
const STATUSES: readonly RecordStatus[] = ["inbox", "todo", "in_progress", "done", "archived"];
const PRIORITIES: readonly OneDbRecord["priority"][] = ["low", "medium", "high"];
export const DEVICE_FIELDS = ["title", "body", "status", "priority", "dueAt", "tags"] as const;
export type DeviceField = typeof DEVICE_FIELDS[number];

/** Why nothing was done, for the app on the device. */
export type DeviceRecordWhy = "gone" | "not_now" | "changed" | "read_only" | "not_whole" | "tag";
export class DeviceRecordRefusal extends Error {
  constructor(readonly why: DeviceRecordWhy, message: string, readonly more: { record?: DeviceRecord; tags?: string[] } = {}) { super(message); }
}
/** The one answer for what is not there, was deleted, or may not be seen. */
const gone = () => new DeviceRecordRefusal("gone", "There is no such record.");

export interface DeviceRecordItem {
  id: string; kind: ShownKind; title: string; status: RecordStatus; priority: OneDbRecord["priority"];
  dueAt?: string; startAt?: string; endAt?: string; tags: string[]; updatedAt: string;
}
export interface DeviceRecordPage {
  /** What the user has chosen for this device. */
  kinds: DeviceKind[]; tags: string[] | null;
  /** The one that was changed last comes first. */
  items: DeviceRecordItem[];
  /** For the page after this one. */
  next?: string;
  /** Of the first page without words to look for: how many there are of what the device may see. */
  total?: number;
}
export interface DeviceRecordLink { id: string; kind: ShownKind; title: string; /** `part_of`: this record is a part of that one. `has`: the other way round. `text`: the text has a link to it. */ how: "part_of" | "has" | "text" }
export interface DeviceRecord extends DeviceRecordItem {
  body: string;
  /** False when `body` is too long and was cut, or had a link that this device cannot follow. Then the device cannot change it. */
  whole: boolean;
  createdAt: string;
  /** Stands for all that a device sees of it. A change has to name it. */
  version: string;
  links: DeviceRecordLink[];
  /** Names only. */
  files: { name: string; type: string; size: number }[];
  /** What a device with the right to change can change here. */
  canChange: DeviceField[];
}
export type DeviceRecordChange = Partial<{ title: string; body: string; status: RecordStatus; priority: OneDbRecord["priority"]; dueAt: string | null; tags: string[] }>;

type Row = Record<string, SQLInputValue>;
interface Owner { id: string; name: string }

// The rows here are records and moments together (`allrec`), so a moment is never a meeting, whatever its properties say (#957).
const MEETING = "(r.type <> 'capture' AND json_extract(r.properties, '$.kind') IS 'meeting')";
const KIND = `CASE WHEN ${MEETING} THEN 'meeting' ELSE r.type END`;

/** Which of `records r` a device with this choice may see. What came out of a meeting, a mail or a capture needs that kind too, whatever it is now. */
export function readableBy({ kinds, tags }: DeviceReads): Readable {
  const has = (kind: DeviceKind) => kinds.includes(kind), types = kinds.filter((kind) => kind !== "meeting" && kind !== "mail").map((kind) => `'${kind}'`);
  const all = [`(${has("meeting") ? `${MEETING} OR ` : ""}(NOT ${MEETING} AND r.type IN (${types.join(", ")})))`];
  if (!has("mail")) all.push("r.provenance NOT IN ('mail', 'message', 'notification')");
  if (!has("meeting")) all.push("r.provenance <> 'meet'");
  if (!has("capture")) all.push(`(r.provenance <> 'ocr' OR ${MEETING})`);
  // As the app compares tags.
  if (tags) all.push("EXISTS (SELECT 1 FROM json_each(r.tags) mine JOIN json_each(:readableTags) chosen ON lower(nfc(mine.value)) = lower(nfc(chosen.value)))");
  return { clause: `(${all.join(" AND ")})`, values: tags ? { ":readableTags": JSON.stringify(tags) } : {} };
}

/** The choice of the user, without what is there twice. */
export function readsOf({ kinds, tags }: { kinds: readonly string[]; tags: readonly string[] | null }): DeviceReads {
  if (kinds.some((kind) => !(DEVICE_KINDS as readonly string[]).includes(kind))) throw new TypeError(`kinds can have: ${DEVICE_KINDS.join(", ")}.`);
  const chosen = tags && tagList(tags);
  if (chosen && (chosen.length > DEVICE_RECORD_LIMITS.chosenTags || chosen.some((tag) => tag.length > DEVICE_RECORD_LIMITS.tag))) throw new TypeError(`At most ${DEVICE_RECORD_LIMITS.chosenTags} tags with ${DEVICE_RECORD_LIMITS.tag} characters each.`);
  return { kinds: DEVICE_KINDS.filter((kind) => kinds.includes(kind)), tags: chosen };
}
const tagList = (tags: readonly string[]) => [...new Set(tags.map((tag) => tag.replace(/[\p{C}\s]+/gu, " ").trim()).filter(Boolean))];
/** Wider than the comparison above, so that no letter slips through between the two. */
const sameTag = (tag: string) => tag.normalize("NFC").toLowerCase();

const COLUMNS = `r.id, ${KIND} AS kind, r.title, r.status, r.priority, r.due_at, r.start_at, r.end_at, r.tags, r.updated_at`;
/** What a device may read: the records of One DB and the moments of the screen (#957), shaped as records of One DB. */
const ALL_RECORDS = `SELECT id, type, title, body, status, priority, due_at, start_at, end_at, tags, properties, provenance, created_at, updated_at FROM records
  UNION ALL
  SELECT id, 'capture' AS type, title, body, 'inbox' AS status, 'medium' AS priority, NULL AS due_at, at AS start_at, end_at, '[]' AS tags, properties, provenance, created_at, updated_at FROM moments`;
const WITH_ALL = `WITH allrec AS (${ALL_RECORDS})`;
const short = (text: string, most: number) => (text.length <= most ? text : `${text.slice(0, most - 1).replace(/[\ud800-\udbff]$/, "")}…`);
const toItem = (row: Row): DeviceRecordItem => ({
  id: row.id as string, kind: row.kind as ShownKind, title: row.title as string, status: row.status as RecordStatus, priority: row.priority as OneDbRecord["priority"],
  ...(row.due_at !== null && { dueAt: row.due_at as string }), ...(row.start_at !== null && { startAt: row.start_at as string }), ...(row.end_at !== null && { endAt: row.end_at as string }),
  tags: JSON.parse(row.tags as string) as string[], updatedAt: row.updated_at as string,
});
const inList = (item: DeviceRecordItem): DeviceRecordItem => ({ ...item, title: short(item.title, DEVICE_RECORD_LIMITS.listTitle), tags: item.tags.slice(0, DEVICE_RECORD_LIMITS.tags).map((tag) => short(tag, DEVICE_RECORD_LIMITS.tag)) });
const versionOf = (item: DeviceRecordItem, body: string) => createHash("sha256").update(JSON.stringify([item.kind, item.title, body, item.status, item.priority, item.dueAt, item.startAt, item.endAt, item.tags])).digest("base64url");

const cursorOf = ({ updated_at: at, id }: Row) => Buffer.from(JSON.stringify([at, id])).toString("base64url");
function placeOf(cursor: string): [string, string] {
  let place: unknown;
  try { place = JSON.parse(Buffer.from(cursor, "base64url").toString()); } catch { /* Below. */ }
  if (!Array.isArray(place) || place.length !== 2 || place.some((part) => typeof part !== "string")) throw new TypeError("after must be the next of an answer before.");
  return place as [string, string];
}

/** A link in a text to a record, as the app writes it. */
const LINK = /solum:\/\/record\/([^\s<>()[\]"'\\]*)/gi;
/** Stands where a link was that the device cannot follow. So neither the title nor the id of the other record is there. */
export const HIDDEN_LINK = "[…]";
const idIn = (encoded: string) => { try { return decodeURIComponent(encoded); } catch { return ""; } };

/** From where to where a link is, with its words. When it is not built as the app does it, that is the whole line. */
function linkAt(body: string, at: number, end: number): [number, number] {
  const line: [number, number] = [body.lastIndexOf("\n", at) + 1, body.indexOf("\n", end) < 0 ? body.length : body.indexOf("\n", end)];
  const before = /\]\(\s*<?$/.exec(body.slice(Math.max(0, at - 10), at)), after = /^>?(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/.exec(body.slice(end, end + 2_000));
  if (!before || !after) return line;
  let from = at - before[0].length, depth = 1;
  while (depth && --from >= 0) if (body[from - 1] !== "\\") depth += body[from] === "]" ? 1 : body[from] === "[" ? -1 : 0;
  return depth ? line : [body[from - 1] === "!" ? from - 1 : from, end + after[0].length];
}
function withoutLinks(body: string, isHidden: (id: string) => boolean): string {
  const spans = [...body.matchAll(LINK)].filter(([, id]) => isHidden(idIn(id!))).map((found) => linkAt(body, found.index, found.index + found[0].length)).sort((a, b) => a[0] - b[0]);
  let text = "", to = 0;
  for (const [from, end] of spans) {
    if (end <= to) continue;
    if (from >= to) text += body.slice(to, from) + HIDDEN_LINK;
    to = end;
  }
  return text + body.slice(to);
}

export class DeviceRecords {
  private searching?: RecordSearch;

  constructor(private readonly db: OneDb, private readonly of: {
    /** What the user has chosen for this device, as it is now. */
    reads(device: string): DeviceReads;
    /** The tags that decide for any device what it may see. */
    deciding(): string[];
    /** Whether this request comes for the first time. The caller holds the transaction. */
    once(device: string, request: readonly unknown[]): boolean;
    used(device: Owner): void;
  }) {}

  /**
   * One page, and never a text. `still` is asked after the wait for the index, because the user can have taken the right away meanwhile.
   * With words, all of them have to be in the record, and the order stays the one of the time, because a rank would tell of other records.
   */
  async list(device: Owner, { words = "", kind, after, limit = DEVICE_RECORD_LIMITS.page }: { words?: string; kind?: DeviceKind; after?: string; limit?: number }, still: () => void): Promise<DeviceRecordPage> {
    if (words.length > DEVICE_RECORD_LIMITS.query) throw new TypeError(`q can have at most ${DEVICE_RECORD_LIMITS.query} characters.`);
    if (!Number.isInteger(limit) || limit < 1 || limit > DEVICE_RECORD_LIMITS.mostPage) throw new TypeError(`limit must be from 1 to ${DEVICE_RECORD_LIMITS.mostPage}.`);
    this.mayNow();
    let place = after === undefined ? undefined : placeOf(after);
    const wanted = queryTerms(words), looks = !!words.trim();
    if (wanted.length) {
      await (this.searching ??= new RecordSearch(this.db)).catchUp();
      still();
      this.mayNow();
    }
    const reads = this.of.reads(device.id), { clause, values } = readableBy(reads), where = [clause, ...(kind ? [`${KIND} = :kind`] : [])], given = { ...values, ...(kind && { ":kind": kind }) };
    if (wanted.length) where.push("r.id IN (SELECT d.record_id FROM search_index JOIN search_docs d ON d.doc = search_index.rowid WHERE search_index MATCH :words)");
    const match = wanted.map((term) => `"${term}"${matchesPrefix(term) ? "*" : ""}`).join(" AND "), { sqlite } = this.db, found: Row[] = [];
    // A text with links to other records is looked at once more without those that the device cannot see, so that no word of them is found.
    while (!looks || wanted.length) {
      const rows = sqlite.prepare(`${WITH_ALL} SELECT ${COLUMNS}${wanted.length ? ", CASE WHEN instr(lower(r.body), 'solum://record/') THEN r.body END AS linked" : ""} FROM allrec r
        WHERE ${where.join(" AND ")}${place ? " AND (r.updated_at, r.id) < (:at, :id)" : ""} ORDER BY r.updated_at DESC, r.id DESC LIMIT ${limit + 1}`)
        .all({ ...given, ...(wanted.length && { ":words": match }), ...(place && { ":at": place[0], ":id": place[1] }) }) as Row[];
      found.push(...rows.filter((row) => typeof row.linked !== "string" || this.stillHas(row, wanted, reads)));
      const last = rows.at(-1);
      if (rows.length <= limit || found.length > limit) break;
      place = [last!.updated_at as string, last!.id as string];
    }
    this.of.used(device);
    const shown = found.slice(0, limit);
    return {
      ...reads, items: shown.map((row) => inList(toItem(row))), ...(found.length > limit && { next: cursorOf(shown.at(-1)!) }),
      ...(!looks && after === undefined && { total: sqlite.prepare(`${WITH_ALL} SELECT count(*) AS n FROM allrec r WHERE ${where.join(" AND ")}`).get(given)!.n as number }),
    };
  }

  private stillHas(row: Row, wanted: readonly string[], reads: DeviceReads): boolean {
    const body = row.linked as string, seen = this.seenText(body, reads);
    if (seen === body) return true;
    const has = indexed([row.title, ...(JSON.parse(row.tags as string) as string[]), seen].join("\n")).split(" ");
    return wanted.every((term) => has.some((word) => word === term || (matchesPrefix(term) && word.startsWith(term))));
  }

  /** The text without links to what the device may not see. One to a record that does not exist goes as well, so that nobody can tell the two apart. */
  private seenText(body: string, reads: DeviceReads): string {
    const ids = [...new Set([...body.matchAll(LINK)].map(([, id]) => idIn(id!)))];
    if (!ids.length) return body;
    const seen = new Set(this.visible(ids, reads).map(({ id }) => id));
    return ids.every((id) => seen.has(id)) ? body : withoutLinks(body, (id) => !seen.has(id));
  }

  private visible(ids: readonly string[], reads: DeviceReads): Row[] {
    const { clause, values } = readableBy(reads);
    return this.db.sqlite.prepare(`${WITH_ALL} SELECT ${COLUMNS} FROM json_each(:ids) one JOIN allrec r ON r.id = one.value WHERE ${clause} ORDER BY one.key`).all({ ...values, ":ids": JSON.stringify(ids) }) as Row[];
  }

  one(device: Owner, id: string): DeviceRecord {
    this.mayNow();
    const record = this.look(id, this.of.reads(device.id));
    this.of.used(device);
    return record;
  }

  private look(id: string, reads: DeviceReads): DeviceRecord {
    const [row] = this.visible([id], reads);
    if (!row) throw gone();
    const { sqlite } = this.db, item = toItem(row), more = sqlite.prepare(`${WITH_ALL} SELECT body, created_at, provenance FROM allrec WHERE id = ?`).get(id) as { body: string; created_at: string; provenance: string };
    const seen = this.seenText(more.body, reads), body = short(seen, DEVICE_RECORD_LIMITS.body), whole = body === more.body;
    return {
      ...item, body, whole, createdAt: more.created_at, version: versionOf(item, body), links: this.links(id, body, reads),
      files: sqlite.prepare("SELECT name, mime_type AS type, size_bytes AS size FROM attachments WHERE (record_id = :id OR moment_id = :id) ORDER BY rowid LIMIT :limit").all({ id, limit: DEVICE_RECORD_LIMITS.files }) as unknown as DeviceRecord["files"],
      canChange: !isWritten(item, more.provenance) ? [] : DEVICE_FIELDS.filter((field) => field !== "body" || whole),
    };
  }

  private links(id: string, body: string, reads: DeviceReads): DeviceRecordLink[] {
    const { sqlite } = this.db, ids = (sql: string) => sqlite.prepare(sql).all(id, id).map((row) => row.id as string);
    const all = new Map<string, DeviceRecordLink["how"]>();
    for (const [how, others] of [
      ["part_of", ids("SELECT id FROM (SELECT whole_id AS id, created_at FROM record_links WHERE part_id = ? UNION ALL SELECT whole_id AS id, created_at FROM moment_links WHERE part_id = ?) ORDER BY created_at, id")],
      ["has", ids("SELECT id FROM (SELECT part_id AS id, created_at FROM record_links WHERE whole_id = ? UNION ALL SELECT part_id AS id, created_at FROM moment_links WHERE whole_id = ?) ORDER BY created_at, id")],
      ["text", [...body.matchAll(LINK)].map(([, other]) => idIn(other!))],
    ] as const) for (const other of others) if (other !== id && !all.has(other)) all.set(other, how);
    return this.visible([...all.keys()], reads).slice(0, DEVICE_RECORD_LIMITS.links).map((row) => ({ id: row.id as string, kind: row.kind as ShownKind, title: short(row.title as string, DEVICE_RECORD_LIMITS.listTitle), how: all.get(row.id as string)! }));
  }

  /**
   * The same change as one in the app, with Undo in the history of the record. `version` is the one that the device saw. When the record is
   * another one by now, nothing is written, and the answer has what is there. `key` stands for this one change: the same again changes
   * nothing more, also when the user has decided otherwise in the meantime.
   */
  change(device: Owner, { id, version, change, key }: { id: string; version: string; change: DeviceRecordChange; key: string }): DeviceRecord {
    const wanted = cleaned(change);
    return this.db.transaction(() => {
      this.mayNow();
      const reads = this.of.reads(device.id), now = this.look(id, reads);
      // When something is thrown from here on, this is not kept either.
      if (!this.of.once(device.id, ["change", key, id, version, wanted])) return now;
      if (!now.canChange.length) throw new DeviceRecordRefusal("read_only", "This kind of record can only be changed on the computer.");
      if (now.version !== version) throw new DeviceRecordRefusal("changed", "This record was changed since the device has read it, so nothing was written.", { record: now });
      if (wanted.body !== undefined && !now.canChange.includes("body")) throw new DeviceRecordRefusal("not_whole", "The device does not have all of this text, so it can only be changed on the computer.");
      if (wanted.tags) {
        const deciding = new Set(this.of.deciding().map(sameTag)), had = new Set(now.tags), has = new Set(wanted.tags);
        const moved = [...now.tags.filter((tag) => !has.has(tag)), ...wanted.tags.filter((tag) => !had.has(tag))].filter((tag) => deciding.has(sameTag(tag)));
        if (moved.length) throw new DeviceRecordRefusal("tag", "This tag decides what a device may see, so it can only be added or removed on the computer.", { tags: moved });
      }
      new ChangeReceipts(this.db).edit(id, wanted, "device", { by: "device", name: device.name }, "one");
      this.of.used(device);
      return this.look(id, reads);
    });
  }

  private mayNow() { if (isIncognito(this.db)) throw new DeviceRecordRefusal("not_now", "Not now. Try again later."); }
}

/** Made by hand, and not out of a mail, a meeting or a capture. */
const isWritten = ({ kind }: DeviceRecordItem, provenance: string) => WRITTEN.includes(kind) && !["mail", "message", "notification", "meet", "ocr"].includes(provenance);

/** Looks at each field, because this comes from another device. */
function cleaned(change: DeviceRecordChange): UpdateRecordInput & DeviceRecordChange {
  const { title, body, status, priority, dueAt, tags } = change, { title: mostTitle, tags: mostTags, tag: mostTag } = DEVICE_RECORD_LIMITS, wrong = (text: string) => new TypeError(text);
  const other = Object.keys(change).find((name) => !(DEVICE_FIELDS as readonly string[]).includes(name));
  if (other !== undefined || !Object.keys(change).length) throw wrong(`change can have: ${DEVICE_FIELDS.join(", ")}.`);
  const line = title?.replace(/[\p{C}\s]+/gu, " ").trim();
  if (line !== undefined && (!line || line.length > mostTitle)) throw wrong(`title must have 1 to ${mostTitle} characters.`);
  if (status !== undefined && !STATUSES.includes(status)) throw wrong(`status must be one of: ${STATUSES.join(", ")}.`);
  if (priority !== undefined && !PRIORITIES.includes(priority)) throw wrong(`priority must be one of: ${PRIORITIES.join(", ")}.`);
  if (typeof dueAt === "string" && (dueAt.length > 40 || !/^\d{4}-\d\d-\d\d(?:$|T)/.test(dueAt) || Number.isNaN(Date.parse(dueAt)))) throw wrong("dueAt must be a day, YYYY-MM-DD, or a moment, or null for none.");
  const list = tags && tagList(tags);
  if (list && (list.length > mostTags || list.some((tag) => tag.length > mostTag))) throw wrong(`At most ${mostTags} tags with ${mostTag} characters each.`);
  return { ...(line !== undefined && { title: line }), ...(body !== undefined && { body: body.replaceAll("\0", "") }), ...(status && { status }), ...(priority && { priority }), ...(dueAt !== undefined && { dueAt }), ...(list && { tags: list }) };
}
