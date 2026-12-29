import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { told } from "../texts.js";
import { backupFolder, BackupError, StaleBackupError, verifyFolder } from "../backup/backup.js";
import { applyRestore, prepareRestore, restoreStatus, withRestoreLease } from "../backup/restore.js";
import { readBackupFolder } from "./backupFolderPointer.js";
import { checkDatabaseIntegrity, type DatabaseIntegrityResult } from "./integrity.js";
import { canonicalWorkspaceFolder, readWorkspaceIdentity } from "./workspaceIdentity.js";

// Startup database integrity check and recovery (#240, part 2). The read-only quick check itself is the helper of #264
// (`./integrity.ts`); this module opens its own read-only connection, applies the result and, when the live database is
// damaged, recovers it under the restore lease with a durable journal. A recovery that needs the owner's choice stops in
// an awaiting state: no workspace database is opened until the owner restores a backup or explicitly chooses to continue
// with an empty workspace.

export type DatabaseIntegrityStatus = "pass" | "fail" | "skipped";
export type DatabaseIntegrityReason = "missing" | "busy" | "read-only" | "unreadable" | "disabled" | "not-daemon";

/** The result of #264's helper, with why a skipped check did not run. */
export type DatabaseIntegrityReport = DatabaseIntegrityResult & { reason?: DatabaseIntegrityReason };

export type RecoveryOutcome = "restored" | "empty" | "awaiting-choice";
export type RecoveryReason =
  | "identity-unverified" | "backup-identity-mismatch" | "encrypted" | "backup-damaged" | "restore-failed"
  | "folder-unavailable" | "journal-invalid" | "recovery-incomplete";

/** What happened to a damaged database at start, kept for the app and for the user. */
export interface DatabaseRecovery {
  at: string;
  outcome: RecoveryOutcome;
  /** Folder inside the workspace that holds the damaged solum.db and its sidecars (absent when the journal cannot be trusted). */
  damagedDir?: string;
  /** Set when a verified, owned backup was restored. `createdAt` is missing from one that an older version has restored. */
  backup?: { name: string; folder: string; createdAt?: string };
  /** For `awaiting-choice`: why automatic recovery stopped and the owner has to choose. */
  reason?: RecoveryReason;
  /** The backup that needs the owner, such as an encrypted one that needs its passphrase. */
  candidate?: string;
  /** The backup folder that was considered, so the waiting state can list its backups without a database. */
  folder?: string;
  /** The owner's explicit choice that ended an awaiting state: continuing with an empty workspace. */
  chosen?: "empty";
  /** When the damaged files were last written. What came after the backup and up to then is not in it. */
  changedAt?: string;
  /** When the user has read the notice about it. */
  seenAt?: string;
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
/** The database file and the SQLite sidecars: the only names a journal may move, and only at the workspace root. */
const OWNED_FILES = ["solum.db", "solum.db-wal", "solum.db-shm", "solum.db-journal"] as const;
const DAMAGED_DIR_NAME = /^damaged-\d{8}-\d{6}(_\d+)?$/;
const BACKUP_NAME = /^solum-backup-\d{8}-\d{6}(-\d{1,3})?$/;
const OUTCOMES: readonly RecoveryOutcome[] = ["restored", "empty", "awaiting-choice"];
const REASONS: readonly RecoveryReason[] = [
  "identity-unverified", "backup-identity-mismatch", "encrypted", "backup-damaged", "restore-failed",
  "folder-unavailable", "journal-invalid", "recovery-incomplete",
];

interface RecoveryJournal {
  version: 1;
  at: string;
  damagedDir: string;
  /** File names inside damagedDir: the database and the sidecars that were there when this recovery began. */
  files: string[];
  step: "moving" | "moved" | "done";
  outcome?: RecoveryOutcome;
  reason?: RecoveryReason;
  backup?: { name: string; folder: string; createdAt?: string };
  candidate?: string;
  folder?: string;
  /** The owner's explicit choice that ends an awaiting-choice state. */
  resolved?: "empty" | "restore";
}

const journalPath = (workspaceDir: string) => join(workspaceDir, RECOVERY_JOURNAL_FILE);
const skippedMessage = "SQLite quick check could not complete. Check access, locks and compatibility before retrying.";

type JournalReading =
  | { kind: "absent" }
  | { kind: "valid"; journal: RecoveryJournal }
  | { kind: "invalid" };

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

/** Writes a small owned file: random exclusive temporary name, flushed, renamed over the name, folder flushed. */
function writeOwnFile(workspaceDir: string, path: string, text: string): void {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
    const fd = openSync(tmp, "r+");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
    try {
      const dir = openSync(workspaceDir, "r");
      try { fsyncSync(dir); } finally { closeSync(dir); }
    } catch { /* Some filesystems cannot flush a folder. */ }
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    throw error;
  }
}

