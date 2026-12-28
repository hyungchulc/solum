import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { parseCron } from "../scheduler/cron.js";

/**
 * Local backups of the workspace. A backup is one folder that holds a consistent copy of the database (made with
 * `VACUUM INTO`, safe while Solum writes), the uploaded files, the built-in memory folders and the plugin data, plus a
 * manifest with a SHA-256 checksum for every file. Nothing is uploaded anywhere.
 *
 * Left out on purpose: `credentials/` (passwords of connected services), `locks/`, the database's `-wal` and `-shm`
 * files (their content is in the snapshot), unfinished files, and the backup folder itself. Connected memory folders and
 * memory plugins outside the workspace are only recorded by path.
 */

export const BACKUP_FORMAT = "solum-workspace-backup";
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_PREFIX = "solum-backup-";
const MANIFEST = "manifest.json";
const DATA = "workspace";
const CONFIG_KEY = "backup.config";
const MEMORY_DIRS_KEY = "memory.connectedDirs";
const MEMORY_PLUGINS_KEY = "memory.plugins";

/** Files and folders of the workspace that a backup holds, by their name in the workspace. */
const INCLUDED = ["solum.db", "uploads", "memory-forest", "llm-wiki", "memory-plugins", "scheduler.json", "scheduler.json.imported"] as const;
const EXCLUDED = ["credentials", "locks", "solum.db-wal", "solum.db-shm", "backups"] as const;

export type BackupKind = "manual" | "scheduled" | "before-restore";

export interface BackupFile {
  /** Relative to the backup folder, with forward slashes. */
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  appVersion: string;
  id: string;
  createdAt: string;
  kind: BackupKind;
  counts: { records: number; attachments: number; memoryPages: number; schedulerRuns: number };
  files: BackupFile[];
  included: string[];
  excluded: string[];
  /** Folders outside the workspace that are not copied. */
  connectedMemoryFolders: Record<string, string>;
  memoryPlugins: Record<string, string>;
}

export interface BackupSettings {
  /** Where backups go. Empty means `<workspace>/backups`. */
  directory: string;
  automatic: boolean;
  /** Cron schedule of the automatic backup, in the scheduler's time zone. */
  schedule: string;
  /** How many backups to keep. Older ones are removed after a new one. 0 keeps them all. */
  keep: number;
}

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = { directory: "", automatic: false, schedule: "0 3 * * *", keep: 7 };
export const BACKUP_JOB_ID = "workspace_backup";

export interface BackupSummary {
  id: string;
  path: string;
  createdAt: string;
  kind: BackupKind | "unknown";
  sizeBytes: number;
  files: number;
  counts?: BackupManifest["counts"];
  /** Set when the manifest cannot be read. */
  problem?: string;
}

export interface VerifyResult {
  id: string;
  ok: boolean;
  checkedFiles: number;
  problems: string[];
  manifest?: BackupManifest;
}

export interface RestorePreview {
  id: string;
  ok: boolean;
  problems: string[];
  manifest?: BackupManifest;
  /** What the restore replaces, by name in the workspace. */
  replaces: { name: string; inBackup: boolean; inWorkspace: boolean }[];
  current: { records: number; attachments: number };
  connectedMemoryFolders: Record<string, string>;
}

export class BackupError extends Error {}

const APP_VERSION = "0.1.0";

// Settings

export function getBackupSettings(db: OneDb): BackupSettings {
  const stored = db.getSetting<Partial<BackupSettings>>(CONFIG_KEY) ?? {};
  return { ...DEFAULT_BACKUP_SETTINGS, ...stored };
}

export function validateBackupSettings(current: BackupSettings, patch: unknown): BackupSettings {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new TypeError("Backup settings must be an object.");
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case "directory": {
        if (typeof value !== "string") throw new TypeError("directory must be a path.");
        const dir = value.trim();
        if (dir && !isAbsolute(dir) && !dir.startsWith("~")) throw new TypeError("The backup folder must be an absolute path.");
        next.directory = dir;
        break;
      }
      case "automatic":
        if (typeof value !== "boolean") throw new TypeError("automatic must be true or false.");
        next.automatic = value;
        break;
      case "schedule":
        if (typeof value !== "string") throw new TypeError("schedule must be a cron schedule.");
        try { parseCron(value.trim()); } catch { throw new TypeError("schedule must be a cron schedule, such as 0 3 * * *."); }
        next.schedule = value.trim();
        break;
      case "keep":
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 1000) throw new TypeError("keep must be a whole number from 0 to 1000.");
        next.keep = value;
        break;
      default:
        throw new TypeError(`Unknown backup setting: ${key}`);
    }
  }
  return next;
}

