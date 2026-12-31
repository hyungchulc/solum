import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { AttachmentMeta, MemoryAdapter, OneDbRecord } from "../types.js";
import type { TaskRepeat } from "../calendar/repeat.js";
import type { OneDb, UpdateRecordInput } from "../db/oneDb.js";
import { linkRecords } from "../db/recordLinks.js";
import { assertNotIncognito } from "../incognito/session.js";
import { mapLinks, type WrittenLink } from "../memory/links.js";
import { pageHash, StalePageError } from "../memory/memoryForest.js";
import { checkReaderPath, layerOfPath, newPageFolder } from "../memory/pages.js";
import { reasonOf, told, type SolumText } from "../texts.js";
import { linkTarget, safeName } from "./names.js";
import { withoutNotionId } from "./fields.js";
import { readNotes, sha256, type Bundle, type Difference, type ImportFormat, type ImportSource, type LeftOutFile, type ReadNote } from "./notes.js";
import { frontText } from "./yaml.js";
import type { Language } from "../languages.js";
import type { Comments } from "./notionHtml.js";
import { planViews, suggestedViews, writeViews, type PlannedView } from "./notionViews.js";
import { tooMuch, TRANSFER_LIMITS, TransferError } from "./zip.js";

export type ImportDestination = "records" | "memory";
export type ConflictChoice = "skip" | "copy";
export type ImportAction = "create" | "copy" | "update" | "duplicate" | "conflict";
/** What an import changes in a record that is here. */
export type ImportedField = "title" | "body" | "type" | "status" | "priority" | "dueAt" | "startAt" | "endAt" | "repeat" | "tags" | "properties" | "partOf" | "files";

export interface ImportOptions {
  destination: ImportDestination;
  conflicts: ConflictChoice;
  /** For the few words that an import writes itself, such as the heading above comments. */
  language?: Language;
}

export interface PlannedNote {
  source: string;
  kind: ReadNote["kind"];
  title: string;
  action: ImportAction;
  /** The title of the record, or the path of the memory page. */
  target: string;
  /**
   * Why it is not simply created: the same source, title or page is there, or the record it was exported from. Or both sides have
   * changed the same field since the last import, the user has deleted the record, or the source did not give all of the note.
   */
  because?: "source" | "title" | "page" | "record" | "edited" | "trash" | "unread";
  /** What is brought up to date, or for "edited", what both sides have changed. */
  fields?: ImportedField[];
  tags: string[];
  /** The titles of what it is a page or a row of. */
  within: string[];
  /** How many links lead to other notes that are there. */
  links: number;
  files: number;
  missing: string[];
  unclear: string[];
  differences: Difference[];
}

export interface ImportPreview extends ImportOptions {
  /** Stands for everything that is shown here and all contents behind it. The import does exactly this, or nothing. */
  receipt: string;
  format: ImportFormat;
  counts: Record<ImportAction, number>;
  notes: PlannedNote[];
  leftOut: LeftOutFile[];
  /** Notes for the other destination in an export by Solum. */
  others: number;
  /** Solum only reads the memory that they would go to. */
  readOnly: boolean;
  /** Views of the databases of Notion. A memory has none. */
  views: PlannedView[];
  /** How far comments were read, when they came from Notion itself. */
  comments?: { how: "pages" | "all" | "refused"; count: number };
}

export interface ImportResult {
  created: number;
  /** Records that were here, and got what has changed since the last import. */
  updated: number;
  /** Memory pages that wait for the user. */
  proposed: number;
  /** Views that were made or brought up to date. */
  views?: number;
  failed: { source: string; reason: string | SolumText }[];
}

export interface ImportTarget {
  db: OneDb;
  /** The memory in use, and which connection to it this is. */
  memory: MemoryAdapter;
  instance: string;
}

/** The notes, or what is there already, are not what the preview showed. */
export class StaleImportError extends TransferError {}

interface Plan {
  note: ReadNote;
  action: ImportAction;
  target: string;
  because?: PlannedNote["because"];
  /** The record that is this note already. */
  existing?: string;
  /** The one that links lead to, when there is also a copy of it. */
  original?: string;
  fields?: ImportedField[];
  update?: Update;
}

const lower = (text: string) => text.normalize("NFC").trim().toLowerCase();