/**
 * Writes the journal as Solum's own file through the exclusive random-temp path: a symbolic link or file placed at the
 * temporary name by someone else makes the write fail rather than being written through. A stop in the middle leaves the
 * old journal or none.
 */
function writeJournal(workspaceDir: string, journal: RecoveryJournal): void {
  writeOwnFile(workspaceDir, journalPath(workspaceDir), JSON.stringify(journal, null, 2));
}

const isOwnedFile = (value: unknown): value is string => typeof value === "string" && (OWNED_FILES as readonly string[]).includes(value);

/**
 * Reads and validates the recovery journal. Anything that is there but is not exactly a journal Solum wrote — a link, a
 * broken file, a path escaping the workspace, a file name that is not the database or a sidecar, an unknown step, outcome,
 * reason or choice — is `invalid` and handled fail-closed: nothing is moved or opened on its word.
 */
function readJournal(workspaceDir: string): JournalReading {
  const path = journalPath(workspaceDir);
  let info;
  try {
    info = lstatSync(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "absent" } : { kind: "invalid" };
  }
  if (!info.isFile() || info.isSymbolicLink()) return { kind: "invalid" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { kind: "invalid" };
  }
  if (typeof parsed !== "object" || parsed === null) return { kind: "invalid" };
  const j = parsed as Record<string, unknown>;
  if (j.version !== JOURNAL_VERSION || typeof j.at !== "string" || Number.isNaN(Date.parse(j.at))) return { kind: "invalid" };
  if (typeof j.damagedDir !== "string" || !DAMAGED_DIR_NAME.test(j.damagedDir)) return { kind: "invalid" };
  if (!Array.isArray(j.files) || !j.files.every(isOwnedFile)) return { kind: "invalid" };
  if (new Set(j.files).size !== j.files.length) return { kind: "invalid" };
  if (j.step !== "moving" && j.step !== "moved" && j.step !== "done") return { kind: "invalid" };
  if (j.outcome !== undefined && !(OUTCOMES as readonly unknown[]).includes(j.outcome)) return { kind: "invalid" };
  if (j.step === "done" && j.outcome === undefined) return { kind: "invalid" };
  if (j.reason !== undefined && !(REASONS as readonly unknown[]).includes(j.reason)) return { kind: "invalid" };
  if (j.resolved !== undefined && j.resolved !== "empty" && j.resolved !== "restore") return { kind: "invalid" };
  if (j.candidate !== undefined && (typeof j.candidate !== "string" || !BACKUP_NAME.test(j.candidate))) return { kind: "invalid" };
  if (j.folder !== undefined && typeof j.folder !== "string") return { kind: "invalid" };
  if (j.backup !== undefined) {
    const backup = j.backup as { name?: unknown; folder?: unknown } | null;
    if (typeof backup !== "object" || backup === null || typeof backup.name !== "string" || !BACKUP_NAME.test(backup.name) || typeof backup.folder !== "string") {
      return { kind: "invalid" };
    }
  }
  return { kind: "valid", journal: j as unknown as RecoveryJournal };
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

/** The newest existing `damaged-…/` folder in the workspace, if any. */
function latestDamagedDirName(workspaceDir: string): string | undefined {
  try {
    return readdirSync(workspaceDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && DAMAGED_DIR_NAME.test(entry.name))
      .map((entry) => entry.name).sort().reverse()[0];
  } catch {
    return undefined;
  }
}

const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** A journal or workspace state that cannot be acted on safely; handled fail-closed as `journal-invalid`. */
class JournalInvalid extends Error {}

/** The files at the workspace root that this recovery moves: the database and its sidecars, only regular files. */
function rootDatabaseFiles(workspaceDir: string): string[] {
  const files: string[] = [];
  for (const suffix of SIDECARS) {
    const file = `solum.db${suffix}`;
    const info = entry(join(workspaceDir, file));
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink()) throw new JournalInvalid(`${file} is not a regular file`);
    files.push(file);
  }
  return files;
}

