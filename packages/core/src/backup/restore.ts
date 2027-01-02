import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { endRestoredSpace, isDiskFull, requireRoom, roomOn, type ReadRoom } from "../db/diskSpace.js";
import type { OneDb } from "../db/oneDb.js";
import { clearRestoredAsks } from "../security/agentAsks.js";
import { clearRestoredForestGrants } from "../memory/forestGrants.js";
import { clearRestoredForestProposals } from "../memory/forestProposals.js";
import { clearRestoredConnectors } from "../connectors/connectorStore.js";
import { clearRestoredOutages } from "../connectors/outages.js";
import { clearRestoredPickedDriveFiles } from "../connectors/pickedDriveFiles.js";
import { clearRestoredConnectionGrants } from "../connectors/connectionGrants.js";
import { clearRestoredCliPermissions } from "../models/cliPermissionStore.js";
import { clearRestoredApiKeys } from "../models/apiKeys.js";
import { refusalsIn, restorePermissions, type PermissionGrant } from "../security/permissions.js";
import { textOf, told, type SolumText } from "../texts.js";
import type { McpToolChoice } from "../adapters/mcpServers.js";
import {
  backupFolder, backupPath, BackupError, cannotFlush, clearDatabaseCopy, CONNECTED_DIRS_KEY, copyPrivate, DATABASE, MEMORY_FOLDERS, openBackup, PLUGIN_DIRS_KEY, readManifest, StaleBackupError, summary, verifyFolder,
  type BackupSummary, type OpenedBackup,
} from "./backup.js";
import { ENCRYPTION_KEY, isKey } from "./encryption.js";
import { FileCount, onDatabase, REMOVING, type OnStart } from "./progress.js";
import { narrower } from "./restoredSettings.js";
import { RECORDINGS_FOLDER } from "../meetings/recordings.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { SEARCH_INDEX_SQL } from "../db/searchIndex.js";
import { exactRecoveryJournal, recoveryJournalFingerprint } from "../db/recoveryJournal.js";
import { pinnedWorkspaceId } from "../db/workspaceIdentity.js";
import { switchOffRestoredPlugins } from "../appPlugins/note.js";
import { closeRestoredInbox } from "../adapters/agentInbox.js";
import { clearRestoredLocalAgents } from "../adapters/localAgents.js";
import { INCOGNITO_KEY } from "../incognito/session.js";
import { MODEL_DOWNLOADS_KEY } from "../models/modelName.js";
import { PROGRAMS } from "../models/programNames.js";
import { endRestoredDevices } from "../adapters/devices.js";
import { restoreRights, rightsIn } from "../team/restore.js";
import { APPLE_CONTACTS_KEY } from "../connectors/appleContacts.js";
import { APPLE_MAIL_KEY } from "../connectors/appleMail.js";
import { CAPTURE_CONSENT_KEY } from "../capture/captureConsent.js";
import { SPEECH_PROGRAM_KEY } from "../models/speechProgram.js";
import { TELEMETRY_CONSENT_KEY } from "../telemetry/consent.js";
import { purgeTelemetryFiles } from "../telemetry/store.js";
import { MEETING_WATCH_KEY } from "../meetings/meetingWatch.js";
import { APPLE_LOCATION_KEY } from "../connectors/appleLocation.js";
import { HOME_LOOKS_KEY } from "../connectors/homeLooks.js";
import { APPLE_NOTES_KEY } from "../connectors/appleNotes.js";
import { FOREST_AGENT_KEY } from "../memory/forestAgent.js";
import { NO_PIPELINES, pipelinesIn, restoredPipelines } from "../scheduler/pipeline.js";
import { DEFAULT_SOLUM_SETTINGS, isDefaultSetting, MODEL_ROLES, settingsIn } from "../settings/settings.js";
import { replaceFileSync } from "../replaceFile.js";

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
  /** The ids of saved answer eval cases that nobody answers now, because this workspace did not have the same ones with that model. */
  casesHere?: string[];
  /** The previous database could not establish current consent. No backed-up authorization is revived. */
  consentReset?: boolean;
  /** The same for memory folders outside the workspace. */
  foldersLeftOut?: string[];
  /** The ids of jobs that the backup had on and this workspace had off. They are off. */
  jobsOff?: string[];
  /** The ids of jobs that are on and keep the times that they had in this workspace, which are not those of the backup. */
  jobTimesKept?: string[];
  /** The same for the steps of a job, also when its settings let one reach further than those of this workspace did. By the user's name for them or Solum's. */
  stepsOff?: string[];
  /**
   * Set only when the owner confirmed this restore from a waiting database recovery. It is written in the same atomic
   * state publication as the ready restore (so a stop between preparing and resolving still resolves) and carries the
   * restore's own id, backup name and manifest digest plus the fingerprint of the recovery journal it answers. An older
   * or unrelated finished restore has no matching confirmation and never resolves a waiting journal by itself.
   */
  recoveryConfirmation?: { id: string; backup: string; digest: string; journal: string; workspaceId?: string; at: string };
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

