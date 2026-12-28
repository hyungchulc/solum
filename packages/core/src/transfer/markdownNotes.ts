import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { OneDb } from "../db/oneDb.js";
import type { MemoryAdapter, MemoryLayer, OneDbRecord, RecordStatus, RecordType } from "../types.js";
import { readZip, safeRelativePath, UnsafePathError, writeZip, type BundleFile } from "./zip.js";

export type ImportFormat = "obsidian" | "notion" | "markdown" | "solum";
export type ImportDestination = "records" | "memory";
export type ConflictChoice = "skip" | "copy";
export type ImportAction = "create" | "copy" | "duplicate" | "conflict" | "unchanged";

export interface ImportSource {
  /** A folder or a .zip on this computer. */
  path?: string;
  /** Files chosen in the app, such as a folder or a .zip. */
  files?: { path: string; contentBase64: string }[];
}

export interface ImportOptions {
  destination?: ImportDestination;
  conflicts?: ConflictChoice;
  /** For memory: the layer new pages go to. Default: stm, or wiki for the LLM wiki. */
  layer?: MemoryLayer;
}

export interface PlannedItem {
  source: string;
  title: string;
  kind: "note" | "row";
  action: ImportAction;
  /** Where it goes: the title of the record, or the path of the memory page. */
  target: string;
  tags: string[];
  links: number;
  attachments: number;
  reason?: "same-source" | "same-title" | "same-content";
}

export interface ImportPreview {
  format: ImportFormat;
  destination: ImportDestination;
  conflicts: ConflictChoice;
  /** Folder or layer the new items go to. */
  where: string;
  counts: Record<ImportAction, number>;
  items: PlannedItem[];
  /** Files that were left out, such as paths that leave the folder. */
  refused: { path: string; reason: string }[];
  memoryReadOnly?: boolean;
}

export interface ImportResult extends ImportPreview {
  created: number;
  proposed: number;
  proposalIds: string[];
}

const IMPORT_KEY = "markdownImport";
const STATUSES: readonly RecordStatus[] = ["inbox", "todo", "in_progress", "done", "archived"];
const TYPES: readonly RecordType[] = ["task", "event", "note", "project", "artifact", "capture", "dashboard"];
const PRIORITIES = ["low", "medium", "high"] as const;
const SKIP_DIRS = new Set([".obsidian", ".trash", ".git", "node_modules", ".solum"]);
const NOTION_ID = /[ _-]([0-9a-f]{32})$/i;
const TEXT = new TextDecoder("utf-8");

// ---------- frontmatter ----------

type Front = Record<string, string | string[]>;

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
    const inner = v.slice(1, -1);
    return v.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\") : inner.replace(/''/g, "'");
  }
  return v;
}

function inlineList(value: string): string[] | undefined {
  const v = value.trim();
  if (!v.startsWith("[") || !v.endsWith("]")) return undefined;
  const inner = v.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map(unquote).filter(Boolean);
}

