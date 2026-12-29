import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { recordingPaths, RECORDINGS_FOLDER, wavHeader } from "../meetings/recordings.js";
import { textOf, told, type SolumText } from "../texts.js";
import type { MemorySystemKind } from "../types.js";

export const BACKUP_FORMAT = 1;
export const DATABASE = "solum.db";
/** The folders of a workspace that go along whole. Uploads go along by what the database lists. */
export const MEMORY_FOLDERS = ["memory-forest", "llm-wiki", "memory-plugins"];
const UPLOADS = "uploads";
const MANIFEST = "manifest.json";
const NAME = /^solum-backup-\d{8}-\d{6}(-\d{1,3})?$/;
const TRIES = 3;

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
/** With the hash of the manifest as it is on the disk. It holds that of every file, so it stands for the whole backup. */
export type StoredManifest = BackupManifest & { digest: string };
export type BackupSummary = Omit<StoredManifest, "files"> & { name: string; bytes: number };

/** The user can do something about it, so the message goes to them. */
export class BackupError extends Error {}

/** What the user has decided about is something else by now. They have to look at it again. */
export class StaleBackupError extends BackupError {}

const posix = (path: string) => path.split(sep).join("/");
const exists = async (path: string) => (await lstat(path).catch(() => null)) !== null;

