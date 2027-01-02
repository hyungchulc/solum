import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rm, stat, statfs } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { attachmentPaths, cannotFlush, CONNECTED_DIRS_KEY, MEMORY_FOLDERS, PLUGIN_DIRS_KEY, stamp, workspaceBytes } from "../backup/backup.js";
import { recordsOf, type OneDb } from "../db/oneDb.js";
import type { Language } from "../languages.js";
import { recordingPaths, RECORDINGS_FOLDER, wavHeader } from "../meetings/recordings.js";
import { summaryOf, transcriptOf } from "../meetings/transcript.js";
import { FOREST_AGENT_KEY, type ForestAgentInfo } from "../memory/forestAgent.js";
import { meta } from "../memory/memoryForest.js";
import type { ChatWeb } from "../models/chatSources.js";
import type { ToolStep } from "../models/chatTools.js";
import { SentLog } from "../models/sentLog.js";
import { within } from "../paths.js";
import { placeOfSource } from "../pluginSource.js";
import { getSettings } from "../settings/settings.js";
import { told, type SolumText } from "../texts.js";
import type { MemoryExportEntry, OneDbRecord } from "../types.js";
import { replaceFile } from "../replaceFile.js";
import { noteNames, noteText } from "./exportNotes.js";
import { Output, type WrittenFile } from "./exportOutput.js";
import { decided, EXPORTED, exported, isInternal, LEFT_SETTINGS, LEFT_TABLES, OTHER_SETTINGS, SETTINGS_TABLE, wanted, type Row } from "./exportTables.js";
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
  /** `dir` has a link in it, and this is where it led when the user looked. */
  leadsTo?: string;
}

