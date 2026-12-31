import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { ForestReadGrants } from "../memory/forestGrants.js";
import { withdrawAsks } from "../security/agentAsks.js";
import { told } from "../texts.js";

/**
 * Agents on this computer that the user has let in, such as Claude Code (#823). Each starts `solum-mcp` with its own id, and has a key
 * of its own in a file that only this account can read. So neither a command, nor the settings of the agent, nor the database holds it.
 *
 * A key tells one agent from another, and lets the user take one back alone. It keeps out no program of the same account, which can
 * read the file, as it can read the workspace itself (docs/security.md).
 */
const TABLE = `
CREATE TABLE IF NOT EXISTS local_agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- The program whose settings Solum has put itself into. NULL when the user has done that by hand.
  cli TEXT UNIQUE,
  -- SHA-256 of the key, never the key.
  key_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);`;

/** Of the workspace, with the keys and the launcher. In no backup and no export. */
export const LOCAL_AGENTS_FOLDER = "agents";
export const LAUNCHER = "solum-mcp";
export const LOCAL_AGENT_LIMITS = { agents: 20, name: 60, /** How exactly the page knows when one was last there. */ seenMs: 60_000 } as const;
const ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;

export interface LocalAgent { id: string; name: string; cli?: string; createdAt: string; lastSeenAt?: string }

type Row = Record<string, unknown>;
const iso = (ms: unknown) => new Date(ms as number).toISOString();
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const toAgent = (row: Row): LocalAgent => ({
  id: row.id as string, name: row.name as string, ...(row.cli !== null && { cli: row.cli as string }), createdAt: iso(row.created_at), ...(row.last_seen_at !== null && { lastSeenAt: iso(row.last_seen_at) }),
});

export const isLocalAgentId = (id: unknown): id is string => typeof id === "string" && ID.test(id);
export const launcherOf = (workspaceDir: string) => join(workspaceDir, LOCAL_AGENTS_FOLDER, LAUNCHER);
const keyFile = (workspaceDir: string, id: string) => join(workspaceDir, LOCAL_AGENTS_FOLDER, `${id}.key`);

/** For solum-mcp. Undefined when there is none, such as after the agent was taken back. */
export function readAgentKey(workspaceDir: string, id: string): string | undefined {
  if (!isLocalAgentId(id)) return undefined;
  try { return readFileSync(keyFile(workspaceDir, id), "utf8").trim() || undefined; } catch { return undefined; }
}

/** For this account alone, also when the folder was there already. */
function ownFolder(workspaceDir: string): string {
  const folder = join(workspaceDir, LOCAL_AGENTS_FOLDER);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  return folder;
}

