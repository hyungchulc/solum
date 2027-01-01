import { access, constants, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { probeDatabase, checkSignIn, checkLocalEmbeddingInventory, DEFAULT_SOLUM_SETTINGS, detectAvailableModels, isOther, lookAtPrograms, lowMark, mergeSettings, PAUSE_BELOW, roomOn, programName, PROGRAMS_KEY, type ProgramView, readManifest, memoryPluginParts, usePrograms, workspaceFilesystem, workspaceRights, type ReadRoom, type DatabaseIntegrityResult, type SolumSettings, type MemorySystemKind, type WorkspaceFilesystem } from "@solum/core";

import type { DoctorCheck, DoctorMessage, DoctorReport } from "@solum/core";
export type { DoctorCheck, DoctorReport } from "@solum/core";
import { folderWord } from "./programFolders.js";
import { speechCopiesLeft } from "./speechCopies.js";
export interface DoctorOptions {
  workspaceDir?: string; port?: number; full?: boolean;
  /** Supplied only by the daemon route, never by an HTTP body or CLI flag. */
  running?: { backendReady(kind: MemorySystemKind): boolean; activeKind(): MemorySystemKind; /** Solum has stopped what can wait. */ paused?(): boolean };
  readRoom?: ReadRoom;
  /** Injected by tests and by the running daemon, whose workspace was already classified at start. */
  filesystem?: (path: string) => WorkspaceFilesystem;
  signal?: AbortSignal;
}
const row = (id: string, status: DoctorCheck["status"], message: DoctorMessage): DoctorCheck => ({ id, status, message });
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

async function directory(dir: string, writable: boolean): Promise<boolean> {
  try {
    if (!isAbsolute(dir) || !(await stat(dir)).isDirectory()) return false;
    await access(dir, constants.R_OK | constants.X_OK | (writable ? constants.W_OK : 0));
    return true;
  } catch { return false; }
}

/** These are the only persisted keys this report reads; no records, channel credentials or notes. */
const keys = ["models.defaultProvider", "models.routingMode", "models.taskOverrides", "memory.activeSystem", "memory.embeddingModel", "scheduler.enabled", "scheduler.timeZone", PROGRAMS_KEY, "memory.connectedDirs", "memory.plugins"] as const;
type Key = typeof keys[number];
interface Config { settings: SolumSettings; programs?: unknown; connected: Record<string, string>; plugins: Record<string, string> }
const freshConfig = (): Config => ({ settings: structuredClone(DEFAULT_SOLUM_SETTINGS), connected: {}, plugins: {} });
function paths(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some((path) => typeof path !== "string")) throw new TypeError("Invalid paths");
  return value as Record<string, string>;
}

