import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat, statfs } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { attachmentPaths, cannotFlush, CONNECTED_DIRS_KEY, PLUGIN_DIRS_KEY, stamp } from "../backup/backup.js";
import { recordsOf, type OneDb } from "../db/oneDb.js";
import { sizeOf } from "../db/storage.js";
import type { Language } from "../languages.js";
import { recordingPaths, RECORDINGS_FOLDER, wavHeader } from "../meetings/recordings.js";
import { summaryOf, transcriptOf } from "../meetings/transcript.js";
import { FOREST_AGENT_KEY, type ForestAgentInfo } from "../memory/forestAgent.js";
import { meta } from "../memory/memoryForest.js";
import type { ChatWeb } from "../models/chatSources.js";
import type { ToolStep } from "../models/chatTools.js";
import { SentLog } from "../models/sentLog.js";
import { getSettings } from "../settings/settings.js";
import { told, type SolumText } from "../texts.js";
import type { MemoryExportEntry, OneDbRecord } from "../types.js";
import { noteNames, noteText } from "./exportNotes.js";
import { Output, type WrittenFile } from "./exportOutput.js";
import { decided, EXPORTED, exported, isInternal, LEFT_TABLES, SETTINGS_TABLE, wanted, type Row } from "./exportTables.js";
import { EXPORT_WORDS, type ExportWords } from "./exportTexts.js";
import { freeFile, freeName, linkTarget, safeName } from "./names.js";
import { EXPORT_MARK } from "./notes.js";
import { frontText } from "./yaml.js";
import { TransferError } from "./zip.js";

const FORMAT = 1, TRIES = 3, UPLOADS = "uploads";
const UNFINISHED = /^\.solum-export-\d{8}-\d{6}(?:-\d{1,3})?-[0-9a-f]{8}\.partial$/;
/** Memories that Solum itself keeps in the workspace as Markdown files. */
const OWN_MEMORIES = ["memory-forest", "llm-wiki"];

/** A folder of the user that a memory was connected to. */
export interface ElsewhereMemory {
  system: string;
  dir: string;
}

export interface LeftOut {
  what: string;
  /** `short`: only its beginning was there. `hidden`: files whose name begins with a dot. `unreachable`: a plugin that did not answer. */
  reason: "missing" | "folder" | "link" | "short" | "hidden" | "unreachable" | "own_format";
}

export interface ExportCounts { records: number; captures: number; trash: number; chats: number; meetings: number; files: number; memoryPages: number }

/** What would go out now, before the user says yes. */
export interface ExportPlan {
  counts: Omit<ExportCounts, "memoryPages">;
  /** Roughly. */
  bytes: number;
  elsewhere: ElsewhereMemory[];
}

export interface ExportSummary {
  /** The whole path of the new folder. */
  folder: string;
  files: number;
  bytes: number;
  counts: ExportCounts;
  leftOut: LeftOut[];
  elsewhere: (ElsewhereMemory & { copied: boolean })[];
  /** Tables and columns that this version does not know. */
  unknown: string[];
  /** What earlier exports have left in the same folder when they were cut off. */
  unfinished: string[];
}

export type ExportStep = "files" | "texts" | "memory" | "finishing";

/** An export that goes on in solumd, or the last one. */
export interface ExportState {
  id: string;
  running: boolean;
  step: ExportStep;
  written: { files: number; bytes: number };
  /** Roughly how much it will be. */
  expected: number;
  /** When it is complete. */
  result?: ExportSummary;
  /** The user ended it. */
  stopped?: true;
  /** The unfinished folder, when it could not be removed. */
  left?: string;
  error?: string;
  errorText?: SolumText;
}

export interface ExportOptions {
  /** Gets a new folder with the export in it. */
  folder: string;
  language?: Language;
  /** Connected folders elsewhere that the user wants copied too. Each has to be connected still. */
  copy?: ElsewhereMemory[];
  /** Memories of plugins. Only the plugin can say what its pages are. */
  plugins?: { id: string; pages?: () => Promise<MemoryExportEntry[]> }[];
  signal?: AbortSignal;
  onStep?: (step: ExportStep) => void;
  onProgress?: (written: { files: number; bytes: number }) => void;
  /** After a failure or a stop, when the unfinished folder could not be removed, such as when its disk is gone. */
  onLeft?: (folder: string) => void;
  now?: Date;
}