/** Splits YAML frontmatter from the body. Only flat keys, lists and inline lists are read; other lines are kept as text. */
export function splitFrontmatter(text: string): { front: Front; body: string; raw: Record<string, string> } {
  const clean = text.replace(/^\uFEFF/, "");
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(clean);
  if (!match) return { front: {}, body: clean, raw: {} };
  const front: Front = {};
  const raw: Record<string, string> = {};
  const lines = match[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const kv = /^([^\s:#][^:]*):(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.trim();
    const rest = kv[2]!.trim();
    const block: string[] = [];
    let j = i + 1;
    while (!rest && j < lines.length && /^\s*-\s+/.test(lines[j]!)) block.push(unquote(lines[j++]!.replace(/^\s*-\s+/, "")));
    if (block.length) {
      front[key] = block;
      raw[key] = block.join(", ");
      i = j - 1;
    } else {
      front[key] = inlineList(rest) ?? unquote(rest);
      raw[key] = Array.isArray(front[key]) ? (front[key] as string[]).join(", ") : (front[key] as string);
    }
  }
  return { front, body: clean.slice(match[0].length), raw };
}

function yamlValue(value: string): string {
  return /^[\w][\w .\/-]*$/.test(value) && !/^(true|false|null|yes|no|on|off)$/i.test(value) && !/^\d/.test(value)
    ? value
    : '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

// ---------- CSV ----------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

// ---------- reading the source ----------

async function walkFolder(root: string, refused: { path: string; reason: string }[]): Promise<BundleFile[]> {
  const files: BundleFile[] = [];
  async function walk(dir: string, prefix: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? prefix + "/" + entry.name : entry.name;
      if (entry.isSymbolicLink()) { refused.push({ path: rel, reason: "symlink" }); continue; }
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(path.join(dir, entry.name), rel);
      } else if (entry.isFile()) {
        files.push({ path: safeRelativePath(rel), bytes: await readFile(path.join(dir, entry.name)) });
      }
    }
  }
  await walk(root, "");
  return files;
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Reads a folder, a zip, or files chosen in the app into one list. Unsafe paths are refused and listed. */
export async function readSource(source: ImportSource): Promise<{ files: BundleFile[]; refused: { path: string; reason: string }[] }> {
  const refused: { path: string; reason: string }[] = [];
  let files: BundleFile[] = [];
  if (source.path !== undefined) {
    if (!path.isAbsolute(source.path)) throw new Error("The path must be absolute.");
    const info = await lstat(source.path).catch(() => null);
    if (!info) throw new Error("Nothing is at " + source.path);
    if (info.isDirectory()) files = await walkFolder(source.path, refused);
    else if (info.isFile()) files = readZip(await readFile(source.path));
    else throw new Error("Not a folder or a zip file: " + source.path);
  } else if (source.files) {
    const chosen: BundleFile[] = [];
    for (const file of source.files) {
      try {
        chosen.push({ path: safeRelativePath(file.path), bytes: Buffer.from(file.contentBase64, "base64") });
      } catch (error) {
        if (!(error instanceof UnsafePathError)) throw error;
        refused.push({ path: file.path, reason: "unsafe-path" });
      }
    }
    if (chosen.length === 1 && /\.zip$/i.test(chosen[0]!.path) && isZip(chosen[0]!.bytes)) files = readZip(chosen[0]!.bytes);
    else {
      // A chosen folder keeps its own name as the first part. Drop it when every file shares it.
      const tops = new Set(chosen.map((f) => f.path.split("/")[0]));
      const nested = chosen.every((f) => f.path.includes("/"));
      files = nested && tops.size === 1 ? chosen.map((f) => ({ ...f, path: f.path.slice(f.path.indexOf("/") + 1) })) : chosen;
      files = files.filter((f) => !f.path.split("/").some((part) => SKIP_DIRS.has(part)));
    }
  } else throw new Error("Choose a folder or a zip file.");
  return { files, refused };
}

// ---------- parsing notes ----------

interface ParsedNote {
  source: string;
  kind: "note" | "row";
  title: string;
  body: string;
  tags: string[];
  type?: RecordType;
  status?: RecordStatus;
  priority?: (typeof PRIORITIES)[number];
  dueAt?: string;
  startAt?: string;
  properties: Record<string, unknown>;
  links: string[];
  attachmentPaths: string[];
  hash: string;
  solum?: boolean;
}

const lower = (s: string) => s.trim().toLowerCase();

function listOf(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  const items = Array.isArray(value) ? value : value.split(",");
  return items.map((v) => v.trim().replace(/^#/, "")).filter(Boolean);
}

function inlineTags(body: string): string[] {
  const tags: string[] = [];
  const withoutCode = body.replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g, "").replace(/\x60[^\x60\n]*\x60/g, "");
  for (const m of withoutCode.matchAll(/(^|[\s(])#([\p{L}\p{N}_\/-]*[\p{L}_\/-][\p{L}\p{N}_\/-]*)/gu)) tags.push(m[2]!);
  return tags;
}

function linksOf(body: string): { links: string[]; files: string[] } {
  const links: string[] = [];
  const files: string[] = [];
  for (const m of body.matchAll(/(!?)\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g)) {
    const target = m[2]!.trim();
    if (m[1] === "!" && /\.[a-z0-9]{2,5}$/i.test(target) && !/\.md$/i.test(target)) files.push(target);
    else links.push(target.replace(/\.md$/i, ""));
  }
  for (const m of body.matchAll(/(!?)\[[^\]\n]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
    const target = m[2]!;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
    let decoded = target;
    try { decoded = decodeURIComponent(target); } catch { /* keep as written */ }
    if (/\.md$/i.test(decoded)) links.push(decoded.replace(/\.md$/i, ""));
    else files.push(decoded);
  }
  return { links, files };
}

function notionName(base: string): { name: string; id?: string } {
  const m = NOTION_ID.exec(base);
  return m ? { name: base.slice(0, m.index).trim(), id: m[1]!.toLowerCase() } : { name: base };
}

function statusOf(value: string | undefined): RecordStatus | undefined {
  if (!value) return undefined;
  const v = lower(value).replace(/[\s-]+/g, "_");
  if ((STATUSES as readonly string[]).includes(v)) return v as RecordStatus;
  if (["not_started", "to_do", "backlog"].includes(v)) return "todo";
  if (["doing", "in_progress", "started"].includes(v)) return "in_progress";
  if (["complete", "completed", "finished"].includes(v)) return "done";
  if (["archive"].includes(v)) return "archived";
  return undefined;
}

function dateOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const v = value.trim();
  // Notion writes ranges as "May 3, 2026 → May 4, 2026".
  const first = v.split("→")[0]!.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(first)) return first;
  const parsed = Date.parse(first);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString().slice(0, 10);
}

function hashOf(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

function parseNote(file: BundleFile): ParsedNote {
  const text = TEXT.decode(file.bytes);
  const { front, body, raw } = splitFrontmatter(text);
  const base = path.posix.basename(file.path).replace(/\.md$/i, "");
  const { name } = notionName(base);
  const heading = /^#[ \t]+(.+)$/m.exec(body)?.[1].trim();
  const str = (key: string) => (typeof front[key] === "string" ? (front[key] as string) : undefined);
  const title = str("title")?.trim() || heading || name || base;
  const tags = [...new Set([...listOf(front["tags"] ?? front["tag"]), ...inlineTags(body)])];
  const mapped = new Set(["title", "tags", "tag", "status", "type", "priority", "due", "due_at", "dueat", "start", "start_at", "solum_id"]);
  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) if (!mapped.has(lower(key))) properties[key] = value;
  const get = (...keys: string[]) => {
    for (const key of Object.keys(front)) if (keys.includes(lower(key))) return Array.isArray(front[key]) ? (front[key] as string[]).join(", ") : (front[key] as string);
    return undefined;
  };
  const type = lower(get("type") ?? "");
  const priority = lower(get("priority") ?? "");
  const { links, files } = linksOf(body);
  for (const a of listOf(front["attachments"])) files.push(a);
  const note: ParsedNote = {
    source: file.path,
    kind: "note",
    title,
    body: body.replace(/^\r?\n/, "").replace(/\s+$/, ""),
    tags,
    status: statusOf(get("status")),
    type: (TYPES as readonly string[]).includes(type) ? (type as RecordType) : undefined,
    priority: (PRIORITIES as readonly string[]).includes(priority) ? (priority as (typeof PRIORITIES)[number]) : undefined,
    dueAt: dateOf(get("due", "due_at", "dueat", "due date")),
    startAt: dateOf(get("start", "start_at", "start date")),
    properties,
    links,
    attachmentPaths: files,
    hash: "",
    solum: str("solum_id") !== undefined,
  };
  note.hash = hashOf([note.title, note.body, [...note.tags].sort()]);
  return note;
}

function parseRows(file: BundleFile): ParsedNote[] {
  const rows = parseCsv(TEXT.decode(file.bytes));
  if (rows.length < 2) return [];
  const header = rows[0]!.map((h) => h.trim());
  const titleIndex = Math.max(0, header.findIndex((h) => /^(name|title)$/i.test(h)));
  const database = notionName(path.posix.basename(file.path).replace(/\.csv$/i, "")).name;
  return rows.slice(1).map((row, index) => {
    const title = row[titleIndex]?.trim() || database + " " + (index + 1);
    const properties: Record<string, unknown> = { database };
    const tags: string[] = [];
    let status: RecordStatus | undefined;
    let dueAt: string | undefined;
    let priority: ParsedNote["priority"];
    header.forEach((column, i) => {
      if (i === titleIndex) return;
      const value = (row[i] ?? "").trim();
      if (!value) return;
      properties[column] = value;
      if (/^tags?$/i.test(column)) tags.push(...listOf(value));
      if (/^status$/i.test(column)) status = statusOf(value);
      if (/^(due|due date|date)$/i.test(column)) dueAt = dateOf(value);
      if (/^priority$/i.test(column)) priority = (PRIORITIES as readonly string[]).includes(lower(value)) ? (lower(value) as ParsedNote["priority"]) : undefined;
    });
    const body = header
      .filter((_, i) => i !== titleIndex)
      .map((column) => [column, (row[header.indexOf(column)] ?? "").trim()] as const)
      .filter(([, value]) => value)
      .map(([column, value]) => "- **" + column + "**: " + value)
      .join("\n");
    const note: ParsedNote = {
      source: file.path + "#" + (index + 1),
      kind: "row",
      title,
      body,
      tags: [...new Set([...tags, database].filter(Boolean))],
      status,
      priority,
      dueAt,
      properties,
      links: [],
      attachmentPaths: [],
      hash: "",
    };
    note.hash = hashOf([note.title, note.body, [...note.tags].sort()]);
    return note;
  });
}

function detectFormat(files: BundleFile[], notes: ParsedNote[]): ImportFormat {
  if (notes.length && notes.every((n) => n.solum)) return "solum";
  if (files.some((f) => f.path.split("/").includes(".obsidian"))) return "obsidian";
  const names = files.map((f) => path.posix.basename(f.path).replace(/\.[^.]+$/, ""));
  if (names.some((n) => NOTION_ID.test(n))) return "notion";
  if (files.some((f) => /\.csv$/i.test(f.path))) return "notion";
  if (notes.some((n) => /\[\[[^\]]+\]\]/.test(n.body))) return "obsidian";
  return "markdown";
}

interface Bundle {
  format: ImportFormat;
  notes: ParsedNote[];
  files: Map<string, BundleFile>;
  refused: { path: string; reason: string }[];
}

async function readBundle(source: ImportSource): Promise<Bundle> {
  const { files, refused } = await readSource(source);
  const byPath = new Map(files.map((f) => [f.path, f]));
  const markdown = files.filter((f) => /\.md$/i.test(f.path) && !path.posix.basename(f.path).startsWith("."));
  // A Solum export keeps records in records/ and memory pages in memory/. Only the records become records again.
  const solumExport = markdown.some((f) => f.path.startsWith("records/") && /^solum_id:/m.test(TEXT.decode(f.bytes)));
  const notes = markdown.filter((f) => !solumExport || f.path.startsWith("records/")).map(parseNote);
  const mdFolders = new Set(markdown.map((f) => path.posix.dirname(f.path)));
  for (const file of files.filter((f) => /\.csv$/i.test(f.path))) {
    // Notion writes a database both as a CSV and, when pages have content, as Markdown pages in a folder next to it.
    if (mdFolders.has(file.path.replace(/\.csv$/i, ""))) continue;
    notes.push(...parseRows(file));
  }
  notes.sort((a, b) => a.source.localeCompare(b.source));
  return { format: detectFormat(files, notes), notes, files: byPath, refused };
}

/** Finds an attachment a note links to: next to the note, from the root, or by file name anywhere. */
function findFile(bundle: Bundle, note: ParsedNote, link: string): BundleFile | undefined {
  const clean = link.replace(/^\.\//, "");
  const dir = path.posix.dirname(note.source.split("#")[0]!);
  const candidates = [path.posix.normalize(dir === "." ? clean : dir + "/" + clean), path.posix.normalize(clean)];
  for (const candidate of candidates) {
    const found = bundle.files.get(candidate);
    if (found && !/\.md$/i.test(candidate)) return found;
  }
  const name = path.posix.basename(clean);
  for (const [p, file] of bundle.files) if (path.posix.basename(p) === name && !/\.md$/i.test(p)) return file;
  return undefined;
}

function attachmentsOf(bundle: Bundle, note: ParsedNote): BundleFile[] {
  const found = new Map<string, BundleFile>();
  for (const link of note.attachmentPaths) {
    const file = findFile(bundle, note, link);
    if (file) found.set(file.path, file);
  }
  return [...found.values()];
}

// ---------- planning ----------

interface StoredImport { source: string; hash: string }

function storedImport(record: OneDbRecord): StoredImport | undefined {
  const value = record.properties[IMPORT_KEY];
  if (value && typeof value === "object" && typeof (value as StoredImport).source === "string") return value as StoredImport;
  return undefined;
}

interface Plan {
  note: ParsedNote;
  item: PlannedItem;
  /** Title or path to write under. */
  target: string;
}

function copyName(title: string, taken: Set<string>): string {
  for (let i = 2; ; i++) {
    const next = title + " (" + i + ")";
    if (!taken.has(lower(next))) return next;
  }
}

function copyPath(page: string, taken: Set<string>): string {
  for (let i = 2; ; i++) {
    const next = page.slice(0, -3) + "-" + i + ".md";
    if (!taken.has(next)) return next;
  }
}

function memoryFolder(adapter: MemoryAdapter, layer?: MemoryLayer): { folder: string; layer: MemoryLayer } {
  if (adapter.kind === "llm-wiki") return { folder: "topics/imported", layer: "wiki" };
  const chosen = layer ?? "stm";
  const folders: Record<MemoryLayer, string> = { xltm: "01-xltm", ltm: "02-ltm", mtm: "03-mtm", stm: "04-stm", daily: "05-daily", wiki: "03-mtm/wiki" };
  return { folder: folders[chosen] + "/imported", layer: chosen };
}

function pagePath(folder: string, source: string): string {
  const clean = source.replace(/\.csv#(\d+)$/i, "-row-$1").replace(/\.md$/i, "");
  const parts = clean.split("/").map((part) => notionName(part).name.replace(/[\\:*?"<>|\x00-\x1f]/g, "-").replace(/[. ]+$/, "").trim() || "note");
  return folder + "/" + parts.join("/") + ".md";
}

async function planRecords(db: OneDb, bundle: Bundle, conflicts: ConflictChoice): Promise<Plan[]> {
  const existing = db.listRecords();
  const titles = new Set(existing.map((r) => lower(r.title)));
  const bySource = new Map<string, StoredImport[]>();
  for (const record of existing) {
    const stored = storedImport(record);
    if (stored) bySource.set(stored.source, [...(bySource.get(stored.source) ?? []), stored]);
  }
  const plans: Plan[] = [];
  for (const note of bundle.notes) {
    const base = { source: note.source, title: note.title, kind: note.kind, tags: note.tags, links: note.links.length, attachments: attachmentsOf(bundle, note).length };
    const earlier = bySource.get(note.source) ?? [];
    if (earlier.some((s) => s.hash === note.hash)) {
      plans.push({ note, target: note.title, item: { ...base, action: "duplicate", target: note.title, reason: "same-source" } });
      continue;
    }
    const clash = earlier.length ? "same-source" : titles.has(lower(note.title)) ? "same-title" : undefined;
    if (clash && conflicts === "skip") {
      plans.push({ note, target: note.title, item: { ...base, action: "conflict", target: note.title, reason: clash } });
      continue;
    }
    const target = clash ? copyName(note.title, titles) : note.title;
    titles.add(lower(target));
    plans.push({ note, target, item: { ...base, action: clash ? "copy" : "create", target, ...(clash && { reason: clash }) } });
  }
  return plans;
}

async function planMemory(adapter: MemoryAdapter, bundle: Bundle, conflicts: ConflictChoice, layer?: MemoryLayer): Promise<Plan[]> {
  const { folder } = memoryFolder(adapter, layer);
  const pages = new Map((await adapter.exportEntries()).map((e) => [e.path, e.content]));
  const pending = new Set((await adapter.listProposals()).filter((p) => p.status === "pending").map((p) => p.path));
  const taken = new Set([...pages.keys(), ...pending]);
  const plans: Plan[] = [];
  for (const note of bundle.notes) {
    const page = pagePath(folder, note.source);
    const base = { source: note.source, title: note.title, kind: note.kind, tags: note.tags, links: note.links.length, attachments: 0 };
    const content = memoryContent(note);
    const stem = page.slice(0, -3);
    const copies = [...pages.keys()].filter((p) => p === page || (p.startsWith(stem + "-") && /^-\d+\.md$/.test(p.slice(stem.length))));
    if (copies.some((p) => pages.get(p) === content)) {
      plans.push({ note, target: page, item: { ...base, action: "duplicate", target: page, reason: "same-content" } });
      continue;
    }
    const clash = taken.has(page);
    if (clash && conflicts === "skip") {
      plans.push({ note, target: page, item: { ...base, action: "conflict", target: page, reason: "same-title" } });
      continue;
    }
    const target = clash ? copyPath(page, taken) : page;
    taken.add(target);
    plans.push({ note, target, item: { ...base, action: clash ? "copy" : "create", target, ...(clash && { reason: "same-title" as const }) } });
  }
  return plans;
}

function memoryContent(note: ParsedNote): string {
  const lines = ["---", "title: " + yamlValue(note.title)];
  if (note.tags.length) lines.push("tags: [" + note.tags.map(yamlValue).join(", ") + "]");
  lines.push("imported_from: " + yamlValue(note.source), "---", "");
  const body = note.body.startsWith("# ") ? note.body : "# " + note.title + "\n\n" + note.body;
  return lines.join("\n") + body.trimEnd() + "\n";
}

function summarize(plans: Plan[]): Record<ImportAction, number> {
  const counts: Record<ImportAction, number> = { create: 0, copy: 0, duplicate: 0, conflict: 0, unchanged: 0 };
  for (const plan of plans) counts[plan.item.action]++;
  return counts;
}

export interface TransferContext {
  db: OneDb;
  memory: MemoryAdapter;
}

async function plan(ctx: TransferContext, bundle: Bundle, options: ImportOptions) {
  const destination = options.destination ?? "records";
  const conflicts = options.conflicts ?? "skip";
  if (destination === "memory") {
    const status = await ctx.memory.status();
    const plans = await planMemory(ctx.memory, bundle, conflicts, options.layer);
    return { destination, conflicts, plans, where: memoryFolder(ctx.memory, options.layer).folder, readOnly: !!status.readOnly };
  }
  return { destination, conflicts, plans: await planRecords(ctx.db, bundle, conflicts), where: "One DB", readOnly: false };
}

export async function previewImport(ctx: TransferContext, source: ImportSource, options: ImportOptions = {}): Promise<ImportPreview> {
  const bundle = await readBundle(source);
  const p = await plan(ctx, bundle, options);
  return {
    format: bundle.format, destination: p.destination, conflicts: p.conflicts, where: p.where,
    counts: summarize(p.plans), items: p.plans.map((x) => x.item), refused: bundle.refused,
    ...(p.readOnly && { memoryReadOnly: true }),
  };
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", mp3: "audio/mpeg", mp4: "video/mp4",
};

/** Writes what the preview showed. Existing records and pages are never changed. */
export async function runImport(ctx: TransferContext, source: ImportSource, options: ImportOptions = {}): Promise<ImportResult> {
  const bundle = await readBundle(source);
  const p = await plan(ctx, bundle, options);
  if (p.destination === "memory" && p.readOnly) throw new Error("This memory is read-only in Solum.");
  let created = 0;
  const proposalIds: string[] = [];
  for (const { note, item, target } of p.plans) {
    if (item.action !== "create" && item.action !== "copy") continue;
    if (p.destination === "records") {
      const record = ctx.db.createRecord({
        type: note.type ?? "note",
        title: target,
        body: note.body,
        status: note.status ?? "inbox",
        priority: note.priority ?? "medium",
        ...(note.dueAt && { dueAt: note.dueAt }),
        ...(note.startAt && { startAt: note.startAt }),
        tags: note.tags,
        properties: {
          ...note.properties,
          [IMPORT_KEY]: { source: note.source, hash: note.hash, format: bundle.format },
        },
        provenance: "file",
      });
      for (const file of attachmentsOf(bundle, note)) {
        const name = path.posix.basename(file.path);
        const ext = name.split(".").pop()?.toLowerCase() ?? "";
        ctx.db.addAttachment({ name, mimeType: MIME[ext] ?? "application/octet-stream", bytes: file.bytes, recordId: record.id });
      }
      created++;
    } else {
      const { layer } = memoryFolder(ctx.memory, options.layer);
      const proposal = await ctx.memory.proposeWrite({
        path: target,
        layer,
        content: memoryContent(note),
        mode: "replace",
        baseRevision: (await ctx.memory.status()).currentRevision,
        authorModel: "markdown-import",
        provenance: "file",
        evidenceRefs: ["file:" + note.source],
      });
      proposalIds.push(proposal.id);
      if (proposal.status === "committed") created++;
    }
  }
  return {
    format: bundle.format, destination: p.destination, conflicts: p.conflicts, where: p.where,
    counts: summarize(p.plans), items: p.plans.map((x) => x.item), refused: bundle.refused,
    created, proposed: proposalIds.length, proposalIds,
  };
}

// ---------- export ----------

export interface ExportOptions {
  /** Records to export. Without it, every record. */
  ids?: string[];
  /** Also export the pages of the active memory. */
  memory?: boolean;
  records?: boolean;
}

function fileName(title: string, used: Set<string>): string {
  const base = title.replace(/[\\/:*?"<>|#^\[\]\x00-\x1f]/g, "-").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 120) || "Untitled";
  let name = base;
  for (let i = 2; used.has(lower(name)); i++) name = base + " (" + i + ")";
  used.add(lower(name));
  return name + ".md";
}

function recordMarkdown(record: OneDbRecord, attachmentNames: string[]): string {
  const lines = ["---", "title: " + yamlValue(record.title), "solum_id: " + record.id, "type: " + record.type, "status: " + record.status, "priority: " + record.priority];
  if (record.tags.length) lines.push("tags:", ...record.tags.map((t) => "  - " + yamlValue(t)));
  if (record.dueAt) lines.push("due: " + yamlValue(record.dueAt));
  if (record.startAt) lines.push("start: " + yamlValue(record.startAt));
  for (const [key, value] of Object.entries(record.properties)) {
    if (key === IMPORT_KEY || value === null || value === undefined || typeof value === "object") continue;
    if (/^(title|tags|status|type|priority|due|start|solum_id)$/i.test(key)) continue;
    lines.push(/^[A-Za-z_][\w-]*$/.test(key) ? key + ": " + yamlValue(String(value)) : yamlValue(key) + ": " + yamlValue(String(value)));
  }
  if (attachmentNames.length) lines.push("attachments:", ...attachmentNames.map((n) => "  - " + yamlValue(n)));
  lines.push("---", "");
  return lines.join("\n") + record.body.replace(/\s+$/, "") + "\n";
}

/** Records as Markdown with frontmatter, attachments beside them, and memory pages as they are. */
export async function exportMarkdown(ctx: TransferContext & { workspaceDir: string }, options: ExportOptions = {}): Promise<{ files: BundleFile[]; records: number; pages: number }> {
  const files: BundleFile[] = [];
  let records = 0;
  let pages = 0;
  if (options.records !== false) {
    const wanted = options.ids ? new Set(options.ids) : undefined;
    const used = new Set<string>();
    for (const record of ctx.db.listRecords().filter((r) => !wanted || wanted.has(r.id)).sort((a, b) => a.title.localeCompare(b.title))) {
      const name = fileName(record.title, used);
      const stem = name.slice(0, -3);
      const names: string[] = [];
      for (const attachment of record.attachments) {
        if (attachment.kind === "folder") continue;
        const safe = attachment.name.replace(/[\\/:\x00-\x1f]/g, "-");
        const rel = "attachments/" + stem + "/" + safe;
        try {
          files.push({ path: rel, bytes: await readFile(path.join(ctx.workspaceDir, attachment.relativePath)) });
          names.push(rel);
        } catch { /* A file that is gone is left out. */ }
      }
      files.push({ path: "records/" + name, bytes: Buffer.from(recordMarkdown(record, names), "utf8") });
      records++;
    }
  }
  if (options.memory) {
    for (const entry of await ctx.memory.exportEntries()) {
      files.push({ path: "memory/" + safeRelativePath(entry.path), bytes: Buffer.from(entry.content, "utf8") });
      pages++;
    }
  }
  return { files, records, pages };
}

export function zipFiles(files: BundleFile[]): Buffer {
  return writeZip(files);
}

/** Writes the files into a new folder. Refuses to write into a folder that already has something in it. */
export async function writeFolder(target: string, files: BundleFile[]): Promise<number> {
  if (!path.isAbsolute(target)) throw new Error("The path must be absolute.");
  const existing = await readdir(target).catch(() => null);
  if (existing?.length) throw new Error("The folder is not empty: " + target);
  let written = 0;
  for (const file of files) {
    const full = path.join(target, safeRelativePath(file.path));
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, file.bytes, { flag: "wx", mode: 0o600 });
    written++;
  }
  return written;
}
