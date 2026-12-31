import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdir, open, readdir, readFile, realpath, rm, stat, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_FORMAT, type OneDb } from "../db/oneDb.js";
import { isDiskFull, isPausedForSpace, LAST_ROOM, PAUSE_BELOW, requireRoom, roomOn } from "../db/diskSpace.js";
import { sizeOf } from "../db/storage.js";
import { rememberBackupFolder } from "../db/backupFolderPointer.js";
import { recordingPaths, RECORDINGS_FOLDER, wavHeader } from "../meetings/recordings.js";
import { textOf, told, type SolumText } from "../texts.js";
import type { MemorySystemKind } from "../types.js";
import { replaceFileSync } from "../replaceFile.js";
import { openPlain } from "../openPlain.js";
import { placeOfSource } from "../pluginSource.js";
import { AgeError, collect, decrypt, encrypt, HEADER_LIMIT, lockTo, recipientOf, sizeInside, unlockWithIdentity, type Unlock } from "./age.js";
import { backupKey, encryptionId, isLockedKey, openKey, type BackupKey } from "./encryption.js";
import { CheckedFiles } from "./checked.js";
import { FileCount, type StartProgress } from "./progress.js";
import { noteUnfinished, removeCutOff } from "./cutOff.js";
import { BackupError, StaleBackupError, StoppedBackupError } from "./errors.js";

export { BackupError, StaleBackupError };

export const BACKUP_FORMAT = 1;
/** An older Solum says that this is from a newer version, and leaves it alone. */
const ENCRYPTED_FORMAT = 2;
export const DATABASE = "solum.db";
/** The folders of a workspace that go along whole. Uploads go along by what the database lists. */
export const MEMORY_FOLDERS = ["memory-forest", "llm-wiki", "memory-plugins"];
const UPLOADS = "uploads";
const MANIFEST = "manifest.json";
/** Of an encrypted backup: the key, which the passphrase opens, and the manifest, which the key opens. Its other files have numbers for names. */
const LOCKED_KEY = "key.age", CONTENTS = "contents.age", SEALED_FILE = /^files\/\d{1,9}\.age$/;
/** In the workspace: the database for as long as it takes to encrypt it. SQLite can only copy it into a file. */
const DATABASE_COPY = ".backup-copy-";
const NAME = /^solum-backup-\d{8}-\d{6}(-\d{1,3})?$/;
const TRIES = 3;
/** What is read whole. A key takes some hundred bytes, and a manifest about 200 for each file. More is damage, and would only fill the memory. */
const KEY_LIMIT = 16 * 1024, MANIFEST_LIMIT = 256 * 1024 * 1024;
async function readSmall(path: string, limit: number): Promise<Buffer> {
  if ((await stat(path)).size > limit) throw new Error("Too large.");
  return readFile(path);
}

export interface BackupManifest {
  format: number;
  createdAt: string;
  /** Which workspace it is from. Only a backup of the same one can make room for a newer one. */
  workspaceId: string;
  /** Made by the scheduler. One that the user made is never removed by Solum. */
  scheduled: boolean;
  counts: { records: number; trash: number; chats: number; attachments: number; memoryFiles: number };
  /** Memory folders and plugins outside the workspace. Only where they are is in the backup, not what is in them. */
  outside: { system: MemorySystemKind; dir: string }[];
  /** What was not there to copy: files that the database lists and the disk does not have, and links to other places. */
  leftOut: string[];
  files: { path: string; bytes: number; sha256: string }[];
}
/**
 * `manifest.json` of an encrypted backup: what checking it and making room need when nobody is there to type a passphrase, and
 * nothing of what is in it. The files are the encrypted ones, by their numbers.
 */
interface SealedManifest extends Pick<BackupManifest, "format" | "createdAt" | "workspaceId" | "scheduled" | "files"> {
  encrypted: true;
  /** Nothing was left out. What it was is in the encrypted manifest. */
  complete: boolean;
}
/** The encrypted manifest: a usual one that also says which file is under which number. */
interface SealedContents extends BackupManifest {
  files: (BackupManifest["files"][number] & { stored: string })[];
}
/** With the hash of the manifest as it is on the disk. It holds that of every file, so it stands for the whole backup. */
export type StoredManifest = (BackupManifest & { encrypted?: undefined } | SealedManifest) & { digest: string };
export interface BackupSummary extends Pick<BackupManifest, "format" | "createdAt" | "workspaceId" | "scheduled">, Partial<Pick<BackupManifest, "counts" | "outside" | "leftOut">> {
  name: string;
  bytes: number;
  digest: string;
  /** Only its passphrase shows `counts`, `outside` and `leftOut`, so they are missing. */
  encrypted?: true;
  complete?: boolean;
}
/** Whoever makes a backup knows what is in it, also when it is encrypted. */
export type NewBackup = BackupSummary & Pick<BackupManifest, "counts" | "outside" | "leftOut">;

const isComplete = ({ complete, leftOut }: BackupSummary) => complete ?? !leftOut!.length;

const posix = (path: string) => path.split(sep).join("/");
const exists = async (path: string) => (await lstat(path).catch(() => null)) !== null;

export async function hashFile(path: string, signal?: AbortSignal, read?: (bytes: number) => void): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) {
    hash.update(chunk as Buffer);
    read?.((chunk as Buffer).length);
  }
  return hash.digest("hex");
}