export async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Every regular file under a folder, in a fixed order, and the links, which are not followed. */
async function listFiles(root: string): Promise<{ files: string[]; links: string[]; state: string }> {
  const files: string[] = [], links: string[] = [], state: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const { size, mtimeMs } = await lstat(path);
        files.push(path);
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

/**
 * The sound of a recording that is being made or was interrupted, as far as this copy of the database knows it. It only grows, so its
 * beginning is the same in the file of now, also when that has become an attachment since. Tells whether all of it was there.
 */
async function copyRecording(sqlite: DatabaseSync, workspaceDir: string, target: string): Promise<string | undefined> {
  const row = sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'recordings'").get() && sqlite.prepare("SELECT attachment_id AS id, bytes FROM recordings").get() as { id: string; bytes: number } | undefined;
  if (!row?.bytes) return undefined;
  const { live, kept } = recordingPaths(row.id), empty = wavHeader(0).length;
  for (const path of [live, kept]) {
    const from = await open(join(workspaceDir, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ELOOP") throw error;
    });
    if (!from) continue;
    try {
      const bytes = Math.max(0, Math.min(row.bytes, (await from.stat()).size - empty));
      await mkdir(join(target, RECORDINGS_FOLDER), { recursive: true, mode: 0o700 });
      const to = await open(join(target, live), "w", 0o600);
      try {
        // A write can take less than it was given, and then the rest is still to do.
        const write = async (piece: Uint8Array) => {
          for (let done = 0; done < piece.byteLength;) {
            const { bytesWritten } = await to.write(piece, done, piece.byteLength - done);
            if (!bytesWritten) throw told(BackupError, "The disk took nothing more of the backup.");
            done += bytesWritten;
          }
        };
        await write(wavHeader(bytes));
        const piece = Buffer.alloc(1024 * 1024);
        for (let done = 0; done < bytes;) {
          const { bytesRead } = await from.read(piece, 0, Math.min(piece.length, bytes - done), empty + done);
          if (!bytesRead) return live;
          await write(piece.subarray(0, bytesRead));
          done += bytesRead;
        }
        if ((await to.stat()).size !== empty + bytes) throw told(BackupError, "The disk took nothing more of the backup.");
        await to.sync();
      } finally {
        await to.close();
      }
      return bytes < row.bytes ? live : undefined;
    } finally {
      await from.close();
    }
  }
  return live;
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
  return real;
}

/** A copy of the database as it is at one moment, and the files that belong to exactly that copy. */
async function copyDatabase(db: OneDb, target: string): Promise<{ counts: Omit<BackupManifest["counts"], "memoryFiles">; missing: string[] }> {
  for (let attempt = 1; ; attempt++) {
    await rm(join(target, DATABASE), { force: true });
    for (const folder of [UPLOADS, RECORDINGS_FOLDER]) await rm(join(target, folder), { recursive: true, force: true });
    db.sqlite.prepare("VACUUM INTO ?").run(join(target, DATABASE));
    await chmod(join(target, DATABASE), 0o600).catch(() => {});
    const copy = new DatabaseSync(join(target, DATABASE), { readOnly: true });
    try {
      const paths = attachmentPaths(copy);
      const missing: string[] = [];
      for (const path of paths) {
        if (!posix(path).startsWith(`${UPLOADS}/`) || path.includes("..")) { missing.push(path); continue; }
        try {
          // A link leads to somewhere else, like the ones in memory folders.
          if (!(await lstat(join(db.workspaceDir, path))).isFile()) { missing.push(path); continue; }
          await copyPrivate(join(db.workspaceDir, path), join(target, path));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          missing.push(path);
        }
      }
      const cut = await copyRecording(copy, db.workspaceDir, target);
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
async function copySteady(from: string, to: string): Promise<string[]> {
  for (let attempt = 1; ; attempt++) {
    await rm(to, { recursive: true, force: true });
    const before = await listFiles(from);
    let gone = false;
    for (const file of before.files) {
      await copyPrivate(file, join(to, relative(from, file))).catch((error: NodeJS.ErrnoException) => {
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

/**
 * Makes a backup in a folder of the user's. It gets its name only when it is complete, so one that was interrupted is never
 * taken for a backup. Passwords of connected messengers stay out of it.
 */
export async function createBackup(db: OneDb, folder: string, { scheduled = false, now = new Date() } = {}): Promise<BackupSummary> {
  const root = await backupFolder(db.workspaceDir, folder, !scheduled);
  const base = `solum-backup-${stamp(now)}`;
  let name = base;
  for (let n = 2; await exists(join(root, name)); n++) name = `${base}-${n}`;
  const target = join(root, `.${name}-${randomUUID().slice(0, 8)}.partial`);
  await mkdir(target, { mode: 0o700 });
  try {
    const id = workspaceId(db);
    const { counts, missing } = await copyDatabase(db, target);
    const leftOut = [...missing];
    for (const name of MEMORY_FOLDERS) {
      const links = await copySteady(join(db.workspaceDir, name), join(target, name));
      leftOut.push(...links.map((path) => posix(relative(db.workspaceDir, path))));
    }
    const files: BackupManifest["files"] = [];
    let memoryFiles = 0;
    for (const path of (await listFiles(target)).files) {
      const name = posix(relative(target, path));
      if (MEMORY_FOLDERS.some((folder) => name.startsWith(`${folder}/`))) memoryFiles++;
      files.push({ path: name, bytes: (await lstat(path)).size, sha256: await hashFile(path) });
    }
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT, createdAt: now.toISOString(), workspaceId: id, scheduled, counts: { ...counts, memoryFiles },
      outside: outside(db), leftOut, files,
    };
    const text = JSON.stringify(manifest, null, 2) + "\n";
    await writeFile(join(target, MANIFEST), text, { mode: 0o600 });
    await Promise.all([flush(join(target, DATABASE)), flush(join(target, MANIFEST))]);
    await rename(target, join(root, name));
    await flush(root, "r");
    return summary(name, { ...manifest, digest: digestOf(text) });
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
}

/** The settings that say where memory outside the workspace is. solumd writes them. */
export const CONNECTED_DIRS_KEY = "memory.connectedDirs";
export const PLUGIN_DIRS_KEY = "memory.plugins";

function outside(db: OneDb): BackupManifest["outside"] {
  const dirs = (key: string) => Object.entries(db.getSetting<Record<string, string>>(key) ?? {});
  return [
    ...dirs(CONNECTED_DIRS_KEY).map(([system, dir]) => ({ system: system as MemorySystemKind, dir })),
    ...dirs(PLUGIN_DIRS_KEY).map(([id, dir]) => ({ system: `custom:${id}` as const, dir })),
  ];
}

const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");

export function summary(name: string, { files, ...rest }: StoredManifest): BackupSummary {
  return { name, bytes: files.reduce((sum, file) => sum + file.bytes, 0), ...rest };
}

const isPlain = (path: string) => /^[^\\:\0]+$/.test(path) && path.split("/").every((part) => part && part !== "." && part !== "..");

async function readManifest(dir: string): Promise<StoredManifest> {
  let manifest: BackupManifest, digest: string;
  try {
    const text = await readFile(join(dir, MANIFEST), "utf8");
    digest = digestOf(text);
    manifest = JSON.parse(text) as BackupManifest;
  } catch {
    throw told(BackupError, "This backup is damaged: its manifest cannot be read.");
  }
  if (typeof manifest?.format !== "number") throw told(BackupError, "This backup is damaged: its manifest cannot be read.");
  if (manifest.format > BACKUP_FORMAT) throw told(BackupError, "This backup is from a newer version of Solum. Update Solum to use it.");
  const known = (path: unknown) => typeof path === "string" && isPlain(path)
    && (path === DATABASE || [UPLOADS, RECORDINGS_FOLDER, ...MEMORY_FOLDERS].some((folder) => path.startsWith(`${folder}/`)));
  const valid = Array.isArray(manifest.files) && manifest.files.every((file) => known(file?.path) && Number.isSafeInteger(file.bytes) && /^[0-9a-f]{64}$/.test(file.sha256))
    && manifest.files.some((file) => file.path === DATABASE) && typeof manifest.workspaceId === "string" && !Number.isNaN(Date.parse(manifest.createdAt))
    && typeof manifest.counts === "object" && Array.isArray(manifest.outside) && Array.isArray(manifest.leftOut);
  if (!valid) throw told(BackupError, "This backup is damaged: its manifest does not make sense.");
  return { ...manifest, digest };
}

export function backupPath(root: string, name: string): string {
  if (!NAME.test(name)) throw told(BackupError, "There is no such backup.");
  return join(root, name);
}

/** Checks that every file is there and as it was, that nothing was added, and that the database is sound. Changes nothing. */
export async function verifyFolder(dir: string): Promise<StoredManifest> {
  const manifest = await readManifest(dir);
  const { files, links } = await listFiles(dir);
  const found = new Set(files.map((path) => posix(relative(dir, path))));
  found.delete(MANIFEST);
  for (const { path, bytes, sha256 } of manifest.files) {
    if (!found.delete(path)) throw told(BackupError, "This backup is damaged: {path} is missing.", { path });
    if ((await lstat(join(dir, path))).size !== bytes || await hashFile(join(dir, path)) !== sha256) {
      throw told(BackupError, "This backup is damaged: {path} is not what it was.", { path });
    }
  }
  // Finder and Explorer leave files of their own in any folder that is opened.
  const extra = [...found, ...links.map((path) => posix(relative(dir, path)))].filter((path) => !/(^|\/)(\.DS_Store|desktop\.ini|Thumbs\.db)$/i.test(path));
  if (extra.length) throw told(BackupError, "This backup was changed: {path} does not belong to it.", { path: extra[0]! });
  const copy = new DatabaseSync(join(dir, DATABASE), { readOnly: true });
  try {
    if (Object.values(copy.prepare("PRAGMA quick_check").get()!)[0] !== "ok") throw told(BackupError, "This backup is damaged: its database is not sound.");
  } finally {
    copy.close();
  }
  return manifest;
}

export async function verifyBackup(db: OneDb, folder: string, name: string): Promise<BackupSummary> {
  return summary(name, await verifyFolder(backupPath(await backupFolder(db.workspaceDir, folder), name)));
}

/** Newest first. One whose manifest cannot be read is listed with what is wrong. */
export async function listBackups(db: OneDb, folder: string): Promise<(BackupSummary | { name: string; problem: string; text?: SolumText })[]> {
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
 * So do the user's own and those of other workspaces.
 */
export async function removeOldBackups(db: OneDb, folder: string, keep: number): Promise<{ removed: number; damaged: number }> {
  if (!Number.isInteger(keep) || keep < 1) throw new TypeError("At least one backup must be kept.");
  const root = await backupFolder(db.workspaceDir, folder);
  const id = workspaceId(db);
  const mine = (await listBackups(db, folder))
    .filter((item): item is BackupSummary => !("problem" in item) && item.scheduled && item.workspaceId === id)
    // By the moment and not by the name, which has the time of the clock on the wall.
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.name < b.name ? 1 : -1));
  // Any reason why it cannot be read is one to keep it.
  const isGood = (item: BackupSummary) => verifyFolder(join(root, item.name)).then((found) => found.digest === item.digest, () => false);
  const old: { item: BackupSummary; checked: boolean }[] = [];
  let kept = 0, removed = 0, damaged = 0, safe = false;
  for (const item of mine) {
    // Checking reads every byte. After the first good one, only those that are about to go are checked.
    const checked = !safe;
    if (checked && !await isGood(item)) { damaged++; continue; }
    const first = checked && !item.leftOut.length;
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