/** Copying it can take longer than a start may say nothing. */
const LARGE = 64 * 1024 * 1024;
const ACTIVE_MEMORY_KEY = "memory.activeSystem", BACKUP_KEYS = ["advanced.backupDir", "advanced.backupsKept"];
/** What lets somebody else in or something out, with the value that stops it. */
const SWITCHED_OFF: readonly (readonly [key: string, off: unknown])[] = [
  ["connections.mcpServerEnabled", false], ["connections.mcpHttpEnabled", false], ["connections.repriseCaptureEnabled", false],
  ["connections.agentTimelineEnabled", false], ["privacy.gateStrictness", "strict"],
  ["privacy.privateMode", true], ["privacy.privateLocalOnly", true], ["models.routingMode", "manual"], ["models.defaultProvider", "solum-local"],
  ["connections.tailscaleBridgeEnabled", false], ["scheduler.enabled", false], ["scheduler.briefModel", ""], ["memory.autoIndexCaptures", false],
  ["privacy.homeLocalOnly", true], ["privacy.homeWebSearch", false], ["models.autoTaskProposals", false],
  ["models.autoFallbackOnRateLimit", false], ["models.whenOffline", "tell"],
  ["privacy.skipSecureFields", true], ["privacy.scrubCaptures", true], ["privacy.flagSuspiciousDirectives", true],
  ["privacy.meetingAutoSummary", "off"], ["privacy.keepSentText", false], ["privacy.telemetryShare", false], ["privacy.telemetryCollectionAuthorized", false],
  // A picture of the screen going to a model outside this computer (#520): without a consent that can be read, ask again.
  ["privacy.pictureOutside", ""],
  ["general.voiceElsewhere", false], ["general.voiceSendOnRelease", false], ["general.voiceAnswers", false],
  ["general.quickWrite", false], ["general.quickWriteCleanUp", false],
];
/** A damaged or absent current database provides no consent, even when the backed-up setting was once enabled.
 * Preserve ordinary records/appearance/history, but require new user action before outward or automatic work. */
const UNKNOWN_CONSENT: typeof SWITCHED_OFF = [
  ...SWITCHED_OFF,
  ["privacy.telemetryAsked", false],
  ["models.providerPriority", []], ["models.providersOff", PROGRAMS], ["models.taskOverrides", DEFAULT_SOLUM_SETTINGS.models.taskOverrides],
  ["models.roles", Object.fromEntries(MODEL_ROLES.map((role) => [role, { ...DEFAULT_SOLUM_SETTINGS.models.roles[role], max: "light", order: ["solum-local"] }]))],
  ["models.tierModels", {}], ["models.quotaTurns", false],
  ["advanced.dataRetentionDays", 0], ["advanced.captureStorageLimitGB", 0], ["advanced.soundRetentionDays", 0], ["advanced.trashRetentionDays", 0], ["advanced.versionRetentionDays", 0],
];