/**
 * Moves the named files of a journal from the workspace root into damagedDir. Idempotent: what is already moved stays.
 * Only the validated owned file names at the root are moved, never a link and never a directory; a damagedDir that is a
 * link or not a directory aborts the recovery instead of being written into.
 */
async function resumeMoves(workspaceDir: string, journal: RecoveryJournal): Promise<void> {
  const dir = join(workspaceDir, journal.damagedDir);
  const existing = entry(dir);
  if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) throw new JournalInvalid(`${journal.damagedDir} is not a directory`);
  } else {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  for (const file of journal.files) {
    if (!isOwnedFile(file)) throw new JournalInvalid(`unexpected file ${file}`);
    const at = join(workspaceDir, file);
    const info = entry(at);
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink()) throw new JournalInvalid(`${file} is not a regular file`);
    const to = join(dir, file);
    if (entry(to)) {
      // Both exist: the copy already in damagedDir is kept, the one still at the root gets its own name beside it.
      await rename(at, `${to}.${randomUUID()}`);
      continue;
    }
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

/**
 * When the damaged database or its log was last written, by the time that the disk has for them. Moving them keeps that time.
 * Without a folder they are still in the workspace. Undefined when it cannot be told.
 */
export function damagedFilesChangedAt(workspaceDir: string, damagedDir = ""): string | undefined {
  const times = ["solum.db", "solum.db-wal"].flatMap((file) => {
    const info = entry(join(workspaceDir, damagedDir, file));
    return info?.isFile() && info.size > 0 ? [info.mtimeMs] : [];
  });
  return times.length ? new Date(Math.max(...times)).toISOString() : undefined;
}

class LeaseBusy extends Error {}

function recoveryOf(journal: RecoveryJournal): DatabaseRecovery {
  return {
    at: journal.at,
    outcome: journal.outcome ?? "awaiting-choice",
    ...(journal.damagedDir && { damagedDir: journal.damagedDir }),
    ...(journal.backup && { backup: journal.backup }),
    ...(journal.reason && { reason: journal.reason }),
    ...(journal.candidate && { candidate: journal.candidate }),
    ...(journal.folder && { folder: journal.folder }),
    ...(journal.resolved === "empty" && { chosen: "empty" as const }),
  };
}

async function decide(workspaceDir: string, journal: RecoveryJournal): Promise<void> {
  const damagedDb = join(workspaceDir, journal.damagedDir, "solum.db");
  const remembered = readSettingFromDatabase(damagedDb, "advanced.backupDir");
  // The pointer beside the workspace is Solum's own file and wins; the damaged database is only a second memory of it.
  const configured = readBackupFolder(workspaceDir) ?? (typeof remembered === "string" && remembered.trim() ? remembered : null);
  const finish = (outcome: RecoveryOutcome, extra: Partial<Pick<RecoveryJournal, "reason" | "backup" | "candidate" | "folder">> = {}) => {
    journal.step = "done";
    journal.outcome = outcome;
    journal.reason = extra.reason;
    journal.backup = extra.backup;
    journal.candidate = extra.candidate;
    journal.folder = extra.folder;
    writeJournal(workspaceDir, journal);
  };
  if (!configured) return finish("empty");
  let root: string;
  try {
    root = await backupFolder(workspaceDir, configured);
  } catch {
    return finish("awaiting-choice", { reason: "folder-unavailable", folder: configured });
  }
  let names: string[];
  try {
    names = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && BACKUP_NAME.test(entry.name)).map((entry) => entry.name).sort().reverse();
  } catch {
    return finish("awaiting-choice", { reason: "folder-unavailable", folder: root });
  }
  if (names.length === 0) return finish("empty", { folder: root });

  // Ownership has to be proven by the identity pinned beside the workspace; the damaged database cannot be trusted or read.
  // Both folders are compared in canonical form, so a workspace reached through a symlink alias (such as /var ->
  // /private/var on macOS) still matches the real path that was pinned for it.
  const identity = readWorkspaceIdentity(workspaceDir);
  if (!identity || canonicalWorkspaceFolder(identity.folder) !== canonicalWorkspaceFolder(workspaceDir)) {
    return finish("awaiting-choice", { reason: "identity-unverified", folder: root });
  }

  let sawDamaged = false;
  let sawMismatch = false;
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
      return finish("awaiting-choice", { reason: "encrypted", candidate: name, folder: root });
    }
    // The manifest is only a claim. The verified database in the backup has to carry this workspace's pinned id itself.
    if (readSettingFromDatabase(join(root, name, "solum.db"), "workspace.id") !== identity.workspaceId) {
      sawMismatch = true;
      continue;
    }
    try {
      // Bind the restore to the exact manifest digest that was just verified, so nothing can be swapped in between.
      await prepareRestore({ workspaceDir }, configured, name, { workspace: workspaceDir, folder: configured, digest: manifest.digest });
    } catch (error) {
      if (error instanceof StaleBackupError) {
        // The backup, its folder or its manifest changed since the check above: not the verified copy any more.
        sawDamaged = true;
        continue;
      }
      return finish("awaiting-choice", { reason: "restore-failed", candidate: name, folder: root });
    }
    try {
      const applied = await applyRestore(workspaceDir);
      if (applied?.done && !applied.problem) return finish("restored", { backup: { name, folder: root, createdAt: manifest.createdAt } });
    } catch {
      // The restore did not happen. The damaged files stay in damagedDir; the owner can choose what to do.
    }
    return finish("awaiting-choice", { reason: "restore-failed", candidate: name, folder: root });
  }
  return finish("awaiting-choice", { reason: sawDamaged ? "backup-damaged" : sawMismatch ? "backup-identity-mismatch" : "identity-unverified", folder: root });
}