/**
 * What Finder and Explorer leave in a folder that somebody has only looked at, and `._name` beside a file or folder `name`: there
 * macOS keeps what a drive such as exFAT or a network share has no place for. None of it is the user's, and it changes without
 * them, so it is no part of a backup, neither when one is made nor when it is checked.
 */
const isOfSystem = (name: string, beside: (name: string) => boolean) => /^(\.DS_Store|desktop\.ini|Thumbs\.db)$/i.test(name) || (name.startsWith("._") && beside(name.slice(2)));

/** Every regular file under a folder, in a fixed order, and the links, which are not followed. Not what the system has left there. */
async function listFiles(root: string, found?: () => void): Promise<{ files: string[]; links: string[]; state: string }> {
  const files: string[] = [], links: string[] = [], state: string[] = [];
  const walk = async (dir: string) => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1)), names = new Set(entries.map(({ name }) => name));
    for (const entry of entries) {
      if (!entry.isDirectory() && isOfSystem(entry.name, (name) => names.has(name))) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const { size, mtimeMs } = await lstat(path);
        files.push(path);
        found?.();
        state.push(`${path}\n${size}\n${mtimeMs}`);
      } else links.push(path);
    }
  };
  if (await exists(root)) await walk(root);
  return { files, links, state: state.join("\n") };
}

/** Some drives, and folders on Windows, cannot be told to. Anything else that goes wrong here means that it is not written. */
export const cannotFlush = (error: unknown) => ["EINVAL", "ENOTSUP", "ENOSYS", "EPERM", "EACCES", "EISDIR", "EBADF"].includes((error as NodeJS.ErrnoException).code ?? "");

/** Waits until a file or the names in a folder are on the disk, so that a power cut does not take what was called done. */
async function flush(path: string, flags: "r" | "r+" = "r+"): Promise<void> {
  try {
    const handle = await open(path, flags);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!cannotFlush(error)) throw error;
  }
}

export async function copyPrivate(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  await copyFile(from, to);
  await chmod(to, 0o600).catch(() => {});
  await flush(to);
}

/** Writes a stream into a new file that only the user can read, and waits until it is on the disk. Tells what it wrote. */
export async function writePrivate(path: string, source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<{ bytes: number; sha256: string }> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const hash = createHash("sha256"), to = await open(path, "w", 0o600);
  let bytes = 0;
  try {
    for await (const piece of source) {
      // A write can take less than it was given, and then the rest is still to do.
      for (let done = 0; done < piece.byteLength;) {
        const { bytesWritten } = await to.write(piece, done, piece.byteLength - done);
        if (!bytesWritten) throw told(BackupError, "The disk took nothing more of the backup.");
        done += bytesWritten;
      }
      hash.update(piece);
      bytes += piece.byteLength;
    }
    if ((await to.stat()).size !== bytes) throw told(BackupError, "The disk took nothing more of the backup.");
    await to.sync().catch((error: unknown) => { if (!cannotFlush(error)) throw error; });
  } finally {
    await to.close();
  }
  return { bytes, sha256: hash.digest("hex") };
}

/** Where the files of a backup go while it is made. A path is the one in the workspace. */
interface Shelf {
  /** Where the copy of the database is made. */
  database: string;
  put(path: string, source: string | AsyncIterable<Uint8Array>): Promise<void>;
  /** Takes a file or a folder out again. */
  drop(path: string): Promise<void>;
  /** Writes the manifest, and with it the digest. */
  finish(manifest: Omit<BackupManifest, "format" | "files" | "counts"> & { counts: Omit<BackupManifest["counts"], "memoryFiles"> }): Promise<Omit<NewBackup, "name">>;
}

const isMemory = (path: string) => MEMORY_FOLDERS.some((folder) => path.startsWith(`${folder}/`));

/** Files as they are, under their own names. */
function plainShelf(target: string, signal?: AbortSignal): Shelf {
  return {
    database: join(target, DATABASE),
    async put(path, source) {
      if (typeof source === "string") await copyPrivate(source, join(target, path));
      else await writePrivate(join(target, path), source);
    },
    drop: (path) => rm(join(target, path), { recursive: true, force: true }),
    async finish({ counts, ...rest }) {
      const files: BackupManifest["files"] = [];
      for (const path of (await listFiles(target)).files) files.push({ path: posix(relative(target, path)), bytes: (await lstat(path)).size, sha256: await hashFile(path, signal) });
      const manifest: BackupManifest = { format: BACKUP_FORMAT, ...rest, counts: { ...counts, memoryFiles: files.filter(({ path }) => isMemory(path)).length }, files };
      const text = JSON.stringify(manifest, null, 2) + "\n";
      await writeFile(join(target, MANIFEST), text, { mode: 0o600 });
      await Promise.all([flush(join(target, DATABASE)), flush(join(target, MANIFEST))]);
      return { ...summary("", { ...manifest, digest: digestOf(text) }), counts: manifest.counts, leftOut: rest.leftOut, outside: rest.outside };
    },
  };
}

/**
 * Every file on its own, encrypted on the way. One archive would hide how many there are and how big, but one bad spot in it
 * would take everything after it, some drives take no file of 4 GB, and it would need a reader for archives of others.
 */