/** What a record got from its last import. By it, the next one tells what the user has changed since, and what the source has. */
interface Written {
  /** In the source, and as the record was called. */
  title: string;
  named: string;
  /** A digest of the text. */
  body: string;
  type: string;
  status: string;
  priority: string;
  dueAt?: string;
  startAt?: string;
  endAt?: string;
  repeat?: TaskRepeat;
  tags: string[];
  properties: Record<string, unknown>;
  partOf: string[];
  /** Digests of the files. */
  files: string[];
  /** The comments as they stand in the text, for a later import that does not know them, such as one by an export. */
  comments?: Said;
}

/** The end of the text of a record: comments with links that lead to records, below a heading in the language of the first import. */
interface Said extends Comments {
  heading: string;
}
const HEADINGS: Record<Language, string> = { en: "Comments", ko: "댓글", ja: "コメント", "zh-Hans": "评论", "zh-Hant": "留言", es: "Comentarios", "pt-BR": "Comentários", fr: "Commentaires", de: "Kommentare", sv: "Kommentarer" };
const withComments = (body: string, said?: Said) => (said && (said.page || said.lines) ? [body, `## ${said.heading}`, said.page, said.lines].filter(Boolean).join("\n\n") : body);

const isCopy = ({ title, named }: Written) => title !== named;

interface Update {
  patch: UpdateRecordInput;
  files: ReadNote["files"];
  link: string[];
  unlink: string[];
}

type IdOf = (identity: string) => string | undefined;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const wholesOf = (note: ReadNote, idOf: IdOf) => [...new Set(note.within.flatMap((identity) => idOf(identity) ?? []))];

/** A link that the reader of Notion made for a relation or a table. Without a record to lead to, it is only its text. */
const isInner = ({ format }: Bundle, target: string) => format === "notion" && target.startsWith("import:");

/** The text of a record, with links to the records that the linked notes have become. */
function textFor(bundle: Bundle, note: ReadNote, text: string, idOf: IdOf): string {
  return mapLinks(text, (link) => {
    const other = bundle.linked(note, link), id = other && idOf(other.identity), isOurs = isInner(bundle, link.target);
    if (!id && !isOurs) return undefined;
    const text = link.kind === "markdown" ? link.text : link.text || posix.basename(link.target).replace(/\.md$/i, "") + (link.heading && ` > ${link.heading}`);
    return id ? `[${text.replaceAll("[", "(").replaceAll("]", ")")}](solum://record/${id})` : text;
  });
}

/** What the note says about comments, and for what it does not know, what the last import has written. */
function saidOf(bundle: Bundle, note: ReadNote, idOf: IdOf, language: Language = "en", last?: Said): Said | undefined {
  const { page, lines } = note.comments ?? {}, own = (text: string | undefined, before: string | undefined) => (text === undefined ? before : textFor(bundle, note, text, idOf));
  const said = { heading: last?.heading ?? HEADINGS[language], page: own(page, last?.page), lines: own(lines, last?.lines) };
  return said.page || said.lines ? said : undefined;
}

function bodyOf(bundle: Bundle, note: ReadNote, idOf: IdOf, language?: Language, last?: Said): { body: string; said?: Said } {
  const said = saidOf(bundle, note, idOf, language, last);
  return { body: withComments(textFor(bundle, note, note.body, idOf), said), ...(said && { said }) };
}

function writtenBy(note: ReadNote, named: string, body: string, partOf: string[], said?: Said): Written {
  const { title, type = "note", status = "inbox", priority = "medium", dueAt, startAt, endAt, repeat, tags, properties, files } = note;
  return { title, named, body: sha256(body), type, status, priority, dueAt, startAt, endAt, ...(repeat && { repeat }), tags, properties, partOf, files: files.map((file) => file.sha256), ...(said && { comments: said }) };
}

/** How a task repeats, without what names other records. Those have ids of their own here. */
const ruleOnly = (repeat: TaskRepeat | undefined) => {
  if (!repeat) return null;
  const { elsewhere: _, next: __, series: ___, ...rest } = repeat;
  return rest;
};

/**
 * What the source has changed since the last import goes into the record, unless the user has changed the same there. Tags, files and
 * what it is a part of are taken one by one, and nothing that the user has added goes away.
 */