export function saveBackupSettings(db: OneDb, patch: unknown): BackupSettings {
  const next = validateBackupSettings(getBackupSettings(db), patch);
  db.setSetting(CONFIG_KEY, next);
  return next;
}

export function backupDirectory(db: OneDb, settings = getBackupSettings(db)): string {
  const dir = settings.directory;
  if (!dir) return join(db.workspaceDir, "backups");
  if (dir === "~") return homedir();
  if (dir.startsWith("~/") || dir.startsWith("~\\")) return join(homedir(), dir.slice(2));
  return resolve(dir);
}

// Helpers

const exists = async (path: string) => lstat(path).then(() => true, () => false);
const toPosix = (path: string) => path.split(sep).join("/");
const inside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function restrict(path: string, mode: number) {
  if (process.platform === "win32") return;
  await chmod(path, mode).catch(() => {});
}

/** Copies a file or folder without following symbolic links, which are left out. Returns the files copied, relative to `from`. */
async function copyTree(from: string, to: string, skip: (path: string) => boolean, copied: string[] = []): Promise<string[]> {
  const info = await lstat(from).catch(() => null);
  if (!info || info.isSymbolicLink() || skip(from)) return copied;
  if (info.isDirectory()) {
    await mkdir(to, { recursive: true, mode: 0o700 });
    for (const name of await readdir(from)) {
      if (name.endsWith(".tmp") || /\.tmp-|\.new$/.test(name)) continue;
      await copyTree(join(from, name), join(to, name), skip, copied);
    }
  } else if (info.isFile()) {
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await copyFile(from, to);
    await restrict(to, 0o600);
    copied.push(to);
  }
  return copied;
}

async function listFiles(root: string, dir = root, out: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) { out.push(path); continue; }
    if (entry.isDirectory()) await listFiles(root, path, out);
    else out.push(path);
  }
  return out;
}

function countRows(sqlite: DatabaseSync, table: string): number {
  try {
    return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  } catch {
    return 0;
  }
}

function readCounts(dbPath: string): BackupManifest["counts"] {
  const sqlite = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return {
      records: countRows(sqlite, "records"),
      attachments: countRows(sqlite, "attachments"),
      memoryPages: 0,
      schedulerRuns: countRows(sqlite, "scheduler_runs"),
    };
  } finally {
    sqlite.close();
  }
}

function integrity(dbPath: string): string {
  let sqlite: DatabaseSync | undefined;
  try {
    sqlite = new DatabaseSync(dbPath, { readOnly: true });
    const rows = sqlite.prepare("PRAGMA integrity_check").all() as Record<string, unknown>[];
    return rows.map((row) => String(Object.values(row)[0])).join("; ");
  } catch (error) {
    return (error as Error).message;
  } finally {
    sqlite?.close();
  }
}

function stamp(now: Date) {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

const isBackupId = (id: string) => id.startsWith(BACKUP_PREFIX) && /^[A-Za-z0-9._-]+$/.test(id) && !id.includes("..");

/** A manifest path must stay inside the backup folder. */
function safeManifestPath(path: unknown): string | null {
  if (typeof path !== "string" || !path || path.includes("\\") || path.includes("\0") || isAbsolute(path) || /^[A-Za-z]:/.test(path)) return null;
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  if (parts[0] !== DATA) return null;
  return parts.join(sep);
}

// Backup

let queue: Promise<unknown> = Promise.resolve();
/** One backup or restore at a time in this process. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.catch(() => {}).then(work);
  queue = next;
  return next;
}

export interface CreateBackupOptions {
  kind?: BackupKind;
  now?: Date;
  /** Overrides the folder in the settings. */
  directory?: string;
}

export async function createBackup(db: OneDb, options: CreateBackupOptions = {}): Promise<BackupSummary & { manifest: BackupManifest; pruned: string[] }> {
  return serial(() => createBackupNow(db, options));
}

