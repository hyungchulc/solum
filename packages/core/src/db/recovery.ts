import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupFolder, verifyFolder } from "../backup/backup.js";
import { applyRestore, prepareRestore, withRestoreLease } from "../backup/restore.js";
import { readBackupFolder } from "./backupFolderPointer.js";
import { checkDatabaseIntegrity, type DatabaseIntegrityResult } from "./integrity.js";
import { canonicalWorkspaceFolder, readWorkspaceIdentity } from "./workspaceIdentity.js";

// Startup database integrity check and recovery (#240, part 2). The read-only quick check itself is the helper of #264
// (`./integrity.ts`); this module opens its own read-only connection, applies the result and, when the live database is
// damaged, recovers it under the restore lease with a durable journal.

export type DatabaseIntegrityStatus = "pass" | "fail" | "skipped";
export type DatabaseIntegrityReason = "missing" | "busy" | "read-only" | "unreadable" | "disabled" | "not-daemon";

/** The result of #264's helper, with why a skipped check did not run. */
export type DatabaseIntegrityReport = DatabaseIntegrityResult & { reason?: DatabaseIntegrityReason };

export type RecoveryOutcome = "restored" | "empty" | "awaiting-choice";
export type RecoveryReason = "identity-unverified" | "encrypted" | "backup-damaged" | "restore-failed" | "folder-unavailable";

/** What happened to a damaged database at start, kept for the app and for the user. */
export interface DatabaseRecovery {
  at: string;
  outcome: RecoveryOutcome;
  /** Folder inside the workspace that holds the damaged solum.db and its sidecars. */
  damagedDir: string;
  /** Set when a verified, owned backup was restored. */
  backup?: { name: string; folder: string };
  /** For `awaiting-choice`: why automatic recovery stopped and the owner has to choose. */
  reason?: RecoveryReason;
  /** The backup that needs the owner, such as an encrypted one that needs its passphrase. */
  candidate?: string;
}

export interface RecoverDatabaseResult {
  integrity: DatabaseIntegrityReport;
  recovery?: DatabaseRecovery;
  /** The recovery could not take the restore lease (another program is preparing or cancelling a restore); nothing was changed. */
  deferred?: "lease-busy";
}

/** The durable journal of a recovery, in the workspace next to the database. */
export const RECOVERY_JOURNAL_FILE = ".recovery-journal.json";
const JOURNAL_VERSION = 1;
const SIDECARS = ["", "-wal", "-shm", "-journal"] as const;
const BACKUP_NAME = /^solum-backup-\d{8}-\d{6}(-\d{1,3})?$/;

interface RecoveryJournal {
  version: 1;
  at: string;
  damagedDir: string;
  /** File names inside damagedDir: the database and the sidecars that were there when this recovery began. */
  files: string[];
  step: "moving" | "moved" | "done";
  outcome?: RecoveryOutcome;
  reason?: RecoveryReason;
  backup?: { name: string; folder: string };
  candidate?: string;
}

const journalPath = (workspaceDir: string) => join(workspaceDir, RECOVERY_JOURNAL_FILE);
const skippedMessage = "SQLite quick check could not complete. Check access, locks and compatibility before retrying.";

function codeOf(error: unknown): { primary?: number; errno?: string } {
  const failure = error as { errcode?: number; code?: string } | null;
  return {
    primary: typeof failure?.errcode === "number" ? failure.errcode & 0xff : undefined,
    ...(typeof failure?.code === "string" && { errno: failure.code }),
  };
}

/**
 * Opens its own read-only connection and runs #264's non-mutating `checkDatabaseIntegrity` on it. Nothing is written to the
 * database, its WAL or the workspace. Missing, busy, read-only and unreadable databases are `skipped` with the reason, never
 * `fail`: only SQLite's own corruption answers fail.
 */