/** Something that the snapshot has was deleted for good since. Another snapshot leaves it out, as the user wants it. */
class Gone extends Error {}

const setting = <T>(sqlite: DatabaseSync, key: string): T | undefined => {
  const row = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? JSON.parse(row.value as string) as T : undefined;
};
const elsewhereOf = (sqlite: DatabaseSync): ElsewhereMemory[] => Object.entries(setting<Record<string, string>>(sqlite, CONNECTED_DIRS_KEY) ?? {}).map(([system, dir]) => ({ system, dir }));
const has = (sqlite: DatabaseSync, table: string) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;
/** A day here, and not in UTC. */
const dayOf = (at: Date | string) => stamp(new Date(at)).replace(/^(\d{4})(\d\d)(\d\d).*/, "$1-$2-$3");
const number = (sqlite: DatabaseSync, sql: string) => Object.values(sqlite.prepare(sql).get()!)[0] as number;
const MEETING = "type = 'event' AND json_extract(properties, '$.kind') = 'meeting'", NO_CAPTURE = "(type < 'capture' OR type > 'capture')";

function countsOf(sqlite: DatabaseSync): ExportPlan["counts"] {
  return {
    records: number(sqlite, `SELECT COUNT(*) FROM records WHERE ${NO_CAPTURE}`), captures: number(sqlite, "SELECT COUNT(*) FROM records WHERE type = 'capture'"),
    trash: number(sqlite, "SELECT COUNT(*) FROM trash"), chats: has(sqlite, "conversations") ? number(sqlite, "SELECT COUNT(*) FROM conversations") : 0,
    meetings: number(sqlite, `SELECT COUNT(*) FROM records WHERE ${MEETING}`), files: attachmentPaths(sqlite).length,
  };
}

/** The files are known. The text is about what the database takes, as its index and its Markdown copies come to the same. */
async function sizesOf(db: OneDb, copy: readonly ElsewhereMemory[]): Promise<{ files: number; text: number }> {
  const files = number(db.sqlite, `SELECT (SELECT COALESCE(SUM(size_bytes), 0) FROM attachments)
    + (SELECT COALESCE(SUM(json_extract(a.value, '$.size_bytes')), 0) FROM trash, json_each(trash.attachments) a) + (SELECT COALESCE(SUM(bytes), 0) FROM recordings)`);
  const memory = await Promise.all([...OWN_MEMORIES.map((name) => join(db.workspaceDir, name)), ...copy.map(({ dir }) => dir)].map(sizeOf));
  const pragma = (name: string) => number(db.sqlite, `PRAGMA ${name}`);
  return { files: files + memory.reduce((sum, bytes) => sum + bytes, 0), text: (pragma("page_count") - pragma("freelist_count")) * pragma("page_size") };
}

export async function planExport(db: OneDb): Promise<ExportPlan> {
  const { files, text } = await sizesOf(db, []);
  return { counts: countsOf(db.sqlite), bytes: files + text, elsewhere: elsewhereOf(db.sqlite) };
}

/** The real path of the folder that the export goes into. It must be there, so that a disk that is not connected is noticed. */
async function placeFor(db: OneDb, folder: string): Promise<string> {
  if (!isAbsolute(folder)) throw told(TransferError, "Give the whole path, from the top of the drive.");
  const real = await realpath(folder).catch(() => undefined);
  if (!real || !(await stat(real)).isDirectory()) throw told(TransferError, "There is no folder at {path}.", { path: folder });
  const plugins = Object.values(setting<Record<string, string>>(db.sqlite, PLUGIN_DIRS_KEY) ?? {});
  for (const dir of [db.workspaceDir, ...elsewhereOf(db.sqlite).map(({ dir }) => dir), ...plugins]) {
    const inside = relative(await realpath(dir).catch(() => dir), real);
    if (!inside || (!inside.startsWith("..") && !isAbsolute(inside))) throw told(TransferError, "The export cannot go into the workspace or into a folder of a memory. Choose another folder.");
  }
  return real;
}

/** Folders of exports that were cut off, such as by a crash. Only the user removes them, because another Solum could be writing one. */
const unfinishedIn = async (root: string) => (await readdir(root)).filter((name) => UNFINISHED.test(name)).map((name) => join(root, name));