function writeWhole(path: string, text: string, mode: number): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text, { mode, flag: "wx" });
    chmodSync(temporary, mode);
    // Some drives accept a mode without effect. What counts is the one that the file has then.
    if (process.platform !== "win32" && statSync(temporary).mode & 0o077) throw told(Error, "Solum changes nothing, because the drive with {folder} lets other accounts read what is written there.", { folder: join(path, "..") });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export class LocalAgents {
  constructor(private readonly db: OneDb, private readonly now: () => number = Date.now) {
    db.sqlite.exec(TABLE);
  }

  list(): LocalAgent[] {
    return this.db.sqlite.prepare("SELECT * FROM local_agents ORDER BY created_at, rowid").all().map(toAgent);
  }

  get(id: string): LocalAgent | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM local_agents WHERE id = ?").get(id);
    return row && toAgent(row);
  }

  /** With an `id` that the user has seen in a command, or a new one. */
  add({ id = randomUUID(), name: given, cli }: { id?: string; name: string; cli?: string }): LocalAgent {
    const name = given.normalize("NFC").replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim(), key = randomBytes(32).toString("base64url"), { sqlite, workspaceDir } = this.db;
    if (!isLocalAgentId(id)) throw new TypeError("id must be a UUID in lower case.");
    if (!name || name.length > LOCAL_AGENT_LIMITS.name) throw told(TypeError, "Give the agent a name of at most {count} characters.", { count: LOCAL_AGENT_LIMITS.name });
    ownFolder(workspaceDir);
    this.db.transaction(() => {
      const all = this.list();
      if (all.some((one) => one.name.toLowerCase() === name.toLowerCase())) throw told(TypeError, "There is an agent with this name already. Choose another name.");
      if (all.length >= LOCAL_AGENT_LIMITS.agents) throw told(TypeError, "These are {count} agents already. Remove one first.", { count: LOCAL_AGENT_LIMITS.agents });
      sqlite.prepare("INSERT INTO local_agents (id, name, cli, key_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, cli ?? null, hash(key), this.now());
      // Last, so that without the file there is no agent either.
      writeWhole(keyFile(workspaceDir, id), key + "\n", 0o600);
    });
    return this.get(id)!;
  }

  /** Counts from its next request on, also for a program that runs. With it go its permission for the memory and what it still asks for. */
  remove(id: string): boolean {
    const agent = this.get(id);
    if (agent) this.db.transaction(() => {
      this.db.sqlite.prepare("DELETE FROM local_agents WHERE id = ?").run(id);
      new ForestReadGrants(this.db).revoke(id);
      withdrawAsks(this.db, agent.name);
    });
    if (isLocalAgentId(id)) rmSync(keyFile(this.db.workspaceDir, id), { force: true });
    return !!agent;
  }

  /** Who has this key now. Read for every request. */
  admit(id: string, key: string | undefined): LocalAgent | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM local_agents WHERE id = ?").get(id);
    if (!row || key === undefined || !timingSafeEqual(Buffer.from(hash(key)), Buffer.from(row.key_hash as string))) return undefined;
    const at = this.now(), seen = row.last_seen_at as number | null;
    if ((seen === null || Math.abs(at - seen) >= LOCAL_AGENT_LIMITS.seenMs) && !isIncognito(this.db)) this.db.sqlite.prepare("UPDATE local_agents SET last_seen_at = ? WHERE id = ?").run(at, id);
    return toAgent(row);
  }

  /** Keys without an agent, such as after a restore or a stop in the middle. */
  tidy(): void {
    const folder = join(this.db.workspaceDir, LOCAL_AGENTS_FOLDER), known = new Set(this.list().map(({ id }) => `${id}.key`));
    if (!existsSync(folder)) return;
    for (const name of readdirSync(folder)) if (name.endsWith(".key") && ID.test(name.slice(0, -4)) && !known.has(name) || name.endsWith(".tmp")) rmSync(join(folder, name), { force: true });
  }
}

/** A database that a restore has put in place: who was let in then can have been taken back since. */
export function clearRestoredLocalAgents(sqlite: DatabaseSync): void {
  if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'local_agents'").get()) sqlite.exec("DELETE FROM local_agents");
}

/** Where the program is that an agent starts. */
export interface AgentProgram { node: string; entry: string }

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The small program that stands in the settings of agents. Its path never changes, and solumd writes it again at each start, because
 * the app can be moved, and an update can put other files into it. So a command that was added once goes on working, also while Solum
 * is closed. When the app is gone from where it was last opened, it says what to do.
 */
export function writeLauncher(workspaceDir: string, { node, entry }: AgentProgram): string {
  if (process.platform === "win32") throw told(TypeError, "Solum cannot add itself to agents on Windows yet.");
  ownFolder(workspaceDir);
  const path = launcherOf(workspaceDir), text = `#!/bin/sh
# Solum writes this file again each time it starts. An agent on this computer starts it with its own id to use Solum.
node=${quoted(node)}
entry=${quoted(entry)}
if [ ! -x "$node" ] || [ ! -f "$entry" ]; then
  echo "Solum is not where it was when it was last opened. Open Solum once, then start this agent again." >&2
  exit 1
fi
unset NODE_OPTIONS
SOLUM_WORKSPACE_DIR=${quoted(workspaceDir)}
export SOLUM_WORKSPACE_DIR
exec "$node" "$entry" --agent "$1"
`;
  if (/[\0\r\n]/.test(node + entry + workspaceDir)) throw new TypeError("A path with a line break cannot be used here.");
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeWhole(path, text, 0o700);
  return path;
}

/** At a start of solumd. Without an agent there is nothing to write. */
export const renewLauncher = (workspaceDir: string, program: AgentProgram) => { if (existsSync(launcherOf(workspaceDir))) writeLauncher(workspaceDir, program); };