async function database(workspace: string, checks: DoctorCheck[], windows?: Awaited<ReturnType<typeof workspaceRights>>): Promise<Config | null> {
  const dbPath = join(workspace, "solum.db");
  try {
    if (!(await stat(dbPath)).isFile()) throw new Error("Not a file");
  } catch (error) {
    if (missing(error)) {
      checks.push(row("database", "warn", "Database not initialized. Start Solum once to create it."));
      checks.push(integrityCheck(probeDatabase(dbPath)));
      return freshConfig();
    }
    checks.push(row("database", "fail", "Cannot access the database file. Check the workspace location and permissions."));
    checks.push(integrityCheck(probeDatabase(dbPath)));
    return null;
  }
  // OneDb's constructor repairs modes and initializes tables. A diagnostic must observe, not repair, those conditions.
  if (windows) {
    checks.push(windows.database === "shared" ? row("database.permissions", "fail", "Database or SQLite sidecar is accessible to other accounts. Restrict access before storing private data.")
      : windows.database === "private" ? row("database.permissions", "pass", "Database and existing SQLite sidecars have private file modes.")
        : row("database.permissions", "warn", "POSIX file modes are unavailable. Check the database access controls manually."));
  } else {
    try {
      const modes = await Promise.all([dbPath, dbPath + "-wal", dbPath + "-shm"].map(async (file) => {
        try { return (await stat(file)).mode; } catch (error) { if (missing(error) && file !== dbPath) return 0; throw error; }
      }));
      checks.push(modes.some((mode) => mode & 0o077)
        ? row("database.permissions", "fail", "Database or SQLite sidecar is accessible to other accounts. Restrict access before storing private data.")
        : row("database.permissions", "pass", "Database and existing SQLite sidecars have private file modes."));
    } catch { checks.push(row("database.permissions", "fail", "Could not verify database file modes. Check file permissions.")); }
  }
  checks.push(integrityCheck(probeDatabase(dbPath, { busyTimeoutMs: 1500 })));
  let db: DatabaseSync | undefined;
  try {
    await access(dbPath, constants.R_OK | constants.W_OK);
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout=1500; PRAGMA query_only=ON");
    const config = freshConfig();
    const entries = db.prepare(`SELECT key, value FROM settings WHERE key IN (${keys.map(() => "?").join(",")})`).all(...keys);
    for (const entry of entries) {
      const key = entry.key as Key;
      try {
        const value: unknown = JSON.parse(entry.value as string);
        if (key === "memory.connectedDirs") config.connected = paths(value);
        else if (key === "memory.plugins") config.plugins = paths(value);
        else if (key === PROGRAMS_KEY) config.programs = value;
        else {
          const [section, field] = key.split(".");
          config.settings = mergeSettings(config.settings, { [section]: { [field]: value } });
        }
      } catch {
        const registry = key === "memory.connectedDirs" || key === "memory.plugins";
        checks.push(row(`config.${key}`, registry ? "fail" : "warn", registry
          ? "Stored memory registry cannot be read; its configured folders cannot be checked. Review Memory settings."
          : "Stored setting is not understood by this version. The default is used for remaining checks."));
      }
    }
    checks.push(row("database", "pass", "Database is readable; diagnostic settings were inspected."));
    return config;
  } catch { checks.push(row("database", "fail", "Database or diagnostic settings could not be read. Check permissions, locks and compatibility.")); return null; }
  finally { db?.close(); }
}

function integrityCheck(result: DatabaseIntegrityResult): DoctorCheck {
  if (result.status === "pass") return row("database.integrity", "pass", "Database passed a quick integrity check.");
  if (result.status === "fail") return row("database.integrity", "fail", "Database integrity check failed. Restore a verified backup or check the disk; the damaged file is kept.");
  return row("database.integrity", "warn", "Database integrity check was skipped because the database is busy, read-only or unavailable.");
}

function filesystemCheck(filesystem: WorkspaceFilesystem): DoctorCheck {
  switch (filesystem.kind) {
    case "local":
      return row("database.filesystem", "pass", "Workspace is on a local filesystem.");
    case "synced":
      return row("database.filesystem", "warn", "Workspace is in a folder that a sync service keeps in sync; the service can copy the database and its WAL separately. Move the workspace to a local folder; Solum backups already work with an external folder.");
    case "network":
      return row("database.filesystem", "fail", "Workspace is on a network filesystem. SQLite's WAL mode can be corrupted there; move the workspace to a local disk, or set SOLUM_ALLOW_NETWORK_WORKSPACE=1 to accept the risk.");
    case "unknown":
      return row("database.filesystem", "warn", "Workspace filesystem type could not be determined. If it is on a network or synced drive, move the workspace to a local disk.");
  }
}

async function portCheck(port: number): Promise<DoctorCheck> {
  if (!Number.isInteger(port) || port < 0 || port > 65535) return row("port", "fail", "Invalid daemon port. Choose a port between 1 and 65535.");
  return new Promise((done) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => done(error.code === "EADDRINUSE"
      ? row("port", "warn", "Loopback port is occupied; Solum may already be running. Verify the daemon or choose another port.")
      : row("port", "fail", "Could not bind the loopback port. Check networking permissions.")));
    server.listen(port, "127.0.0.1", () => server.close(() => done(row("port", "pass", "Loopback port is available."))));
  });
}