async function createBackupNow(db: OneDb, options: CreateBackupOptions) {
  const settings = getBackupSettings(db);
  const root = options.directory ? resolve(options.directory) : backupDirectory(db, settings);
  const now = options.now ?? new Date();
  await mkdir(root, { recursive: true, mode: 0o700 });
  let id = BACKUP_PREFIX + stamp(now);
  for (let n = 2; await exists(join(root, id)) || await exists(join(root, "." + id + ".partial")); n++) id = BACKUP_PREFIX + stamp(now) + "-" + n;
  const partial = join(root, "." + id + ".partial");
  const target = join(root, id);
  await mkdir(join(partial, DATA), { recursive: true, mode: 0o700 });
  try {
    // The database first, as one consistent snapshot. Files are copied after it, so every attachment the snapshot names
    // was already written, and one deleted meanwhile is only an extra file.
    const snapshot = join(partial, DATA, "solum.db");
    db.sqlite.prepare("VACUUM INTO ?").run(snapshot);
    await restrict(snapshot, 0o600);

    const realRoot = resolve(root);
    const skip = (path: string) => inside(realRoot, resolve(path)) || basename(path) === "credentials";
    const included: string[] = ["solum.db"];
    for (const name of INCLUDED) {
      if (name === "solum.db") continue;
      const from = join(db.workspaceDir, name);
      if (!(await exists(from))) continue;
      await copyTree(from, join(partial, DATA, name), skip);
      included.push(name);
    }
    // An attachment that went missing between the snapshot and the copy makes the backup incomplete.
    for (const path of attachmentsOf(snapshot)) {
      const rel = safeWorkspacePath(path);
      if (rel && !existsSync(join(partial, DATA, rel)) && existsSync(join(db.workspaceDir, rel))) {
        await copyTree(join(db.workspaceDir, rel), join(partial, DATA, rel), skip);
      }
    }

    const files: BackupFile[] = [];
    let memoryPages = 0;
    for (const path of (await listFiles(partial)).sort()) {
      const rel = toPosix(relative(partial, path));
      if ((rel.startsWith("workspace/memory-forest/") || rel.startsWith("workspace/llm-wiki/")) && rel.endsWith(".md")) memoryPages++;
      const info = await stat(path);
      files.push({ path: rel, sizeBytes: info.size, sha256: await sha256(path) });
    }
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: APP_VERSION,
      id,
      createdAt: now.toISOString(),
      kind: options.kind ?? "manual",
      counts: { ...readCounts(snapshot), memoryPages },
      files,
      included,
      excluded: [...EXCLUDED],
      connectedMemoryFolders: db.getSetting<Record<string, string>>(MEMORY_DIRS_KEY) ?? {},
      memoryPlugins: db.getSetting<Record<string, string>>(MEMORY_PLUGINS_KEY) ?? {},
    };
    await writeFile(join(partial, MANIFEST), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
    await rename(partial, target);
    const pruned = options.kind === "before-restore" ? [] : await pruneBackups(root, settings.keep);
    return { ...summaryOf(target, manifest), manifest, pruned };
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
}

function attachmentsOf(snapshot: string): string[] {
  const sqlite = new DatabaseSync(snapshot, { readOnly: true });
  try {
    return (sqlite.prepare("SELECT relative_path FROM attachments").all() as { relative_path: string }[]).map((row) => row.relative_path);
  } catch {
    return [];
  } finally {
    sqlite.close();
  }
}

function safeWorkspacePath(path: string): string | null {
  if (typeof path !== "string" || !path || isAbsolute(path) || path.includes("\0")) return null;
  const parts = path.split(/[\\/]/);
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  return parts.join(sep);
}

async function readManifest(dir: string): Promise<BackupManifest> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(dir, MANIFEST), "utf8"));
  } catch (error) {
    throw new BackupError(`The manifest of the backup cannot be read: ${(error as Error).message}`);
  }
  const manifest = raw as BackupManifest;
  if (typeof manifest !== "object" || manifest === null || manifest.format !== BACKUP_FORMAT) throw new BackupError("This folder is not a Solum backup.");
  if (!Number.isInteger(manifest.formatVersion)) throw new BackupError("The backup does not say its format version.");
  if (manifest.formatVersion > BACKUP_FORMAT_VERSION) {
    throw new BackupError(`The backup uses format version ${manifest.formatVersion}, which is newer than this Solum can read (${BACKUP_FORMAT_VERSION}).`);
  }
  if (!Array.isArray(manifest.files)) throw new BackupError("The manifest has no file list.");
  return manifest;
}

