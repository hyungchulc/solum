import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, posix } from "node:path";
import type { TaskRepeat } from "../calendar/repeat.js";
import { decoded, mapLinks, withoutCode, type WrittenLink } from "../memory/links.js";
import { told } from "../texts.js";
import type { OneDbRecord, RecordStatus, RecordType } from "../types.js";
import { decodeBundleBase64 } from "./base64.js";
import { fieldsOf, TYPES, withoutNotionId } from "./fields.js";
import { finder, leadsOut } from "./names.js";
import { readNotionPage, type Cell, type Comments, type NotionTable } from "./notionHtml.js";
import { viewOf, type FoundView, type ViewTable } from "./notionViews.js";
import type { NotionCopy } from "./notionApi.js";
import { arrange, draftOfPage, linkRelations, readTable } from "./notionTables.js";
import { splitFront, type Front } from "./yaml.js";
import { leadsAway, readZip, safeRelativePath, tooMuch, TRANSFER_LIMITS, TransferError, UnsafePathError, type BundleFile } from "./zip.js";

export { dateOf, parseCsv } from "./fields.js";

export type ImportFormat = "obsidian" | "notion" | "markdown" | "solum";

export interface ImportSource {
  /** A folder or a .zip on this computer. */
  path?: string;
  /** Files chosen in the app, such as a folder or a .zip. */
  files?: { path: string; contentBase64: string }[];
  /** What was read from Notion itself. Only solumd can give it. */
  notion?: NotionCopy;
}

export interface LeftOutFile {
  path: string;
  reason: "outside" | "name" | "link" | "encoding" | "unused" | "twice";
}

/** Something that is not in Solum as it was in Notion, with the texts or columns that it is about. */
export interface Difference {
  what: "status" | "relation" | "link" | "people" | "computed" | "guessed" | "view" | "place" | "columns" | "toggle" | "callout" | "color" | "bookmark" | "equation" | "unsupported" | "sources" | "comments";
  names: string[];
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
  kind: "note" | "row" | "page" | "table";
  title: string;
  body: string;
  type?: RecordType;
  status?: RecordStatus;
  priority?: OneDbRecord["priority"];
  dueAt?: string;
  startAt?: string;
  endAt?: string;
  repeat?: TaskRepeat;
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
  /** Where the links in its text start. */
  base: string;
  /** What it is a page or a row of, by identity. */
  within: string[];
  /** The identity that it had as a row without a page. */
  formerly?: string;
  differences: Difference[];
  /** What people have said about it. Without it, or a part of it, nobody has looked, and what is here stays. */
  comments?: Comments;
  /** The source did not give all of it, so nothing is made or changed by it. */
  unread?: true;
  /** Over all of it, with the contents of its files. */
  hash: string;
}

/** A note before its files are read and its links are known. */
export type Draft = Omit<ReadNote, "files" | "missing" | "unclear" | "hash"> & {
  /** Relations to other pages, which become links in its text. */
  related: { name: string; refs: NonNullable<Cell["refs"]> }[];
  /** Files that it has besides those that are linked in its text. */
  attached: string[];
  /** The kinds of its properties, where the export tells them. */
  kinds?: Record<string, string>;
  /** The rows of a table in their order. */
  rows?: string[];
}

export interface Bundle {
  format: ImportFormat;
  notes: ReadNote[];
  /** Pages of a memory in an export by Solum. */
  pages: ReadNote[];
  leftOut: LeftOutFile[];
  /** The views of the databases, and the databases of which none is known. */
  views: FoundView[];
  viewless: ViewTable[];
  /** How far the comments of Notion were read. Nothing for an export. */
  comments?: NotionCopy["comments"];
  /** The note that a link in another one leads to. */
  linked(from: ReadNote, link: WrittenLink): ReadNote | undefined;
}

const isMarkdown = (path: string) => /\.(?:md|markdown)$/i.test(path);
const isCsv = (path: string) => /\.csv$/i.test(path);
const lower = (text: string) => text.trim().toLowerCase();
export const sha256 = (content: string | Uint8Array) => createHash("sha256").update(content).digest("hex");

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
  if (source.notion) return { files: [...source.notion.pages, ...source.notion.attached].map(inMemory), leftOut, origin: "notion" };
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

