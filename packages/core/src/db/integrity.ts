import { existsSync } from "node:fs";
import { mkdir, readdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupFolder, verifyFolder, type StoredManifest } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { readBackupFolder } from "./backupFolderPointer.js";

export type DatabaseIntegrityStatus = "pass" | "fail" | "skipped";
export type DatabaseIntegrityReason = "missing" | "busy" | "read-only" | "unreadable" | "disabled" | "not-daemon";

/** No path or SQL text is kept here: the doctor report and problem reports show only status and a fixed message. */
export interface DatabaseIntegrityResult {
  status: DatabaseIntegrityStatus;
  reason?: DatabaseIntegrityReason;
  /** How long the quick check took. Zero when it did not run. */
  durationMs: number;
}

/** What happened to a damaged database at start, kept for the app and for the user. */
export interface DatabaseRecovery {
  at: string;
  outcome: "restored" | "empty";
  /** Folder inside the workspace that holds the damaged solum.db and its sidecars. */
  damagedDir: string;
  /** Set when a verified backup was restored. */
  backup?: { name: string; folder: string };
}

export interface RecoverDatabaseResult {
  integrity: DatabaseIntegrityResult;
  recovery?: DatabaseRecovery;
}

const BACKUP_NAME = /^solum-backup-\d{8}-\d{6}(-\d{1,3})?$/;

function codeOf(error: unknown): number | undefined {
  const errcode = (error as { errcode?: number } | null)?.errcode;
  return typeof errcode === "number" ? errcode & 0xff : undefined;
}

const isBusy = (error: unknown) => {
  const code = codeOf(error);
  return code === 5 || code === 6 || /locked|busy/i.test((error as Error | null)?.message ?? "");
};
const isReadOnly = (error: unknown) => codeOf(error) === 8 || /readonly|read-only/i.test((error as Error | null)?.message ?? "");
const isCorrupt = (error: unknown) => {
  const code = codeOf(error);
  return code === 11 || code === 26 || /malformed|not a database|corrupt/i.test((error as Error | null)?.message ?? "");
};

/**
 * Runs `PRAGMA quick_check(1)` on a copy-free read-only connection. It changes no bytes of the database or its WAL.
 * "fail" means SQLite found damage (no details are returned); "skipped" means the check could not run (missing, busy,
 * read-only or unreadable), which is not by itself evidence of damage.
 */