function sealedShelf(target: string, database: string, { recipient, locked }: BackupKey, signal?: AbortSignal): Shelf {
  const put = new Map<string, { file: SealedContents["files"][number]; sealed: BackupManifest["files"][number] }>();
  let count = 0;
  const lock = async (stored: string, source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) => ({ path: stored, ...await writePrivate(join(target, stored), encrypt(source, lockTo(recipient))) });
  return {
    database,
    async put(path, source) {
      const hash = createHash("sha256"), stored = `files/${++count}.age`;
      let bytes = 0;
      const sealed = await lock(stored, (async function* () {
        for await (const piece of typeof source === "string" ? createReadStream(source, { signal }) as AsyncIterable<Buffer> : source) {
          hash.update(piece);
          bytes += piece.byteLength;
          yield piece;
        }
      })());
      put.set(path, { file: { path, bytes, sha256: hash.digest("hex"), stored }, sealed });
    },
    async drop(path) {
      for (const [known, { sealed }] of put) {
        if (known !== path && !known.startsWith(`${path}/`)) continue;
        await rm(join(target, sealed.path), { force: true });
        put.delete(known);
      }
    },
    async finish({ counts, ...rest }) {
      const all = [...put.values()];
      const contents: SealedContents = {
        format: BACKUP_FORMAT, ...rest, counts: { ...counts, memoryFiles: all.filter(({ file }) => isMemory(file.path)).length }, files: all.map(({ file }) => file),
      };
      const key = { path: LOCKED_KEY, ...await writePrivate(join(target, LOCKED_KEY), [Buffer.from(locked, "base64")]) };
      const { createdAt, workspaceId, scheduled, leftOut, outside } = rest;
      const manifest: SealedManifest = {
        format: ENCRYPTED_FORMAT, encrypted: true, createdAt, workspaceId, scheduled, complete: !leftOut.length,
        files: [key, await lock(CONTENTS, [Buffer.from(JSON.stringify(contents, null, 2) + "\n")]), ...all.map(({ sealed }) => sealed)],
      };
      const text = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
      const { sha256 } = await writePrivate(join(target, MANIFEST), [text]);
      return { ...summary("", { ...manifest, digest: sha256 }), counts: contents.counts, leftOut, outside };
    },
  };
}

/**
 * The sound of a recording that is being made or was interrupted, as far as this copy of the database knows it. It only grows, so its
 * beginning is the same in the file of now, also when that has become an attachment since. Tells whether all of it was there.
 */
async function copyRecording(sqlite: DatabaseSync, workspaceDir: string, shelf: Shelf): Promise<string | undefined> {
  const row = sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'recordings'").get() && sqlite.prepare("SELECT attachment_id AS id, bytes FROM recordings").get() as { id: string; bytes: number } | undefined;
  if (!row?.bytes) return undefined;
  const { live, kept } = recordingPaths(row.id), empty = wavHeader(0).length;
  for (const path of [live, kept]) {
    const from = await openPlain(join(workspaceDir, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ELOOP") throw error;
    });
    if (!from) continue;
    try {
      const bytes = Math.max(0, Math.min(row.bytes, (await from.stat()).size - empty)), read = { bytes: 0 };
      await shelf.put(live, soundOf(from, bytes, empty, read));
      return read.bytes < row.bytes ? live : undefined;
    } finally {
      await from.close();
    }
  }
  return live;
}

/** So many bytes of sound with a header of their own. Counts what was there. */
async function* soundOf(from: FileHandle, bytes: number, start: number, read: { bytes: number }): AsyncGenerator<Buffer> {
  yield wavHeader(bytes);
  while (read.bytes < bytes) {
    // A new one each time, because who takes it may still hold the one before.
    const piece = Buffer.alloc(Math.min(1024 * 1024, bytes - read.bytes));
    const { bytesRead } = await from.read(piece, 0, piece.length, start + read.bytes);
    if (!bytesRead) return;
    read.bytes += bytesRead;
    yield piece.subarray(0, bytesRead);
  }
}

/** The files that a database lists for its attachments, also of records in the trash. */
export function attachmentPaths(sqlite: DatabaseSync): string[] {
  return sqlite.prepare(
    `SELECT relative_path AS path FROM attachments
     UNION SELECT json_extract(a.value, '$.relative_path') FROM trash, json_each(trash.attachments) a ORDER BY path`,
  ).all().map((row) => row.path as string);
}

function workspaceId(db: OneDb): string {
  const known = db.getSetting<string>("workspace.id");
  if (known) return known;
  const id = randomUUID();
  db.setSetting("workspace.id", id);
  return id;
}

/**
 * The real path of the folder for backups. `make` creates it, but never the folder that it is in: when that is missing, it is
 * most likely a disk that is not connected, and the backup would end up on this one.
 */