export function probeDatabase(dbPath: string, options: { busyTimeoutMs?: number } = {}): DatabaseIntegrityReport {
  const timeout = Math.max(0, Math.floor(options.busyTimeoutMs ?? 1500));
  let sqlite: DatabaseSync | undefined;
  const missing = (): DatabaseIntegrityReport => ({ id: "database.integrity", status: "skipped", message: skippedMessage, durationMs: 0, reason: "missing" });
  if (!existsSync(dbPath)) return missing();
  try {
    sqlite = new DatabaseSync(dbPath, { readOnly: true });
    try { sqlite.exec(`PRAGMA busy_timeout = ${timeout}; PRAGMA query_only = ON;`); } catch { /* classified below if the check skips */ }
    const result = checkDatabaseIntegrity(sqlite);
    if (result.status !== "skipped") return result;
    // #264's helper does not say why it skipped; read the database once more to tell busy/read-only/unreadable apart.
    try {
      sqlite.prepare("SELECT count(*) AS n FROM sqlite_schema").get();
      return { ...result, reason: "unreadable" };
    } catch (error) {
      const { primary, errno } = codeOf(error);
      return {
        ...result,
        reason: errno === "ENOENT" ? "missing" : primary === 5 || primary === 6 ? "busy" : primary === 8 ? "read-only" : "unreadable",
      };
    }
  } catch (error) {
    const { primary, errno } = codeOf(error);
    const reason: DatabaseIntegrityReason = errno === "ENOENT" ? "missing" : primary === 5 || primary === 6 ? "busy" : primary === 8 ? "read-only" : "unreadable";
    return { id: "database.integrity", status: "skipped", message: skippedMessage, durationMs: 0, reason };
  } finally {
    sqlite?.close();
  }
}

function writeJournal(workspaceDir: string, journal: RecoveryJournal): void {
  const path = journalPath(workspaceDir), tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(journal, null, 2), { mode: 0o600 });
  const fd = openSync(tmp, "r+");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
  try {
    const dir = openSync(workspaceDir, "r");
    try { fsyncSync(dir); } finally { closeSync(dir); }
  } catch { /* Some filesystems cannot flush a folder. */ }
}

function readJournal(workspaceDir: string): RecoveryJournal | null {
  const path = journalPath(workspaceDir);
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as RecoveryJournal;
    if (parsed?.version !== JOURNAL_VERSION || typeof parsed.damagedDir !== "string" || !Array.isArray(parsed.files)) return null;
    if (!["moving", "moved", "done"].includes(parsed.step)) return null;
    return parsed;
  } catch {
    return null;
  }
}