function compare(record: OneDbRecord, note: ReadNote, before: Written, body: string, partOf: string[]): { update: Update; fields: ImportedField[]; edited: ImportedField[] } {
  const now = writtenBy(note, before.named, body, partOf), patch: UpdateRecordInput = {}, fields: ImportedField[] = [], edited: ImportedField[] = [];
  const take = <T>(field: ImportedField, was: T, source: T, here: T, set: () => void) => {
    if (same(was, source) || same(here, source)) return;
    if (!same(here, was)) edited.push(field);
    else {
      fields.push(field);
      set();
    }
  };
  if (note.title !== before.title && record.title !== note.title) take("title", before.named, note.title, record.title, () => { patch.title = note.title; });
  take("body", before.body, now.body, sha256(record.body), () => { patch.body = body; });
  for (const field of ["type", "status", "priority"] as const) take<unknown>(field, before[field], now[field], record[field], () => Object.assign(patch, { [field]: now[field] }));
  for (const field of ["dueAt", "startAt", "endAt"] as const) take<unknown>(field, before[field] ?? null, now[field] ?? null, record[field] ?? null, () => Object.assign(patch, { [field]: now[field] ?? null }));
  take<unknown>("repeat", ruleOnly(before.repeat), ruleOnly(now.repeat), ruleOnly(record.repeat), () => { patch.repeat = now.repeat ?? null; });

  const merged = (was: string[], source: string[], here: string[]) => [...here.filter((item) => !was.includes(item) || source.includes(item)), ...source.filter((item) => !was.includes(item) && !here.includes(item))];
  const tags = merged(before.tags, now.tags, record.tags);
  if (!same(tags, record.tags)) {
    patch.tags = tags;
    fields.push("tags");
  }
  const properties = new Map(Object.entries(record.properties)), changed: ImportedField[] = [], clash: ImportedField[] = [];
  for (const key of new Set([...Object.keys(before.properties), ...Object.keys(now.properties)])) {
    const own = (from: Record<string, unknown>) => (Object.hasOwn(from, key) ? from[key] : undefined), was = own(before.properties), source = own(now.properties), here = own(record.properties);
    if (same(was, source) || same(here, source)) continue;
    if (!same(here, was)) clash.push("properties");
    else {
      changed.push("properties");
      if (source === undefined) properties.delete(key);
      else properties.set(key, source);
    }
  }
  if (clash.length) edited.push("properties");
  else if (changed.length) {
    fields.push("properties");
    patch.properties = Object.fromEntries(properties);
  }
  const here = record.partOf ?? [], link = partOf.filter((id) => !before.partOf.includes(id) && !here.includes(id)), unlink = before.partOf.filter((id) => !partOf.includes(id) && here.includes(id));
  if (link.length || unlink.length) fields.push("partOf");
  const files = note.files.filter((file) => !before.files.includes(file.sha256));
  if (files.length) fields.push("files");
  return { update: { patch, files, link, unlink }, fields, edited };
}

interface Known {
  id: string;
  hash: string;
  written: string | null;
}

/** The series here of each one in the source that an earlier import has brought. What comes next in it belongs there. */
function seriesHere(db: OneDb, notes: readonly ReadNote[]): Map<string, string> {
  const find = db.sqlite.prepare("SELECT json_extract(repeats, '$.series') AS series FROM imported_notes JOIN records ON id = record_id WHERE identity = ? AND repeats IS NOT NULL ORDER BY record_id LIMIT 1");
  return new Map(notes.flatMap(({ identity, repeat }) => { const here = repeat && find.get(identity)?.series; return here ? [[repeat.series, here as string] as const] : []; }));
}