export async function backupFolder(workspaceDir: string, folder: string, make = false): Promise<string> {
  if (!folder) throw told(BackupError, "Choose a folder for backups first.");
  if (!isAbsolute(folder)) throw told(BackupError, "The folder for backups must be a whole path, from the top of the disk.");
  try {
    if (make && !await exists(folder)) await mkdir(folder, { mode: 0o700 });
    if (!(await stat(folder)).isDirectory()) throw told(BackupError, "The folder for backups is a file. Choose another one.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error instanceof BackupError ? error : told(BackupError, "The folder for backups cannot be used: {reason}", { reason: (error as Error).message });
    throw told(BackupError, "The folder for backups is not there. If it is on another disk, connect that first.");
  }
  const [real, workspace] = await Promise.all([realpath(folder), realpath(workspaceDir)]);
  const inside = relative(workspace, real);
  // A backup in the workspace goes away with it, and would be part of the next one.
  if (!inside || (!inside.startsWith("..") && !isAbsolute(inside))) throw told(BackupError, "The folder for backups must be outside the workspace.");
  // Keep the resolved path beside the workspace so a damaged database can still find its backups (#240).
  rememberBackupFolder(workspaceDir, real);
  return real;
}

/** What a copy of the workspace takes: the files with everything in these folders of memories, and the database without what is empty in it. */
export async function workspaceBytes({ sqlite }: Pick<OneDb, "sqlite">, memories: readonly string[]): Promise<{ files: number; database: number }> {
  const number = (sql: string) => Number(Object.values(sqlite.prepare(sql).get()!)[0]);
  const has = (table: string) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table) !== undefined;
  const files = number("SELECT COALESCE(SUM(size_bytes), 0) FROM attachments") + (has("trash") ? number("SELECT COALESCE(SUM(json_extract(a.value, '$.size_bytes')), 0) FROM trash, json_each(trash.attachments) a") : 0)
    + (has("recordings") ? number("SELECT COALESCE(SUM(bytes), 0) FROM recordings") : 0);
  const memory = await Promise.all(memories.map(sizeOf));
  return { files: files + memory.reduce((sum, bytes) => sum + bytes, 0), database: (number("PRAGMA page_count") - number("PRAGMA freelist_count")) * number("PRAGMA page_size") };
}

/** A copy of the database as it is at one moment, and the files that belong to exactly that copy. */
async function copyDatabase(db: OneDb, shelf: Shelf, before: () => void): Promise<{ counts: Omit<BackupManifest["counts"], "memoryFiles">; missing: string[] }> {
  for (let attempt = 1; ; attempt++) {
    await rm(shelf.database, { force: true });
    for (const folder of [UPLOADS, RECORDINGS_FOLDER]) await shelf.drop(folder);
    // SQLite writes into an empty file too, and this one has its rights from the first byte on.
    await writeFile(shelf.database, "", { mode: 0o600, flag: "wx" });
    // Words of deleted records may still wait in the search index, and nothing takes them out of a backup. One that cannot be done, such as on a full disk, is no reason to go without a backup.
    await db.finishScrub().catch((error: Error) => console.error(`Deleted data could not be scrubbed from the database yet: ${error.message}`));
    before();
    db.sqlite.prepare("VACUUM INTO ?").run(shelf.database);
    const copy = new DatabaseSync(shelf.database, { readOnly: true });
    try {
      const paths = attachmentPaths(copy);
      const missing: string[] = [];
      for (const path of paths) {
        if (!posix(path).startsWith(`${UPLOADS}/`) || path.includes("..")) { missing.push(path); continue; }
        try {
          // A link leads to somewhere else, like the ones in memory folders.
          if (!(await lstat(join(db.workspaceDir, path))).isFile()) { missing.push(path); continue; }
          await shelf.put(posix(path), join(db.workspaceDir, path));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          missing.push(path);
        }
      }
      const cut = await copyRecording(copy, db.workspaceDir, shelf);
      // It ended while this looked for it, or its sound is not whole.
      if (cut && !db.sqlite.prepare("SELECT 1 FROM recordings").get() && attempt < TRIES) continue;
      // A file that went away since the copy was made belongs to something that the user has deleted for good. Another copy leaves both out.
      const now = missing.length ? new Set(attachmentPaths(db.sqlite)) : new Set<string>();
      if (missing.some((path) => !now.has(path)) && attempt < TRIES) continue;
      const count = (sql: string) => copy.prepare(sql).get()!.n as number;
      const has = (table: string) => copy.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table) !== undefined;
      return {
        missing: cut ? [...missing, cut] : missing,
        counts: {
          records: count("SELECT COUNT(*) AS n FROM records"), trash: count("SELECT COUNT(*) AS n FROM trash"),
          chats: has("conversations") ? count("SELECT COUNT(*) AS n FROM conversations") : 0, attachments: paths.length - missing.length,
        },
      };
    } finally {
      copy.close();
    }
  }
}

/** Copies a folder while nothing in it changes, or tries again. */
async function copySteady(from: string, name: string, shelf: Shelf): Promise<string[]> {
  for (let attempt = 1; ; attempt++) {
    await shelf.drop(name);
    const before = await listFiles(from);
    let gone = false;
    for (const file of before.files) {
      await shelf.put(`${name}/${posix(relative(from, file))}`, file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        gone = true;
      });
    }
    if (!gone && (await listFiles(from)).state === before.state) return before.links;
    if (attempt === TRIES) throw told(BackupError, "The memory kept changing while it was copied. Try again in a moment.");
  }
}

export const stamp = (now: Date) => {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
};

const stoppedBackup = () => told(StoppedBackupError, "Solum was stopped while this backup was made, so it was thrown away.");

/** The user has changed how backups are encrypted while this one was made. */
class OtherKeyError extends BackupError {}

/**
 * Makes a backup in a folder of the user's. It gets its name only when it is complete, so one that was interrupted is never
 * taken for a backup. Passwords of connected messengers stay out of it. With `seen`, it is encrypted as the user saw it, or not
 * made: a wish to back up is no yes to a plain backup, or to another passphrase. When it is not `wanted` any more, it is thrown away. `signal`
 * ends it at once, and also throws it away. What an earlier one has left when it was cut off goes first, so that its space is free.
 */