async function modelChecks(config: Config | null, seen: readonly ProgramView[], signal?: AbortSignal): Promise<DoctorCheck[]> {
  const models = await detectAvailableModels({ includeOllama: false, checkGrok: true });
  const required = new Set([config?.settings.models.defaultProvider, ...Object.values(config?.settings.models.taskOverrides ?? {})]);
  // A program with several models is one program.
  const programs = new Map(models.filter((model) => model.kind === "cli").map((model) => [model.command!, model]));
  return Promise.all([...programs].map(async ([command, model]) => {
    const id = `cli.${command}`;
    const severity = [...required].some((one) => one?.split("/")[0] === command) ? "fail" : "warn";
    const program = seen.find((one) => one.command === command), used = program?.found.find((one) => one.used);
    if (program?.gone) return row(id, severity, "The program that you chose for this is gone. Choose one in Settings → Models. Solum takes no other one by itself.");
    if (isOther(command, used)) return row(id, severity, "The program with this name is another one, so Solum sends nothing to it.");
    if (!model.available) return row(id, severity, "CLI is unavailable or not supported. Install a supported CLI if you intend to use it.");
    const auth = await checkSignIn(model.id, { timeoutMs: 5000, signal }).catch(() => undefined);
    if (auth === null) return row(id, "pass", "CLI needs no account for the models that Solum asks. No model was asked.");
    return auth?.signedIn === true ? row(id, "pass", "CLI reported a signed-in account.")
      : row(id, auth?.signedIn === false ? severity : "warn", auth?.signedIn === false
        ? "CLI is not signed in. Sign in through its own terminal command."
        : "CLI could not confirm sign-in. Check its version and status in your terminal.");
  }));
}

async function memoryChecks(config: Config, running?: DoctorOptions["running"]): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  for (const kind of ["memory-forest", "llm-wiki"]) {
    const dir = config.connected[kind];
    if (dir !== undefined) checks.push(await directory(dir, true)
      ? row(`memory.${kind}`, "pass", "Connected directory is readable and writable; adapter contents were not inspected.")
      : row(`memory.${kind}`, config.settings.memory.activeSystem===kind ? "fail" : "warn", "Connected memory folder is unavailable or not writable. Reconnect its drive or check permissions."));
  }
  let i = 0;
  for (const [id, source] of Object.entries(config.plugins)) {
    const key = `memory.plugin.${++i}`;
    try {
      const { dir, folder } = memoryPluginParts(source);
      if (folder !== undefined && !await directory(folder, true)) throw new Error("Unavailable");
      if (!await directory(dir, false)) throw new Error("Unavailable");
      const manifestInfo = await stat(join(dir, "solum-memory.json"));
      if (!manifestInfo.isFile() || manifestInfo.size > 65536) throw new Error("Invalid manifest");
      const manifest = await readManifest(source);
      if (manifest.id !== id || !(await stat(manifest.mainPath)).isFile()) throw new Error("Invalid plugin");
      const kind: MemorySystemKind = `custom:${id}`;
      checks.push(running ? running.backendReady(kind)
        ? row(key, "pass", "Plugin manifest is reachable and the daemon has loaded the adapter. Its operations were not exercised.")
        : row(key, config.settings.memory.activeSystem===kind ? "fail" : "warn", "Plugin manifest is reachable but the daemon has not loaded this adapter. Check Memory settings.")
        : row(key, "warn", "Plugin manifest and entry file are reachable. Runtime health is unchecked; open Memory to check the adapter."));
    } catch { checks.push(row(key, "fail", "Registered plugin folder, manifest or entry file is unavailable or invalid. Check it in Memory settings.")); }
  }
  const active = config.settings.memory.activeSystem;
  if (active.startsWith("custom:") && !Object.hasOwn(config.plugins, active.slice(7))) checks.push(row("memory.active", "fail", "The selected memory plugin is not registered. Reconnect it or select another backend."));
  if (!checks.length) checks.push(row("memory", "pass", "Built-in memory selected; no external folders or plugins to check."));
  return checks;
}