/**
 * The daemon's startup check (#240). A healthy database is left alone, except while a recovery waits for the owner's choice:
 * then the answer is `awaiting-choice` again and nothing is touched. When solum.db (or a recovery a stop left unfinished)
 * needs recovery, the restore lease of the workspace is taken first; if another program holds it, nothing is changed and the
 * result says `deferred`. Under the lease a durable journal is written before any file is moved, the damaged database and
 * its sidecars are moved into `damaged-…/` intact (resumable after a crash), and the newest verified backup that is proven
 * to belong to this workspace (pinned identity and folder, manifest id and the verified database's own id) is restored
 * bound to the exact manifest digest. Encrypted, damaged, unverifiable, foreign or mismatched candidates are never chosen
 * automatically: the outcome is `awaiting-choice` and the owner decides.
 */
export async function checkAndRecoverDatabase(
  workspaceDir: string,
  options: { dbPath?: string; now?: Date; busyTimeoutMs?: number } = {},
): Promise<RecoverDatabaseResult> {
  const dbPath = options.dbPath ?? join(workspaceDir, "solum.db");
  const probe = probeDatabase(dbPath, { busyTimeoutMs: options.busyTimeoutMs });
  const now = options.now ?? new Date();
  const failReport = (): DatabaseIntegrityReport => (probe.status === "fail" ? probe : {
    id: "database.integrity", status: "fail", message: "SQLite quick check found a database integrity problem or an unrecognized database format.", durationMs: probe.durationMs,
  });

  const reading = readJournal(workspaceDir);
  if (reading.kind === "invalid") {
    // A malformed or unsafe marker fails closed: nothing is moved, no database is opened.
    return { integrity: failReport(), recovery: { at: now.toISOString(), outcome: "awaiting-choice", reason: "journal-invalid" } };
  }
  const journal = reading.kind === "valid" ? reading.journal : null;
  if (journal?.step === "done" && journal.outcome === "awaiting-choice" && !journal.resolved) {
    // Still waiting for the owner's explicit choice from an earlier start: keep waiting, touch nothing.
    return { integrity: failReport(), recovery: recoveryOf(journal) };
  }
  if (journal?.step === "done" && journal.resolved === "empty" && probe.status !== "pass") {
    // The owner chose an empty workspace; the live database is created now and the notice is kept with it.
    return { integrity: probe, recovery: recoveryOf(journal) };
  }
  const active = journal && journal.step !== "done" ? journal : null;
  if (!active && probe.status !== "fail") return { integrity: probe };
  const integrity = failReport();

  try {
    return await withRestoreLease(workspaceDir, () => new LeaseBusy(), async () => {
      // Read again inside the lease: another program may have finished a recovery meanwhile.
      const inside = readJournal(workspaceDir);
      if (inside.kind === "invalid") {
        return { integrity, recovery: { at: now.toISOString(), outcome: "awaiting-choice", reason: "journal-invalid" as const } };
      }
      const inner = inside.kind === "valid" ? inside.journal : null;
      if (inner?.step === "done" && inner.outcome === "awaiting-choice" && !inner.resolved) {
        return { integrity, recovery: recoveryOf(inner) };
      }
      const pending = inner && inner.step !== "done" ? inner : null;
      const liveProbe = probeDatabase(dbPath, { busyTimeoutMs: options.busyTimeoutMs });
      if (!pending && liveProbe.status !== "fail") return { integrity: liveProbe };
      let journalToRun: RecoveryJournal;
      try {
        journalToRun = pending ?? {
          version: 1, at: now.toISOString(), damagedDir: newDamagedDir(workspaceDir, now),
          files: rootDatabaseFiles(workspaceDir),
          step: "moving",
        };
        if (!pending) {
          const dir = join(workspaceDir, journalToRun.damagedDir);
          const existing = entry(dir);
          if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new JournalInvalid("the damaged folder is not a directory");
          await mkdir(dir, { recursive: true, mode: 0o700 });
          // Durable before the first file moves: a stop right after this resumes from here instead of skipping.
          writeJournal(workspaceDir, journalToRun);
        }
        await resumeMoves(workspaceDir, journalToRun);
      } catch (error) {
        if (error instanceof JournalInvalid) {
          return { integrity, recovery: { at: now.toISOString(), outcome: "awaiting-choice", reason: "journal-invalid" as const } };
        }
        throw error;
      }
      if (journalToRun.step === "moving") {
        journalToRun.step = "moved";
        writeJournal(workspaceDir, journalToRun);
      }
      await decide(workspaceDir, journalToRun);
      return { integrity, recovery: recoveryOf(journalToRun) };
    });
  } catch (error) {
    if (error instanceof LeaseBusy) return { integrity, deferred: "lease-busy" };
    throw error;
  }
}