function planRecords(db: OneDb, bundle: Bundle, notes: ReadNote[], { conflicts, language }: ImportOptions): Plan[] {
  const titles = new Set<string>(), apart = new Set<string>(), ids = new Set<string>();
  for (const { id, title, type, notion } of db.sqlite.prepare("SELECT id, title, type, identity LIKE 'notion:%' AS notion FROM records LEFT JOIN imported_notes ON record_id = id").all()) {
    ids.add(id as string);
    if (type === "capture") continue;
    titles.add(lower(title as string));
    if (!notion) apart.add(lower(title as string));
  }
  const known = db.sqlite.prepare("SELECT record_id AS id, hash, written, identity = ?1 AS own FROM imported_notes WHERE identity = ?1 OR (source = ?2 AND hash = ?3) ORDER BY own DESC, record_id");
  const deleted = new Map(db.sqlite.prepare("SELECT json_extract(imported, '$.identity') AS identity, json_extract(record, '$.id') AS id FROM trash WHERE imported IS NOT NULL ORDER BY id").all()
    .map(({ identity, id }) => [identity as string, id as string]));
  const copyOf = (note: ReadNote, because: PlannedNote["because"], existing?: string): Plan => {
    if (conflicts === "skip") return { note, action: "conflict", target: note.title, because, ...(existing && { existing }) };
    let target = note.title;
    for (let i = 2; titles.has(lower(target)); i++) target = `${note.title} (${i})`;
    titles.add(lower(target));
    return { note, action: "copy", target, because };
  };
  const again = new Map<ReadNote, Known[]>(), continued = seriesHere(db, notes);
  const plans = notes.map((note): Plan => {
    let before = known.all(note.identity, note.source, note.hash) as unknown as Known[];
    if (!before.length && note.formerly) before = known.all(note.formerly, note.source, note.hash) as unknown as Known[];
    const same = before.find(({ hash }) => hash === note.hash), original = before.find(({ written }) => written && !isCopy(JSON.parse(written) as Written))?.id;
    // With only a part of it, the rest would be lost here. Links still lead to the record that it became before.
    if (note.unread) return { note, action: "conflict", target: note.title, because: "unread", ...(before.length && { existing: before[0]!.id }), ...(original && { original }) };
    if (same) before = [same];
    if (before.length) {
      if (!same || same.written) again.set(note, before);
      return { note, action: same ? "duplicate" : "conflict", target: note.title, because: "source", existing: before[0]!.id, ...(original && { original }) };
    }
    // Links to it still lead to that record, in case it comes back.
    const gone = deleted.get(note.identity) ?? deleted.get(note.formerly ?? "");
    if (gone) return copyOf(note, "trash", gone);
    const exported = note.recordId !== undefined && ids.has(note.recordId) ? note.recordId : undefined;
    // Several notes of the same title in one folder are several notes. One that is here already may be the same. Notion gives each
    // page an id, so another page that came from there is another one, whatever it is called.
    // The next one of a task that repeats is called like the one before it.
    const because = exported ? "record" : note.repeat && continued.has(note.repeat.series) ? undefined : (note.identity.startsWith("notion:") ? apart : titles).has(lower(note.title)) ? "title" : undefined;
    return because ? copyOf(note, because, exported) : { note, action: "create", target: note.title };
  });
  // Only now it is known which notes have a record to link to. New ones have none yet, but whatever it is, it is another one.
  const idOf = idsBy(plans, ({ note }) => "new:" + note.identity);
  const compared = plans.map((item): Plan => {
    const { note } = item, before = again.get(note);
    if (!before) return item;
    const partOf = wholesOf(note, idOf);
    // Links in the other notes lead where they did in this comparison, also when it is written.
    const original = idOf(note.identity);
    let edited: ImportedField[] | undefined;
    for (const { id, written, hash } of before) {
      // Versions of Solum before this one did not note what they wrote.
      if (!written) continue;
      const last = JSON.parse(written) as Written, { body } = bodyOf(bundle, note, idOf, language, last.comments);
      // The note is as it was. Only a page that it links to can have come since.
      if (hash === note.hash && last.body === sha256(body) && same(last.partOf, partOf)) return item;
      const found = compare(db.getRecord(id)!, note, last, body, partOf);
      if (hash === note.hash && found.edited.length) return item;
      if (!found.edited.length) return found.fields.length ? { note, action: "update", target: note.title, existing: id, original, fields: found.fields, update: found.update }
        : { note, action: "duplicate", target: note.title, because: "source", existing: id, original };
      edited ??= found.edited;
    }
    return { ...copyOf(note, edited ? "edited" : "source", before[0]!.id), original, ...(edited && { fields: edited }) };
  });
  // The next one of a series goes on with it only when the one before it is closed here, too, and when it was not here before. Otherwise
  // there would be two of the same, now or when that one is done here.
  const here = db.sqlite.prepare("SELECT id, json_extract(repeats, '$.at') AS at, status IN ('done', 'archived') OR json_extract(repeats, '$.closed') IS NOT NULL AS closed FROM records WHERE type = 'task' AND json_extract(repeats, '$.series') = ? ORDER BY id"), thrown = db.sqlite.prepare("SELECT json_extract(record, '$.id') AS id FROM trash WHERE json_extract(json_extract(record, '$.repeats'), '$.series') = ? AND json_extract(json_extract(record, '$.repeats'), '$.at') = ? LIMIT 1");
  const closes = new Set(compared.flatMap(({ action, existing, update }) => (action === "update" && existing && ["done", "archived"].includes(update!.patch.status as string) ? [existing] : [])));
  return compared.map((item): Plan => {
    const { note, action } = item, series = action === "create" && note.repeat && continued.get(note.repeat.series);
    if (!series) return item;
    const left = here.all(series).find(({ id, at, closed }) => at === note.repeat!.at || !closed && !closes.has(id as string)) ?? thrown.get(series, note.repeat!.at);
    return !left ? item : titles.has(lower(note.title)) ? copyOf(note, "title") : copyOf(note, "source", left.id as string);
  });
}

