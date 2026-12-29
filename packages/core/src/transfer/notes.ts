import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, posix } from "node:path";
import { decoded, mapLinks, withoutCode, type WrittenLink } from "../memory/links.js";
import { told } from "../texts.js";
import type { OneDbRecord, RecordStatus, RecordType } from "../types.js";
import { decodeBundleBase64 } from "./base64.js";
import { finder, leadsOut } from "./names.js";
import { splitFront, type Front } from "./yaml.js";
import { leadsAway, readZip, safeRelativePath, tooMuch, TRANSFER_LIMITS, TransferError, UnsafePathError, type BundleFile } from "./zip.js";

export type ImportFormat = "obsidian" | "notion" | "markdown" | "solum";

export interface ImportSource {
  /** A folder or a .zip on this computer. */
  path?: string;
  /** Files chosen in the app, such as a folder or a .zip. */
  files?: { path: string; contentBase64: string }[];
}

export interface LeftOutFile {
  path: string;
  reason: "outside" | "name" | "link" | "encoding";
}

/** At the top of an export by Solum, so that it is known again. */
export const EXPORT_MARK = "solum-export.json";

interface FoundFile {
  path: string;
  size: number;
  read(): Promise<Uint8Array>;
}

export interface NoteFile {
  path: string;
  bytes: Uint8Array;
  sha256: string;
}

export interface ReadNote {
  /** Where it is in the folder. A row of a table adds its title. */
  source: string;
  /** The same for the same note at the next import. Pages of Notion keep it wherever they are exported to. */
  identity: string;
  kind: "note" | "row" | "page";
  title: string;
  body: string;
  type?: RecordType;
  status?: RecordStatus;
  priority?: OneDbRecord["priority"];
  dueAt?: string;
  startAt?: string;
  endAt?: string;
  tags: string[];
  properties: Record<string, unknown>;
  /** The record it was exported from. */
  recordId?: string;
  partOf: string[];
  files: NoteFile[];
  /** Files it links to that are not there. */
  missing: string[];
  /** Files it links to by a name that several have. None is taken. */
  unclear: string[];
  /** Over all of it, with the contents of its files. */
  hash: string;
}

export interface Bundle {
  format: ImportFormat;
  notes: ReadNote[];
  /** Pages of a memory in an export by Solum. */
  pages: ReadNote[];
  leftOut: LeftOutFile[];
  /** The note that a link in another one leads to. */
  linked(from: ReadNote, link: WrittenLink): ReadNote | undefined;
}

const TYPES: readonly RecordType[] = ["task", "event", "note", "project", "artifact"];
const PRIORITIES = ["low", "medium", "high"] as const;
const STATUSES: Record<string, RecordStatus> = {
  inbox: "inbox", todo: "todo", to_do: "todo", not_started: "todo", backlog: "todo", in_progress: "in_progress", doing: "in_progress", started: "in_progress",
  done: "done", complete: "done", completed: "done", finished: "done", archived: "archived", archive: "archived",
};
const NOTION_ID = /[ _-]([0-9a-f]{32})$/i;
const isMarkdown = (path: string) => /\.(?:md|markdown)$/i.test(path);
const isCsv = (path: string) => /\.csv$/i.test(path);
const lower = (text: string) => text.trim().toLowerCase();
export const sha256 = (content: string | Uint8Array) => createHash("sha256").update(content).digest("hex");

/** A name as Notion writes it into its exports, without the id at its end. */
export function withoutNotionId(name: string): { name: string; id?: string } {
  const found = NOTION_ID.exec(name);
  return found && found.index > 0 ? { name: name.slice(0, found.index).trim(), id: found[1]!.toLowerCase() } : { name };
}

// The files

/** What apps keep for themselves, such as the settings of Obsidian, and what a Mac puts into a zip. */
const isOurs = (path: string) => !path.split("/").some((part) => part.startsWith(".") || part === "__MACOSX" || part === "node_modules");

/** Says whether there is room for one more. */
function counter() {
  let files = 0, bytes = 0;
  return (size: number) => {
    if (++files > TRANSFER_LIMITS.files || (bytes += size) > TRANSFER_LIMITS.bytes) throw tooMuch();
  };
}