/** Only a loopback model inventory is queried; no inference, embedding requests, redirects or external hosts. */
async function embeddingCheck(model: string): Promise<DoctorCheck> {
  if (!model) return row("embedding", "pass", "Optional embedding model is not configured.");
  const result = await checkLocalEmbeddingInventory(model);
  if (result === "local") return row("embedding", "pass", "Configured local model is in the Ollama inventory; embedding capability was not exercised.");
  if (result === "remote-host") return row("embedding", "fail", "Configured Ollama host is not a local unauthenticated endpoint. No request was made.");
  if (result === "missing-or-remote") return row("embedding", "fail", "Configured model is missing or remote. Install a local embedding model or disable embeddings.");
  return row("embedding", "fail", "Local Ollama inventory unavailable. Start Ollama or disable embeddings.");
}

export async function diagnose(options: DoctorOptions = {}): Promise<DoctorReport> {
  const workspace = resolve(options.workspaceDir || process.env.SOLUM_WORKSPACE_DIR || join(homedir(), ".solum"));
  const port = options.port ?? Number(process.env.SOLUM_PORT || 47821);
  const checks: DoctorCheck[] = [];
  const [major, minor] = process.versions.node.split(".").map(Number);
  checks.push(major > 22 || (major === 22 && minor >= 13)
    ? row("node", "pass", "Node meets the minimum version (22.13).") : row("node", "fail", "Install Node 22.13 or newer."));
  const workspaceOk = await directory(workspace, true);
  let workspaceMissing = false;
  if (!workspaceOk) {
    try { await stat(workspace); } catch (error) { workspaceMissing = missing(error); }
  }
  checks.push(workspaceOk ? row("workspace", "pass", "Workspace directory is readable and writable.")
    : workspaceMissing ? row("workspace", "warn", "Workspace has not been initialized. Start Solum once to create it.")
    : row("workspace", "fail", "Workspace exists but is inaccessible, not a directory, or not writable. Check its location and permissions."));
  const windows = workspaceOk && process.platform === "win32" ? await workspaceRights(workspace) : undefined;
  if (workspaceOk) {
    try {
      const rights = windows ? windows.folder : (await stat(workspace)).mode & 0o077 ? "shared" : "private";
      // Then the row of the database says that it is not known.
      if (rights !== "unknown") checks.push(rights === "shared"
        ? row("workspace.permissions", "warn", "Workspace directory permits access by other accounts. Restrict it to your user.")
        : row("workspace.permissions", "pass", "Workspace directory has private file modes."));
    } catch { checks.push(row("workspace.permissions", "fail", "Workspace permissions could not be verified.")); }
  }
  if (workspaceOk) {
    let filesystem: WorkspaceFilesystem;
    try {
      filesystem = (options.filesystem ?? workspaceFilesystem)(workspace);
    } catch {
      filesystem = { kind: "unknown", reason: "filesystem type could not be read" };
    }
    checks.push(filesystemCheck(filesystem));
    const room = await (options.readRoom ?? roomOn)(workspace);
    checks.push(!room ? row("disk.space", "warn", "How much is free on the disk of the workspace is not known.")
      : room.free < PAUSE_BELOW || options.running?.paused?.() ? row("disk.space", "fail", "The disk of the workspace is almost full. Captures, new recordings, scheduled backups and indexes wait until there is room.")
      : room.free < lowMark(room.total) ? row("disk.space", "warn", "The disk of the workspace is getting full. Make room soon.") : row("disk.space", "pass", "The disk of the workspace has enough free space."));
    // Only a leftover is worth a line. The names stay out of this report, which can be shared.
    if (await speechCopiesLeft(workspace).catch(() => 0)) checks.push(row("speech.copies", "warn", "An interrupted transcription has left copies of a recording in the workspace, and Solum could not remove them or prove that they are its own. “Prepare to remove Solum” names them. Quit Solum before you delete yours. The recordings themselves are not affected."));
  }
  const config = workspaceOk ? await database(workspace, checks, windows) : workspaceMissing ? freshConfig() : null;
  checks.push(options.running ? row("port", "pass", "This Solum daemon is responding on the loopback port.") : await portCheck(port));
  // The daemon has the choices of its workspace already. In a terminal, this process has to go by the same ones.
  if (!options.running) usePrograms(config?.programs);
  const programs = (await lookAtPrograms()).filter(({ found, gone }) => found.length > 0 || gone);
  checks.push(...await modelChecks(config, programs, options.signal));
  if (config) {
    if (checks.some(({id,status}) => status === "fail" && (id === "config.memory.connectedDirs" || id === "config.memory.plugins"))) {
      checks.push(row("memory", "warn", "Memory registry is incomplete; only known configured folders can be checked."));
    }
    checks.push(...(await memoryChecks(config, options.running)).filter(check => check.id !== "memory" || !checks.some(({id}) => id === "memory")));
    if (options.running) {
      const kind = config.settings.memory.activeSystem;
      checks.push(options.running.activeKind()!==kind ? row("memory.runtime", "warn", "The selected memory changed during the check. Check again.")
        : options.running.backendReady(kind) ? row("memory.runtime", "pass", "The selected memory adapter is registered and reachable according to the running daemon. Its operations were not exercised.")
        : row("memory.runtime", "fail", "The selected memory is unavailable to the running daemon. Reconnect it or choose another backend."));
    }
    const scheduler = config.settings.scheduler;
    checks.push(row("scheduler", scheduler.enabled ? "pass" : "warn", scheduler.enabled
      ? (scheduler.timeZone ? "Scheduler enabled with a valid configured time zone." : "Scheduler enabled using the computer's time zone.")
      : "Scheduler is paused; scheduled jobs will not run."));
    checks.push(await embeddingCheck(config.settings.memory.embeddingModel));
  } else checks.push(row("config", "warn", "Workspace settings could not be checked, so memory, scheduler and embedding checks were skipped."));
  return { version: 1, checks, programs, ...(options.full ? { workspace } : {}) };
}