/** What private mode takes out. A name of now goes on being taken out, whatever the backup knew. */
const PRIVATE_NAMES_KEY = "privacy.privateNames";
const home = (workspaceDir: string) => join(workspaceDir, "restore");
const stateFile = (workspaceDir: string) => join(home(workspaceDir), "state.json");
/** Beside the copy and not in it, because nothing that the manifest does not list may be in there. */
const checkedName = (copy: string) => `${copy}.checked`;
const keepFor = (workspaceDir: string, copy: string) => ({ file: join(home(workspaceDir), checkedName(copy)), copy });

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
    replaceFileSync(tmp, path);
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
export async function prepareRestore(db: Pick<OneDb, "workspaceDir">, folder: string, name: string, seen?: SeenBackup, passphrase?: string, options: { confirmRecovery?: { journal: string; workspaceId: string }; /** For a start that does this by itself. */ progress?: OnStart; read?: ReadRoom } = {}): Promise<RestoreStatus> {
  const { workspaceDir } = db;
  // Before anything else, so that nobody can be told that there is nothing to cancel while this one is on its way.
  return alone(workspaceDir, busy, async () => {
    assertNoExchange(workspaceDir);
    const stale = () => told(StaleBackupError, "This backup, its folder or the workspace has changed since you looked at it. Nothing was prepared. Look at it again.");
    const journalMatches = () => !options.confirmRecovery || (exactRecoveryJournal(options.confirmRecovery.journal) &&
      options.confirmRecovery.journal === recoveryJournalFingerprint(workspaceDir) &&
      !!options.confirmRecovery.workspaceId && options.confirmRecovery.workspaceId === pinnedWorkspaceId(workspaceDir));
    if (!journalMatches()) throw stale();
    if (seen && (seen.workspace !== workspaceDir || seen.folder !== folder)) throw stale();
    const from = backupPath(await backupFolder(workspaceDir, folder), name);
    const shown = await readManifest(from);
    if (options.confirmRecovery && shown.workspaceId !== options.confirmRecovery.workspaceId) throw stale();
    if (seen && seen.digest !== shown.digest) throw stale();
    let opened: OpenedBackup | undefined;
    if (shown.encrypted) {
      if (!passphrase) throw told(BackupError, "This backup is encrypted. Enter the passphrase that was set when it was made.");
      opened = await openBackup(from, shown.digest, passphrase);
    }
    // Before all of it is read, which takes long. The workspace of before is moved and not copied, so it needs no more room.
    await requireRoom([{ dir: workspaceDir, bytes: (opened?.contents ?? shown).files.reduce((sum, { bytes }) => sum + bytes, 0) }], { read: options.read ?? roomOn, Kind: BackupError });
    const tell = options.progress && ((progress: object) => options.progress!({ step: "restore", ...progress }));
    const manifest = await verifyFolder(from, { tell });
    if (shown.digest !== manifest.digest) throw stale();
    const copy = `ready-${randomUUID()}`, dir = join(home(workspaceDir), copy);
    tell?.({ quiet: REMOVING });
    await removeLeftovers(workspaceDir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      let digest = manifest.digest;
      if (opened) digest = await opened.unpack(dir);
      else {
        const count = tell && new FileCount(manifest.files, tell);
        for (const { path, bytes } of [...manifest.files, { path: "manifest.json", bytes: 0 }]) {
          if (bytes > LARGE) count?.quiet(bytes);
          await copyPrivate(join(from, path), join(dir, path));
          count?.bytes(bytes);
          count?.file();
        }
      }
      // What is used later is the copy, so the copy is what has to be right. The start that puts it in place reads again only what has changed since.
      const checked = await verifyFolder(dir, { tell, keep: keepFor(workspaceDir, copy) });
      if (checked.digest !== digest) throw stale();
      if (options.confirmRecovery) {
        // A displayed manifest ID is only a claim. The actual verified/decrypted database must carry that ID itself.
        let identity: unknown;
        const candidate = new DatabaseSync(join(dir, DATABASE), { readOnly: true });
        try {
          const row = candidate.prepare("SELECT value FROM settings WHERE key = 'workspace.id'").get();
          identity = row ? JSON.parse(row.value as string) : undefined;
        } catch { throw stale(); }
        finally { candidate.close(); }
        if (identity !== checked.workspaceId || checked.workspaceId !== manifest.workspaceId || identity !== options.confirmRecovery.workspaceId) throw stale();
      }
      const base = `before-restore-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}`;
      let aside = base;
      for (let n = 2; there(join(workspaceDir, aside)); n++) aside = `${base}_${n}`;
      const backup = summary(name, manifest), { counts, outside, leftOut } = opened?.contents ?? backup;
      if (!journalMatches()) throw stale();
      writeState(workspaceDir, {
        backup: { ...backup, counts, outside, leftOut }, copy, ...(opened && { opened: { digest, recipient: opened.recipient } }), aside, step: "ready",
        ...(options.confirmRecovery && {
          recoveryConfirmation: { id: copy, backup: name, digest: manifest.digest, journal: options.confirmRecovery.journal, workspaceId: options.confirmRecovery.workspaceId, at: new Date().toISOString() },
        }),
      });
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      await rm(keepFor(workspaceDir, copy).file, { force: true });
      if (isDiskFull(error)) throw told(BackupError, "The disk is full, so this could not be done. Make room, and try again.");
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
  for (const name of names) if (name !== "state.json" && name !== copy && (!copy || name !== checkedName(copy))) await rm(join(home(workspaceDir), name), { recursive: true, force: true });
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
    sqlite.exec("PRAGMA secure_delete = ON");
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
export async function applyRestore(workspaceDir: string, progress?: OnStart): Promise<RestoreStatus | null> {
  if ((readState(workspaceDir)?.step ?? "done") === "done") return null;
  // Two that start at the same time would move each other's folders.
  return alone(workspaceDir, started, () => exchange(workspaceDir, progress));
}

async function exchange(workspaceDir: string, progress?: OnStart): Promise<RestoreStatus | null> {
  const state = readState(workspaceDir);
  if (!state || state.step === "done") return null;
  const ready = join(home(workspaceDir), state.copy), aside = join(workspaceDir, state.aside);
  const at = (dir: string, item: string) => join(dir, item);
  const exchanging = () => progress?.(onDatabase("exchange", ...[ready, workspaceDir, aside].map((dir) => at(dir, DATABASE))));

  if (state.step === "moving_in") exchanging();
  if (state.step === "ready" || state.step === "setting_aside") {
    try {
      // Before an exchange begins, the exact recovery choice must still be the one the owner answered.
      // Once an exchange started, finish or roll back the existing atomic operation rather than abandoning half a workspace.
      const confirmation = state.recoveryConfirmation;
      const checkChoice = () => {
        if (state.step === "ready" && confirmation && (!exactRecoveryJournal(confirmation.journal) ||
          confirmation.id !== state.copy || confirmation.backup !== state.backup.name || confirmation.digest !== state.backup.digest ||
          confirmation.journal !== recoveryJournalFingerprint(workspaceDir) || !confirmation.workspaceId ||
          confirmation.workspaceId !== pinnedWorkspaceId(workspaceDir) || confirmation.workspaceId !== state.backup.workspaceId)) {
          throw told(StaleBackupError, "This backup, its folder or the workspace has changed since you looked at it. Nothing was prepared. Look at it again.");
        }
      };
      checkChoice();
      const tell = progress && ((news: object) => progress({ step: "restore", ...news }));
      if ((await verifyFolder(ready, { tell, keep: keepFor(workspaceDir, state.copy) })).digest !== (state.opened ?? state.backup).digest) throw told(BackupError, "This backup is damaged: its manifest does not make sense.");
      checkChoice();
      exchanging();
      delete state.problem;
      delete state.problemText;
      state.step = "setting_aside";
      writeState(workspaceDir, state);
      // Whoever opened it before the line above is noticed here, and whoever comes after it is turned away.
      closeDatabase(at(workspaceDir, DATABASE));
      requireReadable(at(ready, DATABASE), at(workspaceDir, DATABASE));
      mkdirSync(aside, { recursive: true, mode: 0o700 });
      for (const item of ITEMS) {
        if (there(at(workspaceDir, item)) && !there(at(aside, item))) replaceFileSync(at(workspaceDir, item), at(aside, item));
      }
    } catch (error) {
      if (state.step === "setting_aside") {
        for (const item of ITEMS) if (there(at(aside, item)) && !there(at(workspaceDir, item))) replaceFileSync(at(aside, item), at(workspaceDir, item));
        try {
          // Only when it is empty. Anything still in it has no other copy.
          rmdirSync(aside);
        } catch { /* It stays, or it was never made. */ }
      }
      writeState(workspaceDir, { ...state, step: "ready", problem: (error as Error).message, problemText: textOf(error) });
      return restoreStatus(workspaceDir);
    }
    for (const dir of [aside, workspaceDir]) flush(dir, "r");
    state.step = "moving_in";
    writeState(workspaceDir, state);
  }
  // The old workspace is safe and the way back is closed, so from here on a restart only goes on.
  for (const item of ITEMS) if (existsSync(at(ready, item))) replaceFileSync(at(ready, item), at(workspaceDir, item));
  // In place first: a changed copy would not pass its check after a crash.
  prepareDatabase(workspaceDir, at(aside, DATABASE), state);
  flush(workspaceDir, "r");
  rmSync(ready, { recursive: true, force: true });
  rmSync(keepFor(workspaceDir, state.copy).file, { force: true });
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
/** Without those of app plugins, which are gone after a restore until the user has looked at the plugin again. */
const jobsOn = (sqlite: DatabaseSync, which = "1") => new Map(sqlite.prepare(`SELECT id, schedule FROM scheduler_jobs WHERE enabled = 1 AND type <> 'app_plugin' AND ${which}`).all().map((row) => [row.id as string, row.schedule as string]));

/**
 * What reaches beyond a workspace, decides about its backups, was refused in it, or lets somebody else in. A value that cannot be read
 * counts as the one that allows least, and a table that is not there throws, so that a database that is not sound is found before
 * anything moves.
 */
const reaches = (sqlite: DatabaseSync) => {
  const { settings, unread } = settingsIn(sqlite);
  const values = settings as unknown as Record<string, Record<string, unknown>>;
  const off = SWITCHED_OFF.filter(([key, stopped]) => {
    const [section, field] = key.split(".") as [string, string];
    // A malformed current value is not proof of permission. Known defaults that are off stay off too.
    return unread.includes(key) || values[section]?.[field] === stopped;
  });
  return {
    plugins: dirs(sqlite, PLUGIN_DIRS_KEY), folders: dirs(sqlite, CONNECTED_DIRS_KEY), jobs: jobsOn(sqlite), pipelines: pipelinesIn(sqlite),
    backups: BACKUP_KEYS.map((key) => textIn(sqlite, key)), encryption: (setting(sqlite, ENCRYPTION_KEY) ?? textIn(sqlite, ENCRYPTION_KEY)) as unknown,
    off, names: (setting(sqlite, PRIVATE_NAMES_KEY) ?? []) as string[], refusals: refusalsIn(sqlite), rights: rightsIn(sqlite),
    incognito: textIn(sqlite, INCOGNITO_KEY),
  };
};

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
 * A trigger is a statement in the database that runs by itself, so one that somebody else has put into a backup could switch on again
 * what is switched off below. Those that the workspace of before has too, word for word, stay, and so do those of the search index,
 * without which all of it is built again. Every other one of Solum is made anew by the part of Solum that needs it.
 */
function dropOtherTriggers(sqlite: DatabaseSync, old: string): void {
  const triggers = (from: DatabaseSync) => from.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'").all() as { name: string; sql: string }[];
  const here = new Set(old ? withDatabase(old, triggers).map(({ sql }) => sql) : []);
  for (const { name, sql } of triggers(sqlite)) if (!here.has(sql) && !SEARCH_INDEX_SQL.includes(`${sql};`)) sqlite.exec(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
}

/**
 * Makes an old state safe to go on from. A connected chat would answer everything that came in since the backup, so messengers
 * are off until the user turns them on, which starts at the newest message. The inbox for agents is closed, and no token is good.
 * No change of an agent waits any more.
 * No device of the user is paired.
 * App plugins are off until the user has looked at each of them again.
 * What reaches beyond the workspace is on only if this workspace already had it on: plugins, which are programs, and memory
 * folders, each from the same place, and jobs with their steps, which may reach no further than before and run at the times of now. The jobs
 * that the user made are all off. So a backup from
 * elsewhere starts nothing and opens nothing by itself. The folder for backups stays the one of now, and so do how many stay in
 * it and their encryption. Only a workspace that never had an answer to that last one takes that of an encrypted backup, if it is
 * locked with the very key that the user has just opened. Otherwise it would go on without encryption, and nobody would have said so.
 * What the user has switched off or refused here themselves stays like that, and no tool goes on without a question.
 * No statement that somebody else has put into the database runs.
 * Of a team, nobody can read more than both the backup and the workspace of before let them.
 */
function prepareDatabase(workspaceDir: string, before: string, state: RestoreState): void {
  const sqlite = new DatabaseSync(join(workspaceDir, DATABASE));
  try {
    // What is taken out below would stay in free space of the file otherwise.
    sqlite.exec("PRAGMA secure_delete = ON");
    // Everything that has no code of its own below, as `RESTORED` says. First and in a transaction of its own, so that everything below
    // sees the settings as they will be, and the same again after a stop changes nothing. A database of before that is damaged or absent
    // counts as one where nobody has chosen; what it could not say is taken out below, as `UNKNOWN_CONSENT`.
    const old = readable(sqlite, before);
    dropOtherTriggers(sqlite, old);
    const now = old ? withDatabase(old, reaches) : {
      plugins: {} as Record<string, string>, folders: {} as Record<string, string>, jobs: new Map<string, string>(), pipelines: NO_PIPELINES,
      backups: [] as (string | undefined)[], encryption: undefined as unknown, off: UNKNOWN_CONSENT, names: [] as string[],
      refusals: [] as PermissionGrant[], rights: undefined as ReturnType<typeof rightsIn>, incognito: undefined as string | undefined,
    };
    const keptByRestore = narrower(sqlite, old);
    // A damaged workspace cannot establish consent. All outward/automatic actions remain disabled until a new choice,
    // including settings whose ordinary first-run defaults are enabled.
    if (!old) state.consentReset = true;
    const add = (list: string[] | undefined, more: string[]) => { const both = [...new Set([...list ?? [], ...more])]; return both.length ? both : undefined; };
    state.settingsKept = add(state.settingsKept, keptByRestore.settings);
    state.serversOff = add(state.serversOff, keptByRestore.servers);
    state.chatsKept = add(state.chatsKept, keptByRestore.chats);
    state.casesHere = add(state.casesHere, keptByRestore.cases);
    // Written down first. After a stop below, neither the database nor a second pass over it tells what was kept.
    writeState(workspaceDir, state);
    // By itself and before the rest, so that everything below sees the settings as they will be. Doing it again after a stop changes nothing.
    sqlite.exec("BEGIN IMMEDIATE");
    keptByRestore.write();
    sqlite.exec("COMMIT");
    const split = (key: string, known: Record<string, string>) => {
      const all = Object.entries(dirs(sqlite, key));
      return { kept: Object.fromEntries(all.filter(([id, dir]) => known[id] === dir)), out: all.filter(([id, dir]) => known[id] !== dir) };
    };
    const plugins = split(PLUGIN_DIRS_KEY, now.plugins), folders = split(CONNECTED_DIRS_KEY, now.folders);
    // One that the user made can have another prompt, model or reach than it has here now, so each waits for them to switch it on.
    const on = [...jobsOn(sqlite, "type <> 'own'")], jobs = [...jobsOn(sqlite, "type = 'own'").keys(), ...on.flatMap(([id]) => (now.jobs.has(id) ? [] : [id]))];
    // Nobody can say of two times which one is more, so a job that stays on runs when the user has set it to run here.
    const times = on.flatMap(([id, schedule]) => (now.jobs.has(id) && now.jobs.get(id) !== schedule ? [[id, now.jobs.get(id)!] as const] : []));
    const pipelines = restoredPipelines(sqlite, now.pipelines);
    state.pluginsLeftOut = add(state.pluginsLeftOut, plugins.out.map(([id]) => id));
    state.foldersLeftOut = add(state.foldersLeftOut, folders.out.map(([, dir]) => dir));
    state.jobsOff = add(state.jobsOff, jobs);
    state.jobTimesKept = add(state.jobTimesKept, times.map(([id]) => id));
    state.stepsOff = add(state.stepsOff, pipelines.off);
    // Written down first. After a stop below, the database no longer tells what was taken out of it.
    writeState(workspaceDir, state);

    sqlite.exec("BEGIN IMMEDIATE");
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'channel_connections'").get()) {
      // The backup can be from before the user took two chats apart, so they say again which of them are theirs together.
      sqlite.exec("UPDATE channel_connections SET enabled = 0, chat = CASE WHEN json_valid(chat) THEN json_remove(chat, '$.joined') ELSE chat END");
    }
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'mcp_servers'").get()) {
      const save = sqlite.prepare("UPDATE mcp_servers SET enabled = 0, tools = ? WHERE id = ?");
      for (const { id, tools } of sqlite.prepare("SELECT id, tools FROM mcp_servers").all()) {
        const all = JSON.parse(tools as string) as McpToolChoice[];
        save.run(JSON.stringify(all.map(({ warned: _, targets: __, reach: ___, ...tool }) => ({ ...tool, mode: tool.mode === "free" ? "ask" : tool.mode }))), id!);
      }
    }
    // Neither are calendars. Their passwords are not in the backup either.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'calendar_accounts'").get()) sqlite.exec("UPDATE calendar_accounts SET enabled = 0");
    // What came due between the backup and now was told then, or is long over.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'due_sources'").get()) sqlite.prepare("UPDATE due_sources SET since = ?").run(new Date().toISOString());
    // Nothing is written to a task list or a calendar before the user says so again, and no yes to a deletion there counts any more.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'calendar_task_lists'").get()) {
      sqlite.exec("UPDATE calendar_task_lists SET writes = 0, new_since = NULL, mark = NULL, missing = 0, missing_go = NULL; UPDATE calendar_tasks SET wish = NULL WHERE wish = 'delete'");
    }
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'calendar_task_places'").get()) sqlite.exec("DELETE FROM calendar_task_places");
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'calendar_writes'").get()) sqlite.exec("DELETE FROM calendar_writes; UPDATE calendar_event_writes SET wish = NULL WHERE wish = 'delete'");
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'calendar_changes'").get()) sqlite.exec("DELETE FROM calendar_changes");
    restorePermissions(sqlite, now.refusals);
    closeRestoredInbox(sqlite);
    clearRestoredAsks(sqlite);
    clearRestoredLocalAgents(sqlite);
    clearRestoredForestGrants(sqlite);
    clearRestoredForestProposals(sqlite);
    clearRestoredConnectors(sqlite);
    clearRestoredOutages(sqlite);
    clearRestoredPickedDriveFiles(sqlite);
    clearRestoredConnectionGrants(sqlite);
    clearRestoredCliPermissions(sqlite);
    clearRestoredApiKeys(sqlite);
    endRestoredDevices(sqlite);
    endRestoredSpace(sqlite, state.backup.createdAt);
    switchOffRestoredPlugins(sqlite);
    restoreRights(sqlite, now.rights);
    // Chats go to a forest only after a new yes.
    sqlite.prepare("DELETE FROM settings WHERE key = ?").run(FOREST_AGENT_KEY);
    // Nothing of Apple Notes is read again before the user has connected it and chosen folders, nobody is looked up in Apple Contacts
    // and no mail in Apple Mail, no model can ask where the user is, the screen is not recorded, no call is noticed, no whisper.cpp is started, Home looks in nothing that is connected, and no telemetry is shared.
    for (const key of [APPLE_NOTES_KEY, APPLE_CONTACTS_KEY, APPLE_MAIL_KEY, APPLE_LOCATION_KEY, CAPTURE_CONSENT_KEY, MEETING_WATCH_KEY, SPEECH_PROGRAM_KEY, HOME_LOOKS_KEY, TELEMETRY_CONSENT_KEY]) sqlite.prepare("DELETE FROM settings WHERE key = ?").run(key);
    // The telemetry install ID, local crash summaries and send history are of the workspace before the restore.
    purgeTelemetryFiles(workspaceDir);
    // Automatic meeting completion needs a fresh local opt-in after every restore.
    // Explicit Off is essential now that a new workspace defaults to local completion.
    sqlite.prepare("INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
      .run("privacy.meetingAutoSummary",JSON.stringify("off"),new Date().toISOString());
    // They tell of the Ollama that was there when the backup was made.
    sqlite.prepare("DELETE FROM settings WHERE key = ?").run(MODEL_DOWNLOADS_KEY);
    // The window that recorded has to begin anew. What this one has can be finished.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'recordings'").get()) sqlite.prepare("UPDATE recordings SET lease = ?").run(randomUUID());
    // A restored thread keeps its source turns, never a derived summary from a previous generation.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'home_conversation_summaries'").get()) sqlite.exec("DELETE FROM home_conversation_summaries");
    // The Home thread comes back with what the user wrote. The turns that were running when the backup was made are over, and a draft keeps
    // no model of the backup, so that a choice of then cannot undo the settings after the restore, and nothing goes out by itself.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'home_conversation'").get()) sqlite.exec(
      "UPDATE home_conversation SET draft_model = NULL, draft_effort = NULL, active_id = NULL, active_message = NULL, active_private = NULL, active_files = NULL,"
      + " active_model = NULL, active_effort = NULL, active_phase = NULL, active_started = NULL, active_call = NULL, active_owner = NULL, active_workspace = NULL,"
      + " active_clear_revision = NULL, active_turn_count = NULL");
    // A backup from before Solum kept a partial answer has none of these.
    for (const column of ["active_partial", "active_end", "active_restored", "active_additions", "active_answer"]) if (sqlite.prepare("SELECT 1 FROM pragma_table_info('home_conversation') WHERE name = ?").get(column)) sqlite.exec(`UPDATE home_conversation SET ${column} = NULL`);
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'home_aside'").get()) sqlite.exec("DELETE FROM home_aside");
    // What a meeting's completion has done comes back. A claim of the backup is over, and its lane counts from a new generation.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'meeting_completion'").get()) sqlite.exec("UPDATE meeting_completion SET claim = NULL, claim_at = NULL, claim_expires_at = NULL WHERE claim IS NOT NULL");
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'meeting_completion_policy'").get()) sqlite.exec("UPDATE meeting_completion_policy SET generation = generation + 1 WHERE lane = 1");
    // No start, token, reservation or attempt of the backup comes back, so that no Task runs again and none waits for a run that is over.
    for (const table of ["task_api_starts", "task_api_tokens", "task_dispatch_workers"]) if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table)) sqlite.exec(`DELETE FROM ${table}`);
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'task_api_policy'").get()) sqlite.exec("DELETE FROM task_api_policy");
    // The audit of routing decisions says what this Solum decided here, so none of it comes back.
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'task_routing_audit'").get()) sqlite.exec("DELETE FROM task_routing_audit");
    for (const id of jobs) sqlite.prepare("UPDATE scheduler_jobs SET enabled = 0 WHERE id = ?").run(id);
    for (const [id, schedule] of times) sqlite.prepare("UPDATE scheduler_jobs SET schedule = ? WHERE id = ?").run(schedule, id);
    pipelines.write();
    const set = (key: string, value: string) => sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key, value, new Date().toISOString());
    if (plugins.out.length) set(PLUGIN_DIRS_KEY, JSON.stringify(plugins.kept));
    if (folders.out.length) set(CONNECTED_DIRS_KEY, JSON.stringify(folders.kept));
    // Switched off to what a new workspace starts with is no choice of the user: no row stays for it (#939).
    for (const [key, off] of now.off) {
      if (isDefaultSetting(key, off)) sqlite.prepare("DELETE FROM settings WHERE key = ?").run(key);
      else set(key, JSON.stringify(off));
    }
    if (now.names.length) set(PRIVATE_NAMES_KEY, JSON.stringify([...new Set([...now.names, ...(setting(sqlite, PRIVATE_NAMES_KEY) ?? []) as string[]])]));
    const from = setting(sqlite, ENCRYPTION_KEY), encryption = now.encryption ?? (isKey(from) && from.recipient === state.opened?.recipient ? from : undefined);
    // Whether Solum is incognito is about now, not about the time of the backup. A session goes on through the restore.
    const keptRows = [[INCOGNITO_KEY, now.incognito] as const, ...BACKUP_KEYS.map((key, index) => [key, now.backups[index]] as const), [ENCRYPTION_KEY, encryption === undefined ? undefined : JSON.stringify(encryption)] as const];
    for (const [key, value] of keptRows) {
      if (value === undefined) sqlite.prepare("DELETE FROM settings WHERE key = ?").run(key);
      else set(key, value);
    }
    const active = String(setting(sqlite, ACTIVE_MEMORY_KEY)), known = dirs(sqlite, PLUGIN_DIRS_KEY);
    // What an app still shows is of the workspace from before.
    set(GENERATION_KEY, JSON.stringify(randomUUID()));
    // Also one that is in use here and that the backup knows nothing of.
    if (active.startsWith("custom:") && !Object.hasOwn(known, active.slice("custom:".length))) set(ACTIVE_MEMORY_KEY, JSON.stringify("memory-forest"));
    sqlite.exec("COMMIT");
  } finally {
    sqlite.close();
  }
}
