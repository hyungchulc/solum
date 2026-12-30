import { createHash } from "node:crypto";
import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

/**
 * The first-run Memory Forest bootstrap (#622): finding the agent histories that are on this computer, with the
 * folders that their own programs keep them in and nothing else. Only the formats this module reads are promised;
 * a program whose history Solum does not read yet is shown as unsupported, and a folder that cannot be read as
 * denied, never as something that Solum could bring in.
 */

/** The programs whose histories this module reads today. */
export type AgentHistoryProvider = "claude-code" | "codex" | "export";

export interface HistoryComputer {
  home?: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
}

export const thisHistoryComputer = (): Required<HistoryComputer> => ({ home: homedir(), env: process.env, platform: process.platform });

export const computerWith = (given?: HistoryComputer): Required<HistoryComputer> => ({ ...thisHistoryComputer(), ...given });

export const sha256Hex = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

export type AgentHistorySourceState = "available" | "missing" | "denied" | "unsupported";
export type AgentHistorySourceReason = "not-found" | "permission-denied" | "not-a-folder" | "not-supported";

/** What is known of one source without bringing anything in. */
export interface AgentHistorySource {
  /** Stable for this provider and this folder; the same one names it in a preview receipt. */
  id: string;
  provider: AgentHistoryProvider | string;
  /** As the program is called to the user. */
  name: string;
  kind: "local" | "export";
  /** The folder (or the export file) that holds the records. */
  root: string;
  state: AgentHistorySourceState;
  reason?: AgentHistorySourceReason;
  /** False for a program that Solum can show but does not read yet. */
  supported: boolean;
  /** Files that hold records of this source, as far as detection looked. */
  files: number;
  sessions: number;
  bytes: number;
  /** Approximate: the first timestamp of the earliest file to the last change of the newest one. The preview has the exact range. */
  since?: string;
  until?: string;
}

export interface FoundFile {
  abs: string;
  /** From the source root, with "/" on every platform. A safe locator: no home folder in it. */
  rel: string;
  bytes: number;
  mtimeMs: number;
}

export interface LocalHistory {
  provider: "claude-code" | "codex";
  name: string;
  root: string;
  state: AgentHistorySourceState;
  reason?: AgentHistorySourceReason;
  files: FoundFile[];
  /** Session files: one per session that the program wrote, without the subagent files. */
  sessions: number;
}

export const sourceIdOf = (provider: AgentHistoryProvider, root: string) => `${provider}:${sha256Hex(resolve(root)).slice(0, 16)}`;

const NAMES: Record<AgentHistoryProvider, string> = { "claude-code": "Claude Code", codex: "Codex", export: "ChatGPT/Claude export" };

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const deniedCode = (code: string | undefined) => code === "EACCES" || code === "EPERM";

/** Files of a history, never through a link: a link can lead to something that nobody chose to share. */
async function collectJsonl(dir: string, base: string, depth = 0): Promise<{ files: FoundFile[]; denied: boolean }> {
  const files: FoundFile[] = [];
  if (depth > 8) return { files, denied: false };
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    const code = errorCode(error);
    return { files, denied: deniedCode(code) };
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (entry.isSymbolicLink()) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inside = await collectJsonl(abs, base, depth + 1);
      files.push(...inside.files);
      if (inside.denied) return { files, denied: true };
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      const info = await lstat(abs).catch(() => undefined);
      if (!info?.isFile()) continue;
      files.push({ abs, rel: abs.slice(base.length + 1).split(sep).join("/"), bytes: info.size, mtimeMs: info.mtimeMs });
    }
  }
  return { files, denied: false };
}

const FIRST_TIME = /"timestamp":"(\d{4}-\d{2}-\d{2}T[^"]+)"/;
const ANY_TIME = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/;