/**
 * Writes everything that the user has in Solum into a new folder, as Markdown, JSON and the files as they were. All that comes from the
 * database is of one moment. The folder gets its name when it is complete, so one that was cut off is never taken for an export.
 */
export async function exportAll(db: OneDb, options: ExportOptions): Promise<ExportSummary> {
  const { copy = [], now = new Date(), signal } = options;
  const root = await placeFor(db, options.folder), unfinished = await unfinishedIn(root);
  const connected = elsewhereOf(db.sqlite);
  if (copy.some(({ system, dir }) => !connected.some((item) => item.system === system && item.dir === dir))) throw told(Error, "Stale choice: this memory folder is not connected any more. Nothing was exported. Look at the list again.");
  const { bavail, bsize } = await statfs(root);
  if (bavail * bsize < (await sizesOf(db, copy)).files) throw told(TransferError, "There is not enough free space in this folder.");
  // What the user does not want kept any more is not here either.
  new SentLog(db).tidy();
  const base = `solum-export-${stamp(now)}`, there = async (name: string) => (await lstat(join(root, name)).catch(() => undefined)) !== undefined;
  const target = join(root, `.${base}-${randomUUID().slice(0, 8)}.partial`);
  await mkdir(target, { mode: 0o700 });
  try {
    for (let attempt = 1; ; attempt++) {
      const snapshot = new DatabaseSync(db.dbPath, { readOnly: true }), output = new Output(target, signal, options.onProgress);
      try {
        // From the first read on, this connection sees the database as it was then, whatever is written meanwhile.
        snapshot.exec("PRAGMA busy_timeout = 5000; BEGIN");
        snapshot.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
        const summary = await new Export(db, snapshot, output, { ...options, now, last: attempt === TRIES }).run();
        signal?.throwIfAborted();
        let name = base;
        for (let n = 2; await there(name); n++) name = `${base}-${n}`;
        await rename(target, join(root, name));
        await flushFolder(root);
        return { ...summary, folder: join(root, name), unfinished };
      } catch (error) {
        if (!(error instanceof Gone)) throw error;
        await output.takeBack();
      } finally {
        snapshot.close();
      }
    }
  } catch (error) {
    await rm(target, { recursive: true, force: true }).catch(() => options.onLeft?.(target));
    throw (error as NodeJS.ErrnoException).code === "ENOSPC" ? told(TransferError, "There is not enough free space in this folder.") : error;
  }
}

async function flushFolder(path: string): Promise<void> {
  const handle = await open(path, "r").catch(() => undefined);
  await handle?.sync().catch((error: unknown) => { if (!cannotFlush(error)) throw error; });
  await handle?.close();
}

/** A file as it is, from `start` on and at most `most` bytes. Never through a link. */
async function reader(path: string): Promise<{ size: number; pieces(start?: number, most?: number): AsyncGenerator<Buffer>; close(): Promise<void> } | "missing" | "folder"> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ELOOP" || error.code === "ENOTDIR") return undefined;
    // On Windows a folder cannot be opened.
    if (error.code === "EISDIR") return "folder" as const;
    throw error;
  });
  if (!file || file === "folder") return file ?? "missing";
  const info = await file.stat();
  if (!info.isFile()) {
    await file.close();
    return "folder";
  }
  return {
    size: info.size, close: () => file.close(),
    async *pieces(start = 0, most = Number.MAX_SAFE_INTEGER) {
      for (let done = 0; done < most;) {
        const room = Buffer.allocUnsafe(Math.min(1024 * 1024, most - done)), { bytesRead } = await file.read(room, 0, room.length, start + done);
        if (!bytesRead) return;
        yield room.subarray(0, bytesRead);
        done += bytesRead;
      }
    },
  };
}

/** One entry in each line, so that it can be read without loading all of it. */
function* list(items: Iterable<unknown>): Generator<string> {
  let before = "[\n";
  for (const item of items) {
    yield before + JSON.stringify(item);
    before = ",\n";
  }
  yield before === "[\n" ? "[]\n" : "\n]\n";
}
const whole = (value: unknown) => [JSON.stringify(value, null, 2) + "\n"];

class Export {
  private readonly leftOut: LeftOut[] = [];
  /** Where each attachment is in the export, by its path in the workspace. */
  private readonly places = new Map<string, string>();
  /** The names that a folder has already. */
  private readonly taken = new Map<string, Set<string>>();
  private readonly words: ExportWords;