export function checkDatabaseIntegrity(dbPath: string, options: { busyTimeoutMs?: number } = {}): DatabaseIntegrityResult {
  const started = Date.now();
  if (!existsSync(dbPath)) return { status: "skipped", reason: "missing", durationMs: 0 };
  const timeout = Math.max(0, Math.floor(options.busyTimeoutMs ?? 1500));
  let sqlite: DatabaseSync | undefined;
  try {
    sqlite = new DatabaseSync(dbPath, { readOnly: true });
    sqlite.exec(`PRAGMA busy_timeout = ${timeout}; PRAGMA query_only = ON;`);
    const rows = sqlite.prepare("PRAGMA quick_check(1)").all();
    const values = rows.map((row) => Object.values(row)[0]);
    const ok = values.length === 1 && values[0] === "ok";
    return { status: ok ? "pass" : "fail", durationMs: Date.now() - started };
  } catch (error) {
    if (isCorrupt(error)) return { status: "fail", durationMs: Date.now() - started };
    const reason: DatabaseIntegrityReason = (error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? "missing"
      : isBusy(error) ? "busy" : isReadOnly(error) ? "read-only" : "unreadable";
    return { status: "skipped", reason, durationMs: Date.now() - started };
  } finally {
    sqlite?.close();
  }
}

const two = (value: number) => String(value).padStart(2, "0");
const stamp = (now: Date) =>
  `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;

/**
 * Moves solum.db and its -wal/-shm/-journal sidecars into a new `damaged-<timestamp>/` folder inside the workspace.
 * Nothing is deleted and the bytes of the files are untouched.
 */
export async function moveDamagedDatabase(workspaceDir: string, dbPath = join(workspaceDir, "solum.db"), now = new Date()): Promise<{ dir: string; name: string; files: string[] }> {
  const base = `damaged-${stamp(now)}`;
  let name = base;
  for (let n = 2; existsSync(join(workspaceDir, name)); n++) name = `${base}_${n}`;
  const dir = join(workspaceDir, name);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const files: string[] = [];
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const from = `${dbPath}${suffix}`;
    if (!existsSync(from)) continue;
    const file = basename(from);
    await rename(from, join(dir, file));
    files.push(file);
  }
  return { dir, name, files };
}

/** Reads one setting from a database that may be damaged. Returns undefined when it cannot be read. */
export function readSettingFromDatabase(dbPath: string, key: string): unknown {
  let sqlite: DatabaseSync | undefined;
  try {
    sqlite = new DatabaseSync(dbPath, { readOnly: true });
    sqlite.exec("PRAGMA busy_timeout = 250; PRAGMA query_only = ON;");
    const row = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value?: string } | undefined;
    return row?.value === undefined ? undefined : JSON.parse(row.value) as unknown;
  } catch {
    return undefined;
  } finally {
    sqlite?.close();
  }
}

/** Newest first that passes the backup manifest/hash checks and its database's quick_check. Damaged ones are skipped. */
export async function findNewestGoodBackup(folder: string, workspaceId?: string): Promise<{ name: string; manifest: StoredManifest } | null> {
  let names: string[];
  try {
    names = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && BACKUP_NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const manifest = await verifyFolder(join(folder, name));
      if (workspaceId && manifest.workspaceId !== workspaceId) continue;
      // An encrypted backup needs its passphrase and cannot be checked or opened without someone at the keyboard.
      if (manifest.encrypted) continue;
      return { name, manifest };
    } catch {
      // Damaged or changed: try the next older one.
    }
  }
  return null;
}

/**
 * The daemon's startup check (#240). When solum.db fails `quick_check(1)`, it is moved aside intact and the newest
 * verified backup of this workspace is restored through the existing restore machinery. Without a good backup, the
 * damaged files stay aside and the caller starts an empty workspace. A missing, busy or healthy database is left alone.
 */
export async function checkAndRecoverDatabase(
  workspaceDir: string,
  options: { dbPath?: string; now?: Date; busyTimeoutMs?: number } = {},
): Promise<RecoverDatabaseResult> {
  const dbPath = options.dbPath ?? join(workspaceDir, "solum.db");
  const integrity = checkDatabaseIntegrity(dbPath, { busyTimeoutMs: options.busyTimeoutMs });
  if (integrity.status !== "fail") return { integrity };

  const now = options.now ?? new Date();
  const rememberedSetting = readSettingFromDatabase(dbPath, "advanced.backupDir");
  const configured = readBackupFolder(workspaceDir)
    ?? (typeof rememberedSetting === "string" && rememberedSetting.trim() ? rememberedSetting : null);
  const workspaceId = readSettingFromDatabase(dbPath, "workspace.id");
  const moved = await moveDamagedDatabase(workspaceDir, dbPath, now);
  const recovery: DatabaseRecovery = { at: now.toISOString(), outcome: "empty", damagedDir: moved.name };

  if (configured) {
    try {
      const root = await backupFolder(workspaceDir, configured);
      const good = await findNewestGoodBackup(root, typeof workspaceId === "string" ? workspaceId : undefined);
      if (good) {
        await prepareRestore({ workspaceDir }, configured, good.name);
        const applied = await applyRestore(workspaceDir);
        if (applied?.done && !applied.problem) {
          recovery.outcome = "restored";
          recovery.backup = { name: good.name, folder: root };
        }
      }
    } catch {
      // Without a backup that can be put in place, the daemon still starts with an empty workspace and the damaged files stay aside.
    }
  }
  return { integrity, recovery };
}
