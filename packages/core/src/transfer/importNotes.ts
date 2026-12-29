import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { AttachmentMeta, MemoryAdapter } from "../types.js";
import type { OneDb } from "../db/oneDb.js";
import { linkRecords } from "../db/recordLinks.js";
import { mapLinks, type WrittenLink } from "../memory/links.js";
import { pageHash, StalePageError } from "../memory/memoryForest.js";
import { checkReaderPath, layerOfPath, newPageFolder } from "../memory/pages.js";
import { reasonOf, told, type SolumText } from "../texts.js";
import { linkTarget, safeName } from "./names.js";
import { readNotes, sha256, withoutNotionId, type Bundle, type ImportFormat, type ImportSource, type LeftOutFile, type ReadNote } from "./notes.js";
import { frontText } from "./yaml.js";
import { tooMuch, TRANSFER_LIMITS, TransferError } from "./zip.js";

export type ImportDestination = "records" | "memory";
export type ConflictChoice = "skip" | "copy";
export type ImportAction = "create" | "copy" | "duplicate" | "conflict";

export interface ImportOptions {
  destination: ImportDestination;
  conflicts: ConflictChoice;
}

export interface PlannedNote {
  source: string;
  kind: ReadNote["kind"];
  title: string;
  action: ImportAction;
  /** The title of the record, or the path of the memory page. */
  target: string;
  /** Why it is not simply created: the same source, title or page is there, or the record it was exported from. */
  because?: "source" | "title" | "page" | "record";
  tags: string[];
  /** How many links lead to other notes that are there. */
  links: number;
  files: number;
  missing: string[];
  unclear: string[];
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
}

export interface ImportResult {
  created: number;
  /** Memory pages that wait for the user. */
  proposed: number;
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
}

const lower = (text: string) => text.normalize("NFC").trim().toLowerCase();