async function walk(root: string, leftOut: LeftOutFile[]): Promise<FoundFile[]> {
  const found: FoundFile[] = [];
  const into = async (folder: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = prefix + entry.name, full = join(folder, entry.name);
      if (!isOurs(path) && path !== ".obsidian") continue;
      if (entry.isSymbolicLink()) leftOut.push({ path, reason: "link" });
      else if (path === ".obsidian") found.push({ path: ".obsidian/", size: 0, read: async () => new Uint8Array() });
      else if (entry.isDirectory()) await into(full, path + "/");
      else if (entry.isFile()) {
        if (found.length >= TRANSFER_LIMITS.files) throw tooMuch();
        try {
          found.push({ path: safeRelativePath(path), size: (await lstat(full)).size, read: () => readFile(full) });
        } catch (error) {
          if (!(error instanceof UnsafePathError)) throw error;
          leftOut.push({ path, reason: "name" });
        }
      }
    }
  };
  await into(root, "");
  return found;
}

const inMemory = ({ path, bytes }: BundleFile): FoundFile => ({ path, size: bytes.byteLength, read: async () => bytes });

/** What a zip or a chosen folder has around everything is the name of the folder, and not a part of the paths. */
function withoutTop(files: BundleFile[]): { files: BundleFile[]; top?: string } {
  const shown = files.filter(({ path }) => !path.startsWith("__MACOSX/"));
  const top = shown[0]?.path.split("/", 1)[0];
  if (!top || top.startsWith(".") || !shown.every(({ path }) => path.startsWith(top + "/"))) return { files: shown };
  return { files: shown.map((file) => ({ ...file, path: file.path.slice(top.length + 1) })), top };
}

/** `origin` is the same for the same folder or zip at the next import. */
async function filesOf(source: ImportSource): Promise<{ files: FoundFile[]; leftOut: LeftOutFile[]; origin: string }> {
  const leftOut: LeftOutFile[] = [];
  const unzipped = (zip: Uint8Array) => {
    const odd: string[] = [], files = readZip(zip, odd);
    leftOut.push(...odd.filter(isOurs).map((path): LeftOutFile => ({ path, reason: "name" })));
    return files;
  };
  if (source.path !== undefined) {
    if (!isAbsolute(source.path)) throw told(TransferError, "Give the whole path, from the top of the drive.");
    const real = await realpath(source.path).catch(() => undefined), info = real && await lstat(real);
    if (!real || !info || !(info.isDirectory() || (info.isFile() && /\.zip$/i.test(real)))) throw told(TransferError, "There is no folder or zip file at {path}.", { path: source.path });
    if (info.isDirectory()) return { files: await walk(real, leftOut), leftOut, origin: real };
    if (info.size > TRANSFER_LIMITS.bytes) throw tooMuch();
    return { files: withoutTop(unzipped(await readFile(real))).files.map(inMemory), leftOut, origin: real };
  }
  const chosen: BundleFile[] = [], room = counter();
  for (const { path, contentBase64 } of source.files ?? []) {
    room(Math.floor(contentBase64.length * 3 / 4));
    try {
      const safe = safeRelativePath(path);
      chosen.push({ path: safe, bytes: decodeBundleBase64(contentBase64, path) });
    } catch (error) {
      if (!(error instanceof UnsafePathError)) throw error;
      leftOut.push({ path, reason: leadsAway(path) ? "outside" : "name" });
    }
  }
  const zip = chosen.length === 1 && /\.zip$/i.test(chosen[0]!.path) ? chosen[0]! : undefined;
  const { files, top } = withoutTop(zip ? unzipped(zip.bytes) : chosen);
  if (new Set(files.map(({ path }) => path)).size < files.length) throw told(TransferError, "Two of these files have the same name.");
  return { files: files.map(inMemory), leftOut, origin: zip?.path ?? top ?? "" };
}