export async function createBackup(...of: Parameters<typeof tryBackup>): Promise<NewBackup> {
  const [db] = of;
  making.set(db, (making.get(db) ?? 0) + 1);
  try {
    return await tryBackup(...of);
  } finally {
    making.set(db, making.get(db)! - 1);
  }
}
const making = new WeakMap<OneDb, number>();
/** Whether this process makes a backup of the workspace now, by a press or by the schedule. */
export const isBackingUp = (db: OneDb) => (making.get(db) ?? 0) > 0;

async function tryBackup(db: OneDb, folder: string, { scheduled = false, now = new Date(), seen = undefined as string | null | undefined, wanted = (): boolean => true, signal = undefined as AbortSignal | undefined, read = roomOn } = {}): Promise<NewBackup> {
  await removeCutOff(db);
  for (let attempt = 1; ; attempt++) {
    try {
      return await makeBackup(db, folder, scheduled, now, seen, wanted, signal, read);
    } catch (error) {
      if (!(error instanceof OtherKeyError) || attempt === TRIES) throw error;
    }
  }
}

async function makeBackup(db: OneDb, folder: string, scheduled: boolean, now: Date, seen: string | null | undefined, wanted: () => boolean, signal?: AbortSignal, read = roomOn): Promise<NewBackup> {
  const root = await backupFolder(db.workspaceDir, folder, !scheduled);
  const base = `solum-backup-${stamp(now)}`;
  let name = base;
  for (let n = 2; await exists(join(root, name)); n++) name = `${base}-${n}`;
  const { files, database } = await workspaceBytes(db, MEMORY_FOLDERS.map((folder) => join(db.workspaceDir, folder))), paused = isPausedForSpace(db);
  // To be encrypted, the database is first copied inside the workspace. One by the schedule leaves so much that nothing has to stop for it.
  await requireRoom([{ dir: root, bytes: files + database }, ...(backupKey(db) ? [{ dir: db.workspaceDir, bytes: database }] : [])], { keep: scheduled && !paused ? PAUSE_BELOW : LAST_ROOM, read, Kind: BackupError });
  const target = join(root, `.${name}-${randomUUID().slice(0, 8)}.partial`), copy = join(db.workspaceDir, `${DATABASE_COPY}${randomUUID()}.db`);
  const end = noteUnfinished(db, target);
  let gone = false;
  try {
    await mkdir(target, { mode: 0o700 });
    // Everything until here has waited, so what the user saw is held against the very setting that decides. The next try does the same.
    const key = backupKey(db), of = encryptionId(db);
    if (seen !== undefined && of !== seen) throw told(StaleBackupError, "The encryption of backups has changed since you looked at it. Nothing was done. Look at it again.");
    const to = key ? sealedShelf(target, copy, key, signal) : plainShelf(target, signal);
    // Right before each file, so that nothing more goes there without encryption once the user has turned it on.
    const same = () => {
      if (signal?.aborted) throw stoppedBackup();
      if (!wanted()) throw told(BackupError, "The job was switched off while this backup was made, so it was thrown away.");
      if (scheduled && !paused && isPausedForSpace(db)) throw told(BackupError, "The disk became almost full while this backup was made, so it was thrown away.");
      if (encryptionId(db) !== of) throw told(OtherKeyError, "The encryption of backups was changed while this one was made, so it was thrown away. Try again.");
    };
    const shelf: Shelf = { ...to, put: async (path, source) => { same(); await to.put(path, source); } };
    const id = workspaceId(db);
    const { counts, missing } = await copyDatabase(db, shelf, same);
    if (key) {
      // Nobody can look at it later without the passphrase.
      requireSound(copy, "The copy of the database is not sound, so no backup was made.");
      await shelf.put(DATABASE, copy);
      await rm(copy);
    }
    const leftOut = [...missing];
    for (const name of MEMORY_FOLDERS) {
      const links = await copySteady(join(db.workspaceDir, name), name, shelf);
      leftOut.push(...links.map((path) => posix(relative(db.workspaceDir, path))));
    }
    const made = await shelf.finish({ createdAt: now.toISOString(), workspaceId: id, scheduled, counts, outside: outside(db), leftOut });
    // Nothing can come between these two.
    same();
    replaceFileSync(target, join(root, name));
    gone = true;
    await flush(root, "r");
    return { ...made, name };
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    gone = true;
    throw signal?.aborted ? stoppedBackup() : isDiskFull(error) ? told(BackupError, "The disk was full, so this backup was thrown away. Make room, and try again.") : error;
  } finally {
    end(gone);
    await rm(copy, { force: true });
  }
}

/** What a stop in the middle of an encrypted backup left in the workspace. Nothing may be making one. */
export async function clearDatabaseCopy(workspaceDir: string): Promise<void> {
  for (const name of await readdir(workspaceDir)) if (name.startsWith(DATABASE_COPY)) await rm(join(workspaceDir, name), { force: true });
}

/** The settings that say where memory outside the workspace is. solumd writes them. */
export const CONNECTED_DIRS_KEY = "memory.connectedDirs";
export const PLUGIN_DIRS_KEY = "memory.plugins";

function outside(db: OneDb): BackupManifest["outside"] {
  const dirs = (key: string) => Object.entries(db.getSetting<Record<string, string>>(key) ?? {}).map(([id, source]) => [id, placeOfSource(source)] as const);
  return [
    ...dirs(CONNECTED_DIRS_KEY).map(([system, dir]) => ({ system: system as MemorySystemKind, dir })),
    ...dirs(PLUGIN_DIRS_KEY).map(([id, dir]) => ({ system: `custom:${id}` as const, dir })),
  ];
}