function planRecords(db: OneDb, notes: ReadNote[], conflicts: ConflictChoice): Plan[] {
  const titles = new Set<string>(), ids = new Set<string>();
  for (const { id, title, type } of db.sqlite.prepare("SELECT id, title, type FROM records").all()) {
    ids.add(id as string);
    if (type !== "capture") titles.add(lower(title as string));
  }
  const known = db.sqlite.prepare("SELECT record_id AS id, hash, identity = ?1 AS own FROM imported_notes WHERE identity = ?1 OR (source = ?2 AND hash = ?3) ORDER BY own DESC, record_id");
  return notes.map((note) => {
    const before = known.all(note.identity, note.source, note.hash) as { id: string; hash: string; own: number }[];
    const same = before.find(({ hash }) => hash === note.hash);
    if (same) return { note, action: "duplicate", target: note.title, because: "source", existing: same.id };
    const original = note.recordId !== undefined && ids.has(note.recordId) ? note.recordId : undefined;
    // Several notes of the same title in one folder are several notes. One that is here already may be the same.
    const because = before.length ? "source" : original ? "record" : titles.has(lower(note.title)) ? "title" : undefined;
    if (!because) return { note, action: "create", target: note.title };
    if (conflicts === "skip") return { note, action: "conflict", target: note.title, because, existing: before[0]?.id ?? original };
    let target = note.title;
    for (let i = 2; titles.has(lower(target)); i++) target = `${note.title} (${i})`;
    titles.add(lower(target));
    return { note, action: "copy", target, because };
  });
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
function pageText(bundle: Bundle, note: ReadNote, target: string, names: ReadonlyMap<string, number>, at: (note: ReadNote) => string | undefined): string {
  if (note.kind === "page") return note.body;
  const body = mapLinks(note.body, (link) => {
    const other = bundle.linked(note, link), page = other && at(other);
    if (!page) return undefined;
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

async function planPages(memory: MemoryAdapter, bundle: Bundle, notes: ReadNote[], conflicts: ConflictChoice): Promise<(Plan & { text: string })[]> {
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
    const path = first.get(note)!, text = pageText(bundle, note, path, names, (other) => first.get(other));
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
  return plans.map((plan) => ({ ...plan, text: pageText(bundle, plan.note, plan.target, names, (other) => targets.get(other)) }));
}

const isWritten = ({ action }: Plan) => action === "create" || action === "copy";

function receiptOf({ db, instance }: ImportTarget, options: ImportOptions, plans: (Plan & { text?: string })[], leftOut: LeftOutFile[]): string {
  return sha256(JSON.stringify([
    options.destination, options.conflicts, db.workspaceDir, options.destination === "memory" ? instance : null,
    plans.map(({ note, action, target, because, existing, text }) => [note.source, note.identity, note.hash, action, target, because ?? null, existing ?? null, text === undefined ? null : sha256(text)]),
    leftOut.map(({ path, reason }) => [path, reason]),
  ]));
}

/** What an export by Solum holds for the other destination stays out, and is counted. */
function notesFor({ notes, pages }: Bundle, destination: ImportDestination): [ReadNote[], number] {
  return destination === "memory" && pages.length ? [pages, notes.length] : destination === "memory" ? [notes, 0] : [notes, pages.length];
}

async function plan(target: ImportTarget, bundle: Bundle, { destination, conflicts }: ImportOptions): Promise<(Plan & { text?: string })[]> {
  const [notes] = notesFor(bundle, destination);
  return destination === "memory" ? planPages(target.memory, bundle, notes, conflicts) : planRecords(target.db, notes, conflicts);
}

export async function previewImport(target: ImportTarget, source: ImportSource, options: ImportOptions): Promise<ImportPreview> {
  const bundle = await readNotes(source), plans = await plan(target, bundle, options);
  const counts: ImportPreview["counts"] = { create: 0, copy: 0, duplicate: 0, conflict: 0 };
  const notes = plans.map(({ note, action, target: goesTo, because }): PlannedNote => {
    counts[action]++;
    let links = 0;
    if (note.kind === "note") mapLinks(note.body, (link) => void (bundle.linked(note, link) && links++));
    const { source: from, kind, title, tags, files, missing, unclear } = note;
    return { source: from, kind, title, action, target: goesTo, ...(because && { because }), tags, links, files: files.length, missing, unclear };
  });
  return {
    ...options, receipt: receiptOf(target, options, plans, bundle.leftOut), format: bundle.format, counts, notes, leftOut: bundle.leftOut,
    others: notesFor(bundle, options.destination)[1], readOnly: options.destination === "memory" && !!(await target.memory.status()).readOnly,
  };
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", mp3: "audio/mpeg", mp4: "video/mp4",
};

const stale = () => told(StaleImportError, "These notes, or what is here already, have changed since the preview. Nothing was imported. Look at the new preview first.");

/** The records with their files and links, all of them or none. */
function writeRecords({ db }: ImportTarget, bundle: Bundle, plans: Plan[], check: (now: Plan[]) => void, conflicts: ConflictChoice): number {
  const written = plans.filter(isWritten);
  if (written.reduce((sum, { note }) => sum + note.files.reduce((size, file) => size + file.bytes.byteLength, 0), 0) > TRANSFER_LIMITS.bytes) throw tooMuch();
  const ids = new Map<ReadNote, string>(plans.flatMap((item) => (isWritten(item) ? [[item.note, randomUUID()]] : item.existing ? [[item.note, item.existing]] : [])));
  const exported = new Map([...ids].flatMap(([{ recordId }, id]) => (recordId ? [[recordId, id]] : [])));
  const linked = (note: ReadNote, link: WrittenLink) => {
    const other = bundle.linked(note, link), id = other && ids.get(other);
    if (!id) return undefined;
    const text = link.kind === "markdown" ? link.text : link.text || posix.basename(link.target).replace(/\.md$/i, "") + (link.heading && ` > ${link.heading}`);
    return `[${text.replaceAll("[", "(").replaceAll("]", ")")}](solum://record/${id})`;
  };
  const stored = new Map<Plan, AttachmentMeta[]>();
  try {
    // The files are on the disk first, because the records are only there together with them.
    for (const item of written) {
      const files: AttachmentMeta[] = [];
      stored.set(item, files);
      for (const { path, bytes } of item.note.files) files.push(db.storeFile({ name: posix.basename(path), mimeType: MIME[posix.extname(path).slice(1).toLowerCase()] ?? "application/octet-stream", bytes }));
    }
    db.transaction(() => {
      check(planRecords(db, plans.map(({ note }) => note), conflicts));
      const remember = db.sqlite.prepare("INSERT INTO imported_notes (record_id, identity, source, hash) VALUES (?, ?, ?, ?)");
      for (const item of written) {
        const { note, target } = item, id = ids.get(note)!;
        const { status, priority, dueAt, startAt, endAt, tags, properties } = note;
        db.createRecord({ id, type: note.type ?? "note", title: target, body: mapLinks(note.body, (link) => linked(note, link)), status, priority, dueAt, startAt, endAt, tags, properties, provenance: "file" });
        for (const file of stored.get(item)!) db.listFile(file, id);
        remember.run(id, note.identity, note.source, note.hash);
      }
      for (const { note } of written) for (const whole of note.partOf) {
        // What it was a part of came along, or is still here.
        linkRecords(db.sqlite, ids.get(note)!, exported.get(whole) ?? whole);
      }
    });
  } catch (error) {
    for (const files of stored.values()) for (const file of files) db.dropFile(file);
    throw error;
  }
  return written.length;
}

/** Writes what the preview with this receipt showed, and changes nothing that is there. */
export async function importNotes(target: ImportTarget, source: ImportSource, options: ImportOptions, receipt: string): Promise<ImportResult> {
  const bundle = await readNotes(source), plans = await plan(target, bundle, options);
  const check = (now: Plan[]) => {
    if (receiptOf(target, options, now, bundle.leftOut) !== receipt) throw stale();
  };
  check(plans);
  if (options.destination === "records") return { created: writeRecords(target, bundle, plans, check, options.conflicts), proposed: 0, failed: [] };

  const { memory } = target, result: ImportResult = { created: 0, proposed: 0, failed: [] };
  let { readOnly, currentRevision: baseRevision } = await memory.status();
  if (readOnly) throw told(TransferError, "This memory is read-only in Solum.");
  for (const { note, target: path, text } of plans.filter(isWritten)) {
    try {
      const { status } = await memory.proposeWrite({
        path, layer: layerOfPath(memory.kind, path) ?? "wiki", content: text!, mode: "replace", baseRevision, authorModel: "markdown-import",
        // Only where there is no page, whatever happened since the plan.
        provenance: "file", evidenceRefs: ["file:" + note.source], seen: pageHash(null),
      });
      result[status === "committed" ? "created" : "proposed"]++;
      if (status === "committed") baseRevision = (await memory.status()).currentRevision;
    } catch (error) {
      result.failed.push({ source: note.source, reason: error instanceof StalePageError ? { key: "There is a page at {path} by now.", params: { path } } : reasonOf(error as Error) });
    }
  }
  return result;
}