function tagsIn(body: string): string[] {
  const tag = /(?:^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
  return withoutCode(body).flatMap((line) => [...line.matchAll(tag)].map((found) => found[1]!));
}

const nameOf = (path: string) => withoutNotionId(posix.basename(path).replace(/\.[^.]+$/, ""));

const PLAIN = { within: [], related: [], attached: [], differences: [] } satisfies Partial<Draft>;

function noteOf(path: string, text: string, origin: string, isNotion = false): Draft {
  const { front, body: written } = splitFront(text), { name, id } = nameOf(path);
  const fields = fieldsOf([...front].filter(([key]) => lower(key) !== "title"));
  const own = [...front].find(([key]) => lower(key) === "title")?.[1];
  let body = withPlainTargets(written, isNotion).replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd(), title = own === undefined || own === null ? "" : String(own).trim();
  if (!title) {
    const heading = /^#[ \t]+(.+?)[ \t]*(?:\r?\n\s*|$)/.exec(body);
    title = heading?.[1] ?? name;
    // Shown above the text already. One with a link or other marks in it stays there too.
    if (heading && !/[*_`[\]<]/.test(title)) body = body.slice(heading[0].length);
  }
  return {
    ...structuredClone(PLAIN), ...fields, source: path, base: path, identity: id ? "notion:" + id : `${origin}\n${path}`, kind: "note", title, body, partOf: [],
    tags: [...new Set([...fields.tags, ...tagsIn(body)])],
  };
}

const texts = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** A record as `recordText` wrote it. Its files are those that it had, and not what its text links to. */
function recordOf(path: string, front: Front, body: string): Draft {
  const own = ["title", "solum_id", "part_of", "attachments", "solum_properties"];
  // The other kind is left: a capture is what Solum saw at that time, and no file can say that.
  const { properties, ...fields } = fieldsOf([...front].filter(([key]) => !own.includes(key)), false, [...TYPES, "dashboard"]);
  const id = String(front.get("solum_id")), more = front.get("solum_properties");
  return {
    ...structuredClone(PLAIN), ...fields, source: path, base: path, identity: "solum:" + id, kind: "note", title: String(front.get("title") ?? ""), body, recordId: id,
    // An empty value of another app is an empty text here. In Solum's own it is what it was.
    properties: Object.fromEntries([...Object.entries(properties).map(([key, value]) => [key, front.get(key) === null ? null : value]), ...Object.entries(more && typeof more === "object" ? more : {})]),
    partOf: texts(front.get("part_of")), attached: texts(front.get("attachments")).map((path) => "/" + encodeURIComponent(path)),
  };
}

function formatOf(found: FoundFile[], drafts: Draft[]): ImportFormat {
  if (found.some(({ path }) => path.startsWith(".obsidian/"))) return "obsidian";
  if (drafts.some(({ identity }) => identity.startsWith("notion:")) || found.some(({ path }) => isCsv(path))) return "notion";
  return drafts.some(({ body }) => /\[\[[^\]\n]+\]\]/.test(body)) ? "obsidian" : "markdown";
}

const linkOf = ({ target }: WrittenLink) => target.replace(/\\$/, "").trim();
const isHtml = (path: string) => /\.html?$/i.test(path);
/** The id at the end of an address of Notion, or of the name of a file. */
const notionIdIn = (target: string) => /(?:^|[^0-9a-f])([0-9a-f]{32})(?:\.(?:md|html?)|(?:_all)?\.csv)?(?:[?#].*)?$/i.exec(target)?.[1]!.toLowerCase();
/** Where a Markdown link leads, when there are brackets in it, with < and > around it or without. */
const BRACKETED = /(?<=\]\()(?:<([^<>\n]*[()][^<>\n]*)>|[^()\s<>]*(?:\([^()\s]*\)[^()\s]*)+)(?=(?:[ \t]+"[^"\n]*")?\))/g;
/**
 * "photo (1).png" is how computers call a second file, and other apps leave its brackets in the address of a link, which would end
 * there. What is in code stays as it is written, and so do addresses on the web, unless Notion made them.
 */
function withPlainTargets(text: string, isNotion: boolean): string {
  const plain = withoutCode(text);
  return text.split(/(\r?\n)/).map((line, i) => {
    if (i % 2) return line;
    let made = "", end = 0;
    for (const { 0: written, 1: inside, index } of plain[i / 2]!.matchAll(BRACKETED)) {
      const target = inside ?? written;
      if (!isNotion && leadsOut(target)) continue;
      made += line.slice(end, index) + target.trim().replace(/[()\s]|%(?![\da-f]{2})/gi, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c)));
      end = index + written.length;
    }
    return made + line.slice(end);
  }).join("");
}
/** In Markdown, Notion writes its callouts as <aside>. */
function withQuotes(draft: Draft): Draft {
  const lines = draft.body.split(/\r?\n/), names: string[] = [];
  let from = -1, found = false;
  withoutCode(draft.body).forEach((line, i) => {
    if (line.trim() === "<aside>") from = i;
    else if (line.trim() === "</aside>" && from >= 0) {
      const inner = lines.slice(from + 1, i), first = inner.findIndex((text) => text.trim()), last = inner.findLastIndex((text) => text.trim());
      found = true;
      if (first >= 0) names.push(inner[first]!.trim().slice(0, 80));
      for (let j = from; j <= i; j++) lines[j] = j > from + first && j <= from + 1 + last && first >= 0 ? ("> " + lines[j]!).trimEnd() : "";
      from = -1;
    }
  });
  return found ? { ...draft, body: lines.join("\n").trim(), differences: [...draft.differences, { what: "callout", names }] } : draft;
}
const isNotionAddress = (target: string) => /^https:\/\/(?:[\w-]+\.)*notion\.(?:so|com|site)\//i.test(target);

/** Reads all notes with the files they link to. Nothing is written. */
export async function readNotes(source: ImportSource): Promise<Bundle> {
  const { files: all, leftOut, origin } = await filesOf(source), room = counter();
  const files = all.filter(({ path }) => source.notion || isOurs(path)).sort((a, b) => (a.path < b.path ? -1 : 1));
  const isExport = files.some(({ path }) => path === EXPORT_MARK);
  const isNotion = !isExport && files.some(({ path }) => (isMarkdown(path) || isCsv(path) || isHtml(path)) && nameOf(path.replace(/_all(?=\.csv$)/i, "")).id);
  const htmlPages = new Set<string>();
  /** From Notion itself it is known what is only a file of a page, whatever it is called. */
  const onlyFiles = new Set(source.notion?.attached.map(({ path }) => path)), gone = new Set(source.notion?.missing);
  // What a record had attached is only that, also when it is a note or a table itself.
  const isNote = (path: string) => (isMarkdown(path) && !(isExport && path.startsWith("attachments/")) && !onlyFiles.has(path)) || htmlPages.has(path);
  const contents = new Map<string, string>();
  for (const file of files.filter(({ path }) => !onlyFiles.has(path) && (isNote(path) || (isCsv(path) && !isExport) || (isHtml(path) && isNotion)))) {
    room(file.size);
    try {
      contents.set(file.path, new TextDecoder("utf-8", { fatal: true }).decode(await file.read()));
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      leftOut.push({ path: file.path, reason: "encoding" });
    }
  }
  const byPath = new Map(files.map((file) => [file.path, file])), drafts: Draft[] = [], pages: ReadNote[] = [], tables = new Set<string>();
  // The parts of a large export can both have a page. It is one, whichever of them links to it.
  const once = new Set<string>(), isTwice = (path: string, id: string | undefined) => {
    if (!id || !once.has(id)) return !(!id || once.add(id));
    leftOut.push({ path, reason: "twice" });
    return true;
  };
  const inPages: { path: string; table: NotionTable }[] = [];
  for (const [path, text] of contents) {
    if (isHtml(path)) {
      const page = readNotionPage(text, sha256(path).slice(0, 32));
      if (!page) continue;
      htmlPages.add(path);
      const id = page.id || nameOf(path).id;
      if (isTwice(path, id)) continue;
      drafts.push(draftOfPage(path, page, id ? "notion:" + id : `${origin}\n${path}`));
      // A database on a page of its own is that page.
      page.tables.forEach((table, i) => inPages.push({ path, table: page.isTable && !i && id ? { ...table, id, name: page.title } : table }));
      continue;
    }
    if (!isNote(path)) continue;
    if (isExport && path.startsWith("memory/")) {
      const page = path.slice("memory/".length);
      pages.push({ source: path, base: path, identity: "page:" + page, kind: "page", title: nameOf(path).name, body: text, tags: [], properties: {}, partOf: [], within: [], differences: [], files: [], missing: [], unclear: [], hash: sha256(text) });
      continue;
    }
    if (isNotion && isTwice(path, nameOf(path).id)) continue;
    const { front, body } = isExport ? splitFront(text) : { front: undefined, body: "" };
    drafts.push(front?.has("solum_id") ? recordOf(path, front, body) : isNotion ? withQuotes(noteOf(path, text, origin, true)) : noteOf(path, text, origin));
  }
  const notePath = finder([...contents.keys()].filter(isNote)), filePath = finder(files.map(({ path }) => path).filter((path) => !isNote(path)));
  const bySource = new Map(drafts.map((draft) => [draft.source, draft])), byIdentity = new Map<string, Draft>();
  /** The path of the note, or none when it cannot be told. */
  const noteAt = (from: string, link: Pick<WrittenLink, "target" | "kind">) => {
    const target = link.kind === "wiki" ? linkOf(link as WrittenLink) : decoded(linkOf(link as WrittenLink));
    if (leadsOut(target)) return undefined;
    return notePath(from, isMarkdown(target) || (isNotion && isHtml(target)) ? target : target + ".md", link.kind === "wiki").path;
  };
  /** The note that a link in a page or a table leads to, also one with an address of Notion. */
  const draftAt = (from: string, target: string): Draft | undefined => {
    const own = /^import:(.+)$/.exec(target)?.[1], id = isNotion && (isNotionAddress(target) || !leadsOut(target)) ? notionIdIn(decoded(target)) : undefined;
    if (own) return byIdentity.get(decoded(own));
    return (id && byIdentity.get("notion:" + id)) || bySource.get(noteAt(from, { target, kind: "markdown" }) ?? "");
  };
  // A table that a note links to is a file of that note. In an export of Notion, the link is where the table was.
  const linked = new Set<string>();
  for (const { source, body } of drafts) mapLinks(body, (link) => {
    const path = isCsv(link.target) ? filePath(source, link.kind === "wiki" ? linkOf(link) : decoded(linkOf(link)), link.kind === "wiki").path : undefined;
    if (path && !nameOf(path.replace(/_all(?=\.csv$)/i, "")).id) linked.add(path);
    return undefined;
  });
  const learn = () => {
    for (const draft of drafts) byIdentity.set(draft.identity, draft);
  };
  learn();
  const isFile = (from: string, link: string) => !leadsOut(decoded(link)) && filePath(from, decoded(link), false).path !== undefined;
  const databases: ViewTable[] = [];
  const readOne = (found: Parameters<typeof readTable>[0]) => {
    const table = readTable(found, origin, drafts, isFile, draftAt), direct = table && source.notion?.columns[table.id];
    if (table) databases.push(direct ? { ...table, columns: direct } : table);
    learn();
  };
  for (const [path, text] of contents) {
    if (!isCsv(path) || linked.has(path)) continue;
    tables.add(path);
    // The other one of the two that Notion writes holds only what its view shows.
    if (contents.has(path.replace(/\.csv$/i, "_all.csv"))) continue;
    const id = nameOf(path.replace(/_all(?=\.csv$)/i, "")).id, at = inPages.findIndex(({ table }) => table.id === id), [shown] = at < 0 ? [] : inPages.splice(at, 1);
    readOne({ path, text, ...(shown && { table: shown.table, on: shown.path }) });
  }
  for (const { path, table } of inPages) readOne({ path, table, on: path });

  const views = (source.notion?.views ?? []).flatMap(({ id, table, data }) => {
    const of = databases.find((one) => one.id === table);
    return of ? [viewOf(id, data, of)] : [];
  });
  for (const { id } of databases) {
    if (source.notion && !source.notion.viewless.includes(id)) continue;
    byIdentity.get("notion:" + id)?.differences.push({ what: "view", names: [] });
  }
  const uncommented = new Set(source.notion?.uncommented.map((id) => "notion:" + id));
  if (source.notion && source.notion.comments.how !== "refused") for (const draft of drafts) {
    if (uncommented.has(draft.identity)) draft.differences.push({ what: "comments", names: [] });
    // A row that is only in its table has none.
    else if (draft.kind === "row") draft.comments ??= { page: "", ...(source.notion.comments.how === "all" && { lines: "" }) };
  }

  const linkedFrom = (draft: Draft) => {
    const found: Draft[] = [];
    mapLinks(draft.body, (link) => {
      const other = link.kind === "markdown" ? draftAt(draft.base, linkOf(link)) : undefined;
      if (other) found.push(other);
      return undefined;
    });
    return found;
  };
  if (isNotion) {
    linkRelations(drafts, (from, target) => draftAt(from.base, target));
    drafts.splice(0, drafts.length, ...arrange(drafts, linkedFrom));
  }

  const used = new Set<string>(), read = new Map<string, NoteFile>();
  const fileOf = async (path: string): Promise<NoteFile> => {
    const file = byPath.get(path)!;
    // Each note gets a file of its own.
    room(file.size);
    const before = read.get(path);
    if (before) return before;
    const bytes = await file.read(), made = { path, bytes, sha256: sha256(bytes) };
    read.set(path, made);
    return made;
  };
  const notes: ReadNote[] = [], byTitle = new Map<string, ReadNote | null>(), byDraft = new Map<Draft, ReadNote>();
  for (const draft of drafts) {
    const wanted = new Set<string>(), missing = new Set<string>(), unclear = new Set<string>(), elsewhere = new Set<string>();
    const look = (target: string, wiki: boolean) => {
      const { path, several } = filePath(draft.base, target, wiki);
      if (path) {
        if (!tables.has(path)) wanted.add(path);
      } else (several ? unclear : missing).add(target.replace(/^\//, ""));
    };
    for (const path of draft.attached) look(decoded(path), false);
    if (draft.kind !== "row" && draft.recordId === undefined) for (const text of [draft.body, draft.comments?.page, draft.comments?.lines]) if (text) mapLinks(text, (link) => {
      const target = link.kind === "wiki" ? linkOf(link) : decoded(linkOf(link));
      const place = source.notion && !leadsOut(target) ? posix.join(posix.dirname(draft.base), target) : "";
      if (gone.has(place)) missing.add(target);
      else if (onlyFiles.has(place)) wanted.add(place);
      else if (isNotion && link.kind === "markdown" && !link.embed && notionIdIn(target)) {
        // To a page or a database that is not here.
        if (!draftAt(draft.base, linkOf(link)) && (isNotionAddress(target) || !leadsOut(target))) elsewhere.add(link.text || target);
      }
      // [[v1.2]] is a note that nobody wrote yet, rather than a file.
      else if (!leadsOut(target) && !isMarkdown(target) && !noteAt(draft.base, link) && (link.embed || /\.[a-z][a-z\d]{0,7}$/i.test(target))) look(target, link.kind === "wiki");
      return undefined;
    });
    if (elsewhere.size) draft.differences.push({ what: "link", names: [...elsewhere] });
    const noteFiles: NoteFile[] = [];
    for (const path of wanted) {
      noteFiles.push(await fileOf(path));
      used.add(path);
    }
    const { source: _, identity: __, base, within, formerly, differences, related, attached, kinds, rows, comments, ...said } = draft;
    const note: ReadNote = {
      ...said, source: draft.source, identity: draft.identity, base, within, ...(formerly && { formerly }), differences, ...(comments && { comments }), files: noteFiles, missing: [...missing].sort(), unclear: [...unclear].sort(),
      hash: sha256(JSON.stringify([
        Object.entries(said).sort(([a], [b]) => (a < b ? -1 : 1)), noteFiles.map((file) => [file.path, file.sha256]), [...missing].sort(), [...unclear].sort(), ...(within.length ? [within] : []), ...(comments?.page || comments?.lines ? [comments] : []),
      ])),
    };
    notes.push(note);
    byDraft.set(draft, note);
    const title = lower(note.title.normalize("NFC"));
    byTitle.set(title, byTitle.has(title) ? null : note);
  }
  if (isNotion && !source.notion) for (const { path } of files) {
    // The page over all of an export, which only links to the others, and tables that are there twice.
    if (!isNote(path) && !isCsv(path) && !used.has(path) && !/^(?:.*\/)?index\.html$/i.test(path) && !leftOut.some((file) => file.path === path)) leftOut.push({ path, reason: "unused" });
  }
  return {
    format: isExport ? "solum" : formatOf(all, drafts), notes, pages, leftOut, views, viewless: databases.filter(({ id }) => !views.some(({ identity }) => source.notion?.views.some((view) => view.table === id && identity === "notion:" + view.id))),
    ...(source.notion && { comments: source.notion.comments }),
    linked(from, link) {
      // Solum wrote its links as Markdown. A [[name]] in a record was only text, and stays that.
      if (from.recordId !== undefined && link.kind === "wiki") return undefined;
      const other = link.kind === "wiki" ? bySource.get(noteAt(from.base, link) ?? "") : draftAt(from.base, linkOf(link));
      if (other) return byDraft.get(other);
      return link.kind === "wiki" ? byTitle.get(lower(linkOf(link).normalize("NFC"))) ?? undefined : undefined;
    },
  };
}