  constructor(private readonly db: OneDb, private readonly sqlite: DatabaseSync, private readonly output: Output, private readonly options: ExportOptions & { now: Date; last: boolean }) {
    this.words = EXPORT_WORDS[options.language ?? "en"];
  }

  async run(): Promise<Omit<ExportSummary, "folder" | "unfinished">> {
    const { onStep, copy = [], now } = this.options, counts = countsOf(this.sqlite);
    const names = noteNames(this.sqlite.prepare(`SELECT id, title FROM records WHERE ${NO_CAPTURE}`).all().map((row) => row as unknown as Pick<OneDbRecord, "id" | "title">)
      .sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1)));
    const chats = this.chatNames();
    onStep?.("files");
    const attached = await this.attachments(names, chats);
    onStep?.("texts");
    await this.notes(names, attached);
    await this.chats(chats);
    const unknown = await this.tables();
    await this.output.write("data/meetings.json", list(this.meetings(attached)));
    await this.settings();
    onStep?.("memory");
    const elsewhere = elsewhereOf(this.sqlite).map((item) => ({ ...item, copied: copy.some(({ system, dir }) => system === item.system && dir === item.dir) }));
    const memoryPages = await this.memories(elsewhere.filter(({ copied }) => copied));
    onStep?.("finishing");
    const away = elsewhere.filter(({ copied }) => !copied);
    await this.output.write("README.md", [this.words.readme({ date: dayOf(now), elsewhere: away.map(({ system, dir }) => `- ${system}: ${dir}`) })]);
    const files = [...this.output.files], bytes = this.output.bytes, all = { ...counts, memoryPages };
    await this.output.write("manifest.json", this.manifest({ counts: all, elsewhere, unknown }, files));
    return { files: files.length, bytes, counts: all, leftOut: this.leftOut, elsewhere, unknown };
  }

  private free(folder: string, name: string): string {
    if (!this.taken.has(folder)) this.taken.set(folder, new Set());
    return `${folder}/${freeFile(name, this.taken.get(folder)!)}`;
  }

  private *manifest(facts: Pick<ExportSummary, "counts" | "elsewhere" | "unknown">, files: WrittenFile[]): Generator<string> {
    const head = JSON.stringify({
      format: FORMAT, app: "Solum", createdAt: this.options.now.toISOString(), encrypted: false, ...facts, leftOut: this.leftOut,
      notIncluded: [
        "Passwords, tokens and keys of messengers and tool servers.", "The path of the address of a tool server, and what follows the name of its program, because they can hold a key.",
        "Files in the workspace that no record, chat or item in the trash has.", "Workspaces from before a restore, and backups.",
        "What Solum makes again by itself, such as the search index.", "What the tools of models keep, such as Claude, Codex and Ollama. Solum never reads it.",
      ],
    }, null, 2);
    yield head.slice(0, -2) + ',\n  "files": ';
    yield* list(files);
    yield "}\n";
  }

  /** All files first: they are what can go away while this goes on. Answers what each record has, from the folder of the notes. */
  private async attachments(names: ReadonlyMap<string, string>, chats: { files: Map<string, string> }): Promise<Map<string, string[]>> {
    const attached = new Map<string, string[]>(), missing: string[] = [], trashed = new Set<string>();
    const take = async (row: Row, folder: string, recordId?: string) => {
      const from = String(row.relative_path), name = String(row.name);
      // Solum writes only such paths.
      const file = from.startsWith(`${UPLOADS}/`) && !from.split(/[\\/]/).includes("..") ? await reader(join(this.db.workspaceDir, from)) : "missing";
      if (typeof file === "string") {
        if (file === "missing") missing.push(from);
        this.leftOut.push({ what: `${folder}/${name}`, reason: file });
        return;
      }
      const path = this.free(folder, name);
      try {
        await this.output.write(path, file.pieces());
      } finally {
        await file.close();
      }
      this.places.set(from, path);
      if (recordId) attached.set(recordId, [...attached.get(recordId) ?? [], path.slice("notes/".length)]);
    };
    // Read as a list, because each file takes its time.
    for (const row of this.sqlite.prepare("SELECT * FROM attachments ORDER BY rowid").all()) {
      const recordId = row.record_id as string | null, note = recordId === null ? undefined : names.get(recordId);
      if (note !== undefined) await take(row, `notes/attachments/${note}`, recordId!);
      else await take(row, recordId !== null ? `files/captures/${dayOf(String(row.uploaded_at))}` : `files/chats/${chats.files.get(row.id as string) ?? "Not sent"}`);
    }
    for (const row of this.sqlite.prepare("SELECT json_extract(record, '$.title') AS title, attachments FROM trash ORDER BY id").all()) {
      const files = JSON.parse(row.attachments as string) as Row[];
      if (files.length) { const folder = `files/trash/${freeName(safeName(String(row.title)), "", trashed)}`; for (const file of files) await take(file, folder); }
    }
    await this.recording(names, attached, missing);
    const live = missing.length ? new Set(attachmentPaths(this.db.sqlite)) : new Set<string>();
    if (!this.options.last && missing.some((path) => path.startsWith(RECORDINGS_FOLDER) ? !this.db.sqlite.prepare("SELECT 1 FROM recordings").get() : !live.has(path))) throw new Gone();
    return attached;
  }

  /** The sound of a meeting that is being recorded, or that was interrupted, as far as the snapshot knows it. It only grows. */
  private async recording(names: ReadonlyMap<string, string>, attached: Map<string, string[]>, missing: string[]): Promise<void> {
    const row = this.sqlite.prepare("SELECT record_id, attachment_id, bytes FROM recordings").get() as { record_id: string; attachment_id: string; bytes: number } | undefined;
    if (!row?.bytes) return;
    const { live, kept } = recordingPaths(row.attachment_id), empty = wavHeader(0).length, path = this.free(`notes/attachments/${names.get(row.record_id)!}`, "recording, not finished.wav");
    for (const from of [live, kept]) {
      const file = await reader(join(this.db.workspaceDir, from));
      if (typeof file === "string") continue;
      try {
        const bytes = Math.max(0, Math.min(row.bytes, file.size - empty));
        if (bytes < row.bytes) this.leftOut.push({ what: path, reason: "short" });
        await this.output.write(path, (async function* () { yield wavHeader(bytes); yield* file.pieces(empty, bytes); })());
      } finally {
        await file.close();
      }
      attached.set(row.record_id, [...attached.get(row.record_id) ?? [], path.slice("notes/".length)]);
      return;
    }
    missing.push(live);
    this.leftOut.push({ what: path, reason: "missing" });
  }

  /** In the form of an export of notes, so that Solum can take this folder back. */
  private async notes(names: ReadonlyMap<string, string>, attached: ReadonlyMap<string, string[]>): Promise<void> {
    const find = this.sqlite.prepare("SELECT * FROM records WHERE id = ?");
    for (const [id, name] of names) {
      const [record] = recordsOf(this.sqlite, [find.get(id)!]);
      await this.output.write(`notes/records/${name}.md`, [noteText(record!, names, attached.get(id) ?? [])]);
    }
    await this.output.write(`notes/${EXPORT_MARK}`, [JSON.stringify({ format: 1, records: names.size, pages: 0 }) + "\n"]);
  }

  /** The name of the file of each chat, and which chat has which file. */
  private chatNames(): { names: Map<string, string>; files: Map<string, string> } {
    const names = new Map<string, string>(), files = new Map<string, string>(), taken = new Set<string>();
    if (!has(this.sqlite, "conversations")) return { names, files };
    for (const { id, title, created_at: at } of this.sqlite.prepare("SELECT id, title, created_at FROM conversations ORDER BY created_at, id").all()) {
      names.set(id as string, freeName(safeName(`${dayOf(String(at))} ${String(title)}`), "", taken));
    }
    for (const { chat, file } of this.sqlite.prepare("SELECT conversation_id AS chat, json_extract(f.value, '$.id') AS file FROM conversation_turns, json_each(files) f").all()) {
      if (file && !files.has(file as string)) files.set(file as string, names.get(chat as string)!);
    }
    return { names, files };
  }

  private async chats({ names }: { names: ReadonlyMap<string, string> }): Promise<void> {
    if (!names.size) return;
    const find = this.sqlite.prepare("SELECT * FROM conversations WHERE id = ?");
    for (const [id, name] of names) {
      const chat = find.get(id)!;
      const front: [string, unknown][] = [["title", chat.title], ["chat_id", id], ["created", chat.created_at], ["updated", chat.updated_at], ...(chat.imported_from ? [["imported_from", chat.imported_from] as [string, unknown]] : [])];
      await this.output.write(`chats/${name}.md`, this.chatText(id, front));
    }
  }

  private *chatText(id: string, front: [string, unknown][]): Generator<string> {
    const { words } = this, line = (text: string) => text.replace(/\s+/g, " ").trim();
    const place = this.sqlite.prepare("SELECT relative_path AS path FROM attachments WHERE id = ?");
    const fileLine = ({ id: file, name }: { id: string; name: string }) => {
      const path = file && this.places.get(String(place.get(file)?.path));
      return path ? `- [${line(name).replace(/[[\]]/g, "-")}](../${linkTarget(path)})` : `- ${line(name)}`;
    };
    yield frontText(front);
    for (const row of this.sqlite.prepare("SELECT * FROM conversation_turns WHERE conversation_id = ? ORDER BY id").iterate(id)) {
      const read = <T>(value: unknown) => (typeof value === "string" ? JSON.parse(value) as T : undefined);
      const files = read<{ id: string; name: string }[]>(row.files) ?? [], pages = read<ChatWeb>(row.web)?.pages ?? [], tools = read<ToolStep[]>(row.tools) ?? [];
      if (row.message || files.length) yield `\n## ${words.you}, ${row.created_at}\n\n${row.message}\n${files.length ? `\n${words.files}:\n\n${files.map(fileLine).join("\n")}\n` : ""}`;
      if (row.reply) yield `\n## ${line(String(row.model_used))}\n\n${row.reply}\n`;
      if (pages.length) yield `\n${words.sources}:\n\n${pages.map(({ number: n, title, url }) => `- [${n}] ${line(title)}: ${url}`).join("\n")}\n`;
      if (tools.length) yield `\n${words.tools}:\n\n${tools.map(({ server, tool, outcome }) => `- ${line(server)}: ${line(tool)} (${outcome})`).join("\n")}\n`;
    }
  }

  /** Every table that is decided about, column by column. Answers what nobody has decided about, which stays behind. */
  private async tables(): Promise<string[]> {
    const unknown: string[] = [], file = (path: string) => this.places.get(path);
    const tables = this.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(({ name }) => name as string);
    unknown.push(...tables.filter((name) => !EXPORTED[name] && name !== SETTINGS_TABLE && !LEFT_TABLES.has(name) && !isInternal(name)));
    for (const [table, kept] of Object.entries(EXPORTED)) {
      const columns = this.sqlite.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(({ name }) => name as string), known = decided(kept);
      unknown.push(...columns.filter((name) => !known.has(name)).map((name) => `${table}.${name}`));
      const rows = columns.length ? this.sqlite.prepare(`SELECT ${wanted(table, columns).join(", ")} FROM ${table}`).iterate() : [];
      await this.output.write(`data/${kept.file}.json`, list((function* () { for (const row of rows) yield exported(table, row, file); })()));
    }
    return unknown;
  }

  private *meetings(attached: ReadonlyMap<string, string[]>): Generator<unknown> {
    for (const row of this.sqlite.prepare(`SELECT id, title, body, start_at, end_at FROM records WHERE ${MEETING} ORDER BY start_at, id`).iterate()) {
      const body = row.body as string;
      yield { recordId: row.id, title: row.title, startAt: row.start_at, endAt: row.end_at, summary: summaryOf(body), transcript: transcriptOf(body), files: (attached.get(row.id as string) ?? []).map((path) => `notes/${path}`) };
    }
  }

  /** The settings by their names, and where memories are. Notes of Solum about itself in the same table stay behind. */
  private async settings(): Promise<void> {
    const forest = setting<ForestAgentInfo>(this.sqlite, FOREST_AGENT_KEY);
    await this.output.write("data/settings.json", whole({
      settings: getSettings({ sqlite: this.sqlite }), memoryFolders: elsewhereOf(this.sqlite), memoryPlugins: setting(this.sqlite, PLUGIN_DIRS_KEY) ?? {},
      ...(forest && { memoryForest: { folder: forest.dir, name: forest.name, main: forest.main, conversations: forest.conversations, keeper: forest.keeper } }),
    }));
  }

  private async memories(copied: readonly ElsewhereMemory[]): Promise<number> {
    const names = new Set<string>(), before = this.output.files.length;
    for (const name of OWN_MEMORIES) await this.memoryFolder(join(this.db.workspaceDir, name), freeName(name, "", names));
    for (const { system, dir } of copied) await this.memoryFolder(dir, freeName(safeName(`${system}, ${basename(dir)}`), "", names));
    for (const { id, pages } of this.options.plugins ?? []) {
      const name = freeName(id, "", names), state = join(this.db.workspaceDir, "memory-plugins", id);
      const found = await pages?.().catch(() => undefined);
      if (!found) this.leftOut.push({ what: `memory/${name}`, reason: "unreachable" });
      for (const { path, content } of found ?? []) await this.output.write(this.pagePath(name, path), [content]);
      await this.memoryFolder(state, name, true);
      if ((await readdir(join(state, "data")).catch(() => [])).length) this.leftOut.push({ what: `memory-plugins/${id}/data`, reason: "own_format" });
    }
    return this.output.files.slice(before).filter(({ path }) => path.startsWith("memory/") && path.endsWith(".md")).length;
  }

  /** With another name when two differ only in case, which are one file on most Macs and on Windows. */
  private pagePath(memory: string, path: string): string {
    const parts = path.split("/"), name = parts.pop()!, dot = name.lastIndexOf("."), folder = ["memory", memory, ...parts].join("/");
    if (parts.includes("..") || name === "..") throw new Error(`Not a path of a page: ${path}`);
    if (!this.taken.has(folder)) this.taken.set(folder, new Set());
    return `${folder}/${dot > 0 ? freeName(name.slice(0, dot), name.slice(dot), this.taken.get(folder)!) : freeName(name, "", this.taken.get(folder)!)}`;
  }

  /**
   * Copies the visible files of a memory while nothing in it changes, or tries again. What Solum keeps beside the pages, proposals and what
   * pages were before, goes to `data`.
   */
  private async memoryFolder(root: string, name: string, onlyNotes = false): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const before = await walk(root, onlyNotes);
      const places = [`memory/${name}`, `data/memory-history/${name}`];
      for (const path of before.files) {
        const file = await reader(join(root, ...path.split("/")));
        // It is noticed below.
        if (typeof file === "string") continue;
        try {
          await this.output.write(path.startsWith(meta + "/") ? places[1] + path.slice(meta.length) : this.pagePath(name, path), file.pieces());
        } finally {
          await file.close();
        }
      }
      if ((await walk(root, onlyNotes)).state === before.state) {
        this.leftOut.push(...before.out.map(({ path, reason }) => ({ what: `${places[0]}/${path}`, reason })));
        return;
      }
      if (attempt === TRIES) throw told(TransferError, "The memory kept changing while it was copied. Try again in a moment.");
      for (const place of onlyNotes ? places.slice(1) : places) await this.output.takeBack(place);
      // The pages of a plugin are there already.
      if (!onlyNotes) for (const folder of [...this.taken.keys()]) if (folder === places[0] || folder.startsWith(places[0] + "/")) this.taken.delete(folder);
    }
  }
}

/** The files of a memory, from its top. Links are not followed, and of hidden ones only the notes of Solum are taken. */
async function walk(root: string, onlyNotes: boolean): Promise<{ files: string[]; out: { path: string; reason: "link" | "hidden" }[]; state: string }> {
  const files: string[] = [], out: { path: string; reason: "link" | "hidden" }[] = [], state: string[] = [];
  const into = async (parent: string): Promise<void> => {
    const entries = await readdir(join(root, parent), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = parent + entry.name;
      if (!parent && onlyNotes && entry.name !== meta) continue;
      if (entry.name.startsWith(".") && !(!parent && entry.name === meta)) {
        if (entry.name !== ".DS_Store") out.push({ path, reason: "hidden" });
      } else if (entry.isDirectory()) await into(path + "/");
      else if (entry.isFile()) {
        const info = await lstat(join(root, path)).catch(() => undefined);
        files.push(path);
        state.push(`${path}\n${info?.size}\n${info?.mtimeMs}`);
      } else out.push({ path, reason: "link" });
    }
  };
  await into("");
  return { files, out, state: state.join("\n") };
}