/** The record of each note: the one that is here, or the one that it gets. */
function idsBy(plans: Plan[], made: (item: Plan) => string): IdOf {
  const ids = new Map<string, string>();
  for (const item of plans) {
    const id = item.original ?? item.existing ?? (isCreated(item) ? made(item) : undefined);
    if (id) ids.set(item.note.identity, id);
  }
  return (identity) => ids.get(identity);
}

function pagePath(memory: MemoryAdapter, note: ReadNote): string {
  const own = note.kind === "page" ? note.source.slice("memory/".length) : undefined;
  if (own !== undefined && layerOfPath(memory.kind, own)) {
    try {
      checkReaderPath(own);
      return own;
    } catch { /* It gets a name that this memory takes. */ }
  }
  const [file, row] = note.kind === "row" ? [note.source.slice(0, note.source.indexOf("#")), note.title] : [own ?? note.source, undefined];
  const parts = file.replace(/\.[^./]+$/, "").split("/").map((part) => safeName(withoutNotionId(part).name));
  return posix.join(newPageFolder(memory.kind, memory.kind === "llm-wiki" ? "wiki" : "stm"), "imported", ...parts, ...(row === undefined ? [] : [safeName(row)])) + ".md";
}

/** The page of a memory for a note. `at` gives the page that a linked note becomes, and `names` how many pages have a name. */
function pageText(bundle: Bundle, note: ReadNote, target: string, names: ReadonlyMap<string, number>, at: (note: ReadNote) => string | undefined, language: Language = "en"): string {
  if (note.kind === "page") return note.body;
  const body = mapLinks(withComments(note.body, note.comments && { ...note.comments, heading: HEADINGS[language] }), (link) => {
    const other = bundle.linked(note, link), page = other && at(other);
    if (!page) return isInner(bundle, link.target) ? link.text : undefined;
    const heading = link.heading && "#" + link.heading, sign = link.embed ? "!" : "";
    if (link.kind === "markdown") return `${sign}[${link.text}](${linkTarget(posix.relative(posix.dirname(target), page))}${heading && "#" + encodeURIComponent(link.heading)})`;
    const name = page.slice(0, -3), own = lower(posix.basename(name));
    // The name alone still leads there. The folders of [[a/b]] are others in the memory, and one name of several pages leads to any of them.
    return own === lower(link.target) && names.get(own) === 1 ? undefined : `${sign}[[${name}${heading}${link.inTable ? "\\|" : "|"}${link.text || link.target}]]`;
  });
  const front: [string, unknown][] = [["title", note.title], ...(note.tags.length ? [["tags", note.tags] as [string, unknown]] : [])];
  for (const key of ["type", "status", "priority"] as const) if (note[key]) front.push([key, note[key]]);
  for (const [key, value] of [["due", note.dueAt], ["start", note.startAt], ["end", note.endAt]] as const) if (value) front.push([key, value]);
  front.push(...Object.entries(note.properties).filter(([key]) => !front.some(([own]) => own === key)), ["imported_from", note.source]);
  return `${frontText(front)}\n${/^#[ \t]/.test(body) ? "" : `# ${note.title}\n\n`}${body}\n`;
}