export interface LeftOut {
  what: string;
  /**
   * `short`: only its beginning was there. `hidden`: files whose name begins with a dot. `unreachable`: a plugin that did not answer.
   * `no_folder` and `empty`: a memory whose folder is not there or has nothing in it. `unreadable`: no permission, or the disk failed.
   * `workspace`: the workspace itself, inside of a folder that the user has connected.
   */
  reason: "missing" | "folder" | "link" | "short" | "hidden" | "unreachable" | "own_format" | "no_folder" | "empty" | "unreadable" | "workspace";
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
  /** Tables, columns and settings that this version does not know. */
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
/** With where each leads to, so that a yes is for that place and not for wherever a link points later. */
const shownElsewhere = (sqlite: DatabaseSync) => Promise.all(elsewhereOf(sqlite).map(async (item): Promise<ElsewhereMemory> => {
  const real = await realpath(item.dir).catch(() => undefined);
  return { ...item, ...(real !== undefined && real !== resolve(item.dir) && { leadsTo: real }) };
}));
const notConnected = () => told(Error, "Stale choice: this memory folder is not connected any more. Nothing was exported. Look at the list again.");
const has = (sqlite: DatabaseSync, table: string) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;
/** A day here, and not in UTC. */
const dayOf = (at: Date | string) => stamp(new Date(at)).replace(/^(\d{4})(\d\d)(\d\d).*/, "$1-$2-$3");
const number = (sqlite: DatabaseSync, sql: string) => Object.values(sqlite.prepare(sql).get()!)[0] as number;
const MEETING = "type = 'event' AND json_extract(properties, '$.kind') = 'meeting'", NO_CAPTURE = "(type < 'capture' OR type > 'capture')";

function countsOf(sqlite: DatabaseSync): ExportPlan["counts"] {
  return {
    records: number(sqlite, `SELECT COUNT(*) FROM records WHERE ${NO_CAPTURE}`), captures: number(sqlite, "SELECT COUNT(*) FROM moments"),
    trash: number(sqlite, "SELECT COUNT(*) FROM trash"), chats: has(sqlite, "conversations") ? number(sqlite, "SELECT COUNT(*) FROM conversations") : 0,
    meetings: number(sqlite, `SELECT COUNT(*) FROM records WHERE ${MEETING}`), files: attachmentPaths(sqlite).length,
  };
}

/** The files are known. The text is about what the database takes, as its index and its Markdown copies come to the same. */
async function sizesOf(db: OneDb, copy: readonly ElsewhereMemory[]): Promise<{ files: number; text: number }> {
  const { files, database } = await workspaceBytes(db, [...OWN_MEMORIES.map((name) => join(db.workspaceDir, name)), ...copy.map(({ dir, leadsTo }) => leadsTo ?? dir)]);
  return { files, text: database };
}

export async function planExport(db: OneDb): Promise<ExportPlan> {
  const { files, text } = await sizesOf(db, []);
  return { counts: countsOf(db.sqlite), bytes: files + text, elsewhere: await shownElsewhere(db.sqlite) };
}

/** The real path of the folder that the export goes into. It must be there, so that a disk that is not connected is noticed. */
async function placeFor(db: OneDb, folder: string): Promise<string> {
  if (!isAbsolute(folder)) throw told(TransferError, "Give the whole path, from the top of the drive.");
  const real = await realpath(folder).catch(() => undefined);
  if (!real || !(await stat(real)).isDirectory()) throw told(TransferError, "There is no folder at {path}.", { path: folder });
  const plugins = Object.values(setting<Record<string, string>>(db.sqlite, PLUGIN_DIRS_KEY) ?? {}).map(placeOfSource);
  for (const dir of [db.workspaceDir, ...elsewhereOf(db.sqlite).map(({ dir }) => dir), ...plugins]) {
    if (within(await realpath(dir).catch(() => dir), real)) throw told(TransferError, "The export cannot go into the workspace or into a folder of a memory. Choose another folder.");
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
  const connected = await shownElsewhere(db.sqlite);
  for (const { system, dir, leadsTo } of copy) {
    const now = connected.find((item) => item.system === system && item.dir === dir);
    if (!now) throw notConnected();
    // One that is not there now leads nowhere. It is left out and named.
    if (now.leadsTo !== leadsTo && await realpath(dir).catch(() => undefined) !== undefined) throw told(Error, "Stale choice: this memory folder leads to another place than when you looked. Nothing was exported. Look at the list again.");
  }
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
        await replaceFile(target, join(root, name));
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

const infoOf = (path: string) => lstat(path, { bigint: true });
const same = (one: BigIntStats, two: BigIntStats) => one.dev === two.dev && one.ino === two.ino;

/** What is at `path` in `root`, which is a real path. Undefined when there is a link on the way or at its end, so that nothing outside of `root` is read. */
async function plainInfo(root: string, path: string): Promise<BigIntStats | undefined> {
  if (await realpath(root) !== root) return undefined;
  let at = root, info = await infoOf(root);
  for (const part of path.split("/").filter(Boolean)) {
    at = join(at, part);
    info = await infoOf(at);
    if (info.isSymbolicLink()) return undefined;
  }
  return info;
}

const problemOf = (error: unknown) => {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR" ? "missing" as const : code === "ELOOP" ? "link" as const : code === "EISDIR" ? "folder" as const : "unreadable" as const;
};
/** The disk or the permission failed in the middle of a file. What was written of it goes. */
class Unreadable extends Error {}

interface Reader { size: number; pieces(start?: number, most?: number): AsyncGenerator<Buffer>; close(): Promise<void> }

/** The file at `path` in `root` as it is, from `start` on and at most `most` bytes. Never through a link, also not one that a folder on the way has become. */
async function reader(root: string, path: string): Promise<Reader | "missing" | "folder" | "link" | "unreadable"> {
  // Without O_NONBLOCK, a pipe with that name would hold up everything.
  const opened = await open(join(root, ...path.split("/")), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(problemOf);
  if (typeof opened === "string") {
    // On Windows a link to a folder cannot be opened either.
    return opened === "missing" ? opened : plainInfo(root, path).then((info) => (info ? opened : "link"), problemOf);
  }
  const file = opened;
  try {
    // Looked at after it was opened: this very file is in `root` by a way without links.
    const info = await file.stat({ bigint: true }), there = await plainInfo(root, path);
    const problem = !there ? "link" : !info.isFile() ? "folder" : !same(info, there) ? "missing" : undefined;
    if (problem) {
      await file.close();
      return problem;
    }
    return {
      size: Number(info.size), close: () => file.close(),
      async *pieces(start = 0, most = Number.MAX_SAFE_INTEGER) {
        for (let done = 0; done < most;) {
          const room = Buffer.allocUnsafe(Math.min(1024 * 1024, most - done));
          const { bytesRead } = await file.read(room, 0, room.length, start + done).catch((error: unknown) => { throw new Unreadable((error as Error).message); });
          if (!bytesRead) return;
          yield room.subarray(0, bytesRead);
          done += bytesRead;
        }
      },
    };
  } catch (error) {
    await file.close().catch(() => {});
    return problemOf(error);
  }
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
  /** The real path of the workspace. */
  private root = "";

  constructor(private readonly db: OneDb, private readonly sqlite: DatabaseSync, private readonly output: Output, private readonly options: ExportOptions & { now: Date; last: boolean }) {
    this.words = EXPORT_WORDS[options.language ?? "en"];
  }

  async run(): Promise<Omit<ExportSummary, "folder" | "unfinished">> {
    const { onStep, copy = [], now } = this.options, counts = countsOf(this.sqlite);
    this.root = await realpath(this.db.workspaceDir);
    // What was chosen is of the same moment as everything else here.
    const connected = elsewhereOf(this.sqlite), chosen = (item: ElsewhereMemory) => copy.find(({ system, dir }) => system === item.system && dir === item.dir);
    if (copy.some(({ system, dir }) => !connected.some((item) => item.system === system && item.dir === dir))) throw notConnected();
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
    const { pages: memoryPages, copied } = await this.memories(connected.flatMap((item) => chosen(item) ?? []), connected);
    const elsewhere = connected.map((item) => ({ ...item, ...chosen(item), copied: copied.has(chosen(item)!) }));
    onStep?.("finishing");
    const away = elsewhere.filter(({ copied }) => !copied);
    await this.output.write("README.md", [this.words.readme({ date: dayOf(now), elsewhere: away.map(({ system, dir }) => `- ${system}: ${dir}`) })]);
    const files = [...this.output.files], bytes = this.output.bytes, all = { ...counts, files: this.places.size, memoryPages };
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
        "Passwords, tokens and keys of messengers and tool servers.", "How new backups are encrypted, and the locked key for it. Each encrypted backup has its own.",
        "What tools, skills, connectors and agents may do without asking, and the log of that. A yes counts only in this workspace, and a command that was allowed can hold a key.",
        "CLI permission presets, Bypass consents, the Bypass audit log and the last verified capability probe of each CLI. A choice and a yes count only in this workspace, and the log names folders of this computer.",
        "The path of the address of a tool server, and what follows the name of its program, because they can hold a key.",
        "Files in the workspace that no record, chat or item in the trash has.", "Workspaces from before a restore, and backups.",
        "The unsent assistant draft and active admission state; completed chat turns are included.",
        "Local receipts of saved notes and of changes by assistants and agents, and meeting retry diagnostics; the records and recordings themselves are included.",
        "Task execution ledgers and their worker receipts; Task records are included, but an export never authorizes a new execution.",
        "What Solum makes again by itself, such as the search index.", "What the tools of models keep, such as Claude Code, Codex and Ollama. Solum never reads it.",
      ],
    }, null, 2);
    yield head.slice(0, -2) + ',\n  "files": ';
    yield* list(files);
    yield "}\n";
  }

  /** Writes a file as it is. Answers what was wrong with it, and has written nothing then. One that is `short` is written as far as it goes. */
  private async copyFile(root: string, from: string, to: () => string, expected = 0): Promise<{ path: string; short: boolean } | Exclude<Awaited<ReturnType<typeof reader>>, Reader>> {
    const file = await reader(root, from);
    if (typeof file === "string") return file;
    const path = to();
    try {
      const bytes = await this.output.write(path, file.pieces());
      return { path, short: bytes < Math.max(expected, file.size) };
    } catch (error) {
      if (error instanceof Unreadable) return "unreadable";
      throw error;
    } finally {
      await file.close();
    }
  }

  /** All files first: they are what can go away while this goes on. Answers what each record has, from the folder of the notes. */
  private async attachments(names: ReadonlyMap<string, string>, chats: { files: Map<string, string> }): Promise<Map<string, string[]>> {
    const attached = new Map<string, string[]>(), missing: string[] = [], trashed = new Set<string>();
    const take = async (row: Row, folder: string, recordId?: string) => {
      const from = String(row.relative_path), name = String(row.name);
      // Solum writes only such paths.
      const file = from.startsWith(`${UPLOADS}/`) && !from.split(/[\\/]/).includes("..") ? await this.copyFile(this.root, from, () => this.free(folder, name), Number(row.size_bytes)) : "missing";
      if (typeof file === "string") {
        if (file === "missing") missing.push(from);
        this.leftOut.push({ what: `${folder}/${name}`, reason: file });
        return;
      }
      const { path, short } = file;
      if (short) this.leftOut.push({ what: path, reason: "short" });
      this.places.set(from, path);
      if (recordId) attached.set(recordId, [...attached.get(recordId) ?? [], path.slice("notes/".length)]);
    };
    // Read as a list, because each file takes its time.
    for (const row of this.sqlite.prepare("SELECT * FROM attachments ORDER BY rowid").all()) {
      const recordId = row.record_id as string | null, momentId = row.moment_id as string | null, note = recordId === null ? undefined : names.get(recordId);
      if (note !== undefined) await take(row, `notes/attachments/${note}`, recordId!);
      // A picture of a moment (or of an old capture record) goes with the captures; a chat file is not one of those.
      else if (momentId !== null || recordId !== null) await take(row, `files/captures/${dayOf(String(row.uploaded_at))}`);
      else await take(row, `files/chats/${chats.files.get(row.id as string) ?? "Not sent"}`);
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
    let reason: LeftOut["reason"] = "missing";
    for (const from of [live, kept]) {
      const file = await reader(this.root, from);
      if (typeof file === "string") { if (file !== "missing") reason = file; continue; }
      try {
        const bytes = Math.max(0, Math.min(row.bytes, file.size - empty));
        const written = await this.output.write(path, (async function* () { yield wavHeader(bytes); yield* file.pieces(empty, bytes); })());
        if (written < row.bytes + empty) this.leftOut.push({ what: path, reason: "short" });
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error;
        reason = "unreadable";
        continue;
      } finally {
        await file.close();
      }
      attached.set(row.record_id, [...attached.get(row.record_id) ?? [], path.slice("notes/".length)]);
      return;
    }
    if (reason === "missing") missing.push(live);
    this.leftOut.push({ what: path, reason });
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
      if (row.unfinished) yield `\n${words.unfinished}\n`;
      if (pages.length) yield `\n${words.sources}:\n\n${pages.map(({ number: n, title, url }) => `- [${n}] ${line(title)}: ${url}`).join("\n")}\n`;
      if (tools.length) yield `\n${words.tools}:\n\n${tools.map(({ server, tool, outcome }) => `- ${line(server)}: ${line(tool)} (${outcome})`).join("\n")}\n`;
    }
  }

  /** Every table that is decided about, column by column. Answers what nobody has decided about, which stays behind. */
  private async tables(): Promise<string[]> {
    const unknown: string[] = [], file = (path: string) => this.places.get(path);
    const tables = this.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(({ name }) => name as string);
    unknown.push(...tables.filter((name) => !EXPORTED[name] && name !== SETTINGS_TABLE && !LEFT_TABLES.has(name) && !isInternal(name)));
    const settings = getSettings({ sqlite: this.sqlite }) as unknown as Record<string, object>;
    unknown.push(...this.sqlite.prepare("SELECT key FROM settings ORDER BY key").all().map(({ key }) => key as string).filter((key) => {
      const [section, field] = key.split(".") as [string, string];
      return !LEFT_SETTINGS.has(key) && !OTHER_SETTINGS.has(key) && !(Object.hasOwn(settings, section) && Object.hasOwn(settings[section]!, field));
    }).map((key) => `${SETTINGS_TABLE}.${key}`));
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

  private async memories(chosen: readonly ElsewhereMemory[], connected: readonly ElsewhereMemory[]): Promise<{ pages: number; copied: Set<ElsewhereMemory> }> {
    const names = new Set<string>(), before = this.output.files.length, copied = new Set<ElsewhereMemory>();
    const leave = (name: string, reason: LeftOut["reason"]) => this.leftOut.push({ what: `memory/${name}`, reason });
    const active = setting<boolean>(this.sqlite, "memory.disconnected") ? undefined : setting<string>(this.sqlite, "memory.activeSystem");
    for (const system of OWN_MEMORIES) {
      // Only the selected local memory is expected to exist. Previously used folders still belong in the export.
      const expected = system === active && !connected.some((item) => item.system === system);
      if (!expected) {
        const missing = await lstat(join(this.root, system)).then(() => false, (error: unknown) => problemOf(error) === "missing");
        if (missing) continue;
      }
      const name = freeName(system, "", names), problem = await this.memoryFolder(this.root, system, name);
      if (problem) leave(name, problem);
    }
    for (const item of chosen) {
      const name = freeName(safeName(`${item.system}, ${basename(item.dir)}`), "", names), before = [this.output.files.length, this.leftOut.length];
      const problem = await realpath(item.dir).then((root) => {
        // It was the right one when the export began.
        if (root !== (item.leadsTo ?? resolve(item.dir))) return "link";
        return within(this.root, root) && !MEMORY_FOLDERS.includes(relative(this.root, root).split(sep)[0]!) ? "workspace" : this.memoryFolder(root, "", name);
      }, (error: unknown) => (problemOf(error) === "unreadable" ? "unreadable" : "no_folder"));
      if (problem) leave(name, problem);
      else if (this.output.files.length > before[0]!) copied.add(item);
      // The place of a disk that is not connected can look like this.
      else if (this.leftOut.length === before[1]) leave(name, "empty");
    }
    for (const { id, pages } of this.options.plugins ?? []) {
      const name = freeName(id, "", names), state = `memory-plugins/${id}`;
      const found = await pages?.().catch(() => undefined);
      if (!found) leave(name, "unreachable");
      for (const { path, content } of found ?? []) await this.output.write(this.pagePath(name, path), [content]);
      const problem = await this.memoryFolder(this.root, state, name, true);
      if (problem && problem !== "no_folder") this.leftOut.push({ what: state, reason: problem });
      const data = await readdir(join(this.root, state, "data")).catch((error: unknown) => (problemOf(error) === "missing" ? [] : undefined));
      if (!data || data.length) this.leftOut.push({ what: `${state}/data`, reason: found ? "own_format" : "unreachable" });
    }
    return { pages: this.output.files.slice(before).filter(({ path }) => path.startsWith("memory/") && path.endsWith(".md")).length, copied };
  }

  /** With another name when two differ only in case, which are one file on most Macs and on Windows. */
  private pagePath(memory: string, path: string): string {
    const parts = path.split("/"), name = parts.pop()!, dot = name.lastIndexOf("."), folder = ["memory", memory, ...parts].join("/");
    if (parts.includes("..") || name === "..") throw new Error(`Not a path of a page: ${path}`);
    if (!this.taken.has(folder)) this.taken.set(folder, new Set());
    return `${folder}/${dot > 0 ? freeName(name.slice(0, dot), name.slice(dot), this.taken.get(folder)!) : freeName(name, "", this.taken.get(folder)!)}`;
  }

  /**
   * Copies the visible files of the memory at `at` in `base` while nothing in it changes, or tries again. What Solum keeps beside the pages,
   * proposals and what pages were before, goes to `data`. Answers why there is no copy, when all of it is left out.
   */
  private async memoryFolder(base: string, at: string, name: string, onlyNotes = false): Promise<LeftOut["reason"] | undefined> {
    const places = [`memory/${name}`, `data/memory-history/${name}`], look = () => walk(base, at, onlyNotes, this.root);
    for (let attempt = 1; ; attempt++) {
      const before = await look(), out: LeftOut[] = [];
      if (before.problem) return before.problem;
      for (const path of before.files) {
        const file = await this.copyFile(base, at ? `${at}/${path}` : path, () => (path.startsWith(meta + "/") ? places[1] + path.slice(meta.length) : this.pagePath(name, path)));
        if (typeof file === "string") out.push({ what: `${places[0]}/${path}`, reason: file });
        else if (file.short) out.push({ what: file.path, reason: "short" });
      }
      const after = await look();
      if (after.state === before.state) {
        this.leftOut.push(...before.out.map(({ path, reason }) => ({ what: `${places[0]}/${path}`, reason })), ...out);
        return undefined;
      }
      if (attempt === TRIES && !after.problem) throw told(TransferError, "The memory kept changing while it was copied. Try again in a moment.");
      for (const place of onlyNotes ? places.slice(1) : places) await this.output.takeBack(place);
      // The pages of a plugin are there already.
      if (!onlyNotes) for (const folder of [...this.taken.keys()]) if (folder === places[0] || folder.startsWith(places[0] + "/")) this.taken.delete(folder);
      if (attempt === TRIES) return after.problem;
    }
  }
}

interface Walked { files: string[]; out: { path: string; reason: LeftOut["reason"] }[]; state: string; problem?: "no_folder" | "link" | "unreadable" }

/**
 * The files of the memory at `at` in `base`, from its top. Links are not followed, also not for the folder itself, and of hidden ones only the
 * notes of Solum are taken. The workspace has passwords, so it is not entered when the memory is around it.
 */
async function walk(base: string, at: string, onlyNotes: boolean, workspace: string): Promise<Walked> {
  const files: string[] = [], out: Walked["out"] = [], state: string[] = [];
  /** Answers what was wrong with the folder. */
  const into = async (parent: string): Promise<Walked["problem"]> => {
    const here = [at, parent].filter(Boolean).join("/"), full = join(base, ...here.split("/"));
    let names;
    try {
      const info = await plainInfo(base, here);
      if (!info) return "link";
      if (!info.isDirectory()) return "no_folder";
      state.push(`${parent}\n${info.dev} ${info.ino}`);
      names = await readdir(full, { withFileTypes: true });
    } catch (error) {
      const problem = problemOf(error);
      return problem === "missing" || problem === "folder" ? "no_folder" : problem;
    }
    for (const entry of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = parent + entry.name;
      if (!parent && onlyNotes && entry.name !== meta) continue;
      if (entry.name.startsWith(".") && !(!parent && entry.name === meta)) {
        if (entry.name !== ".DS_Store") out.push({ path, reason: "hidden" });
      } else if (entry.isDirectory()) {
        const problem = join(full, entry.name) === workspace ? "workspace" : await into(path + "/");
        if (problem) out.push({ path, reason: problem });
      } else if (entry.isFile()) {
        const info = await infoOf(join(full, entry.name)).catch(() => undefined);
        files.push(path);
        state.push(`${path}\n${info?.dev} ${info?.ino}\n${info?.size}\n${info?.mtimeNs}`);
      } else out.push({ path, reason: entry.isSymbolicLink() ? "link" : "unreadable" });
    }
    return undefined;
  };
  const problem = await into("");
  return { files, out, state: JSON.stringify([problem, state, out]), ...(problem && { problem }) };
}