// What a note says

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const all = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < all.length; i++) {
    const c = all[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (all[i + 1] === '"') cell += all[++i];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "," || c === "\n" || c === "\r") {
      row.push(cell);
      cell = "";
      if (c === ",") continue;
      if (c === "\r" && all[i + 1] === "\n") i++;
      rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((cells) => cells.some((value) => value.trim()));
}

const two = (n: number) => String(n).padStart(2, "0");

/** A day as YYYY-MM-DD, or a moment in UTC when there is a time. Nothing for what is not a date. */
export function dateOf(text: string): string | undefined {
  const value = text.trim();
  const day = /^(\d{4})(?:-|[./]\s?|년\s?)(\d{1,2})(?:-|[./]\s?|월\s?)(\d{1,2})(?:일|\.)?$/.exec(value);
  if (day) {
    const [year, month, date] = day.slice(1).map(Number) as [number, number, number];
    const made = new Date(Date.UTC(year, month - 1, date));
    return made.getUTCMonth() === month - 1 && made.getUTCDate() === date ? `${day[1]}-${two(month)}-${two(date)}` : undefined;
  }
  const time = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(value), named = /^(?:[a-z]+,? )?(?:[a-z]{3,9}\.? \d{1,2}|\d{1,2} [a-z]{3,9}\.?),? \d{4}\b/i.test(value);
  if (!time && !named) return undefined;
  const at = new Date(time ? value.replace(" ", "T") : value);
  if (Number.isNaN(at.getTime())) return undefined;
  // As it is written, so that a record comes back from its file exactly as it was.
  if (time) return /Z$/.test(value) ? value : at.toISOString();
  return /\d:\d\d/.test(value) ? at.toISOString() : `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

type Fields = Pick<ReadNote, "type" | "status" | "priority" | "dueAt" | "startAt" | "endAt" | "tags" | "properties">;

/** What has a field of its own goes there. Everything else, also a status that Solum does not know, becomes a property. */
function fieldsOf(values: Iterable<[string, unknown]>, isRow = false, types = TYPES): Fields {
  const fields: Fields = { tags: [], properties: {} }, rest: [string, unknown][] = [];
  const oneOf = <T extends string>(all: readonly T[], value: unknown) => all.find((item) => item === lower(String(value ?? "")));
  const put = (key: string, value: unknown): boolean => {
    const name = lower(key).replace(/[\s_-]+/g, "_"), text = typeof value === "string" ? value : "";
    if (name === "tags" || name === "tag") {
      const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(value.includes(",") ? "," : /\s+/) : value === null ? [] : [value];
      if (list.some((item) => typeof item === "object" && item !== null)) return false;
      fields.tags.push(...list.map((item) => String(item ?? "").trim().replace(/^#/, "")).filter(Boolean));
      return true;
    }
    if (name === "type") return !!(fields.type = oneOf(types, value));
    if (name === "priority") return !!(fields.priority = oneOf(PRIORITIES, value));
    if (name === "status") return !!(fields.status = STATUSES[lower(text).replace(/[\s-]+/g, "_")]);
    const isDue = /^(?:due|due_date|due_at|dueat)$/.test(name) || (isRow && name === "date");
    const isStart = /^(?:start|start_date|start_at)$/.test(name);
    if (!isDue && !isStart && !/^(?:end|end_date|end_at)$/.test(name)) return false;
    // Notion writes "May 3, 2026 → May 5, 2026".
    const [from, to, more] = text.split("→").map((part) => dateOf(part));
    if (!from || more || (text.includes("→") && !to)) return false;
    if (to) Object.assign(fields, { startAt: from, endAt: to, ...(isDue && { dueAt: to }) });
    else fields[isDue ? "dueAt" : isStart ? "startAt" : "endAt"] = from;
    return true;
  };
  for (const [key, value] of values) if (!put(key, value)) rest.push([key, value ?? ""]);
  fields.tags = [...new Set(fields.tags)];
  fields.properties = Object.fromEntries(rest);
  return fields;
}

function tagsIn(body: string): string[] {
  const tag = /(?:^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
  return withoutCode(body).flatMap((line) => [...line.matchAll(tag)].map((found) => found[1]!));
}

const nameOf = (path: string) => withoutNotionId(posix.basename(path).replace(/\.[^.]+$/, ""));

type Draft = Omit<ReadNote, "files" | "missing" | "unclear" | "hash">;

function noteOf(path: string, text: string, origin: string): Draft {
  const { front, body: written } = splitFront(text), { name, id } = nameOf(path);
  const fields = fieldsOf([...front].filter(([key]) => lower(key) !== "title"));
  const own = [...front].find(([key]) => lower(key) === "title")?.[1];
  let body = written.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd(), title = own === undefined || own === null ? "" : String(own).trim();
  if (!title) {
    const heading = /^#[ \t]+(.+?)[ \t]*(?:\r?\n\s*|$)/.exec(body);
    title = heading?.[1] ?? name;
    // Shown above the text already. One with a link or other marks in it stays there too.
    if (heading && !/[*_`[\]<]/.test(title)) body = body.slice(heading[0].length);
  }
  return {
    ...fields, source: path, identity: id ? "notion:" + id : `${origin}\n${path}`, kind: "note", title, body, partOf: [],
    tags: [...new Set([...fields.tags, ...tagsIn(body)])],
  };
}

const texts = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** A record as `recordText` wrote it. Its files are those that it had, and not what its text links to. */
function recordOf(path: string, front: Front, body: string): Draft & { attached: string[] } {
  const own = ["title", "solum_id", "part_of", "attachments", "solum_properties"];
  // The other kind is left: a capture is what Solum saw at that time, and no file can say that.
  const { properties, ...fields } = fieldsOf([...front].filter(([key]) => !own.includes(key)), false, [...TYPES, "dashboard"]);
  const id = String(front.get("solum_id")), more = front.get("solum_properties");
  return {
    ...fields, source: path, identity: "solum:" + id, kind: "note", title: String(front.get("title") ?? ""), body, recordId: id,
    // An empty value of another app is an empty text here. In Solum's own it is what it was.
    properties: Object.fromEntries([...Object.entries(properties).map(([key, value]) => [key, front.get(key) === null ? null : value]), ...Object.entries(more && typeof more === "object" ? more : {})]),
    partOf: texts(front.get("part_of")), attached: texts(front.get("attachments")),
  };
}