/** The first timestamp in the head of a file, for an approximate date range without reading the whole history. */
async function firstTimeOf(file: FoundFile): Promise<string | undefined> {
  try {
    const handle = await open(file.abs, "r");
    try {
      const buffer = Buffer.alloc(Math.min(file.bytes, 64 * 1024));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const head = buffer.toString("utf8", 0, bytesRead);
      const found = FIRST_TIME.exec(head)?.[1] ?? ANY_TIME.exec(head)?.[1];
      const time = found === undefined ? NaN : Date.parse(found);
      return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** Where Claude Code and Codex keep the histories that this computer's user has by default. */
export function claudeCodeRoot(computer: Required<HistoryComputer>): string {
  const config = computer.env.CLAUDE_CONFIG_DIR?.trim();
  return join(resolve(config || join(computer.home, ".claude")), "projects");
}

export function codexHome(computer: Required<HistoryComputer>): string {
  const config = computer.env.CODEX_HOME?.trim();
  return resolve(config || join(computer.home, ".codex"));
}

async function folderState(root: string): Promise<{ state: AgentHistorySourceState; reason?: AgentHistorySourceReason }> {
  try {
    const info = await lstat(root);
    if (!info.isDirectory()) return { state: "missing", reason: "not-a-folder" };
    return { state: "available" };
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT") return { state: "missing", reason: "not-found" };
    if (deniedCode(code)) return { state: "denied", reason: "permission-denied" };
    throw error;
  }
}

/** The files of Claude Code or Codex, and whether this computer has them at all. Reads no record. */
export async function localHistory(provider: "claude-code" | "codex", computer: Required<HistoryComputer>): Promise<LocalHistory> {
  if (provider === "claude-code") {
    const root = claudeCodeRoot(computer), state = await folderState(root);
    if (state.state !== "available") return { provider, name: NAMES[provider], root, ...state, files: [], sessions: 0 };
    const { files, denied } = await collectJsonl(root, root);
    if (denied) return { provider, name: NAMES[provider], root, state: "denied", reason: "permission-denied", files: [], sessions: 0 };
    const sessions = files.filter(({ rel }) => rel.split("/").length === 2).length;
    return { provider, name: NAMES[provider], root, state: "available", files, sessions };
  }
  const home = codexHome(computer), state = await folderState(home);
  if (state.state !== "available") return { provider, name: NAMES[provider], root: home, ...state, files: [], sessions: 0 };
  const folders = ["sessions", "archived_sessions"].map((name) => join(home, name));
  const present = await Promise.all(folders.map(async (folder) => ({ folder, state: await folderState(folder).catch(() => ({ state: "missing" as const, reason: "not-found" as const })) })));
  const readable = present.filter(({ state }) => state.state === "available");
  if (!readable.length) {
    const denied = present.some(({ state }) => state.state === "denied");
    return { provider, name: NAMES[provider], root: home, state: denied ? "denied" : "missing", reason: denied ? "permission-denied" : "not-found", files: [], sessions: 0 };
  }
  const files: FoundFile[] = [];
  for (const { folder } of readable) {
    const found = await collectJsonl(folder, home);
    if (found.denied) return { provider, name: NAMES[provider], root: home, state: "denied", reason: "permission-denied", files: [], sessions: 0 };
    files.push(...found.files);
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { provider, name: NAMES[provider], root: home, state: "available", files, sessions: files.length };
}

/** Programs whose history folders are looked for, so that Solum can say "not yet" instead of promising access. None is read. */
const UNSUPPORTED: { id: string; name: string; dirs: (computer: Required<HistoryComputer>) => string[] }[] = [
  { id: "gemini", name: "Gemini CLI", dirs: ({ home }) => [join(home, ".gemini")] },
  { id: "grok", name: "Grok CLI", dirs: ({ home }) => [join(home, ".grok")] },
  { id: "opencode", name: "OpenCode", dirs: ({ home, platform }) => platform === "darwin" ? [join(home, "Library", "Application Support", "opencode")] : [join(home, ".local", "share", "opencode")] },
  { id: "cursor", name: "Cursor", dirs: ({ home, platform }) => platform === "darwin" ? [join(home, "Library", "Application Support", "Cursor")] : [join(home, ".cursor")] },
];

/** The program's name for a source that Solum can show but does not read yet. */
export const unsupportedProgramName = (id: string): string | undefined => UNSUPPORTED.find((program) => program.id === id)?.name;

export interface DetectionOptions {
  /** Export files, folders or zips that the user chose by hand (ChatGPT or Claude exports). */
  exports?: string[];
}

/** Claude Code and Codex on this computer, any chosen export, and programs that have a history folder Solum does not read yet. */
export async function detectAgentHistorySources(computerInput?: HistoryComputer, options: DetectionOptions = {}): Promise<AgentHistorySource[]> {
  const computer = computerWith(computerInput);
  const found: AgentHistorySource[] = [];
  for (const provider of ["claude-code", "codex"] as const) {
    const history = await localHistory(provider, computer);
    const times = await Promise.all(history.files.map(async (file) => {
      const start = await firstTimeOf(file);
      return { start: start ?? new Date(file.mtimeMs).toISOString(), end: new Date(file.mtimeMs).toISOString() };
    }));
    const since = times.map(({ start }) => start).sort()[0], until = times.map(({ end }) => end).sort().at(-1);
    found.push({
      id: sourceIdOf(provider, history.root), provider, name: NAMES[provider], kind: "local", root: history.root,
      state: history.state, ...(history.reason && { reason: history.reason }), supported: true,
      files: history.files.length, sessions: history.sessions, bytes: history.files.reduce((sum, file) => sum + file.bytes, 0),
      ...(since && until && { since, until }),
    });
  }
  for (const path of options.exports ?? []) {
    const trimmed = path.trim();
    if (!trimmed) continue;
    const full = resolve(trimmed);
    const info = await lstat(full).catch(() => undefined);
    const state: { state: AgentHistorySourceState; reason?: AgentHistorySourceReason } =
      !info || info.isSymbolicLink() ? { state: "missing", reason: "not-found" } : info.isDirectory() || info.isFile() ? { state: "available" } : { state: "missing", reason: "not-a-folder" };
    found.push({
      id: sourceIdOf("export", full), provider: "export", name: NAMES.export, kind: "export", root: full, ...state, supported: true,
      files: info?.isFile() ? 1 : 0, sessions: 0, bytes: info?.isFile() ? info.size : 0,
    });
  }
  for (const program of UNSUPPORTED) {
    const dir = (await Promise.all(program.dirs(computer).map(async (candidate) => ((await lstat(candidate).catch(() => undefined))?.isDirectory() ? candidate : undefined)))).find((found) => found !== undefined);
    if (dir === undefined) continue;
    found.push({
      id: program.id, provider: program.id, name: program.name, kind: "local", root: dir,
      state: "unsupported", reason: "not-supported", supported: false, files: 0, sessions: 0, bytes: 0,
    });
  }
  return found;
}