const digestOf = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

export function summary(name: string, { files, ...rest }: StoredManifest): BackupSummary {
  return { name, bytes: files.reduce((sum, file) => sum + file.bytes, 0), ...rest };
}

/** A path that stays below the folder that it starts in. */
const isPlain = (path: string) => !path.includes("\0") && path.split("/").every((part) => part && part !== "." && part !== "..");

const badManifest = () => told(BackupError, "This backup is damaged: its manifest does not make sense.");

function requireManifest(manifest: Omit<BackupManifest, "counts" | "outside" | "leftOut">, known: (path: string) => boolean, needed: string[]): void {
  const valid = Array.isArray(manifest.files) && manifest.files.every((file) => typeof file?.path === "string" && known(file.path) && Number.isSafeInteger(file.bytes) && /^[0-9a-f]{64}$/.test(file.sha256))
    && needed.every((path) => manifest.files.some((file) => file.path === path)) && typeof manifest.workspaceId === "string" && !Number.isNaN(Date.parse(manifest.createdAt));
  if (!valid) throw badManifest();
}

function requireContents(manifest: BackupManifest): void {
  // Only on Windows can these two lead out of the folder. Elsewhere they are a part of a name: Finder writes a slash as a colon, as in "10:12 notes.md".
  const odd = process.platform === "win32" && Array.isArray(manifest.files) ? manifest.files.find((file) => typeof file?.path === "string" && /[\\:]/.test(file.path)) : undefined;
  if (odd) throw told(BackupError, "Windows cannot hold a file with this name, so this backup can be restored only on a Mac or on Linux: {path}", { path: odd.path });
  requireManifest(manifest, (path) => isPlain(path) && (path === DATABASE || [UPLOADS, RECORDINGS_FOLDER, ...MEMORY_FOLDERS].some((folder) => path.startsWith(`${folder}/`))), [DATABASE]);
  if (typeof manifest.counts !== "object" || !Array.isArray(manifest.outside) || !Array.isArray(manifest.leftOut)) throw badManifest();
}

/** Backups from before these were left out list them. They can be used without. */
function withoutSystemFiles(files: BackupManifest["files"]): BackupManifest["files"] {
  const paths = files.map(({ path }) => path), there = new Set(paths.flatMap((path) => path.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/"))));
  return files.filter(({ path }) => {
    const at = path.lastIndexOf("/") + 1;
    return !isOfSystem(path.slice(at), (name) => there.has(path.slice(0, at) + name));
  });
}

export async function readManifest(dir: string): Promise<StoredManifest> {
  let manifest: StoredManifest, digest: string;
  try {
    const text = (await readSmall(join(dir, MANIFEST), MANIFEST_LIMIT)).toString("utf8");
    digest = digestOf(text);
    manifest = JSON.parse(text) as StoredManifest;
  } catch {
    throw told(BackupError, "This backup is damaged: its manifest cannot be read.");
  }
  if (typeof manifest?.format !== "number") throw told(BackupError, "This backup is damaged: its manifest cannot be read.");
  if (manifest.format > (manifest.encrypted ? ENCRYPTED_FORMAT : BACKUP_FORMAT)) throw told(BackupError, "This backup is from a newer version of Solum. Update Solum to use it.");
  if (manifest.encrypted) {
    requireManifest(manifest, (path) => path === LOCKED_KEY || path === CONTENTS || SEALED_FILE.test(path), [LOCKED_KEY, CONTENTS]);
    // What the encrypted manifest cannot agree with, whatever is in it. It always has the database, and the moment in this one form.
    if (typeof manifest.complete !== "boolean" || typeof manifest.scheduled !== "boolean" || manifest.files.length < 3 || new Date(manifest.createdAt).toISOString() !== manifest.createdAt) throw badManifest();
  } else {
    if (Array.isArray(manifest.files) && manifest.files.every((file) => typeof file?.path === "string")) manifest.files = withoutSystemFiles(manifest.files);
    requireContents(manifest);
  }
  return { ...manifest, digest };
}

/** An encrypted backup that its passphrase has opened. The key is only in here, and goes with it. */
export interface OpenedBackup {
  contents: BackupManifest;
  recipient: string;
  /** Decrypts all of it into a folder, as a plain backup, and tells the digest of that. Whatever is not as it was is refused. */
  unpack(to: string): Promise<string>;
}

/**
 * Opens an encrypted backup, or tells that this is another passphrase. For that it reads only the key and the manifest, so a wrong
 * one is found before gigabytes are read. Both are held against the digest, so that damage is not taken for a wrong passphrase.
 */
export async function openBackup(dir: string, digest: string, passphrase: string): Promise<OpenedBackup> {
  const manifest = await readManifest(dir);
  if (!manifest.encrypted || manifest.digest !== digest) throw badManifest();
  const { key, sealed } = await readLocks(dir, manifest);
  let identity: string, unlock: Unlock, contents: SealedContents;
  try {
    identity = await openKey(key, passphrase);
    unlock = unlockWithIdentity(identity);
  } catch (error) {
    throw error instanceof AgeError ? notAsItWas(LOCKED_KEY) : error;
  }
  try {
    contents = JSON.parse((await collect(decrypt([sealed], unlock))).toString("utf8")) as SealedContents;
  } catch {
    throw notAsItWas(CONTENTS);
  }
  if (contents?.format !== BACKUP_FORMAT) throw badManifest();
  requireContents(contents);
  // What anyone can read has to be what only the key can tell, or somebody has changed it.
  const same = (["createdAt", "workspaceId", "scheduled"] as const).every((name) => contents[name] === manifest[name]) && manifest.complete === !contents.leftOut.length;
  const stored = new Set(contents.files.map((file) => file.stored));
  if (!same || stored.size !== contents.files.length || manifest.files.length !== stored.size + 2 || !contents.files.every((file) => SEALED_FILE.test(file.stored)) || !manifest.files.every(({ path }) => path === LOCKED_KEY || path === CONTENTS || stored.has(path))) throw badManifest();
  const plain: BackupManifest = { ...contents, files: contents.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })) };
  return {
    contents: plain,
    recipient: recipientOf(identity),
    async unpack(to) {
      for (const { path, bytes, sha256, stored } of contents.files) {
        try {
          const wrote = await writePrivate(join(to, path), decrypt(createReadStream(join(dir, stored)) as AsyncIterable<Buffer>, unlock));
          if (wrote.bytes !== bytes || wrote.sha256 !== sha256) throw notAsItWas(stored);
        } catch (error) {
          throw error instanceof AgeError ? notAsItWas(stored) : error;
        }
      }
      return (await writePrivate(join(to, MANIFEST), [Buffer.from(JSON.stringify(plain, null, 2) + "\n")])).sha256;
    },
  };
}