/**
 * The waiting recovery choice of a workspace, if any: an earlier awaiting-choice journal that is still unresolved, or an
 * untrusted journal marker. Cheap (one lstat and a small read, no database check); non-daemon opens (solum-mcp, one-shot
 * callers) use it so they never open or create a workspace database while the owner has not chosen.
 */
export function waitingRecoveryChoice(workspaceDir: string, now = new Date()): DatabaseRecovery | undefined {
  const reading = readJournal(workspaceDir);
  if (reading.kind === "invalid") return { at: now.toISOString(), outcome: "awaiting-choice", reason: "journal-invalid" };
  if (reading.kind === "absent") return undefined;
  const journal = reading.journal;
  // An interrupted recovery (the journal still says moving/moved) is not a workspace a one-shot open may write into either:
  // the damaged files may be half moved and the next daemon start has to resume it under the lease.
  if (journal.step !== "done") {
    return { at: journal.at, outcome: "awaiting-choice", reason: "recovery-incomplete", ...(journal.damagedDir && { damagedDir: journal.damagedDir }) };
  }
  if (journal.outcome === "awaiting-choice" && !journal.resolved) return recoveryOf(journal);
  return undefined;
}

/**
 * Ends an awaiting-choice state by the owner's explicit choice to continue with an empty workspace. Anything damaged that
 * is still at the workspace root is moved into a `damaged-…/` folder first (never deleted), the journal is marked resolved,
 * and the next start opens a new empty workspace with the notice. Takes the restore lease; throws when the workspace is not
 * waiting for a choice or another program holds the lease.
 */