function summaryOf(path: string, manifest: BackupManifest): BackupSummary {
  return {
    id: basename(path),
    path,
    createdAt: manifest.createdAt,
    kind: manifest.kind ?? "unknown",
    sizeBytes: manifest.files.reduce((sum, file) => sum + (Number(file.sizeBytes) || 0), 0),
    files: manifest.files.length,
    counts: manifest.counts,
  };
}

export async function listBackups(db: OneDb): Promise<{ directory: string; backups: BackupSummary[] }> {
  const directory = backupDirectory(db);
  const backups: BackupSummary[] = [];
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (!isBackupId(name)) continue;
    const path = join(directory, name);
    if (!(await lstat(path)).isDirectory()) continue;
    try {
      backups.push(summaryOf(path, await readManifest(path)));
    } catch (error) {
      backups.push({ id: name, path, createdAt: "", kind: "unknown", sizeBytes: 0, files: 0, problem: (error as Error).message });
    }
  }
  backups.sort((a, b) => b.id.localeCompare(a.id));
  return { directory, backups };
}

/** Removes the oldest backups beyond `keep`. Backups made before a restore count too. */
export async function pruneBackups(directory: string, keep: number): Promise<string[]> {
  if (!keep) return [];
  const names = (await readdir(directory).catch(() => [] as string[])).filter(isBackupId).sort().reverse();
  const removed: string[] = [];
  for (const name of names.slice(keep)) {
    await rm(join(directory, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

export function backupPath(db: OneDb, id: unknown): string {
  if (typeof id !== "string" || !isBackupId(id)) throw new BackupError("Unknown backup.");
  return join(backupDirectory(db), id);
}

// Verify

export async function verifyBackup(db: OneDb, id: unknown): Promise<VerifyResult> {
  const dir = backupPath(db, id);
  return verifyBackupFolder(dir, String(id));
}

export async function verifyBackupFolder(dir: string, id = basename(dir)): Promise<VerifyResult> {
  const problems: string[] = [];
  let manifest: BackupManifest | undefined;
  if (!(await exists(dir))) return { id, ok: false, checkedFiles: 0, problems: ["The backup does not exist."] };
  try {
    manifest = await readManifest(dir);
  } catch (error) {
    return { id, ok: false, checkedFiles: 0, problems: [(error as Error).message] };
  }
  const listed = new Set<string>();
  let checked = 0;
  for (const file of manifest.files) {
    const rel = safeManifestPath(file?.path);
    if (!rel) { problems.push(`Unsafe path in the manifest: ${String(file?.path)}`); continue; }
    if (listed.has(file.path)) { problems.push(`Listed twice: ${file.path}`); continue; }
    listed.add(file.path);
    const path = join(dir, rel);
    const info = await lstat(path).catch(() => null);
    if (!info) { problems.push(`Missing: ${file.path}`); continue; }
    if (!info.isFile()) { problems.push(`Not a regular file: ${file.path}`); continue; }
    if (info.size !== file.sizeBytes) { problems.push(`Size changed: ${file.path}`); continue; }
    if ((await sha256(path)) !== file.sha256) { problems.push(`Checksum mismatch: ${file.path}`); continue; }
    checked++;
  }
  if (!listed.has("workspace/solum.db")) problems.push("The backup has no database.");
  // Files that the manifest does not know about are not restored, but they show that the folder was changed.
  for (const path of await listFiles(join(dir, DATA)).catch(() => [] as string[])) {
    const rel = toPosix(relative(dir, path));
    if (!listed.has(rel)) problems.push(`Not in the manifest: ${rel}`);
  }
  const snapshot = join(dir, DATA, "solum.db");
  if (listed.has("workspace/solum.db") && (await exists(snapshot))) {
    const result = integrity(snapshot);
    if (result !== "ok") problems.push(`The database is damaged: ${result}`);
  }
  return { id, ok: problems.length === 0, checkedFiles: checked, problems, manifest };
}

// Restore

export async function previewRestore(db: OneDb, id: unknown): Promise<RestorePreview> {
  const verified = await verifyBackup(db, id);
  const dir = backupPath(db, id);
  const replaces = [];
  for (const name of INCLUDED) {
    replaces.push({ name, inBackup: await exists(join(dir, DATA, name)), inWorkspace: await exists(join(db.workspaceDir, name)) });
  }
  return {
    id: String(id),
    ok: verified.ok,
    problems: verified.problems,
    ...(verified.manifest && { manifest: verified.manifest }),
    replaces,
    current: { records: countRows(db.sqlite, "records"), attachments: countRows(db.sqlite, "attachments") },
    connectedMemoryFolders: verified.manifest?.connectedMemoryFolders ?? {},
  };
}

export interface RestoreResult {
  restored: string;
  safetyBackup: string;
  manifest: BackupManifest;
}

/**
 * Restores a backup. The backup is checked first, and a damaged one is refused before anything changes. The current
 * workspace is backed up, then the files are swapped in. If anything fails, the workspace from before is put back.
 * `reopen` is called after the database file was replaced, and after a rollback.
 */
export async function restoreBackup(
  db: OneDb,
  id: unknown,
  { confirm, reopen }: { confirm?: boolean; reopen?: () => Promise<void> | void } = {},
): Promise<RestoreResult> {
  if (confirm !== true) throw new BackupError("Restoring replaces the workspace. Confirm it first.");
  return serial(async () => {
    const verified = await verifyBackup(db, id);
    if (!verified.ok || !verified.manifest) throw new BackupError(`The backup is damaged and was not restored: ${verified.problems.join(" ")}`);
    const dir = backupPath(db, id);
    const safety = await createBackupNow(db, { kind: "before-restore" });
    const workspace = db.workspaceDir;
    const token = randomUUID().slice(0, 8);
    const staging = join(workspace, `.restore-${token}.new`);
    const old = join(workspace, `.restore-${token}.old`);
    await mkdir(staging, { recursive: true, mode: 0o700 });
    await mkdir(old, { recursive: true, mode: 0o700 });
    const moved: string[] = [];
    const placed: string[] = [];
    let closed = false;
    try {
      for (const name of INCLUDED) {
        const from = join(dir, DATA, name);
        if (await exists(from)) await copyTree(from, join(staging, name), () => false);
      }
      db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      db.close();
      closed = true;
      for (const name of [...INCLUDED, "solum.db-wal", "solum.db-shm"]) {
        if (await exists(join(workspace, name))) {
          await rename(join(workspace, name), join(old, name));
          moved.push(name);
        }
      }
      for (const name of INCLUDED) {
        if (await exists(join(staging, name))) {
          await rename(join(staging, name), join(workspace, name));
          placed.push(name);
        }
      }
      await restrict(join(workspace, "solum.db"), 0o600);
      db.reopen();
      closed = false;
      const check = db.sqlite.prepare("PRAGMA integrity_check").all() as Record<string, unknown>[];
      if (check.map((row) => String(Object.values(row)[0])).join("; ") !== "ok") throw new BackupError("The restored database is damaged.");
      await reopen?.();
    } catch (error) {
      // Put back what was there before.
      try {
        if (!closed) { db.close(); closed = true; }
        for (const name of placed) await rm(join(workspace, name), { recursive: true, force: true });
        for (const name of moved) await rename(join(old, name), join(workspace, name));
        db.reopen();
        closed = false;
        await reopen?.();
      } catch (rollback) {
        throw new BackupError(`The restore failed (${(error as Error).message}) and the workspace could not be put back (${(rollback as Error).message}). The state from before is in ${safety.path}.`);
      }
      throw new BackupError(`The restore failed and the workspace was put back as it was: ${(error as Error).message}`);
    } finally {
      if (closed) { try { db.reopen(); } catch { /* reported above */ } }
      await rm(staging, { recursive: true, force: true });
      await rm(old, { recursive: true, force: true });
    }
    return { restored: String(id), safetyBackup: safety.id, manifest: verified.manifest };
  });
}
