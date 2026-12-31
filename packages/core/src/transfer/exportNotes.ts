import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { mapLinks } from "../memory/links.js";
import { told } from "../texts.js";
import type { MemoryAdapter, OneDbRecord } from "../types.js";
import { replaceFile } from "../replaceFile.js";
import { openPlain } from "../openPlain.js";
import { freeFile, freeName, linkTarget, safeName } from "./names.js";
import { EXPORT_MARK } from "./notes.js";
import { frontText } from "./yaml.js";
import { safeRelativePath, tooMuch, TRANSFER_LIMITS, TransferError, type BundleFile } from "./zip.js";

export interface ExportedNotes {
  files: BundleFile[];
  records: number;
  pages: number;
  /** How many of the records are captures. They stay out: they are what Solum saw, and a file that comes back could not say that. */
  captures: number;
  /** Attachments that are not in it, because they are gone or are folders. */
  leftOut: { record: string; name: string; reason: "missing" | "folder" }[];
}

const OWN = /^(?:title|tags?|status|type|priority|(?:due|start|end)(?:[\s_-]*(?:at|date))?|repeat|solum_id|solum_properties|part_of|attachments)$/i;

/** A record as a note. `readNotes` takes it back as it was. */
function recordText(record: OneDbRecord, body: string, attachments: string[]): string {
  const front: [string, unknown][] = [["title", record.title], ["solum_id", record.id], ["type", record.type], ["status", record.status], ["priority", record.priority]];
  if (record.tags.length) front.push(["tags", record.tags]);
  for (const [key, value] of [["due", record.dueAt], ["start", record.startAt], ["end", record.endAt]] as const) if (value) front.push([key, value]);
  if (record.repeat) front.push(["repeat", record.repeat]);
  if (record.partOf?.length) front.push(["part_of", record.partOf]);
  if (attachments.length) front.push(["attachments", attachments]);
  const properties = Object.entries(record.properties), taken = properties.filter(([key]) => OWN.test(key.trim()) || key !== key.trim() || !key);
  front.push(...properties.filter((entry) => !taken.includes(entry)));
  if (taken.length) front.push(["solum_properties", Object.fromEntries(taken)]);
  return frontText(front) + body;
}

/** The name of the file of each note, without its ending. */
export function noteNames(records: readonly Pick<OneDbRecord, "id" | "title">[]): Map<string, string> {
  const names = new Set<string>();
  return new Map(records.map(({ id, title }) => [id, freeName(safeName(title), "", names)]));
}

/** The whole file of a record, with links to the notes that are in `names`. */
export function noteText(record: OneDbRecord, names: ReadonlyMap<string, string>, attachments: string[]): string {
  const body = mapLinks(record.body, ({ kind, target, text }) => {
    const id = kind === "markdown" && /^solum:\/\/record\/(.+)$/.exec(target)?.[1], other = id && names.get(decodeId(id));
    return other ? `[${text}](${linkTarget(other)}.md)` : undefined;
  });
  return recordText(record, body, attachments);
}

export async function exportNotes(db: OneDb, options: { ids?: string[]; records: boolean; memory?: MemoryAdapter }): Promise<ExportedNotes> {
  const result: ExportedNotes = { files: [], records: 0, pages: 0, captures: 0, leftOut: [] };
  let bytes = 0;
  const add = (path: string, content: Uint8Array) => {
    if ((bytes += content.byteLength) > TRANSFER_LIMITS.bytes || result.files.length >= TRANSFER_LIMITS.files) throw tooMuch();
    result.files.push({ path, bytes: content });
  };
  if (options.records) {
    const { ids } = options;
    const records = db.listRecords({ captures: false, ...(ids && { ids }) }).sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1));
    result.captures = db.countRecords({ type: "capture", ...(ids && { ids }) });
    const stems = noteNames(records);
    for (const record of records) {
      const stem = stems.get(record.id)!, attached: string[] = [], taken = new Set<string>();
      for (const { name, kind, relativePath } of record.attachments) {
        const content = kind === "folder" ? undefined : await contentOf(join(db.workspaceDir, relativePath), TRANSFER_LIMITS.bytes - bytes);
        if (!content) {
          result.leftOut.push({ record: record.title, name, reason: kind === "folder" ? "folder" : "missing" });
          continue;
        }
        const path = `attachments/${stem}/${freeFile(name, taken)}`;
        add(path, content);
        attached.push(path);
      }
      add(`records/${stem}.md`, Buffer.from(noteText(record, stems, attached)));
      result.records++;
    }
  }
  for (const { path, content } of (await options.memory?.exportEntries()) ?? []) {
    add("memory/" + safeRelativePath(path), Buffer.from(content));
    result.pages++;
  }
  add(EXPORT_MARK, Buffer.from(JSON.stringify({ format: 1, records: result.records, pages: result.pages }) + "\n"));
  return result;
}

function decodeId(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** Nothing when the file is gone. Its size is known before it is read. */
async function contentOf(path: string, room: number): Promise<Uint8Array | undefined> {
  const file = await openPlain(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ELOOP" || error.code === "EISDIR") return undefined;
    throw error;
  });
  if (!file) return undefined;
  try {
    const info = await file.stat();
    if (!info.isFile()) return undefined;
    if (info.size > room) throw tooMuch();
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** Writes the files into a new folder. It has all of them, or it is not there. */
export async function writeFolder(target: string, files: BundleFile[]): Promise<void> {
  if (!isAbsolute(target)) throw told(TransferError, "Give the whole path, from the top of the drive.");
  const there = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (there && (!there.isDirectory() || (await readdir(target)).length)) throw told(TransferError, "There is something at {path} already. Choose a new or an empty folder.", { path: target });
  const parent = dirname(target);
  if (!(await lstat(parent).catch(() => undefined))) throw told(TransferError, "There is no folder at {path}.", { path: parent });
  const staging = join(parent, `.${basename(target)}.${randomUUID()}`);
  await mkdir(staging, { mode: 0o700 });
  try {
    for (const file of files) {
      const full = join(staging, ...safeRelativePath(file.path).split("/"));
      await mkdir(dirname(full), { recursive: true, mode: 0o700 });
      await writeFile(full, file.bytes, { flag: "wx", mode: 0o600 });
    }
    // Fails when something came into it meanwhile. On Windows the new folder cannot take the place of an empty one.
    if (there) await rmdir(target);
    await replaceFile(staging, target);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