export function backupPath(root: string, name: string): string {
  if (!NAME.test(name)) throw told(BackupError, "There is no such backup.");
  return join(root, name);
}

const notAsItWas = (path: string) => told(BackupError, "This backup is damaged: {path} is not what it was.", { path });

const notSealed = (path: string) => told(BackupError, "This backup cannot be opened: {path} is not a file that Solum has encrypted.", { path });

/** That the key of a backup could open it, by its start and its size. */
function requireSealed(path: string, start: Buffer, size: number): number {
  try {
    return sizeInside(start, size, "X25519");
  } catch (error) {
    throw error instanceof AgeError ? notSealed(path) : error;
  }
}

/**
 * The two files that everything else needs, whole, as they were made, and in a form that a passphrase and a key can open. Opening a
 * backup and checking it both read them only here, so a check, and with it making room, never takes what a restore would refuse.
 */
async function readLocks(dir: string, { files }: SealedManifest): Promise<{ key: Buffer; sealed: Buffer }> {
  const load = async (path: string, limit: number) => {
    const bytes = await readSmall(join(dir, path), limit).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw told(BackupError, "This backup is damaged: {path} is missing.", { path });
      throw error.code ? error : notSealed(path);
    });
    if (digestOf(bytes) !== files.find((file) => file.path === path)!.sha256) throw notAsItWas(path);
    return bytes;
  };
  const key = await load(LOCKED_KEY, KEY_LIMIT);
  if (!isLockedKey(key)) throw notSealed(LOCKED_KEY);
  const sealed = await load(CONTENTS, MANIFEST_LIMIT);
  if (!requireSealed(CONTENTS, sealed, sealed.length)) throw notSealed(CONTENTS);
  return { key, sealed };
}

function requireSound(database: string, key: SolumText["key"]): void {
  const copy = new DatabaseSync(database, { readOnly: true });
  try {
    if (Object.values(copy.prepare("PRAGMA quick_check").get()!)[0] !== "ok") throw told(BackupError, key);
    if (Number(Object.values(copy.prepare("PRAGMA user_version").get()!)[0]) > DATA_FORMAT) throw told(BackupError, "This backup is from a newer version of Solum. Update Solum to use it.");
  } finally {
    copy.close();
  }
}

/** Stands for the check of the database that SQLite makes. No file has a name with nothing before the slash. */
const SOUND = "/sound";

/**
 * Solum gives every file a name of its own right below these folders. The database of a backup that somebody else has made or changed
 * could name any other file of the user, and Solum would then send it with a chat, export it, or remove it with its record.
 */
function requireOwnFiles(database: string): void {
  const copy = new DatabaseSync(database, { readOnly: true });
  try {
    const has = (table: string) => copy.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;
    const own = (path: unknown) => typeof path === "string" && isPlain(path) && path.split("/").length === 2 && path.startsWith(`${UPLOADS}/`) && !(process.platform === "win32" && /[\\:]/.test(path));
    const recorded = !has("recordings") ? [] : copy.prepare("SELECT attachment_id AS id FROM recordings").all().map(({ id }) => `${UPLOADS}/${id as string}`);
    const removed = !has("deleted_files") ? [] : copy.prepare("SELECT relative_path AS path FROM deleted_files").all().map(({ path }) => path);
    const other = [...attachmentPaths(copy), ...recorded, ...removed].find((path) => !own(path));
    if (other !== undefined) throw told(BackupError, "This backup was changed: {path} does not belong to it.", { path: String(other) });
  } finally {
    copy.close();
  }
}

/**
 * Checks that every file is there and as it was, that nothing was added, and that the database is sound. Changes nothing. Of an
 * encrypted backup it checks the encrypted files, and needs no passphrase. It refuses all that a restore refuses before the passphrase
 * matters. Only the passphrase shows whether what is in them is right. With `keep`, which is for the copy of a restore, a file that was
 * checked before and has not changed since is not read again.
 */