const two = (value: number) => String(value).padStart(2, "0");
const stamp = (now: Date) =>
  `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;

/** A fresh `damaged-<timestamp>` name inside the workspace that nothing else uses. */
function newDamagedDir(workspaceDir: string, now: Date): string {
  const base = `damaged-${stamp(now)}`;
  let name = base;
  for (let n = 2; existsSync(join(workspaceDir, name)); n++) name = `${base}_${n}`;
  return name;
}

/** Moves the named files of a journal from the workspace root into damagedDir. Idempotent: what is already moved stays. */
async function resumeMoves(workspaceDir: string, journal: RecoveryJournal, dbPath = join(workspaceDir, "solum.db")): Promise<void> {
  const dir = join(workspaceDir, journal.damagedDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const file of journal.files) {
    const at = join(workspaceDir, file);
    const to = join(dir, file);
    if (!existsSync(at)) continue;
    if (existsSync(to)) {
      // Both exist: the copy already in damagedDir is kept, the one still at the root gets its own name beside it.
      await rename(at, `${to}.${Date.now()}`);
      continue;
    }
    // Only a database file and its sidecars, never a link that leads elsewhere.
    const info = lstatSync(at);
    if (!info.isFile() || info.isSymbolicLink()) continue;
    await rename(at, to);
  }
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

class LeaseBusy extends Error {}

async function decide(workspaceDir: string, journal: RecoveryJournal): Promise<void> {
  const damagedDb = join(workspaceDir, journal.damagedDir, "solum.db");
  const remembered = readSettingFromDatabase(damagedDb, "advanced.backupDir");
  // The pointer beside the workspace is Solum's own file and wins; the damaged database is only a second memory of it.
  const configured = readBackupFolder(workspaceDir) ?? (typeof remembered === "string" && remembered.trim() ? remembered : null);
  const finish = (outcome: RecoveryOutcome, extra: Partial<Pick<RecoveryJournal, "reason" | "backup" | "candidate">> = {}) => {
    journal.step = "done";
    journal.outcome = outcome;
    journal.reason = extra.reason;
    journal.backup = extra.backup;
    journal.candidate = extra.candidate;
    writeJournal(workspaceDir, journal);
  };
  if (!configured) return finish("empty");
  let root: string;
  try {
    root = await backupFolder(workspaceDir, configured);
  } catch {
    return finish("awaiting-choice", { reason: "folder-unavailable" });
  }
  let names: string[];
  try {
    names = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && BACKUP_NAME.test(entry.name)).map((entry) => entry.name).sort().reverse();
  } catch {
    return finish("awaiting-choice", { reason: "folder-unavailable" });
  }
  if (names.length === 0) return finish("empty");

  // Ownership has to be proven by the identity pinned beside the workspace; the damaged database cannot be trusted or read.
  const identity = readWorkspaceIdentity(workspaceDir);
  if (!identity || identity.folder !== canonicalWorkspaceFolder(workspaceDir)) {
    return finish("awaiting-choice", { reason: "identity-unverified" });
  }

  let sawDamaged = false;
  for (const name of names) {
    let manifest;
    try {
      manifest = await verifyFolder(join(root, name));
    } catch {
      sawDamaged = true;
      continue;
    }
    if (manifest.workspaceId !== identity.workspaceId) continue; // another workspace's backup, never ours to restore
    if (manifest.encrypted) {
      // It needs its passphrase, which nobody can type at start: stop here and let the owner choose, instead of
      // falling back to an older plain backup or an empty workspace without saying so.
      return finish("awaiting-choice", { reason: "encrypted", candidate: name });
    }
    try {
      await prepareRestore({ workspaceDir }, configured, name);
      const applied = await applyRestore(workspaceDir);
      if (applied?.done && !applied.problem) return finish("restored", { backup: { name, folder: root } });
    } catch {
      // The restore did not happen. The damaged files stay in damagedDir; the owner can choose what to do.
    }
    return finish("awaiting-choice", { reason: "restore-failed", candidate: name });
  }
  return finish("awaiting-choice", { reason: sawDamaged ? "backup-damaged" : "identity-unverified" });
}

/**
 * The daemon's startup check (#240). A healthy database is left alone. When solum.db (or a recovery a stop left unfinished)
 * needs recovery, the restore lease of the workspace is taken first; if another program holds it, nothing is changed and the
 * result says `deferred`. Under the lease a durable journal is written before any file is moved, the damaged database and
 * its sidecars are moved into `damaged-…/` intact (resumable after a crash), and the newest verified backup that is proven
 * to belong to this workspace (pinned identity and folder) is restored. Encrypted, damaged, unverifiable or foreign
 * candidates are never chosen automatically: the outcome is `awaiting-choice` and the owner decides.
 */
export async function checkAndRecoverDatabase(
  workspaceDir: string,
  options: { dbPath?: string; now?: Date; busyTimeoutMs?: number } = {},
): Promise<RecoverDatabaseResult> {
  const dbPath = options.dbPath ?? join(workspaceDir, "solum.db");
  const probe = probeDatabase(dbPath, { busyTimeoutMs: options.busyTimeoutMs });
  const unfinished = readJournal(workspaceDir);
  const active = unfinished && unfinished.step !== "done" ? unfinished : null;
  if (!active && probe.status !== "fail") return { integrity: probe };
  const integrity: DatabaseIntegrityReport = probe.status === "fail" ? probe : {
    id: "database.integrity", status: "fail", message: "SQLite quick check found a database integrity problem or an unrecognized database format.", durationMs: probe.durationMs,
  };

  let result: RecoverDatabaseResult;
  try {
    result = await withRestoreLease(workspaceDir, () => new LeaseBusy(), async () => {
      // Read again inside the lease: another program may have finished a recovery meanwhile.
      const inside = readJournal(workspaceDir);
      const pending = inside && inside.step !== "done" ? inside : null;
      const liveProbe = probeDatabase(dbPath, { busyTimeoutMs: options.busyTimeoutMs });
      if (!pending && liveProbe.status !== "fail") return { integrity: liveProbe };
      const now = options.now ?? new Date();
      const journal: RecoveryJournal = pending ?? {
        version: 1, at: now.toISOString(), damagedDir: newDamagedDir(workspaceDir, now),
        files: SIDECARS.map((suffix) => `solum.db${suffix}`).filter((file) => existsSync(join(workspaceDir, file))),
        step: "moving",
      };
      if (!pending) {
        await mkdir(join(workspaceDir, journal.damagedDir), { recursive: true, mode: 0o700 });
        // Durable before the first file moves: a stop right after this resumes from here instead of skipping.
        writeJournal(workspaceDir, journal);
      }
      await resumeMoves(workspaceDir, journal, dbPath);
      if (journal.step === "moving") {
        journal.step = "moved";
        writeJournal(workspaceDir, journal);
      }
      await decide(workspaceDir, journal);
      const recovery: DatabaseRecovery = {
        at: journal.at, outcome: journal.outcome!, damagedDir: journal.damagedDir,
        ...(journal.backup && { backup: journal.backup }), ...(journal.reason && { reason: journal.reason }), ...(journal.candidate && { candidate: journal.candidate }),
      };
      return { integrity, recovery };
    });
    return result;
  } catch (error) {
    if (error instanceof LeaseBusy) return { integrity, deferred: "lease-busy" };
    throw error;
  }
}