export function doctorExitCode(report: DoctorReport): number { return report.checks.some(({ status }) => status === "fail") ? 1 : 0; }
/** A number and a word such as beta. More of a version can be a word of whoever built it. */
const versionWord = (version: string | null) => /^\d+(?:\.\d+){1,3}(?:-(?:alpha|beta|rc|nightly|canary|preview|dev)(?:\.\d+)?(?![0-9A-Za-z.-]))?/.exec(version ?? "")?.[0] ?? "";
/** For everybody who may read it: no path that only this computer has, and no more of a version than its number. */
export function sharedReport({ programs, ...report }: DoctorReport): DoctorReport {
  const place = (path: string) => folderWord(path, homedir());
  return { ...report, ...(programs && { programs: programs.map(({ chosen, gone, found, ...program }) => ({
    ...program, found: found.map((one) => ({ ...one, path: place(one.path), shown: place(one.path), version: versionWord(one.version) || null })), ...(chosen !== undefined && { chosen: place(chosen) }), ...(gone && { gone: place(chosen!) }),
  })) }) };
}
/** Where the programs are and which one is used. With `full`, their whole paths. */
function programLines({ programs = [], workspace }: DoctorReport): string[] {
  const place = ({ path }: { path: string }) => workspace ? JSON.stringify(path) : folderWord(path, homedir());
  return programs.flatMap(({ command, found, gone, chosen }) => [
    ...(gone ? [`     cli.${command}: the chosen program is gone from ${place({ path: chosen! })}`] : []),
    ...found.map((one) => `     cli.${command}: ${one.used ? chosen ? "chosen" : "used" : "another one"}, ${one.is === "unknown" ? "an unknown program" : programName(one.is, one.version)}${versionWord(one.version).replace(/^(?=.)/, " ")}, in ${place(one)}`),
  ]);
}
export function formatDoctorReport(report: DoctorReport): string {
  return [...(report.workspace ? [`Workspace: ${JSON.stringify(report.workspace)}`] : []), ...report.checks.map(({ id, status, message }) => `${status.toUpperCase().padEnd(4)} ${id}: ${message}`), ...programLines(report)].join("\n");
}