export async function resolveRecoveryAsEmpty(workspaceDir: string, options: { now?: Date } = {}): Promise<DatabaseRecovery> {
  try {
    return await withRestoreLease(workspaceDir, () => new LeaseBusy(), async () => {
      const now = options.now ?? new Date();
      const reading = readJournal(workspaceDir);
      if (reading.kind === "valid") {
        const journal = reading.journal;
        if (journal.step === "done" && journal.resolved === "empty") return recoveryOf(journal);
        if (journal.step === "done" && (journal.outcome !== "awaiting-choice" || journal.resolved)) {
          throw new Error("The workspace is not waiting for a recovery choice.");
        }
        if (journal.step !== "done") {
          await resumeMoves(workspaceDir, journal);
          journal.step = "moved";
          writeJournal(workspaceDir, journal);
        }
        journal.step = "done";
        journal.outcome = "empty";
        journal.resolved = "empty";
        journal.reason = undefined;
        journal.candidate = undefined;
        journal.backup = undefined;
        writeJournal(workspaceDir, journal);
        return recoveryOf(journal);
      }
      if (reading.kind === "absent") throw new Error("The workspace is not waiting for a recovery choice.");
      // An untrusted journal: start a fresh one for whatever damaged files are still at the root (fail closed on links).
      const journal: RecoveryJournal = {
        version: 1, at: now.toISOString(), damagedDir: newDamagedDir(workspaceDir, now), files: rootDatabaseFiles(workspaceDir), step: "moving",
      };
      const dir = join(workspaceDir, journal.damagedDir);
      const existing = entry(dir);
      if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new JournalInvalid("the damaged folder is not a directory");
      await mkdir(dir, { recursive: true, mode: 0o700 });
      writeJournal(workspaceDir, journal);
      await resumeMoves(workspaceDir, journal);
      journal.step = "done";
      journal.outcome = "empty";
      journal.resolved = "empty";
      writeJournal(workspaceDir, journal);
      return recoveryOf(journal);
    });
  } catch (error) {
    if (error instanceof LeaseBusy) throw told(BackupError, "Another restore is being prepared or cancelled. Try again in a moment.");
    if (error instanceof JournalInvalid) throw told(BackupError, "Solum could not set the damaged files aside, because there is a link or a folder where a file should be: {reason}. Nothing was deleted.", { reason: error.message });
    throw error;
  }
}

/**
 * Marks an awaiting-choice journal as resolved after the owner's prepared restore was put in place. Keeps the journal
 * (and the damaged folder it names) as the record of what happened. An untrusted marker is replaced by a valid resolved
 * journal, so a confirmed restore also ends a `journal-invalid` waiting state instead of holding the restored workspace
 * in recovery-only forever. Does nothing when there is no waiting or unfinished journal.
 */
export function markRecoveryResolvedByRestore(workspaceDir: string, now = new Date()): void {
  const reading = readJournal(workspaceDir);
  try {
    if (reading.kind === "invalid") {
      writeJournal(workspaceDir, {
        version: 1, at: now.toISOString(), damagedDir: latestDamagedDirName(workspaceDir) ?? `damaged-${stamp(now)}`, files: [],
        step: "done", outcome: "awaiting-choice", resolved: "restore",
      });
      return;
    }
    if (reading.kind !== "valid") return;
    const journal = reading.journal;
    if (journal.step !== "done" || journal.outcome !== "awaiting-choice" || journal.resolved) return;
    journal.resolved = "restore";
    writeJournal(workspaceDir, journal);
  } catch {
    // The restore itself succeeded; a journal that cannot be updated must not block the healthy restored database.
  }
}

/**
 * Fingerprint of the recovery journal file as it is now (sha256 of its bytes, or a marker for absent/unreadable/link), so
 * a confirmed restore is bound to the exact waiting journal it answers: a later, different journal never matches it.
 */
export function recoveryJournalFingerprint(workspaceDir: string): string {
  const path = journalPath(workspaceDir);
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) return `not-a-file:${info.isSymbolicLink() ? "link" : "other"}`;
    return `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable";
  }
}

/**
 * Ends an awaiting-choice (or untrusted-journal) recovery from the restore state itself: the finished restore must carry
 * the owner's recovery confirmation (written atomically with the ready state by prepareRestore, so a stop between
 * preparing and resolving still works), the confirmation must match that restore's own id, backup name and digest, and
 * its journal fingerprint must be the journal that is still waiting now. An older, unrelated or unconfirmed finished
 * restore never resolves a waiting journal on its own. Returns true when the journal was resolved by this call.
 */
export function resolveRecoveryAfterRestore(workspaceDir: string, now = new Date()): boolean {
  let status;
  try {
    status = restoreStatus(workspaceDir);
  } catch {
    return false;
  }
  if (!status?.done) return false;
  const confirmation = status.recoveryConfirmation;
  if (!confirmation) return false;
  if (confirmation.id !== status.id || confirmation.backup !== status.backup.name || confirmation.digest !== status.backup.digest) return false;
  if (confirmation.journal !== recoveryJournalFingerprint(workspaceDir)) return false;
  markRecoveryResolvedByRestore(workspaceDir, now);
  return true;
}