export async function verifyFolder(dir: string, { tell, keep }: { tell?: (progress: Omit<StartProgress, "step">) => void; keep?: { file: string; copy: string } } = {}): Promise<StoredManifest> {
  // Reading the lists themselves takes seconds with hundreds of thousands of files.
  tell?.({ quiet: 120 });
  const manifest = await readManifest(dir);
  const checked = keep && !manifest.encrypted ? new CheckedFiles(keep.file, keep.copy, manifest.digest) : undefined;
  const count = tell && new FileCount(manifest.files, tell);
  const { files, links } = await listFiles(dir, count && (() => count.found()));
  const found = new Set(files.map((path) => posix(relative(dir, path))));
  found.delete(MANIFEST);
  for (const { path, bytes, sha256 } of manifest.files) {
    if (!found.delete(path)) throw told(BackupError, "This backup is damaged: {path} is missing.", { path });
    const at = join(dir, path), now = await lstat(at, { bigint: true }), since = Date.now();
    if (Number(now.size) !== bytes) throw notAsItWas(path);
    if (!checked?.has(path, sha256, now)) {
      if (await hashFile(at, undefined, count && ((read) => count.bytes(read))) !== sha256) throw notAsItWas(path);
      checked?.add(path, sha256, at, now, since);
    } else count?.bytes(bytes);
    count?.file();
    if (manifest.encrypted && SEALED_FILE.test(path)) requireSealed(path, await collect(createReadStream(join(dir, path), { end: HEADER_LIMIT - 1 }) as AsyncIterable<Buffer>), bytes);
  }
  const extra = [...found, ...links.map((path) => posix(relative(dir, path)))];
  if (extra.length) throw told(BackupError, "This backup was changed: {path} does not belong to it.", { path: extra[0]! });
  if (manifest.encrypted) await readLocks(dir, manifest);
  else {
    const at = join(dir, DATABASE), now = await lstat(at, { bigint: true }), since = Date.now();
    const { sha256 } = manifest.files.find(({ path }) => path === DATABASE)!;
    if (!checked?.has(SOUND, sha256, now)) {
      checked?.write();
      count?.quiet(Number(now.size));
      requireSound(at, "This backup is damaged: its database is not sound.");
      checked?.add(SOUND, sha256, at, now, since);
    }
    // Always, because it costs little and the copy may have been prepared by an older version.
    requireOwnFiles(at);
  }
  checked?.write();
  return manifest;
}

export async function verifyBackup(db: Pick<OneDb, "workspaceDir">, folder: string, name: string): Promise<BackupSummary> {
  return summary(name, await verifyFolder(backupPath(await backupFolder(db.workspaceDir, folder), name)));
}

/** Newest first. One whose manifest cannot be read is listed with what is wrong. */
export async function listBackups(db: Pick<OneDb, "workspaceDir">, folder: string): Promise<(BackupSummary | { name: string; problem: string; text?: SolumText })[]> {
  const root = await backupFolder(db.workspaceDir, folder);
  const names = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && NAME.test(entry.name)).map((entry) => entry.name);
  return Promise.all(names.sort().reverse().map(async (name) => {
    try {
      return summary(name, await readManifest(join(root, name)));
    } catch (error) {
      if (!(error instanceof BackupError)) throw error;
      return { name, problem: error.message, text: textOf(error) };
    }
  }));
}

/**
 * Makes room for newer scheduled backups of this workspace. The newest ones stay, and always one that has just been checked and is
 * complete, however old it is. One that turns out to be damaged does not count, and it stays: a part of it may still be of use.
 * An encrypted one counts by its encrypted files, because the passphrase is not here. So do the user's own and those of other workspaces.
 */
export async function removeOldBackups(db: OneDb, folder: string, keep: number): Promise<{ removed: number; damaged: number }> {
  if (!Number.isInteger(keep) || keep < 1) throw new TypeError("At least one backup must be kept.");
  const root = await backupFolder(db.workspaceDir, folder);
  const id = workspaceId(db), tomorrow = Date.now() + 86_400_000;
  // One from a day that is not here yet was made while the clock was wrong. As the newest, it would push out every new one until then.
  const isLater = ({ createdAt }: BackupSummary) => Number(Date.parse(createdAt) > tomorrow);
  const mine = (await listBackups(db, folder))
    .filter((item): item is BackupSummary => !("problem" in item) && item.scheduled && item.workspaceId === id)
    // By the moment and not by the name, which has the time of the clock on the wall.
    .sort((a, b) => isLater(a) - isLater(b) || Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.name < b.name ? 1 : -1));
  // Any reason why it cannot be read is one to keep it.
  const isGood = (item: BackupSummary) => verifyFolder(join(root, item.name)).then((found) => found.digest === item.digest, () => false);
  const old: { item: BackupSummary; checked: boolean }[] = [];
  let kept = 0, removed = 0, damaged = 0, safe = false;
  for (const item of mine) {
    // Checking reads every byte. After the first good one, only those that are about to go are checked.
    const checked = !safe;
    if (checked && !await isGood(item)) { damaged++; continue; }
    const first = checked && isComplete(item);
    if (first) safe = true;
    if (kept < keep) kept++;
    else if (!first) old.push({ item, checked });
  }
  for (const { item, checked } of old) {
    if (!checked && !await isGood(item)) { damaged++; continue; }
    await rm(join(root, item.name), { recursive: true, force: true });
    removed++;
  }
  return { removed, damaged };
}