async function planPages(memory: MemoryAdapter, bundle: Bundle, notes: ReadNote[], { conflicts, language }: ImportOptions): Promise<(Plan & { text: string })[]> {
  const there = new Map((await memory.exportEntries()).map(({ path, content }) => [lower(path), content]));
  const waiting = new Map((await memory.listProposals()).filter(({ status }) => status === "pending").map(({ path, content }) => [lower(path), content]));
  const taken = new Set([...there.keys(), ...waiting.keys()]), first = new Map<ReadNote, string>(), mine = new Set<string>();
  const next = (path: string) => {
    let free = path;
    for (let i = 2; taken.has(lower(free)) || mine.has(lower(free)); i++) free = `${path.slice(0, -3)}-${i}.md`;
    return free;
  };
  // Two notes of Notion can have the same name without their ids. They are two pages, and the names are free among each other first.
  for (const note of notes) {
    const path = pagePath(memory, note);
    let own = path;
    for (let i = 2; mine.has(lower(own)); i++) own = `${path.slice(0, -3)}-${i}.md`;
    mine.add(lower(own));
    first.set(note, own);
  }
  const names = new Map<string, number>();
  for (const path of first.values()) {
    const name = lower(posix.basename(path, ".md"));
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  const plans = notes.map((note): Plan => {
    const path = first.get(note)!, text = pageText(bundle, note, path, names, (other) => (other.unread ? undefined : first.get(other)), language);
    if (note.unread) return { note, action: "conflict", target: path, because: "unread" };
    // An earlier import may have made a copy beside a page that was there.
    for (let i = 1, page = path; taken.has(lower(page)); page = `${path.slice(0, -3)}-${++i}.md`) {
      if ([there, waiting].some((pages) => pages.get(lower(page)) === text)) return { note, action: "duplicate", target: page, because: "page" };
    }
    if (!taken.has(lower(path))) return { note, action: "create", target: path };
    if (conflicts === "skip") return { note, action: "conflict", target: path, because: "page" };
    const copy = next(path);
    mine.add(lower(copy));
    return { note, action: "copy", target: copy, because: "page" };
  });
  const targets = new Map(plans.map(({ note, target }) => [note, target]));
  return plans.map((plan) => ({ ...plan, text: pageText(bundle, plan.note, plan.target, names, (other) => (other.unread ? undefined : targets.get(other)), language) }));
}

/** Something is made for it. */
const isCreated = ({ action }: Plan) => action === "create" || action === "copy";

function receiptOf({ db, instance }: ImportTarget, options: ImportOptions, plans: (Plan & { text?: string })[], leftOut: LeftOutFile[], views: PlannedView[]): string {
  return sha256(JSON.stringify([
    options.destination, options.conflicts, db.workspaceDir, options.destination === "memory" ? instance : null,
    plans.map(({ note, action, target, because, existing, fields, update, text }) => [
      note.source, note.identity, note.hash, action, target, because ?? null, existing ?? null, fields ?? null,
      update ? [update.patch, update.files.map((file) => file.sha256), update.link, update.unlink] : null, text === undefined ? null : sha256(text),
    ]),
    leftOut.map(({ path, reason }) => [path, reason]), views, options.language ?? null,
  ]));
}

/** What an export by Solum holds for the other destination stays out, and is counted. */
function notesFor({ notes, pages }: Bundle, destination: ImportDestination): [ReadNote[], number] {
  return destination === "memory" && pages.length ? [pages, notes.length] : destination === "memory" ? [notes, 0] : [notes, pages.length];
}

async function plan(target: ImportTarget, bundle: Bundle, options: ImportOptions): Promise<(Plan & { text?: string })[]> {
  const [notes] = notesFor(bundle, options.destination);
  return options.destination === "memory" ? planPages(target.memory, bundle, notes, options) : planRecords(target.db, bundle, notes, options);
}

const viewsFor = (db: OneDb, bundle: Bundle, { destination, language = "en" }: ImportOptions) =>
  (destination === "records" ? planViews(db, [...bundle.views, ...bundle.viewless.flatMap((table) => suggestedViews(table, language))]) : []);

export async function previewImport(target: ImportTarget, source: ImportSource, options: ImportOptions): Promise<ImportPreview> {
  const bundle = await readNotes(source), plans = await plan(target, bundle, options), views = viewsFor(target.db, bundle, options).map(({ shown }) => shown);
  const titles = new Map(bundle.notes.map(({ identity, title }) => [identity, title]));
  const counts: ImportPreview["counts"] = { create: 0, copy: 0, update: 0, duplicate: 0, conflict: 0 };
  const notes = plans.map(({ note, action, target: goesTo, because, fields }): PlannedNote => {
    counts[action]++;
    let links = 0;
    if (note.kind !== "page") mapLinks(note.body, (link) => void (bundle.linked(note, link) && links++));
    const { source: from, kind, title, tags, files, missing, unclear, differences } = note;
    return { source: from, kind, title, action, target: goesTo, ...(because && { because }), ...(fields && { fields }), tags, within: note.within.flatMap((identity) => titles.get(identity) ?? []), links, files: files.length, missing, unclear, differences };
  });
  const { destination, conflicts } = options;
  return {
    destination, conflicts, receipt: receiptOf(target, options, plans, bundle.leftOut, views), format: bundle.format, counts, notes, leftOut: bundle.leftOut,
    others: notesFor(bundle, options.destination)[1], readOnly: options.destination === "memory" && !!(await target.memory.status()).readOnly,
    views, ...(bundle.comments && { comments: bundle.comments }),
  };
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", mp3: "audio/mpeg", mp4: "video/mp4",
};

const stale = () => told(StaleImportError, "These notes, or what is here already, have changed since the preview. Nothing was imported. Look at the new preview first.");

/** Who changed a record, for its history. */
const ACTOR = "note-import";

/** The records with their files and links, all of them or none. */
function writeRecords({ db }: ImportTarget, bundle: Bundle, plans: Plan[], check: (now: Plan[]) => void, options: ImportOptions, chosen?: ReadonlySet<string>): Pick<ImportResult, "created" | "updated" | "views"> {
  // In the app, the newest is above. So the first one is written last.
  const made = plans.filter(isCreated).reverse(), changed = plans.filter(({ action }) => action === "update");
  const filesOf = (item: Plan) => item.update?.files ?? item.note.files;
  if ([...made, ...changed].reduce((sum, item) => sum + filesOf(item).reduce((size, file) => size + file.bytes.byteLength, 0), 0) > TRANSFER_LIMITS.bytes) throw tooMuch();
  const ids = new Map(made.map((item) => [item, randomUUID() as string])), idOf = idsBy(plans, (item) => ids.get(item)!);
  const exported = new Map(plans.flatMap((item) => (item.note.recordId && (ids.get(item) ?? item.existing) ? [[item.note.recordId, (ids.get(item) ?? item.existing)!] as const] : [])));
  const stored = new Map<Plan, AttachmentMeta[]>();
  let views = 0;
  try {
    // The files are on the disk first, because the records are only there together with them.
    for (const item of [...made, ...changed]) {
      const files: AttachmentMeta[] = [];
      stored.set(item, files);
      for (const { path, bytes } of filesOf(item)) files.push(db.storeFile({ name: posix.basename(path), mimeType: MIME[posix.extname(path).slice(1).toLowerCase()] ?? "application/octet-stream", bytes }));
    }
    db.transaction(() => {
      assertNotIncognito(db);
      check(planRecords(db, bundle, plans.map(({ note }) => note), options));
      const remember = db.sqlite.prepare("INSERT OR REPLACE INTO imported_notes (record_id, identity, source, hash, written) VALUES (?, ?, ?, ?, ?)");
      const note = (id: string, { note, target }: Plan, body: string, said?: Said) =>
        void remember.run(id, note.identity, note.source, note.hash, JSON.stringify(writtenBy(note, target, body, wholesOf(note, idOf), said)));
      // A copy of a task that repeats here already is a series of its own. No list outside repeats what came from a file.
      const known = db.sqlite.prepare("SELECT 1 FROM records WHERE json_extract(repeats, '$.series') = ?"), series = new Map<string, string>();
      for (const { note } of made) if (note.repeat && !series.has(note.repeat.series)) series.set(note.repeat.series, known.get(note.repeat.series) ? randomUUID() : note.repeat.series);
      const repeatOf = ({ elsewhere: _, next, ...repeat }: TaskRepeat, own: string): TaskRepeat => ({ ...repeat, series: own, ...(next && exported.has(next) && { next: exported.get(next)! }) });
      const continued = seriesHere(db, plans.map(({ note }) => note)), seriesOf = ({ action, note: { repeat } }: Plan) => action === "create" && continued.get(repeat!.series) || series.get(repeat!.series)!;
      for (const item of made) {
        const id = ids.get(item)!, { body, said } = bodyOf(bundle, item.note, idOf, options.language), { status, priority, dueAt, startAt, endAt, repeat, tags, properties } = item.note;
        db.createRecord({ id, type: item.note.type ?? "note", title: item.target, body, status, priority, dueAt, startAt, endAt, ...(repeat && { repeat: repeatOf(repeat, seriesOf(item)) }), tags, properties, provenance: "file" });
        for (const file of stored.get(item)!) db.listFile(file, id);
        note(id, item, body, said);
      }
      // All of them came at once. Without this, those without files would be above the others. Both times, because nobody has touched them yet.
      const at = db.sqlite.prepare("UPDATE records SET created_at = ?1, updated_at = ?1 WHERE id = ?2"), now = new Date().toISOString();
      for (const id of ids.values()) at.run(now, id);
      for (const item of changed) {
        const id = item.existing!, partOf = wholesOf(item.note, idOf);
        const before = JSON.parse(db.sqlite.prepare("SELECT written FROM imported_notes WHERE record_id = ?").get(id)!.written as string) as Written;
        const { body, said } = bodyOf(bundle, item.note, idOf, options.language, before.comments);
        const record = db.getRecord(id)!, { update, fields } = compare(record, item.note, before, body, partOf);
        if (item.note.repeat && update.patch.repeat) update.patch.repeat = repeatOf(item.note.repeat, record.repeat?.series ?? item.note.repeat.series);
        // The importer is Solum's own upkeep: what it wrote into the properties itself (such as the id of an Apple Note) may change with the next import.
        if (Object.keys(update.patch).length) db.editOwnRecord(id, update.patch, ACTOR);
        for (const file of stored.get(item)!) db.listFile(file, id);
        for (const whole of update.unlink) db.sqlite.prepare("DELETE FROM record_links WHERE part_id = ? AND whole_id = ?").run(id, whole);
        for (const whole of update.link) linkRecords(db.sqlite, id, whole);
        // A copy keeps its own name until the source has another one.
        note(id, { ...item, target: fields.includes("title") ? item.note.title : before.named }, body, said);
      }
      for (const item of made) {
        // What it was a part of came along, or is still here.
        for (const whole of [...item.note.partOf.map((id) => exported.get(id) ?? id), ...wholesOf(item.note, idOf)]) linkRecords(db.sqlite, ids.get(item)!, whole);
      }
      views = writeViews(db, viewsFor(db, bundle, options), chosen);
    });
  } catch (error) {
    for (const files of stored.values()) for (const file of files) db.dropFile(file);
    throw error;
  }
  return { created: made.length, updated: changed.length, ...(views && { views }) };
}

/**
 * Writes what the preview with this receipt showed. A record that is here changes only where the user has not changed it. `views` are those
 * of the preview that the user wants, by their identity. Without it, all come but those that are only suggested or were deleted here.
 */
export async function importNotes(target: ImportTarget, source: ImportSource, options: ImportOptions, receipt: string, views?: string[]): Promise<ImportResult> {
  const bundle = await readNotes(source), plans = await plan(target, bundle, options);
  const check = (now: Plan[]) => {
    if (receiptOf(target, options, now, bundle.leftOut, viewsFor(target.db, bundle, options).map(({ shown }) => shown)) !== receipt) throw stale();
  };
  check(plans);
  if (options.destination === "records") return { ...writeRecords(target, bundle, plans, check, options, views && new Set(views)), proposed: 0, failed: [] };

  const { memory } = target, result: ImportResult = { created: 0, updated: 0, proposed: 0, failed: [] };
  const { readOnly, currentRevision: baseRevision } = await memory.status();
  if (readOnly) throw told(TransferError, "This memory is read-only in Solum.");
  assertNotIncognito(target.db);
  const written = plans.filter(isCreated);
  const results = await memory.proposeAll(written.map(({ note, target: path, text }) => ({
    path, layer: layerOfPath(memory.kind, path) ?? "wiki", content: text!, mode: "replace", baseRevision, authorModel: "markdown-import",
    // Only where there is no page, whatever happened since the plan.
    provenance: "file", evidenceRefs: ["file:" + note.source], seen: pageHash(null),
  })));
  for (let i = 0; i < written.length; i++) {
    const outcome = results[i]!;
    if (outcome instanceof Error) {
      const { note, target: path } = written[i]!;
      result.failed.push({ source: note.source, reason: outcome instanceof StalePageError ? { key: "There is a page at {path} by now.", params: { path } } : reasonOf(outcome) });
    } else {
      result[outcome.status === "committed" ? "created" : "proposed"]++;
    }
  }
  return result;
}