/** The rows of a table. Notion also writes a page for each row that has a text, and those get what the table says. */
function rowsOf(path: string, text: string, origin: string, notes: Draft[]): Draft[] {
  const [first, ...rows] = parseCsv(text), { name: table, id } = nameOf(path.replace(/_all(?=\.csv$)/i, ""));
  if (!first) return [];
  const taken = new Set<string>();
  const columns = first.map((column) => {
    const label = column.trim() || "Column";
    for (let i = 1; ; i++) {
      const unique = i === 1 ? label : `${label} (${i})`;
      if (!taken.has(unique) && taken.add(unique)) return unique;
    }
  });
  const titled = Math.max(0, columns.findIndex((column) => /^(?:name|title|이름|제목)$/i.test(column)));
  const folder = posix.join(posix.dirname(path), table), folders = [folder, path.replace(/(?:_all)?\.csv$/i, "")];
  const pages = notes.filter(({ source }) => folders.includes(posix.dirname(source)));
  const titles = rows.map((row, i) => row[titled]?.trim() || `${table} ${i + 1}`), once = new Map<string, boolean>(), seen = new Map<string, number>(), found: Draft[] = [];
  for (const title of titles) once.set(title, !once.has(title));
  rows.forEach((row, i) => {
    const title = titles[i]!, cells = columns.map((column, at) => [column, (row[at] ?? "").trim()] as const).filter(([, value], at) => at !== titled && value);
    const fields = fieldsOf(cells as [string, string][], true);
    const same = pages.filter((page) => page.title === title);
    if (same.length === 1 && once.get(title)) {
      const page = same[0]!, { tags, properties, ...own } = fields;
      Object.assign(page, { ...own, ...Object.fromEntries(Object.entries(page).filter(([, value]) => value !== undefined)) });
      page.tags = [...new Set([...page.tags, ...tags])];
      page.properties = { ...properties, ...page.properties };
      return;
    }
    const count = (seen.get(title) ?? 0) + 1, row_ = count > 1 ? `${title} (${count})` : title;
    seen.set(title, count);
    found.push({
      ...fields, source: `${path}#${row_}`, identity: `${id ? "notion:" + id : `${origin}\n${path}`}#${row_}`, kind: "row", title, partOf: [],
      // The search looks into texts, not into properties.
      body: cells.map(([column, value]) => `- **${column}**: ${value.replace(/\s*\n\s*/g, " ")}`).join("\n"),
      tags: [...new Set([...fields.tags, table].filter(Boolean))],
    });
  });
  return found;
}

function formatOf(found: FoundFile[], drafts: Draft[]): ImportFormat {
  if (found.some(({ path }) => path.startsWith(".obsidian/"))) return "obsidian";
  if (drafts.some(({ identity }) => identity.startsWith("notion:")) || found.some(({ path }) => isCsv(path))) return "notion";
  return drafts.some(({ body }) => /\[\[[^\]\n]+\]\]/.test(body)) ? "obsidian" : "markdown";
}

const linkOf = ({ target }: WrittenLink) => target.replace(/\\$/, "").trim();

