import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { refusalsIn, restorePermissions } from "../security/permissions.js";
import { textOf, told, type SolumText } from "../texts.js";
import {
  backupFolder, backupPath, BackupError, cannotFlush, clearDatabaseCopy, CONNECTED_DIRS_KEY, copyPrivate, DATABASE, MEMORY_FOLDERS, openBackup, PLUGIN_DIRS_KEY, readManifest, StaleBackupError, summary, verifyFolder,
  type BackupSummary, type OpenedBackup,
} from "./backup.js";
import { ENCRYPTION_KEY, isKey } from "./encryption.js";
import { narrower, setText } from "./restoredSettings.js";
import { RECORDINGS_FOLDER } from "../meetings/recordings.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { closeRestoredInbox } from "../adapters/agentInbox.js";
import { FOREST_AGENT_KEY } from "../memory/forestAgent.js";
import { NO_PIPELINES, pipelinesIn, restoredPipelines } from "../scheduler/pipeline.js";

/** Everything of a workspace that a backup replaces. Passwords of messengers and Solum's locks stay as they are. */
const ITEMS = [DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`, "uploads", RECORDINGS_FOLDER, ...MEMORY_FOLDERS];

/** `restore` in the workspace holds `state.json` and the checked copy of the backup that it names. Anything else in there is left over. */
interface RestoreState {
  backup: BackupSummary;
  /** The folder in `restore` with the copy. */
  copy: string;
  /**
   * Of an encrypted backup: the digest of the copy, which is a plain backup, and the public key that it was locked to. The start that
   * puts it in place needs no passphrase then, and nothing that could open the backup is kept for it.
   */
  opened?: { digest: string; recipient: string };
  /** Where the workspace of before goes. */
  aside: string;
  /** How far the exchange is. A start after a crash goes on from here. */
  step: "ready" | "setting_aside" | "moving_in" | "done";
  problem?: string;
  /** The same by its key, when it is one of Solum's. */
  problemText?: SolumText;
  /** Plugins that the backup knew and that were not started, because this workspace did not have them. */
  pluginsLeftOut?: string[];
  /** Settings that allow less than in the backup, because this workspace did, such as "connections.mcpServerEnabled". */
  settingsKept?: string[];
  /** The names of MCP servers that are off, or allow less than in the backup. */
  serversOff?: string[];
  /** The ids of chats that ask another model than in the backup, or stay on this computer. */
  chatsKept?: string[];
  /** The same for memory folders outside the workspace. */
  foldersLeftOut?: string[];
  /** The ids of jobs that the backup had on and this workspace had off. They are off. */
  jobsOff?: string[];
  /** The same for the steps of a job, also when its settings let one reach further than those of this workspace did. By the user's name for them or Solum's. */
  stepsOff?: string[];
  /**
   * Set only when the owner confirmed this restore from a waiting database recovery. It is written in the same atomic
   * state publication as the ready restore (so a stop between preparing and resolving still resolves) and carries the
   * restore's own id, backup name and manifest digest plus the fingerprint of the recovery journal it answers. An older
   * or unrelated finished restore has no matching confirmation and never resolves a waiting journal by itself.
   */
  recoveryConfirmation?: { id: string; backup: string; digest: string; journal: string; at: string };
  finishedAt?: string;
}
/** `id` stands for this one restore. */
export type RestoreStatus = Omit<RestoreState, "step" | "copy" | "opened"> & { id: string; done: boolean };

/** What was on the screen when the user decided to restore. */
export interface SeenBackup {
  workspace: string;
  /** The setting. */
  folder: string;
  digest: string;
}

const ACTIVE_MEMORY_KEY = "memory.activeSystem";
const home = (workspaceDir: string) => join(workspaceDir, "restore");
const stateFile = (workspaceDir: string) => join(home(workspaceDir), "state.json");

function readState(workspaceDir: string): RestoreState | null {
  try {
    return JSON.parse(readFileSync(stateFile(workspaceDir), "utf8")) as RestoreState;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Nothing prepared: the folder is not there (yet), or a file of that name is in the way and there is no state.json in it.
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** Also a link that leads nowhere is in the way. */
const there = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Waits until a file or the names in a folder are on the disk. */
function flush(path: string, flags: "r" | "r+"): void {
  let fd: number | undefined;
  try {
    fd = openSync(path, flags);
    fsyncSync(fd);
  } catch (error) {
    if (!cannotFlush(error)) throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** In one step, so a crash leaves the old state or the new one. A random temporary name created exclusively, so a link
 * placed at a predictable name is never written through. */
function writeState(workspaceDir: string, state: RestoreState): void {
  const path = stateFile(workspaceDir);
  const tmp = `${path}.${randomUUID()}.new`;
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2), { flag: "wx", mode: 0o600 });
    flush(tmp, "r+");
    renameSync(tmp, path);
    flush(home(workspaceDir), "r");
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    throw error;
  }
}

/** A restore that waits for the next start, or the last one that was done. */
export function restoreStatus(workspaceDir: string): RestoreStatus | null {
  const state = readState(workspaceDir);
  if (!state) return null;
  const { step, copy, opened: _, ...rest } = state;
  return { ...rest, id: copy, done: step === "done" };
}

const started = () => told(BackupError, "This restore has started. Restart Solum to finish it.");

/** Between the old workspace and the new one there is none that anything could work on. */
export function assertNoExchange(workspaceDir: string): void {
  const step = readState(workspaceDir)?.step;
  if (step === "setting_aside" || step === "moving_in") throw started();
}

/** The workspaces whose restore lease this call chain already holds (work nested inside `withRestoreLease`). */
const leasesHeld = new AsyncLocalStorage<ReadonlySet<string>>();

/**
 * Only one program, and one request in it, works on the restore of a workspace. The lock goes away with whoever has it.
 * Work nested inside a `withRestoreLease` of this same call chain (a startup recovery that prepares and applies a restore
 * under its lease) runs under that lease instead of taking the lock again; another concurrent request does not.
 */
async function alone<T>(workspaceDir: string, busy: () => Error, work: () => Promise<T>): Promise<T> {
  const key = resolve(workspaceDir);
  if (leasesHeld.getStore()?.has(key)) return work();
  const lock = new DatabaseSync(join(workspaceDir, "restore.lock"));
  try {
    try {
      lock.exec("BEGIN EXCLUSIVE");
    } catch {
      throw busy();
    }
    const held = new Set(leasesHeld.getStore() ?? []);
    held.add(key);
    return await leasesHeld.run(held, work);
  } finally {
    lock.close();
  }
}

/**
 * Holds the workspace's restore lease while `work` runs: the same exclusive lock that preparing, applying and cancelling a
 * restore take. Another program that holds it makes this call throw `busy()`, before anything is changed.
 */
export async function withRestoreLease<T>(workspaceDir: string, busy: () => Error, work: () => Promise<T>): Promise<T> {
  return alone(workspaceDir, busy, work);
}
const busy = () => told(BackupError, "Another restore is being prepared or cancelled. Try again in a moment.");

/**
 * Checks a backup and copies it into the workspace. Nothing is replaced yet: the database is in use now, so that happens when
 * solumd starts the next time. Until then, `cancelRestore` takes it back. One that was prepared before stays until this one is
 * ready, also when this one fails. With `seen`, only exactly that backup is restored, and only in that workspace. An encrypted one
 * is decrypted here, so its passphrase is needed now and never again. With `confirmRecovery`, the state publication that makes
 * the restore ready also records the owner's recovery confirmation (restore id, backup, digest, journal fingerprint).
 */
export async function prepareRestore(db: Pick<OneDb, "workspaceDir">, folder: string, name: string, seen?: SeenBackup, passphrase?: string, options: { confirmRecovery?: { journal: string } } = {}): Promise<RestoreStatus> {
  const { workspaceDir } = db;
  // Before anything else, so that nobody can be told that there is nothing to cancel while this one is on its way.
  return alone(workspaceDir, busy, async () => {
    assertNoExchange(workspaceDir);
    const stale = () => told(StaleBackupError, "This backup, its folder or the workspace has changed since you looked at it. Nothing was prepared. Look at it again.");
    if (seen && (seen.workspace !== workspaceDir || seen.folder !== folder)) throw stale();
    const from = backupPath(await backupFolder(workspaceDir, folder), name);
    const shown = await readManifest(from);
    if (seen && seen.digest !== shown.digest) throw stale();
    let opened: OpenedBackup | undefined;
    if (shown.encrypted) {
      if (!passphrase) throw told(BackupError, "This backup is encrypted. Enter the passphrase that was set when it was made.");
      opened = await openBackup(from, shown.digest, passphrase);
    }
    const manifest = await verifyFolder(from);
    if (shown.digest !== manifest.digest) throw stale();
    const copy = `ready-${randomUUID()}`, dir = join(home(workspaceDir), copy);
    await removeLeftovers(workspaceDir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      let digest = manifest.digest;
      if (opened) digest = await opened.unpack(dir);
      else for (const path of [...manifest.files.map((file) => file.path), "manifest.json"]) await copyPrivate(join(from, path), join(dir, path));
      // What is used later is the copy, so the copy is what has to be right.
      if ((await verifyFolder(dir)).digest !== digest) throw stale();
      const base = `before-restore-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}`;
      let aside = base;
      for (let n = 2; there(join(workspaceDir, aside)); n++) aside = `${base}_${n}`;
      const backup = summary(name, manifest), { counts, outside, leftOut } = opened?.contents ?? backup;
      writeState(workspaceDir, {
        backup: { ...backup, counts, outside, leftOut }, copy, ...(opened && { opened: { digest, recipient: opened.recipient } }), aside, step: "ready",
        ...(options.confirmRecovery && {
          recoveryConfirmation: { id: copy, backup: name, digest: manifest.digest, journal: options.confirmRecovery.journal, at: new Date().toISOString() },
        }),
      });
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
    await removeLeftovers(workspaceDir);
    return restoreStatus(workspaceDir)!;
  });
}

/** Copies that no state names: of a restore that another one has replaced, or that was stopped before it was ready. */
async function removeLeftovers(workspaceDir: string): Promise<void> {
  const copy = readState(workspaceDir)?.copy;
  const names = await readdir(home(workspaceDir)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return []; });
  for (const name of names) if (name !== "state.json" && name !== copy) await rm(join(home(workspaceDir), name), { recursive: true, force: true });
}

/**
 * For the start: what a stop in the middle of a backup or of preparing a restore left in the workspace, which is not encrypted.
 * A restore that waits stays. Nothing may be making a backup.
 */
export async function clearBackupLeftovers(workspaceDir: string): Promise<void> {
  await clearDatabaseCopy(workspaceDir);
  if (there(home(workspaceDir))) await alone(workspaceDir, busy, () => removeLeftovers(workspaceDir));
}

/** Forgets a restore that waits, or the note about the last one. With an id, only that one. */
export async function cancelRestore(workspaceDir: string, id?: string): Promise<void> {
  await alone(workspaceDir, busy, async () => {
    assertNoExchange(workspaceDir);
    if (id !== undefined && readState(workspaceDir)?.copy !== id) throw told(StaleBackupError, "Another restore waits by now, or none. Nothing was cancelled. Look at it again.");
    // First what makes it one. A stop after this leaves a copy that the next one clears away.
    await rm(stateFile(workspaceDir), { force: true });
    await rm(home(workspaceDir), { recursive: true, force: true });
  });
}

/** SQLITE_CORRUPT (11) and SQLITE_NOTADB (26), also with extended error codes. */
function isDamaged(error: unknown): boolean {
  const failure = error as { errcode?: number; message?: string } | null;
  const code = typeof failure?.errcode === "number" ? failure.errcode & 0xff : undefined;
  return code === 11 || code === 26 || /malformed|not a database|corrupt/i.test(failure?.message ?? "");
}

/** Fails when any other program has the database open. Also writes everything into its main file. */
function closeDatabase(path: string): void {
  if (!existsSync(path)) return;
  const sqlite = new DatabaseSync(path);
  try {
    // Leaving WAL needs the database for itself.
    const mode = Object.values(sqlite.prepare("PRAGMA journal_mode = DELETE").get()!)[0];
    if (mode !== "delete") throw new Error("database is locked");
  } catch (error) {
    if (/locked|busy/i.test((error as Error).message)) {
      throw told(BackupError, "Another program is using this workspace, such as an agent that is connected through solum-mcp. Close it and restart Solum.");
    }
    // A damaged database cannot be open in a working program; the restore is meant to move it aside and replace it.
    if (isDamaged(error)) return;
    throw error;
  } finally {
    sqlite.close();
  }
}

/**
 * Puts a prepared restore in place. Only solumd calls this, before it opens anything. The workspace of before is moved into a
 * folder of its own and never deleted. When it cannot be moved, everything stays as it was and the restore waits.
 */
export async function applyRestore(workspaceDir: string): Promise<RestoreStatus | null> {
  if ((readState(workspaceDir)?.step ?? "done") === "done") return null;
  // Two that start at the same time would move each other's folders.
  return alone(workspaceDir, started, () => exchange(workspaceDir));
}

async function exchange(workspaceDir: string): Promise<RestoreStatus | null> {
  const state = readState(workspaceDir);
  if (!state || state.step === "done") return null;
  const ready = join(home(workspaceDir), state.copy), aside = join(workspaceDir, state.aside);
  const at = (dir: string, item: string) => join(dir, item);

  if (state.step === "ready" || state.step === "setting_aside") {
    try {
      if ((await verifyFolder(ready)).digest !== (state.opened ?? state.backup).digest) throw told(BackupError, "This backup is damaged: its manifest does not make sense.");
      delete state.problem;
      delete state.problemText;
      state.step = "setting_aside";
      writeState(workspaceDir, state);
      // Whoever opened it before the line above is noticed here, and whoever comes after it is turned away.
      closeDatabase(at(workspaceDir, DATABASE));
      requireReadable(at(ready, DATABASE), at(workspaceDir, DATABASE));
      mkdirSync(aside, { recursive: true, mode: 0o700 });
      for (const item of ITEMS) {
        if (there(at(workspaceDir, item)) && !there(at(aside, item))) renameSync(at(workspaceDir, item), at(aside, item));
      }
    } catch (error) {
      for (const item of ITEMS) if (there(at(aside, item)) && !there(at(workspaceDir, item))) renameSync(at(aside, item), at(workspaceDir, item));
      try {
        // Only when it is empty. Anything still in it has no other copy.
        rmdirSync(aside);
      } catch { /* It stays, or it was never made. */ }
      writeState(workspaceDir, { ...state, step: "ready", problem: (error as Error).message, problemText: textOf(error) });
      return restoreStatus(workspaceDir);
    }
    for (const dir of [aside, workspaceDir]) flush(dir, "r");
    state.step = "moving_in";
    writeState(workspaceDir, state);
  }
  // The old workspace is safe and the way back is closed, so from here on a restart only goes on.
  for (const item of ITEMS) if (existsSync(at(ready, item))) renameSync(at(ready, item), at(workspaceDir, item));
  // In place first: a changed copy would not pass its check after a crash.
  prepareDatabase(workspaceDir, at(aside, DATABASE), state);
  flush(workspaceDir, "r");
  rmSync(ready, { recursive: true, force: true });
  writeState(workspaceDir, { ...state, step: "done", finishedAt: new Date().toISOString() });
  return restoreStatus(workspaceDir);
}

function withDatabase<T>(path: string, look: (sqlite: DatabaseSync) => T): T {
  const sqlite = new DatabaseSync(path, { readOnly: true });
  try { return look(sqlite); } finally { sqlite.close(); }
}

/** As it is stored. */
const textIn = (sqlite: DatabaseSync, key: string) => sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value as string | undefined;
/** Nothing for one that cannot be read. */
const setting = (sqlite: DatabaseSync, key: string): unknown => { try { return JSON.parse(textIn(sqlite, key) ?? "null"); } catch { return null; } };
const dirs = (sqlite: DatabaseSync, key: string) => (setting(sqlite, key) ?? {}) as Record<string, string>;
const jobsOn = (sqlite: DatabaseSync) => sqlite.prepare("SELECT id FROM scheduler_jobs WHERE enabled = 1").all().map((row) => row.id as string);
/** What reaches beyond a workspace, decides about its backups, or was refused in it. */
const reaches = (sqlite: DatabaseSync) => ({ plugins: dirs(sqlite, PLUGIN_DIRS_KEY), folders: dirs(sqlite, CONNECTED_DIRS_KEY), jobs: jobsOn(sqlite), pipelines: pipelinesIn(sqlite), encryption: textIn(sqlite, ENCRYPTION_KEY), refusals: refusalsIn(sqlite) });

/** Reads all that `prepareDatabase` will read, while everything is as it was. There, a database that it cannot read would leave Solum without a workspace. */
function requireReadable(ready: string, before: string): void {
  withDatabase(ready, (sqlite) => {
    try {
      reaches(sqlite);
      narrower(sqlite, "");
    } catch {
      throw told(BackupError, "This backup is damaged: its database is not sound.");
    }
    readable(sqlite, before);
  });
}

/**
 * The database that this one takes the place of, or "" when there is none. One that is damaged cannot say what was allowed, so it
 * counts as none: Solum then allows what it starts with, as on a new computer. One that cannot be read for another reason throws.
 */
function readable(sqlite: DatabaseSync, before: string): string {
  if (!existsSync(before)) return "";
  try {
    withDatabase(before, reaches);
    narrower(sqlite, before);
    return before;
  } catch (error) {
    if (isDamaged(error)) return "";
    throw error;
  }
}

/**
 * Makes an old state safe to go on from. A connected chat would answer everything that came in since the backup, so messengers
 * are off until the user turns them on, which starts at the newest message. The inbox for agents is closed, and no token is good.
 * What reaches beyond the workspace is on only if this workspace already had it on: plugins, which are programs, and memory
 * folders, each from the same place, and jobs with their steps, which may reach no further than before. So a backup from
 * elsewhere starts nothing and opens nothing by itself. The folder for backups stays the one of now, and so do how many stay in
 * it and their encryption. Only a workspace that never had an answer to that last one takes that of an encrypted backup, if it is
 * locked with the very key that the user has just opened. Otherwise it would go on without encryption, and nobody would have said so.
 */
function prepareDatabase(workspaceDir: string, before: string, state: RestoreState): void {
  const sqlite = new DatabaseSync(join(workspaceDir, DATABASE));
  try {
    const old = readable(sqlite, before);
    const now = old ? withDatabase(old, reaches) : { plugins: {}, folders: {}, jobs: [], pipelines: NO_PIPELINES, encryption: undefined, refusals: [] };
    // Everything that has no code of its own below, as `RESTORED` says. First and by itself, so that the rest sees the settings as they
    // will be. The same again after a stop changes nothing.
    const kept = narrower(sqlite, old);
    const add = (list: string[] | undefined, more: string[]) => { const both = [...new Set([...list ?? [], ...more])]; return both.length ? both : undefined; };
    Object.assign(state, { settingsKept: add(state.settingsKept, kept.settings), serversOff: add(state.serversOff, kept.servers), chatsKept: add(state.chatsKept, kept.chats) });
    writeState(workspaceDir, state);
    sqlite.exec("BEGIN IMMEDIATE");
    kept.write();
    sqlite.exec("COMMIT");

    const split = (key: string, known: Record<string, string>) => {
      const all = Object.entries(dirs(sqlite, key));
      return { kept: Object.fromEntries(all.filter(([id, dir]) => known[id] === dir)), out: all.filter(([id, dir]) => known[id] !== dir) };
    };
    const plugins = split(PLUGIN_DIRS_KEY, now.plugins), folders = split(CONNECTED_DIRS_KEY, now.folders);
    const jobs = jobsOn(sqlite).filter((id) => !now.jobs.includes(id));
    const pipelines = restoredPipelines(sqlite, now.pipelines);
    state.pluginsLeftOut = add(state.pluginsLeftOut, plugins.out.map(([id]) => id));
    state.foldersLeftOut = add(state.foldersLeftOut, folders.out.map(([, dir]) => dir));
    state.jobsOff = add(state.jobsOff, jobs);
    state.stepsOff = add(state.stepsOff, pipelines.off);
    // Written down first. After a stop below, the database no longer tells what was taken out of it.
    writeState(workspaceDir, state);

    sqlite.exec("BEGIN IMMEDIATE");
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'channel_connections'").get()) sqlite.exec("UPDATE channel_connections SET enabled = 0");
    restorePermissions(sqlite, now.refusals);
    closeRestoredInbox(sqlite);
    // Chats go to a forest only after a new yes.
    sqlite.prepare("DELETE FROM settings WHERE key = ?").run(FOREST_AGENT_KEY);
    // The window that recorded has to begin anew. What this one has can be finished.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'recordings'").get()) sqlite.prepare("UPDATE recordings SET lease = ?").run(randomUUID());
    for (const id of jobs) sqlite.prepare("UPDATE scheduler_jobs SET enabled = 0 WHERE id = ?").run(id);
    pipelines.write();
    const set = (key: string, value: unknown) => setText(sqlite, key, JSON.stringify(value));
    // Also in the place of one that cannot be read.
    for (const [key, { kept }] of [[PLUGIN_DIRS_KEY, plugins], [CONNECTED_DIRS_KEY, folders]] as const) if (textIn(sqlite, key) !== undefined) set(key, kept);
    // As it is stored, so that one that cannot be read still stops backups instead of making plain ones.
    const from = setting(sqlite, ENCRYPTION_KEY), encryption = now.encryption ?? (isKey(from) && from.recipient === state.opened?.recipient ? textIn(sqlite, ENCRYPTION_KEY) : undefined);
    if (encryption === undefined) sqlite.prepare("DELETE FROM settings WHERE key = ?").run(ENCRYPTION_KEY);
    else setText(sqlite, ENCRYPTION_KEY, encryption);
    const active = setting(sqlite, ACTIVE_MEMORY_KEY);
    // What an app still shows is of the workspace from before.
    set(GENERATION_KEY, randomUUID());
    if (plugins.out.some(([id]) => active === `custom:${id}`)) set(ACTIVE_MEMORY_KEY, "memory-forest");
    sqlite.exec("COMMIT");
  } finally {
    sqlite.close();
  }
}