/** Reads all notes with the files they link to. Nothing is written. */
export async function readNotes(source: ImportSource): Promise<Bundle> {
  const { files: all, leftOut, origin } = await filesOf(source), room = counter();
  const files = all.filter(({ path }) => isOurs(path)).sort((a, b) => (a.path < b.path ? -1 : 1));
  const isExport = files.some(({ path }) => path === EXPORT_MARK);
  // What a record had attached is only that, also when it is a note or a table itself.
  const isNote = (path: string) => isMarkdown(path) && !(isExport && path.startsWith("attachments/"));
  const contents = new Map<string, string>();
  for (const file of files.filter(({ path }) => isNote(path) || (isCsv(path) && !isExport))) {
    room(file.size);
    try {
      contents.set(file.path, new TextDecoder("utf-8", { fatal: true }).decode(await file.read()));
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      leftOut.push({ path: file.path, reason: "encoding" });
    }
  }
  const byPath = new Map(files.map((file) => [file.path, file])), markdown = [...contents].filter(([path]) => isNote(path));
  const drafts: (Draft & { attached?: string[] })[] = [], pages: ReadNote[] = [], tables = new Set<string>();
  for (const [path, text] of markdown) {
    if (isExport && path.startsWith("memory/")) {
      const page = path.slice("memory/".length);
      pages.push({ source: path, identity: "page:" + page, kind: "page", title: nameOf(path).name, body: text, tags: [], properties: {}, partOf: [], files: [], missing: [], unclear: [], hash: sha256(text) });
      continue;
    }
    const { front, body } = isExport ? splitFront(text) : { front: undefined, body: "" };
    drafts.push(front?.has("solum_id") ? recordOf(path, front, body) : noteOf(path, text, origin));
  }
  const notePath = finder(markdown.map(([path]) => path)), filePath = finder(files.map(({ path }) => path).filter((path) => !isNote(path)));
  // A table that a note links to is a file of that note. In an export of Notion, the link is where the table was.
  const linked = new Set<string>();
  for (const { source, body } of drafts) mapLinks(body, (link) => {
    const path = isCsv(link.target) ? filePath(source, link.kind === "wiki" ? linkOf(link) : decoded(linkOf(link)), link.kind === "wiki").path : undefined;
    if (path && !nameOf(path.replace(/_all(?=\.csv$)/i, "")).id) linked.add(path);
    return undefined;
  });
  for (const [path, text] of contents) {
    if (!isCsv(path) || linked.has(path)) continue;
    tables.add(path);
    // The other one of the two that Notion writes holds only what its view shows.
    if (!contents.has(path.replace(/\.csv$/i, "_all.csv"))) drafts.push(...rowsOf(path, text, origin, drafts));
  }

  const bySource = new Map<string, ReadNote>(), byTitle = new Map<string, ReadNote | null>();
  const fileOf = async (path: string): Promise<NoteFile> => {
    const file = byPath.get(path)!;
    room(file.size);
    const bytes = await file.read();
    return { path, bytes, sha256: sha256(bytes) };
  };
  /** The path of the note, or whether none can be told. */
  const noteAt = (from: string, link: WrittenLink) => {
    const target = link.kind === "wiki" ? linkOf(link) : decoded(linkOf(link));
    if (leadsOut(target)) return undefined;
    const found = notePath(from, isMarkdown(target) ? target : target + ".md", link.kind === "wiki");
    return found.path;
  };
  const notes: ReadNote[] = [];
  for (const { attached, ...draft } of drafts) {
    const wanted = new Set<string>(), missing = new Set<string>(), unclear = new Set<string>();
    const look = (target: string, wiki: boolean) => {
      const { path, several } = filePath(draft.source, target, wiki);
      if (path) {
        if (!tables.has(path)) wanted.add(path);
      } else (several ? unclear : missing).add(target.replace(/^\//, ""));
    };
    if (attached) for (const path of attached) look("/" + path, false);
    else if (draft.kind === "note") mapLinks(draft.body, (link) => {
      const target = link.kind === "wiki" ? linkOf(link) : decoded(linkOf(link));
      // [[v1.2]] is a note that nobody wrote yet, rather than a file.
      if (!leadsOut(target) && !isMarkdown(target) && !noteAt(draft.source, link) && (link.embed || /\.[a-z][a-z\d]{0,7}$/i.test(target))) look(target, link.kind === "wiki");
      return undefined;
    });
    const noteFiles: NoteFile[] = [];
    for (const path of wanted) noteFiles.push(await fileOf(path));
    const { source: _, identity: __, ...said } = draft;
    const note: ReadNote = {
      ...draft, files: noteFiles, missing: [...missing].sort(), unclear: [...unclear].sort(),
      hash: sha256(JSON.stringify([Object.entries(said).sort(([a], [b]) => (a < b ? -1 : 1)), noteFiles.map((file) => [file.path, file.sha256]), [...missing].sort(), [...unclear].sort()])),
    };
    notes.push(note);
    if (note.kind === "note") bySource.set(note.source, note);
    const title = lower(note.title.normalize("NFC"));
    byTitle.set(title, byTitle.has(title) ? null : note);
  }
  return {
    format: isExport ? "solum" : formatOf(all, drafts), notes, pages, leftOut,
    linked(from, link) {
      // Solum wrote its links as Markdown. A [[name]] in a record was only text, and stays that.
      if (from.recordId !== undefined && link.kind === "wiki") return undefined;
      const path = noteAt(from.source, link);
      if (path) return bySource.get(path);
      return link.kind === "wiki" ? byTitle.get(lower(linkOf(link).normalize("NFC"))) ?? undefined : undefined;
    },
  };
}
